import logging
from typing import Optional
import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, status

from app.core.config import Settings, get_settings
from app.core.security import validate_safe_id
from app.core.supabase_client import SupabaseBackendClient
from app.schemas.admin import (
    AdminCreateStaffRequest,
    AdminCreateStaffResponse,
    BulkOfficerCreateRequest,
    BulkOfficerCreateResponse,
    BulkOfficerPlanRequest,
    BulkOfficerPreviewResponse,
    BulkOfficerVerificationReport,
    TestCredentialsCreateResponse,
    TestCredentialsPreviewResponse,
)
from app.services.bulk_officer_service import (
    execute_bulk_ward_officers_creation,
    get_bulk_officer_verification_report,
    preview_bulk_ward_officers,
)
from app.services.test_credentials_service import (
    execute_test_credentials_provisioning,
    preview_test_credentials,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/admin", tags=["admin-auth"])

STAFF_ROLES = {"officer", "department_head", "supervisor"}


async def require_verified_admin(
    authorization: Optional[str] = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> tuple[str, SupabaseBackendClient]:
    """Verify caller JWT with Supabase Auth and confirm database role == 'admin'."""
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
    auth_user = await client.get_user_from_token(token)
    if not auth_user or not auth_user.get("id"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication session.",
        )

    db_users = await client.select(
        "users",
        select_cols="id,role",
        filters={"id": f"eq.{auth_user['id']}"},
        limit=1,
    )
    if not db_users or db_users[0].get("role") != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only database-verified administrators may provision staff accounts.",
        )

    return str(auth_user["id"]), client


@router.post("/staff", response_model=AdminCreateStaffResponse, status_code=status.HTTP_201_CREATED)
async def create_staff_account(
    payload: AdminCreateStaffRequest,
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
) -> AdminCreateStaffResponse:
    """Create an email-confirmed user account and assign verified DB role & officer scope."""
    _, client = admin_ctx

    if payload.role in STAFF_ROLES:
        requires_dept = payload.role in {"officer", "department_head"}
        if (
            not payload.zone_id
            or not (payload.designation and payload.designation.strip())
            or (requires_dept and not payload.department_id)
        ):
            detail = (
                "Supervisors require zone_id and designation (department_id is optional for zone-wide access)."
                if payload.role == "supervisor"
                else "Officers and department heads require department_id, zone_id, and designation."
            )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=detail,
            )
        if payload.ward_id:
            ward_rows = await client.select(
                "wards",
                select_cols="id,zone_id,is_active",
                filters={"id": f"eq.{payload.ward_id}"},
                limit=1,
            )
            if ward_rows and ward_rows[0].get("zone_id") and str(ward_rows[0]["zone_id"]) != str(payload.zone_id):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Selected ward does not belong to the specified zone.",
                )

    try:
        created_user = await client.create_auth_user(
            email=payload.email.strip().lower(),
            password=payload.password,
            full_name=payload.full_name.strip(),
            phone=payload.phone.strip() if payload.phone else None,
        )
    except httpx.HTTPStatusError as exc:
        logger.warning("Admin staff creation upstream error (status=%s)", exc.response.status_code)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unable to provision staff account. Verify email uniqueness and password requirements.",
        ) from exc

    user_id = str(created_user["id"])

    # Ensure public.users row has the admin-assigned verified role
    await client.upsert_rows(
        "users",
        {
            "id": user_id,
            "full_name": payload.full_name.strip(),
            "email": payload.email.strip().lower(),
            "phone": payload.phone.strip() if payload.phone else None,
            "role": payload.role,
        },
        on_conflict="id",
    )

    officer_id: Optional[str] = None
    if payload.role in STAFF_ROLES:
        resolved_dept_id = payload.department_id.strip() if payload.department_id else None
        officer_rows = await client.upsert_rows(
            "officers",
            {
                "user_id": user_id,
                "department_id": resolved_dept_id,
                "zone_id": payload.zone_id,
                "ward_id": payload.ward_id or None,
                "designation": payload.designation.strip() if payload.designation else "Staff Officer",
                "availability_status": "available",
                "escalation_supervisor_id": payload.escalation_supervisor_id or None,
                "is_active": True,
            },
            on_conflict="user_id",
        )
        if officer_rows:
            officer_id = str(officer_rows[0]["id"])

        if payload.role == "supervisor":
            existing_assignments = await client.select(
                "supervisor_assignments",
                select_cols="id,zone_id,ward_id,department_id,is_active",
                filters={"user_id": f"eq.{user_id}"},
            )
            target_ward = payload.ward_id or None
            matched_id: Optional[str] = None
            stale_active_ids: list[str] = []
            for row in existing_assignments:
                is_match = (
                    row.get("zone_id") == payload.zone_id
                    and row.get("ward_id") == target_ward
                    and row.get("department_id") == resolved_dept_id
                )
                if is_match:
                    matched_id = str(row["id"])
                elif row.get("is_active"):
                    stale_active_ids.append(str(row["id"]))

            for stale_id in stale_active_ids:
                await client.update_rows(
                    "supervisor_assignments",
                    {"is_active": False},
                    {"id": f"eq.{stale_id}"},
                )

            if matched_id:
                await client.update_rows(
                    "supervisor_assignments",
                    {"is_active": True},
                    {"id": f"eq.{matched_id}"},
                )
            else:
                await client.insert_row(
                    "supervisor_assignments",
                    {
                        "user_id": user_id,
                        "zone_id": payload.zone_id,
                        "ward_id": target_ward,
                        "department_id": resolved_dept_id,
                        "is_active": True,
                    },
                )

    return AdminCreateStaffResponse(
        user_id=user_id,
        email=payload.email.strip().lower(),
        full_name=payload.full_name.strip(),
        role=payload.role,
        officer_id=officer_id,
        message=f"Account created and assigned verified role '{payload.role}'.",
    )


@router.post("/users/{user_id}/reset-access")
async def reset_user_account_access(
    user_id: str,
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
) -> dict[str, str]:
    """Admin-only secure account access reset (dispatches Supabase Auth recovery flow)."""
    validate_safe_id(user_id, "user_id")
    _, client = admin_ctx
    rows = await client.select(
        "users",
        select_cols="id,email,full_name",
        filters={"id": f"eq.{user_id}"},
        limit=1,
    )
    if not rows or not rows[0].get("email"):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User account not found.")

    target_email = str(rows[0]["email"])
    try:
        await client.send_password_recovery(target_email)
    except httpx.HTTPStatusError as exc:
        logger.warning("Password recovery dispatch upstream error (status=%s)", exc.response.status_code)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Failed to trigger secure password recovery email.",
        ) from exc

    return {
        "user_id": user_id,
        "email": target_email,
        "message": f"Secure password recovery link sent to {target_email}.",
    }


@router.post("/staff/bulk-officers/preview", response_model=BulkOfficerPreviewResponse)
async def preview_bulk_officers_endpoint(
    payload: BulkOfficerPlanRequest,
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
) -> BulkOfficerPreviewResponse:
    """Preview one officer account per active department_ward_mapping without modifying Supabase."""
    _, client = admin_ctx
    return await preview_bulk_ward_officers(
        client,
        email_domain=payload.email_domain,
        email_prefix=payload.email_prefix,
    )


@router.post("/staff/bulk-officers/create", response_model=BulkOfficerCreateResponse, status_code=status.HTTP_201_CREATED)
async def create_bulk_officers_endpoint(
    payload: BulkOfficerCreateRequest,
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
) -> BulkOfficerCreateResponse:
    """Provision missing ward-department officer accounts after explicit admin confirmation."""
    if not payload.confirm:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Explicit admin confirmation (confirm=true) is required before bulk officer creation.",
        )
    _, client = admin_ctx
    return await execute_bulk_ward_officers_creation(
        client,
        email_domain=payload.email_domain,
        email_prefix=payload.email_prefix,
    )


@router.get("/staff/bulk-officers/verification-report", response_model=BulkOfficerVerificationReport)
async def bulk_officers_verification_report_endpoint(
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
) -> BulkOfficerVerificationReport:
    """Return ward and department active officer counts against department_ward_mapping."""
    _, client = admin_ctx
    return await get_bulk_officer_verification_report(client)


@router.post("/test-credentials/preview", response_model=TestCredentialsPreviewResponse)
async def preview_test_credentials_endpoint(
    payload: BulkOfficerPlanRequest,
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
) -> TestCredentialsPreviewResponse:
    """Preview officer & zone-wide supervisor test accounts checked against auth.users & public.users."""
    _, client = admin_ctx
    try:
        return await preview_test_credentials(
            client,
            email_domain=payload.email_domain,
            email_prefix=payload.email_prefix,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.post(
    "/test-credentials/create",
    response_model=TestCredentialsCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_test_credentials_endpoint(
    payload: BulkOfficerCreateRequest,
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
) -> TestCredentialsCreateResponse:
    """Create missing test credentials for officers & supervisors and verify auth login + RLS permissions."""
    if not payload.confirm:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Explicit admin confirmation (confirm=true) is required before provisioning test credentials.",
        )
    _, client = admin_ctx
    try:
        return await execute_test_credentials_provisioning(
            client,
            email_domain=payload.email_domain,
            email_prefix=payload.email_prefix,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
