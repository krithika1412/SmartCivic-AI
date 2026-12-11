import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.main import app


class ComplaintPipelineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_process_complaint_rejects_non_owner(self) -> None:
        with patch("app.api.routes.complaints.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "other-citizen"})
            instance.select = AsyncMock(
                return_value=[
                    {
                        "id": "cmp-1",
                        "complaint_number": "SC-2026-01001",
                        "citizen_id": "owner-citizen",
                        "title": "Broken pipe",
                        "description": "Water leak on street",
                        "category": "Pending AI",
                    }
                ]
            )

            resp = self.client.post(
                "/api/v1/complaints/cmp-1/process",
                headers={"Authorization": "Bearer valid-jwt"},
            )
            self.assertEqual(resp.status_code, 403)

    def test_process_complaint_runs_ai_ward_and_routing(self) -> None:
        with (
            patch("app.api.routes.complaints.SupabaseBackendClient") as client_cls,
            patch("app.services.ward_service.SupabaseBackendClient") as ward_client_cls,
            patch("app.api.routes.complaints.ComplaintRoutingService") as route_svc_cls,
        ):
            main_client = client_cls.return_value
            main_client.is_configured = True
            main_client.get_user_from_token = AsyncMock(return_value={"id": "citizen-1"})
            main_client.select = AsyncMock(
                side_effect=[
                    [
                        {
                            "id": "cmp-1",
                            "complaint_number": "SC-2026-01001",
                            "citizen_id": "citizen-1",
                            "title": "Urgent water pipe burst near Metro",
                            "description": "Major water leakage flooding the road.",
                            "category": "Pending AI",
                            "latitude": 12.975,
                            "longitude": 77.590,
                            "address": "MG Road",
                            "ward_id": None,
                            "zone_id": None,
                        }
                    ],
                ]
            )
            main_client.update_rows = AsyncMock(return_value=[{}])
            main_client.insert_row = AsyncMock(return_value=[{}])

            ward_client = ward_client_cls.return_value
            ward_client.is_configured = True
            ward_client.select = AsyncMock(
                return_value=[
                    {
                        "id": "ward-1",
                        "ward_number": "W-01",
                        "ward_name": "Civic Center Ward",
                        "zone_id": "zone-1",
                        "zones": {"id": "zone-1", "zone_code": "ZN-CENTRAL", "zone_name": "Central"},
                        "boundary_geojson": {
                            "type": "Polygon",
                            "coordinates": [[[77.585, 12.970], [77.595, 12.970], [77.595, 12.980], [77.585, 12.980], [77.585, 12.970]]],
                        },
                    }
                ]
            )

            from app.services.routing_service import RoutingExecutionResult

            route_svc = route_svc_cls.return_value
            route_svc.route_and_notify = AsyncMock(
                return_value=RoutingExecutionResult(
                    routing_status="assigned",
                    department_id="dept-water",
                    department_code="DEPT-WATER",
                    department_name="Water Supply & Pipelines",
                    officer_id="off-water-1",
                    fallback_officer_id=None,
                    routing_priority=1,
                    sla_hours=36,
                    used_fallback=False,
                    escalated=False,
                    explanation="Assigned to Water Supply ward officer.",
                )
            )

            resp = self.client.post(
                "/api/v1/complaints/cmp-1/process",
                headers={"Authorization": "Bearer valid-jwt"},
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["status"], "assigned")
            self.assertEqual(body["category"], "Water supply")
            self.assertIn(body["severity"], ("Low", "Medium"))
            self.assertEqual(body["ward_code"], "W-01")
            self.assertEqual(body["zone_code"], "ZN-CENTRAL")
            self.assertEqual(body["assigned_department_code"], "DEPT-WATER")
            self.assertEqual(body["assigned_officer_id"], "off-water-1")

    def test_corroborate_existing_complaint(self) -> None:
        with patch("app.api.routes.complaints.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "citizen-2"})
            instance.select = AsyncMock(
                side_effect=[
                    [
                        {
                            "id": "cmp-1",
                            "complaint_number": "SC-2026-00001",
                            "status": "in_progress",
                            "risk_score": 50,
                            "assigned_officer_id": "off-1",
                        }
                    ],
                    [{"user_id": "u-off-1"}],
                ]
            )
            instance.insert_row = AsyncMock(return_value=[{}])
            instance.update_rows = AsyncMock(return_value=[{}])

            resp = self.client.post(
                "/api/v1/complaints/corroborate",
                headers={"Authorization": "Bearer valid-jwt"},
                json={
                    "complaint_number": "sc-2026-00001",
                    "additional_description": "Confirmed flooding on the east lane too.",
                },
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json()["complaint_number"], "SC-2026-00001")
            instance.update_rows.assert_awaited_once()
            officer_notifs = [
                call.args[1]
                for call in instance.insert_row.await_args_list
                if call.args[0] == "notifications"
            ]
            self.assertEqual(len(officer_notifs), 1)
            self.assertEqual(officer_notifs[0]["user_id"], "u-off-1")
            self.assertEqual(officer_notifs[0]["target_role"], "officer")
            self.assertIn("Supporting Report Received", officer_notifs[0]["title"])

    def test_process_complaint_is_idempotent_when_already_assigned(self) -> None:
        with (
            patch("app.api.routes.complaints.SupabaseBackendClient") as client_cls,
            patch("app.api.routes.complaints.ComplaintRoutingService") as route_svc_cls,
        ):
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "citizen-1"})
            instance.select = AsyncMock(
                side_effect=[
                    [
                        {
                            "id": "cmp-already-1",
                            "complaint_number": "SC-2026-07777",
                            "citizen_id": "citizen-1",
                            "status": "assigned",
                            "category": "Water supply",
                            "severity": "High",
                            "ai_confidence": 0.92,
                            "ward_id": "ward-1",
                            "zone_id": "zone-1",
                            "assigned_department_id": "dept-water",
                            "assigned_officer_id": "off-water-1",
                            "routing_status": "assigned",
                            "routing_explanation": "Already routed to officer.",
                            "is_priority": True,
                            "due_at": "2026-12-12T10:00:00Z",
                        }
                    ],
                    [{"ward_number": "W-01", "zones": {"zone_code": "ZN-1"}}],
                    [{"department_code": "DEPT-WATER", "department_name": "Water Supply"}],
                ]
            )
            instance.update_rows = AsyncMock(return_value=[])
            instance.insert_row = AsyncMock(return_value=[])

            resp = self.client.post(
                "/api/v1/complaints/cmp-already-1/process",
                headers={"Authorization": "Bearer valid-jwt"},
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["assigned_officer_id"], "off-water-1")
            self.assertIn("duplicate assignment skipped", body["message"].lower())
            route_svc_cls.return_value.route_and_notify.assert_not_called()
            instance.update_rows.assert_not_called()


if __name__ == "__main__":
    unittest.main()
