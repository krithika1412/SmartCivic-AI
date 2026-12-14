import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.main import app


def make_mock_client(seed: dict) -> MagicMock:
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


class RoutingFixesTests(unittest.TestCase):
    def setUp(self) -> None:
        app.state.rate_limiter.reset()
        self.client = TestClient(app)

    def _seed(self) -> dict:
        return {
            "users": [
                {"id": "cit-1", "role": "citizen", "full_name": "Citizen One"},
                {"id": "u-krithika", "role": "officer", "full_name": "Krithika"},
                {"id": "u-water-off", "role": "officer", "full_name": "Water Officer"},
                {"id": "u-inactive-off", "role": "officer", "full_name": "Inactive Officer"},
                {"id": "u-south-off", "role": "officer", "full_name": "South Officer"},
                {"id": "u-pwd-head", "role": "department_head", "full_name": "Rohan Dept Head"},
                {"id": "u-sup-central", "role": "supervisor", "full_name": "Central Supervisor"},
            ],
            "zones": [
                {"id": "zone-central", "zone_code": "ZN-CENTRAL", "zone_name": "Central Civic Zone"},
                {"id": "zone-south", "zone_code": "ZN-SOUTH", "zone_name": "South Municipal Zone"},
            ],
            "wards": [
                {
                    "id": "ward-1",
                    "ward_number": "W-01",
                    "ward_name": "Civic Center Ward",
                    "zone_id": "zone-central",
                    "is_active": True,
                    "zones": {"zone_code": "ZN-CENTRAL"},
                },
            ],
            "departments": [
                {"id": "dept-pwd", "department_code": "DEPT-PWD", "department_name": "Public Works & Infrastructure", "main_department_id": None, "is_active": True},
                {"id": "dept-roads", "department_code": "DEPT-ROADS", "department_name": "Roads & Pothole Maintenance", "main_department_id": "dept-pwd", "is_active": True},
                {"id": "dept-water", "department_code": "DEPT-WATER", "department_name": "Water Supply & Pipelines", "main_department_id": None, "is_active": True},
                {"id": "dept-review", "department_code": "DEPT-REVIEW", "department_name": "Central Routing Review Queue", "main_department_id": None, "is_active": True},
            ],
            "complaint_categories": [
                {"category_name": "Roads & Traffic", "default_department_id": "dept-roads", "active": True},
            ],
            "department_ward_mapping": [
                {"department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-central", "routing_priority": 1},
            ],
            "sla_rules": [
                {"category": "Roads & Traffic", "severity": "Medium", "resolution_hours": 72, "is_active": True},
            ],
            "officers": [
                {"id": "off-krithika", "user_id": "u-krithika", "department_id": "dept-pwd", "ward_id": "ward-1", "zone_id": "zone-central", "designation": "Junior Engineer", "availability_status": "available", "is_active": True},
                {"id": "off-water", "user_id": "u-water-off", "department_id": "dept-water", "ward_id": "ward-1", "zone_id": "zone-central", "designation": "Water Insp", "availability_status": "available", "is_active": True},
                {"id": "off-inactive", "user_id": "u-inactive-off", "department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-central", "designation": "Inactive Insp", "availability_status": "available", "is_active": False},
                {"id": "off-south", "user_id": "u-south-off", "department_id": "dept-roads", "ward_id": "ward-5", "zone_id": "zone-south", "designation": "South Insp", "availability_status": "available", "is_active": True},
                {"id": "off-pwd-head", "user_id": "u-pwd-head", "department_id": "dept-pwd", "ward_id": None, "zone_id": "zone-central", "designation": "Chief Engineer", "availability_status": "available", "is_active": True},
                {"id": "off-sup-central", "user_id": "u-sup-central", "department_id": None, "ward_id": None, "zone_id": "zone-central", "designation": "Zone Supervisor", "availability_status": "available", "is_active": True},
            ],
            "supervisor_assignments": [
                {"id": "sa-central", "user_id": "u-sup-central", "zone_id": "zone-central", "ward_id": None, "department_id": None, "is_active": True},
            ],
            "routing_fallback_rules": [],
            "duplicate_detection_config": [],
            "risk_engine_config": [],
            "ai_inference_logs": [],
            "complaint_history": [],
            "complaint_reassignments": [],
            "complaint_escalations": [],
            "notifications": [],
            "routing_history": [
                {
                    "id": "rh-init-1",
                    "complaint_id": "cmp-unzoned-assign",
                    "category": "Roads and potholes",
                    "subcategory": "Asphalt crack or cave-in",
                    "ward_id": None,
                    "zone_id": None,
                    "department_id": "dept-roads",
                    "officer_id": None,
                    "routing_status": "department_assigned",
                    "used_fallback": True,
                    "escalated": False,
                    "explanation": "Initial department queue assignment.",
                }
            ],
            "complaints": [
                {
                    "id": "cmp-manual-ward",
                    "complaint_number": "SC-2026-9101",
                    "citizen_id": "cit-1",
                    "title": "Deep pothole near junction",
                    "description": "Large pothole holding rainwater on main road.",
                    "category": "Pending AI",
                    "subcategory": None,
                    "latitude": 11.0168,
                    "longitude": 76.9558,
                    "ward_id": "ward-1",
                    "zone_id": None,
                    "status": "submitted",
                },
                {
                    "id": "cmp-unzoned-assign",
                    "complaint_number": "SC-2026-9102",
                    "citizen_id": "cit-1",
                    "title": "Asphalt crack or cave-in near bazaar",
                    "description": "Road surface damaged near bazaar gate.",
                    "category": "Roads and potholes",
                    "subcategory": "Asphalt crack or cave-in",
                    "severity": "Medium",
                    "status": "triaged",
                    "routing_status": "department_assigned",
                    "assigned_department_id": "dept-roads",
                    "assigned_officer_id": None,
                    "ward_id": None,
                    "zone_id": None,
                    "is_priority": False,
                },
                {
                    "id": "cmp-zoned-sup",
                    "complaint_number": "SC-2026-9103",
                    "citizen_id": "cit-1",
                    "title": "Road trench unpatched",
                    "description": "Unpatched trench near Civic Center.",
                    "category": "Roads and potholes",
                    "subcategory": "Deep pothole",
                    "severity": "Medium",
                    "status": "triaged",
                    "routing_status": "department_assigned",
                    "assigned_department_id": "dept-roads",
                    "assigned_officer_id": None,
                    "ward_id": "ward-1",
                    "zone_id": "zone-central",
                    "is_priority": False,
                },
            ],
        }

    def test_manual_ward_selection_backfills_zone_id_on_process(self) -> None:
        mock_db = make_mock_client(self._seed())
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "cit-1"})

        with (
            patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db),
            patch("app.services.risk_service.SupabaseBackendClient", return_value=mock_db),
            patch("app.services.ward_service.SupabaseBackendClient", return_value=mock_db),
        ):
            resp = self.client.post(
                "/api/v1/complaints/cmp-manual-ward/process",
                headers={"Authorization": "Bearer cit-jwt"},
            )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["ward_code"], "W-01")
        self.assertEqual(body["zone_code"], "ZN-CENTRAL")
        comp = next(c for c in mock_db._tables["complaints"] if c["id"] == "cmp-manual-ward")
        self.assertEqual(comp["ward_id"], "ward-1")
        self.assertEqual(comp["zone_id"], "zone-central")
        latest_rh = [r for r in mock_db._tables["routing_history"] if r["complaint_id"] == "cmp-manual-ward"][-1]
        self.assertEqual(latest_rh["ward_id"], "ward-1")
        self.assertEqual(latest_rh["zone_id"], "zone-central")

    def test_manual_assign_endpoint_syncs_routing_status_history_and_preserves_subdepartment(self) -> None:
        mock_db = make_mock_client(self._seed())
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "u-pwd-head"})

        with (
            patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db),
            patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db),
        ):
            resp = self.client.post(
                "/api/v1/complaints/cmp-unzoned-assign/assign",
                headers={"Authorization": "Bearer head-jwt"},
                json={
                    "officer_id": "off-krithika",
                    "reason": "Assigning Junior Engineer under Public Works umbrella.",
                },
            )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["routing_status"], "assigned")
        self.assertEqual(body["assigned_officer_id"], "off-krithika")
        # Operational sub-department DEPT-ROADS must be preserved when assigning parent DEPT-PWD officer
        self.assertEqual(body["assigned_department_id"], "dept-roads")

        comp = next(c for c in mock_db._tables["complaints"] if c["id"] == "cmp-unzoned-assign")
        self.assertEqual(comp["status"], "assigned")
        self.assertEqual(comp["routing_status"], "assigned")
        self.assertEqual(comp["assigned_department_id"], "dept-roads")
        self.assertEqual(comp["assigned_officer_id"], "off-krithika")

        rh_entries = [r for r in mock_db._tables["routing_history"] if r["complaint_id"] == "cmp-unzoned-assign"]
        self.assertEqual(len(rh_entries), 2)
        self.assertEqual(rh_entries[-1]["routing_status"], "assigned")
        self.assertEqual(rh_entries[-1]["department_id"], "dept-roads")
        self.assertEqual(rh_entries[-1]["officer_id"], "off-krithika")

        self.assertEqual(mock_db._tables["complaint_history"][-1]["new_status"], "assigned")
        notif_roles = {(n["user_id"], n["target_role"]) for n in mock_db._tables["notifications"]}
        self.assertIn(("u-krithika", "officer"), notif_roles)
        self.assertIn(("cit-1", "citizen"), notif_roles)

    def test_manual_assign_enforces_roles_activity_hierarchy_and_supervisor_zone_scope(self) -> None:
        mock_db = make_mock_client(self._seed())

        # 1) Citizen or Field Officer cannot call /assign -> 403
        for uid in ("cit-1", "u-krithika"):
            mock_db.get_user_from_token = AsyncMock(return_value={"id": uid})
            with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
                r = self.client.post(
                    "/api/v1/complaints/cmp-zoned-sup/assign",
                    headers={"Authorization": "Bearer user-jwt"},
                    json={"officer_id": "off-krithika", "reason": "Unauthorized attempt"},
                )
            self.assertEqual(r.status_code, 403)

        # 2) Dept Head cannot assign inactive officer or non-officer user -> 422
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "u-pwd-head"})
        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            r_inactive = self.client.post(
                "/api/v1/complaints/cmp-unzoned-assign/assign",
                headers={"Authorization": "Bearer head-jwt"},
                json={"officer_id": "off-inactive", "reason": "Try assigning inactive account"},
            )
            r_sup_target = self.client.post(
                "/api/v1/complaints/cmp-unzoned-assign/assign",
                headers={"Authorization": "Bearer head-jwt"},
                json={"officer_id": "off-sup-central", "reason": "Try assigning supervisor role"},
            )
            r_wrong_dept = self.client.post(
                "/api/v1/complaints/cmp-unzoned-assign/assign",
                headers={"Authorization": "Bearer head-jwt"},
                json={"officer_id": "off-water", "reason": "Try assigning cross-department officer"},
            )
        self.assertEqual(r_inactive.status_code, 422)
        self.assertEqual(r_sup_target.status_code, 422)
        self.assertEqual(r_wrong_dept.status_code, 403)

        # 3) Supervisor cannot assign unzoned complaint or cross-zone officer -> 403
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "u-sup-central"})
        with patch("app.api.routes.risk.SupabaseBackendClient", return_value=mock_db):
            r_unzoned = self.client.post(
                "/api/v1/complaints/cmp-unzoned-assign/assign",
                headers={"Authorization": "Bearer sup-jwt"},
                json={"officer_id": "off-krithika", "reason": "Supervisor on unzoned ticket"},
            )
            r_cross_zone = self.client.post(
                "/api/v1/complaints/cmp-zoned-sup/assign",
                headers={"Authorization": "Bearer sup-jwt"},
                json={"officer_id": "off-south", "reason": "Supervisor cross-zone officer"},
            )
            r_valid_sup = self.client.post(
                "/api/v1/complaints/cmp-zoned-sup/assign",
                headers={"Authorization": "Bearer sup-jwt"},
                json={"officer_id": "off-krithika", "reason": "Valid in-zone supervisor allocation"},
            )
        self.assertEqual(r_unzoned.status_code, 403)
        self.assertEqual(r_cross_zone.status_code, 403)
        self.assertEqual(r_valid_sup.status_code, 200)
        self.assertEqual(r_valid_sup.json()["routing_status"], "assigned")
        self.assertEqual(r_valid_sup.json()["assigned_department_id"], "dept-roads")


if __name__ == "__main__":
    unittest.main()
