from typing import Optional
from fastapi import APIRouter, Depends, Header, HTTPException, status

from app.api.routes.admin import require_verified_admin
from app.core.config import Settings, get_settings
from app.core.security import validate_safe_id
from app.core.supabase_client import SupabaseBackendClient
from app.risk.schemas import (
    RiskAssessmentRequest,
    RiskAssessmentResponse,
    RiskEngineConfigSchema,
    SeverityOverrideRequest,
    SeverityOverrideResponse,
    UpdateRiskConfigRequest,
)
from app.services.risk_service import RiskAssessmentService

router = APIRouter(tags=["risk-severity-engine"])

AUTHORIZED_STAFF_ROLES = {"officer", "department_head", "supervisor", "admin"}


async def require_authorized_staff(
    authorization: Optional[str] = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> tuple[str, str, SupabaseBackendClient]:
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
    role = db_users[0].get("role") if db_users else None
    if role not in AUTHORIZED_STAFF_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only authorized municipal staff or administrators may adjust complaint severity.",
        )

    return str(auth_user["id"]), str(role), client


@router.post("/assess-risk", response_model=RiskAssessmentResponse)
@router.post("/api/v1/assess-risk", response_model=RiskAssessmentResponse)
async def assess_risk_endpoint(
    payload: RiskAssessmentRequest,
    settings: Settings = Depends(get_settings),
) -> RiskAssessmentResponse:
    """Evaluate multi-modal risk factors and calculate transparent 0-100 risk score and severity."""
    service = RiskAssessmentService(settings)
    return await service.assess_risk(payload)


@router.get("/api/v1/risk-config", response_model=RiskEngineConfigSchema)
async def get_risk_config(
    settings: Settings = Depends(get_settings),
) -> RiskEngineConfigSchema:
    """Return active configurable severity thresholds and risk factor weights."""
    service = RiskAssessmentService(settings)
    return await service.get_active_config()


@router.put("/api/v1/admin/risk-config", response_model=RiskEngineConfigSchema)
async def update_risk_config(
    payload: UpdateRiskConfigRequest,
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
    settings: Settings = Depends(get_settings),
) -> RiskEngineConfigSchema:
    """Admin-only endpoint to update severity thresholds and risk factor weights."""
    admin_user_id, _ = admin_ctx
    service = RiskAssessmentService(settings)
    try:
        return await service.update_config(admin_user_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.patch("/api/v1/complaints/{complaint_id}/severity", response_model=SeverityOverrideResponse)
async def override_complaint_severity(
    complaint_id: str,
    payload: SeverityOverrideRequest,
    staff_ctx: tuple[str, str, SupabaseBackendClient] = Depends(require_authorized_staff),
    settings: Settings = Depends(get_settings),
) -> SeverityOverrideResponse:
    """Allow authorized staff to adjust complaint severity with a recorded reason, preserving AI severity."""
    validate_safe_id(complaint_id, "complaint_id")
    staff_user_id, staff_role, client = staff_ctx
    service = RiskAssessmentService(settings)
    result = await service.override_complaint_severity(
        complaint_id=complaint_id,
        staff_user_id=staff_user_id,
        staff_role=staff_role,
        payload=payload,
        client=client,
    )
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Complaint not found.")
    return result
