import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.main import app


class HybridRiskEngineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_low_severity_with_missing_modalities_remains_neutral_and_flags_review(self) -> None:
        resp = self.client.post(
            "/assess-risk",
            json={
                "title": "Faded bench paint in garden",
                "description": "One wooden bench in the quiet corner needs repainting.",
                "nlp_category": "Parks and public spaces",
                "nlp_subcategory": "Broken park bench or play equipment",
                "text_confidence": 0.42,
                "infrastructure_damage_level": "minor",
            },
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["severity"], "LOW")
        self.assertEqual(body["db_severity"], "Low")
        self.assertLess(body["risk_score"], 30.0)
        self.assertEqual(len(body["factor_scores"]), 12)
        self.assertTrue(body["review_recommended"])
        self.assertGreater(len(body["uncertainty_notes"]), 0)

    def test_medium_severity_scenario(self) -> None:
        resp = self.client.post(
            "/assess-risk",
            json={
                "title": "Deep pothole near Market Square",
                "description": "Pothole on main street lane affecting bikes and footpaths.",
                "nlp_category": "Roads and potholes",
                "nlp_subcategory": "Deep pothole",
                "text_confidence": 0.85,
                "image_category": "Pothole and road surface damage",
                "image_confidence": 0.82,
                "image_usable_count": 1,
                "visual_damage_indicators": ["High structural edge density"],
                "address": "Market Square Main Road",
                "location_context": "market",
                "public_exposure": "moderate",
                "traffic_impact": "moderate",
                "infrastructure_damage_level": "moderate",
                "supporting_reports_count": 1,
            },
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["severity"], "MEDIUM")
        self.assertEqual(body["db_severity"], "Medium")
        self.assertGreaterEqual(body["risk_score"], 30.0)
        self.assertLess(body["risk_score"], 60.0)

    def test_high_severity_scenario_with_multi_source_corroboration(self) -> None:
        resp = self.client.post(
            "/assess-risk",
            json={
                "title": "Sparking live power cable over flooded school crosswalk",
                "description": "Exposed live wire hanging above waterlogged street outside Primary School.",
                "nlp_category": "Electricity-related public infrastructure",
                "nlp_subcategory": "Dangling or exposed live power cable",
                "text_confidence": 0.94,
                "image_category": "Broken streetlights or visible infrastructure damage",
                "image_confidence": 0.88,
                "image_usable_count": 2,
                "visual_damage_indicators": [
                    "Isolated bright light source in dark surroundings",
                    "Large smooth/reflective surface region (possible standing water)",
                ],
                "latitude": 12.9752,
                "longitude": 77.5901,
                "address": "St. Mary Primary School Junction, MG Road",
                "location_context": "school junction",
                "public_exposure": "high",
                "traffic_impact": "high",
                "infrastructure_damage_level": "severe",
                "supporting_reports_count": 4,
                "similar_history_count": 2,
            },
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["severity"], "HIGH")
        self.assertEqual(body["db_severity"], "High")
        self.assertGreaterEqual(body["risk_score"], 60.0)
        self.assertFalse(body["high_severity_capped"])
        self.assertGreaterEqual(body["corroborating_sources_count"], 3)

    def test_dangerous_keywords_alone_cannot_trigger_high_severity(self) -> None:
        # Case 1: Hype words on minor issue
        hype_minor = self.client.post(
            "/assess-risk",
            json={
                "title": "URGENT DANGER EMERGENCY FIX NOW!",
                "description": "Extremely dangerous critical emergency broken wooden park bench!",
                "nlp_category": "Parks and public spaces",
                "text_confidence": 0.70,
            },
        )
        self.assertEqual(hype_minor.status_code, 200)
        self.assertNotEqual(hype_minor.json()["severity"], "HIGH")

        # Case 2: Text-only hazard claim without visual, location, or report corroboration
        text_only_hazard = self.client.post(
            "/assess-risk",
            json={
                "title": "URGENT DANGER live wire and open manhole flooding",
                "description": "Emergency electrical sparking wire and collapsed culvert!",
                "nlp_category": "Electricity-related public infrastructure",
                "text_confidence": 0.75,
            },
        )
        self.assertEqual(text_only_hazard.status_code, 200)
        body = text_only_hazard.json()
        self.assertNotEqual(body["severity"], "HIGH")
        self.assertTrue(body["review_recommended"])

        # Case 3: Even with a lower Admin high_threshold, single-source text-only claim is capped below HIGH
        from app.risk.engine import DEFAULT_FACTOR_WEIGHTS, HybridRiskEngine
        from app.risk.schemas import RiskAssessmentRequest, RiskEngineConfigSchema

        low_threshold_engine = HybridRiskEngine(
            config=RiskEngineConfigSchema(
                medium_threshold=20.0,
                high_threshold=40.0,
                review_confidence_threshold=0.60,
                factor_weights=dict(DEFAULT_FACTOR_WEIGHTS),
            )
        )
        capped = low_threshold_engine.assess(
            RiskAssessmentRequest(
                title="URGENT DANGER live wire and open manhole flooding",
                description="Emergency electrical sparking wire and collapsed culvert!",
                nlp_category="Electricity-related public infrastructure",
                text_confidence=0.75,
            )
        )
        self.assertEqual(capped.severity, "MEDIUM")
        self.assertTrue(capped.high_severity_capped)
        self.assertTrue(capped.review_recommended)

    def test_admin_risk_config_update_and_staff_severity_override(self) -> None:
        # 1. Citizen cannot update admin risk config
        with patch("app.api.routes.admin.SupabaseBackendClient") as admin_client_cls:
            inst = admin_client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "cit-1"})
            inst.select = AsyncMock(return_value=[{"id": "cit-1", "role": "citizen"}])

            forbidden = self.client.put(
                "/api/v1/admin/risk-config",
                headers={"Authorization": "Bearer cit-jwt"},
                json={"medium_threshold": 25.0, "high_threshold": 55.0},
            )
            self.assertEqual(forbidden.status_code, 403)

        # 2. Admin can update risk config
        with (
            patch("app.api.routes.admin.SupabaseBackendClient") as admin_client_cls,
            patch("app.services.risk_service.SupabaseBackendClient") as svc_client_cls,
        ):
            admin_inst = admin_client_cls.return_value
            admin_inst.is_configured = True
            admin_inst.get_user_from_token = AsyncMock(return_value={"id": "adm-1"})
            admin_inst.select = AsyncMock(return_value=[{"id": "adm-1", "role": "admin"}])

            svc_inst = svc_client_cls.return_value
            svc_inst.is_configured = True
            svc_inst.select = AsyncMock(return_value=[])
            svc_inst.upsert_rows = AsyncMock(return_value=[{}])

            ok_resp = self.client.put(
                "/api/v1/admin/risk-config",
                headers={"Authorization": "Bearer adm-jwt"},
                json={"medium_threshold": 25.0, "high_threshold": 55.0},
            )
            self.assertEqual(ok_resp.status_code, 200)
            self.assertEqual(ok_resp.json()["high_threshold"], 55.0)

        # 3. Officer can adjust severity with recorded reason, preserving ai_severity
        with patch("app.api.routes.risk.SupabaseBackendClient") as risk_client_cls:
            inst = risk_client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "off-1"})
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "off-1", "role": "officer"}],
                    [{"id": "cmp-1", "severity": "Medium", "ai_severity": "Medium", "human_severity": None}],
                ]
            )
            inst.update_rows = AsyncMock(return_value=[{}])
            inst.insert_row = AsyncMock(return_value=[{}])

            override_resp = self.client.patch(
                "/api/v1/complaints/cmp-1/severity",
                headers={"Authorization": "Bearer off-jwt"},
                json={
                    "new_severity": "High",
                    "reason": "Field inspection confirmed exposed live cable next to school gate.",
                },
            )
            self.assertEqual(override_resp.status_code, 200)
            body = override_resp.json()
            self.assertEqual(body["ai_severity"], "Medium")
            self.assertEqual(body["human_severity"], "High")
            self.assertEqual(body["active_severity"], "High")


if __name__ == "__main__":
    unittest.main()
