from datetime import datetime, timedelta, timezone
from typing import Optional
from fastapi import APIRouter, Body, Depends, Header, HTTPException, status

from app.api.routes.risk import require_authorized_staff
from app.core.config import Settings, get_settings
from app.core.security import sanitize_plain_text, validate_safe_id, verify_staff_complaint_scope
from app.core.supabase_client import SupabaseBackendClient
from app.ml.taxonomy import CIVIC_TAXONOMY, UNKNOWN_FALLBACK_CATEGORY, UNKNOWN_FALLBACK_SUBCATEGORY
from app.risk.schemas import RiskAssessmentRequest
from app.schemas.complaint import (
    AnalyzeTextRequest,
    AnalyzeTextResponse,
    ComplaintAnalysisRequest,
    ComplaintAnalysisResponse,
    ComplaintProcessResponse,
    CorroborateComplaintRequest,
    CorroborateComplaintResponse,
    ProcessComplaintPayload,
    RoutingRequest,
    RoutingResponse,
    StaffComplaintAssignRequest,
    StaffComplaintAssignResponse,
    WardLookupRequest,
    WardLookupResponse,
)
from app.schemas.duplicate import DuplicateCheckPayload
from app.services.analysis_service import AIAnalysisService
from app.services.duplicate_service import DuplicateDetectionService
from app.services.risk_service import RiskAssessmentService
from app.services.routing_service import CENTRAL_REVIEW_CODE, ComplaintRoutingService
from app.services.ward_service import WardMappingService

router = APIRouter(prefix="/api/v1", tags=["complaints-ai"])
nlp_router = APIRouter(tags=["nlp-classification"])


@nlp_router.post("/analyze-text", response_model=AnalyzeTextResponse)
async def analyze_text_endpoint(
    payload: AnalyzeTextRequest,
    settings: Settings = Depends(get_settings),
) -> AnalyzeTextResponse:
    """Analyze complaint title and description using the modular NLP classification engine."""
    service = AIAnalysisService(settings)
    return await service.analyze_text(payload)


async def require_authenticated_user(
    authorization: Optional[str] = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> tuple[str, SupabaseBackendClient]:
    """Validate Bearer JWT via Supabase Auth and return authenticated user_id + backend client."""
    client = SupabaseBackendClient(settings)
    if not client.is_configured:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Supabase backend credentials are not configured in ai-service/.env.",
        )
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Bearer authorization header.",
        )
    token = authorization.split(" ", 1)[1].strip()
    user = await client.get_user_from_token(token)
    if not user or not user.get("id"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session token.",
        )
    return str(user["id"]), client


@router.post("/analyze", response_model=ComplaintAnalysisResponse)
async def analyze_complaint(
    payload: ComplaintAnalysisRequest,
    settings: Settings = Depends(get_settings),
) -> ComplaintAnalysisResponse:
    """Run AI complaint analysis pipeline."""
    service = AIAnalysisService(settings)
    return await service.analyze_complaint(payload)


@router.post("/route", response_model=RoutingResponse)
async def route_complaint(payload: RoutingRequest) -> RoutingResponse:
    """Resolve department routing and SLA for a complaint."""
    service = ComplaintRoutingService()
    return await service.resolve_department(payload)


@router.post("/ward-lookup", response_model=WardLookupResponse)
async def lookup_ward(payload: WardLookupRequest) -> WardLookupResponse:
    """Resolve ward and zone from coordinates."""
    service = WardMappingService()
    return await service.lookup_ward_and_zone(payload)


IMAGE_TO_CIVIC_CATEGORY = {
    "Road potholes": ("Roads and potholes", "Deep pothole"),
    "Road cracks and damaged pavement": ("Roads and potholes", "Asphalt crack or cave-in"),
    "Pothole and road surface damage": ("Roads and potholes", "Deep pothole"),
    "Flooding and water accumulation": ("Drainage and sewage", "Waterlogging due to clogged culvert"),
    "Drainage blockage": ("Drainage and sewage", "Blocked stormwater drain"),
    "Water leakage": ("Water supply", "Drinking water pipe leakage"),
    "Garbage accumulation": ("Garbage and waste management", "Illegal dumping of debris or waste"),
    "Overflowing waste bins": ("Garbage and waste management", "Overflowing public dustbin"),
    "Damaged public infrastructure": ("Public safety hazards", "Collapsing retaining wall or structure"),
    "Fallen trees": ("Parks and public spaces", "Fallen tree or overhanging dangerous branch"),
    "Fallen trees or obstructions": ("Roads and potholes", "Asphalt crack or cave-in"),
    "Broken streetlights": ("Streetlights", "Damaged streetlight pole"),
    "Broken streetlights or visible infrastructure damage": ("Streetlights", "Damaged streetlight pole"),
    "Open drainage or exposed hazards": ("Drainage and sewage", "Blocked stormwater drain"),
}


@router.post("/complaints/{complaint_id}/process", response_model=ComplaintProcessResponse)
async def process_submitted_complaint(
    complaint_id: str,
    payload: Optional[ProcessComplaintPayload] = Body(default=None),
    auth_ctx: tuple[str, SupabaseBackendClient] = Depends(require_authenticated_user),
    settings: Settings = Depends(get_settings),
) -> ComplaintProcessResponse:
    """
    Server-side triage pipeline triggered after a citizen submits a complaint:
    1. Verifies the authenticated user owns the complaint.
    2. Runs AI category/severity classification (text NLP, image-only evidence, or combined).
    3. Identifies ward & zone from GPS coordinates (if provided).
    4. Resolves assigned department & SLA due_at on the server (never client-supplied).
    5. Updates complaint to 'triaged'/'assigned' and records a citizen notification.
    """
    user_id, client = auth_ctx
    validate_safe_id(complaint_id, "complaint_id")

    rows = await client.select(
        "complaints",
        select_cols="*",
        filters={"id": f"eq.{complaint_id}"},
        limit=1,
    )
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Complaint not found.")

    complaint = rows[0]
    if str(complaint.get("citizen_id")) != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not authorized to process this complaint.",
        )

    # Idempotency guard: prevent duplicate assignment/routing/notification writes on retries
    if complaint.get("status") not in (None, "", "submitted") and (
        complaint.get("assigned_department_id") is not None
        or complaint.get("routing_status") is not None
    ):
        existing_ward_code: Optional[str] = None
        existing_zone_code: Optional[str] = None
        if complaint.get("ward_id"):
            w_rows = await client.select(
                "wards",
                select_cols="ward_number,zones(zone_code)",
                filters={"id": f"eq.{complaint['ward_id']}"},
                limit=1,
            )
            if w_rows:
                existing_ward_code = w_rows[0].get("ward_number")
                existing_zone_code = (w_rows[0].get("zones") or {}).get("zone_code")

        existing_dept_code: Optional[str] = None
        existing_dept_name: Optional[str] = None
        if complaint.get("assigned_department_id"):
            d_rows = await client.select(
                "departments",
                select_cols="department_code,department_name",
                filters={"id": f"eq.{complaint['assigned_department_id']}"},
                limit=1,
            )
            if d_rows:
                existing_dept_code = d_rows[0].get("department_code")
                existing_dept_name = d_rows[0].get("department_name")

        return ComplaintProcessResponse(
            complaint_id=complaint_id,
            complaint_number=str(complaint.get("complaint_number") or ""),
            status=str(complaint.get("status") or "triaged"),
            category=str(complaint.get("category") or "Other civic issues"),
            severity=str(complaint.get("severity") or "Medium"),
            ai_confidence=complaint.get("ai_confidence"),
            needs_human_review=bool(complaint.get("needs_human_review")),
            ward_code=existing_ward_code,
            zone_code=existing_zone_code,
            assigned_department_code=existing_dept_code,
            assigned_department_name=existing_dept_name,
            assigned_officer_id=complaint.get("assigned_officer_id"),
            routing_status=complaint.get("routing_status"),
            routing_explanation=complaint.get("routing_explanation"),
            escalated=bool(complaint.get("is_priority")),
            due_at=complaint.get("due_at"),
            message="Complaint was already triaged and routed; duplicate assignment skipped.",
        )

    title_text = str(complaint.get("title") or "").strip()
    desc_text = str(complaint.get("description") or "").strip()
    has_text = len(title_text) >= 3 and len(desc_text) >= 5

    img_category = payload.image_category if payload else None
    img_confidence = payload.image_confidence if payload else None
    img_indicators = list(payload.visible_damage_indicators) if payload else []
    img_usable = payload.image_usable_count if payload else 0

    mapped_img = IMAGE_TO_CIVIC_CATEGORY.get(img_category or "")
    has_confident_image = bool(
        mapped_img and img_confidence is not None and img_confidence >= 0.55
    )

    # 1. AI Classification: combine NLP text and CV image evidence when available
    analysis_service = AIAnalysisService(settings)
    text_pred_category: Optional[str] = None
    text_pred_confidence: Optional[float] = None
    multimodal_conflict = False

    if has_text:
        nlp_result = await analysis_service.analyze_text(
            AnalyzeTextRequest(title=title_text, description=desc_text)
        )
        text_pred_category = nlp_result.predicted_category
        text_pred_confidence = nlp_result.confidence
        ai_cat = nlp_result.predicted_category
        ai_sub = nlp_result.predicted_subcategory
        ai_conf = nlp_result.confidence
        ai_fallback = nlp_result.fallback_used
        nlp_ver = nlp_result.model_version

        if ai_fallback and has_confident_image and mapped_img is not None:
            ai_cat, ai_sub = mapped_img
            ai_conf = round(float(img_confidence or 0.0), 4)
            ai_fallback = False
            nlp_ver = f"{nlp_ver}+cv_override"
        elif (
            not ai_fallback
            and has_confident_image
            and mapped_img is not None
            and float(img_confidence or 0.0) >= 0.65
            and mapped_img[0] != ai_cat
        ):
            multimodal_conflict = True
    else:
        if mapped_img and img_confidence is not None and img_confidence > 0:
            ai_cat, ai_sub = mapped_img
            ai_conf = round(float(img_confidence), 4)
            ai_fallback = False
        else:
            ai_cat = UNKNOWN_FALLBACK_CATEGORY
            ai_sub = UNKNOWN_FALLBACK_SUBCATEGORY
            ai_conf = 0.0
            ai_fallback = True
        nlp_ver = f"{settings.ai_nlp_model_version}:image_only"

    existing_cat = str(complaint.get("category") or "").strip()
    resolved_category = (
        existing_cat
        if existing_cat and existing_cat.lower() not in {"auto", "pending ai", "unspecified"}
        else ai_cat
    )
    if ai_cat not in CIVIC_TAXONOMY and resolved_category == UNKNOWN_FALLBACK_CATEGORY:
        ai_fallback = True

    # 2. Ward & Zone Identification from coordinates (never randomly assign a ward)
    ward_id = complaint.get("ward_id")
    zone_id = complaint.get("zone_id")
    ward_code: Optional[str] = None
    zone_code: Optional[str] = None
    location_verification_status = "manual_unverified"
    needs_location_verification = not bool(ward_id)

    if complaint.get("latitude") is not None and complaint.get("longitude") is not None:
        ward_service = WardMappingService()
        ward_result = await ward_service.lookup_ward_and_zone(
            WardLookupRequest(
                latitude=float(complaint["latitude"]),
                longitude=float(complaint["longitude"]),
            )
        )
        if ward_result.location_verified and ward_result.ward_code:
            ward_code = ward_result.ward_code
            zone_code = ward_result.zone_code
            location_verification_status = "verified_polygon"
            needs_location_verification = False
            if ward_result.ward_id and ward_result.zone_id:
                ward_id = ward_result.ward_id
                zone_id = ward_result.zone_id
            else:
                matched_wards = await client.select(
                    "wards",
                    select_cols="id,zone_id",
                    filters={"ward_number": f"eq.{ward_code}"},
                    limit=1,
                )
                if matched_wards:
                    ward_id = matched_wards[0]["id"]
                    zone_id = matched_wards[0]["zone_id"]
        else:
            # Outside supported polygons or missing boundaries: preserve manual ward if chosen, flag unverified
            location_verification_status = (
                "missing_boundaries"
                if ward_result.status == "unverified_no_boundaries"
                else "outside_boundaries"
            )
            needs_location_verification = True

    if ward_id and (not ward_code or not zone_id):
        ward_rows = await client.select(
            "wards",
            select_cols="ward_number,zone_id,zones(zone_code)",
            filters={"id": f"eq.{ward_id}"},
            limit=1,
        )
        if ward_rows:
            ward_code = ward_code or ward_rows[0].get("ward_number")
            zone_id = zone_id or ward_rows[0].get("zone_id")
            zone_code = zone_code or (ward_rows[0].get("zones") or {}).get("zone_code")

    # 3. Hybrid Risk & Severity Assessment (combining text + image modalities when available)
    risk_service = RiskAssessmentService(settings)
    risk_desc = desc_text if len(desc_text) >= 5 else "Image-only complaint submission without text description."
    risk_title = title_text if len(title_text) >= 3 else "Visual civic issue report"
    risk_result = await risk_service.assess_risk(
        RiskAssessmentRequest(
            title=risk_title,
            description=risk_desc,
            nlp_category=resolved_category,
            nlp_subcategory=ai_sub,
            text_confidence=ai_conf if has_text else None,
            image_category=img_category,
            image_confidence=img_confidence,
            visual_damage_indicators=img_indicators,
            image_usable_count=img_usable,
            latitude=complaint.get("latitude"),
            longitude=complaint.get("longitude"),
            ward_code=ward_code,
            zone_code=zone_code,
            address=complaint.get("address"),
        )
    )
    resolved_severity = risk_result.db_severity
    needs_manual_review = bool(
        risk_result.review_recommended or ai_fallback or multimodal_conflict
    )

    # 4. Automated Department & Local Officer Routing + SLA + Escalations
    routing_service = ComplaintRoutingService(settings)
    routing_result = await routing_service.route_and_notify(
        client=client,
        complaint_id=complaint_id,
        complaint_number=str(complaint["complaint_number"]),
        category=resolved_category,
        subcategory=complaint.get("subcategory") or ai_sub,
        severity=resolved_severity,
        ward_id=ward_id,
        ward_code=ward_code,
        zone_id=zone_id,
    )

    due_at = (datetime.now(timezone.utc) + timedelta(hours=routing_result.sla_hours)).isoformat()
    final_status = "assigned" if routing_result.officer_id else "triaged"
    now_iso = datetime.now(timezone.utc).isoformat()

    # 4b. Duplicate incident check (link high-confidence or suggest low-confidence to staff)
    duplicate_parent_id: Optional[str] = None
    duplicate_confidence: Optional[float] = None
    duplicate_review_status = "none"

    if has_text:
        try:
            dup_service = DuplicateDetectionService(settings)
            dup_res = await dup_service.check_duplicates(
                DuplicateCheckPayload(
                    title=title_text,
                    description=desc_text,
                    category=resolved_category,
                    subcategory=complaint.get("subcategory") or ai_sub,
                    latitude=complaint.get("latitude"),
                    longitude=complaint.get("longitude"),
                    ward_id=ward_id,
                    exclude_complaint_id=complaint_id,
                ),
                client=client,
            )
            if dup_res.candidates:
                top_dup = dup_res.candidates[0]
                duplicate_parent_id = top_dup.complaint_id
                duplicate_confidence = top_dup.similarity_score
                if top_dup.match_level == "high":
                    duplicate_review_status = "confirmed_duplicate"
                    primary_rows = await client.select(
                        "complaints",
                        select_cols="id,complaint_number,assigned_officer_id,supporting_reports_count,risk_score",
                        filters={"id": f"eq.{duplicate_parent_id}"},
                        limit=1,
                    )
                    if primary_rows:
                        p = primary_rows[0]
                        await client.update_rows(
                            "complaints",
                            {
                                "supporting_reports_count": int(p.get("supporting_reports_count") or 0) + 1,
                                "duplicate_review_status": "linked_primary",
                                "risk_score": min(100.0, float(p.get("risk_score") or 0) + 5.0),
                            },
                            filters={"id": f"eq.{duplicate_parent_id}"},
                        )
                        if p.get("assigned_officer_id"):
                            pri_off_rows = await client.select(
                                "officers",
                                select_cols="user_id",
                                filters={"id": f"eq.{p['assigned_officer_id']}", "is_active": "eq.true"},
                                limit=1,
                            )
                            if pri_off_rows and pri_off_rows[0].get("user_id"):
                                await client.insert_row(
                                    "notifications",
                                    {
                                        "user_id": pri_off_rows[0]["user_id"],
                                        "complaint_id": duplicate_parent_id,
                                        "title": f"Duplicate Complaint Linked: {p.get('complaint_number') or top_dup.complaint_number}",
                                        "message": (
                                            f"New complaint {complaint['complaint_number']} was linked as a confirmed duplicate "
                                            f"({int(round(top_dup.similarity_score * 100))}% match)."
                                        ),
                                        "notification_type": "alert",
                                        "target_role": "officer",
                                        "is_read": False,
                                    },
                                )
                    await client.insert_row(
                        "complaint_merge_history",
                        {
                            "primary_complaint_id": duplicate_parent_id,
                            "duplicate_complaint_id": complaint_id,
                            "confidence_score": duplicate_confidence,
                            "action": "linked_duplicate",
                            "notes": f"Linked during automated triage ({', '.join(top_dup.reasons)}).",
                        },
                    )
                else:
                    duplicate_review_status = "suggested_review"
                    await client.insert_row(
                        "complaint_merge_history",
                        {
                            "primary_complaint_id": duplicate_parent_id,
                            "duplicate_complaint_id": complaint_id,
                            "confidence_score": duplicate_confidence,
                            "action": "suggested_for_review",
                            "notes": f"Low-to-moderate duplicate match suggested for staff verification ({', '.join(top_dup.reasons)}).",
                        },
                    )
                    if routing_result.officer_id:
                        off_rows = await client.select(
                            "officers",
                            select_cols="user_id",
                            filters={"id": f"eq.{routing_result.officer_id}"},
                            limit=1,
                        )
                        if off_rows:
                            await client.insert_row(
                                "notifications",
                                {
                                    "user_id": off_rows[0]["user_id"],
                                    "complaint_id": complaint_id,
                                    "title": f"Potential Duplicate Suggestion: {complaint['complaint_number']}",
                                    "message": (
                                        f"Matches {top_dup.complaint_number} at "
                                        f"{int(round(top_dup.similarity_score * 100))}% similarity. Verify merge."
                                    ),
                                    "notification_type": "info",
                                    "target_role": "officer",
                                    "is_read": False,
                                },
                            )
        except Exception:
            pass

    # 5. Update complaint securely via service role (preserving separate ai_severity & model version audit)
    combined_model_version = f"{nlp_ver}+{settings.ai_risk_model_version}"
    update_payload = {
        "category": resolved_category,
        "subcategory": complaint.get("subcategory") or ai_sub,
        "severity": resolved_severity,
        "ai_severity": resolved_severity,
        "ai_confidence": ai_conf,
        "ai_model_version": combined_model_version,
        "risk_score": risk_result.risk_score,
        "needs_human_review": needs_manual_review,
        "risk_assessment": risk_result.model_dump(),
        "ward_id": ward_id,
        "zone_id": zone_id,
        "location_verification_status": location_verification_status,
        "needs_location_verification": needs_location_verification,
        "assigned_department_id": routing_result.department_id,
        "assigned_officer_id": routing_result.officer_id,
        "routing_status": routing_result.routing_status,
        "routing_explanation": routing_result.explanation,
        "duplicate_parent_id": duplicate_parent_id,
        "duplicate_confidence": duplicate_confidence,
        "duplicate_review_status": duplicate_review_status,
        "due_at": due_at,
        "status": final_status,
        "is_priority": resolved_severity == "High",
        "assigned_at": now_iso if routing_result.officer_id else None,
        "escalation_monitoring_started_at": now_iso if resolved_severity == "High" else None,
    }
    update_filters = {"id": f"eq.{complaint_id}"}
    if complaint.get("status") == "submitted":
        update_filters["status"] = "eq.submitted"
    await client.update_rows("complaints", update_payload, filters=update_filters)

    # Audit log of AI model version and outputs (non-blocking)
    try:
        await client.insert_row(
            "ai_inference_logs",
            {
                "complaint_id": complaint_id,
                "model_version": combined_model_version,
                "predicted_category": resolved_category,
                "predicted_subcategory": complaint.get("subcategory") or ai_sub,
                "predicted_severity": resolved_severity,
                "confidence": ai_conf,
                "risk_score": risk_result.risk_score,
                "fallback_used": ai_fallback,
                "needs_human_review": needs_manual_review,
            },
        )
    except Exception:
        pass

    # 6. Notify citizen of AI analysis completion & routing (strictly target_role='citizen')
    await client.insert_row(
        "notifications",
        {
            "user_id": user_id,
            "complaint_id": complaint_id,
            "title": f"AI Analysis Completed: {complaint['complaint_number']}",
            "message": f"Classified as {resolved_category} ({resolved_severity}, risk {risk_result.risk_score}/100).",
            "notification_type": "info",
            "target_role": "citizen",
            "is_read": False,
        },
    )
    await client.insert_row(
        "notifications",
        {
            "user_id": user_id,
            "complaint_id": complaint_id,
            "title": f"Complaint {complaint['complaint_number']} {final_status.title()}",
            "message": (
                f"Categorized as {resolved_category} ({resolved_severity}) and routed to {routing_result.department_name}."
                if routing_result.department_name
                else f"Categorized as {resolved_category} ({resolved_severity}) and queued for central routing review."
            ),
            "notification_type": "assignment" if routing_result.officer_id else "status_update",
            "target_role": "citizen",
            "is_read": False,
        },
    )

    return ComplaintProcessResponse(
        complaint_id=complaint_id,
        complaint_number=str(complaint["complaint_number"]),
        status=final_status,
        category=resolved_category,
        severity=resolved_severity,
        ai_confidence=ai_conf,
        text_predicted_category=text_pred_category,
        text_confidence=text_pred_confidence,
        image_predicted_category=img_category,
        image_confidence=round(float(img_confidence), 4) if img_confidence is not None else None,
        needs_human_review=needs_manual_review,
        ward_code=ward_code,
        zone_code=zone_code,
        assigned_department_code=routing_result.department_code,
        assigned_department_name=routing_result.department_name,
        assigned_officer_id=routing_result.officer_id,
        routing_status=routing_result.routing_status,
        routing_explanation=routing_result.explanation,
        escalated=routing_result.escalated,
        due_at=due_at,
        message="AI analysis, hybrid risk assessment, ward mapping, and automated routing completed.",
    )


@router.post("/complaints/corroborate", response_model=CorroborateComplaintResponse)
async def corroborate_existing_complaint(
    payload: CorroborateComplaintRequest,
    auth_ctx: tuple[str, SupabaseBackendClient] = Depends(require_authenticated_user),
) -> CorroborateComplaintResponse:
    """
    Allow an authenticated citizen to support/corroborate an existing complaint by its
    human-readable complaint_number without exposing the original reporter's private data.
    """
    user_id, client = auth_ctx
    target_number = payload.complaint_number.strip().upper()
    validate_safe_id(target_number, "complaint_number")

    rows = await client.select(
        "complaints",
        select_cols="id,complaint_number,status,risk_score,supporting_reports_count,assigned_officer_id",
        filters={"complaint_number": f"eq.{target_number}"},
        limit=1,
    )
    if not rows:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No active complaint found with number {target_number}.",
        )

    target = rows[0]
    if target.get("status") in ("closed", "rejected"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Complaint {target_number} is already {target['status']} and cannot accept new reports.",
        )

    cleaned_desc = sanitize_plain_text(payload.additional_description) or ""
    if len(cleaned_desc) < 5:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Supporting description must contain at least 5 valid characters.",
        )

    await client.insert_row(
        "complaint_reports",
        {
            "complaint_id": target["id"],
            "citizen_id": user_id,
            "additional_description": cleaned_desc,
        },
    )

    current_risk = float(target.get("risk_score") or 0)
    updated_risk = min(100.0, current_risk + 5.0)
    updated_reports_count = int(target.get("supporting_reports_count") or 0) + 1
    await client.update_rows(
        "complaints",
        {
            "risk_score": updated_risk,
            "supporting_reports_count": updated_reports_count,
            "duplicate_review_status": "linked_primary",
        },
        filters={"id": f"eq.{target['id']}"},
    )
    await client.insert_row(
        "complaint_merge_history",
        {
            "primary_complaint_id": target["id"],
            "duplicate_complaint_id": None,
            "merged_by": user_id,
            "confidence_score": 1.0,
            "action": "corroborated_report",
            "notes": "Citizen attached a supporting report to the existing primary incident.",
        },
    )

    if target.get("assigned_officer_id"):
        try:
            off_rows = await client.select(
                "officers",
                select_cols="user_id",
                filters={"id": f"eq.{target['assigned_officer_id']}", "is_active": "eq.true"},
                limit=1,
            )
            if off_rows and off_rows[0].get("user_id"):
                await client.insert_row(
                    "notifications",
                    {
                        "user_id": off_rows[0]["user_id"],
                        "complaint_id": target["id"],
                        "title": f"Supporting Report Received: {target_number}",
                        "message": f"A citizen added supporting evidence ({updated_reports_count} total supporting reports).",
                        "notification_type": "alert",
                        "target_role": "officer",
                        "is_read": False,
                    },
                )
        except Exception:
            pass

    return CorroborateComplaintResponse(
        complaint_number=target_number,
        status=str(target["status"]),
        message=f"Your supporting report has been attached to {target_number}.",
    )


@router.post("/complaints/{complaint_id}/assign", response_model=StaffComplaintAssignResponse)
async def assign_complaint_officer(
    complaint_id: str,
    payload: StaffComplaintAssignRequest,
    staff_ctx: tuple[str, str, SupabaseBackendClient] = Depends(require_authorized_staff),
) -> StaffComplaintAssignResponse:
    """
    Authorized Department Head, Supervisor, or Admin officer assignment/reassignment:
    - Enforces actor complaint scope and target officer activity, role, department hierarchy, and ward/zone scope.
    - Preserves operational sub-departments (e.g. DEPT-ROADS) when assigning an officer in parent DEPT-PWD.
    - Synchronizes complaints.routing_status = 'assigned' and records an authoritative routing_history entry.
    """
    staff_user_id, staff_role, client = staff_ctx
    if staff_role not in {"department_head", "supervisor", "admin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only authorized Department Heads, Supervisors, or Administrators may assign officers.",
        )

    validate_safe_id(complaint_id, "complaint_id")
    target_officer_id = validate_safe_id(payload.officer_id, "officer_id")
    pending_reassign_id = (
        validate_safe_id(payload.pending_reassignment_id, "pending_reassignment_id")
        if payload.pending_reassignment_id
        else None
    )

    cleaned_reason = sanitize_plain_text(payload.reason) or ""
    if len(cleaned_reason) < 5:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Provide an assignment reason (minimum 5 characters).",
        )

    comp_rows = await client.select(
        "complaints",
        select_cols="*",
        filters={"id": f"eq.{complaint_id}"},
        limit=1,
    )
    if not comp_rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Complaint not found.")
    comp = comp_rows[0]

    await verify_staff_complaint_scope(
        client=client,
        staff_user_id=staff_user_id,
        role=staff_role,
        complaint=comp,
    )

    if staff_role == "department_head" and not comp.get("assigned_department_id"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Complaint has no assigned department within your scope.",
        )

    if staff_role == "supervisor" and not comp.get("zone_id"):
        escalations = await client.select(
            "complaint_escalations",
            select_cols="id",
            filters={"complaint_id": f"eq.{complaint_id}", "escalated_to": f"eq.{staff_user_id}"},
            limit=1,
        )
        if not escalations:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Supervisor cannot assign officers to unzoned complaints without zone verification.",
            )

    target_rows = await client.select(
        "officers",
        select_cols="id,user_id,department_id,ward_id,zone_id,designation,is_active",
        filters={"id": f"eq.{target_officer_id}"},
        limit=1,
    )
    if not target_rows or target_rows[0].get("is_active") is not True or not target_rows[0].get("department_id"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Selected officer must be active and mapped to a department.",
        )
    target_off = target_rows[0]

    target_users = await client.select(
        "users",
        select_cols="id,full_name,role",
        filters={"id": f"eq.{target_off['user_id']}"},
        limit=1,
    )
    if not target_users or target_users[0].get("role") != "officer":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Target account must hold the active field officer role.",
        )
    target_name = str(target_users[0].get("full_name") or target_off.get("designation") or "Officer")

    all_depts = await client.select(
        "departments",
        select_cols="id,department_code,department_name,main_department_id,is_active",
    )
    dept_by_id = {str(d["id"]): d for d in all_depts}

    def _dept_in_scope(child_id: Optional[str], scope_id: Optional[str]) -> bool:
        if not child_id or not scope_id:
            return False
        if child_id == scope_id:
            return True
        child = dept_by_id.get(str(child_id))
        return bool(child and child.get("main_department_id") == scope_id)

    target_dept_id = str(target_off["department_id"])
    comp_dept_id = str(comp["assigned_department_id"]) if comp.get("assigned_department_id") else None

    if staff_role == "department_head":
        actor_offs = await client.select(
            "officers",
            select_cols="id,department_id,is_active",
            filters={"user_id": f"eq.{staff_user_id}", "is_active": "eq.true"},
            limit=1,
        )
        actor_dept_id = str(actor_offs[0]["department_id"]) if actor_offs and actor_offs[0].get("department_id") else None
        if not _dept_in_scope(target_dept_id, actor_dept_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Department head cannot assign complaints to officers outside their department hierarchy.",
            )

    if staff_role == "supervisor":
        if not comp.get("zone_id") or target_off.get("zone_id") != comp.get("zone_id"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Target officer zone does not match complaint zone scope.",
            )
        if target_off.get("ward_id") and comp.get("ward_id") and target_off.get("ward_id") != comp.get("ward_id"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Target officer ward does not match complaint ward scope.",
            )

        sup_assignments = await client.select(
            "supervisor_assignments",
            select_cols="zone_id,ward_id,department_id,is_active",
            filters={"user_id": f"eq.{staff_user_id}"},
        )
        active_sas = [sa for sa in sup_assignments if sa.get("is_active") is True]
        if active_sas:
            officer_in_sup_scope = any(
                sa.get("zone_id") == target_off.get("zone_id")
                and (sa.get("ward_id") is None or sa.get("ward_id") == target_off.get("ward_id"))
                and (sa.get("department_id") is None or _dept_in_scope(target_dept_id, sa.get("department_id")))
                for sa in active_sas
            )
        else:
            sup_offs = await client.select(
                "officers",
                select_cols="zone_id,ward_id,department_id,is_active",
                filters={"user_id": f"eq.{staff_user_id}", "is_active": "eq.true"},
            )
            officer_in_sup_scope = any(
                so.get("zone_id") == target_off.get("zone_id")
                and (so.get("ward_id") is None or so.get("ward_id") == target_off.get("ward_id"))
                and (so.get("department_id") is None or _dept_in_scope(target_dept_id, so.get("department_id")))
                for so in sup_offs
            )
        if not officer_in_sup_scope:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Target officer lies outside your authorized supervisor zone/ward/department scope.",
            )

    comp_dept_obj = dept_by_id.get(comp_dept_id) if comp_dept_id else None
    is_central_review_comp = bool(comp_dept_obj and comp_dept_obj.get("department_code") == CENTRAL_REVIEW_CODE)
    if staff_role in {"department_head", "supervisor"} and comp_dept_id and not is_central_review_comp:
        if not (_dept_in_scope(comp_dept_id, target_dept_id) or _dept_in_scope(target_dept_id, comp_dept_id)):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Target officer department does not belong to the complaint's department hierarchy.",
            )

    preserve_sub_dept = bool(
        comp_dept_id
        and comp_dept_obj
        and comp_dept_obj.get("is_active", True)
        and not is_central_review_comp
        and comp_dept_obj.get("main_department_id") == target_dept_id
    )
    next_assigned_department_id = comp_dept_id if preserve_sub_dept else target_dept_id

    current_status = str(comp.get("status") or "submitted")
    next_status = "assigned" if current_status in {"submitted", "triaged"} else current_status
    now_iso = datetime.now(timezone.utc).isoformat()
    actor_label = {
        "department_head": "Department Head",
        "supervisor": "Zone Supervisor",
        "admin": "System Administrator",
    }[staff_role]
    designation = str(target_off.get("designation") or "Officer")
    explanation = f"Manually assigned to {target_name} ({designation}) by {actor_label}: {cleaned_reason}"

    updated_rows = await client.update_rows(
        "complaints",
        {
            "assigned_officer_id": target_officer_id,
            "assigned_department_id": next_assigned_department_id,
            "status": next_status,
            "routing_status": "assigned",
            "routing_explanation": explanation,
            "assigned_at": comp.get("assigned_at") or now_iso,
            "reassignment_requested": False,
            "reassignment_reason": None,
        },
        filters={"id": f"eq.{complaint_id}"},
    )
    updated_complaint = updated_rows[0] if updated_rows else {
        **comp,
        "assigned_officer_id": target_officer_id,
        "assigned_department_id": next_assigned_department_id,
        "status": next_status,
        "routing_status": "assigned",
        "routing_explanation": explanation,
    }

    if pending_reassign_id:
        await client.update_rows(
            "complaint_reassignments",
            {"status": "approved", "reviewed_by": staff_user_id},
            filters={"id": f"eq.{pending_reassign_id}"},
        )
    elif comp.get("reassignment_requested"):
        await client.update_rows(
            "complaint_reassignments",
            {"status": "approved", "reviewed_by": staff_user_id},
            filters={"complaint_id": f"eq.{complaint_id}", "status": "eq.pending"},
        )

    await client.insert_row(
        "routing_history",
        {
            "complaint_id": complaint_id,
            "category": str(comp.get("category") or "Other civic issues"),
            "subcategory": comp.get("subcategory"),
            "ward_id": comp.get("ward_id"),
            "zone_id": comp.get("zone_id"),
            "department_id": next_assigned_department_id,
            "officer_id": target_officer_id,
            "fallback_officer_id": None,
            "routing_status": "assigned",
            "routing_priority": None,
            "used_fallback": False,
            "escalated": bool(comp.get("is_priority")),
            "explanation": explanation,
        },
    )

    await client.insert_row(
        "complaint_history",
        {
            "complaint_id": complaint_id,
            "changed_by": staff_user_id,
            "old_status": current_status,
            "new_status": next_status,
            "remarks": f"Assigned/Reassigned to {target_name} ({designation}): {cleaned_reason}",
        },
    )

    await client.insert_row(
        "notifications",
        {
            "user_id": target_off["user_id"],
            "complaint_id": complaint_id,
            "title": f"Ticket Assigned: {comp.get('complaint_number')}",
            "message": f"{comp.get('title')} — {cleaned_reason}",
            "notification_type": "assignment",
            "target_role": "officer",
            "is_read": False,
        },
    )
    await client.insert_row(
        "notifications",
        {
            "user_id": comp["citizen_id"],
            "complaint_id": complaint_id,
            "title": f"Officer Assigned for {comp.get('complaint_number')}",
            "message": f"Your complaint has been assigned to {target_name} ({designation}).",
            "notification_type": "assignment",
            "target_role": "citizen",
            "is_read": False,
        },
    )

    return StaffComplaintAssignResponse(
        complaint=updated_complaint,
        routing_status="assigned",
        assigned_department_id=next_assigned_department_id,
        assigned_officer_id=target_officer_id,
        message=f"Assigned {comp.get('complaint_number')} to {target_name}.",
    )
