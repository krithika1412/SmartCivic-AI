import logging
from typing import Optional
import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, status

from app.core.config import Settings, get_settings
from app.core.security import validate_safe_id
from app.core.supabase_client import SupabaseBackendClient
from app.schemas.admin import AdminCreateStaffRequest, AdminCreateStaffResponse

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
        if not payload.department_id or not payload.zone_id or not (payload.designation and payload.designation.strip()):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Staff roles (officer, department_head, supervisor) require department_id, zone_id, and designation.",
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
        officer_rows = await client.upsert_rows(
            "officers",
            {
                "user_id": user_id,
                "department_id": payload.department_id,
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
