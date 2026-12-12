import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi.testclient import TestClient

from app.main import app


class AdminStaffAuthTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def _configure_settings(self, mock_settings):
        mock_settings.supabase_url = "https://example.supabase.co"
        mock_settings.supabase_service_role_key = "service-role-secret"
        return mock_settings

    def test_missing_bearer_token_returns_401(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True

            resp = self.client.post(
                "/api/v1/admin/staff",
                json={
                    "email": "new.officer@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "New Officer",
                    "role": "officer",
                    "department_id": "dept-1",
                    "zone_id": "zone-1",
                    "designation": "Inspector",
                },
            )
            self.assertEqual(resp.status_code, 401)

    def test_non_admin_caller_returns_403(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "citizen-1"})
            instance.select = AsyncMock(return_value=[{"id": "citizen-1", "role": "citizen"}])

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer valid-citizen-jwt"},
                json={
                    "email": "new.officer@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "New Officer",
                    "role": "officer",
                    "department_id": "dept-1",
                    "zone_id": "zone-1",
                    "designation": "Inspector",
                },
            )
            self.assertEqual(resp.status_code, 403)

    def test_admin_staff_role_requires_department_zone_designation(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})
            instance.select = AsyncMock(return_value=[{"id": "admin-1", "role": "admin"}])

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer valid-admin-jwt"},
                json={
                    "email": "new.officer@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "New Officer",
                    "role": "officer",
                },
            )
            self.assertEqual(resp.status_code, 422)

    def test_admin_creates_verified_officer_successfully(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})
            instance.select = AsyncMock(return_value=[{"id": "admin-1", "role": "admin"}])
            instance.create_auth_user = AsyncMock(return_value={"id": "new-officer-user-id"})
            instance.upsert_rows = AsyncMock(
                side_effect=[
                    [{"id": "new-officer-user-id", "role": "officer"}],
                    [{"id": "officer-row-id"}],
                ]
            )

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer valid-admin-jwt"},
                json={
                    "email": "Officer.One@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "Officer One",
                    "phone": "+1-555-0190",
                    "role": "officer",
                    "department_id": "dept-roads",
                    "zone_id": "zone-central",
                    "ward_id": "ward-01",
                    "designation": "Road Inspector",
                },
            )
            self.assertEqual(resp.status_code, 201)
            body = resp.json()
            self.assertEqual(body["user_id"], "new-officer-user-id")
            self.assertEqual(body["role"], "officer")
            self.assertEqual(body["officer_id"], "officer-row-id")
            self.assertEqual(body["email"], "officer.one@smartcivic.gov")

    def test_admin_resets_user_access_and_updates_duplicate_config(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})
            instance.select = AsyncMock(
                side_effect=[
                    [{"id": "admin-1", "role": "admin"}],
                    [{"id": "u-1", "email": "citizen@smartcivic.gov", "full_name": "Citizen"}],
                    [{"id": "admin-1", "role": "admin"}],
                    [],
                ]
            )
            instance.send_password_recovery = AsyncMock(return_value=None)
            instance.upsert_rows = AsyncMock(return_value=[{"config_name": "default"}])

            reset_resp = self.client.post(
                "/api/v1/admin/users/u-1/reset-access",
                headers={"Authorization": "Bearer valid-admin-jwt"},
            )
            self.assertEqual(reset_resp.status_code, 200)
            self.assertIn("citizen@smartcivic.gov", reset_resp.json()["message"])
            instance.send_password_recovery.assert_awaited_once_with("citizen@smartcivic.gov")

            cfg_resp = self.client.put(
                "/api/v1/admin/duplicate-config",
                headers={"Authorization": "Bearer valid-admin-jwt"},
                json={"similarity_threshold": 0.78, "max_distance_meters": 300},
            )
            self.assertEqual(cfg_resp.status_code, 200)
            self.assertAlmostEqual(cfg_resp.json()["similarity_threshold"], 0.78)
            self.assertEqual(cfg_resp.json()["max_distance_meters"], 300)

    def test_admin_rejects_mismatched_ward_and_zone_mapping(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})
            instance.select = AsyncMock(
                side_effect=[
                    [{"id": "admin-1", "role": "admin"}],
                    [{"id": "ward-south-09", "zone_id": "zone-south", "is_active": True}],
                ]
            )

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer valid-admin-jwt"},
                json={
                    "email": "officer.mismatch@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "Mismatch Officer",
                    "role": "officer",
                    "department_id": "dept-roads",
                    "zone_id": "zone-north",
                    "ward_id": "ward-south-09",
                    "designation": "Inspector",
                },
            )
            self.assertEqual(resp.status_code, 422)
            self.assertIn("zone", resp.json()["detail"].lower())

    def test_admin_creates_zone_wide_supervisor_without_department(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})
            instance.select = AsyncMock(
                side_effect=[
                    [{"id": "admin-1", "role": "admin"}],
                    [],  # no pre-existing supervisor_assignments
                ]
            )
            instance.create_auth_user = AsyncMock(return_value={"id": "sup-central-uid"})
            instance.upsert_rows = AsyncMock(
                side_effect=[
                    [{"id": "sup-central-uid", "role": "supervisor"}],
                    [{"id": "sup-officer-row"}],
                ]
            )
            instance.insert_row = AsyncMock(return_value=[{"id": "sa-row-1"}])

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer valid-admin-jwt"},
                json={
                    "email": "supervisor.central@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "Central Zone Supervisor",
                    "role": "supervisor",
                    "zone_id": "zone-central",
                    "designation": "Zone Supervisor",
                },
            )
            self.assertEqual(resp.status_code, 201)
            body = resp.json()
            self.assertEqual(body["role"], "supervisor")
            self.assertEqual(body["officer_id"], "sup-officer-row")

            officer_upsert_payload = instance.upsert_rows.await_args_list[1].args[1]
            self.assertIsNone(officer_upsert_payload["department_id"])
            self.assertEqual(officer_upsert_payload["zone_id"], "zone-central")

            instance.insert_row.assert_awaited_once_with(
                "supervisor_assignments",
                {
                    "user_id": "sup-central-uid",
                    "zone_id": "zone-central",
                    "ward_id": None,
                    "department_id": None,
                    "is_active": True,
                },
            )

    def test_department_head_still_requires_department_id(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})
            instance.select = AsyncMock(return_value=[{"id": "admin-1", "role": "admin"}])

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer valid-admin-jwt"},
                json={
                    "email": "head.nodept@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "Head Missing Dept",
                    "role": "department_head",
                    "zone_id": "zone-central",
                    "designation": "Department Head",
                },
            )
            self.assertEqual(resp.status_code, 422)

    def test_supervisor_without_zone_id_is_rejected(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})
            instance.select = AsyncMock(return_value=[{"id": "admin-1", "role": "admin"}])

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer valid-admin-jwt"},
                json={
                    "email": "sup.nozone@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "Supervisor No Zone",
                    "role": "supervisor",
                    "designation": "Zone Supervisor",
                },
            )
            self.assertEqual(resp.status_code, 422)
            self.assertIn("zone_id", resp.json()["detail"].lower())

    def test_duplicate_email_never_overwrites_existing_admin_or_staff_accounts(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            instance = client_cls.return_value
            instance.is_configured = True
            instance.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})
            instance.select = AsyncMock(return_value=[{"id": "admin-1", "role": "admin"}])
            req = httpx.Request("POST", "https://example.supabase.co/auth/v1/admin/users")
            res = httpx.Response(422, request=req, text="User already registered")
            instance.create_auth_user = AsyncMock(
                side_effect=httpx.HTTPStatusError("duplicate", request=req, response=res)
            )
            instance.upsert_rows = AsyncMock()
            instance.insert_row = AsyncMock()

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer valid-admin-jwt"},
                json={
                    "email": "existing.admin@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "Duplicate Attempt Supervisor",
                    "role": "supervisor",
                    "zone_id": "zone-central",
                    "designation": "Zone Supervisor",
                },
            )
            self.assertEqual(resp.status_code, 400)
            instance.upsert_rows.assert_not_called()
            instance.insert_row.assert_not_called()


if __name__ == "__main__":
    unittest.main()
