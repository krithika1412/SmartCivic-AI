import { useCallback } from 'react';
import { FilePlus2, MapPin, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { CivicLocationMap } from '@/components/maps/CivicLocationMap';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { complaintService } from '@/services/complaintService';
import { wardService } from '@/services/wardService';

export function CitizenMapPage() {
  const { profile } = useAuth();
  const userId = profile?.id;

  const wardsQuery = useCallback(() => wardService.listWards(), []);
  const complaintsQuery = useCallback(
    () => complaintService.listMyComplaints(userId ?? ''),
    [userId],
  );

  const {
    data: wardsData,
    error: wardsError,
    isLoading: isLoadingWards,
    refetch: refetchWards,
  } = useAsyncQuery(wardsQuery);
  const {
    data: complaintsData,
    isLoading: isLoadingComplaints,
    refetch: refetchComplaints,
  } = useAsyncQuery(complaintsQuery, { enabled: Boolean(userId) });

  const wards = wardsData ?? [];
  const complaints = complaintsData ?? [];
  const mappedCount = complaints.filter(
    (c) => typeof c.latitude === 'number' && typeof c.longitude === 'number',
  ).length;

  const handleRefresh = () => {
    refetchWards();
    refetchComplaints();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Civic Ward Map"
        description="Interactive OpenStreetMap view of municipal ward boundaries and your geocoded complaints."
        badge={<Badge variant="teal">{wards.length} Active Wards</Badge>}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh Map
            </Button>
            <Link to="/citizen/submit">
              <Button variant="accent" size="sm">
                <FilePlus2 className="h-4 w-4" />
                Report Issue
              </Button>
            </Link>
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-teal-600" />
            Municipal Ward Boundaries &amp; Your Mapped Tickets
          </CardTitle>
          <CardDescription>
            Showing {wards.length} ward polygons and {mappedCount} of your complaints with GPS
            coordinates.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoadingWards || isLoadingComplaints ? (
            <LoadingState message="Loading ward boundaries and complaint pins..." />
          ) : wardsError ? (
            <ErrorState message={wardsError} onRetry={handleRefresh} />
          ) : (
            <CivicLocationMap
              wards={wards}
              complaints={complaints}
              zoom={13}
              heightClassName="h-[420px]"
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Municipal Ward Directory</CardTitle>
          <CardDescription>Wards and zones loaded live from Supabase.</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoadingWards ? (
            <LoadingState message="Loading municipal wards..." />
          ) : wardsError ? (
            <ErrorState message={wardsError} onRetry={refetchWards} />
          ) : wards.length === 0 ? (
            <EmptyState
              title="No municipal wards found"
              description="Configure Supabase `wards` records to populate ward boundaries and zone filters."
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {wards.map((ward) => (
                <div key={ward.id} className="rounded-lg border border-slate-200 p-3">
                  <p className="font-mono text-xs font-semibold text-teal-700">
                    {ward.ward_number}
                  </p>
                  <p className="font-medium text-navy-900">{ward.ward_name}</p>
                  <p className="text-xs text-slate-500">
                    Zone: {ward.zones?.zone_name ?? ward.zone_id}
                  </p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
