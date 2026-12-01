import { fetchAiService } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import type { ServiceResult, Ward, Zone } from '@/types';

export interface WardLookupResult {
  status: string;
  ward_id?: string | null;
  ward_code?: string | null;
  ward_name?: string | null;
  zone_id?: string | null;
  zone_code?: string | null;
  zone_name?: string | null;
  mapping_confidence: number;
  location_verified: boolean;
  requires_staff_verification: boolean;
  message: string;
}

export interface CreateZoneInput {
  zone_name: string;
  zone_code: string;
}

export interface CreateWardInput {
  ward_number: string;
  ward_name: string;
  zone_id: string;
  boundary_geojson?: Record<string, unknown> | null;
  is_active?: boolean;
}

export interface UpdateWardInput {
  ward_number?: string;
  ward_name?: string;
  zone_id?: string;
  boundary_geojson?: Record<string, unknown> | null;
  is_active?: boolean;
}

const VALID_GEOMETRY_TYPES = new Set(['Polygon', 'MultiPolygon']);

/**
 * Validate and extract GeoJSON Polygon / MultiPolygon geometries (from direct Geometry, Feature, or FeatureCollection).
 */
export function extractValidBoundaryGeometries(rawJson: unknown): Array<{
  geometry: Record<string, unknown>;
  properties: Record<string, unknown>;
}> {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error('GeoJSON must be a valid JSON object.');
  }

  const obj = rawJson as Record<string, unknown>;
  const type = obj.type;

  if (typeof type === 'string' && VALID_GEOMETRY_TYPES.has(type) && Array.isArray(obj.coordinates)) {
    return [{ geometry: obj, properties: {} }];
  }

  if (type === 'Feature' && obj.geometry && typeof obj.geometry === 'object') {
    const geom = obj.geometry as Record<string, unknown>;
    if (typeof geom.type === 'string' && VALID_GEOMETRY_TYPES.has(geom.type) && Array.isArray(geom.coordinates)) {
      return [
        {
          geometry: geom,
          properties: (obj.properties as Record<string, unknown>) ?? {},
        },
      ];
    }
  }

  if (type === 'FeatureCollection' && Array.isArray(obj.features)) {
    const extracted: Array<{ geometry: Record<string, unknown>; properties: Record<string, unknown> }> = [];
    for (const feat of obj.features) {
      if (!feat || typeof feat !== 'object') continue;
      const f = feat as Record<string, unknown>;
      const geom = f.geometry as Record<string, unknown> | undefined;
      if (geom && typeof geom.type === 'string' && VALID_GEOMETRY_TYPES.has(geom.type) && Array.isArray(geom.coordinates)) {
        extracted.push({
          geometry: geom,
          properties: (f.properties as Record<string, unknown>) ?? {},
        });
      }
    }
    if (extracted.length > 0) return extracted;
  }

  throw new Error('GeoJSON must contain a Polygon, MultiPolygon, Feature, or FeatureCollection with polygon coordinates.');
}

/** Ward and zone mapping & Admin GIS management service. */
export const wardService = {
  async listZones(): Promise<ServiceResult<Zone[]>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase
      .from('zones')
      .select('id, zone_name, zone_code')
      .order('zone_code', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as Zone[], error: null };
  },

  async createZone(input: CreateZoneInput): Promise<ServiceResult<Zone>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('zones')
      .insert({
        zone_name: input.zone_name.trim(),
        zone_code: input.zone_code.trim().toUpperCase(),
      })
      .select('id, zone_name, zone_code')
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as Zone, error: null };
  },

  async listWards(): Promise<ServiceResult<Ward[]>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase
      .from('wards')
      .select('id, ward_number, ward_name, zone_id, boundary_geojson, is_active, zones(id, zone_name, zone_code)')
      .order('ward_number', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as unknown as Ward[], error: null };
  },

  async createWard(input: CreateWardInput): Promise<ServiceResult<Ward>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('wards')
      .insert({
        ward_number: input.ward_number.trim().toUpperCase(),
        ward_name: input.ward_name.trim(),
        zone_id: input.zone_id,
        boundary_geojson: input.boundary_geojson ?? null,
        is_active: input.is_active ?? true,
      })
      .select('id, ward_number, ward_name, zone_id, boundary_geojson, is_active, zones(id, zone_name, zone_code)')
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as unknown as Ward, error: null };
  },

  async updateWard(wardId: string, updates: UpdateWardInput): Promise<ServiceResult<Ward>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const payload: Record<string, unknown> = {};
    if (updates.ward_number !== undefined) payload.ward_number = updates.ward_number.trim().toUpperCase();
    if (updates.ward_name !== undefined) payload.ward_name = updates.ward_name.trim();
    if (updates.zone_id !== undefined) payload.zone_id = updates.zone_id;
    if (updates.boundary_geojson !== undefined) payload.boundary_geojson = updates.boundary_geojson;
    if (updates.is_active !== undefined) payload.is_active = updates.is_active;

    const { data, error } = await supabase
      .from('wards')
      .update(payload)
      .eq('id', wardId)
      .select('id, ward_number, ward_name, zone_id, boundary_geojson, is_active, zones(id, zone_name, zone_code)')
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as unknown as Ward, error: null };
  },

  async lookupByCoordinates(latitude: number, longitude: number): Promise<ServiceResult<WardLookupResult>> {
    try {
      const data = await fetchAiService<WardLookupResult>('/api/v1/ward-lookup', {
        method: 'POST',
        body: JSON.stringify({ latitude, longitude }),
      });
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ward lookup failed';
      return { data: null, error: message };
    }
  },
};
