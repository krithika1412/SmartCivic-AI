import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from fastapi.testclient import TestClient
import httpx

from app.main import app


def _make_reference_seed():
    zones = [
        {"id": "z-central", "zone_code": "ZN-CENTRAL", "zone_name": "Central Civic Zone"},
        {"id": "z-north", "zone_code": "ZN-NORTH", "zone_name": "North Municipal Zone"},
        {"id": "z-south", "zone_code": "ZN-SOUTH", "zone_name": "South Municipal Zone"},
    ]
    wards = [
        {"id": "w-01", "ward_number": "W-01", "ward_name": "Civic Center Ward", "zone_id": "z-central", "is_active": True},
        {"id": "w-02", "ward_number": "W-02", "ward_name": "Market Square Ward", "zone_id": "z-central", "is_active": True},
        {"id": "w-03", "ward_number": "W-03", "ward_name": "North Ridge Ward", "zone_id": "z-north", "is_active": True},
        {"id": "w-04", "ward_number": "W-04", "ward_name": "Tech Corridor Ward", "zone_id": "z-north", "is_active": True},
        {"id": "w-05", "ward_number": "W-05", "ward_name": "Lakeside South Ward", "zone_id": "z-south", "is_active": True},
        {"id": "w-06", "ward_number": "W-06", "ward_name": "Greenbelt South Ward", "zone_id": "z-south", "is_active": True},
    ]
    departments = [
        {"id": "d-pwd", "department_code": "DEPT-PWD", "department_name": "Public Works & Infrastructure", "is_active": True},
        {"id": "d-roads", "department_code": "DEPT-ROADS", "department_name": "Roads & Pothole Maintenance", "is_active": True},
        {"id": "d-light", "department_code": "DEPT-LIGHT", "department_name": "Street Lighting & Electrical", "is_active": True},
        {"id": "d-water", "department_code": "DEPT-WATER", "department_name": "Water Supply & Pipelines", "is_active": True},
        {"id": "d-waste", "department_code": "DEPT-WASTE", "department_name": "Solid Waste & Drainage", "is_active": True},
        {"id": "d-env", "department_code": "DEPT-ENV", "department_name": "Parks & Urban Environment", "is_active": True},
    ]
    op_depts = [d for d in departments if d["department_code"] != "DEPT-PWD"]
    mappings = []
    idx = 1
    for w in wards:
        for d in op_depts:
            mappings.append(
                {
                    "id": f"map-{idx}",
                    "department_id": d["id"],
                    "ward_id": w["id"],
                    "zone_id": w["zone_id"],
                    "routing_priority": 1,
                }
            )
            idx += 1

    # Initial DB state: 1 admin, 1 citizen, 1 pre-existing officer on DEPT-PWD (must not be modified or deleted)
    users = [
        {"id": "admin-1", "email": "admin@smartcivic.gov", "role": "admin"},
        {"id": "cit-1", "email": "citizen@example.com", "role": "citizen"},
        {"id": "existing-off-u1", "email": "pwd.officer@smartcivic.gov", "role": "officer"},
    ]
    officers = [
        {
            "id": "existing-off-1",
            "user_id": "existing-off-u1",
            "department_id": "d-pwd",
            "ward_id": "w-01",
            "zone_id": "z-central",
            "is_active": True,
        }
    ]
    return {
        "zones": zones,
        "wards": wards,
        "departments": departments,
        "department_ward_mapping": mappings,
        "users": users,
        "officers": officers,
    }


def _wire_mock_supabase(tables: dict, fail_email: str = ""):
    client = AsyncMock()
    client.is_configured = True
    client.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})

    async def select(table: str, select_cols: str = "*", filters=None, order=None, limit=None):
        rows = list(tables.get(table, []))
        if filters and "id" in filters and filters["id"].startswith("eq."):
            target_id = filters["id"][3:]
            rows = [r for r in rows if str(r.get("id")) == target_id]
        return [dict(r) for r in rows]

    async def create_auth_user(*, email: str, password: str, full_name: str, phone=None):
        if fail_email and email == fail_email:
            req = httpx.Request("POST", "https://example.supabase.co/auth/v1/admin/users")
            res = httpx.Response(422, request=req, text="Mock error")
            raise httpx.HTTPStatusError("err", request=req, response=res)
        return {"id": f"auth-{uuid4()}"}

    async def upsert_rows(table: str, values: dict, on_conflict: str):
        key_col = on_conflict
        key_val = values[key_col]
        existing = next((r for r in tables[table] if r.get(key_col) == key_val), None)
        if existing:
            existing.update(values)
            return [dict(existing)]
        row = {"id": values.get("id") or f"row-{uuid4()}", **values}
        tables[table].append(row)
        return [dict(row)]

    client.select = AsyncMock(side_effect=select)
    client.create_auth_user = AsyncMock(side_effect=create_auth_user)
    client.upsert_rows = AsyncMock(side_effect=upsert_rows)
    return client


class BulkOfficerProvisioningTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_requires_admin_and_explicit_confirmation_before_creating_accounts(self) -> None:
        # Non-admin blocked (403)
        non_admin_client = AsyncMock()
        non_admin_client.is_configured = True
        non_admin_client.get_user_from_token = AsyncMock(return_value={"id": "cit-1"})
        non_admin_client.select = AsyncMock(return_value=[{"id": "cit-1", "role": "citizen"}])

        with patch("app.api.routes.admin.SupabaseBackendClient", return_value=non_admin_client):
            r_forbidden = self.client.post(
                "/api/v1/admin/staff/bulk-officers/preview",
                headers={"Authorization": "Bearer citizen-jwt"},
                json={},
            )
            self.assertEqual(r_forbidden.status_code, 403)

        # Confirm=False rejected (400)
        tables = _make_reference_seed()
        mock_db = _wire_mock_supabase(tables)
        with patch("app.api.routes.admin.SupabaseBackendClient", return_value=mock_db):
            r_unconfirmed = self.client.post(
                "/api/v1/admin/staff/bulk-officers/create",
                headers={"Authorization": "Bearer admin-jwt"},
                json={"confirm": False},
            )
            self.assertEqual(r_unconfirmed.status_code, 400)
            mock_db.create_auth_user.assert_not_awaited()

    def test_preview_and_create_30_officers_is_idempotent_and_preserves_existing_accounts(self) -> None:
        tables = _make_reference_seed()
        mock_db = _wire_mock_supabase(tables)

        with patch("app.api.routes.admin.SupabaseBackendClient", return_value=mock_db):
            # 1. Preview returns 30 mappings (6 wards x 5 operational departments)
            prev_resp = self.client.post(
                "/api/v1/admin/staff/bulk-officers/preview",
                headers={"Authorization": "Bearer admin-jwt"},
                json={"email_domain": "smartcivic.gov"},
            )
            self.assertEqual(prev_resp.status_code, 200)
            preview = prev_resp.json()
            self.assertEqual(preview["total_mappings"], 30)
            self.assertEqual(preview["will_create_count"], 30)
            self.assertEqual(preview["skipped_count"], 0)
            self.assertEqual(len({item["email"] for item in preview["items"]}), 30)
            for item in preview["items"]:
                self.assertEqual(item["role"], "officer")
                self.assertTrue(item["is_active"])
                # Verify zone_id matches ward's zone
                ward = next(w for w in tables["wards"] if w["id"] == item["ward_id"])
                self.assertEqual(item["zone_id"], ward["zone_id"])

            # 2. Execute creation with explicit confirmation
            create_resp = self.client.post(
                "/api/v1/admin/staff/bulk-officers/create",
                headers={"Authorization": "Bearer admin-jwt"},
                json={"confirm": True, "email_domain": "smartcivic.gov"},
            )
            self.assertEqual(create_resp.status_code, 201)
            body = create_resp.json()
            self.assertEqual(body["total_mappings"], 30)
            self.assertEqual(body["attempted_count"], 30)
            self.assertEqual(body["created_count"], 30)
            self.assertEqual(body["skipped_count"], 0)
            self.assertEqual(body["failed_count"], 0)

            # Unique secure initial passwords returned per newly created account
            passwords = [r["initial_password"] for r in body["results"]]
            self.assertEqual(len(set(passwords)), 30)
            for pw in passwords:
                self.assertGreaterEqual(len(pw), 16)

            # Pre-existing citizen and DEPT-PWD officer untouched
            existing_pwd_off = next(o for o in tables["officers"] if o["id"] == "existing-off-1")
            self.assertEqual(existing_pwd_off["department_id"], "d-pwd")
            self.assertTrue(any(u["id"] == "cit-1" and u["role"] == "citizen" for u in tables["users"]))

            # Verification report shows 30/30 covered: 5 per ward, 6 per department
            report = body["verification_report"]
            self.assertTrue(report["coverage_complete"])
            self.assertEqual(report["total_expected_mappings"], 30)
            self.assertEqual(report["total_covered_mappings"], 30)
            self.assertEqual(len(report["counts_by_ward"]), 6)
            self.assertTrue(all(w["officer_count"] >= 5 and w["expected_count"] == 5 for w in report["counts_by_ward"]))
            self.assertEqual(len(report["counts_by_department"]), 5)
            self.assertTrue(all(d["officer_count"] == 6 and d["expected_count"] == 6 for d in report["counts_by_department"]))

            # 3. Re-running bulk creation prevents duplicates and creates 0 new accounts
            mock_db.create_auth_user.reset_mock()
            rerun_resp = self.client.post(
                "/api/v1/admin/staff/bulk-officers/create",
                headers={"Authorization": "Bearer admin-jwt"},
                json={"confirm": True, "email_domain": "smartcivic.gov"},
            )
            self.assertEqual(rerun_resp.status_code, 201)
            rerun = rerun_resp.json()
            self.assertEqual(rerun["created_count"], 0)
            self.assertEqual(rerun["skipped_count"], 30)
            self.assertEqual(rerun["failed_count"], 0)
            mock_db.create_auth_user.assert_not_awaited()

    def test_partial_upstream_failure_reports_honest_created_and_failed_counts(self) -> None:
        tables = _make_reference_seed()
        # One operational officer already exists on W-01 + DEPT-ROADS
        tables["users"].append({"id": "u-w1-roads", "email": "existing.roads@smartcivic.gov", "role": "officer"})
        tables["officers"].append(
            {
                "id": "off-w1-roads",
                "user_id": "u-w1-roads",
                "department_id": "d-roads",
                "ward_id": "w-01",
                "zone_id": "z-central",
                "is_active": True,
            }
        )
        # Fail one specific planned account (W-06 Parks/Env)
        mock_db = _wire_mock_supabase(tables, fail_email="officer.w06.env@smartcivic.gov")

        with patch("app.api.routes.admin.SupabaseBackendClient", return_value=mock_db):
            resp = self.client.post(
                "/api/v1/admin/staff/bulk-officers/create",
                headers={"Authorization": "Bearer admin-jwt"},
                json={"confirm": True, "email_domain": "smartcivic.gov"},
            )
            self.assertEqual(resp.status_code, 201)
            body = resp.json()
            self.assertEqual(body["total_mappings"], 30)
            self.assertEqual(body["skipped_count"], 1)
            self.assertEqual(body["created_count"], 28)
            self.assertEqual(body["failed_count"], 1)
            self.assertFalse(body["verification_report"]["coverage_complete"])
            self.assertEqual(body["verification_report"]["total_covered_mappings"], 29)


if __name__ == "__main__":
    unittest.main()
