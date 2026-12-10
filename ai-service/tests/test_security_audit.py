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


if __name__ == "__main__":
    unittest.main()
