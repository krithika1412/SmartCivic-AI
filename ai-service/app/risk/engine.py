import re
from typing import Dict, Iterable, List, Optional

from app.risk.schemas import (
    DbSeverityLevel,
    EvidenceSource,
    RiskAssessmentRequest,
    RiskAssessmentResponse,
    RiskEngineConfigSchema,
    RiskFactorScore,
    SeverityLevel,
)

DEFAULT_FACTOR_WEIGHTS: Dict[str, float] = {
    "injury_to_people": 0.14,
    "risk_to_vehicles": 0.08,
    "risk_to_pedestrians": 0.10,
    "vulnerable_population": 0.10,
    "road_blockage": 0.08,
    "flooding": 0.09,
    "electrical_hazards": 0.12,
    "open_manholes": 0.10,
    "severe_infrastructure_damage": 0.08,
    "public_accessibility": 0.04,
    "traffic_density_context": 0.04,
    "supporting_reports": 0.03,
}

SENSITIVE_AREA_TERMS = (
    "school",
    "college",
    "hospital",
    "clinic",
    "elderly",
    "senior",
    "nursing",
    "playground",
    "kindergarten",
    "daycare",
    "children",
    "pediatric",
)

HIGH_TRAFFIC_AREA_TERMS = (
    "highway",
    "arterial",
    "junction",
    "intersection",
    "crossroads",
    "metro",
    "bus stand",
    "station",
    "market",
    "flyover",
    "main road",
    "mg road",
    "bridge",
)

PUBLIC_PLACE_TERMS = (
    "road",
    "street",
    "footpath",
    "sidewalk",
    "park",
    "plaza",
    "bus stop",
    "subway",
    "lane",
    "alley",
    "square",
)

# Physical mechanism terms (concrete physical hazards, distinct from generic emotional urgency words)
ELECTRICAL_MECHANISM_TERMS = (
    "live wire",
    "live power",
    "exposed cable",
    "exposed wire",
    "sparking",
    "transformer",
    "short circuit",
    "electrocution",
    "feeder box",
    "fallen electric pole",
)

MANHOLE_MECHANISM_TERMS = (
    "open manhole",
    "missing manhole",
    "broken manhole",
    "uncovered manhole",
    "open sewer chamber",
    "uncovered pit",
    "open trench",
    "unbarricaded pit",
    "open borewell",
)

FLOODING_MECHANISM_TERMS = (
    "flood",
    "flooding",
    "waterlogging",
    "submerged",
    "sewage overflow",
    "overflowing sewage",
    "pipe burst",
    "water gushing",
    "standing water",
)

BLOCKAGE_MECHANISM_TERMS = (
    "road blocked",
    "blocking lane",
    "blocking road",
    "fallen tree",
    "uprooted",
    "road collapse",
    "cave-in",
    "traffic signal stuck",
    "traffic light",
    "gridlock",
)

SEVERE_INFRA_TERMS = (
    "collapse",
    "collapsing",
    "cave-in",
    "burst",
    "snapped pole",
    "broken guardrail",
    "retaining wall",
    "crater",
    "shattered",
)

HYPE_ONLY_URGENCY_TERMS = ("urgent", "danger", "dangerous", "emergency", "critical", "asap", "immediately")


def _to_db_severity(level: SeverityLevel) -> DbSeverityLevel:
    return {"LOW": "Low", "MEDIUM": "Medium", "HIGH": "High"}[level]


def _contains_any(text: str, terms: Iterable[str]) -> bool:
    for term in terms:
        if re.search(rf"\b{re.escape(term)}\b", text):
            return True
    return False


class HybridRiskEngine:
    """
    Transparent, configurable, multi-modal weighted scoring engine for civic complaint severity.

    Design safeguards:
    1. Missing data (no photo, no GPS, no reports, no history) scores 0/neutral — never dangerous.
    2. Generic dangerous/urgency words in text alone cannot push a complaint to HIGH.
    3. HIGH requires both sufficient weighted risk score AND independent contextual corroboration
       (e.g. visual indicators, sensitive/high-exposure location context, or multiple citizen reports).
    4. Low overall confidence flags `review_recommended = True` for human triage.
    """

    def __init__(self, config: Optional[RiskEngineConfigSchema] = None) -> None:
        self.config = config or RiskEngineConfigSchema(
            medium_threshold=30.0,
            high_threshold=60.0,
            review_confidence_threshold=0.60,
            factor_weights=dict(DEFAULT_FACTOR_WEIGHTS),
        )

    def _normalized_weights(self) -> Dict[str, float]:
        merged = {k: float(self.config.factor_weights.get(k, v)) for k, v in DEFAULT_FACTOR_WEIGHTS.items()}
        positive = {k: max(0.0, w) for k, w in merged.items()}
        total = sum(positive.values())
        if total <= 0:
            return dict(DEFAULT_FACTOR_WEIGHTS)
        return {k: w / total for k, w in positive.items()}

    def assess(self, req: RiskAssessmentRequest) -> RiskAssessmentResponse:
        weights = self._normalized_weights()
        combined_text = f"{req.title} {req.description}".lower()
        location_text = f"{req.address or ''} {req.location_context or ''}".lower()
        image_text = " ".join(req.visual_damage_indicators).lower()
        category = (req.nlp_category or "").lower()
        subcategory = (req.nlp_subcategory or "").lower()
        hazard_text = (req.potential_hazard or "").lower()
        full_context_text = f"{combined_text} {hazard_text}"

        # Track independent evidence sources that actually contributed substantive risk
        substantive_sources: set[EvidenceSource] = set()
        uncertainty_notes: List[str] = []

        # Helper to check evidence sources
        has_image_evidence = bool(
            req.image_usable_count > 0
            and (
                (req.image_category and req.image_category.lower() != "uncertain")
                or len(req.visual_damage_indicators) > 0
            )
        )
        has_location_context = bool(
            req.location_context
            or req.address
            or (req.latitude is not None and req.longitude is not None)
        )

        if not has_image_evidence:
            uncertainty_notes.append("No confirmed visual damage evidence from images (treated neutrally).")
        if not has_location_context:
            uncertainty_notes.append("No GPS or sensitive location context provided (treated neutrally).")
        if req.text_confidence is None:
            uncertainty_notes.append("Text classification confidence was not supplied.")
        elif req.text_confidence < 0.45:
            uncertainty_notes.append(f"Low NLP text classification confidence ({req.text_confidence:.2f}).")

        factors: List[RiskFactorScore] = []

        def add_factor(
            key: str,
            label: str,
            score: float,
            explanation: str,
            sources: List[EvidenceSource],
        ) -> None:
            clamped = round(max(0.0, min(100.0, score)), 2)
            weight = weights[key]
            contribution = round(clamped * weight, 2)
            available = len(sources) > 0 and clamped > 0
            if available:
                for src in sources:
                    substantive_sources.add(src)
            factors.append(
                RiskFactorScore(
                    factor_key=key,
                    label=label,
                    score=clamped,
                    weight=round(weight, 4),
                    weighted_contribution=contribution,
                    explanation=explanation,
                    evidence_sources=sources,
                    evidence_available=available,
                )
            )

        # Concrete hazard detectors (requires physical mechanism, not hype words)
        has_elec_text = (
            "electricity" in category
            or _contains_any(full_context_text, ELECTRICAL_MECHANISM_TERMS)
        )
        has_elec_img = (
            req.image_category == "Broken streetlights or visible infrastructure damage"
            or "bright light source" in image_text
        )

        has_manhole_text = (
            "manhole" in subcategory
            or "excavation" in subcategory
            or _contains_any(full_context_text, MANHOLE_MECHANISM_TERMS)
        )
        has_manhole_img = req.image_category == "Open drainage or exposed hazards"

        has_flood_text = (
            "drainage" in category
            or ("water supply" in category and _contains_any(full_context_text, FLOODING_MECHANISM_TERMS))
            or _contains_any(full_context_text, FLOODING_MECHANISM_TERMS)
        )
        has_flood_img = (
            req.image_category == "Flooding and water accumulation"
            or "standing water" in image_text
            or "reflective surface" in image_text
        )

        has_blockage_text = (
            "traffic" in category
            or "fallen tree" in subcategory
            or _contains_any(full_context_text, BLOCKAGE_MECHANISM_TERMS)
        )
        has_blockage_img = req.image_category == "Fallen trees or obstructions"

        has_pothole_or_road = "roads" in category or _contains_any(full_context_text, ("pothole", "crater"))
        has_infra_severe_text = (
            req.infrastructure_damage_level == "severe"
            or _contains_any(full_context_text, SEVERE_INFRA_TERMS)
        )
        has_infra_img = (
            req.image_category in ("Pothole and road surface damage", "Damaged public infrastructure")
            or "high structural edge density" in image_text
        )

        sensitive_from_location = _contains_any(location_text, SENSITIVE_AREA_TERMS)
        sensitive_from_text = _contains_any(combined_text, SENSITIVE_AREA_TERMS)
        is_sensitive_area = sensitive_from_location or sensitive_from_text

        traffic_from_location = req.traffic_impact == "high" or _contains_any(location_text, HIGH_TRAFFIC_AREA_TERMS)
        traffic_from_text = _contains_any(combined_text, HIGH_TRAFFIC_AREA_TERMS)
        is_high_traffic_area = traffic_from_location or traffic_from_text

        public_from_location = (
            req.public_exposure in ("moderate", "high")
            or _contains_any(location_text, PUBLIC_PLACE_TERMS)
        )
        public_from_text = _contains_any(combined_text, PUBLIC_PLACE_TERMS)
        is_public_place = public_from_location or public_from_text

        # 1. Electrical hazards
        elec_score = 0.0
        elec_sources: List[EvidenceSource] = []
        if has_elec_text:
            elec_score += 75.0
            elec_sources.append("text")
        if has_elec_img:
            elec_score += 25.0
            elec_sources.append("image")
        add_factor(
            "electrical_hazards",
            "Electrical Hazards",
            elec_score,
            "Active electrical hazard indicators (live cables, transformer sparks, or utility fault)."
            if elec_score > 0
            else "No electrical hazard indicators detected.",
            elec_sources,
        )

        # 2. Open manholes / uncovered pits
        manhole_score = 0.0
        manhole_sources: List[EvidenceSource] = []
        if has_manhole_text:
            manhole_score += 75.0
            manhole_sources.append("text")
        if has_manhole_img:
            manhole_score += 25.0
            manhole_sources.append("image")
        add_factor(
            "open_manholes",
            "Open Manholes & Unprotected Pits",
            manhole_score,
            "Uncovered manhole, open sewer chamber, or unbarricaded excavation pit indicated."
            if manhole_score > 0
            else "No open manhole or unbarricaded pit indicators detected.",
            manhole_sources,
        )

        # 3. Flooding
        flood_score = 0.0
        flood_sources: List[EvidenceSource] = []
        if has_flood_text:
            flood_score += 65.0
            flood_sources.append("text")
        if has_flood_img:
            flood_score += 30.0
            flood_sources.append("image")
        add_factor(
            "flooding",
            "Flooding & Water Accumulation",
            flood_score,
            "Flooding, pipe burst, or standing water/sewage overflow indicated."
            if flood_score > 0
            else "No flooding or water accumulation evidence.",
            flood_sources,
        )

        # 4. Road blockage
        blockage_score = 0.0
        blockage_sources: List[EvidenceSource] = []
        if has_blockage_text:
            blockage_score += 60.0
            blockage_sources.append("text")
        if has_blockage_img:
            blockage_score += 30.0
            blockage_sources.append("image")
        if req.traffic_impact == "high":
            blockage_score += 15.0
            if "location" not in blockage_sources:
                blockage_sources.append("location")
        add_factor(
            "road_blockage",
            "Road Blockage",
            blockage_score,
            "Carriageway obstruction, fallen tree, or signal outage affecting lane flow."
            if blockage_score > 0
            else "No significant road blockage indicated.",
            blockage_sources,
        )

        # 5. Severe infrastructure damage
        infra_score = 0.0
        infra_sources: List[EvidenceSource] = []
        if has_infra_severe_text:
            infra_score += 60.0
            infra_sources.append("text")
        elif req.infrastructure_damage_level == "moderate" or has_pothole_or_road or "streetlights" in category:
            infra_score += 35.0
            infra_sources.append("text")
        elif req.infrastructure_damage_level == "minor" or "parks" in category or "property" in category:
            infra_score += 15.0
            infra_sources.append("text")
        if has_infra_img:
            infra_score += 30.0
            infra_sources.append("image")
        add_factor(
            "severe_infrastructure_damage",
            "Infrastructure Damage Level",
            infra_score,
            "Structural infrastructure damage corroborated across description and/or visual texture."
            if infra_score > 0
            else "No structural infrastructure damage evidence provided.",
            infra_sources,
        )

        # 6. Risk of injury to people
        injury_score = 0.0
        injury_sources: List[EvidenceSource] = []
        if elec_score > 0 or manhole_score > 0 or "public safety" in category:
            injury_score += 70.0
            injury_sources.append("text")
        elif flood_score > 0 and elec_score > 0:
            injury_score = 95.0
        elif has_infra_severe_text or has_pothole_or_road:
            injury_score += 45.0
            injury_sources.append("text")
        if has_image_evidence and injury_score > 0:
            injury_score += 20.0
            injury_sources.append("image")
        add_factor(
            "injury_to_people",
            "Risk of Injury to People",
            injury_score,
            "Physical mechanism capable of causing bodily injury (shock, fall, collapse, or collision)."
            if injury_score > 0
            else "No concrete physical injury mechanism identified.",
            injury_sources,
        )

        # 7. Risk to vehicles
        vehicle_score = 0.0
        vehicle_sources: List[EvidenceSource] = []
        if has_pothole_or_road or blockage_score > 0 or flood_score >= 60:
            vehicle_score += 65.0 if (has_pothole_or_road or blockage_score >= 60) else 40.0
            vehicle_sources.append("text")
        if req.image_category in ("Pothole and road surface damage", "Flooding and water accumulation", "Fallen trees or obstructions"):
            vehicle_score += 25.0
            vehicle_sources.append("image")
        add_factor(
            "risk_to_vehicles",
            "Risk to Vehicles",
            vehicle_score,
            "Road surface hazard, lane obstruction, or flood depth impacting vehicular traffic."
            if vehicle_score > 0
            else "Minimal or no vehicle risk indicated.",
            vehicle_sources,
        )

        # 8. Risk to pedestrians
        ped_score = 0.0
        ped_sources: List[EvidenceSource] = []
        if (
            "footpath" in full_context_text
            or "sidewalk" in full_context_text
            or "pedestrian" in full_context_text
            or "zebra" in full_context_text
            or "streetlight" in category
            or elec_score > 0
            or manhole_score > 0
        ):
            ped_score += 65.0
            ped_sources.append("text")
        if has_location_context and (is_public_place or is_sensitive_area) and ped_score > 0:
            ped_score += 20.0
            ped_sources.append("location")
        if has_image_evidence and ped_score > 0:
            ped_score += 10.0
            ped_sources.append("image")
        add_factor(
            "risk_to_pedestrians",
            "Risk to Pedestrians",
            ped_score,
            "Hazard impacts pedestrian footpaths, crossings, dark walkways, or accessible street edges."
            if ped_score > 0
            else "No specific pedestrian exposure identified.",
            ped_sources,
        )

        # 9. Risk to children, elderly, or vulnerable people
        vuln_score = 0.0
        vuln_sources: List[EvidenceSource] = []
        if is_sensitive_area:
            vuln_score = 85.0 if (injury_score >= 45 or elec_score > 0 or manhole_score > 0 or flood_score > 0) else 50.0
            if sensitive_from_location:
                vuln_sources.append("location")
            if sensitive_from_text:
                vuln_sources.append("text")
        add_factor(
            "vulnerable_population",
            "Vulnerable Population Exposure (Children / Elderly)",
            vuln_score,
            "Located near a school, hospital, clinic, playground, or elder-care area."
            if vuln_score > 0
            else "No sensitive school, hospital, or elder-care proximity reported.",
            vuln_sources,
        )

        # 10. Public accessibility
        access_score = 0.0
        access_sources: List[EvidenceSource] = []
        if req.public_exposure == "high":
            access_score = 90.0
            access_sources.append("location")
        elif req.public_exposure == "moderate" or is_public_place:
            access_score = 60.0
            if public_from_location:
                access_sources.append("location")
            if public_from_text:
                access_sources.append("text")
        elif req.public_exposure == "low":
            access_score = 25.0
            access_sources.append("location")
        add_factor(
            "public_accessibility",
            "Public Accessibility & Exposure",
            access_score,
            f"Public footfall exposure assessed from street/location context ({req.public_exposure or 'public corridor'})."
            if access_score > 0
            else "Public exposure level not specified (treated neutrally).",
            access_sources,
        )

        # 11. Traffic density context
        traffic_score = 0.0
        traffic_sources: List[EvidenceSource] = []
        if is_high_traffic_area:
            traffic_score = 85.0
            if traffic_from_location:
                traffic_sources.append("location")
            if traffic_from_text:
                traffic_sources.append("text")
        elif req.traffic_impact == "moderate":
            traffic_score = 55.0
            traffic_sources.append("location")
        elif req.traffic_impact == "low":
            traffic_score = 25.0
            traffic_sources.append("location")
        add_factor(
            "traffic_density_context",
            "Traffic Density Context",
            traffic_score,
            "Arterial road, junction, transit station, or high-traffic impact context."
            if traffic_score > 0
            else "No high-traffic corridor context reported.",
            traffic_sources,
        )

        # 12. Supporting citizen reports & historical recurrence
        reports_score = 0.0
        report_sources: List[EvidenceSource] = []
        if req.supporting_reports_count > 0:
            reports_score += min(75.0, req.supporting_reports_count * 20.0)
            report_sources.append("reports")
        if req.similar_history_count > 0:
            reports_score += min(25.0, req.similar_history_count * 10.0)
            report_sources.append("history")
        add_factor(
            "supporting_reports",
            "Supporting Reports & Incident History",
            reports_score,
            f"Corroborated by {req.supporting_reports_count} additional citizen report(s) and {req.similar_history_count} similar historical incident(s)."
            if reports_score > 0
            else "No additional citizen corroboration or repeat history recorded.",
            report_sources,
        )

        raw_risk_score = round(
            min(100.0, sum(f.weighted_contribution for f in factors)),
            2,
        )

        # Safeguard: Dangerous/urgency keywords alone CANNOT trigger HIGH without independent corroboration
        # Independent contextual sources include: image, location (sensitive/traffic/high exposure), reports, history
        non_text_corroboration = len(substantive_sources - {"text"}) > 0
        only_hype_keywords = (
            any(term in combined_text for term in HYPE_ONLY_URGENCY_TERMS)
            and elec_score == 0
            and manhole_score == 0
            and flood_score == 0
            and not has_infra_severe_text
        )

        high_severity_capped = False
        effective_score = raw_risk_score

        if effective_score >= self.config.high_threshold and (not non_text_corroboration or only_hype_keywords):
            effective_score = round(self.config.high_threshold - 1.0, 2)
            high_severity_capped = True
            uncertainty_notes.append(
                "Capped below HIGH threshold because text claims lacked independent visual, location-context, or multi-report corroboration."
            )

        if effective_score >= self.config.high_threshold:
            severity: SeverityLevel = "HIGH"
        elif effective_score >= self.config.medium_threshold:
            severity = "MEDIUM"
        else:
            severity = "LOW"

        # Compute transparent confidence (never fake certainty when evidence is absent)
        text_conf = req.text_confidence if req.text_confidence is not None else 0.40
        evidence_coverage = (
            (0.45 * text_conf)
            + (0.25 * (1.0 if has_image_evidence else 0.25))
            + (0.20 * (1.0 if has_location_context else 0.30))
            + (0.10 * (1.0 if (req.supporting_reports_count > 0 or req.similar_history_count > 0) else 0.40))
        )
        if has_image_evidence and req.image_confidence is not None:
            evidence_coverage = (0.80 * evidence_coverage) + (0.20 * req.image_confidence)

        overall_confidence = round(max(0.15, min(0.98, evidence_coverage)), 4)

        borderline_high = abs(effective_score - self.config.high_threshold) <= 4.0
        borderline_med = abs(effective_score - self.config.medium_threshold) <= 4.0
        low_confidence = overall_confidence < self.config.review_confidence_threshold

        review_recommended = low_confidence or high_severity_capped or borderline_high or borderline_med
        review_reasons: List[str] = []
        if low_confidence:
            review_reasons.append(
                f"Overall evidence confidence ({overall_confidence:.2f}) is below review threshold ({self.config.review_confidence_threshold:.2f})."
            )
        if high_severity_capped:
            review_reasons.append(
                "Score was capped below HIGH due to missing non-text corroboration; verify field context."
            )
        if borderline_high or borderline_med:
            review_reasons.append("Risk score lies near a severity threshold boundary.")

        top_factors = sorted(
            [f for f in factors if f.weighted_contribution > 0],
            key=lambda f: f.weighted_contribution,
            reverse=True,
        )[:3]
        if top_factors:
            drivers = ", ".join(f"{f.label} ({f.score:.0f}/100)" for f in top_factors)
            summary_reason = (
                f"Assessed as {severity} (risk score {effective_score:.1f}/100) driven by: {drivers}."
            )
        else:
            summary_reason = (
                f"Assessed as {severity} (risk score {effective_score:.1f}/100) with minimal active hazard indicators."
            )
        if high_severity_capped:
            summary_reason += " Capped below HIGH pending corroborating visual, location, or citizen evidence."

        return RiskAssessmentResponse(
            risk_score=effective_score,
            severity=severity,
            db_severity=_to_db_severity(severity),
            factor_scores=factors,
            reason=summary_reason,
            confidence=overall_confidence,
            uncertainty_notes=uncertainty_notes,
            review_recommended=review_recommended,
            review_reason=" ".join(review_reasons) if review_reasons else None,
            corroborating_sources_count=len(substantive_sources),
            high_severity_capped=high_severity_capped,
            thresholds_used={
                "medium_threshold": self.config.medium_threshold,
                "high_threshold": self.config.high_threshold,
                "review_confidence_threshold": self.config.review_confidence_threshold,
            },
        )
