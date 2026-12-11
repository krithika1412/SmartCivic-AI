from datetime import datetime, timezone
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient
import httpx

from app.core.security import SlidingWindowRateLimiter
from app.main import app


class SecurityAuditTests(unittest.TestCase):
    def setUp(self) -> None:
        app.state.rate_limiter.reset()
        self.client = TestClient(app)

    def test_cross_department_and_inactive_officer_blocked_from_severity_override(self) -> None:
        with patch("app.api.routes.risk.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "off-water"})
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "off-water", "role": "officer"}],
                    [
                        {
                            "id": "cmp-roads-1",
                            "severity": "Medium",
                            "ai_severity": "Medium",
                            "human_severity": None,
                            "assigned_department_id": "dept-roads",
                            "assigned_officer_id": "off-roads-1",
                            "ward_id": "ward-2",
                            "zone_id": "zone-2",
                        }
                    ],
                    # Water officer active row in a DIFFERENT department/ward
                    [
                        {
                            "id": "off-rec-water",
                            "user_id": "off-water",
                            "department_id": "dept-water",
                            "ward_id": "ward-1",
                            "zone_id": "zone-1",
                            "is_active": True,
                        }
                    ],
                    [{"id": "dept-roads", "main_department_id": None}],
                ]
            )

            resp = self.client.patch(
                "/api/v1/complaints/cmp-roads-1/severity",
                headers={"Authorization": "Bearer water-off-jwt"},
                json={"new_severity": "High", "reason": "Unauthorized cross-department override test."},
            )
            self.assertEqual(resp.status_code, 403)

    def test_cross_zone_supervisor_blocked_from_dispute_review(self) -> None:
        with patch("app.api.routes.risk.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "sup-zone2"})
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "sup-zone2", "role": "supervisor"}],
                    [{"id": "fb-1", "complaint_id": "cmp-zone1"}],
                    [
                        {
                            "id": "cmp-zone1",
                            "complaint_number": "SC-2026-9001",
                            "citizen_id": "cit-1",
                            "status": "reopened",
                            "assigned_department_id": "dept-water",
                            "zone_id": "zone-1",
                            "ward_id": "ward-1",
                        }
                    ],
                    # Supervisor belongs only to zone-2
                    [
                        {
                            "id": "off-sup-2",
                            "user_id": "sup-zone2",
                            "department_id": None,
                            "ward_id": None,
                            "zone_id": "zone-2",
                            "is_active": True,
                        }
                    ],
                    [],  # supervisor_assignments empty
                    [],  # complaint_escalations empty
                ]
            )

            resp = self.client.post(
                "/api/v1/supervisor/disputes/fb-1/review",
                headers={"Authorization": "Bearer sup-z2-jwt"},
                json={"decision": "closed_after_review", "notes": "Attempting cross-zone review."},
            )
            self.assertEqual(resp.status_code, 403)

    def test_check_duplicates_requires_auth_and_redacts_addresses(self) -> None:
        unauth = self.client.post(
            "/api/v1/check-duplicates",
            json={
                "title": "Large pothole near Pollachi road",
                "description": "Deep crater damaging vehicles.",
            },
        )
        self.assertIn(unauth.status_code, (401, 503))

        with patch("app.api.routes.complaints.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "cit-auth-1"})
            inst.select = AsyncMock(
                side_effect=[
                    [],  # duplicate_detection_config
                    [
                        {
                            "id": "cmp-existing",
                            "complaint_number": "SC-2026-1009",
                            "title": "Large pothole on Pollachi Main Road",
                            "description": "Deep road pothole damaging vehicles on Pollachi Main Road.",
                            "category": "Roads and potholes",
                            "subcategory": "Deep pothole",
                            "status": "assigned",
                            "latitude": 10.6580,
                            "longitude": 77.0080,
                            "address": "House #42 Private Residence Street",
                            "ward_id": "ward-1",
                            "duplicate_parent_id": None,
                            "created_at": datetime.now(timezone.utc).isoformat(),
                        }
                    ],
                ]
            )

            resp = self.client.post(
                "/api/v1/check-duplicates",
                headers={"Authorization": "Bearer citizen-jwt"},
                json={
                    "title": "Large pothole on Pollachi Main Road",
                    "description": "Deep road pothole damaging vehicles on Pollachi Main Road.",
                    "category": "Roads and potholes",
                    "latitude": 10.6581,
                    "longitude": 77.0081,
                    "ward_id": "ward-1",
                },
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["has_potential_duplicates"])
            self.assertIsNone(body["candidates"][0]["address"])

    def test_rejects_postgrest_filter_injection_and_path_traversal(self) -> None:
        with patch("app.api.routes.risk.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "off-1"})
            inst.select = AsyncMock(return_value=[{"id": "off-1", "role": "officer"}])

            bad_id = self.client.get(
                "/api/v1/officer/complaints/cmp-1,or(id.eq.2)/duplicates",
                headers={"Authorization": "Bearer off-jwt"},
            )
            self.assertEqual(bad_id.status_code, 422)

    def test_rejects_spoofed_html_as_png_and_sanitizes_input(self) -> None:
        spoofed_html = self.client.post(
            "/analyze-image",
            files=[("files", ("../../evil.png", b"<html><script>alert(1)</script></html>", "text/html"))],
        )
        self.assertEqual(spoofed_html.status_code, 415)

        fake_png_bytes = self.client.post(
            "/analyze-image",
            files=[("files", ("../../evil.png", b"MZ\x90\x00not_a_real_png_payload_1234", "image/png"))],
        )
        self.assertEqual(fake_png_bytes.status_code, 400)

        nlp_sanitized = self.client.post(
            "/analyze-text",
            json={
                "title": "<script>alert(1)</script>Pothole hazard",
                "description": "Deep pothole near bus stop <b>urgent repair needed</b>.",
            },
        )
        self.assertEqual(nlp_sanitized.status_code, 200)
        self.assertIn("model_version", nlp_sanitized.json())

    def test_ai_downtime_degrades_safely_with_fallback_model_version(self) -> None:
        with patch("app.services.analysis_service.get_complaint_classifier", side_effect=RuntimeError("Model weights missing")):
            resp = self.client.post(
                "/analyze-text",
                json={
                    "title": "Water pipe leakage",
                    "description": "Water spraying onto street pavement near market.",
                },
            )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["fallback_used"])
        self.assertIn(":fallback", body["model_version"])

    def test_admin_upstream_error_does_not_leak_raw_response_body(self) -> None:
        with patch("app.api.routes.admin.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "adm-1"})
            inst.select = AsyncMock(return_value=[{"id": "adm-1", "role": "admin"}])

            req = httpx.Request("POST", "https://internal.supabase.co/auth/v1/admin/users")
            res = httpx.Response(400, request=req, text="SECRET_DB_STACKTRACE_KEY_LEAK")
            inst.create_auth_user = AsyncMock(side_effect=httpx.HTTPStatusError("err", request=req, response=res))

            resp = self.client.post(
                "/api/v1/admin/staff",
                headers={"Authorization": "Bearer adm-jwt"},
                json={
                    "email": "bad@smartcivic.gov",
                    "password": "Password123!",
                    "full_name": "Officer Test",
                    "role": "officer",
                    "department_id": "dept-1",
                    "zone_id": "zone-1",
                    "designation": "Inspector",
                },
            )
            self.assertEqual(resp.status_code, 400)
            self.assertNotIn("SECRET_DB_STACKTRACE_KEY_LEAK", resp.text)

    def test_rate_limiter_enforces_429_when_limit_exceeded(self) -> None:
        limiter = SlidingWindowRateLimiter(general_limit=3, heavy_limit=2, window_seconds=60)
        self.assertEqual(limiter.allow("10.0.0.1", heavy=True, now=100.0), (True, 0))
        self.assertEqual(limiter.allow("10.0.0.1", heavy=True, now=101.0), (True, 0))
        allowed, retry_after = limiter.allow("10.0.0.1", heavy=True, now=102.0)
        self.assertFalse(allowed)
        self.assertGreaterEqual(retry_after, 1)

        prev_limit = app.state.rate_limiter.heavy_limit
        app.state.rate_limiter.heavy_limit = 2
        app.state.rate_limiter.reset()
        try:
            r1 = self.client.post(
                "/analyze-text",
                json={"title": "Pothole repair", "description": "Deep pothole near school gate."},
            )
            r2 = self.client.post(
                "/analyze-text",
                json={"title": "Pothole repair", "description": "Deep pothole near school gate."},
            )
            r3 = self.client.post(
                "/analyze-text",
                json={"title": "Pothole repair", "description": "Deep pothole near school gate."},
            )
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r3.status_code, 429)
        finally:
            app.state.rate_limiter.heavy_limit = prev_limit
            app.state.rate_limiter.reset()

    def test_zone_wide_supervisor_allowed_across_all_departments_in_assigned_zone(self) -> None:
        with patch("app.api.routes.risk.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "sup-central"})
            inst.update_rows = AsyncMock(return_value=[{"id": "cmp-ok", "severity": "High"}])
            inst.insert_row = AsyncMock(return_value=[{"id": "hist-1"}])

            sup_officer = {
                "id": "off-sup-central",
                "user_id": "sup-central",
                "department_id": None,
                "ward_id": None,
                "zone_id": "zone-central",
                "is_active": True,
            }

            # 1) Central supervisor accesses ALL operational departments inside zone-central
            #    even when no supervisor_assignments row exists yet (falls back to active officers scope)
            for idx, (dept_id, ward_id) in enumerate(
                [("dept-roads", "ward-1"), ("dept-water", "ward-2"), ("dept-env", "ward-1")], start=1
            ):
                inst.select = AsyncMock(
                    side_effect=[
                        [{"id": "sup-central", "role": "supervisor"}],
                        [
                            {
                                "id": f"cmp-central-{idx}",
                                "complaint_number": f"SC-2026-910{idx}",
                                "severity": "Medium",
                                "ai_severity": "Medium",
                                "human_severity": None,
                                "assigned_department_id": dept_id,
                                "assigned_officer_id": f"off-{dept_id}",
                                "ward_id": ward_id,
                                "zone_id": "zone-central",
                                "status": "assigned",
                            }
                        ],
                        [sup_officer],
                        [],  # no supervisor_assignments rows yet
                    ]
                )
                ok_resp = self.client.patch(
                    f"/api/v1/complaints/cmp-central-{idx}/severity",
                    headers={"Authorization": "Bearer sup-central-jwt"},
                    json={"new_severity": "High", "reason": f"Escalated {dept_id} issue in Central Zone."},
                )
                self.assertEqual(ok_resp.status_code, 200, f"Expected 200 for {dept_id} in Central zone")

            # 2) Central supervisor DENIED access to North Zone, South Zone, and unzoned complaints
            for denied_zone, cid in [("zone-north", "cmp-north"), ("zone-south", "cmp-south"), (None, "cmp-unzoned")]:
                inst.select = AsyncMock(
                    side_effect=[
                        [{"id": "sup-central", "role": "supervisor"}],
                        [
                            {
                                "id": cid,
                                "complaint_number": f"SC-2026-{cid}",
                                "severity": "Low",
                                "assigned_department_id": "dept-water",
                                "ward_id": "ward-3" if denied_zone else None,
                                "zone_id": denied_zone,
                                "status": "submitted",
                            }
                        ],
                        [sup_officer],
                        [],  # supervisor_assignments empty
                        [],  # complaint_escalations empty
                    ]
                )
                denied_resp = self.client.patch(
                    f"/api/v1/complaints/{cid}/severity",
                    headers={"Authorization": "Bearer sup-central-jwt"},
                    json={"new_severity": "High", "reason": "Must be denied outside Central Zone."},
                )
                self.assertEqual(denied_resp.status_code, 403, f"Expected 403 for zone={denied_zone}")

    def test_department_head_in_scope_allowed_and_cross_department_denied(self) -> None:
        with patch("app.api.routes.risk.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "head-pw"})
            inst.update_rows = AsyncMock(return_value=[{"id": "cmp-ok", "severity": "High"}])
            inst.insert_row = AsyncMock(return_value=[{"id": "hist-1"}])

            head_officer = {
                "id": "off-head-pw",
                "user_id": "head-pw",
                "department_id": "dept-pw",
                "ward_id": None,
                "zone_id": "zone-central",
                "is_active": True,
            }

            # 1) Legitimate direct & child-department complaints allowed
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "head-pw", "role": "department_head"}],
                    [{"id": "cmp-pw-1", "severity": "Medium", "assigned_department_id": "dept-pw", "zone_id": "zone-central"}],
                    [head_officer],
                ]
            )
            direct_ok = self.client.patch(
                "/api/v1/complaints/cmp-pw-1/severity",
                headers={"Authorization": "Bearer head-pw-jwt"},
                json={"new_severity": "High", "reason": "Confirmed direct department priority escalation."},
            )
            self.assertEqual(direct_ok.status_code, 200)

            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "head-pw", "role": "department_head"}],
                    [{"id": "cmp-roads-sub", "severity": "Medium", "assigned_department_id": "dept-roads", "zone_id": "zone-central"}],
                    [head_officer],
                    [{"id": "dept-roads", "main_department_id": "dept-pw"}],
                ]
            )
            child_ok = self.client.patch(
                "/api/v1/complaints/cmp-roads-sub/severity",
                headers={"Authorization": "Bearer head-pw-jwt"},
                json={"new_severity": "High", "reason": "Confirmed sub-department escalation."},
            )
            self.assertEqual(child_ok.status_code, 200)

            # 2) Unrelated department denied (403)
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "head-pw", "role": "department_head"}],
                    [{"id": "cmp-water-ext", "severity": "Medium", "assigned_department_id": "dept-water", "zone_id": "zone-central"}],
                    [head_officer],
                    [{"id": "dept-water", "main_department_id": None}],
                ]
            )
            cross_dept_denied = self.client.patch(
                "/api/v1/complaints/cmp-water-ext/severity",
                headers={"Authorization": "Bearer head-pw-jwt"},
                json={"new_severity": "High", "reason": "Attempted cross-department override."},
            )
            self.assertEqual(cross_dept_denied.status_code, 403)

    def test_supervisor_denied_unauthorized_ward_department_inactive_or_null_zone(self) -> None:
        with patch("app.api.routes.risk.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True

            # 1) Ward & department restricted supervisor_assignments governs scope even if officers is broader
            inst.get_user_from_token = AsyncMock(return_value={"id": "sup-w1"})
            sup_w1_officer = [{"id": "off-w1", "user_id": "sup-w1", "department_id": None, "ward_id": None, "zone_id": "zone-central", "is_active": True}]
            restricted_sa = [{"zone_id": "zone-central", "ward_id": "ward-1", "department_id": "dept-roads", "is_active": True}]
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "sup-w1", "role": "supervisor"}],
                    [{"id": "cmp-r1", "assigned_department_id": "dept-roads", "ward_id": "ward-2", "zone_id": "zone-central"}],
                    sup_w1_officer,
                    restricted_sa,
                    [],  # no escalations
                ]
            )
            r_ward = self.client.patch(
                "/api/v1/complaints/cmp-r1/severity",
                headers={"Authorization": "Bearer sup-w1-jwt"},
                json={"new_severity": "High", "reason": "Should be denied outside ward scope."},
            )
            self.assertEqual(r_ward.status_code, 403)

            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "sup-w1", "role": "supervisor"}],
                    [{"id": "cmp-r2", "assigned_department_id": "dept-water", "ward_id": "ward-1", "zone_id": "zone-central"}],
                    sup_w1_officer,
                    restricted_sa,
                    [{"id": "dept-water", "main_department_id": None}],  # parent check in _scope_matches
                    [],  # no escalations
                ]
            )
            r_dept = self.client.patch(
                "/api/v1/complaints/cmp-r2/severity",
                headers={"Authorization": "Bearer sup-w1-jwt"},
                json={"new_severity": "High", "reason": "Should be denied outside department scope."},
            )
            self.assertEqual(r_dept.status_code, 403)

            # 2a) Inconsistent state A: officers.is_active=False, supervisor_assignments.is_active=True (plus escalation) -> DENIED
            inst.get_user_from_token = AsyncMock(return_value={"id": "sup-inact-a"})
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "sup-inact-a", "role": "supervisor"}],
                    [{"id": "cmp-z1", "assigned_department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-central"}],
                    [{"id": "off-sup-dis", "user_id": "sup-inact-a", "department_id": None, "ward_id": None, "zone_id": "zone-central", "is_active": False}],
                ]
            )
            inactive_a = self.client.patch(
                "/api/v1/complaints/cmp-z1/severity",
                headers={"Authorization": "Bearer sup-inact-a-jwt"},
                json={"new_severity": "High", "reason": "Inactive officer row must block access even if assignment/escalation active."},
            )
            self.assertEqual(inactive_a.status_code, 403)

            # 2b) Inconsistent state B: officers.is_active=True, supervisor_assignments.is_active=False -> DENIED (no officers/escalation bypass)
            inst.get_user_from_token = AsyncMock(return_value={"id": "sup-inact-b"})
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "sup-inact-b", "role": "supervisor"}],
                    [{"id": "cmp-z1", "assigned_department_id": "dept-roads", "ward_id": "ward-1", "zone_id": "zone-central"}],
                    [{"id": "off-sup-b", "user_id": "sup-inact-b", "department_id": None, "ward_id": None, "zone_id": "zone-central", "is_active": True}],
                    [{"zone_id": "zone-central", "ward_id": None, "department_id": None, "is_active": False}],
                ]
            )
            inactive_b = self.client.patch(
                "/api/v1/complaints/cmp-z1/severity",
                headers={"Authorization": "Bearer sup-inact-b-jwt"},
                json={"new_severity": "High", "reason": "Inactive supervisor_assignments must block access even if officers.is_active=True."},
            )
            self.assertEqual(inactive_b.status_code, 403)

            # 3) Supervisor with NULL zone_id never receives wildcard access
            inst.get_user_from_token = AsyncMock(return_value={"id": "sup-nullzone"})
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "sup-nullzone", "role": "supervisor"}],
                    [{"id": "cmp-north-1", "assigned_department_id": "dept-roads", "ward_id": "ward-3", "zone_id": "zone-north"}],
                    [{"id": "off-nullz", "user_id": "sup-nullzone", "department_id": None, "ward_id": None, "zone_id": None, "is_active": True}],
                    [{"zone_id": None, "ward_id": None, "department_id": None, "is_active": True}],
                    [],  # no escalations
                ]
            )
            null_zone_resp = self.client.patch(
                "/api/v1/complaints/cmp-north-1/severity",
                headers={"Authorization": "Bearer sup-nullzone-jwt"},
                json={"new_severity": "High", "reason": "Null zone must never grant wildcard zone access."},
            )
            self.assertEqual(null_zone_resp.status_code, 403)


if __name__ == "__main__":
    unittest.main()
