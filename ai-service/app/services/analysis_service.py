import logging

from app.core.config import Settings
from app.ml.model_loader import get_complaint_classifier
from app.ml.taxonomy import CIVIC_TAXONOMY, UNKNOWN_FALLBACK_CATEGORY, UNKNOWN_FALLBACK_SUBCATEGORY
from app.schemas.complaint import (
    AlternativeCategoryItem,
    AnalyzeTextRequest,
    AnalyzeTextResponse,
    ComplaintAnalysisRequest,
    ComplaintAnalysisResponse,
)

logger = logging.getLogger(__name__)

HIGH_SEVERITY_TERMS = (
    "accident",
    "urgent",
    "emergency",
    "danger",
    "hazard",
    "live wire",
    "exposed live",
    "exposed cable",
    "sparking",
    "flood",
    "burst",
    "contaminated",
    "collapse",
    "collapsing",
    "cave-in",
    "injury",
    "skid",
    "electrocution",
)

LOW_SEVERITY_TERMS = ("minor", "cosmetic", "small", "bench", "trimming", "inquiry", "hours", "paint")


class AIAnalysisService:
    """AI complaint analysis service delegating classification to a replaceable NLP model."""

    DEFAULT_CONFIDENCE_THRESHOLD = 0.25

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    def is_configured(self) -> bool:
        return True

    @staticmethod
    def estimate_priority(title: str, description: str) -> str:
        text = f"{title} {description}".lower()
        if any(term in text for term in HIGH_SEVERITY_TERMS):
            return "High"
        if any(term in text for term in LOW_SEVERITY_TERMS):
            return "Low"
        return "Medium"

    async def analyze_text(
        self,
        payload: AnalyzeTextRequest,
        confidence_threshold: float = DEFAULT_CONFIDENCE_THRESHOLD,
    ) -> AnalyzeTextResponse:
        """Run supervised NLP classification (with output validation, confidence threshold, and downtime fallback)."""
        model_version = self.settings.ai_nlp_model_version
        priority = self.estimate_priority(payload.title, payload.description)

        try:
            classifier = get_complaint_classifier()
            prediction = classifier.predict(
                title=payload.title,
                description=payload.description,
                confidence_threshold=confidence_threshold,
            )
            raw_cat = str(prediction.predicted_category or "").strip()
            valid_category = raw_cat if raw_cat in CIVIC_TAXONOMY else UNKNOWN_FALLBACK_CATEGORY
            valid_sub = (
                str(prediction.predicted_subcategory or "").strip() or UNKNOWN_FALLBACK_SUBCATEGORY
            )
            clamped_conf = max(0.0, min(1.0, float(prediction.confidence)))
            fallback_used = bool(
                prediction.fallback_used
                or raw_cat not in CIVIC_TAXONOMY
                or clamped_conf < confidence_threshold
            )
            cat_def = CIVIC_TAXONOMY[valid_category]

            return AnalyzeTextResponse(
                predicted_category=valid_category,
                predicted_subcategory=valid_sub,
                confidence=round(clamped_conf, 4),
                alternative_categories=[
                    AlternativeCategoryItem(
                        category=alt.category if alt.category in CIVIC_TAXONOMY else UNKNOWN_FALLBACK_CATEGORY,
                        confidence=round(max(0.0, min(1.0, float(alt.confidence))), 4),
                    )
                    for alt in prediction.alternative_categories
                ],
                keywords=list(prediction.keywords or [])[:8],
                reason=str(prediction.reason or "Classified via NLP model."),
                model_type=str(prediction.model_type or "tfidf_logreg"),
                confidence_threshold=confidence_threshold,
                fallback_used=fallback_used,
                suggested_priority=priority,
                suggested_department_code=cat_def.department_code,
                model_version=model_version,
            )
        except Exception as exc:
            logger.exception("NLP model inference failed; degrading safely: %s", type(exc).__name__)
            fallback_def = CIVIC_TAXONOMY[UNKNOWN_FALLBACK_CATEGORY]
            return AnalyzeTextResponse(
                predicted_category=UNKNOWN_FALLBACK_CATEGORY,
                predicted_subcategory=UNKNOWN_FALLBACK_SUBCATEGORY,
                confidence=0.0,
                alternative_categories=[],
                keywords=[],
                reason="AI classifier unavailable; safely routed to general review fallback.",
                model_type="fallback_safe_mode",
                confidence_threshold=confidence_threshold,
                fallback_used=True,
                suggested_priority=priority,
                suggested_department_code=fallback_def.department_code,
                model_version=f"{model_version}:fallback",
            )

    async def analyze_complaint(self, payload: ComplaintAnalysisRequest) -> ComplaintAnalysisResponse:
        """Analyze complaint text and metadata using the NLP classifier."""
        nlp_result = await self.analyze_text(
            AnalyzeTextRequest(title=payload.title, description=payload.description)
        )
        return ComplaintAnalysisResponse(
            status="analyzed",
            suggested_category=nlp_result.predicted_category,
            suggested_priority=nlp_result.suggested_priority,
            suggested_department_code=nlp_result.suggested_department_code,
            confidence=nlp_result.confidence,
            message=nlp_result.reason,
        )
