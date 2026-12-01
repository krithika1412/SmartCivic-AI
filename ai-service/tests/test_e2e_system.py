from pathlib import Path
import re
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import app


def _make_full_pipeline_db(seed: dict) -> MagicMock:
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


class EndToEndSystemTests(unittest.TestCase):
    def setUp(self) -> None:
        app.state.rate_limiter.reset()
        self.client = TestClient(app)

    def test_e2e_complaint_process_missing_location_fallback_and_ai_logging(self) -> None:
        seed = {
            "complaints": [
                {
                    "id": "cmp-e2e-noloc",
                    "complaint_number": "SC-2026-8801",
                    "citizen_id": "cit-100",
                    "title": "Waterlogging & blocked storm drain near market",
                    "description": "Stagnant water overflowing across main junction causing pedestrian hazard.",
                    "category": "Pending AI",
                    "subcategory": None,
                    "latitude": None,
                    "longitude": None,
                    "address": "Central Market Lane",
                    "ward_id": None,
                    "zone_id": None,
                    "status": "submitted",
                }
            ],
            "wards": [],
            "departments": [
                {"id": "dept-drain", "department_name": "Drainage & Sewerage", "department_code": "DEPT-DRAIN", "main_department_id": None, "is_active": True},
                {"id": "dept-review", "department_name": "Central Routing Review Queue", "department_code": "DEPT-REVIEW", "main_department_id": None, "is_active": True},
            ],
            "complaint_categories": [
                {"category_name": "Drainage and sewage", "default_department_id": "dept-drain", "active": True},
            ],
            "sla_rules": [
                {"category": "Drainage and sewage", "severity": "Medium", "resolution_hours": 48, "is_active": True},
            ],
            "officers": [
                {"id": "off-drain-1", "user_id": "u-off-1", "department_id": "dept-drain", "ward_id": None, "zone_id": "zone-1", "designation": "Drainage Insp", "availability_status": "available", "escalation_supervisor_id": "u-sup-1", "is_active": True},
                {"id": "off-sup-1", "user_id": "u-sup-1", "department_id": "dept-drain", "ward_id": None, "zone_id": "zone-1", "designation": "Supervisor", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
            ],
            "users": [
                {"id": "cit-100", "role": "citizen", "full_name": "Citizen 100"},
                {"id": "u-off-1", "role": "officer", "full_name": "Drain Officer"},
                {"id": "u-sup-1", "role": "supervisor", "full_name": "Zone Supervisor"},
            ],
            "routing_fallback_rules": [
                {"id": "fb-1", "department_id": None, "zone_id": None, "ward_id": None, "fallback_strategy": "zone_least_loaded", "is_active": True},
            ],
            "duplicate_detection_config": [],
            "risk_engine_config": [],
            "ai_inference_logs": [],
            "routing_history": [],
            "notifications": [],
        }

        mock_db = _make_full_pipeline_db(seed)
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "cit-100"})

        with (
            patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db),
            patch("app.services.risk_service.SupabaseBackendClient", return_value=mock_db),
            patch("app.services.ward_service.SupabaseBackendClient", return_value=mock_db),
        ):
            resp = self.client.post(
                "/api/v1/complaints/cmp-e2e-noloc/process",
                headers={"Authorization": "Bearer cit-jwt"},
            )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["category"], "Drainage and sewage")
        self.assertEqual(body["assigned_department_code"], "DEPT-DRAIN")
        self.assertEqual(body["assigned_officer_id"], "off-drain-1")

        # Verify missing GPS triggered unverified location & logged AI model version
        updated_comp = mock_db._tables["complaints"][0]
        self.assertEqual(updated_comp["location_verification_status"], "manual_unverified")
        self.assertTrue(updated_comp["needs_location_verification"])
        self.assertIn("tfidf_logreg_v1", updated_comp["ai_model_version"])
        self.assertEqual(len(mock_db._tables["ai_inference_logs"]), 1)
        self.assertEqual(len(mock_db._tables["routing_history"]), 1)
        self.assertGreaterEqual(len(mock_db._tables["notifications"]), 2)

    def test_sql_migrations_enable_rls_and_security_triggers(self) -> None:
        migrations_dir = Path(__file__).resolve().parents[2] / "supabase" / "migrations"
        sql_files = sorted(migrations_dir.glob("*.sql"))
        self.assertGreaterEqual(len(sql_files), 14)

        combined_sql = "\n".join(f.read_text(encoding="utf-8") for f in sql_files)
        created_tables = set(
            re.findall(r"CREATE TABLE IF NOT EXISTS public\.([a-zA-Z0-9_]+)", combined_sql)
        )
        rls_enabled_tables = set(
            re.findall(r"ALTER TABLE public\.([a-zA-Z0-9_]+)\s+ENABLE ROW LEVEL SECURITY", combined_sql)
        )
        self.assertGreaterEqual(len(created_tables), 20)
        self.assertEqual(
            created_tables - rls_enabled_tables,
            set(),
            f"Tables missing RLS: {created_tables - rls_enabled_tables}",
        )

        # Verify critical privilege-escalation & audit triggers exist
        for expected_trigger in (
            "trg_users_prevent_role_escalation",
            "trg_officers_restrict_self_update",
            "trg_complaints_enforce_staff_scope",
            "trg_complaints_audit_history",
            "on_auth_user_created",
        ):
            self.assertIn(expected_trigger, combined_sql)

    def test_deployment_env_var_compatibility(self) -> None:
        cfg = Settings(
            allowed_origins="https://smartcivic.vercel.app, https://admin.smartcivic.gov",
            model_path="app/ml/artifacts/civic_tfidf_model.joblib",
        )
        self.assertEqual(
            cfg.cors_origin_list,
            ["https://smartcivic.vercel.app", "https://admin.smartcivic.gov"],
        )
        self.assertEqual(cfg.model_path, "app/ml/artifacts/civic_tfidf_model.joblib")
        health = self.client.get("/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["status"], "ok")


if __name__ == "__main__":
    unittest.main()
