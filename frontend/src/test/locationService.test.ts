import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APPROXIMATE_LOCATION_ACCURACY_METERS,
  locationService,
  pointInGeoJson,
} from '@/services/locationService';
import { extractValidBoundaryGeometries, wardService } from '@/services/wardService';
import type { Complaint, Ward } from '@/types';

const sampleWards: Ward[] = [
  {
    id: 'w-1',
    ward_number: 'W-01',
    ward_name: 'Civic Center Ward',
    zone_id: 'z-1',
    is_active: true,
    zones: { id: 'z-1', zone_name: 'Central Civic Zone', zone_code: 'ZN-CENTRAL' },
    boundary_geojson: {
      type: 'Polygon',
      coordinates: [
        [
          [77.585, 12.970],
          [77.595, 12.970],
          [77.595, 12.980],
          [77.585, 12.980],
          [77.585, 12.970],
        ],
      ],
    },
  },
];

describe('Geolocation, GIS Point-in-Polygon & GeoJSON Validation', () => {
  it('validates Polygon, Feature, and FeatureCollection GeoJSON imports and rejects invalid shapes', () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { ward_number: 'W-09', ward_name: 'East Ward' },
          geometry: sampleWards[0].boundary_geojson,
        },
      ],
    };

    const extracted = extractValidBoundaryGeometries(fc);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].geometry.type).toBe('Polygon');
    expect(extracted[0].properties.ward_number).toBe('W-09');

    expect(() => extractValidBoundaryGeometries({ type: 'Point', coordinates: [77.5, 12.9] })).toThrow();
  });

  it('performs accurate point-in-polygon checks without randomly assigning outside points', async () => {
    expect(pointInGeoJson(77.59, 12.975, sampleWards[0].boundary_geojson)).toBe(true);
    expect(pointInGeoJson(77.70, 13.05, sampleWards[0].boundary_geojson)).toBe(false);

    vi.spyOn(wardService, 'lookupByCoordinates').mockResolvedValue({
      data: null,
      error: 'AI service offline',
    });

    const inside = await locationService.resolveWardAndZone(12.975, 77.59, sampleWards);
    expect(inside.verified).toBe(true);
    expect(inside.wardCode).toBe('W-01');
    expect(inside.zoneCode).toBe('ZN-CENTRAL');
    expect(inside.confidence).toBe(1);

    const outside = await locationService.resolveWardAndZone(13.05, 77.7, sampleWards);
    expect(outside.verified).toBe(false);
    expect(outside.wardId).toBeNull();
    expect(outside.requiresStaffVerification).toBe(true);
    expect(outside.status).toBe('unverified_outside_boundaries');
  });

  it('summarizes geographic coverage and verification counts for analytics', () => {
    const complaints = [
      {
        id: '1',
        ward_id: 'w-1',
        latitude: 12.975,
        longitude: 77.59,
        location_verification_status: 'verified_polygon',
        needs_location_verification: false,
      },
      {
        id: '2',
        ward_id: null,
        latitude: null,
        longitude: null,
        location_verification_status: 'manual_unverified',
        needs_location_verification: true,
      },
    ] as unknown as Complaint[];

    const summary = locationService.summarizeGeographicCoverage(complaints);
    expect(summary.totalComplaints).toBe(2);
    expect(summary.withCoordinates).toBe(1);
    expect(summary.verifiedLocations).toBe(1);
    expect(summary.needsVerification).toBe(1);
    expect(summary.byWardId['w-1']).toBe(1);
  });

  describe('captureBrowserLocation accuracy, permission & timeout handling', () => {
    const originalGeolocation = navigator.geolocation;

    afterEach(() => {
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: originalGeolocation,
      });
    });

    it('captures accurate GPS fix with explicit high-accuracy zero-cache options', async () => {
      let capturedOptions: PositionOptions | undefined;
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: vi.fn((success: PositionCallback, _err?: PositionErrorCallback, opts?: PositionOptions) => {
            capturedOptions = opts;
            success({
              coords: {
                latitude: 12.975234,
                longitude: 77.590123,
                accuracy: 24.4,
                altitude: null,
                altitudeAccuracy: null,
                heading: null,
                speed: null,
                toJSON: () => ({}),
              },
              timestamp: Date.now(),
              toJSON: () => ({}),
            } as GeolocationPosition);
          }),
        },
      });

      const res = await locationService.captureBrowserLocation();
      expect(capturedOptions).toEqual({
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      });
      expect(res.latitude).toBe(12.975234);
      expect(res.longitude).toBe(77.590123);
      expect(res.accuracy).toBe(24);
      expect(res.isApproximate).toBe(false);
      expect(res.permissionDenied).toBe(false);
      expect(res.error).toBeNull();
    });

    it('flags coarse network/IP fixes exceeding 1000 metres as approximate', async () => {
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: vi.fn((success: PositionCallback) => {
            success({
              coords: {
                latitude: 11.402175,
                longitude: 79.121071,
                accuracy: APPROXIMATE_LOCATION_ACCURACY_METERS + 14000,
                altitude: null,
                altitudeAccuracy: null,
                heading: null,
                speed: null,
                toJSON: () => ({}),
              },
              timestamp: Date.now(),
              toJSON: () => ({}),
            } as GeolocationPosition);
          }),
        },
      });

      const res = await locationService.captureBrowserLocation();
      expect(res.accuracy).toBe(15000);
      expect(res.isApproximate).toBe(true);
      expect(res.error).toBeNull();
    });

    it('reports permission denied cleanly with null accuracy', async () => {
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: vi.fn((_s: PositionCallback, err?: PositionErrorCallback) => {
            err?.({
              code: 1,
              message: 'User denied Geolocation',
              PERMISSION_DENIED: 1,
              POSITION_UNAVAILABLE: 2,
              TIMEOUT: 3,
            });
          }),
        },
      });

      const res = await locationService.captureBrowserLocation();
      expect(res.latitude).toBeNull();
      expect(res.longitude).toBeNull();
      expect(res.accuracy).toBeNull();
      expect(res.permissionDenied).toBe(true);
      expect(res.error).toMatch(/permission was denied/i);
    });

    it('reports 15-second geolocation timeout cleanly with null accuracy', async () => {
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: vi.fn((_s: PositionCallback, err?: PositionErrorCallback) => {
            err?.({
              code: 3,
              message: 'Timeout expired',
              PERMISSION_DENIED: 1,
              POSITION_UNAVAILABLE: 2,
              TIMEOUT: 3,
            });
          }),
        },
      });

      const res = await locationService.captureBrowserLocation();
      expect(res.latitude).toBeNull();
      expect(res.longitude).toBeNull();
      expect(res.accuracy).toBeNull();
      expect(res.permissionDenied).toBe(false);
      expect(res.error).toMatch(/timed out after 15 seconds/i);
    });
  });
});
