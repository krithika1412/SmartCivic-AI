from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from app.core.config import Settings, get_settings
from app.core.supabase_client import SupabaseBackendClient
from app.services.notification_service import NotificationDispatcher

OPEN_MONITOR_STATUSES = {
    "submitted",
    "triaged",
    "assigned",
    "accepted",
    "in_progress",
    "on_hold",
    "awaiting_verification",
    "escalated",
    "reopened",
}


@dataclass
class SlaTimingSnapshot:
    complaint_id: str
    hours_since_submission: float
    hours_since_assignment: Optional[float]
    hours_since_acceptance: Optional[float]
    hours_until_due: Optional[float]
    is_overdue: bool


@dataclass
class SlaMonitorReport:
    checked_complaints: int = 0
    unacknowledged_escalations: int = 0
    sla_warnings: int = 0
    overdue_breaches: int = 0
    overdue_escalations: int = 0
    feedback_requests: int = 0
    notifications_dispatched: int = 0
    ran_at: str = ""


def _parse_iso(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    normalized = ts.replace("Z", "+00:00") if ts.endswith("Z") else ts
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def resolve_sla_rule_hours(
    *,
    sla_rules: List[Dict[str, Any]],
    category: str,
    severity: str,
    department_id: Optional[str] = None,
    is_priority: bool = False,
) -> tuple[int, int]:
    """
    Resolve (resolution_hours, acknowledgement_hours) from admin-configured sla_rules.
    Matches most-specific active rule first: department + priority -> department -> priority -> global category/severity.
    Falls back to baseline defaults only when no configured rule matches.
    """
    priority_target = "priority" if (is_priority or severity == "High") else "standard"
    matching = [
        r
        for r in sla_rules
        if r.get("is_active", True)
        and r.get("category") == category
        and r.get("severity") == severity
        and (r.get("department_id") is None or r.get("department_id") == department_id)
        and (
            r.get("priority_tier") is None
            or r.get("priority_tier") == priority_target
            or (is_priority and r.get("priority_tier") == "critical")
        )
    ]

    if matching:
        matching.sort(
            key=lambda r: (
                0 if (department_id and r.get("department_id") == department_id) else 1,
                0 if r.get("priority_tier") else 1,
                int(r.get("resolution_hours") or 9999),
            )
        )
        chosen = matching[0]
        res_h = int(chosen.get("resolution_hours") or 72)
        ack_h = int(chosen.get("acknowledgement_hours") or (2 if severity == "High" else 8))
        return res_h, ack_h

    fallback_res = 24 if severity == "High" else 72 if severity == "Medium" else 120
    fallback_ack = 2 if severity == "High" else 12 if severity == "Medium" else 24
    return fallback_res, fallback_ack


def compute_sla_timings(complaint: Dict[str, Any], now: datetime) -> SlaTimingSnapshot:
    created_dt = _parse_iso(complaint.get("created_at")) or now
    assigned_dt = _parse_iso(complaint.get("assigned_at")) or (
        _parse_iso(complaint.get("updated_at")) if complaint.get("assigned_officer_id") else None
    )
    accepted_dt = _parse_iso(complaint.get("accepted_at"))
    due_dt = _parse_iso(complaint.get("due_at"))

    since_sub = max(0.0, (now - created_dt).total_seconds() / 3600.0)
    since_assign = (
        max(0.0, (now - assigned_dt).total_seconds() / 3600.0) if assigned_dt else None
    )
    since_accept = (
        max(0.0, (now - accepted_dt).total_seconds() / 3600.0) if accepted_dt else None
    )
    until_due = (due_dt - now).total_seconds() / 3600.0 if due_dt else None
    is_overdue = bool(until_due is not None and until_due < 0)

    return SlaTimingSnapshot(
        complaint_id=str(complaint["id"]),
        hours_since_submission=since_sub,
        hours_since_assignment=since_assign,
        hours_since_acceptance=since_accept,
        hours_until_due=until_due,
        is_overdue=is_overdue,
    )


def resolve_notification_policy(
    policies: List[Dict[str, Any]],
    *,
    department_id: Optional[str],
    severity: str,
) -> Dict[str, Any]:
    active = [p for p in policies if p.get("is_active", True)]
    candidates = [
        p
        for p in active
        if (p.get("department_id") is None or p.get("department_id") == department_id)
        and (p.get("severity") is None or p.get("severity") == severity)
    ]
    if candidates:
        candidates.sort(
            key=lambda p: (
                0 if (department_id and p.get("department_id") == department_id) else 1,
                0 if p.get("severity") == severity else 1,
            )
        )
        return candidates[0]

    return {
        "unacknowledged_escalation_hours": 2 if severity == "High" else 12 if severity == "Medium" else 24,
        "sla_warning_before_hours": 4 if severity == "High" else 8,
        "escalation_cooldown_hours": 6,
        "auto_escalate_high_severity": severity == "High",
        "notify_in_app": True,
        "notify_email": False,
    }


class SlaMonitoringService:
    """
    Server-side scheduled SLA monitor evaluating:
    - time since submission
    - time since assignment & officer acceptance
    - approaching resolution deadlines
    - SLA overdue violations & automated multi-level escalations
    - citizen feedback prompts after resolution
    """

    def __init__(
        self,
        settings: Optional[Settings] = None,
        dispatcher: Optional[NotificationDispatcher] = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.dispatcher = dispatcher or NotificationDispatcher(self.settings)

    async def run_cycle(
        self,
        *,
        client: Optional[SupabaseBackendClient] = None,
        now: Optional[datetime] = None,
    ) -> SlaMonitorReport:
        now_dt = now.astimezone(timezone.utc) if now else datetime.now(timezone.utc)
        report = SlaMonitorReport(ran_at=now_dt.isoformat())

        db = client or SupabaseBackendClient(self.settings)
        if not db.is_configured:
            return report

        complaints = await db.select("complaints", select_cols="*")
        policies = await db.select("escalation_notification_policies", select_cols="*")
        officers = await db.select(
            "officers",
            select_cols="id,user_id,department_id,zone_id,designation,escalation_supervisor_id,is_active",
            filters={"is_active": "eq.true"},
        )
        users = await db.select("users", select_cols="id,role,full_name,email")
        feedbacks = await db.select("complaint_feedback", select_cols="complaint_id")

        user_by_id: Dict[str, Dict[str, Any]] = {u["id"]: u for u in users}
        officer_by_id: Dict[str, Dict[str, Any]] = {o["id"]: o for o in officers}
        feedback_complaint_ids = {f["complaint_id"] for f in feedbacks}

        for comp in complaints:
            comp_id = str(comp["id"])
            comp_num = str(comp.get("complaint_number") or comp_id)
            status = str(comp.get("status") or "submitted")
            severity = str(comp.get("severity") or "Medium")
            dept_id = comp.get("assigned_department_id")
            zone_id = comp.get("zone_id")

            policy = resolve_notification_policy(policies, department_id=dept_id, severity=severity)
            notify_in_app = bool(policy.get("notify_in_app", True))
            notify_email = bool(policy.get("notify_email", False))

            # Backstop citizen feedback request for resolved complaints missing feedback
            if status in ("resolved", "closed") and comp_id not in feedback_complaint_ids:
                cit_id = str(comp["citizen_id"])
                cit_email = (user_by_id.get(cit_id) or {}).get("email")
                sent = await self.dispatcher.dispatch_event(
                    client=db,
                    complaint_id=comp_id,
                    event_key="feedback_requested",
                    recipient_user_id=cit_id,
                    recipient_email=cit_email,
                    title=f"Feedback Requested: {comp_num}",
                    message=f"Your complaint '{comp.get('title')}' was marked resolved. Please rate the resolution quality.",
                    notification_type="feedback_request",
                    notify_in_app=notify_in_app,
                    notify_email=notify_email,
                    target_role="citizen",
                )
                if sent:
                    report.feedback_requests += 1
                    report.notifications_dispatched += 1
                continue

            if status not in OPEN_MONITOR_STATUSES:
                continue

            report.checked_complaints += 1
            timings = compute_sla_timings(comp, now_dt)

            assigned_off = (
                officer_by_id.get(comp["assigned_officer_id"])
                if comp.get("assigned_officer_id")
                else None
            )
            dept_heads = [
                o
                for o in officers
                if user_by_id.get(o["user_id"], {}).get("role") == "department_head"
                and (dept_id is None or o.get("department_id") == dept_id)
            ]
            supervisor_uid = self._resolve_supervisor_user_id(
                assigned_off=assigned_off,
                officers=officers,
                user_by_id=user_by_id,
                zone_id=zone_id,
            )

            # 1. Check Unacknowledged High-Severity / Assigned Complaint Escalation
            unack_limit = float(policy.get("unacknowledged_escalation_hours") or 2)
            needs_unack_escalation = (
                comp.get("accepted_at") is None
                and status in ("assigned", "submitted", "triaged")
                and (
                    (timings.hours_since_assignment is not None and timings.hours_since_assignment >= unack_limit)
                    or (severity == "High" and bool(policy.get("auto_escalate_high_severity", True)) and timings.hours_since_submission >= unack_limit)
                )
            )

            if needs_unack_escalation and (supervisor_uid or dept_heads):
                did_escalate = await self._trigger_unacknowledged_escalation(
                    db=db,
                    comp=comp,
                    timings=timings,
                    unack_limit=unack_limit,
                    supervisor_uid=supervisor_uid,
                    dept_heads=dept_heads,
                    user_by_id=user_by_id,
                    notify_in_app=notify_in_app,
                    notify_email=notify_email,
                    report=report,
                )
                if did_escalate:
                    report.unacknowledged_escalations += 1

            # 2. Check SLA Warning Window (before deadline)
            warn_hours = float(policy.get("sla_warning_before_hours") or 0)
            if (
                warn_hours > 0
                and timings.hours_until_due is not None
                and 0 < timings.hours_until_due <= warn_hours
                and assigned_off
            ):
                off_uid = str(assigned_off["user_id"])
                sent = await self.dispatcher.dispatch_event(
                    client=db,
                    complaint_id=comp_id,
                    event_key="sla_warning",
                    recipient_user_id=off_uid,
                    recipient_email=(user_by_id.get(off_uid) or {}).get("email"),
                    title=f"SLA Warning: {comp_num}",
                    message=f"Resolution deadline due in {round(timings.hours_until_due, 1)}h for '{comp.get('title')}'.",
                    notification_type="sla_warning",
                    notify_in_app=notify_in_app,
                    notify_email=notify_email,
                    target_role=(user_by_id.get(off_uid) or {}).get("role", "officer"),
                    details={"hours_until_due": round(timings.hours_until_due, 2)},
                )
                if sent:
                    report.sla_warnings += 1
                    report.notifications_dispatched += 1

            # 3b. Repeated unresolved complaint check -> notify zone supervisor once per cycle
            reopen_count = int(comp.get("reopen_count") or 0)
            if reopen_count >= 2 and supervisor_uid:
                sent_repeat = await self.dispatcher.dispatch_event(
                    client=db,
                    complaint_id=comp_id,
                    event_key=f"repeated_unresolved_{reopen_count}",
                    recipient_user_id=supervisor_uid,
                    recipient_email=(user_by_id.get(supervisor_uid) or {}).get("email"),
                    title=f"Repeated Unresolved Complaint: {comp_num}",
                    message=f"Complaint has been reopened {reopen_count} times and requires supervisor intervention.",
                    notification_type="escalation",
                    notify_in_app=notify_in_app,
                    notify_email=notify_email,
                    target_role="supervisor",
                )
                if sent_repeat:
                    report.notifications_dispatched += 1

            # 3. Check SLA Overdue Violation & Escalation
            if timings.is_overdue:
                await self._handle_overdue_sla(
                    db=db,
                    comp=comp,
                    timings=timings,
                    assigned_off=assigned_off,
                    dept_heads=dept_heads,
                    supervisor_uid=supervisor_uid,
                    user_by_id=user_by_id,
                    notify_in_app=notify_in_app,
                    notify_email=notify_email,
                    report=report,
                )

        return report

    def _resolve_supervisor_user_id(
        self,
        *,
        assigned_off: Optional[Dict[str, Any]],
        officers: List[Dict[str, Any]],
        user_by_id: Dict[str, Dict[str, Any]],
        zone_id: Optional[str],
    ) -> Optional[str]:
        if assigned_off and assigned_off.get("escalation_supervisor_id"):
            return str(assigned_off["escalation_supervisor_id"])
        for o in officers:
            uid = str(o["user_id"])
            if user_by_id.get(uid, {}).get("role") == "supervisor" and (
                zone_id is None or o.get("zone_id") == zone_id
            ):
                return uid
        return None

    async def _trigger_unacknowledged_escalation(
        self,
        *,
        db: SupabaseBackendClient,
        comp: Dict[str, Any],
        timings: SlaTimingSnapshot,
        unack_limit: float,
        supervisor_uid: Optional[str],
        dept_heads: List[Dict[str, Any]],
        user_by_id: Dict[str, Dict[str, Any]],
        notify_in_app: bool,
        notify_email: bool,
        report: SlaMonitorReport,
    ) -> bool:
        comp_id = str(comp["id"])
        comp_num = str(comp.get("complaint_number") or comp_id)
        target_uid = supervisor_uid or (str(dept_heads[0]["user_id"]) if dept_heads else None)
        if not target_uid:
            return False

        # Only create escalation + status transition once per unack event
        existing = await db.select(
            "notification_dispatch_log",
            select_cols="id",
            filters={
                "complaint_id": f"eq.{comp_id}",
                "event_key": "eq.unacknowledged_escalation",
            },
            limit=1,
        )
        if existing:
            return False

        reason = (
            f"No officer acceptance recorded within {unack_limit:g}h threshold "
            f"(elapsed since submission: {timings.hours_since_submission:.1f}h)."
        )
        await db.insert_row(
            "complaint_escalations",
            {
                "complaint_id": comp_id,
                "escalated_to": target_uid,
                "escalation_level": 1,
                "reason": reason,
                "status": "pending",
            },
        )
        await db.update_rows("complaints", {"status": "escalated"}, filters={"id": f"eq.{comp_id}"})
        await db.insert_row(
            "complaint_history",
            {
                "complaint_id": comp_id,
                "old_status": comp.get("status"),
                "new_status": "escalated",
                "remarks": reason,
            },
        )

        recipients = {target_uid} | {str(dh["user_id"]) for dh in dept_heads}
        for uid in recipients:
            sent = await self.dispatcher.dispatch_event(
                client=db,
                complaint_id=comp_id,
                event_key="unacknowledged_escalation",
                recipient_user_id=uid,
                recipient_email=(user_by_id.get(uid) or {}).get("email"),
                title=f"Unacknowledged Ticket Escalated: {comp_num}",
                message=reason,
                notification_type="escalation",
                notify_in_app=notify_in_app,
                notify_email=notify_email,
                target_role=(user_by_id.get(uid) or {}).get("role", "supervisor"),
            )
            if sent:
                report.notifications_dispatched += 1
        return True

    async def _handle_overdue_sla(
        self,
        *,
        db: SupabaseBackendClient,
        comp: Dict[str, Any],
        timings: SlaTimingSnapshot,
        assigned_off: Optional[Dict[str, Any]],
        dept_heads: List[Dict[str, Any]],
        supervisor_uid: Optional[str],
        user_by_id: Dict[str, Dict[str, Any]],
        notify_in_app: bool,
        notify_email: bool,
        report: SlaMonitorReport,
    ) -> None:
        comp_id = str(comp["id"])
        comp_num = str(comp.get("complaint_number") or comp_id)
        overdue_hrs = round(abs(timings.hours_until_due or 0.0), 1)

        if not comp.get("sla_breached"):
            await db.update_rows(
                "complaints",
                {"sla_breached": True},
                filters={"id": f"eq.{comp_id}"},
            )
            report.overdue_breaches += 1

        recipients: set[str] = set()
        if assigned_off:
            recipients.add(str(assigned_off["user_id"]))
        for dh in dept_heads:
            recipients.add(str(dh["user_id"]))
        if supervisor_uid:
            recipients.add(supervisor_uid)

        for uid in recipients:
            sent = await self.dispatcher.dispatch_event(
                client=db,
                complaint_id=comp_id,
                event_key="complaint_overdue",
                recipient_user_id=uid,
                recipient_email=(user_by_id.get(uid) or {}).get("email"),
                title=f"SLA Overdue Alert: {comp_num}",
                message=f"Resolution deadline exceeded by {overdue_hrs}h for '{comp.get('title')}'.",
                notification_type="sla_warning",
                notify_in_app=notify_in_app,
                notify_email=notify_email,
                target_role=(user_by_id.get(uid) or {}).get("role", "officer"),
                details={"overdue_hours": overdue_hrs},
            )
            if sent:
                report.notifications_dispatched += 1

        esc_target = supervisor_uid or (str(dept_heads[0]["user_id"]) if dept_heads else None)
        if not esc_target:
            return

        existing_breach_esc = await db.select(
            "notification_dispatch_log",
            select_cols="id",
            filters={
                "complaint_id": f"eq.{comp_id}",
                "event_key": "eq.sla_overdue_escalation",
            },
            limit=1,
        )
        if not existing_breach_esc:
            esc_reason = f"SLA deadline breached by {overdue_hrs}h; auto-escalated by SLA Monitor."
            await db.insert_row(
                "complaint_escalations",
                {
                    "complaint_id": comp_id,
                    "escalated_to": esc_target,
                    "escalation_level": 2,
                    "reason": esc_reason,
                    "status": "pending",
                },
            )
            if comp.get("status") != "escalated":
                await db.update_rows(
                    "complaints",
                    {"status": "escalated"},
                    filters={"id": f"eq.{comp_id}"},
                )
            await db.insert_row(
                "complaint_history",
                {
                    "complaint_id": comp_id,
                    "old_status": comp.get("status"),
                    "new_status": "escalated",
                    "remarks": esc_reason,
                },
            )
            sent_esc = await self.dispatcher.dispatch_event(
                client=db,
                complaint_id=comp_id,
                event_key="sla_overdue_escalation",
                recipient_user_id=esc_target,
                recipient_email=(user_by_id.get(esc_target) or {}).get("email"),
                title=f"SLA Breach Escalation (L2): {comp_num}",
                message=esc_reason,
                notification_type="escalation",
                notify_in_app=notify_in_app,
                notify_email=notify_email,
                target_role=(user_by_id.get(esc_target) or {}).get("role", "supervisor"),
            )
            if sent_esc:
                report.overdue_escalations += 1
                report.notifications_dispatched += 1
