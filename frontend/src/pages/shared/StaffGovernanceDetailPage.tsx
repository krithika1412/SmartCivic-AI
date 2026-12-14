import { useCallback, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Clock,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { RoutingAuditCard } from '@/components/common/RoutingAuditCard';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { CivicLocationMap } from '@/components/maps/CivicLocationMap';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { formatDateTime } from '@/lib/utils';
import { governanceService } from '@/services/governanceService';
import { officerService, type OfficerComplaintFullDetail } from '@/services/officerService';
import { riskService } from '@/services/riskService';
import type { ComplaintSeverity } from '@/types';

/**
 * Shared complaint governance workspace for Department Heads (`/department/complaints/:id`)
 * and Supervisors (`/supervisor/complaints/:id`). All reads & mutations are strictly enforced by Supabase RLS.
 */
export function StaffGovernanceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { session, profile } = useAuth();
  const role = profile?.role;
  const actorUserId = profile?.id ?? '';
  const accessToken = session?.access_token ?? '';
  const backRoute = role === 'supervisor' ? '/supervisor/escalations' : '/department/complaints';

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selectedOfficerId, setSelectedOfficerId] = useState('');
  const [assignReason, setAssignReason] = useState('');
  const [isAssigning, setIsAssigning] = useState(false);

  const [escalationNotes, setEscalationNotes] = useState('');
  const [isEscalating, setIsEscalating] = useState(false);

  const [workReviewNotes, setWorkReviewNotes] = useState('');
  const [isReviewingWork, setIsReviewingWork] = useState(false);

  const [selectedHeadUserId, setSelectedHeadUserId] = useState('');
  const [contactSubject, setContactSubject] = useState('');
  const [contactMessage, setContactMessage] = useState('');
  const [isSendingNotice, setIsSendingNotice] = useState(false);

  const [overrideSeverityVal, setOverrideSeverityVal] = useState<ComplaintSeverity | ''>('');
  const [severityReason, setSeverityReason] = useState('');
  const [isUpdatingSeverity, setIsUpdatingSeverity] = useState(false);

  const workspaceQuery = useCallback(
    () => officerService.getComplaintWorkspace(id ?? ''),
    [id],
  );
  const officersQuery = useCallback(() => governanceService.listScopedOfficers(), []);
  const reassignmentsQuery = useCallback(
    () => governanceService.listReassignmentRequests(id ?? ''),
    [id],
  );

  const {
    data: workspace,
    error: workspaceError,
    isLoading,
    refetch: refetchWorkspace,
  } = useAsyncQuery<OfficerComplaintFullDetail>(workspaceQuery, { enabled: Boolean(id) });
  const { data: officersData, refetch: refetchOfficers } = useAsyncQuery(officersQuery);
  const { data: reassignmentsData, refetch: refetchReassignments } = useAsyncQuery(
    reassignmentsQuery,
    { enabled: Boolean(id) },
  );

  const officers = useMemo(() => officersData ?? [], [officersData]);
  const fieldOfficers = useMemo(
    () => officers.filter((o) => o.role === 'officer' && o.is_active),
    [officers],
  );
  const departmentHeads = useMemo(
    () => officers.filter((o) => o.role === 'department_head' && o.is_active),
    [officers],
  );
  const pendingReassign = useMemo(
    () => (reassignmentsData ?? []).find((r) => r.status === 'pending') ?? null,
    [reassignmentsData],
  );

  const handleRefresh = () => {
    setNowMs(Date.now());
    refetchWorkspace();
    refetchOfficers();
    refetchReassignments();
  };

  if (isLoading) {
    return <LoadingState message="Loading complaint governance workspace..." />;
  }

  if (workspaceError || !workspace) {
    return (
      <div className="space-y-4">
        <Link to={backRoute}>
          <Button variant="outline" size="sm">
            <ArrowLeft className="h-4 w-4" />
            Back
          </Button>
        </Link>
        <ErrorState
          message={workspaceError ?? 'Complaint not found or outside your department/zone scope.'}
          onRetry={handleRefresh}
        />
      </div>
    );
  }

    const {
    complaint,
    department,
    ward,
    zone,
    assignedOfficerLabel,
    history,
    routingAudit,
    citizenPhotos,
    inspectionPhotos,
    resolutionPhotos,
  } = workspace;

  const effectiveOfficerId =
    selectedOfficerId || complaint.assigned_officer_id || fieldOfficers[0]?.id || '';
  const effectiveHeadUserId = selectedHeadUserId || departmentHeads[0]?.user_id || '';
  const effectiveSeverity: ComplaintSeverity = overrideSeverityVal || complaint.severity;
  const canReviewCompletedWork = ['resolved', 'awaiting_verification', 'closed'].includes(
    complaint.status,
  );
  const isSupervisorActor = role === 'supervisor' || role === 'admin';
  const isPendingVerification =
    complaint.status === 'awaiting_verification' ||
    complaint.supervisor_verification_status === 'pending';
  const showSupervisorVerificationControls =
    isSupervisorActor &&
    (isPendingVerification ||
      (['in_progress', 'escalated', 'resolved'].includes(complaint.status) &&
        complaint.supervisor_verification_status !== 'approved'));
  const showPostVerificationCloseReopenControls =
    !showSupervisorVerificationControls &&
    (role === 'department_head' ||
      canReviewCompletedWork ||
      complaint.supervisor_verification_status === 'approved');
  const isOverdue =
    !['resolved', 'closed', 'rejected'].includes(complaint.status) &&
    Boolean(complaint.due_at && new Date(complaint.due_at).getTime() < nowMs);
  const assignedOfficerRecord = fieldOfficers.find((o) => o.id === complaint.assigned_officer_id);

  const handleAssignOfficer = async (event: FormEvent) => {
    event.preventDefault();
    const targetOfficer = fieldOfficers.find((o) => o.id === effectiveOfficerId);
    if (!targetOfficer || !actorUserId) {
      toast.error('Select an active field officer in scope.');
      return;
    }

    setIsAssigning(true);
    const res = await governanceService.assignOrReassignComplaint({
      complaint,
      targetOfficer,
      actorUserId,
      pendingReassignmentId: pendingReassign?.id,
      reason:
        assignReason.trim() ||
        `Assigned by ${role === 'supervisor' ? 'Zone Supervisor' : 'Department Head'}.`,
      accessToken,
    });
    setIsAssigning(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setAssignReason('');
    toast.success(`Complaint assigned to ${targetOfficer.full_name}.`);
    handleRefresh();
  };

  const handleApproveEscalation = async (decision: 'approved' | 'resolved') => {
    if (!actorUserId) return;
    setIsEscalating(true);
    const res = await governanceService.reviewEscalation({
      complaint,
      decision,
      actorUserId,
      supervisorUserId: profile?.officer?.escalation_supervisor_id ?? null,
      notes:
        escalationNotes.trim() ||
        (decision === 'approved'
          ? 'Escalation approved for senior supervision oversight.'
          : 'Escalation resolved after staff review.'),
    });
    setIsEscalating(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setEscalationNotes('');
    toast.success(`Escalation marked "${decision}".`);
    handleRefresh();
  };

  const handleWorkReview = async (decision: 'closed' | 'reopened') => {
    if (!actorUserId) return;
    setIsReviewingWork(true);
    const res = await governanceService.reviewCompletedWork({
      complaint,
      decision,
      actorUserId,
      notes: workReviewNotes,
      assignedOfficerUserId: assignedOfficerRecord?.user_id ?? null,
    });
    setIsReviewingWork(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setWorkReviewNotes('');
    toast.success(
      decision === 'closed'
        ? 'Completed work verified and complaint closed.'
        : 'Complaint reopened and officer notified.',
    );
    handleRefresh();
  };

  const handleSupervisorVerification = async (decision: 'approved' | 'rejected') => {
    if (!actorUserId) return;
    if (decision === 'rejected' && workReviewNotes.trim().length < 5) {
      toast.error('Enter mandatory rejection remarks (minimum 5 characters) before returning the ticket.');
      return;
    }

    setIsReviewingWork(true);
    const res = await governanceService.verifyResolutionBySupervisor({
      complaint,
      decision,
      remarks: workReviewNotes,
      actorUserId,
      assignedOfficerUserId: assignedOfficerRecord?.user_id ?? null,
      accessToken,
    });
    setIsReviewingWork(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    setWorkReviewNotes('');
    toast.success(
      decision === 'approved'
        ? 'Resolution verified by supervisor and citizen notified.'
        : 'Resolution rejected; complaint reopened and officer notified.',
    );
    handleRefresh();
  };

  const handleContactDeptHead = async (event: FormEvent) => {
    event.preventDefault();
    if (!actorUserId || !effectiveHeadUserId) {
      toast.error('Select a department head.');
      return;
    }

    setIsSendingNotice(true);
    const res = await governanceService.contactDepartmentHead({
      senderUserId: actorUserId,
      targetDeptHeadUserId: effectiveHeadUserId,
      subject: contactSubject,
      message: contactMessage,
      complaint,
    });
    setIsSendingNotice(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setContactSubject('');
    setContactMessage('');
    toast.success('Department head notified.');
    handleRefresh();
  };

  const handleSeverityOverride = async (event: FormEvent) => {
    event.preventDefault();
    if (!accessToken || !id) return;
    if (severityReason.trim().length < 5) {
      toast.error('Enter a reason (minimum 5 characters).');
      return;
    }
    setIsUpdatingSeverity(true);
    const res = await riskService.overrideSeverity(
      id,
      effectiveSeverity,
      severityReason.trim(),
      accessToken,
    );
    setIsUpdatingSeverity(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setSeverityReason('');
    toast.success(res.data?.message ?? 'Severity updated.');
    handleRefresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${complaint.complaint_number} — ${complaint.title}`}
        description={`Submitted ${formatDateTime(complaint.created_at)} • ${
          complaint.due_at ? `SLA Deadline: ${formatDateTime(complaint.due_at)}` : 'No SLA'
        }`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <ComplaintSeverityBadge severity={complaint.severity} />
            <ComplaintStatusBadge status={complaint.status} />
            {isOverdue ? <Badge variant="danger">SLA Overdue</Badge> : null}
          </div>
        }
        actions={
          <>
            <Link to={backRoute}>
              <Button variant="outline" size="sm">
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Queue
              </Button>
            </Link>
            <Button variant="outline" size="sm" onClick={handleRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />

      {pendingReassign ? (
        <Card className="border-amber-300 bg-amber-50/40">
          <CardContent className="pt-4 text-xs text-amber-900">
            <strong>Pending Officer Reassignment Request:</strong> {pendingReassign.reason}
          </CardContent>
        </Card>
      ) : null}

      {/* Details & Map */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Complaint &amp; AI Triage Details</CardTitle>
            <CardDescription>{complaint.description}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 rounded-lg border border-slate-100 bg-slate-50/70 p-4 text-sm sm:grid-cols-2">
              <div>
                <p className="text-xs uppercase text-slate-400">Category &amp; Subcategory</p>
                <p className="font-medium text-navy-900">
                  {complaint.category}
                  {complaint.subcategory ? ` / ${complaint.subcategory}` : ''}
                </p>
              </div>
              <div>
                <p className="text-xs uppercase text-slate-400">Risk Score &amp; Routing</p>
                <p className="font-medium text-navy-900">
                  {complaint.risk_score}/100 • {department?.department_name ?? 'Unassigned Dept'}
                </p>
              </div>
              <div>
                <p className="text-xs uppercase text-slate-400">Ward &amp; Zone</p>
                <p className="font-medium text-navy-900">
                  {ward ? `${ward.ward_number} — ${ward.ward_name}` : 'Manual Ward'} •{' '}
                  {zone?.zone_name ?? '—'}
                </p>
              </div>
              <div>
                <p className="text-xs uppercase text-slate-400">Assigned Officer</p>
                <p className="font-medium text-navy-900">
                  {assignedOfficerLabel ?? 'Not assigned yet'}
                </p>
              </div>
            </div>

            {complaint.work_completion_summary ? (
              <div className="rounded-lg border border-teal-200 bg-teal-50/40 p-3 text-xs">
                <p className="font-semibold text-teal-900">Officer Work Completion Summary:</p>
                <p className="mt-1 text-slate-700">{complaint.work_completion_summary}</p>
              </div>
            ) : null}

            {/* Citizen & Officer Proof Photos */}
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <p className="mb-1.5 text-xs font-semibold text-slate-600">
                  Citizen Photos ({citizenPhotos.length})
                </p>
                {citizenPhotos.length === 0 ? (
                  <p className="text-xs text-slate-400">None</p>
                ) : (
                  citizenPhotos.map((p) =>
                    p.signedUrl ? (
                      <img
                        key={p.id}
                        src={p.signedUrl}
                        alt="Citizen evidence"
                        className="mb-2 h-24 w-full rounded object-cover"
                      />
                    ) : null,
                  )
                )}
              </div>
              <div>
                <p className="mb-1.5 text-xs font-semibold text-slate-600">
                  Inspection Photos ({inspectionPhotos.length})
                </p>
                {inspectionPhotos.length === 0 ? (
                  <p className="text-xs text-slate-400">None</p>
                ) : (
                  inspectionPhotos.map((p) =>
                    p.signedUrl ? (
                      <img
                        key={p.id}
                        src={p.signedUrl}
                        alt="Field inspection"
                        className="mb-2 h-24 w-full rounded object-cover"
                      />
                    ) : null,
                  )
                )}
              </div>
              <div>
                <p className="mb-1.5 text-xs font-semibold text-slate-600">
                  Resolution Proof ({resolutionPhotos.length})
                </p>
                {resolutionPhotos.length === 0 ? (
                  <p className="text-xs text-slate-400">None uploaded yet</p>
                ) : (
                  resolutionPhotos.map((p) =>
                    p.signedUrl ? (
                      <img
                        key={p.id}
                        src={p.signedUrl}
                        alt="Resolution proof"
                        className="mb-2 h-24 w-full rounded object-cover"
                      />
                    ) : null,
                  )
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Site Location</CardTitle>
            <CardDescription>{complaint.address || 'No street address'}</CardDescription>
          </CardHeader>
          <CardContent>
            {typeof complaint.latitude === 'number' && typeof complaint.longitude === 'number' ? (
              <CivicLocationMap
                selectedPosition={[complaint.latitude, complaint.longitude]}
                zoom={15}
                heightClassName="h-56"
              />
            ) : (
              <EmptyState title="No GPS Coordinates" description="Submitted manually." />
            )}
          </CardContent>
        </Card>
      </div>

      {/* Automated Routing Audit Trail */}
      <RoutingAuditCard
        complaint={complaint}
        ward={ward}
        zone={zone}
        department={department}
        assignedOfficerLabel={assignedOfficerLabel}
        routingAudit={routingAudit}
      />

      {/* Governance Action Cards */}
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Assign / Reassign Officer */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <UserCheck className="h-4 w-4 text-teal-600" />
              Assign / Reassign Officer
            </CardTitle>
            <CardDescription>
              Allocate an active officer within your database-verified scope.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleAssignOfficer} className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="gov-assign-officer">Target Field Officer</Label>
                <select
                  id="gov-assign-officer"
                  value={effectiveOfficerId}
                  onChange={(e) => setSelectedOfficerId(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  {fieldOfficers.map((off) => (
                    <option key={off.id} value={off.id}>
                      {off.full_name} ({off.availability_status.replace('_', ' ')})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="gov-assign-reason">Assignment Notes</Label>
                <input
                  id="gov-assign-reason"
                  value={assignReason}
                  onChange={(e) => setAssignReason(e.target.value)}
                  placeholder="Allocation reason (e.g., Ward coverage)..."
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  required
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={isAssigning || !effectiveOfficerId}
              >
                <Building2 className="h-3.5 w-3.5" />
                {isAssigning ? 'Assigning...' : 'Assign / Reassign Officer'}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Review Completed Work (Verify & Close / Reopen) */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-4 w-4 text-emerald-700" />
              Review Completed Work
            </CardTitle>
            <CardDescription>
              Verify resolution proof &amp; close ticket, or reopen if resolution is inadequate.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="work-review-notes">Verification / Reopen Remarks</Label>
              <textarea
                id="work-review-notes"
                rows={2}
                value={workReviewNotes}
                onChange={(e) => setWorkReviewNotes(e.target.value)}
                placeholder="Confirm inspection quality or state why resolution is inadequate..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {complaint.supervisor_verification_status === 'approved' ? (
                <Badge variant="success">Supervisor Verified</Badge>
              ) : complaint.supervisor_verification_status === 'rejected' ? (
                <Badge variant="danger">Verification Rejected</Badge>
              ) : complaint.status === 'awaiting_verification' ||
                complaint.supervisor_verification_status === 'pending' ? (
                <Badge variant="warning">Pending Supervisor Verification</Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {showSupervisorVerificationControls ? (
                <>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={
                      isReviewingWork ||
                      !['awaiting_verification', 'resolved', 'in_progress', 'escalated'].includes(
                        complaint.status,
                      ) ||
                      complaint.supervisor_verification_status === 'approved'
                    }
                    onClick={() => void handleSupervisorVerification('approved')}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Approve Resolution
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={isReviewingWork || !canReviewCompletedWork}
                    onClick={() => void handleSupervisorVerification('rejected')}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reject &amp; Reopen
                  </Button>
                </>
              ) : null}
              {showPostVerificationCloseReopenControls ? (
                <>
                  <Button
                    type="button"
                    variant="accent"
                    size="sm"
                    disabled={
                      isReviewingWork ||
                      !['resolved', 'awaiting_verification'].includes(complaint.status)
                    }
                    onClick={() => void handleWorkReview('closed')}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Approve &amp; Close
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={isReviewingWork || !canReviewCompletedWork}
                    onClick={() => void handleWorkReview('reopened')}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reopen Complaint
                  </Button>
                </>
              ) : null}
            </div>
          </CardContent>
        </Card>

        {/* Approve Escalation */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ArrowUpRight className="h-4 w-4 text-red-600" />
              Escalation Approval
            </CardTitle>
            <CardDescription>
              Approve supervisor escalation or mark active escalation resolved.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="escalation-review-notes">Escalation Notes</Label>
              <textarea
                id="escalation-review-notes"
                rows={2}
                value={escalationNotes}
                onChange={(e) => setEscalationNotes(e.target.value)}
                placeholder="Reason for approving escalation or action directive..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={isEscalating}
                onClick={() => void handleApproveEscalation('approved')}
              >
                Approve Escalation
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isEscalating}
                onClick={() => void handleApproveEscalation('resolved')}
              >
                Resolve Escalation
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Contact Department Head (Supervisor) & Severity Override & Timeline */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          {role === 'supervisor' && departmentHeads.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Send className="h-4 w-4 text-navy-700" />
                  Contact Department Head
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleContactDeptHead} className="space-y-2.5">
                  <select
                    aria-label="Select department head"
                    value={effectiveHeadUserId}
                    onChange={(e) => setSelectedHeadUserId(e.target.value)}
                    className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  >
                    {departmentHeads.map((dh) => (
                      <option key={dh.user_id} value={dh.user_id}>
                        {dh.full_name} ({dh.department_name ?? dh.designation})
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Message subject"
                    value={contactSubject}
                    onChange={(e) => setContactSubject(e.target.value)}
                    placeholder="Subject..."
                    className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                    required
                  />
                  <textarea
                    rows={2}
                    aria-label="Message body"
                    value={contactMessage}
                    onChange={(e) => setContactMessage(e.target.value)}
                    placeholder="Coordinator directive for department head..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    required
                  />
                  <Button type="submit" variant="primary" size="sm" disabled={isSendingNotice}>
                    Send Notice
                  </Button>
                </form>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldAlert className="h-4 w-4 text-teal-600" />
                Severity Governance Override
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSeverityOverride} className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Severity override level"
                  value={effectiveSeverity}
                  onChange={(e) => setOverrideSeverityVal(e.target.value as ComplaintSeverity)}
                  className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="Low">Low</option>
                  <option value="Medium">Medium</option>
                  <option value="High">High</option>
                </select>
                <input
                  aria-label="Severity override reason"
                  value={severityReason}
                  onChange={(e) => setSeverityReason(e.target.value)}
                  placeholder="Justification for severity update..."
                  className="h-9 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  required
                />
                <Button type="submit" variant="outline" size="sm" disabled={isUpdatingSeverity}>
                  Update Severity
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Clock className="h-4 w-4 text-teal-600" />
              Audit Timeline
            </CardTitle>
          </CardHeader>
          <CardContent>
            {history.length === 0 ? (
              <EmptyState title="No history entries" description="Audit logs will appear here." />
            ) : (
              <ol className="relative ml-3 space-y-3 border-l-2 border-slate-200 pl-5">
                {history.map((entry) => (
                  <li key={entry.id} className="relative text-xs">
                    <span className="absolute -left-[27px] top-1 h-2.5 w-2.5 rounded-full bg-teal-600" />
                    <div className="flex flex-wrap items-center gap-2">
                      <ComplaintStatusBadge status={entry.new_status} />
                      <span className="text-slate-400">{formatDateTime(entry.created_at)}</span>
                    </div>
                    <p className="mt-1 text-slate-700">{entry.remarks}</p>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
