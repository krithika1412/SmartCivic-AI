import { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  Eye,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { OfficerAccountNotice, OfficerScopeBanner } from '@/components/officer/OfficerAccountNotice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { formatDateTime } from '@/lib/utils';
import { authService } from '@/services/authService';
import { complaintService } from '@/services/complaintService';
import type { OfficerAvailability } from '@/types';

const CLOSED_STATUSES = new Set(['resolved', 'closed', 'rejected']);
const NEW_STATUSES = new Set(['submitted', 'triaged', 'assigned']);
const PENDING_STATUSES = new Set(['on_hold', 'awaiting_verification', 'reopened']);
const IN_PROGRESS_STATUSES = new Set([
  'accepted',
  'in_progress',
  'escalated',
]);

export function OfficerDashboardPage() {
  const { profile, refreshProfile } = useAuth();
  const officerRecordId = profile?.officer?.id;
  const hasValidOfficerScope = Boolean(profile?.officer && profile.officer.is_active);

  const [availability, setAvailability] = useState<OfficerAvailability>(
    profile?.officer?.availability_status ?? 'available',
  );
  const [isUpdatingAvail, setIsUpdatingAvail] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const query = useCallback(
    () =>
      officerRecordId
        ? complaintService.listAssignedComplaints(officerRecordId)
        : complaintService.listScopedComplaints(50),
    [officerRecordId],
  );
  const { data, error, isLoading, refetch } = useAsyncQuery(query, {
    enabled: hasValidOfficerScope,
  });
  const complaints = useMemo(() => data ?? [], [data]);

  const handleRefresh = () => {
    setNowMs(Date.now());
    refetch();
  };

  const metrics = useMemo(() => {
    const todayKey = new Date(nowMs).toISOString().slice(0, 10);

    let newCount = 0;
    let pendingCount = 0;
    let highPriorityCount = 0;
    let overdueCount = 0;
    let dueTodayCount = 0;
    let inProgressCount = 0;
    let resolvedCount = 0;

    let openLow = 0;
    let openMed = 0;
    let openHigh = 0;

    for (const c of complaints) {
      const isClosed = CLOSED_STATUSES.has(c.status);
      if (NEW_STATUSES.has(c.status)) newCount += 1;
      if (PENDING_STATUSES.has(c.status)) pendingCount += 1;
      if (IN_PROGRESS_STATUSES.has(c.status) || PENDING_STATUSES.has(c.status)) inProgressCount += 1;
      if (c.status === 'resolved' || c.status === 'closed') resolvedCount += 1;

      if (!isClosed) {
        if (c.severity === 'High') {
          highPriorityCount += 1;
          openHigh += 1;
        } else if (c.severity === 'Medium') {
          openMed += 1;
        } else {
          openLow += 1;
        }

        if (c.due_at) {
          const dueMs = new Date(c.due_at).getTime();
          if (!Number.isNaN(dueMs)) {
            if (dueMs < nowMs) overdueCount += 1;
            if (c.due_at.slice(0, 10) === todayKey) dueTodayCount += 1;
          }
        }
      }
    }

    return {
      totalAssigned: complaints.length,
      newCount,
      pendingCount,
      highPriorityCount,
      overdueCount,
      dueTodayCount,
      inProgressCount,
      resolvedCount,
      openLow,
      openMed,
      openHigh,
    };
  }, [complaints, nowMs]);

  const handleAvailabilityChange = async (nextAvail: OfficerAvailability) => {
    if (!profile?.id) return;
    setAvailability(nextAvail);
    setIsUpdatingAvail(true);
    const res = await authService.updateOfficerAvailability(profile.id, nextAvail);
    setIsUpdatingAvail(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    await refreshProfile();
    toast.success(`Availability updated to ${nextAvail.replace('_', ' ')}`);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Officer Dashboard"
        description="Manage assigned civic tickets, SLA deadlines, field inspections, and resolution proof."
        badge={<Badge variant="navy">Field Officer</Badge>}
        actions={
          hasValidOfficerScope ? (
            <>
              <select
                aria-label="Officer availability status"
                value={availability}
                disabled={isUpdatingAvail}
                onChange={(e) => void handleAvailabilityChange(e.target.value as OfficerAvailability)}
                className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium capitalize text-navy-900"
              >
                <option value="available">Available</option>
                <option value="busy">Busy</option>
                <option value="on_leave">On Leave</option>
                <option value="offline">Offline</option>
              </select>
              <Button variant="outline" size="sm" onClick={handleRefresh}>
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </Button>
            </>
          ) : null
        }
      />

      {!hasValidOfficerScope ? (
        <OfficerAccountNotice profile={profile} />
      ) : (
        <>
          {profile ? <OfficerScopeBanner profile={profile} /> : null}

          {/* Operational Metric Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Assigned Complaints</CardDescription>
            <CardTitle className="text-2xl">{isLoading ? '—' : metrics.totalAssigned}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>New (Awaiting Acceptance)</CardDescription>
            <CardTitle className="text-2xl text-navy-800">
              {isLoading ? '—' : metrics.newCount}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Pending (On Hold / Verification)</CardDescription>
            <CardTitle className="text-2xl text-amber-700">
              {isLoading ? '—' : metrics.pendingCount}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>High Priority (Open)</CardDescription>
            <CardTitle className="text-2xl text-red-600">
              {isLoading ? '—' : metrics.highPriorityCount}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Overdue SLA</CardDescription>
            <CardTitle className="flex items-center gap-1.5 text-2xl text-red-700">
              <AlertTriangle className="h-5 w-5" />
              {isLoading ? '—' : metrics.overdueCount}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Due Today</CardDescription>
            <CardTitle className="flex items-center gap-1.5 text-2xl text-amber-700">
              <Clock className="h-5 w-5" />
              {isLoading ? '—' : metrics.dueTodayCount}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>In-Progress / Active</CardDescription>
            <CardTitle className="text-2xl text-teal-700">
              {isLoading ? '—' : metrics.inProgressCount}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Resolved / Closed</CardDescription>
            <CardTitle className="flex items-center gap-1.5 text-2xl text-emerald-700">
              <CheckCircle2 className="h-5 w-5" />
              {isLoading ? '—' : metrics.resolvedCount}
            </CardTitle>
          </CardHeader>
        </Card>

        {/* Workload Summary Card */}
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Open Workload Summary</CardDescription>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <Badge variant="danger">{metrics.openHigh} High</Badge>
              <Badge variant="warning">{metrics.openMed} Medium</Badge>
              <Badge variant="default">{metrics.openLow} Low</Badge>
            </div>
          </CardHeader>
        </Card>
      </div>

      {/* Quick Navigation */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Link to="/officer/queue">
          <Card className="transition-colors hover:border-teal-500">
            <CardHeader>
              <ClipboardList className="mb-1 h-5 w-5 text-teal-600" />
              <CardTitle>Full Assigned Queue</CardTitle>
              <CardDescription>
                Search, filter by ward/category/severity/date, and sort by SLA or priority.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
        <Link to="/officer/map">
          <Card className="transition-colors hover:border-teal-500">
            <CardHeader>
              <MapPin className="mb-1 h-5 w-5 text-navy-700" />
              <CardTitle>Field Dispatch Map</CardTitle>
              <CardDescription>
                Inspect ward boundaries and assigned tickets across OpenStreetMap.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
      </div>

      {/* Priority & Recent Assigned Tickets */}
      <Card>
        <CardHeader>
          <CardTitle>Active Assigned Tickets</CardTitle>
          <CardDescription>
            Open any ticket to accept, start work, upload inspection/resolution photos, or escalate.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading assigned field tickets..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : complaints.length === 0 ? (
            <EmptyState
              title="No assigned complaints"
              description="Complaints assigned to your officer profile or ward scope will appear here."
            />
          ) : (
            <div className="space-y-3">
              {complaints.slice(0, 8).map((item) => {
                const isOverdue =
                  !CLOSED_STATUSES.has(item.status) &&
                  Boolean(item.due_at && new Date(item.due_at).getTime() < nowMs);
                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 p-3.5 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-navy-900">{item.title}</p>
                        {isOverdue ? <Badge variant="danger">Overdue</Badge> : null}
                      </div>
                      <p className="text-xs text-slate-500">
                        {item.complaint_number} • {item.category} • Created{' '}
                        {formatDateTime(item.created_at)}
                        {item.due_at ? ` • SLA Due ${formatDateTime(item.due_at)}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <ComplaintSeverityBadge severity={item.severity} />
                      <ComplaintStatusBadge status={item.status} />
                      <Link to={`/officer/queue/${item.id}`}>
                        <Button variant="outline" size="sm">
                          <Eye className="h-3.5 w-3.5" />
                          Open
                        </Button>
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
        </>
      )}
    </div>
  );
}
