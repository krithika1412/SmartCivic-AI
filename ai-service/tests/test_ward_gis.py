import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.main import app


SQUARE_POLYGON = {
    "type": "Polygon",
    "coordinates": [
        [
            [77.585, 12.970],
            [77.595, 12.970],
            [77.595, 12.980],
            [77.585, 12.980],
            [77.585, 12.970],
        ]
    ],
}

POLYGON_WITH_HOLE = {
    "type": "Polygon",
    "coordinates": [
        [
            [77.580, 12.960],
            [77.600, 12.960],
            [77.600, 12.980],
            [77.580, 12.980],
            [77.580, 12.960],
        ],
        [
            [77.588, 12.968],
            [77.592, 12.968],
            [77.592, 12.972],
            [77.588, 12.972],
            [77.588, 12.968],
        ],
    ],
}


class WardGisTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_point_inside_ward_polygon_returns_verified_ward_and_zone(self) -> None:
        with patch("app.services.ward_service.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.select = AsyncMock(
                return_value=[
                    {
                        "id": "ward-1",
                        "ward_number": "W-01",
                        "ward_name": "Civic Center Ward",
                        "zone_id": "zone-1",
                        "zones": {
                            "id": "zone-1",
                            "zone_code": "ZN-CENTRAL",
                            "zone_name": "Central Civic Zone",
                        },
                        "boundary_geojson": SQUARE_POLYGON,
                    }
                ]
            )

            resp = self.client.post(
                "/api/v1/ward-lookup",
                json={"latitude": 12.975, "longitude": 77.590},
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["status"], "verified")
            self.assertTrue(body["location_verified"])
            self.assertFalse(body["requires_staff_verification"])
            self.assertEqual(body["mapping_confidence"], 1.0)
            self.assertEqual(body["ward_code"], "W-01")
            self.assertEqual(body["zone_code"], "ZN-CENTRAL")

    def test_point_outside_boundaries_or_in_hole_never_assigns_random_ward(self) -> None:
        with patch("app.services.ward_service.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.select = AsyncMock(
                return_value=[
                    {
                        "id": "ward-2",
                        "ward_number": "W-02",
                        "ward_name": "Ring Ward",
                        "zone_id": "zone-1",
                        "zones": {"zone_code": "ZN-CENTRAL", "zone_name": "Central"},
                        "boundary_geojson": POLYGON_WITH_HOLE,
                    }
                ]
            )

            # Outside polygon
            outside = self.client.post(
                "/api/v1/ward-lookup",
                json={"latitude": 13.050, "longitude": 77.700},
            )
            self.assertEqual(outside.status_code, 200)
            out_body = outside.json()
            self.assertEqual(out_body["status"], "unverified_outside_boundaries")
            self.assertFalse(out_body["location_verified"])
            self.assertTrue(out_body["requires_staff_verification"])
            self.assertIsNone(out_body["ward_code"])
            self.assertEqual(out_body["mapping_confidence"], 0.0)

            # Inside interior hole -> also unverified
            in_hole = self.client.post(
                "/api/v1/ward-lookup",
                json={"latitude": 12.970, "longitude": 77.590},
            )
            self.assertEqual(in_hole.status_code, 200)
            self.assertFalse(in_hole.json()["location_verified"])
            self.assertIsNone(in_hole.json()["ward_code"])

    def test_missing_boundaries_marks_location_unverified(self) -> None:
        with patch("app.services.ward_service.SupabaseBackendClient") as client_cls:
            inst = client_cls.return_value
            inst.is_configured = True
            inst.select = AsyncMock(
                return_value=[
                    {
                        "id": "ward-3",
                        "ward_number": "W-03",
                        "ward_name": "No Polygon Ward",
                        "zone_id": "zone-1",
                        "zones": {"zone_code": "ZN-NORTH"},
                        "boundary_geojson": None,
                    }
                ]
            )

            resp = self.client.post(
                "/api/v1/ward-lookup",
                json={"latitude": 12.975, "longitude": 77.590},
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["status"], "unverified_no_boundaries")
            self.assertFalse(body["location_verified"])
            self.assertTrue(body["requires_staff_verification"])
            self.assertIsNone(body["ward_code"])


if __name__ == "__main__":
    unittest.main()
