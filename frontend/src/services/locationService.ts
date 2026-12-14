import {
  reverseGeocode,
  searchLocations,
  type LocationSearchResult,
  type ReverseGeocodeResult,
} from '@/lib/geocoding';
import { wardService, type WardLookupResult } from '@/services/wardService';
import type { Complaint, Ward } from '@/types';

export const APPROXIMATE_LOCATION_ACCURACY_METERS = 1000;

export interface GeolocationCaptureResult {
  latitude: number | null;
  longitude: number | null;
  accuracy?: number | null;
  isApproximate?: boolean;
  error: string | null;
  permissionDenied: boolean;
}

export interface WardResolutionSummary {
  verified: boolean;
  wardId: string | null;
  wardCode: string | null;
  wardName: string | null;
  zoneId: string | null;
  zoneCode: string | null;
  zoneName: string | null;
  confidence: number;
  requiresStaffVerification: boolean;
  status: string;
  message: string;
}

export interface GeographicCoverageStats {
  totalComplaints: number;
  withCoordinates: number;
  verifiedLocations: number;
  needsVerification: number;
  byWardId: Record<string, number>;
}

/**
 * Reusable Location Service shared across Complaint Submission, Routing, and Analytics.
 */
export const locationService = {
  async captureBrowserLocation(): Promise<GeolocationCaptureResult> {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return {
        latitude: null,
        longitude: null,
        accuracy: null,
        isApproximate: false,
        permissionDenied: false,
        error: 'Browser geolocation is unavailable. Use location search, map pin, or manual ward selection.',
      };
    }

    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const rawAccuracy = pos.coords.accuracy;
          const accuracy =
            typeof rawAccuracy === 'number' && Number.isFinite(rawAccuracy) && rawAccuracy >= 0
              ? Math.round(rawAccuracy)
              : null;
          const isApproximate =
            accuracy !== null && accuracy > APPROXIMATE_LOCATION_ACCURACY_METERS;
          resolve({
            latitude: Number(pos.coords.latitude.toFixed(6)),
            longitude: Number(pos.coords.longitude.toFixed(6)),
            accuracy,
            isApproximate,
            permissionDenied: false,
            error: null,
          });
        },
        (err) => {
          const denied = err.code === (err.PERMISSION_DENIED ?? 1);
          const timedOut = err.code === (err.TIMEOUT ?? 3);
          resolve({
            latitude: null,
            longitude: null,
            accuracy: null,
            isApproximate: false,
            permissionDenied: denied,
            error: denied
              ? 'Location permission was denied. You can search an address, drop a map pin, or select your ward manually.'
              : timedOut
                ? 'Location request timed out after 15 seconds while acquiring a GPS fix. Try again, or use address search, map pin, or manual ward selection.'
                : 'Unable to acquire GPS fix. Select your ward manually or search your address.',
          });
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
      );
    });
  },

  async searchAddress(query: string): Promise<LocationSearchResult[]> {
    return searchLocations(query);
  },

  async reverseGeocode(latitude: number, longitude: number): Promise<ReverseGeocodeResult> {
    return reverseGeocode(latitude, longitude);
  },

  /**
   * Resolve coordinates to Ward & Zone via GIS point-in-polygon service.
   * Never randomly assigns a ward if boundaries are missing or coordinates fall outside.
   */
  async resolveWardAndZone(
    latitude: number,
    longitude: number,
    knownWards: Ward[] = [],
  ): Promise<WardResolutionSummary> {
    const res = await wardService.lookupByCoordinates(latitude, longitude);
    if (res.data && res.data.status !== 'not_configured') {
      const d: WardLookupResult = res.data;
      const matchedWard =
        knownWards.find((w) => w.id === d.ward_id || w.ward_number === d.ward_code) ?? null;

      return {
        verified: d.location_verified,
        wardId: d.ward_id ?? matchedWard?.id ?? null,
        wardCode: d.ward_code ?? matchedWard?.ward_number ?? null,
        wardName: d.ward_name ?? matchedWard?.ward_name ?? null,
        zoneId: d.zone_id ?? matchedWard?.zone_id ?? null,
        zoneCode: d.zone_code ?? matchedWard?.zones?.zone_code ?? null,
        zoneName: d.zone_name ?? matchedWard?.zones?.zone_name ?? null,
        confidence: d.mapping_confidence,
        requiresStaffVerification: d.requires_staff_verification,
        status: d.status,
        message: d.message,
      };
    }

    // Fallback when FastAPI or backend service-role config is unavailable:
    // perform client-side point-in-polygon ONLY against real GeoJSON ward polygons (never random).
    const activeWithGeo = knownWards.filter(
      (w) => w.is_active && w.boundary_geojson && typeof w.boundary_geojson === 'object',
    );
    if (activeWithGeo.length === 0) {
      return {
        verified: false,
        wardId: null,
        wardCode: null,
        wardName: null,
        zoneId: null,
        zoneCode: null,
        zoneName: null,
        confidence: 0,
        requiresStaffVerification: true,
        status: 'unverified_no_boundaries',
        message: 'No GeoJSON ward boundaries available; please select ward manually.',
      };
    }

    for (const ward of activeWithGeo) {
      if (pointInGeoJson(longitude, latitude, ward.boundary_geojson)) {
        return {
          verified: true,
          wardId: ward.id,
          wardCode: ward.ward_number,
          wardName: ward.ward_name,
          zoneId: ward.zone_id,
          zoneCode: ward.zones?.zone_code ?? null,
          zoneName: ward.zones?.zone_name ?? null,
          confidence: 1.0,
          requiresStaffVerification: false,
          status: 'verified',
          message: `Matched inside ${ward.ward_number} (${ward.ward_name}).`,
        };
      }
    }

    return {
      verified: false,
      wardId: null,
      wardCode: null,
      wardName: null,
      zoneId: null,
      zoneCode: null,
      zoneName: null,
      confidence: 0,
      requiresStaffVerification: true,
      status: 'unverified_outside_boundaries',
      message:
        'Coordinates fall outside configured ward boundaries. Select a ward manually; staff verification will be flagged.',
    };
  },

  /** Aggregate geospatial coverage & verification stats for routing and analytics dashboards. */
  summarizeGeographicCoverage(complaints: Complaint[]): GeographicCoverageStats {
    const byWardId: Record<string, number> = {};
    let withCoordinates = 0;
    let verifiedLocations = 0;
    let needsVerification = 0;

    for (const c of complaints) {
      if (typeof c.latitude === 'number' && typeof c.longitude === 'number') {
        withCoordinates += 1;
      }
      if (c.location_verification_status === 'verified_polygon') {
        verifiedLocations += 1;
      }
      if (c.needs_location_verification) {
        needsVerification += 1;
      }
      if (c.ward_id) {
        byWardId[c.ward_id] = (byWardId[c.ward_id] ?? 0) + 1;
      }
    }

    return {
      totalComplaints: complaints.length,
      withCoordinates,
      verifiedLocations,
      needsVerification,
      byWardId,
    };
  },
};

export function pointInGeoJson(lon: number, lat: number, geojson: unknown): boolean {
  if (!geojson || typeof geojson !== 'object') return false;
  const g = geojson as Record<string, unknown>;
  if (g.type === 'Feature') return pointInGeoJson(lon, lat, g.geometry);
  if (g.type === 'FeatureCollection' && Array.isArray(g.features)) {
    return g.features.some((f) => pointInGeoJson(lon, lat, f));
  }
  if (g.type === 'Polygon' && Array.isArray(g.coordinates)) {
    return pointInPolygonRings(lon, lat, g.coordinates);
  }
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
    return g.coordinates.some((rings) => Array.isArray(rings) && pointInPolygonRings(lon, lat, rings));
  }
  return false;
}

function pointInPolygonRings(lon: number, lat: number, rings: unknown[]): boolean {
  if (rings.length === 0 || !Array.isArray(rings[0])) return false;
  if (!pointInRing(lon, lat, rings[0] as number[][])) return false;
  for (let i = 1; i < rings.length; i += 1) {
    if (Array.isArray(rings[i]) && pointInRing(lon, lat, rings[i] as number[][])) {
      return false;
    }
  }
  return true;
}

function pointInRing(x: number, y: number, ring: number[][]): boolean {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = Number(ring[i][0]);
    const yi = Number(ring[i][1]);
    const xj = Number(ring[j][0]);
    const yj = Number(ring[j][1]);
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
