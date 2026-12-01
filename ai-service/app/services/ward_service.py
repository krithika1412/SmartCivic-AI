from typing import Any, List
from app.core.config import get_settings
from app.core.supabase_client import SupabaseBackendClient
from app.schemas.complaint import WardLookupRequest, WardLookupResponse


class WardMappingService:
    """GIS-based ward and zone mapping service querying Supabase wards.boundary_geojson."""

    async def lookup_ward_and_zone(self, payload: WardLookupRequest) -> WardLookupResponse:
        """
        Resolve municipal ward and zone from latitude/longitude using point-in-polygon
        against active `wards.boundary_geojson` polygons. Never randomly assigns a ward.
        """
        client = SupabaseBackendClient(get_settings())
        if not client.is_configured:
            return WardLookupResponse(
                status="not_configured",
                mapping_confidence=0.0,
                location_verified=False,
                requires_staff_verification=True,
                message="Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in ai-service/.env to query wards.",
            )

        wards = await client.select(
            "wards",
            select_cols="id,ward_number,ward_name,zone_id,boundary_geojson,zones(id,zone_code,zone_name)",
            filters={"is_active": "eq.true"},
        )

        wards_with_polygons = [w for w in wards if isinstance(w.get("boundary_geojson"), dict)]
        if not wards_with_polygons:
            return WardLookupResponse(
                status="unverified_no_boundaries",
                mapping_confidence=0.0,
                location_verified=False,
                requires_staff_verification=True,
                message="No active GeoJSON ward boundary polygons are configured; location marked unverified.",
            )

        for ward in wards_with_polygons:
            geojson = ward.get("boundary_geojson")
            if self._point_in_geojson(payload.longitude, payload.latitude, geojson):
                zone_info = ward.get("zones") or {}
                return WardLookupResponse(
                    status="verified",
                    ward_id=ward.get("id"),
                    ward_code=ward.get("ward_number"),
                    ward_name=ward.get("ward_name"),
                    zone_id=ward.get("zone_id"),
                    zone_code=zone_info.get("zone_code"),
                    zone_name=zone_info.get("zone_name"),
                    mapping_confidence=1.0,
                    location_verified=True,
                    requires_staff_verification=False,
                    message=(
                        f"Coordinates verified inside {ward.get('ward_number')} "
                        f"({ward.get('ward_name')}) in {zone_info.get('zone_name', 'assigned zone')}."
                    ),
                )

        return WardLookupResponse(
            status="unverified_outside_boundaries",
            mapping_confidence=0.0,
            location_verified=False,
            requires_staff_verification=True,
            message="Coordinates fall outside supported municipal ward boundaries; marked unverified for manual ward selection or staff review.",
        )

    @classmethod
    def _point_in_geojson(cls, lon: float, lat: float, geojson: Any) -> bool:
        if not isinstance(geojson, dict):
            return False

        gtype = geojson.get("type")
        if gtype == "Feature":
            return cls._point_in_geojson(lon, lat, geojson.get("geometry"))
        if gtype == "FeatureCollection":
            features = geojson.get("features") or []
            return any(cls._point_in_geojson(lon, lat, feat) for feat in features)
        if gtype == "Polygon":
            coords = geojson.get("coordinates") or []
            return cls._point_in_polygon_rings(lon, lat, coords)
        if gtype == "MultiPolygon":
            polygons = geojson.get("coordinates") or []
            return any(cls._point_in_polygon_rings(lon, lat, rings) for rings in polygons)
        return False

    @classmethod
    def _point_in_polygon_rings(cls, lon: float, lat: float, rings: List[Any]) -> bool:
        """Check outer ring inclusion and exclude interior holes."""
        if not rings or not cls._point_in_ring(lon, lat, rings[0]):
            return False
        for hole in rings[1:]:
            if cls._point_in_ring(lon, lat, hole):
                return False
        return True

    @staticmethod
    def _point_in_ring(x: float, y: float, ring: List[List[float]]) -> bool:
        if not isinstance(ring, list) or len(ring) < 3:
            return False
        inside = False
        n = len(ring)
        j = n - 1
        for i in range(n):
            pt_i = ring[i]
            pt_j = ring[j]
            if len(pt_i) < 2 or len(pt_j) < 2:
                j = i
                continue
            xi, yi = float(pt_i[0]), float(pt_i[1])
            xj, yj = float(pt_j[0]), float(pt_j[1])
            if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi):
                inside = not inside
            j = i
        return inside
