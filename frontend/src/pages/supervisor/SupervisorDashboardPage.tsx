import { useCallback, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Eye,
  MapPin,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import {
  CLOSED_STATUSES,
  computeComplaintMetrics,
  computeOfficerPerformance,
  groupComplaintsByWard,
  groupComplaintsByZone,
  isOpenOverdue,
  isSlaViolated,
} from '@/lib/governanceMetrics';
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import { governanceService } from '@/services/governanceService';
import { wardService } from '@/services/wardService';

export function SupervisorDashboardPage() {
  const { profile } = useAuth();
  const supervisorUserId = profile?.id ?? '';
  const hasOfficerScope = Boolean(profile?.officer);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [selectedHeadUserId, setSelectedHeadUserId] = useState('');
  const [contactSubject, setContactSubject] = useState('');
  const [contactMessage, setContactMessage] = useState('');
  const [isSendingNotice, setIsSendingNotice] = useState(false);

  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(250), []);
  const officersQuery = useCallback(() => governanceService.listScopedOfficers(), []);
  const escalationsQuery = useCallback(() => governanceService.listEscalationsInScope(), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);
  const zonesQuery = useCallback(() => wardService.listZones(), []);
  const scopeQuery = useCallback(
    () => governanceService.listSupervisorScopeLabels(supervisorUserId),
    [supervisorUserId],
  );

  const {
    data: complaintsData,
    error: complaintsError,
    isLoading: isLoadingComplaints,
    refetch: refetchComplaints,
  } = useAsyncQuery(complaintsQuery);
  const { data: officersData, refetch: refetchOfficers } = useAsyncQuery(officersQuery);
  const { data: escalationsData, refetch: refetchEscalations } = useAsyncQuery(escalationsQuery);
  const { data: wardsData } = useAsyncQuery(wardsQuery);
  const { data: zonesData } = useAsyncQuery(zonesQuery);
  const { data: scopeLabelsData } = useAsyncQuery(scopeQuery, {
    enabled: Boolean(supervisorUserId),
  });

  const complaints = useMemo(() => complaintsData ?? [], [complaintsData]);
  const officers = useMemo(() => officersData ?? [], [officersData]);
  const escalations = useMemo(() => escalationsData ?? [], [escalationsData]);
  const wards = useMemo(() => wardsData ?? [], [wardsData]);
  const zones = useMemo(() => zonesData ?? [], [zonesData]);
  const scopeLabels = useMemo(() => scopeLabelsData ?? [], [scopeLabelsData]);

  const handleRefresh = () => {
    setNowMs(Date.now());
    refetchComplaints();
    refetchOfficers();
    refetchEscalations();
  };

  const summary = useMemo(() => computeComplaintMetrics(complaints, nowMs), [complaints, nowMs]);
  const byZone = useMemo(() => groupComplaintsByZone(complaints, zones, nowMs), [complaints, zones, nowMs]);
  const byWard = useMemo(() => groupComplaintsByWard(complaints, wards, nowMs), [complaints, wards, nowMs]);
  const officerAvailability = useMemo(
    () => computeOfficerPerformance(complaints, officers, nowMs),
    [complaints, officers, nowMs],
  );
  const departmentHeads = useMemo(
    () => officers.filter((o) => o.role === 'department_head' && o.is_active),
    [officers],
  );

  const effectiveHeadUserId = selectedHeadUserId || departmentHeads[0]?.user_id || '';

  const highRiskQueue = useMemo(
    () =>
      complaints
        .filter((c) => !CLOSED_STATUSES.has(c.status) && (c.severity === 'High' || c.risk_score >= 70))
        .sort((a, b) => (b.risk_score ?? 0) - (a.risk_score ?? 0))
        .slice(0, 6),
    [complaints],
  );

  const slaViolationTickets = useMemo(
    () => complaints.filter((c) => isSlaViolated(c, nowMs)).slice(0, 6),
    [complaints, nowMs],
  );

  const pendingVerificationTickets = useMemo(
    () =>
      complaints
        .filter(
          (c) =>
            c.status === 'awaiting_verification' ||
            c.supervisor_verification_status === 'pending',
        )
        .slice(0, 6),
    [complaints],
  );

  const pendingEscalationApprovals = useMemo(
    () => escalations.filter((e) => (e.status ?? 'pending') === 'pending').length,
    [escalations],
  );

  const handleContactDeptHead = async (event: FormEvent) => {
    event.preventDefault();
    if (!supervisorUserId || !effectiveHeadUserId) {
      toast.error('Select a department head within your supervision scope.');
      return;
    }

    setIsSendingNotice(true);
    const res = await governanceService.contactDepartmentHead({
      senderUserId: supervisorUserId,
      targetDeptHeadUserId: effectiveHeadUserId,
      subject: contactSubject,
      message: contactMessage,
    });
    setIsSendingNotice(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    setContactSubject('');
    setContactMessage('');
    toast.success('Coordination notice delivered to department head.');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Supervisor Console"
        description="Monitor configured zones/wards/departments, high-risk incidents, escalations, local officer availability, and SLA violations."
        badge={<Badge variant="navy">Zone Supervisor</Badge>}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            <Link to="/supervisor/verifications">
              <Button variant="primary" size="sm">
                <ShieldCheck className="h-4 w-4" />
                Pending Verifications ({pendingVerificationTickets.length})
              </Button>
            </Link>
            <Link to="/supervisor/escalations">
              <Button variant="accent" size="sm">
                <AlertTriangle className="h-4 w-4" />
                Escalations &amp; Approvals ({pendingEscalationApprovals})
              </Button>
            </Link>
          </>
        }
      />

      {/* Configured Supervision Scope Banner */}
      <Card className="border-navy-200 bg-navy-50/40">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-navy-700" />
            <span className="font-semibold text-navy-900">Verified Supervision Scope:</span>
            {scopeLabels.length > 0 ? (
              scopeLabels.map((sc) => (
                <Badge key={sc.id} variant="teal">
                  {[sc.zoneLabel, sc.wardLabel, sc.departmentLabel ?? 'All Departments in Zone']
                    .filter(Boolean)
                    .join(' • ')}
                </Badge>
              ))
            ) : hasOfficerScope ? (
              <Badge variant="teal">
                {profile?.officer?.department_id
                  ? `Assigned Zone & Department (${profile?.officer?.designation})`
                  : `Zone-Wide • All Departments (${profile?.officer?.designation})`}
              </Badge>
            ) : (
              <Badge variant="warning">
                No zone/ward assignment linked in database — only directly escalated complaints visible
              </Badge>
            )}
          </div>
          <span className="text-slate-500">Enforced strictly via PostgreSQL RLS policies</span>
        </CardContent>
      </Card>

      {isLoadingComplaints ? (
        <LoadingState message="Loading supervised zone overview..." />
      ) : complaintsError ? (
        <ErrorState message={complaintsError} onRetry={handleRefresh} />
      ) : (
        <>
          {/* KPI Metrics */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Total in Scope</CardDescription>
                <CardTitle className="text-2xl">{summary.total}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>High-Risk Monitoring (Open)</CardDescription>
                <CardTitle className="flex items-center gap-1.5 text-2xl text-red-600">
                  <ShieldAlert className="h-5 w-5" />
                  {summary.highRiskOpen}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Escalated / Pending Review</CardDescription>
                <CardTitle className="text-2xl text-amber-700">
                  {summary.escalated} / {pendingEscalationApprovals}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>SLA Violations / Overdue</CardDescription>
                <CardTitle className="text-2xl text-red-700">
                  {summary.slaViolationsTotal} ({summary.overdueOpen} open)
                </CardTitle>
                <p className="text-xs text-slate-500">
                  Compliance: {summary.slaComplianceRate}%
                </p>
              </CardHeader>
            </Card>
          </div>

          {/* Zone-wise & Ward-wise Workload */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <MapPin className="h-4 w-4 text-teal-600" />
                  Zone-wise Complaint Overview
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {byZone.length === 0 ? (
                  <p className="text-xs text-slate-500">No zone complaints recorded yet.</p>
                ) : (
                  byZone.map((z) => (
                    <div
                      key={z.key}
                      className="flex items-center justify-between rounded border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-navy-900">{z.label}</span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="default">{z.open} open</Badge>
                        {z.highPriority > 0 ? (
                          <Badge variant="warning">{z.highPriority} high</Badge>
                        ) : null}
                        {z.slaViolations > 0 ? (
                          <Badge variant="danger">{z.slaViolations} SLA breach</Badge>
                        ) : null}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Ward-wise Workload</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {byWard.length === 0 ? (
                  <p className="text-xs text-slate-500">No ward complaints in scope.</p>
                ) : (
                  byWard.map((w) => (
                    <div
                      key={w.key}
                      className="flex items-center justify-between rounded border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-navy-900">{w.label}</span>
                      <div className="flex items-center gap-1.5">
                        <span>{w.total} total</span>
                        <Badge variant="default">{w.open} open</Badge>
                        {w.overdue > 0 ? <Badge variant="danger">{w.overdue} overdue</Badge> : null}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          {/* Local Officer Availability & Contact Department Heads */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="h-4 w-4 text-teal-600" />
                  Local Officer Availability &amp; Load
                </CardTitle>
                <CardDescription>Real-time field staffing inside your authorized scope</CardDescription>
              </CardHeader>
              <CardContent>
                {officerAvailability.length === 0 ? (
                  <p className="text-xs text-slate-500">No active field officers found in scope.</p>
                ) : (
                  <div className="space-y-2">
                    {officerAvailability.map((off) => (
                      <div
                        key={off.officerId}
                        className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-xs"
                      >
                        <div>
                          <p className="font-medium text-navy-900">{off.fullName}</p>
                          <p className="text-[11px] text-slate-500">
                            {off.designation} • {off.wardLabel}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-slate-600">{off.openCount} open</span>
                          <Badge
                            variant={off.availabilityStatus === 'available' ? 'success' : 'warning'}
                          >
                            {off.availabilityStatus.replace('_', ' ')}
                          </Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Send className="h-4 w-4 text-navy-700" />
                  Contact Department Heads
                </CardTitle>
                <CardDescription>
                  Dispatch priority coordination alerts to scoped department heads via Supabase notifications.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {departmentHeads.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No active department head accounts linked to your scope.
                  </p>
                ) : (
                  <form onSubmit={handleContactDeptHead} className="space-y-3">
                    <div className="space-y-1">
                      <Label htmlFor="dept-head-select">Department Head</Label>
                      <select
                        id="dept-head-select"
                        value={effectiveHeadUserId}
                        onChange={(e) => setSelectedHeadUserId(e.target.value)}
                        className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                      >
                        {departmentHeads.map((dh) => (
                          <option key={dh.user_id} value={dh.user_id}>
                            {dh.full_name} — {dh.department_name ?? dh.designation}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="supervisor-subject">Subject</Label>
                      <input
                        id="supervisor-subject"
                        value={contactSubject}
                        onChange={(e) => setContactSubject(e.target.value)}
                        placeholder="SLA breach intervention / crew reallocation..."
                        className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        required
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="supervisor-message">Directive / Message</Label>
                      <textarea
                        id="supervisor-message"
                        rows={2}
                        value={contactMessage}
                        onChange={(e) => setContactMessage(e.target.value)}
                        placeholder="Requesting immediate field crew dispatch for overdue zone tickets..."
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        required
                      />
                    </div>
                    <Button type="submit" variant="primary" size="sm" disabled={isSendingNotice}>
                      <Send className="h-3.5 w-3.5" />
                      {isSendingNotice ? 'Sending...' : 'Send Notice to Department Head'}
                    </Button>
                  </form>
                )}
              </CardContent>
            </Card>
          </div>

          {/* High-Risk & SLA Violations Monitoring */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">High-Risk Complaint Monitoring</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {highRiskQueue.length === 0 ? (
                  <p className="text-xs text-slate-500">No open high-risk complaints.</p>
                ) : (
                  highRiskQueue.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between gap-2 rounded border border-slate-200 p-3 text-xs"
                    >
                      <div>
                        <p className="font-medium text-navy-900">{c.title}</p>
                        <p className="text-slate-500">
                          {c.complaint_number} • Risk {c.risk_score}/100 • {c.category}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <ComplaintSeverityBadge severity={c.severity} />
                        <Link to={`/supervisor/complaints/${c.id}`}>
                          <Button variant="outline" size="sm">
                            <Eye className="h-3.5 w-3.5" />
                            Inspect
                          </Button>
                        </Link>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Overdue &amp; SLA Violations</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {slaViolationTickets.length === 0 ? (
                  <p className="text-xs text-slate-500">No SLA violations detected in scope.</p>
                ) : (
                  slaViolationTickets.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between gap-2 rounded border border-red-200 bg-red-50/30 p-3 text-xs"
                    >
                      <div>
                        <p className="font-medium text-navy-900">{c.title}</p>
                        <p className="text-slate-500">
                          {c.complaint_number} • Due {c.due_at ? formatDateTime(c.due_at) : '—'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {isOpenOverdue(c, nowMs) ? (
                          <Badge variant="danger">Overdue</Badge>
                        ) : (
                          <Badge variant="warning">Late Resolution</Badge>
                        )}
                        <ComplaintStatusBadge status={c.status} />
                        <Link to={`/supervisor/complaints/${c.id}`}>
                          <Button variant="outline" size="sm">
                            <Eye className="h-3.5 w-3.5" />
                            Review
                          </Button>
                        </Link>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          {/* Pending Supervisor Resolution Verifications */}
          <Card className="border-teal-200">
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">
                  Pending Resolution Verifications ({pendingVerificationTickets.length})
                </CardTitle>
                <CardDescription>
                  Officer-completed work awaiting supervisor inspection before citizen release.
                </CardDescription>
              </div>
              <Link to="/supervisor/verifications">
                <Button variant="outline" size="sm">
                  Open Verification Queue
                </Button>
              </Link>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {pendingVerificationTickets.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No officer completions are currently awaiting verification in your zone.
                </p>
              ) : (
                pendingVerificationTickets.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-teal-200 bg-teal-50/30 p-3 text-xs"
                  >
                    <div>
                      <p className="font-medium text-navy-900">{c.title}</p>
                      <p className="text-slate-500">
                        {c.complaint_number} • {c.category} •{' '}
                        {c.work_completion_summary || 'Resolution proof ready for review'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <ComplaintStatusBadge status={c.status} />
                      <Link to={`/supervisor/complaints/${c.id}`}>
                        <Button variant="primary" size="sm">
                          <Eye className="h-3.5 w-3.5" />
                          Inspect &amp; Verify
                        </Button>
                      </Link>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
