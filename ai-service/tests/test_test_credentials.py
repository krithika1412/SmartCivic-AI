import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from fastapi.testclient import TestClient
import httpx

from app.main import app


def _make_full_seed():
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

    # DB has 1 admin, 1 citizen, 1 existing officer on DEPT-PWD (W-01), 0 supervisors
    auth_users = [
        {"id": "admin-1", "email": "admin@smartcivic.gov"},
        {"id": "cit-1", "email": "citizen@example.com"},
        {"id": "existing-off-u1", "email": "existing.pwd@smartcivic.gov"},
    ]
    users = [
        {"id": "admin-1", "email": "admin@smartcivic.gov", "full_name": "Admin", "role": "admin"},
        {"id": "cit-1", "email": "citizen@example.com", "full_name": "Citizen", "role": "citizen"},
        {"id": "existing-off-u1", "email": "existing.pwd@smartcivic.gov", "full_name": "PWD Officer", "role": "officer"},
    ]
    officers = [
        {
            "id": "existing-off-1",
            "user_id": "existing-off-u1",
            "department_id": "d-pwd",
            "ward_id": "w-01",
            "zone_id": "z-central",
            "designation": "PWD Officer",
            "is_active": True,
        }
    ]
    return {
        "zones": zones,
        "wards": wards,
        "departments": departments,
        "department_ward_mapping": mappings,
        "auth_users": auth_users,
        "users": users,
        "officers": officers,
        "supervisor_assignments": [],
    }


def _wire_mock_supabase(tables: dict, *, fail_login_email: str = ""):
    credentials_store = {}
    client = AsyncMock()
    client.is_configured = True
    client.get_user_from_token = AsyncMock(return_value={"id": "admin-1"})

    async def list_auth_users():
        return [dict(a) for a in tables["auth_users"]]

    async def select(table: str, select_cols: str = "*", filters=None, order=None, limit=None):
        rows = list(tables.get(table, []))
        if filters and "id" in filters and filters["id"].startswith("eq."):
            target = filters["id"][3:]
            rows = [r for r in rows if str(r.get("id")) == target]
        return [dict(r) for r in rows]

    async def create_auth_user(*, email: str, password: str, full_name: str, phone=None):
        if any(a["email"].lower() == email.lower() for a in tables["auth_users"]):
            req = httpx.Request("POST", "https://example.supabase.co/auth/v1/admin/users")
            res = httpx.Response(422, request=req, text="Duplicate auth user")
            raise httpx.HTTPStatusError("dup", request=req, response=res)
        uid = f"uid-{uuid4()}"
        tables["auth_users"].append({"id": uid, "email": email})
        credentials_store[email] = (uid, password)
        return {"id": uid, "email": email}

    async def upsert_rows(table: str, values: dict, on_conflict: str):
        key_val = values[on_conflict]
        existing = next((r for r in tables[table] if r.get(on_conflict) == key_val), None)
        if existing:
            existing.update(values)
            return [dict(existing)]
        row = {"id": values.get("id") or f"row-{uuid4()}", **values}
        tables[table].append(row)
        return [dict(row)]

    async def insert_row(table: str, values: dict):
        row = {"id": f"row-{uuid4()}", **values}
        tables[table].append(row)
        return [dict(row)]

    async def verify_password_login(*, email: str, password: str):
        if fail_login_email and email == fail_login_email:
            return None
        rec = credentials_store.get(email)
        if not rec or rec[1] != password:
            return None
        uid = rec[0]
        return {"access_token": f"jwt-for-{uid}", "user": {"id": uid, "email": email}}

    async def select_with_user_token(table: str, *, access_token: str, select_cols: str = "*", filters=None, limit=None):
        uid = access_token.replace("jwt-for-", "")
        rows = list(tables.get(table, []))
        if filters and "id" in filters and filters["id"].startswith("eq."):
            rows = [r for r in rows if str(r.get("id")) == filters["id"][3:]]
        if filters and "user_id" in filters and filters["user_id"].startswith("eq."):
            rows = [r for r in rows if str(r.get("user_id")) == filters["user_id"][3:]]
        # Verify caller JWT owns the queried row (simulating RLS scoping)
        rows = [
            r for r in rows
            if str(r.get("id") if table == "users" else r.get("user_id")) == uid
        ]
        return [dict(r) for r in rows]

    client.list_auth_users = AsyncMock(side_effect=list_auth_users)
    client.select = AsyncMock(side_effect=select)
    client.create_auth_user = AsyncMock(side_effect=create_auth_user)
    client.upsert_rows = AsyncMock(side_effect=upsert_rows)
    client.insert_row = AsyncMock(side_effect=insert_row)
    client.verify_password_login = AsyncMock(side_effect=verify_password_login)
    client.select_with_user_token = AsyncMock(side_effect=select_with_user_token)
    return client


class TestCredentialsProvisioningTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_requires_admin_and_confirmation_for_test_credentials(self) -> None:
        non_admin = AsyncMock()
        non_admin.is_configured = True
        non_admin.get_user_from_token = AsyncMock(return_value={"id": "cit-1"})
        non_admin.select = AsyncMock(return_value=[{"id": "cit-1", "role": "citizen"}])

        with patch("app.api.routes.admin.SupabaseBackendClient", return_value=non_admin):
            resp = self.client.post(
                "/api/v1/admin/test-credentials/preview",
                headers={"Authorization": "Bearer cit-jwt"},
                json={},
            )
            self.assertEqual(resp.status_code, 403)

        tables = _make_full_seed()
        mock_db = _wire_mock_supabase(tables)
        with patch("app.api.routes.admin.SupabaseBackendClient", return_value=mock_db):
            r_unconf = self.client.post(
                "/api/v1/admin/test-credentials/create",
                headers={"Authorization": "Bearer adm-jwt"},
                json={"confirm": False},
            )
            self.assertEqual(r_unconf.status_code, 400)
            mock_db.create_auth_user.assert_not_awaited()

    def test_provisions_3_supervisors_and_30_officers_preserves_existing_and_verifies_logins(self) -> None:
        tables = _make_full_seed()
        mock_db = _wire_mock_supabase(tables)

        with patch("app.api.routes.admin.SupabaseBackendClient", return_value=mock_db):
            # 1. Preview checks auth.users + public.users + officers
            prev = self.client.post(
                "/api/v1/admin/test-credentials/preview",
                headers={"Authorization": "Bearer adm-jwt"},
                json={"email_domain": "smartcivic.gov"},
            )
            self.assertEqual(prev.status_code, 200)
            pdata = prev.json()
            self.assertEqual(pdata["officers_found"], 1)
            self.assertEqual(pdata["supervisors_found"], 0)
            self.assertEqual(pdata["auth_users_checked"], 3)
            self.assertEqual(pdata["will_create_count"], 33)  # 3 zone supervisors + 30 ward/dept officers
            self.assertEqual(pdata["existing_count"], 1)     # pre-existing PWD officer preserved

            # 2. Confirm creation + real password-grant + RLS verification
            create_resp = self.client.post(
                "/api/v1/admin/test-credentials/create",
                headers={"Authorization": "Bearer adm-jwt"},
                json={"confirm": True, "email_domain": "smartcivic.gov"},
            )
            self.assertEqual(create_resp.status_code, 201)
            cdata = create_resp.json()
            self.assertEqual(cdata["created_count"], 33)
            self.assertEqual(cdata["existing_count"], 1)
            self.assertEqual(cdata["failed_count"], 0)
            self.assertEqual(cdata["verified_login_count"], 33)
            self.assertEqual(cdata["officers_found"], 31)
            self.assertEqual(cdata["supervisors_found"], 3)

            created_rows = [r for r in cdata["results"] if r["account_status"] == "created"]
            existing_rows = [r for r in cdata["results"] if r["account_status"] == "existing"]
            self.assertEqual(len(created_rows), 33)
            self.assertEqual(len(existing_rows), 1)
            self.assertEqual(existing_rows[0]["email"], "existing.pwd@smartcivic.gov")
            self.assertIsNone(existing_rows[0]["initial_password"])

            # Unique emails and unique CSPRNG passwords across all created accounts
            self.assertEqual(len({r["email"] for r in cdata["results"]}), 34)
            passwords = [r["initial_password"] for r in created_rows]
            self.assertEqual(len(set(passwords)), 33)
            for row in created_rows:
                self.assertTrue(row["login_verified"])
                self.assertTrue(row["permission_verified"])

            # Supervisors have zone-wide assignments (department_id=None, ward_id=None)
            self.assertEqual(len(tables["supervisor_assignments"]), 3)
            for sa in tables["supervisor_assignments"]:
                self.assertIsNotNone(sa["zone_id"])
                self.assertIsNone(sa["department_id"])
                self.assertIsNone(sa["ward_id"])
                self.assertTrue(sa["is_active"])

            # Pre-existing citizen and PWD officer untouched
            pwd_off = next(o for o in tables["officers"] if o["id"] == "existing-off-1")
            self.assertEqual(pwd_off["department_id"], "d-pwd")

            # 3. Running again creates 0 duplicates and preserves all 34 staff accounts
            mock_db.create_auth_user.reset_mock()
            rerun = self.client.post(
                "/api/v1/admin/test-credentials/create",
                headers={"Authorization": "Bearer adm-jwt"},
                json={"confirm": True, "email_domain": "smartcivic.gov"},
            )
            self.assertEqual(rerun.status_code, 201)
            rdata = rerun.json()
            self.assertEqual(rdata["created_count"], 0)
            self.assertEqual(rdata["existing_count"], 34)
            self.assertEqual(rdata["failed_count"], 0)
            mock_db.create_auth_user.assert_not_awaited()

    def test_detects_auth_only_email_conflict_and_honest_login_verification_failure(self) -> None:
        tables = _make_full_seed()
        # Simulate an account already present in Supabase auth.users ONLY (missing in public.users)
        tables["auth_users"].append({"id": "orphan-auth-1", "email": "supervisor.central@smartcivic.gov"})
        mock_db = _wire_mock_supabase(tables, fail_login_email="supervisor.north@smartcivic.gov")

        with patch("app.api.routes.admin.SupabaseBackendClient", return_value=mock_db):
            resp = self.client.post(
                "/api/v1/admin/test-credentials/create",
                headers={"Authorization": "Bearer adm-jwt"},
                json={"confirm": True, "email_domain": "smartcivic.gov"},
            )
            self.assertEqual(resp.status_code, 201)
            body = resp.json()
            # Central supervisor skipped because email already existed in auth.users!
            sup_central = next(r for r in body["results"] if r["email"] == "supervisor.central@smartcivic.gov")
            self.assertEqual(sup_central["account_status"], "existing")
            self.assertIsNone(sup_central["initial_password"])

            # North supervisor created, but failed login verification is reported honestly as False
            sup_north = next(r for r in body["results"] if r["email"] == "supervisor.north@smartcivic.gov")
            self.assertEqual(sup_north["account_status"], "created")
            self.assertFalse(sup_north["login_verified"])
            self.assertFalse(sup_north["permission_verified"])
            self.assertEqual(body["created_count"], 32)
            self.assertEqual(body["verified_login_count"], 31)


if __name__ == "__main__":
    unittest.main()
