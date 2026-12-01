import type { Complaint, ComplaintSeverity, Ward } from '@/types';

const PENDING_STATUSES = new Set(['submitted', 'triaged', 'assigned']);
const RESOLVED_STATUSES = new Set(['resolved', 'closed']);
const CLOSED_STATUSES = new Set(['resolved', 'closed', 'rejected']);

export const SEVERITY_COLORS: Record<ComplaintSeverity, string> = {
  High: '#dc2626',
  Medium: '#d97706',
  Low: '#0d9488',
};

const SEVERITY_WEIGHT: Record<ComplaintSeverity, number> = {
  High: 3,
  Medium: 2,
  Low: 1,
};

export interface MappedComplaint extends Complaint {
  latitude: number;
  longitude: number;
}

export interface SpatialCluster {
  id: string;
  latitude: number;
  longitude: number;
  complaints: MappedComplaint[];
  count: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  supportingReportsCount: number;
  topCategory: string;
  dominantSeverity: ComplaintSeverity;
  intensityScore: number;
  radiusMeters: number;
}

export interface WardAnalyticsSummary {
  wardId: string;
  wardNumber: string;
  wardName: string;
  zoneName: string;
  hasBoundary: boolean;
  totalComplaints: number;
  pendingComplaints: number;
  highComplaints: number;
  resolvedComplaints: number;
  topCategory: string;
}

export interface DistributionDatum {
  name: string;
  total: number;
  open: number;
  high: number;
  resolved: number;
}

export interface GisFilterState {
  category: string;
  severity: string;
  status: string;
  departmentId: string;
  dateFrom: string;
  dateTo: string;
}

export function hasValidCoordinates(c: Complaint): c is MappedComplaint {
  return (
    typeof c.latitude === 'number' &&
    Number.isFinite(c.latitude) &&
    typeof c.longitude === 'number' &&
    Number.isFinite(c.longitude)
  );
}

export function hasValidBoundaryGeoJson(ward: Ward): boolean {
  if (!ward.boundary_geojson || typeof ward.boundary_geojson !== 'object') {
    return false;
  }
  const obj = ward.boundary_geojson as Record<string, unknown>;
  return typeof obj.type === 'string' && 'coordinates' in obj;
}

export function filterGisComplaints(complaints: Complaint[], filters: GisFilterState): Complaint[] {
  return complaints.filter((c) => {
    if (filters.category && c.category !== filters.category) return false;
    if (filters.severity && c.severity !== filters.severity) return false;
    if (filters.status && c.status !== filters.status) return false;
    if (filters.departmentId && c.assigned_department_id !== filters.departmentId) return false;

    const createdDate = c.created_at.slice(0, 10);
    if (filters.dateFrom && createdDate < filters.dateFrom) return false;
    if (filters.dateTo && createdDate > filters.dateTo) return false;

    return true;
  });
}

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000;
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dPhi = ((lat2 - lat1) * Math.PI) / 180;
  const dLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

/**
 * Spatial clustering & hotspot identification combining complaint density,
 * category concentration, severity weights, and citizen supporting reports count.
 */
export function buildSpatialClustersAndHotspots(
  complaints: Complaint[],
  clusterRadiusMeters = 350,
): SpatialCluster[] {
  const mapped = complaints.filter(hasValidCoordinates);
  if (mapped.length === 0) return [];

  const buckets: MappedComplaint[][] = [];
  const centroids: Array<{ lat: number; lon: number }> = [];

  for (const item of mapped) {
    let matchedIdx = -1;
    let bestDist = Number.MAX_SAFE_INTEGER;

    for (let i = 0; i < centroids.length; i += 1) {
      const dist = haversineDistanceMeters(
        item.latitude,
        item.longitude,
        centroids[i].lat,
        centroids[i].lon,
      );
      if (dist <= clusterRadiusMeters && dist < bestDist) {
        bestDist = dist;
        matchedIdx = i;
      }
    }

    if (matchedIdx === -1) {
      buckets.push([item]);
      centroids.push({ lat: item.latitude, lon: item.longitude });
    } else {
      const bucket = buckets[matchedIdx];
      bucket.push(item);
      const count = bucket.length;
      centroids[matchedIdx] = {
        lat: bucket.reduce((acc, c) => acc + c.latitude, 0) / count,
        lon: bucket.reduce((acc, c) => acc + c.longitude, 0) / count,
      };
    }
  }

  return buckets
    .map((bucket, idx) => {
      const count = bucket.length;
      const lat = centroids[idx].lat;
      const lon = centroids[idx].lon;

      let highCount = 0;
      let mediumCount = 0;
      let lowCount = 0;
      let supportingReportsCount = 0;
      let severityWeightedSum = 0;
      const categoryCounts = new Map<string, number>();

      for (const c of bucket) {
        if (c.severity === 'High') highCount += 1;
        else if (c.severity === 'Medium') mediumCount += 1;
        else lowCount += 1;

        supportingReportsCount += c.supporting_reports_count ?? 0;
        severityWeightedSum += SEVERITY_WEIGHT[c.severity] ?? 1;
        categoryCounts.set(c.category, (categoryCounts.get(c.category) ?? 0) + 1);
      }

      const topCategory =
        Array.from(categoryCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Other';

      const dominantSeverity: ComplaintSeverity =
        highCount > 0 ? 'High' : mediumCount > 0 ? 'Medium' : 'Low';

      const intensityScore = Number(
        (severityWeightedSum + supportingReportsCount * 0.75 + count * 0.5).toFixed(2),
      );

      return {
        id: `hotspot-${idx + 1}`,
        latitude: lat,
        longitude: lon,
        complaints: bucket,
        count,
        highCount,
        mediumCount,
        lowCount,
        supportingReportsCount,
        topCategory,
        dominantSeverity,
        intensityScore,
        radiusMeters: Math.min(600, Math.max(120, Math.round(90 + intensityScore * 18))),
      };
    })
    .sort((a, b) => b.intensityScore - a.intensityScore || b.count - a.count);
}

export function summarizeWardComplaints(ward: Ward, complaints: Complaint[]): WardAnalyticsSummary {
  const inWard = complaints.filter((c) => c.ward_id === ward.id);
  let pendingComplaints = 0;
  let highComplaints = 0;
  let resolvedComplaints = 0;
  const catCounts = new Map<string, number>();

  for (const c of inWard) {
    if (PENDING_STATUSES.has(c.status)) pendingComplaints += 1;
    if (c.severity === 'High') highComplaints += 1;
    if (RESOLVED_STATUSES.has(c.status)) resolvedComplaints += 1;
    catCounts.set(c.category, (catCounts.get(c.category) ?? 0) + 1);
  }

  const topCategory =
    Array.from(catCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'None';

  return {
    wardId: ward.id,
    wardNumber: ward.ward_number,
    wardName: ward.ward_name,
    zoneName: ward.zones?.zone_name ?? 'Municipal Zone',
    hasBoundary: hasValidBoundaryGeoJson(ward),
    totalComplaints: inWard.length,
    pendingComplaints,
    highComplaints,
    resolvedComplaints,
    topCategory,
  };
}

export function buildWardChartData(wards: Ward[], complaints: Complaint[]): DistributionDatum[] {
  return wards
    .map((w) => {
      const s = summarizeWardComplaints(w, complaints);
      return {
        name: w.ward_number,
        total: s.totalComplaints,
        open: Math.max(
          0,
          complaints.filter((c) => c.ward_id === w.id && !CLOSED_STATUSES.has(c.status)).length,
        ),
        high: s.highComplaints,
        resolved: s.resolvedComplaints,
      };
    })
    .sort((a, b) => b.total - a.total);
}

export function buildCategoryChartData(complaints: Complaint[]): DistributionDatum[] {
  const map = new Map<string, DistributionDatum>();
  for (const c of complaints) {
    const existing = map.get(c.category) ?? {
      name: c.category,
      total: 0,
      open: 0,
      high: 0,
      resolved: 0,
    };
    existing.total += 1;
    if (!CLOSED_STATUSES.has(c.status)) existing.open += 1;
    if (c.severity === 'High') existing.high += 1;
    if (RESOLVED_STATUSES.has(c.status)) existing.resolved += 1;
    map.set(c.category, existing);
  }
  return Array.from(map.values()).sort((a, b) => b.total - a.total);
}

export function buildSeverityChartData(complaints: Complaint[]): DistributionDatum[] {
  return (['High', 'Medium', 'Low'] as ComplaintSeverity[]).map((sev) => {
    const matching = complaints.filter((c) => c.severity === sev);
    return {
      name: sev,
      total: matching.length,
      open: matching.filter((c) => !CLOSED_STATUSES.has(c.status)).length,
      high: sev === 'High' ? matching.length : 0,
      resolved: matching.filter((c) => RESOLVED_STATUSES.has(c.status)).length,
    };
  });
}
