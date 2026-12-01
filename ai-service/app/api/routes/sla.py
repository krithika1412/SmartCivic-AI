from fastapi import APIRouter, Depends

from app.api.routes.admin import require_verified_admin
from app.core.config import Settings, get_settings
from app.core.supabase_client import SupabaseBackendClient
from app.services.sla_monitor_service import SlaMonitoringService

router = APIRouter(prefix="/api/v1/admin/sla", tags=["sla-monitoring"])


@router.post("/run-sweep")
async def run_sla_monitoring_sweep(
    admin_ctx: tuple[str, SupabaseBackendClient] = Depends(require_verified_admin),
    settings: Settings = Depends(get_settings),
) -> dict[str, object]:
    """Trigger an immediate server-side SLA monitoring & escalation sweep (Admin-only)."""
    _, client = admin_ctx
    service = SlaMonitoringService(settings)
    report = await service.run_cycle(client=client)
    return {
        "checked_complaints": report.checked_complaints,
        "unacknowledged_escalations": report.unacknowledged_escalations,
        "sla_warnings": report.sla_warnings,
        "overdue_breaches": report.overdue_breaches,
        "overdue_escalations": report.overdue_escalations,
        "feedback_requests": report.feedback_requests,
        "notifications_dispatched": report.notifications_dispatched,
        "ran_at": report.ran_at,
    }
