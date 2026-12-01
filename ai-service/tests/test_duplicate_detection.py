from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.main import app
from app.schemas.duplicate import DuplicateCheckPayload
from app.services.duplicate_service import DuplicateDetectionService, haversine_distance_meters


class DuplicateDetectionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.now = datetime(2026, 12, 1, 12, 0, 0, tzinfo=timezone.utc)
        self.service = DuplicateDetectionService()

    def test_detects_nearby_pollachi_pothole_duplicate_without_exposing_pii(self) -> None:
        existing = [
            {
                "id": "cmp-primary",
                "complaint_number": "SC-2026-00010",
                "citizen_id": "secret-citizen-uuid-123",
                "title": "Large pothole on Pollachi Main Road",
                "description": "Deep road pothole damaging vehicles on Pollachi Main Road near bus stand.",
                "category": "Roads and potholes",
                "subcategory": "Deep pothole",
                "status": "assigned",
                "latitude": 10.6580,
                "longitude": 77.0080,
                "address": "Pollachi Main Road",
                "ward_id": "ward-1",
                "duplicate_parent_id": None,
                "created_at": (self.now - timedelta(hours=3)).isoformat(),
            },
            # Unrelated streetlight complaint in the SAME ward and close by -> MUST NOT match
            {
                "id": "cmp-unrelated-same-ward",
                "complaint_number": "SC-2026-00011",
                "citizen_id": "secret-citizen-uuid-456",
                "title": "Streetlight bulb flickering near temple",
                "description": "Pole light is dim every evening.",
                "category": "Streetlights",
                "subcategory": "Flickering or dim street lamp",
                "status": "submitted",
                "latitude": 10.6581,
                "longitude": 77.0081,
                "address": "Pollachi Main Road",
                "ward_id": "ward-1",
                "duplicate_parent_id": None,
                "created_at": (self.now - timedelta(hours=2)).isoformat(),
            },
            # Same category but 3 km away -> MUST NOT match
            {
                "id": "cmp-far-away",
                "complaint_number": "SC-2026-00012",
                "title": "Large pothole on Pollachi Main Road",
                "description": "Deep road pothole damaging vehicles.",
                "category": "Roads and potholes",
                "subcategory": "Deep pothole",
                "status": "assigned",
                "latitude": 10.6880,
                "longitude": 77.0280,
                "ward_id": "ward-2",
                "duplicate_parent_id": None,
                "created_at": (self.now - timedelta(hours=2)).isoformat(),
            },
            # Same spot but 20 days old (outside 168h temporal window) -> MUST NOT match
            {
                "id": "cmp-old",
                "complaint_number": "SC-2026-00013",
                "title": "Large pothole on Pollachi Main Road",
                "description": "Deep road pothole damaging vehicles.",
                "category": "Roads and potholes",
                "subcategory": "Deep pothole",
                "status": "assigned",
                "latitude": 10.6580,
                "longitude": 77.0080,
                "ward_id": "ward-1",
                "duplicate_parent_id": None,
                "created_at": (self.now - timedelta(days=20)).isoformat(),
            },
        ]

        dist = haversine_distance_meters(10.6580, 77.0080, 10.6582, 77.0082)
        self.assertLess(dist, 50.0)

        res = self.service.evaluate_candidates(
            payload=DuplicateCheckPayload(
                title="Deep pothole at Pollachi Main Road bus stand",
                description="Huge pothole on Pollachi Main Road causing vehicle damage and traffic slowdown.",
                category="Roads and potholes",
                subcategory="Deep pothole",
                latitude=10.6582,
                longitude=77.0082,
                ward_id="ward-1",
            ),
            existing_complaints=existing,
            now_utc=self.now,
        )

        self.assertTrue(res.has_potential_duplicates)
        self.assertEqual(res.potential_duplicates, ["SC-2026-00010"])
        cand = res.candidates[0]
        self.assertEqual(cand.match_level, "high")
        self.assertGreaterEqual(cand.similarity_score, 0.72)
        # Ensure citizen PII is never part of candidate schema
        self.assertNotIn("citizen_id", cand.model_dump())

    def test_same_ward_unrelated_pothole_vs_sidewalk_without_gps_does_not_false_merge(self) -> None:
        existing = [
            {
                "id": "cmp-1",
                "complaint_number": "SC-2026-00020",
                "title": "Speed breaker paint faded near railway gate",
                "description": "White stripes on speed bump near east railway crossing need repainting.",
                "category": "Roads and potholes",
                "subcategory": "Uneven speed breaker or manhole level",
                "status": "assigned",
                "latitude": None,
                "longitude": None,
                "ward_id": "ward-1",
                "duplicate_parent_id": None,
                "created_at": (self.now - timedelta(hours=5)).isoformat(),
            }
        ]

        res = self.service.evaluate_candidates(
            payload=DuplicateCheckPayload(
                title="Broken footpath slabs outside hospital",
                description="Pedestrian walkway tiles collapsed near general hospital entrance.",
                category="Roads and potholes",
                subcategory="Damaged footpath or sidewalk",
                latitude=None,
                longitude=None,
                ward_id="ward-1",
            ),
            existing_complaints=existing,
            now_utc=self.now,
        )
        self.assertFalse(res.has_potential_duplicates)

    def test_officer_duplicate_overview_anonymizes_citizens_and_confirm_merge_works(self) -> None:
        with patch("app.api.routes.risk.SupabaseBackendClient") as auth_client_cls:
            inst = auth_client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "off-user-1"})
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "off-user-1", "role": "officer"}],
                    [
                        {
                            "id": "cmp-dup",
                            "complaint_number": "SC-2026-00051",
                            "citizen_id": "private-cit-2",
                            "title": "Pothole on Pollachi Main Road",
                            "description": "Same pothole spotted again.",
                            "status": "assigned",
                            "duplicate_parent_id": "cmp-primary",
                            "duplicate_confidence": 0.64,
                            "duplicate_review_status": "suggested_review",
                            "supporting_reports_count": 0,
                        }
                    ],
                    [
                        {
                            "id": "cmp-primary",
                            "complaint_number": "SC-2026-00050",
                            "citizen_id": "private-cit-1",
                            "title": "Large pothole on Pollachi Main Road",
                            "description": "Primary incident.",
                            "status": "in_progress",
                            "supporting_reports_count": 2,
                            "duplicate_confidence": None,
                            "duplicate_review_status": "linked_primary",
                        }
                    ],
                    [
                        {
                            "id": "cmp-dup",
                            "complaint_number": "SC-2026-00051",
                            "title": "Pothole on Pollachi Main Road",
                            "description": "Same pothole spotted again.",
                            "status": "assigned",
                            "duplicate_confidence": 0.64,
                            "duplicate_review_status": "suggested_review",
                            "created_at": self.now.isoformat(),
                        }
                    ],
                    [
                        {
                            "id": "rep-1",
                            "additional_description": "Water filling the crater.",
                            "created_at": self.now.isoformat(),
                        }
                    ],
                    [
                        {
                            "id": "mh-1",
                            "primary_complaint_id": "cmp-primary",
                            "duplicate_complaint_id": "cmp-dup",
                            "confidence_score": 0.64,
                            "action": "suggested_for_review",
                            "notes": "Suggested for officer verification.",
                            "created_at": self.now.isoformat(),
                        }
                    ],
                ]
            )

            overview_resp = self.client.get(
                "/api/v1/officer/complaints/cmp-dup/duplicates",
                headers={"Authorization": "Bearer off-jwt"},
            )
            self.assertEqual(overview_resp.status_code, 200)
            body = overview_resp.json()
            self.assertNotIn("citizen_id", body["primary_complaint"])
            self.assertEqual(body["supporting_reports_count"], 2)
            self.assertEqual(body["supporting_items"][0]["reporter_label"], "Citizen Reporter #1")
            self.assertEqual(len(body["merge_history"]), 1)

        with patch("app.api.routes.risk.SupabaseBackendClient") as auth_client_cls:
            inst = auth_client_cls.return_value
            inst.is_configured = True
            inst.get_user_from_token = AsyncMock(return_value={"id": "off-user-1"})
            inst.select = AsyncMock(
                side_effect=[
                    [{"id": "off-user-1", "role": "officer"}],
                    [
                        {
                            "id": "cmp-dup",
                            "complaint_number": "SC-2026-00051",
                            "duplicate_parent_id": "cmp-primary",
                            "duplicate_confidence": 0.64,
                            "duplicate_review_status": "suggested_review",
                        }
                    ],
                    [
                        {
                            "id": "cmp-primary",
                            "supporting_reports_count": 2,
                            "risk_score": 55.0,
                        }
                    ],
                ]
            )
            inst.update_rows = AsyncMock(return_value=[{}])
            inst.insert_row = AsyncMock(return_value=[{}])

            decision_resp = self.client.post(
                "/api/v1/officer/complaints/cmp-dup/merge-decision",
                headers={"Authorization": "Bearer off-jwt"},
                json={"action": "confirm", "notes": "Verified on site."},
            )
            self.assertEqual(decision_resp.status_code, 200)
            self.assertEqual(decision_resp.json()["status"], "confirmed_duplicate")


if __name__ == "__main__":
    unittest.main()
