import { useCallback, useMemo, useState } from 'react';
import { MapPin, RefreshCw } from 'lucide-react';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { GisHotspotMap, type GisMapLayerMode } from '@/components/maps/GisHotspotMap';
import { OfficerAccountNotice } from '@/components/officer/OfficerAccountNotice';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { buildSpatialClustersAndHotspots, hasValidCoordinates } from '@/lib/gisHotspot';
import { complaintService } from '@/services/complaintService';
import { routingService } from '@/services/routingService';
import { wardService } from '@/services/wardService';

export function OfficerMapPage() {
  const { profile } = useAuth();
  const hasValidOfficerScope = Boolean(profile?.officer && profile.officer.is_active);

  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(150), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);
  const zonesQuery = useCallback(() => wardService.listZones(), []);
  const deptsQuery = useCallback(() => routingService.listDepartments(), []);

  const {
    data: complaintsData,
    error: complaintsError,
    isLoading: isLoadingComplaints,
    refetch: refetchComplaints,
  } = useAsyncQuery(complaintsQuery, { enabled: hasValidOfficerScope });
  const { data: wardsData } = useAsyncQuery(wardsQuery, { enabled: hasValidOfficerScope });
  const { data: zonesData } = useAsyncQuery(zonesQuery, { enabled: hasValidOfficerScope });
  const { data: deptsData } = useAsyncQuery(deptsQuery, { enabled: hasValidOfficerScope });

  const [severityFilter, setSeverityFilter] = useState('');
  const [layerMode, setLayerMode] = useState<GisMapLayerMode>('clusters');

  const complaints = useMemo(() => {
    const all = complaintsData ?? [];
    return severityFilter ? all.filter((c) => c.severity === severityFilter) : all;
  }, [complaintsData, severityFilter]);
  const wards = useMemo(() => wardsData ?? [], [wardsData]);
  const zones = useMemo(() => zonesData ?? [], [zonesData]);
  const departments = useMemo(() => deptsData ?? [], [deptsData]);

  const clusters = useMemo(
    () => buildSpatialClustersAndHotspots(complaints, 350),
    [complaints],
  );
  const mappedCount = complaints.filter(hasValidCoordinates).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Field Dispatch Map"
        description="Geospatial view of scoped complaints, severity markers, clusters, and municipal ward boundaries."
        actions={
          <>
            <select
              aria-label="Map layer mode"
              value={layerMode}
              onChange={(e) => setLayerMode(e.target.value as GisMapLayerMode)}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-800"
            >
              <option value="clusters">Clusters</option>
              <option value="markers">Markers</option>
              <option value="heatmap">Heatmap</option>
            </select>
            <select
              aria-label="Filter map by severity"
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-800"
            >
              <option value="">All Severities</option>
              <option value="High">High Only</option>
              <option value="Medium">Medium Only</option>
              <option value="Low">Low Only</option>
            </select>
            <Button variant="outline" size="sm" onClick={refetchComplaints}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-teal-600" />
            Assigned Tickets on OpenStreetMap
          </CardTitle>
          <CardDescription>
            Showing {mappedCount} geocoded ticket(s) across {wards.length} municipal ward(s).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!hasValidOfficerScope ? (
            <OfficerAccountNotice profile={profile} />
          ) : isLoadingComplaints ? (
            <LoadingState message="Loading field dispatch map..." />
          ) : complaintsError ? (
            <ErrorState message={complaintsError} onRetry={refetchComplaints} />
          ) : (
            <GisHotspotMap
              complaints={complaints}
              clusters={clusters}
              wards={wards}
              zones={zones}
              departments={departments}
              layerMode={layerMode}
              complaintLinkPrefix="/officer/queue"
              heightClassName="h-[440px]"
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
