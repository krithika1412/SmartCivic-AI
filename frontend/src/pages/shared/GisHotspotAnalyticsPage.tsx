import { useCallback, useMemo, useState } from 'react';
import { Flame, Layers, MapPin, RefreshCw, Target } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { GisHotspotMap, type GisMapLayerMode } from '@/components/maps/GisHotspotMap';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import {
  buildCategoryChartData,
  buildSeverityChartData,
  buildSpatialClustersAndHotspots,
  buildWardChartData,
  filterGisComplaints,
  hasValidCoordinates,
  summarizeWardComplaints,
  type GisFilterState,
  type WardAnalyticsSummary,
} from '@/lib/gisHotspot';
import { complaintService } from '@/services/complaintService';
import { routingService } from '@/services/routingService';
import { wardService } from '@/services/wardService';
import type { ComplaintStatus } from '@/types';

const ALL_STATUSES: ComplaintStatus[] = [
  'submitted',
  'triaged',
  'assigned',
  'accepted',
  'in_progress',
  'awaiting_verification',
  'on_hold',
  'escalated',
  'resolved',
  'closed',
  'reopened',
  'rejected',
];

export function GisHotspotAnalyticsPage() {
  const { profile } = useAuth();
  const role = profile?.role ?? 'admin';
  const complaintLinkPrefix =
    role === 'admin'
      ? '/admin/complaints'
      : role === 'department_head'
        ? '/department/complaints'
        : role === 'supervisor'
          ? '/supervisor/complaints'
          : '/officer/queue';

  const [layerMode, setLayerMode] = useState<GisMapLayerMode>('clusters');
  const [showWardBoundaries, setShowWardBoundaries] = useState(true);
  const [showZoneColors, setShowZoneColors] = useState(true);
  const [clusterRadiusMeters, setClusterRadiusMeters] = useState(350);
  const [focusCenter, setFocusCenter] = useState<[number, number] | null>(null);
  const [focusZoom, setFocusZoom] = useState(13);
  const [selectedWardSummary, setSelectedWardSummary] = useState<WardAnalyticsSummary | null>(null);

  const [filters, setFilters] = useState<GisFilterState>({
    category: '',
    severity: '',
    status: '',
    departmentId: '',
    dateFrom: '',
    dateTo: '',
  });

  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(400), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);
  const zonesQuery = useCallback(() => wardService.listZones(), []);
  const deptsQuery = useCallback(() => routingService.listDepartments(), []);

  const {
    data: complaintsData,
    error,
    isLoading,
    refetch,
  } = useAsyncQuery(complaintsQuery);
  const { data: wardsData } = useAsyncQuery(wardsQuery);
  const { data: zonesData } = useAsyncQuery(zonesQuery);
  const { data: deptsData } = useAsyncQuery(deptsQuery);

  const allComplaints = useMemo(() => complaintsData ?? [], [complaintsData]);
  const wards = useMemo(() => wardsData ?? [], [wardsData]);
  const zones = useMemo(() => zonesData ?? [], [zonesData]);
  const departments = useMemo(() => deptsData ?? [], [deptsData]);

  const categoryOptions = useMemo(
    () => Array.from(new Set(allComplaints.map((c) => c.category))).sort(),
    [allComplaints],
  );

  const filteredComplaints = useMemo(
    () => filterGisComplaints(allComplaints, filters),
    [allComplaints, filters],
  );

  const mappedComplaints = useMemo(
    () => filteredComplaints.filter(hasValidCoordinates),
    [filteredComplaints],
  );
  const missingCoordinatesCount = filteredComplaints.length - mappedComplaints.length;

  const hotspots = useMemo(
    () => buildSpatialClustersAndHotspots(filteredComplaints, clusterRadiusMeters),
    [filteredComplaints, clusterRadiusMeters],
  );

  const wardChartData = useMemo(
    () => buildWardChartData(wards, filteredComplaints),
    [wards, filteredComplaints],
  );
  const categoryChartData = useMemo(
    () => buildCategoryChartData(filteredComplaints),
    [filteredComplaints],
  );
  const severityChartData = useMemo(
    () => buildSeverityChartData(filteredComplaints),
    [filteredComplaints],
  );

  const handleInspectWardFromList = (wardId: string) => {
    const ward = wards.find((w) => w.id === wardId);
    if (!ward) return;
    setSelectedWardSummary(summarizeWardComplaints(ward, filteredComplaints));
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="GIS Complaint Map & Hotspot Analytics"
        description="Interactive Leaflet spatial clustering, heatmap density, ward/zone boundary analytics, and hotspot ranking from live database coordinates."
        badge={<Badge variant="teal">Geospatial Intelligence</Badge>}
        actions={
          <Button variant="outline" size="sm" onClick={refetch}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh GIS Data
          </Button>
        }
      />

      {/* Layer Controls & Filters */}
      <Card>
        <CardContent className="space-y-4 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={layerMode === 'clusters' ? 'primary' : 'outline'}
                onClick={() => setLayerMode('clusters')}
              >
                <Layers className="h-3.5 w-3.5" />
                Clustered Markers
              </Button>
              <Button
                type="button"
                size="sm"
                variant={layerMode === 'markers' ? 'primary' : 'outline'}
                onClick={() => setLayerMode('markers')}
              >
                <MapPin className="h-3.5 w-3.5" />
                Individual Markers
              </Button>
              <Button
                type="button"
                size="sm"
                variant={layerMode === 'heatmap' ? 'accent' : 'outline'}
                onClick={() => setLayerMode('heatmap')}
              >
                <Flame className="h-3.5 w-3.5" />
                Complaint Heatmap
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showWardBoundaries}
                  onChange={(e) => setShowWardBoundaries(e.target.checked)}
                />
                Ward Boundaries
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showZoneColors}
                  onChange={(e) => setShowZoneColors(e.target.checked)}
                />
                Zone Grouping Colors
              </label>
              <select
                aria-label="Hotspot cluster radius"
                value={String(clusterRadiusMeters)}
                onChange={(e) => setClusterRadiusMeters(Number(e.target.value))}
                className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs"
              >
                <option value="200">Cluster Radius: 200m</option>
                <option value="350">Cluster Radius: 350m</option>
                <option value="750">Cluster Radius: 750m</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <select
              aria-label="Filter GIS by category"
              value={filters.category}
              onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value }))}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Categories</option>
              {categoryOptions.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter GIS by severity"
              value={filters.severity}
              onChange={(e) => setFilters((f) => ({ ...f, severity: e.target.value }))}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Severities</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Low">Low</option>
            </select>

            <select
              aria-label="Filter GIS by status"
              value={filters.status}
              onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Statuses</option>
              {ALL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st.replace('_', ' ')}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter GIS by department"
              value={filters.departmentId}
              onChange={(e) => setFilters((f) => ({ ...f, departmentId: e.target.value }))}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.department_name}
                </option>
              ))}
            </select>

            <Input
              type="date"
              aria-label="Date from"
              value={filters.dateFrom}
              onChange={(e) => setFilters((f) => ({ ...f, dateFrom: e.target.value }))}
              className="h-9 text-xs"
            />
            <Input
              type="date"
              aria-label="Date to"
              value={filters.dateTo}
              onChange={(e) => setFilters((f) => ({ ...f, dateTo: e.target.value }))}
              className="h-9 text-xs"
            />
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <LoadingState message="Loading spatial complaint clusters and ward polygons..." />
      ) : error ? (
        <ErrorState message={error} onRetry={refetch} />
      ) : (
        <>
          {/* Interactive Map + Ward Inspector + Hotspot Ranking */}
          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Interactive Civic GIS Map</CardTitle>
                <CardDescription>
                  Click any ward polygon or complaint marker for live breakdown.{' '}
                  {missingCoordinatesCount > 0
                    ? `${missingCoordinatesCount} filtered complaint(s) have no GPS coordinates.`
                    : ''}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <GisHotspotMap
                  complaints={filteredComplaints}
                  clusters={hotspots}
                  wards={wards}
                  zones={zones}
                  departments={departments}
                  layerMode={layerMode}
                  showWardBoundaries={showWardBoundaries}
                  showZoneColors={showZoneColors}
                  focusCenter={focusCenter}
                  focusZoom={focusZoom}
                  complaintLinkPrefix={complaintLinkPrefix}
                  onSelectWard={setSelectedWardSummary}
                />
              </CardContent>
            </Card>

            <div className="space-y-6">
              {/* Clicked / Selected Ward Summary Card */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Ward Spatial Inspector</CardTitle>
                  <CardDescription>
                    Click a ward on the map or select a ward below
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <select
                    aria-label="Inspect ward summary"
                    value={selectedWardSummary?.wardId ?? ''}
                    onChange={(e) => handleInspectWardFromList(e.target.value)}
                    className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  >
                    <option value="">Select a ward to inspect...</option>
                    {wards.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.ward_number} — {w.ward_name}
                      </option>
                    ))}
                  </select>

                  {selectedWardSummary ? (
                    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <p className="font-semibold text-navy-900">
                        {selectedWardSummary.wardNumber} — {selectedWardSummary.wardName}
                      </p>
                      <div className="grid grid-cols-2 gap-1.5">
                        <span>
                          Total: <strong>{selectedWardSummary.totalComplaints}</strong>
                        </span>
                        <span>
                          Pending: <strong>{selectedWardSummary.pendingComplaints}</strong>
                        </span>
                        <span>
                          High Priority:{' '}
                          <strong className="text-red-600">
                            {selectedWardSummary.highComplaints}
                          </strong>
                        </span>
                        <span>
                          Resolved:{' '}
                          <strong className="text-emerald-700">
                            {selectedWardSummary.resolvedComplaints}
                          </strong>
                        </span>
                      </div>
                      <p className="text-slate-700">
                        Top Category: <strong>{selectedWardSummary.topCategory}</strong>
                      </p>
                    </div>
                  ) : (
                    <p className="text-slate-500">
                      Click any ward polygon on the map to inspect pending, high-priority, and resolved counts.
                    </p>
                  )}
                </CardContent>
              </Card>

              {/* Top Ranked Hotspots */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Target className="h-4 w-4 text-red-600" />
                    Detected Hotspots ({hotspots.length})
                  </CardTitle>
                  <CardDescription>
                    Ranked by cluster count, severity weight, and citizen supporting reports
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {hotspots.length === 0 ? (
                    <EmptyState
                      title="No mapped hotspots"
                      description="No complaints with valid GPS coordinates match your current filters."
                    />
                  ) : (
                    hotspots.slice(0, 6).map((h, idx) => (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => {
                          setFocusCenter([h.latitude, h.longitude]);
                          setFocusZoom(15);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-slate-200 p-2.5 text-left text-xs transition-colors hover:border-teal-500 hover:bg-teal-50/40"
                      >
                        <div>
                          <p className="font-semibold text-navy-900">
                            #{idx + 1} {h.topCategory}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {h.count} ticket(s) • {h.highCount} High •{' '}
                            {h.supportingReportsCount} supporting
                          </p>
                        </div>
                        <Badge variant={h.dominantSeverity === 'High' ? 'danger' : 'warning'}>
                          Score {h.intensityScore}
                        </Badge>
                      </button>
                    ))
                  )}
                </CardContent>
              </Card>
            </div>
          </div>

          {/* Analytics Charts: Ward, Severity, Category */}
          <div className="grid gap-6 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Ward-wise Complaint Visualization</CardTitle>
              </CardHeader>
              <CardContent className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={wardChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="open" name="Open" fill="#0f766e" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="resolved" name="Resolved" fill="#1e3a5f" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Severity Distribution</CardTitle>
              </CardHeader>
              <CardContent className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={severityChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="total" name="Total" fill="#d97706" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Category Distribution</CardTitle>
              </CardHeader>
              <CardContent className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={categoryChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="total" name="Complaints" fill="#1e3a5f" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
