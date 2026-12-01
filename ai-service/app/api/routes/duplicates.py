from typing import Any, Dict, List
from fastapi import APIRouter, Depends, HTTPException, status

from app.api.routes.admin import require_verified_admin
from app.api.routes.complaints import require_authenticated_user
from app.api.routes.risk import require_authorized_staff
from app.core.config import Settings, get_settings
from app.core.security import validate_safe_id, verify_staff_complaint_scope
from app.core.supabase_client import SupabaseBackendClient
from app.schemas.duplicate import (
    DuplicateCheckPayload,
    DuplicateCheckResultResponse,
    DuplicateConfigSchema,
    MergeHistoryItem,
    OfficerDuplicateOverviewResponse,
    StaffMergeDecisionRequest,
    SupportingReportSummary,
    UpdateDuplicateConfigRequest,
)
from app.services.duplicate_service import DuplicateDetectionService

router = APIRouter(prefix="/api/v1", tags=["duplicate-detection"])


@router.get("/duplicate-config", response_model=DuplicateConfigSchema)
async def get_duplicate_config(
    settings: Settings = Depends(get_settings),
) -> DuplicateConfigSchema:
    """Return active configurable duplicate detection thresholds."""
    service = DuplicateDetectionService(settings)
    return await service.get_active_config()


@router.put("/admin/duplicate-config", response_model=DuplicateConfigSchema)
async def update_duplicate_config(
    payload: UpdateDuplicateConfigRequest,
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
    settings: Settings = Depends(get_settings),
) -> DuplicateConfigSchema:
    """Admin-only endpoint to update duplicate similarity and spatial distance thresholds."""
    admin_user_id, client = admin_ctx
    service = DuplicateDetectionService(settings)
    try:
        return await service.update_config(admin_user_id, payload, client=client)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.post("/check-duplicates", response_model=DuplicateCheckResultResponse)
async def check_duplicates_endpoint(
    payload: DuplicateCheckPayload,
    auth_ctx: tuple[str, SupabaseBackendClient] = Depends(require_authenticated_user),
    settings: Settings = Depends(get_settings),
) -> DuplicateCheckResultResponse:
    """
    Detect potentially duplicate civic incidents using NLP, category, GPS distance, ward, and time window.
    Requires authenticated session and redacts exact street addresses from citizen responses.
    """
    _, client = auth_ctx
    service = DuplicateDetectionService(settings)
    result = await service.check_duplicates(payload, client=client)
    # Redact street-level addresses in citizen duplicate suggestions to protect original reporter privacy
    for cand in result.candidates:
        cand.address = None
    return result


@router.get(
    "/officer/complaints/{complaint_id}/duplicates",
    response_model=OfficerDuplicateOverviewResponse,
)
async def get_officer_duplicate_overview(
    complaint_id: str,
    staff_ctx: tuple[str, str, SupabaseBackendClient] = Depends(require_authorized_staff),
) -> OfficerDuplicateOverviewResponse:
    """
    Return primary incident details, anonymized supporting citizen reports & linked duplicates,
    duplicate confidence, and merge history for staff verification.
    """
    validate_safe_id(complaint_id, "complaint_id")
    staff_user_id, staff_role, client = staff_ctx

    rows = await client.select(
        "complaints",
        select_cols="*",
        filters={"id": f"eq.{complaint_id}"},
        limit=1,
    )
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Complaint not found.")

    current = rows[0]
    await verify_staff_complaint_scope(
        client=client,
        staff_user_id=staff_user_id,
        role=staff_role,
        complaint=current,
    )
    primary_id = str(current.get("duplicate_parent_id") or current["id"])

    if primary_id != str(current["id"]):
        primary_rows = await client.select(
            "complaints",
            select_cols="*",
            filters={"id": f"eq.{primary_id}"},
            limit=1,
        )
        primary = primary_rows[0] if primary_rows else current
    else:
        primary = current

    # Linked duplicate complaints (never expose citizen_id / PII)
    linked_dups = await client.select(
        "complaints",
        select_cols="id,complaint_number,title,description,status,duplicate_confidence,duplicate_review_status,created_at",
        filters={"duplicate_parent_id": f"eq.{primary_id}"},
        order="created_at.desc",
    )

    # Corroborating citizen reports on primary complaint (anonymized)
    reports = await client.select(
        "complaint_reports",
        select_cols="id,additional_description,created_at",
        filters={"complaint_id": f"eq.{primary_id}"},
        order="created_at.desc",
    )

    merge_history_rows = await client.select(
        "complaint_merge_history",
        select_cols="id,primary_complaint_id,duplicate_complaint_id,confidence_score,action,notes,created_at",
        filters={"primary_complaint_id": f"eq.{primary_id}"},
        order="created_at.desc",
    )

    supporting_items: List[SupportingReportSummary] = []
    counter = 1
    for dup in linked_dups:
        supporting_items.append(
            SupportingReportSummary(
                source_type="linked_duplicate",
                reporter_label=f"Citizen Reporter #{counter}",
                complaint_number=dup.get("complaint_number"),
                title=dup.get("title"),
                description=str(dup.get("description", "")),
                status=dup.get("status"),
                duplicate_confidence=dup.get("duplicate_confidence"),
                created_at=str(dup.get("created_at", "")),
            )
        )
        counter += 1

    for rep in reports:
        supporting_items.append(
            SupportingReportSummary(
                source_type="corroboration_report",
                reporter_label=f"Citizen Reporter #{counter}",
                complaint_number=primary.get("complaint_number"),
                title="Supporting Incident Observation",
                description=str(rep.get("additional_description", "")),
                status=primary.get("status"),
                duplicate_confidence=None,
                created_at=str(rep.get("created_at", "")),
            )
        )
        counter += 1

    sanitized_primary: Dict[str, Any] = {
        k: v
        for k, v in primary.items()
        if k != "citizen_id"
    }

    total_supporting = max(
        int(primary.get("supporting_reports_count") or 0),
        len(supporting_items),
    )

    return OfficerDuplicateOverviewResponse(
        primary_complaint=sanitized_primary,
        supporting_reports_count=total_supporting,
        duplicate_confidence=current.get("duplicate_confidence") or primary.get("duplicate_confidence"),
        duplicate_review_status=str(
            current.get("duplicate_review_status")
            or primary.get("duplicate_review_status")
            or "none"
        ),
        supporting_items=supporting_items,
        merge_history=[MergeHistoryItem(**mh) for mh in merge_history_rows],
    )


@router.post("/officer/complaints/{complaint_id}/merge-decision")
async def staff_merge_decision(
    complaint_id: str,
    payload: StaffMergeDecisionRequest,
    staff_ctx: tuple[str, str, SupabaseBackendClient] = Depends(require_authorized_staff),
) -> dict:
    """Allow authorized staff to confirm or dismiss a duplicate suggestion and log merge history."""
    validate_safe_id(complaint_id, "complaint_id")
    staff_user_id, staff_role, client = staff_ctx

    rows = await client.select(
        "complaints",
        select_cols="id,complaint_number,duplicate_parent_id,duplicate_confidence,duplicate_review_status,assigned_department_id,assigned_officer_id,ward_id,zone_id",
        filters={"id": f"eq.{complaint_id}"},
        limit=1,
    )
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Complaint not found.")

    target = rows[0]
    await verify_staff_complaint_scope(
        client=client,
        staff_user_id=staff_user_id,
        role=staff_role,
        complaint=target,
    )
    primary_id = str(payload.primary_complaint_id or target.get("duplicate_parent_id") or "")

    if payload.action == "confirm":
        if not primary_id or primary_id == complaint_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A valid primary_complaint_id is required to confirm a duplicate merge.",
            )
        validate_safe_id(primary_id, "primary_complaint_id")

        primary_rows = await client.select(
            "complaints",
            select_cols="id,supporting_reports_count,risk_score",
            filters={"id": f"eq.{primary_id}"},
            limit=1,
        )
        if not primary_rows:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Primary complaint not found.")

        primary = primary_rows[0]
        await client.update_rows(
            "complaints",
            {
                "duplicate_parent_id": primary_id,
                "duplicate_review_status": "confirmed_duplicate",
            },
            filters={"id": f"eq.{complaint_id}"},
        )
        await client.update_rows(
            "complaints",
            {
                "supporting_reports_count": int(primary.get("supporting_reports_count") or 0) + 1,
                "duplicate_review_status": "linked_primary",
                "risk_score": min(100.0, float(primary.get("risk_score") or 0) + 5.0),
            },
            filters={"id": f"eq.{primary_id}"},
        )
        await client.insert_row(
            "complaint_merge_history",
            {
                "primary_complaint_id": primary_id,
                "duplicate_complaint_id": complaint_id,
                "merged_by": staff_user_id,
                "confidence_score": target.get("duplicate_confidence"),
                "action": "staff_confirmed_merge",
                "notes": payload.notes or "Staff confirmed duplicate incident merge.",
            },
        )
        return {
            "status": "confirmed_duplicate",
            "primary_complaint_id": primary_id,
            "message": "Duplicate merge confirmed and supporting report count updated.",
        }

    # Dismiss suggestion (keep separate independent incident)
    await client.update_rows(
        "complaints",
        {
            "duplicate_parent_id": None,
            "duplicate_review_status": "dismissed",
        },
        filters={"id": f"eq.{complaint_id}"},
    )
    if primary_id:
        await client.insert_row(
            "complaint_merge_history",
            {
                "primary_complaint_id": primary_id,
                "duplicate_complaint_id": complaint_id,
                "merged_by": staff_user_id,
                "confidence_score": target.get("duplicate_confidence"),
                "action": "staff_dismissed",
                "notes": payload.notes or "Staff dismissed duplicate suggestion; kept as separate incident.",
            },
        )
    return {
        "status": "dismissed",
        "message": "Duplicate suggestion dismissed; complaint remains independent.",
    }
