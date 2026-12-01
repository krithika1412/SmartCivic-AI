from datetime import datetime, timezone
from typing import Any, Dict, Optional

from app.core.config import Settings, get_settings
from app.core.security import verify_staff_complaint_scope
from app.core.supabase_client import SupabaseBackendClient
from app.risk.engine import DEFAULT_FACTOR_WEIGHTS, HybridRiskEngine
from app.risk.schemas import (
    DbSeverityLevel,
    RiskAssessmentRequest,
    RiskAssessmentResponse,
    RiskEngineConfigSchema,
    SeverityOverrideRequest,
    SeverityOverrideResponse,
    UpdateRiskConfigRequest,
)


def _default_config() -> RiskEngineConfigSchema:
    return RiskEngineConfigSchema(
        medium_threshold=30.0,
        high_threshold=60.0,
        review_confidence_threshold=0.60,
        factor_weights=dict(DEFAULT_FACTOR_WEIGHTS),
    )


class RiskAssessmentService:
    """Loads Admin-configured risk thresholds/weights, evaluates hybrid risk, and records staff severity revisions."""

    def __init__(self, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()

    async def get_active_config(self) -> RiskEngineConfigSchema:
        client = SupabaseBackendClient(self.settings)
        if not client.is_configured:
            return _default_config()

        try:
            rows = await client.select(
                "risk_engine_config",
                select_cols="medium_threshold,high_threshold,review_confidence_threshold,factor_weights",
                filters={"config_name": "eq.default"},
                limit=1,
            )
            if not rows:
                return _default_config()
            row = rows[0]
            return RiskEngineConfigSchema(
                medium_threshold=float(row.get("medium_threshold", 30.0)),
                high_threshold=float(row.get("high_threshold", 60.0)),
                review_confidence_threshold=float(row.get("review_confidence_threshold", 0.60)),
                factor_weights=dict(row.get("factor_weights") or DEFAULT_FACTOR_WEIGHTS),
            )
        except Exception:
            return _default_config()

    async def update_config(
        self,
        admin_user_id: str,
        payload: UpdateRiskConfigRequest,
    ) -> RiskEngineConfigSchema:
        current = await self.get_active_config()
        merged = RiskEngineConfigSchema(
            medium_threshold=(
                payload.medium_threshold
                if payload.medium_threshold is not None
                else current.medium_threshold
            ),
            high_threshold=(
                payload.high_threshold
                if payload.high_threshold is not None
                else current.high_threshold
            ),
            review_confidence_threshold=(
                payload.review_confidence_threshold
                if payload.review_confidence_threshold is not None
                else current.review_confidence_threshold
            ),
            factor_weights={
                **current.factor_weights,
                **(payload.factor_weights or {}),
            },
        )

        client = SupabaseBackendClient(self.settings)
        if client.is_configured:
            await client.upsert_rows(
                "risk_engine_config",
                {
                    "config_name": "default",
                    "medium_threshold": merged.medium_threshold,
                    "high_threshold": merged.high_threshold,
                    "review_confidence_threshold": merged.review_confidence_threshold,
                    "factor_weights": merged.factor_weights,
                    "updated_by": admin_user_id,
                },
                on_conflict="config_name",
            )
        return merged

    async def assess_risk(self, payload: RiskAssessmentRequest) -> RiskAssessmentResponse:
        config = await self.get_active_config()
        engine = HybridRiskEngine(config=config)
        return engine.assess(payload)

    async def override_complaint_severity(
        self,
        *,
        complaint_id: str,
        staff_user_id: str,
        staff_role: str = "officer",
        payload: SeverityOverrideRequest,
        client: SupabaseBackendClient,
    ) -> Optional[SeverityOverrideResponse]:
        rows = await client.select(
            "complaints",
            select_cols="id,severity,ai_severity,human_severity,assigned_department_id,assigned_officer_id,ward_id,zone_id",
            filters={"id": f"eq.{complaint_id}"},
            limit=1,
        )
        if not rows:
            return None

        complaint: Dict[str, Any] = rows[0]
        await verify_staff_complaint_scope(
            client=client,
            staff_user_id=staff_user_id,
            role=staff_role,
            complaint=complaint,
        )
        previous_severity: DbSeverityLevel = complaint.get("severity", "Medium")
        original_ai_severity: Optional[DbSeverityLevel] = (
            complaint.get("ai_severity") or previous_severity
        )

        now_iso = datetime.now(timezone.utc).isoformat()
        await client.update_rows(
            "complaints",
            {
                "ai_severity": original_ai_severity,
                "human_severity": payload.new_severity,
                "severity": payload.new_severity,
                "severity_override_reason": payload.reason.strip(),
                "severity_overridden_by": staff_user_id,
                "severity_overridden_at": now_iso,
                "needs_human_review": False,
            },
            filters={"id": f"eq.{complaint_id}"},
        )

        await client.insert_row(
            "complaint_severity_audit",
            {
                "complaint_id": complaint_id,
                "changed_by": staff_user_id,
                "previous_severity": previous_severity,
                "new_severity": payload.new_severity,
                "reason": payload.reason.strip(),
            },
        )

        await client.insert_row(
            "complaint_history",
            {
                "complaint_id": complaint_id,
                "changed_by": staff_user_id,
                "old_status": None,
                "new_status": "triaged",
                "remarks": f"Severity adjusted from {previous_severity} to {payload.new_severity}: {payload.reason.strip()}",
            },
        )

        return SeverityOverrideResponse(
            complaint_id=complaint_id,
            ai_severity=original_ai_severity,
            human_severity=payload.new_severity,
            active_severity=payload.new_severity,
            reason=payload.reason.strip(),
            changed_by=staff_user_id,
            message=f"Severity updated to {payload.new_severity} while preserving AI severity ({original_ai_severity}).",
        )
