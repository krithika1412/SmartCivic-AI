import { describe, expect, it, vi } from 'vitest';
import { locationService, pointInGeoJson } from '@/services/locationService';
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
});
