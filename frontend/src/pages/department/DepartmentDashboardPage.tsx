import { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  CheckCircle2,
  ClipboardList,
  Clock,
  Eye,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import {
  computeComplaintMetrics,
  computeOfficerPerformance,
  groupComplaintsByCategory,
  groupComplaintsBySeverity,
  groupComplaintsByWard,
  isOpenOverdue,
} from '@/lib/governanceMetrics';
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import { governanceService } from '@/services/governanceService';
import { wardService } from '@/services/wardService';

export function DepartmentDashboardPage() {
  const { profile } = useAuth();
  const departmentId = profile?.officer?.department_id;
  const [nowMs, setNowMs] = useState(() => Date.now());

  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(250), []);
  const officersQuery = useCallback(() => governanceService.listScopedOfficers(), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);
  const reassignQuery = useCallback(() => governanceService.listReassignmentRequests(), []);

  const {
    data: complaintsData,
    error: complaintsError,
    isLoading: isLoadingComplaints,
    refetch: refetchComplaints,
  } = useAsyncQuery(complaintsQuery, { enabled: Boolean(departmentId) });
  const { data: officersData, refetch: refetchOfficers } = useAsyncQuery(officersQuery, {
    enabled: Boolean(departmentId),
  });
  const { data: wardsData } = useAsyncQuery(wardsQuery, { enabled: Boolean(departmentId) });
  const { data: reassignData, refetch: refetchReassign } = useAsyncQuery(reassignQuery, {
    enabled: Boolean(departmentId),
  });

  const complaints = useMemo(() => complaintsData ?? [], [complaintsData]);
  const officers = useMemo(() => officersData ?? [], [officersData]);
  const wards = useMemo(() => wardsData ?? [], [wardsData]);
  const pendingReassignCount = useMemo(
    () => (reassignData ?? []).filter((r) => r.status === 'pending').length,
    [reassignData],
  );

  const handleRefresh = () => {
    setNowMs(Date.now());
    refetchComplaints();
    refetchOfficers();
    refetchReassign();
  };

  const summary = useMemo(() => computeComplaintMetrics(complaints, nowMs), [complaints, nowMs]);
  const byCategory = useMemo(
    () => groupComplaintsByCategory(complaints, nowMs),
    [complaints, nowMs],
  );
  const bySeverity = useMemo(
    () => groupComplaintsBySeverity(complaints, nowMs),
    [complaints, nowMs],
  );
  const byWard = useMemo(
    () => groupComplaintsByWard(complaints, wards, nowMs),
    [complaints, wards, nowMs],
  );
  const officerPerformance = useMemo(
    () => computeOfficerPerformance(complaints, officers, nowMs),
    [complaints, officers, nowMs],
  );

  const fieldOfficers = useMemo(
    () => officers.filter((o) => o.role === 'officer' && o.is_active),
    [officers],
  );
  const availableOfficersCount = fieldOfficers.filter(
    (o) => o.availability_status === 'available',
  ).length;

  const priorityActionItems = useMemo(
    () =>
      complaints
        .filter(
          (c) =>
            isOpenOverdue(c, nowMs) ||
            c.reassignment_requested ||
            c.status === 'awaiting_verification' ||
            c.status === 'resolved' ||
            (c.severity === 'High' && !['closed', 'rejected'].includes(c.status)),
        )
        .slice(0, 8),
    [complaints, nowMs],
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Department Dashboard"
        description="Oversee department complaints, ward distribution, officer workload, completed work verification, and SLA compliance."
        badge={<Badge variant="teal">Department Head</Badge>}
        actions={
          <>
            <Link to="/department/complaints">
              <Button variant="primary" size="sm">
                <ClipboardList className="h-3.5 w-3.5" />
                Department Queue
              </Button>
            </Link>
            <Link to="/department/analytics">
              <Button variant="outline" size="sm">
                <BarChart3 className="h-3.5 w-3.5" />
                Analytics
              </Button>
            </Link>
            <Button variant="outline" size="sm" onClick={handleRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />

      {!departmentId ? (
        <EmptyState
          icon={<Building2 className="h-6 w-6 text-navy-700" />}
          title="No Department Linked in Officers Table"
          description="Assign an active `officers` record with `department_id` in Supabase to view scoped department complaints."
        />
      ) : isLoadingComplaints ? (
        <LoadingState message="Loading department overview and officer performance..." />
      ) : complaintsError ? (
        <ErrorState message={complaintsError} onRetry={handleRefresh} />
      ) : (
        <>
          {/* Department KPI Overview */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Total Department Complaints</CardDescription>
                <CardTitle className="text-2xl">{summary.total}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Pending Assignment / Action</CardDescription>
                <CardTitle className="text-2xl text-navy-800">{summary.pending}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>High Priority (Open)</CardDescription>
                <CardTitle className="text-2xl text-red-600">{summary.highPriorityOpen}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Overdue Complaints</CardDescription>
                <CardTitle className="flex items-center gap-1.5 text-2xl text-red-700">
                  <AlertTriangle className="h-5 w-5" />
                  {summary.overdueOpen}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>SLA Compliance</CardDescription>
                <CardTitle className="flex items-center gap-1.5 text-2xl text-emerald-700">
                  <ShieldCheck className="h-5 w-5" />
                  {summary.slaComplianceRate}%
                </CardTitle>
                <p className="text-xs text-slate-500">
                  {summary.slaViolationsTotal} SLA breach(es) across {summary.slaEvaluatedCount} tracked
                </p>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Department Workload</CardDescription>
                <CardTitle className="flex items-center gap-1.5 text-2xl text-teal-700">
                  <Users className="h-5 w-5" />
                  {summary.inProgress + summary.pending} open
                </CardTitle>
                <p className="text-xs text-slate-500">
                  {availableOfficersCount}/{fieldOfficers.length} officers available
                </p>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Completed Work to Review</CardDescription>
                <CardTitle className="flex items-center gap-1.5 text-2xl text-navy-900">
                  <CheckCircle2 className="h-5 w-5 text-teal-600" />
                  {summary.awaitingReview}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Pending Reassignments / Escalated</CardDescription>
                <CardTitle className="flex items-center gap-1.5 text-2xl text-amber-700">
                  <Clock className="h-5 w-5" />
                  {pendingReassignCount} / {summary.escalated}
                </CardTitle>
              </CardHeader>
            </Card>
          </div>

          {/* Category, Severity & Ward Breakdown */}
          <div className="grid gap-6 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Complaints by Category</CardTitle>
                <CardDescription>Open vs total volume per category</CardDescription>
              </CardHeader>
              <CardContent>
                {byCategory.length === 0 ? (
                  <p className="text-xs text-slate-500">No complaints recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {byCategory.map((bucket) => (
                      <div
                        key={bucket.key}
                        className="flex items-center justify-between rounded border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                      >
                        <span className="font-medium text-navy-900">{bucket.label}</span>
                        <span className="text-slate-600">
                          {bucket.open} open / {bucket.total} total
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Complaints by Severity</CardTitle>
                <CardDescription>Risk severity tiers &amp; SLA breaches</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {bySeverity.map((bucket) => (
                  <div
                    key={bucket.key}
                    className="flex items-center justify-between rounded border border-slate-100 bg-slate-50/70 px-3 py-2.5 text-xs"
                  >
                    <ComplaintSeverityBadge severity={bucket.label as 'Low' | 'Medium' | 'High'} />
                    <div className="text-right text-slate-700">
                      <span className="font-semibold text-navy-900">{bucket.total}</span> total •{' '}
                      {bucket.open} open
                      {bucket.overdue > 0 ? (
                        <span className="ml-1 font-medium text-red-600">
                          ({bucket.overdue} overdue)
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Ward-wise Complaints</CardTitle>
                <CardDescription>Geographic workload across wards</CardDescription>
              </CardHeader>
              <CardContent>
                {byWard.length === 0 ? (
                  <p className="text-xs text-slate-500">No ward complaints yet.</p>
                ) : (
                  <div className="space-y-2">
                    {byWard.map((bucket) => (
                      <div
                        key={bucket.key}
                        className="flex items-center justify-between rounded border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                      >
                        <span className="font-medium text-navy-900">{bucket.label}</span>
                        <div className="flex items-center gap-1.5">
                          <Badge variant="default">{bucket.open} open</Badge>
                          {bucket.overdue > 0 ? (
                            <Badge variant="danger">{bucket.overdue} overdue</Badge>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Officer Performance Monitoring Table */}
          <Card>
            <CardHeader>
              <CardTitle>Officer Performance &amp; Workload</CardTitle>
              <CardDescription>
                Real-time assignment load, resolution count, and SLA compliance across department officers.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {officerPerformance.length === 0 ? (
                <EmptyState
                  title="No active field officers found"
                  description="Active field officers assigned to your department will appear here."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-3 font-medium">Officer</th>
                        <th className="py-2 pr-3 font-medium">Ward / Scope</th>
                        <th className="py-2 pr-3 font-medium">Availability</th>
                        <th className="py-2 pr-3 font-medium">Assigned</th>
                        <th className="py-2 pr-3 font-medium">Open</th>
                        <th className="py-2 pr-3 font-medium">Resolved</th>
                        <th className="py-2 pr-3 font-medium">Overdue</th>
                        <th className="py-2 font-medium">SLA Compliance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {officerPerformance.map((row) => (
                        <tr key={row.officerId}>
                          <td className="py-2.5 pr-3 font-medium text-navy-900">
                            {row.fullName}
                            <div className="text-[11px] font-normal text-slate-500">
                              {row.designation}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 text-slate-600">{row.wardLabel}</td>
                          <td className="py-2.5 pr-3">
                            <Badge
                              variant={row.availabilityStatus === 'available' ? 'success' : 'warning'}
                            >
                              {row.availabilityStatus.replace('_', ' ')}
                            </Badge>
                          </td>
                          <td className="py-2.5 pr-3">{row.totalAssigned}</td>
                          <td className="py-2.5 pr-3 font-medium">{row.openCount}</td>
                          <td className="py-2.5 pr-3 text-emerald-700">{row.resolvedCount}</td>
                          <td className="py-2.5 pr-3 text-red-600">{row.overdueOpen}</td>
                          <td className="py-2.5 font-semibold text-navy-900">
                            {row.slaComplianceRate}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Actionable Department Tickets */}
          <Card>
            <CardHeader>
              <CardTitle>Priority, Overdue &amp; Work-Review Queue</CardTitle>
              <CardDescription>
                Review completed work (verify &amp; close or reopen), approve escalations, or reassign officers.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {priorityActionItems.length === 0 ? (
                <EmptyState
                  title="No urgent actions pending"
                  description="High priority, overdue, reassignment requests, and completed tickets awaiting verification will surface here."
                />
              ) : (
                <div className="space-y-3">
                  {priorityActionItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 p-3.5 sm:flex-row sm:items-center"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-navy-900">{item.title}</p>
                          {isOpenOverdue(item, nowMs) ? (
                            <Badge variant="danger">Overdue</Badge>
                          ) : null}
                          {item.reassignment_requested ? (
                            <Badge variant="warning">Reassignment Requested</Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-slate-500">
                          {item.complaint_number} • {item.category} • Created{' '}
                          {formatDateTime(item.created_at)}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <ComplaintSeverityBadge severity={item.severity} />
                        <ComplaintStatusBadge status={item.status} />
                        <Link to={`/department/complaints/${item.id}`}>
                          <Button variant="outline" size="sm">
                            <Eye className="h-3.5 w-3.5" />
                            Review &amp; Manage
                          </Button>
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
