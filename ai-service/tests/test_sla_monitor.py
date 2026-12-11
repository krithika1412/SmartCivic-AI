from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import AsyncMock, MagicMock

from app.core.config import Settings
from app.services.notification_service import (
    NotificationDispatcher,
    NoopFallbackEmailSender,
    build_email_sender,
)
from app.services.sla_monitor_service import (
    SlaMonitoringService,
    compute_sla_timings,
    resolve_sla_rule_hours,
)


def make_in_memory_client(seed: dict) -> MagicMock:
    tables = {k: [dict(row) for row in v] for k, v in seed.items()}
    client = MagicMock()
    client.is_configured = True

    async def fake_select(table, select_cols="*", filters=None, order=None, limit=None):
        rows = [dict(r) for r in tables.get(table, [])]
        if filters:
            for col, expr in filters.items():
                if isinstance(expr, str) and expr.startswith("eq."):
                    expected = expr[3:]
                    rows = [r for r in rows if str(r.get(col)).lower() == expected.lower()]
        if limit is not None:
            rows = rows[:limit]
        return rows

    async def fake_insert(table, values):
        row = dict(values)
        row.setdefault("id", f"{table}-{len(tables.get(table, [])) + 1}")
        tables.setdefault(table, []).append(row)
        return [row]

    async def fake_update(table, values, filters):
        updated = []
        for r in tables.get(table, []):
            matched = True
            for col, expr in filters.items():
                if isinstance(expr, str) and expr.startswith("eq."):
                    if str(r.get(col)).lower() != expr[3:].lower():
                        matched = False
            if matched:
                r.update(values)
                updated.append(dict(r))
        return updated

    client.select = AsyncMock(side_effect=fake_select)
    client.insert_row = AsyncMock(side_effect=fake_insert)
    client.update_rows = AsyncMock(side_effect=fake_update)
    client._tables = tables
    return client


BASE_USERS = [
    {"id": "cit-1", "role": "citizen", "full_name": "Citizen One", "email": "cit1@example.com"},
    {"id": "u-off-1", "role": "officer", "full_name": "Officer One", "email": "off1@civic.gov"},
    {"id": "u-head-1", "role": "department_head", "full_name": "Dept Head", "email": "head@civic.gov"},
    {"id": "u-sup-1", "role": "supervisor", "full_name": "Zone Supervisor", "email": "sup@civic.gov"},
]

BASE_OFFICERS = [
    {
        "id": "off-1",
        "user_id": "u-off-1",
        "department_id": "dept-elec",
        "zone_id": "zone-1",
        "designation": "AE Electrical",
        "escalation_supervisor_id": "u-sup-1",
        "is_active": True,
    },
    {
        "id": "off-head",
        "user_id": "u-head-1",
        "department_id": "dept-elec",
        "zone_id": "zone-1",
        "designation": "Chief Electrical Engineer",
        "escalation_supervisor_id": None,
        "is_active": True,
    },
    {
        "id": "off-sup",
        "user_id": "u-sup-1",
        "department_id": "dept-elec",
        "zone_id": "zone-1",
        "designation": "Zone Supervisor",
        "escalation_supervisor_id": None,
        "is_active": True,
    },
]

BASE_POLICIES = [
    {
        "id": "pol-high",
        "policy_name": "High Severity Default",
        "department_id": None,
        "severity": "High",
        "unacknowledged_escalation_hours": 2,
        "sla_warning_before_hours": 4,
        "escalation_cooldown_hours": 6,
        "auto_escalate_high_severity": True,
        "notify_in_app": True,
        "notify_email": True,
        "is_active": True,
    },
    {
        "id": "pol-med",
        "policy_name": "Medium Severity Default",
        "department_id": None,
        "severity": "Medium",
        "unacknowledged_escalation_hours": 12,
        "sla_warning_before_hours": 6,
        "escalation_cooldown_hours": 12,
        "auto_escalate_high_severity": False,
        "notify_in_app": True,
        "notify_email": False,
        "is_active": True,
    },
]


class SlaAndNotificationTests(unittest.IsolatedAsyncioTestCase):
    def test_resolve_sla_rule_prefers_department_and_priority_overrides(self) -> None:
        rules = [
            {
                "category": "Electricity-related public infrastructure",
                "severity": "High",
                "department_id": None,
                "priority_tier": None,
                "resolution_hours": 18,
                "acknowledgement_hours": 3,
                "is_active": True,
            },
            {
                "category": "Electricity-related public infrastructure",
                "severity": "High",
                "department_id": "dept-elec",
                "priority_tier": "priority",
                "resolution_hours": 6,
                "acknowledgement_hours": 1,
                "is_active": True,
            },
        ]

        res_h, ack_h = resolve_sla_rule_hours(
            sla_rules=rules,
            category="Electricity-related public infrastructure",
            severity="High",
            department_id="dept-elec",
            is_priority=True,
        )
        self.assertEqual(res_h, 6)
        self.assertEqual(ack_h, 1)

        global_res, _ = resolve_sla_rule_hours(
            sla_rules=rules,
            category="Electricity-related public infrastructure",
            severity="High",
            department_id="dept-other",
            is_priority=False,
        )
        self.assertEqual(global_res, 18)

    async def test_email_fallback_does_not_block_in_app_notifications(self) -> None:
        settings = Settings(smtp_host="", smtp_username="")
        sender = build_email_sender(settings)
        self.assertIsInstance(sender, NoopFallbackEmailSender)

        db = make_in_memory_client({"notification_dispatch_log": [], "notifications": []})
        dispatcher = NotificationDispatcher(settings=settings, email_sender=sender)
        dispatched = await dispatcher.dispatch_event(
            client=db,
            complaint_id="cmp-1",
            event_key="sla_warning",
            recipient_user_id="u-off-1",
            recipient_email="off1@civic.gov",
            title="SLA Warning",
            message="Due in 2 hours.",
            notification_type="sla_warning",
            notify_in_app=True,
            notify_email=True,
        )

        self.assertTrue(dispatched)
        self.assertEqual(len(db._tables["notifications"]), 1)
        self.assertEqual(len(db._tables["notification_dispatch_log"]), 1)

    async def test_unacknowledged_high_severity_escalates_once_and_avoids_spam(self) -> None:
        now = datetime(2026, 12, 1, 14, 0, tzinfo=timezone.utc)
        assigned_3h_ago = (now - timedelta(hours=3)).isoformat()
        due_in_10h = (now + timedelta(hours=10)).isoformat()

        db = make_in_memory_client(
            {
                "complaints": [
                    {
                        "id": "cmp-high-1",
                        "complaint_number": "SC-2026-09001",
                        "citizen_id": "cit-1",
                        "title": "Exposed live transformer wire",
                        "category": "Electricity-related public infrastructure",
                        "severity": "High",
                        "status": "assigned",
                        "assigned_department_id": "dept-elec",
                        "assigned_officer_id": "off-1",
                        "zone_id": "zone-1",
                        "created_at": assigned_3h_ago,
                        "assigned_at": assigned_3h_ago,
                        "accepted_at": None,
                        "due_at": due_in_10h,
                        "sla_breached": False,
                    }
                ],
                "escalation_notification_policies": BASE_POLICIES,
                "officers": BASE_OFFICERS,
                "users": BASE_USERS,
                "complaint_feedback": [],
                "complaint_escalations": [],
                "complaint_history": [],
                "notifications": [],
                "notification_dispatch_log": [],
            }
        )

        monitor = SlaMonitoringService(settings=Settings())
        first_report = await monitor.run_cycle(client=db, now=now)
        self.assertEqual(first_report.unacknowledged_escalations, 1)
        self.assertEqual(len(db._tables["complaint_escalations"]), 1)
        self.assertEqual(db._tables["complaints"][0]["status"], "escalated")
        notif_count_after_first = len(db._tables["notifications"])
        self.assertGreaterEqual(notif_count_after_first, 2)

        # Second immediate cycle MUST NOT send repeated notifications for the same event
        second_report = await monitor.run_cycle(client=db, now=now + timedelta(minutes=5))
        self.assertEqual(second_report.unacknowledged_escalations, 0)
        self.assertEqual(second_report.notifications_dispatched, 0)
        self.assertEqual(len(db._tables["notifications"]), notif_count_after_first)

    async def test_overdue_sla_sets_breach_alerts_and_creates_l2_escalation(self) -> None:
        now = datetime(2026, 12, 1, 18, 0, tzinfo=timezone.utc)
        created_20h_ago = (now - timedelta(hours=20)).isoformat()
        due_2h_ago = (now - timedelta(hours=2)).isoformat()

        db = make_in_memory_client(
            {
                "complaints": [
                    {
                        "id": "cmp-overdue-1",
                        "complaint_number": "SC-2026-09002",
                        "citizen_id": "cit-1",
                        "title": "Flooded junction box",
                        "category": "Electricity-related public infrastructure",
                        "severity": "Medium",
                        "status": "in_progress",
                        "assigned_department_id": "dept-elec",
                        "assigned_officer_id": "off-1",
                        "zone_id": "zone-1",
                        "created_at": created_20h_ago,
                        "assigned_at": created_20h_ago,
                        "accepted_at": created_20h_ago,
                        "due_at": due_2h_ago,
                        "sla_breached": False,
                    }
                ],
                "escalation_notification_policies": BASE_POLICIES,
                "officers": BASE_OFFICERS,
                "users": BASE_USERS,
                "complaint_feedback": [],
                "complaint_escalations": [],
                "complaint_history": [],
                "notifications": [],
                "notification_dispatch_log": [],
            }
        )

        timings = compute_sla_timings(db._tables["complaints"][0], now)
        self.assertTrue(timings.is_overdue)
        self.assertIsNotNone(timings.hours_since_acceptance)

        monitor = SlaMonitoringService(settings=Settings())
        report = await monitor.run_cycle(client=db, now=now)

        self.assertEqual(report.overdue_breaches, 1)
        self.assertEqual(report.overdue_escalations, 1)
        self.assertTrue(db._tables["complaints"][0]["sla_breached"])
        self.assertEqual(db._tables["complaints"][0]["status"], "escalated")
        self.assertEqual(db._tables["complaint_escalations"][0]["escalation_level"], 2)

        notified_types = {n["notification_type"] for n in db._tables["notifications"]}
        self.assertIn("sla_warning", notified_types)
        self.assertIn("escalation", notified_types)

    async def test_warning_window_and_resolved_feedback_request_backstop(self) -> None:
        now = datetime(2026, 12, 1, 18, 0, tzinfo=timezone.utc)
        created_5h_ago = (now - timedelta(hours=5)).isoformat()
        due_in_2h = (now + timedelta(hours=2)).isoformat()

        db = make_in_memory_client(
            {
                "complaints": [
                    {
                        "id": "cmp-warn-1",
                        "complaint_number": "SC-2026-09003",
                        "citizen_id": "cit-1",
                        "title": "Streetlight feeder tripping",
                        "category": "Streetlights",
                        "severity": "Medium",
                        "status": "in_progress",
                        "assigned_department_id": "dept-elec",
                        "assigned_officer_id": "off-1",
                        "zone_id": "zone-1",
                        "created_at": created_5h_ago,
                        "assigned_at": created_5h_ago,
                        "accepted_at": created_5h_ago,
                        "due_at": due_in_2h,
                        "sla_breached": False,
                    },
                    {
                        "id": "cmp-res-1",
                        "complaint_number": "SC-2026-09004",
                        "citizen_id": "cit-1",
                        "title": "Flickering lamp replaced",
                        "category": "Streetlights",
                        "severity": "Low",
                        "status": "resolved",
                        "assigned_department_id": "dept-elec",
                        "assigned_officer_id": "off-1",
                        "zone_id": "zone-1",
                        "created_at": created_5h_ago,
                    },
                ],
                "escalation_notification_policies": BASE_POLICIES,
                "officers": BASE_OFFICERS,
                "users": BASE_USERS,
                "complaint_feedback": [],
                "complaint_escalations": [],
                "complaint_history": [],
                "notifications": [],
                "notification_dispatch_log": [],
            }
        )

        monitor = SlaMonitoringService(settings=Settings())
        report = await monitor.run_cycle(client=db, now=now)

        self.assertEqual(report.sla_warnings, 1)
        self.assertEqual(report.feedback_requests, 1)
        types = {n["notification_type"] for n in db._tables["notifications"]}
        self.assertIn("sla_warning", types)
        self.assertIn("feedback_request", types)
        by_type = {n["notification_type"]: n for n in db._tables["notifications"]}
        self.assertEqual(by_type["sla_warning"].get("target_role"), "officer")
        self.assertEqual(by_type["feedback_request"].get("target_role"), "citizen")

    async def test_role_scoped_overdue_sla_excludes_citizen_and_notifies_repeated_unresolved(self) -> None:
        now = datetime(2026, 12, 1, 18, 0, tzinfo=timezone.utc)
        created_10h_ago = (now - timedelta(hours=10)).isoformat()
        due_1h_ago = (now - timedelta(hours=1)).isoformat()

        db = make_in_memory_client(
            {
                "complaints": [
                    {
                        "id": "cmp-repeat-1",
                        "complaint_number": "SC-2026-09999",
                        "citizen_id": "cit-1",
                        "title": "Repeated pipe burst",
                        "category": "Water supply",
                        "severity": "High",
                        "status": "reopened",
                        "assigned_department_id": "dept-elec",
                        "assigned_officer_id": "off-1",
                        "zone_id": "zone-1",
                        "reopen_count": 2,
                        "created_at": created_10h_ago,
                        "assigned_at": created_10h_ago,
                        "due_at": due_1h_ago,
                        "sla_breached": False,
                    }
                ],
                "escalation_notification_policies": BASE_POLICIES,
                "officers": BASE_OFFICERS,
                "users": BASE_USERS,
                "complaint_feedback": [],
                "complaint_escalations": [],
                "complaint_history": [],
                "notifications": [],
                "notification_dispatch_log": [],
            }
        )

        monitor = SlaMonitoringService(settings=Settings())
        await monitor.run_cycle(client=db, now=now)

        recipient_roles = {(n["user_id"], n.get("target_role")) for n in db._tables["notifications"]}
        self.assertNotIn(("cit-1", "citizen"), recipient_roles)
        self.assertIn(("u-off-1", "officer"), recipient_roles)
        self.assertIn(("u-sup-1", "supervisor"), recipient_roles)
        titles = [n["title"] for n in db._tables["notifications"]]
        self.assertTrue(any("Repeated Unresolved Complaint" in t for t in titles))
