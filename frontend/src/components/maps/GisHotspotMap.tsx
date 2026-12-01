import { useEffect, useMemo } from 'react';
import L from 'leaflet';
import {
  Circle,
  CircleMarker,
  GeoJSON,
  MapContainer,
  Marker,
  Popup,
  TileLayer,
  useMap,
} from 'react-leaflet';
import { Link } from 'react-router-dom';
import {
  hasValidBoundaryGeoJson,
  hasValidCoordinates,
  SEVERITY_COLORS,
  summarizeWardComplaints,
  type SpatialCluster,
  type WardAnalyticsSummary,
} from '@/lib/gisHotspot';
import { formatDateTime } from '@/lib/utils';
import type { Complaint, Department, Ward, Zone } from '@/types';

export type GisMapLayerMode = 'clusters' | 'markers' | 'heatmap';

export interface GisHotspotMapProps {
  complaints: Complaint[];
  clusters: SpatialCluster[];
  wards: Ward[];
  zones?: Zone[];
  departments?: Department[];
  layerMode?: GisMapLayerMode;
  showWardBoundaries?: boolean;
  showZoneColors?: boolean;
  focusCenter?: [number, number] | null;
  focusZoom?: number;
  complaintLinkPrefix?: string;
  onSelectWard?: (summary: WardAnalyticsSummary) => void;
  heightClassName?: string;
}

const DEFAULT_FALLBACK_CENTER: [number, number] = [10.6581, 77.0082];

const ZONE_PALETTE = ['#1e3a5f', '#0f766e', '#7c3aed', '#b45309', '#0369a1'];

function MapFocusUpdater({
  center,
  zoom,
}: {
  center: [number, number];
  zoom: number;
}) {
  const map = useMap();
  useEffect(() => {
    map.setView(center, zoom, { animate: true });
  }, [map, center, zoom]);
  return null;
}

function makeClusterDivIcon(cluster: SpatialCluster): L.DivIcon {
  const color = SEVERITY_COLORS[cluster.dominantSeverity] ?? '#0f766e';
  const size = Math.min(48, Math.max(30, 26 + cluster.count * 2));
  return L.divIcon({
    className: 'smartcivic-cluster-icon',
    html: `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:${color};color:#fff;border:2px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.35);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;">${cluster.count}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function ComplaintMarkerPopup({
  complaint,
  ward,
  department,
  complaintLinkPrefix,
}: {
  complaint: Complaint;
  ward?: Ward;
  department?: Department;
  complaintLinkPrefix?: string;
}) {
  return (
    <Popup>
      <div className="min-w-[200px] space-y-1 text-xs">
        <p className="font-mono font-semibold text-teal-700">{complaint.complaint_number}</p>
        <p className="font-semibold text-navy-900">{complaint.title}</p>
        <p>
          Category: <strong>{complaint.category}</strong>
        </p>
        <p>
          Severity: <strong>{complaint.severity}</strong> • Status:{' '}
          <strong className="capitalize">{complaint.status.replace('_', ' ')}</strong>
        </p>
        <p>Date: {formatDateTime(complaint.created_at)}</p>
        <p>Ward: {ward ? `${ward.ward_number} — ${ward.ward_name}` : 'Unverified'}</p>
        <p>Department: {department ? department.department_name : 'Unassigned'}</p>
        <p>
          Supporting Reports: <strong>{complaint.supporting_reports_count ?? 0}</strong>
        </p>
        {complaintLinkPrefix ? (
          <Link
            to={`${complaintLinkPrefix}/${complaint.id}`}
            className="inline-block pt-1 font-medium text-teal-700 underline"
          >
            Open Ticket Details
          </Link>
        ) : null}
      </div>
    </Popup>
  );
}

export function GisHotspotMap({
  complaints,
  clusters,
  wards,
  zones = [],
  departments = [],
  layerMode = 'clusters',
  showWardBoundaries = true,
  showZoneColors = true,
  focusCenter = null,
  focusZoom = 13,
  complaintLinkPrefix = '/admin/complaints',
  onSelectWard,
  heightClassName = 'h-[380px] sm:h-[500px]',
}: GisHotspotMapProps) {
  const wardById = useMemo(() => new Map(wards.map((w) => [w.id, w])), [wards]);
  const deptById = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const zoneColorMap = useMemo(() => {
    const map = new Map<string, string>();
    zones.forEach((z, idx) => {
      map.set(z.id, ZONE_PALETTE[idx % ZONE_PALETTE.length]);
    });
    return map;
  }, [zones]);

  const wardsWithGeoJson = useMemo(() => wards.filter(hasValidBoundaryGeoJson), [wards]);
  const mappedComplaints = useMemo(
    () => complaints.filter(hasValidCoordinates),
    [complaints],
  );
  const missingCoordinatesCount = complaints.length - mappedComplaints.length;

  const resolvedCenter = useMemo<[number, number]>(() => {
    if (focusCenter) return focusCenter;
    if (clusters.length > 0) return [clusters[0].latitude, clusters[0].longitude];
    if (mappedComplaints.length > 0) {
      return [mappedComplaints[0].latitude, mappedComplaints[0].longitude];
    }
    return DEFAULT_FALLBACK_CENTER;
  }, [focusCenter, clusters, mappedComplaints]);

  const wardSummaries = useMemo(() => {
    const map = new Map<string, WardAnalyticsSummary>();
    for (const ward of wardsWithGeoJson) {
      map.set(ward.id, summarizeWardComplaints(ward, complaints));
    }
    return map;
  }, [wardsWithGeoJson, complaints]);

  return (
    <div className="space-y-3">
      {wardsWithGeoJson.length === 0 ? (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
        >
          <strong>Ward Boundaries Unconfigured:</strong> Actual GeoJSON boundary polygons are not
          available for the configured wards. Displaying real database complaint coordinates and
          clusters only.
        </div>
      ) : null}

      <div
        className={`overflow-hidden rounded-xl border border-slate-200 bg-slate-100 ${heightClassName}`}
      >
        <MapContainer
          center={resolvedCenter}
          zoom={focusZoom}
          scrollWheelZoom={true}
          className="h-full w-full"
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <MapFocusUpdater center={resolvedCenter} zoom={focusZoom} />

          {/* Ward & Zone Boundary Polygons */}
          {showWardBoundaries &&
            wardsWithGeoJson.map((ward) => {
              const stats = wardSummaries.get(ward.id) ?? summarizeWardComplaints(ward, complaints);
              const strokeColor = showZoneColors
                ? zoneColorMap.get(ward.zone_id) ?? '#0d9488'
                : '#0d9488';
              const heatFill =
                stats.highComplaints > 0
                  ? '#dc2626'
                  : stats.totalComplaints > 0
                    ? strokeColor
                    : '#14b8a6';

              return (
                <GeoJSON
                  key={`${ward.id}-${stats.totalComplaints}-${showZoneColors}`}
                  data={ward.boundary_geojson as GeoJSON.GeoJsonObject}
                  style={{
                    color: strokeColor,
                    weight: showZoneColors ? 2.5 : 2,
                    fillColor: heatFill,
                    fillOpacity: stats.totalComplaints > 0 ? 0.16 : 0.08,
                  }}
                  eventHandlers={{
                    click: () => {
                      onSelectWard?.(stats);
                    },
                  }}
                >
                  <Popup>
                    <div className="min-w-[180px] space-y-1 text-xs">
                      <p className="font-semibold text-navy-900">
                        {stats.wardNumber} — {stats.wardName}
                      </p>
                      <p className="text-slate-500">{stats.zoneName}</p>
                      <div className="grid grid-cols-2 gap-1 border-t border-slate-100 pt-1.5">
                        <span>Total: <strong>{stats.totalComplaints}</strong></span>
                        <span>Pending: <strong>{stats.pendingComplaints}</strong></span>
                        <span>High: <strong className="text-red-600">{stats.highComplaints}</strong></span>
                        <span>Resolved: <strong className="text-emerald-700">{stats.resolvedComplaints}</strong></span>
                      </div>
                      <p className="pt-0.5 text-slate-700">
                        Top Category: <strong>{stats.topCategory}</strong>
                      </p>
                    </div>
                  </Popup>
                </GeoJSON>
              );
            })}

          {/* Heatmap Overlay Mode */}
          {layerMode === 'heatmap' &&
            clusters.map((cluster) => {
              const heatColor = SEVERITY_COLORS[cluster.dominantSeverity] ?? '#d97706';
              return (
                <Circle
                  key={`heat-outer-${cluster.id}`}
                  center={[cluster.latitude, cluster.longitude]}
                  radius={cluster.radiusMeters}
                  pathOptions={{
                    color: heatColor,
                    weight: 1,
                    opacity: 0.45,
                    fillColor: heatColor,
                    fillOpacity: Math.min(0.45, 0.14 + cluster.intensityScore * 0.03),
                  }}
                >
                  <Popup>
                    <div className="space-y-1 text-xs">
                      <p className="font-semibold text-navy-900">
                        Hotspot Cluster ({cluster.count} incident{cluster.count === 1 ? '' : 's'})
                      </p>
                      <p>Top Category: <strong>{cluster.topCategory}</strong></p>
                      <p>
                        Severity: {cluster.highCount} High / {cluster.mediumCount} Med /{' '}
                        {cluster.lowCount} Low
                      </p>
                      <p>Supporting Reports: <strong>{cluster.supportingReportsCount}</strong></p>
                      <p>Hotspot Intensity: <strong>{cluster.intensityScore}</strong></p>
                    </div>
                  </Popup>
                </Circle>
              );
            })}

          {/* Cluster Markers Mode */}
          {layerMode === 'clusters' &&
            clusters.map((cluster) => {
              if (cluster.count === 1) {
                const c = cluster.complaints[0];
                const ward = c.ward_id ? wardById.get(c.ward_id) : undefined;
                const dept = c.assigned_department_id
                  ? deptById.get(c.assigned_department_id)
                  : undefined;
                const markerColor = SEVERITY_COLORS[c.severity] ?? '#0d9488';

                return (
                  <CircleMarker
                    key={`pt-${c.id}`}
                    center={[c.latitude, c.longitude]}
                    radius={8}
                    pathOptions={{
                      color: '#ffffff',
                      weight: 2,
                      fillColor: markerColor,
                      fillOpacity: 0.92,
                    }}
                  >
                    <ComplaintMarkerPopup
                      complaint={c}
                      ward={ward}
                      department={dept}
                      complaintLinkPrefix={complaintLinkPrefix}
                    />
                  </CircleMarker>
                );
              }

              return (
                <Marker
                  key={cluster.id}
                  position={[cluster.latitude, cluster.longitude]}
                  icon={makeClusterDivIcon(cluster)}
                >
                  <Popup>
                    <div className="min-w-[210px] space-y-1.5 text-xs">
                      <p className="font-semibold text-navy-900">
                        Spatial Cluster ({cluster.count} Complaints)
                      </p>
                      <p>
                        Top Category: <strong>{cluster.topCategory}</strong>
                      </p>
                      <p>
                        Severity: {cluster.highCount} High, {cluster.mediumCount} Medium,{' '}
                        {cluster.lowCount} Low
                      </p>
                      <p>
                        Supporting Reports: <strong>{cluster.supportingReportsCount}</strong>
                      </p>
                      <div className="max-h-28 space-y-1 overflow-y-auto border-t border-slate-100 pt-1">
                        {cluster.complaints.slice(0, 5).map((item) => (
                          <div key={item.id} className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-[11px]">
                              {item.complaint_number}
                            </span>
                            {complaintLinkPrefix ? (
                              <Link
                                to={`${complaintLinkPrefix}/${item.id}`}
                                className="shrink-0 text-teal-700 underline"
                              >
                                Inspect
                              </Link>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  </Popup>
                </Marker>
              );
            })}

          {/* Individual Severity Markers Mode (or inner pins in Heatmap mode) */}
          {(layerMode === 'markers' || layerMode === 'heatmap') &&
            mappedComplaints.map((c) => {
              const ward = c.ward_id ? wardById.get(c.ward_id) : undefined;
              const dept = c.assigned_department_id
                ? deptById.get(c.assigned_department_id)
                : undefined;
              const markerColor = SEVERITY_COLORS[c.severity] ?? '#0d9488';

              return (
                <CircleMarker
                  key={`ind-${c.id}`}
                  center={[c.latitude, c.longitude]}
                  radius={layerMode === 'heatmap' ? 5 : 8}
                  pathOptions={{
                    color: '#ffffff',
                    weight: 1.5,
                    fillColor: markerColor,
                    fillOpacity: 0.9,
                  }}
                >
                  <ComplaintMarkerPopup
                    complaint={c}
                    ward={ward}
                    department={dept}
                    complaintLinkPrefix={complaintLinkPrefix}
                  />
                </CircleMarker>
              );
            })}
        </MapContainer>
      </div>

      {/* Legend & Spatial Telemetry */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-red-600" />
            High Severity
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-amber-600" />
            Medium Severity
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-teal-600" />
            Low Severity
          </span>
        </div>
        <span>
          Mapped: <strong>{mappedComplaints.length}</strong> • Missing Coordinates:{' '}
          <strong>{missingCoordinatesCount}</strong> • Ward Polygons:{' '}
          <strong>{wardsWithGeoJson.length}</strong>
        </span>
      </div>
    </div>
  );
}
