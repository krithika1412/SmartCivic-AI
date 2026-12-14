from pathlib import Path
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.main import app
from app.services.routing_service import ComplaintRoutingService


def make_mock_client(seed: dict) -> MagicMock:
    tables = {k: [dict(row) for row in v] for k, v in seed.items()}
    client = MagicMock()
    client.is_configured = True
    inserted = []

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
        inserted.append((table, row))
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
    client._inserted = inserted
    return client


class SupervisorVerificationWorkflowTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def _base_seed(self) -> dict:
        return {
            "users": [
                {"id": "cit-1", "role": "citizen", "full_name": "Citizen One"},
                {"id": "u-off-w1", "role": "officer", "full_name": "Ward 1 Officer"},
                {"id": "u-off-w1-backup", "role": "officer", "full_name": "Ward 1 Backup"},
                {"id": "u-off-south", "role": "officer", "full_name": "South Officer"},
                {"id": "u-head-water", "role": "department_head", "full_name": "Water Head"},
                {"id": "u-sup-central", "role": "supervisor", "full_name": "Central Supervisor"},
                {"id": "u-sup-south", "role": "supervisor", "full_name": "South Supervisor"},
                {"id": "u-sup-inactive", "role": "supervisor", "full_name": "Inactive Supervisor"},
                {"id": "u-admin", "role": "admin", "full_name": "Admin"},
            ],
            "officers": [
                {
                    "id": "off-w1",
                    "user_id": "u-off-w1",
                    "department_id": "dept-water",
                    "ward_id": "ward-1",
                    "zone_id": "zone-central",
                    "designation": "Water Inspector W1",
                    "availability_status": "available",
                    "escalation_supervisor_id": "u-sup-central",
                    "is_active": True,
                },
                {
                    "id": "off-w1-backup",
                    "user_id": "u-off-w1-backup",
                    "department_id": "dept-water",
                    "ward_id": "ward-1",
                    "zone_id": "zone-central",
                    "designation": "Water Junior Eng W1",
                    "availability_status": "available",
                    "escalation_supervisor_id": "u-sup-central",
                    "is_active": True,
                },
                {
                    "id": "off-south",
                    "user_id": "u-off-south",
                    "department_id": "dept-water",
                    "ward_id": "ward-5",
                    "zone_id": "zone-south",
                    "designation": "Water Inspector South",
                    "availability_status": "available",
                    "escalation_supervisor_id": "u-sup-south",
                    "is_active": True,
                },
                {
                    "id": "off-head-water",
                    "user_id": "u-head-water",
                    "department_id": "dept-water",
                    "ward_id": None,
                    "zone_id": "zone-central",
                    "designation": "Chief Water Engineer",
                    "availability_status": "available",
                    "escalation_supervisor_id": None,
                    "is_active": True,
                },
                {
                    "id": "off-sup-central",
                    "user_id": "u-sup-central",
                    "department_id": None,
                    "ward_id": None,
                    "zone_id": "zone-central",
                    "designation": "Central Zone Supervisor",
                    "availability_status": "available",
                    "escalation_supervisor_id": None,
                    "is_active": True,
                },
                {
                    "id": "off-sup-south",
                    "user_id": "u-sup-south",
                    "department_id": None,
                    "ward_id": None,
                    "zone_id": "zone-south",
                    "designation": "South Zone Supervisor",
                    "availability_status": "available",
                    "escalation_supervisor_id": None,
                    "is_active": True,
                },
                {
                    "id": "off-sup-inactive",
                    "user_id": "u-sup-inactive",
                    "department_id": None,
                    "ward_id": None,
                    "zone_id": "zone-central",
                    "designation": "Disabled Supervisor",
                    "availability_status": "available",
                    "escalation_supervisor_id": None,
                    "is_active": False,
                },
            ],
            "supervisor_assignments": [
                {
                    "id": "sa-central",
                    "user_id": "u-sup-central",
                    "zone_id": "zone-central",
                    "ward_id": None,
                    "department_id": None,
                    "is_active": True,
                },
                {
                    "id": "sa-south",
                    "user_id": "u-sup-south",
                    "zone_id": "zone-south",
                    "ward_id": None,
                    "department_id": None,
                    "is_active": True,
                },
                {
                    "id": "sa-inactive",
                    "user_id": "u-sup-inactive",
                    "zone_id": "zone-central",
                    "ward_id": None,
                    "department_id": None,
                    "is_active": True,
                },
            ],
            "departments": [
                {
                    "id": "dept-water",
                    "department_name": "Water Supply",
                    "department_code": "DEPT-WATER",
                    "main_department_id": None,
                    "is_active": True,
                },
                {
                    "id": "dept-review",
                    "department_name": "Central Routing Review Queue",
                    "department_code": "DEPT-REVIEW",
                    "main_department_id": None,
                    "is_active": True,
                },
            ],
            "complaint_categories": [
                {
                    "category_name": "Water Supply",
                    "default_department_id": "dept-water",
                    "active": True,
                }
            ],
            "department_ward_mapping": [
                {
                    "department_id": "dept-water",
                    "ward_id": "ward-1",
                    "zone_id": "zone-central",
                    "routing_priority": 1,
                }
            ],
            "sla_rules": [
                {"category": "Water Supply", "severity": "Medium", "resolution_hours": 48}
            ],
            "complaints": [
                {
                    "id": "cmp-pending-1",
                    "complaint_number": "SC-2026-8801",
                    "citizen_id": "cit-1",
                    "title": "Main pipe leakage near Ward 1 tank",
                    "description": "Valve leakage flooding road corner.",
                    "category": "Water Supply",
                    "severity": "Medium",
                    "status": "awaiting_verification",
                    "supervisor_verification_status": "pending",
                    "work_completion_summary": "Replaced gasket and sealed valve collar.",
                    "ward_id": "ward-1",
                    "zone_id": "zone-central",
                    "assigned_department_id": "dept-water",
                    "assigned_officer_id": "off-w1",
                    "resolution_cycle": 1,
                    "reopen_count": 0,
                    "resolved_at": None,
                }
            ],
            "complaint_escalations": [],
            "complaint_feedback": [],
            "complaint_history": [],
            "routing_history": [],
            "routing_fallback_rules": [],
            "notifications": [],
        }

    async def test_routing_informs_zone_supervisor_and_records_audit_history(self) -> None:
        seed = self._base_seed()
        seed["complaints"] = []
        mock_db = make_mock_client(seed)

        service = ComplaintRoutingService()
        result = await service.route_and_notify(
            client=mock_db,
            complaint_id="cmp-new-1",
            complaint_number="SC-2026-8802",
            category="Water supply",
            subcategory="Drinking water pipe leakage",
            severity="Medium",
            ward_id="ward-1",
            ward_code="W-01",
            zone_id="zone-central",
        )

        self.assertEqual(result.routing_status, "assigned")
        self.assertEqual(result.department_id, "dept-water")
        self.assertIn(result.officer_id, {"off-w1", "off-w1-backup"})
        self.assertEqual(len(mock_db._tables["routing_history"]), 1)
        audit = mock_db._tables["routing_history"][0]
        self.assertEqual(audit["ward_id"], "ward-1")
        self.assertEqual(audit["zone_id"], "zone-central")
        self.assertEqual(audit["department_id"], "dept-water")

        notified_uids = {n["user_id"] for n in mock_db._tables["notifications"]}
        self.assertIn("u-sup-central", notified_uids)
        self.assertNotIn("u-sup-south", notified_uids)
        self.assertNotIn("u-sup-inactive", notified_uids)
        self.assertNotIn("u-off-south", notified_uids)

    def test_citizen_feedback_blocked_until_supervisor_verifies_then_unlocks_on_approval(self) -> None:
        mock_db = make_mock_client(self._base_seed())

        # 1. Citizen cannot submit final verification while awaiting supervisor verification
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "cit-1"})
        with patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db):
            pre_resp = self.client.post(
                "/api/v1/complaints/cmp-pending-1/verify-resolution",
                headers={"Authorization": "Bearer cit-jwt"},
                json={"verification_outcome": "accepted", "rating": 5},
            )
        self.assertEqual(pre_resp.status_code, 400)
        self.assertIn("Supervisor Verification", pre_resp.json()["detail"])

        # 2. Officer and wrong-zone supervisor cannot approve
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "u-off-w1"})
        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            off_resp = self.client.post(
                "/api/v1/supervisor/complaints/cmp-pending-1/verify-resolution",
                headers={"Authorization": "Bearer off-jwt"},
                json={"decision": "approved", "remarks": "Self-approving work."},
            )
        self.assertEqual(off_resp.status_code, 403)

        mock_db.get_user_from_token = AsyncMock(return_value={"id": "u-sup-south"})
        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            south_resp = self.client.post(
                "/api/v1/supervisor/complaints/cmp-pending-1/verify-resolution",
                headers={"Authorization": "Bearer south-jwt"},
                json={"decision": "approved", "remarks": "Wrong zone approval attempt."},
            )
        self.assertEqual(south_resp.status_code, 403)

        # 3. Active Central Zone Supervisor approves -> status='closed', verified fields & citizen notified
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "u-sup-central"})
        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            approve_resp = self.client.post(
                "/api/v1/supervisor/complaints/cmp-pending-1/verify-resolution",
                headers={"Authorization": "Bearer sup-central-jwt"},
                json={"decision": "approved", "remarks": "Verified valve seal photos cleanly."},
            )
        self.assertEqual(approve_resp.status_code, 200)
        body = approve_resp.json()
        self.assertEqual(body["new_status"], "closed")
        self.assertEqual(body["supervisor_verification_status"], "approved")
        comp = mock_db._tables["complaints"][0]
        self.assertEqual(comp["status"], "closed")
        self.assertEqual(comp["supervisor_verification_status"], "approved")
        self.assertEqual(comp["supervisor_verified_by"], "u-sup-central")
        self.assertIsNotNone(comp["supervisor_verified_at"])
        self.assertEqual(comp["supervisor_verification_remarks"], "Verified valve seal photos cleanly.")
        self.assertIsNotNone(comp["resolved_at"])
        self.assertEqual(mock_db._tables["complaint_history"][-1]["new_status"], "closed")

        citizen_res_notices = [
            n for n in mock_db._tables["notifications"]
            if n["user_id"] == "cit-1" and n["notification_type"] == "resolution"
        ]
        self.assertEqual(len(citizen_res_notices), 1)
        self.assertIn("Verified & Completed", citizen_res_notices[0]["title"])

        # 4. Now Citizen verification unlocks and succeeds
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "cit-1"})
        with patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db):
            cit_resp = self.client.post(
                "/api/v1/complaints/cmp-pending-1/verify-resolution",
                headers={"Authorization": "Bearer cit-jwt"},
                json={"verification_outcome": "accepted", "rating": 5, "feedback_text": "No leaks now."},
            )
        self.assertEqual(cit_resp.status_code, 201)
        self.assertEqual(cit_resp.json()["new_complaint_status"], "closed")

    def test_supervisor_rejection_requires_remarks_blocks_cross_zone_reassign_and_reopens(self) -> None:
        mock_db = make_mock_client(self._base_seed())
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "u-sup-central"})

        # Rejection without >=5 char remarks fails 422
        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            missing_remarks = self.client.post(
                "/api/v1/supervisor/complaints/cmp-pending-1/verify-resolution",
                headers={"Authorization": "Bearer sup-central-jwt"},
                json={"decision": "rejected", "remarks": "no"},
            )
        self.assertEqual(missing_remarks.status_code, 422)

        # Reassignment to South officer fails 403
        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            cross_zone_reassign = self.client.post(
                "/api/v1/supervisor/complaints/cmp-pending-1/verify-resolution",
                headers={"Authorization": "Bearer sup-central-jwt"},
                json={
                    "decision": "rejected",
                    "remarks": "Leak persists in resolution photo; sending different officer.",
                    "reassign_officer_id": "off-south",
                },
            )
        self.assertEqual(cross_zone_reassign.status_code, 403)

        # Valid rejection + valid same-ward reassignment succeeds
        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            reject_resp = self.client.post(
                "/api/v1/supervisor/complaints/cmp-pending-1/verify-resolution",
                headers={"Authorization": "Bearer sup-central-jwt"},
                json={
                    "decision": "rejected",
                    "remarks": "Gasket still weeping in resolution proof photo; re-seal joint.",
                    "reassign_officer_id": "off-w1-backup",
                },
            )
        self.assertEqual(reject_resp.status_code, 200)
        body = reject_resp.json()
        self.assertEqual(body["new_status"], "reopened")
        self.assertEqual(body["supervisor_verification_status"], "rejected")
        self.assertEqual(body["assigned_officer_id"], "off-w1-backup")

        comp = mock_db._tables["complaints"][0]
        self.assertEqual(comp["status"], "reopened")
        self.assertIsNone(comp["resolved_at"])
        self.assertEqual(mock_db._tables["complaint_history"][-1]["new_status"], "reopened")

        off_notices = [
            n for n in mock_db._tables["notifications"]
            if n["user_id"] == "u-off-w1-backup" and n["target_role"] == "officer"
        ]
        self.assertEqual(len(off_notices), 1)

    def test_migration_0018_enforces_officer_verification_guard_and_supervisor_triggers(self) -> None:
        migration_path = (
            Path(__file__).resolve().parents[2]
            / "supabase"
            / "migrations"
            / "202612120018_supervisor_verification_and_routing_audit.sql"
        )
        self.assertTrue(migration_path.exists())
        sql = migration_path.read_text(encoding="utf-8")
        self.assertIn("supervisor_verification_status", sql)
        self.assertIn("enforce_supervisor_verification_workflow", sql)
        self.assertIn("notify_supervisors_on_verification_pending", sql)
        self.assertIn("trg_complaints_supervisor_verification_guard", sql)
        self.assertIn("trg_complaints_notify_supervisors_verification", sql)
        self.assertIn("is_supervisor_active(auth.uid())", sql)
        self.assertIn("_citizen_rpc_verification_context", sql)


if __name__ == "__main__":
    unittest.main()
