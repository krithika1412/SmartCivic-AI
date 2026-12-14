from datetime import datetime, timezone
from typing import Any, Dict, Literal, Optional
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from app.api.routes.complaints import require_authenticated_user
from app.api.routes.risk import require_authorized_staff
from app.core.security import sanitize_plain_text, validate_safe_id, verify_staff_complaint_scope
from app.core.supabase_client import SupabaseBackendClient

router = APIRouter(prefix="/api/v1", tags=["resolution-verification"])


class CitizenVerificationRequest(BaseModel):
    verification_outcome: Literal["accepted", "partially_resolved", "not_resolved"]
    rating: int = Field(..., ge=1, le=5)
    feedback_text: Optional[str] = Field(default=None, max_length=2000)
    reopen_if_not_resolved: bool = True


class CitizenVerificationResponse(BaseModel):
    feedback_id: str
    complaint_id: str
    verification_outcome: str
    resolution_cycle: int
    reopened_complaint: bool
    new_complaint_status: str
    supervisor_review_status: str
    notified_staff_count: int
    message: str


class SupervisorDisputeReviewRequest(BaseModel):
    decision: Literal["confirmed_reopen", "closed_after_review"]
    notes: str = Field(..., min_length=5, max_length=1500)


class SupervisorResolutionVerificationRequest(BaseModel):
    decision: Literal["approved", "rejected"]
    remarks: Optional[str] = Field(default=None, max_length=1500)
    reassign_officer_id: Optional[str] = None


class SupervisorResolutionVerificationResponse(BaseModel):
    complaint_id: str
    complaint_number: str
    decision: str
    new_status: str
    supervisor_verification_status: str
    assigned_officer_id: Optional[str] = None
    verified_at: str
    message: str


@router.post(
    "/complaints/{complaint_id}/verify-resolution",
    response_model=CitizenVerificationResponse,
    status_code=status.HTTP_201_CREATED,
)
async def verify_complaint_resolution(
    complaint_id: str,
    payload: CitizenVerificationRequest,
    auth_ctx: tuple[str, SupabaseBackendClient] = Depends(require_authenticated_user),
) -> CitizenVerificationResponse:
    """
    Authorized citizen resolution verification & feedback handler:
    - Enforces complaint ownership & post-resolution status
    - Prevents duplicate feedback within the same resolution cycle
    - Records outcome ('accepted', 'partially_resolved', 'not_resolved') and 1-5 rating
    - Reopens unresolved issues according to rules and notifies assigned department & supervisor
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

    comp = rows[0]
    if str(comp.get("citizen_id")) != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the reporting citizen is authorized to verify resolution or submit feedback.",
        )

    current_status = str(comp.get("status") or "")
    sup_ver_status = str(comp.get("supervisor_verification_status") or "not_requested")
    if current_status not in {"resolved", "closed"} or sup_ver_status == "pending":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Resolution verification unlocks only after Supervisor Verification approval.",
        )

    cleaned_notes = sanitize_plain_text(payload.feedback_text) or ""
    if payload.verification_outcome in {"not_resolved", "partially_resolved"} and len(cleaned_notes) < 5:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Enter comments (minimum 5 characters) explaining why the issue is unresolved or partial.",
        )

    cycle = int(comp.get("resolution_cycle") or 1)
    existing_fb = await client.select(
        "complaint_feedback",
        select_cols="id,resolution_cycle",
        filters={
            "complaint_id": f"eq.{complaint_id}",
            "citizen_id": f"eq.{user_id}",
            "resolution_cycle": f"eq.{cycle}",
        },
        limit=1,
    )
    if existing_fb:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Feedback has already been submitted for this resolution cycle.",
        )

    should_reopen = payload.verification_outcome == "not_resolved" and payload.reopen_if_not_resolved
    if should_reopen:
        next_status = "reopened"
        supervisor_status = "pending_review"
    elif payload.verification_outcome == "partially_resolved":
        next_status = current_status
        supervisor_status = "pending_review"
    else:
        next_status = "closed"
        supervisor_status = "none"

    fb_rows = await client.insert_row(
        "complaint_feedback",
        {
            "complaint_id": complaint_id,
            "citizen_id": user_id,
            "rating": payload.rating,
            "feedback_text": cleaned_notes or None,
            "verification_outcome": payload.verification_outcome,
            "resolution_cycle": cycle,
            "reopened_complaint": should_reopen,
            "supervisor_review_status": supervisor_status,
        },
    )
    feedback_id = str(fb_rows[0]["id"]) if fb_rows else "recorded"

    reopen_count = int(comp.get("reopen_count") or 0) + (1 if should_reopen else 0)
    await client.update_rows(
        "complaints",
        {
            "status": next_status,
            "citizen_verification_status": payload.verification_outcome,
            "reopen_count": reopen_count,
        },
        filters={"id": f"eq.{complaint_id}"},
    )

    remark = (
        f"Citizen verification (cycle {cycle}): {payload.verification_outcome.replace('_', ' ')} "
        f"(rating {payload.rating}/5)."
        + (f" {cleaned_notes}" if cleaned_notes else "")
    )
    await client.insert_row(
        "complaint_history",
        {
            "complaint_id": complaint_id,
            "changed_by": user_id,
            "old_status": current_status,
            "new_status": next_status,
            "remarks": remark,
        },
    )

    notified_staff_count = 0
    if payload.verification_outcome in {"not_resolved", "partially_resolved"}:
        notified_staff_count = await _notify_department_and_supervisor(
            client=client,
            comp=comp,
            should_reopen=should_reopen,
            remark=remark,
        )

    return CitizenVerificationResponse(
        feedback_id=feedback_id,
        complaint_id=complaint_id,
        verification_outcome=payload.verification_outcome,
        resolution_cycle=cycle,
        reopened_complaint=should_reopen,
        new_complaint_status=next_status,
        supervisor_review_status=supervisor_status,
        notified_staff_count=notified_staff_count,
        message=(
            "Complaint reopened and assigned department/supervisor notified."
            if should_reopen
            else "Resolution verification and feedback recorded."
        ),
    )


@router.post("/supervisor/disputes/{feedback_id}/review")
async def review_disputed_resolution(
    feedback_id: str,
    payload: SupervisorDisputeReviewRequest,
    staff_ctx: tuple[str, str, SupabaseBackendClient] = Depends(require_authorized_staff),
) -> Dict[str, Any]:
    """Allow Supervisors or Admins to review disputed ('not_resolved' / 'partially_resolved') resolutions."""
    validate_safe_id(feedback_id, "feedback_id")
    staff_user_id, role, client = staff_ctx
    if role not in {"supervisor", "admin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only Supervisors or Administrators may adjudicate disputed resolutions.",
        )

    fb_rows = await client.select(
        "complaint_feedback",
        select_cols="*",
        filters={"id": f"eq.{feedback_id}"},
        limit=1,
    )
    if not fb_rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Feedback record not found.")

    fb = fb_rows[0]
    comp_id = str(fb["complaint_id"])
    comp_rows = await client.select(
        "complaints",
        select_cols="*",
        filters={"id": f"eq.{comp_id}"},
        limit=1,
    )
    if not comp_rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Complaint not found.")
    comp = comp_rows[0]
    await verify_staff_complaint_scope(
        client=client,
        staff_user_id=staff_user_id,
        role=role,
        complaint=comp,
    )
    cleaned_review_notes = sanitize_plain_text(payload.notes) or payload.notes.strip()

    now_iso = datetime.now(timezone.utc).isoformat()
    await client.update_rows(
        "complaint_feedback",
        {
            "supervisor_review_status": payload.decision,
            "supervisor_reviewed_by": staff_user_id,
            "supervisor_review_notes": cleaned_review_notes,
            "supervisor_reviewed_at": now_iso,
        },
        filters={"id": f"eq.{feedback_id}"},
    )

    next_status = "reopened" if payload.decision == "confirmed_reopen" else "closed"
    if str(comp.get("status")) != next_status:
        await client.update_rows(
            "complaints",
            {"status": next_status},
            filters={"id": f"eq.{comp_id}"},
        )

    await client.insert_row(
        "complaint_history",
        {
            "complaint_id": comp_id,
            "changed_by": staff_user_id,
            "old_status": comp.get("status"),
            "new_status": next_status,
            "remarks": f"Supervisor dispute review ({payload.decision.replace('_', ' ')}): {cleaned_review_notes}",
        },
    )

    await client.insert_row(
        "notifications",
        {
            "user_id": comp["citizen_id"],
            "complaint_id": comp_id,
            "title": f"Supervisor Reviewed Verification: {comp.get('complaint_number')}",
            "message": cleaned_review_notes,
            "notification_type": "status_update",
            "target_role": "citizen",
            "is_read": False,
        },
    )

    if comp.get("assigned_officer_id"):
        off_rows = await client.select(
            "officers",
            select_cols="user_id",
            filters={"id": f"eq.{comp['assigned_officer_id']}", "is_active": "eq.true"},
            limit=1,
        )
        if off_rows and off_rows[0].get("user_id"):
            await client.insert_row(
                "notifications",
                {
                    "user_id": off_rows[0]["user_id"],
                    "complaint_id": comp_id,
                    "title": f"Supervisor Escalation Response: {comp.get('complaint_number')}",
                    "message": (
                        f"Supervisor decision ({payload.decision.replace('_', ' ')}): {cleaned_review_notes}"
                    ),
                    "notification_type": "escalation" if next_status == "reopened" else "status_update",
                    "target_role": "officer",
                    "is_read": False,
                },
            )

    return {
        "feedback_id": feedback_id,
        "complaint_id": comp_id,
        "supervisor_review_status": payload.decision,
        "complaint_status": next_status,
        "message": f"Dispute marked {payload.decision.replace('_', ' ')}.",
    }


@router.post(
    "/supervisor/complaints/{complaint_id}/verify-resolution",
    response_model=SupervisorResolutionVerificationResponse,
)
async def supervisor_verify_complaint_resolution(
    complaint_id: str,
    payload: SupervisorResolutionVerificationRequest,
    staff_ctx: tuple[str, str, SupabaseBackendClient] = Depends(require_authorized_staff),
) -> SupervisorResolutionVerificationResponse:
    """
    Allow an active, scope-verified Supervisor or Admin to approve ('resolved') or
    reject ('reopened' with mandatory remarks & optional reassignment) an officer's
    completed field work.
    """
    validate_safe_id(complaint_id, "complaint_id")
    staff_user_id, role, client = staff_ctx
    if role not in {"supervisor", "admin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only authorized Supervisors or Administrators may verify or reject completed work.",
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
        role=role,
        complaint=comp,
    )

    current_status = str(comp.get("status") or "")
    if payload.decision == "approved":
        if current_status not in {"awaiting_verification", "resolved", "in_progress", "escalated"}:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Cannot approve resolution while complaint status is '{current_status}'.",
            )
    else:
        if current_status not in {"awaiting_verification", "resolved", "closed", "escalated"}:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Cannot reject resolution while complaint status is '{current_status}'.",
            )

    cleaned_remarks = sanitize_plain_text(payload.remarks) or ""
    if payload.decision == "rejected" and len(cleaned_remarks) < 5:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Mandatory supervisor remarks (minimum 5 characters) are required when rejecting a resolution.",
        )

    effective_remarks = cleaned_remarks or "Supervisor verified completed work and resolution evidence."
    now_iso = datetime.now(timezone.utc).isoformat()
    assigned_officer_id = comp.get("assigned_officer_id")
    assigned_dept_id = comp.get("assigned_department_id")

    if payload.decision == "rejected" and payload.reassign_officer_id:
        target_off_id = validate_safe_id(payload.reassign_officer_id, "reassign_officer_id")
        target_rows = await client.select(
            "officers",
            select_cols="id,user_id,department_id,ward_id,zone_id,designation,is_active",
            filters={"id": f"eq.{target_off_id}"},
            limit=1,
        )
        if not target_rows or not target_rows[0].get("is_active"):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Selected reassignment officer is inactive or does not exist.",
            )
        target_off = target_rows[0]
        target_users = await client.select(
            "users",
            select_cols="id,role",
            filters={"id": f"eq.{target_off['user_id']}"},
            limit=1,
        )
        if not target_users or target_users[0].get("role") != "officer":
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Reassignment target must hold the field officer role.",
            )
        if comp.get("zone_id") and target_off.get("zone_id") != comp.get("zone_id"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot reassign complaint to an officer outside its zone.",
            )
        if (
            comp.get("ward_id")
            and target_off.get("ward_id") is not None
            and target_off.get("ward_id") != comp.get("ward_id")
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot reassign complaint to an officer assigned to a different ward.",
            )
        assigned_officer_id = target_off["id"]
        if target_off.get("department_id"):
            assigned_dept_id = target_off["department_id"]

    next_status = "closed" if payload.decision == "approved" else "reopened"
    comp_number = str(comp.get("complaint_number") or complaint_id)

    update_fields: Dict[str, Any] = {
        "status": next_status,
        "supervisor_verification_status": payload.decision,
        "supervisor_verified_by": staff_user_id,
        "supervisor_verified_at": now_iso,
        "supervisor_verification_remarks": effective_remarks,
        "resolved_at": (comp.get("resolved_at") or now_iso) if payload.decision == "approved" else None,
        "assigned_officer_id": assigned_officer_id,
        "assigned_department_id": assigned_dept_id,
    }
    await client.update_rows("complaints", update_fields, filters={"id": f"eq.{complaint_id}"})

    history_remark = (
        f"Supervisor verified and completed complaint: {effective_remarks}"
        if payload.decision == "approved"
        else f"Supervisor rejected resolution and reopened: {effective_remarks}"
    )
    await client.insert_row(
        "complaint_history",
        {
            "complaint_id": complaint_id,
            "changed_by": staff_user_id,
            "old_status": current_status,
            "new_status": next_status,
            "remarks": history_remark,
        },
    )

    if payload.decision == "approved":
        await client.insert_row(
            "notifications",
            {
                "user_id": comp["citizen_id"],
                "complaint_id": complaint_id,
                "title": f"Complaint Verified & Completed: {comp_number}",
                "message": (
                    f"Your complaint {comp_number} ({comp.get('category', 'Civic issue')}) has been "
                    f"successfully verified and completed by the Zone Supervisor. Remarks: {effective_remarks}. "
                    "Please review the resolution details and provide your feedback."
                ),
                "notification_type": "resolution",
                "target_role": "citizen",
                "is_read": False,
            },
        )
        await client.insert_row(
            "notifications",
            {
                "user_id": comp["citizen_id"],
                "complaint_id": complaint_id,
                "title": f"Feedback Requested: {comp_number}",
                "message": "Supervisor verification is complete. Please rate and verify the completed repair.",
                "notification_type": "feedback_request",
                "target_role": "citizen",
                "is_read": False,
            },
        )
    else:
        await client.insert_row(
            "notifications",
            {
                "user_id": comp["citizen_id"],
                "complaint_id": complaint_id,
                "title": f"Rework Ordered After Inspection: {comp_number}",
                "message": f"Supervisor requested additional field rework before closing {comp_number}: {effective_remarks}",
                "notification_type": "status_update",
                "target_role": "citizen",
                "is_read": False,
            },
        )

    if assigned_officer_id:
        off_rows = await client.select(
            "officers",
            select_cols="user_id,is_active",
            filters={"id": f"eq.{assigned_officer_id}", "is_active": "eq.true"},
            limit=1,
        )
        if off_rows and off_rows[0].get("user_id"):
            await client.insert_row(
                "notifications",
                {
                    "user_id": off_rows[0]["user_id"],
                    "complaint_id": complaint_id,
                    "title": (
                        f"Work Approved by Supervisor: {comp_number}"
                        if payload.decision == "approved"
                        else f"Action Required — Verification Rejected: {comp_number}"
                    ),
                    "message": effective_remarks,
                    "notification_type": "status_update" if payload.decision == "approved" else "escalation",
                    "target_role": "officer",
                    "is_read": False,
                },
            )

    return SupervisorResolutionVerificationResponse(
        complaint_id=complaint_id,
        complaint_number=comp_number,
        decision=payload.decision,
        new_status=next_status,
        supervisor_verification_status=payload.decision,
        assigned_officer_id=assigned_officer_id,
        verified_at=now_iso,
        message=(
            f"Resolution verified and citizen notified for {comp_number}."
            if payload.decision == "approved"
            else f"Resolution rejected and complaint reopened for rework ({comp_number})."
        ),
    )


async def _notify_department_and_supervisor(
    *,
    client: SupabaseBackendClient,
    comp: Dict[str, Any],
    should_reopen: bool,
    remark: str,
) -> int:
    officers = await client.select(
        "officers",
        select_cols="id,user_id,department_id,zone_id,escalation_supervisor_id,is_active",
        filters={"is_active": "eq.true"},
    )
    users = await client.select("users", select_cols="id,role")
    role_by_uid = {u["id"]: u["role"] for u in users}
    try:
        sup_assignments = await client.select(
            "supervisor_assignments",
            select_cols="user_id,zone_id,ward_id,department_id,is_active",
        )
    except Exception:
        sup_assignments = []

    dept_id = comp.get("assigned_department_id")
    zone_id = comp.get("zone_id")
    ward_id = comp.get("ward_id")
    assigned_off_id = comp.get("assigned_officer_id")

    recipients: Dict[str, str] = {}
    for o in officers:
        uid = str(o["user_id"])
        urole = role_by_uid.get(uid)
        if assigned_off_id and o.get("id") == assigned_off_id:
            recipients[uid] = "officer"
            if o.get("escalation_supervisor_id"):
                recipients.setdefault(str(o["escalation_supervisor_id"]), "supervisor")
        elif urole == "department_head" and dept_id and o.get("department_id") == dept_id:
            recipients.setdefault(uid, "department_head")
        elif urole == "supervisor" and (zone_id is not None and o.get("zone_id") == zone_id):
            recipients.setdefault(uid, "supervisor")

    for sa in sup_assignments:
        if sa.get("is_active") is not True:
            continue
        uid = str(sa["user_id"])
        if role_by_uid.get(uid) != "supervisor":
            continue
        if zone_id is not None and sa.get("zone_id") == zone_id:
            if sa.get("ward_id") is not None and sa.get("ward_id") != ward_id:
                continue
            if sa.get("department_id") is not None and sa.get("department_id") != dept_id:
                continue
            recipients.setdefault(uid, "supervisor")

    comp_num = str(comp.get("complaint_number") or comp["id"])
    title = (
        f"Complaint Reopened by Citizen: {comp_num}"
        if should_reopen
        else f"Disputed Partial Resolution: {comp_num}"
    )
    notif_type = "escalation" if should_reopen else "alert"

    for uid, target_role in recipients.items():
        await client.insert_row(
            "notifications",
            {
                "user_id": uid,
                "complaint_id": comp["id"],
                "title": title,
                "message": remark,
                "notification_type": notif_type,
                "target_role": target_role,
                "is_read": False,
            },
        )

    return len(recipients)
