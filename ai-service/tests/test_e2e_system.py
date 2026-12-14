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
                {"id": "off-drain-zoned", "user_id": "u-off-zoned", "department_id": "dept-drain", "ward_id": "w-1", "zone_id": "zone-1", "designation": "Zoned Drainage Insp", "availability_status": "available", "escalation_supervisor_id": "u-sup-1", "is_active": True},
                {"id": "off-drain-1", "user_id": "u-off-1", "department_id": "dept-drain", "ward_id": None, "zone_id": None, "designation": "Citywide Reserve Insp", "availability_status": "available", "escalation_supervisor_id": "u-sup-1", "is_active": True},
                {"id": "off-sup-1", "user_id": "u-sup-1", "department_id": "dept-drain", "ward_id": None, "zone_id": "zone-1", "designation": "Supervisor", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
            ],
            "users": [
                {"id": "cit-100", "role": "citizen", "full_name": "Citizen 100"},
                {"id": "u-off-zoned", "role": "officer", "full_name": "Zoned Drain Officer"},
                {"id": "u-off-1", "role": "officer", "full_name": "Citywide Drain Officer"},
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

        # Verify migration 0015 keeps owner-scoped complaint insert & history RLS safe
        fix_migration = migrations_dir / "202612100015_fix_complaint_insert_and_history_rls.sql"
        self.assertTrue(fix_migration.exists())
        fix_sql = fix_migration.read_text(encoding="utf-8")
        self.assertIn("complaints_insert_citizen_or_admin", fix_sql)
        self.assertIn("complaints_select_scoped", fix_sql)
        self.assertIn("c.citizen_id = auth.uid()", fix_sql)
        self.assertIn("ensure_current_user_profile", fix_sql)

        notif_migration = migrations_dir / "202612110016_role_based_notification_filtering.sql"
        self.assertTrue(notif_migration.exists())
        notif_sql = notif_migration.read_text(encoding="utf-8")
        self.assertIn("target_role", notif_sql)
        self.assertIn("notifications_select_own_or_admin", notif_sql)
        self.assertIn("get_db_user_role()", notif_sql)

        sup_migration = migrations_dir / "202612110017_zone_wide_supervisor_access.sql"
        self.assertTrue(sup_migration.exists())
        sup_sql = sup_migration.read_text(encoding="utf-8")
        self.assertIn("trg_officers_require_department_for_non_supervisors", sup_sql)
        self.assertIn("chk_supervisor_assignments_zone_required", sup_sql)
        self.assertIn("uq_supervisor_assignments_scope", sup_sql)
        self.assertIn("is_supervisor_active", sup_sql)
        self.assertIn("is_supervisor_in_scope", sup_sql)
        self.assertIn("o.department_id IS NULL", sup_sql)
        self.assertIn("o.zone_id IS NOT NULL", sup_sql)
        self.assertIn("sa.zone_id IS NOT NULL", sup_sql)
        self.assertIn("v_routing_changed", sup_sql)
        self.assertIn("ARRAY['status', 'citizen_verification_status', 'reopen_count']", sup_sql)
        self.assertIn("OLD.status NOT IN ('resolved', 'closed', 'awaiting_verification')", sup_sql)
        self.assertIn("NEW.reopen_count = OLD.reopen_count + 1", sup_sql)
        self.assertIn("_citizen_rpc_verification_context", sup_sql)
        self.assertIn("REVOKE ALL ON TABLE public._citizen_rpc_verification_context FROM PUBLIC, anon, authenticated, service_role", sup_sql)
        self.assertIn("NO FORCE ROW LEVEL SECURITY", sup_sql)
        self.assertIn("REVOKE ALL ON FUNCTION public.enforce_staff_complaint_scope() FROM PUBLIC, anon, authenticated", sup_sql)
        self.assertIn("REVOKE ALL ON FUNCTION public.can_access_complaint(uuid) FROM PUBLIC, anon", sup_sql)
        self.assertIn("REVOKE ALL ON FUNCTION public.submit_citizen_resolution_verification(uuid, text, integer, text, boolean) FROM PUBLIC, anon", sup_sql)
        self.assertIn("ctx.txid = pg_current_xact_id()", sup_sql)
        self.assertIn("Direct citizen updates on complaints are blocked; use submit_citizen_resolution_verification().", sup_sql)
        self.assertLess(
            sup_sql.index("INSERT INTO public._citizen_rpc_verification_context"),
            sup_sql.index("UPDATE public.complaints"),
        )
        self.assertGreater(
            sup_sql.index("DELETE FROM public._citizen_rpc_verification_context"),
            sup_sql.index("UPDATE public.complaints"),
        )
        self.assertLess(
            sup_sql.index("Direct citizen updates on complaints are blocked; use submit_citizen_resolution_verification()."),
            sup_sql.index("Unauthorized citizen status or verification transition"),
        )
        self.assertNotIn("set_config", sup_sql)
        self.assertNotIn("current_setting", sup_sql)
        self.assertNotIn("o.zone_id IS NULL", sup_sql)
        self.assertNotIn("sa.zone_id IS NULL", sup_sql)

    def test_deployment_env_var_compatibility(self) -> None:
        cfg = Settings(
            allowed_origins="https://smartcivic.vercel.app/citizen/, https://admin.smartcivic.gov/",
            allowed_origin_regex=r"https://.*\.vercel\.app",
            model_path="app/ml/artifacts/civic_tfidf_model.joblib",
        )
        self.assertEqual(
            cfg.cors_origin_list,
            ["https://smartcivic.vercel.app", "https://admin.smartcivic.gov"],
        )
        self.assertEqual(cfg.allowed_origin_regex, r"https://.*\.vercel\.app")
        self.assertEqual(cfg.model_path, "app/ml/artifacts/civic_tfidf_model.joblib")
        root = self.client.get("/")
        self.assertEqual(root.status_code, 200)
        self.assertEqual(root.json()["status"], "ok")
        self.assertEqual(root.json()["health"], "/health")
        health = self.client.get("/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["status"], "ok")

    def test_nlp_analyze_text_endpoint_returns_prediction_and_keywords(self) -> None:
        resp = self.client.post(
            "/analyze-text",
            json={
                "title": "Deep pothole near bus stop",
                "description": "Large broken asphalt crater causing traffic accidents near Main Street.",
            },
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["predicted_category"], "Roads and potholes")
        self.assertTrue(body["predicted_subcategory"])
        self.assertGreater(body["confidence"], 0.0)
        self.assertIsInstance(body["keywords"], list)

    def test_e2e_image_only_complaint_uses_image_evidence_without_fabrication(self) -> None:
        base_seed = {
            "complaints": [
                {
                    "id": "cmp-img-only",
                    "complaint_number": "SC-2026-9910",
                    "citizen_id": "cit-200",
                    "title": "Civic Issue Report (Visual Evidence)",
                    "description": "",
                    "category": "Pending AI",
                    "subcategory": None,
                    "latitude": 12.9716,
                    "longitude": 77.5946,
                    "address": "Station Road",
                    "ward_id": None,
                    "zone_id": None,
                    "status": "submitted",
                }
            ],
            "wards": [],
            "departments": [
                {"id": "dept-roads", "department_name": "Roads & Bridges", "department_code": "DEPT-ROADS", "main_department_id": None, "is_active": True},
                {"id": "dept-review", "department_name": "Central Routing Review Queue", "department_code": "DEPT-REVIEW", "main_department_id": None, "is_active": True},
            ],
            "complaint_categories": [
                {"category_name": "Roads and potholes", "default_department_id": "dept-roads", "active": True},
            ],
            "sla_rules": [
                {"category": "Roads and potholes", "severity": "Medium", "resolution_hours": 48, "is_active": True},
            ],
            "officers": [],
            "users": [
                {"id": "cit-200", "role": "citizen", "full_name": "Citizen 200"},
            ],
            "routing_fallback_rules": [],
            "duplicate_detection_config": [],
            "risk_engine_config": [],
            "ai_inference_logs": [],
            "routing_history": [],
            "notifications": [],
        }

        # Case 1: Image-only with confident visual classification (trained ONNX class label)
        mock_db_confident = _make_full_pipeline_db(base_seed)
        mock_db_confident.get_user_from_token = AsyncMock(return_value={"id": "cit-200"})
        with (
            patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db_confident),
            patch("app.services.risk_service.SupabaseBackendClient", return_value=mock_db_confident),
            patch("app.services.ward_service.SupabaseBackendClient", return_value=mock_db_confident),
        ):
            resp1 = self.client.post(
                "/api/v1/complaints/cmp-img-only/process",
                headers={"Authorization": "Bearer cit-jwt"},
                json={
                    "image_category": "Road potholes",
                    "image_confidence": 0.91,
                    "visible_damage_indicators": ["pothole", "asphalt_damage"],
                    "image_usable_count": 1,
                },
            )
        self.assertEqual(resp1.status_code, 200)
        body1 = resp1.json()
        self.assertEqual(body1["category"], "Roads and potholes")
        self.assertEqual(body1["assigned_department_code"], "DEPT-ROADS")

        # Case 2: Image-only with unusable / uncertain evidence must NOT invent a category
        mock_db_uncertain = _make_full_pipeline_db(base_seed)
        mock_db_uncertain.get_user_from_token = AsyncMock(return_value={"id": "cit-200"})
        with (
            patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db_uncertain),
            patch("app.services.risk_service.SupabaseBackendClient", return_value=mock_db_uncertain),
            patch("app.services.ward_service.SupabaseBackendClient", return_value=mock_db_uncertain),
        ):
            resp2 = self.client.post(
                "/api/v1/complaints/cmp-img-only/process",
                headers={"Authorization": "Bearer cit-jwt"},
                json={
                    "image_category": None,
                    "image_confidence": 0.0,
                    "visible_damage_indicators": [],
                    "image_usable_count": 0,
                },
            )
        self.assertEqual(resp2.status_code, 200)
        body2 = resp2.json()
        self.assertEqual(body2["category"], "Other civic issues")
        self.assertLessEqual(body2["ai_confidence"], 0.25)

    def test_e2e_multimodal_text_plus_image_fusion_and_pollution_ward_routing(self) -> None:
        polygon_w2 = {
            "type": "Polygon",
            "coordinates": [[[77.595, 12.970], [77.605, 12.970], [77.605, 12.980], [77.595, 12.980], [77.595, 12.970]]],
        }
        seed = {
            "complaints": [
                {
                    "id": "cmp-mm-1",
                    "complaint_number": "SC-2026-9920",
                    "citizen_id": "cit-300",
                    "title": "xyzzy issue",
                    "description": "qwertyuiop unclear text",
                    "category": "Pending AI",
                    "subcategory": None,
                    "latitude": 12.975,
                    "longitude": 77.600,
                    "address": "Market Square",
                    "ward_id": None,
                    "zone_id": None,
                    "status": "submitted",
                },
                {
                    "id": "cmp-pol-1",
                    "complaint_number": "SC-2026-9921",
                    "citizen_id": "cit-300",
                    "title": "Toxic factory smoke air pollution",
                    "description": "Thick black chemical smoke fumes polluting residential air near Ward 2.",
                    "category": "Pending AI",
                    "subcategory": None,
                    "latitude": 12.975,
                    "longitude": 77.600,
                    "address": "Market Square",
                    "ward_id": None,
                    "zone_id": None,
                    "status": "submitted",
                },
            ],
            "wards": [
                {
                    "id": "ward-2",
                    "ward_number": "W-02",
                    "ward_name": "Market Square Ward",
                    "zone_id": "zone-c",
                    "boundary_geojson": polygon_w2,
                    "is_active": True,
                    "zones": {"id": "zone-c", "zone_code": "ZN-CENTRAL", "zone_name": "Central Civic Zone"},
                }
            ],
            "departments": [
                {"id": "dept-waste", "department_name": "Solid Waste & Drainage", "department_code": "DEPT-WASTE", "main_department_id": None, "is_active": True},
                {"id": "dept-env", "department_name": "Parks & Urban Environment", "department_code": "DEPT-ENV", "main_department_id": None, "is_active": True},
                {"id": "dept-review", "department_name": "Central Routing Review Queue", "department_code": "DEPT-REVIEW", "main_department_id": None, "is_active": True},
            ],
            "complaint_categories": [
                {"category_name": "Sanitation & Waste", "default_department_id": "dept-waste", "active": True},
                {"category_name": "Parks & Trees", "default_department_id": "dept-env", "active": True},
            ],
            "department_ward_mapping": [
                {"department_id": "dept-waste", "ward_id": "ward-2", "zone_id": "zone-c", "routing_priority": 1},
                {"department_id": "dept-env", "ward_id": "ward-2", "zone_id": "zone-c", "routing_priority": 1},
            ],
            "sla_rules": [
                {"category": "Parks & Trees", "severity": "Medium", "resolution_hours": 72, "is_active": True},
            ],
            "officers": [
                {"id": "off-waste-w2", "user_id": "u-w2", "department_id": "dept-waste", "ward_id": "ward-2", "zone_id": "zone-c", "designation": "Sanitation Inspector", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
                {"id": "off-env-w2", "user_id": "u-env2", "department_id": "dept-env", "ward_id": "ward-2", "zone_id": "zone-c", "designation": "Env Inspector", "availability_status": "available", "escalation_supervisor_id": None, "is_active": True},
            ],
            "users": [
                {"id": "cit-300", "role": "citizen", "full_name": "Citizen 300"},
                {"id": "u-w2", "role": "officer", "full_name": "Waste Officer W2"},
                {"id": "u-env2", "role": "officer", "full_name": "Env Officer W2"},
            ],
            "routing_fallback_rules": [],
            "duplicate_detection_config": [],
            "risk_engine_config": [],
            "ai_inference_logs": [],
            "routing_history": [],
            "notifications": [],
        }

        mock_db = _make_full_pipeline_db(seed)
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "cit-300"})
        with (
            patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db),
            patch("app.services.risk_service.SupabaseBackendClient", return_value=mock_db),
            patch("app.services.ward_service.SupabaseBackendClient", return_value=mock_db),
        ):
            # Case A: Vague text + confident CV image overrides fallback and routes to DEPT-WASTE in W-02
            res_mm = self.client.post(
                "/api/v1/complaints/cmp-mm-1/process",
                headers={"Authorization": "Bearer cit-jwt"},
                json={
                    "image_category": "Flooding and water accumulation",
                    "image_confidence": 0.85,
                    "visible_damage_indicators": ["water_sheen"],
                    "image_usable_count": 1,
                },
            )
            self.assertEqual(res_mm.status_code, 200)
            mm_body = res_mm.json()
            self.assertEqual(mm_body["category"], "Drainage and sewage")
            self.assertEqual(mm_body["ward_code"], "W-02")
            self.assertEqual(mm_body["assigned_department_code"], "DEPT-WASTE")
            self.assertEqual(mm_body["assigned_officer_id"], "off-waste-w2")
            self.assertEqual(mm_body["image_predicted_category"], "Flooding and water accumulation")
            self.assertEqual(mm_body["image_confidence"], 0.85)

            # Case B: Pollution complaint verifies W-02 polygon and routes deterministically to DEPT-ENV
            res_pol = self.client.post(
                "/api/v1/complaints/cmp-pol-1/process",
                headers={"Authorization": "Bearer cit-jwt"},
            )
            self.assertEqual(res_pol.status_code, 200)
            pol_body = res_pol.json()
            self.assertEqual(pol_body["category"], "Pollution")
            self.assertEqual(pol_body["ward_code"], "W-02")
            self.assertEqual(pol_body["assigned_department_code"], "DEPT-ENV")
            self.assertEqual(pol_body["assigned_officer_id"], "off-env-w2")

    def test_audit_clear_text_not_overridden_by_unrelated_image_and_all_cv_classes_route(self) -> None:
        from app.api.routes.complaints import IMAGE_TO_CIVIC_CATEGORY
        from app.ml.taxonomy import CIVIC_TAXONOMY

        expected_cv_routing = {
            "Road potholes": ("Roads and potholes", "DEPT-ROADS"),
            "Road cracks and damaged pavement": ("Roads and potholes", "DEPT-ROADS"),
            "Garbage accumulation": ("Garbage and waste management", "DEPT-WASTE"),
            "Overflowing waste bins": ("Garbage and waste management", "DEPT-WASTE"),
        }
        for cv_label, (expected_cat, expected_dept) in expected_cv_routing.items():
            mapped_cat, _ = IMAGE_TO_CIVIC_CATEGORY[cv_label]
            self.assertEqual(mapped_cat, expected_cat)
            self.assertEqual(CIVIC_TAXONOMY[mapped_cat].department_code, expected_dept)

        seed = {
            "complaints": [
                {
                    "id": "cmp-conflict-1",
                    "complaint_number": "SC-2026-9930",
                    "citizen_id": "cit-400",
                    "title": "Streetlights completely dark on 4th Cross",
                    "description": "Six consecutive street lamps failed to switch on leaving road pitch dark.",
                    "category": "Pending AI",
                    "subcategory": None,
                    "latitude": None,
                    "longitude": None,
                    "address": "4th Cross Road",
                    "ward_id": None,
                    "zone_id": None,
                    "status": "submitted",
                }
            ],
            "wards": [],
            "departments": [
                {"id": "dept-light", "department_name": "Street Lighting & Electrical", "department_code": "DEPT-LIGHT", "main_department_id": None, "is_active": True},
                {"id": "dept-review", "department_name": "Central Routing Review Queue", "department_code": "DEPT-REVIEW", "main_department_id": None, "is_active": True},
            ],
            "complaint_categories": [
                {"category_name": "Street Lighting", "default_department_id": "dept-light", "active": True},
            ],
            "sla_rules": [
                {"category": "Street Lighting", "severity": "Medium", "resolution_hours": 48, "is_active": True},
            ],
            "officers": [],
            "users": [{"id": "cit-400", "role": "citizen", "full_name": "Citizen 400"}],
            "routing_fallback_rules": [],
            "duplicate_detection_config": [],
            "risk_engine_config": [],
            "ai_inference_logs": [],
            "routing_history": [],
            "notifications": [],
        }
        mock_db = _make_full_pipeline_db(seed)
        mock_db.get_user_from_token = AsyncMock(return_value={"id": "cit-400"})
        with (
            patch("app.api.routes.complaints.SupabaseBackendClient", return_value=mock_db),
            patch("app.services.risk_service.SupabaseBackendClient", return_value=mock_db),
            patch("app.services.ward_service.SupabaseBackendClient", return_value=mock_db),
        ):
            resp = self.client.post(
                "/api/v1/complaints/cmp-conflict-1/process",
                headers={"Authorization": "Bearer cit-jwt"},
                json={
                    "image_category": "Road potholes",
                    "image_confidence": 0.92,
                    "visible_damage_indicators": ["pothole"],
                    "image_usable_count": 1,
                },
            )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["category"], "Streetlights")
        self.assertEqual(body["text_predicted_category"], "Streetlights")
        self.assertEqual(body["image_predicted_category"], "Road potholes")
        self.assertEqual(body["assigned_department_code"], "DEPT-LIGHT")
        self.assertTrue(body["needs_human_review"])


if __name__ == "__main__":
    unittest.main()
