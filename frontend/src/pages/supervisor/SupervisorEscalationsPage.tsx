import { useCallback, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, RefreshCw, RotateCcw, UserCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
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
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import {
  governanceService,
  type DisputedResolutionItem,
  type EscalationQueueItem,
} from '@/services/governanceService';

export function SupervisorEscalationsPage() {
  const { session, profile } = useAuth();
  const supervisorUserId = profile?.id ?? '';
  const accessToken = session?.access_token ?? '';

  const [notesByEscalation, setNotesByEscalation] = useState<Record<string, string>>({});
  const [officerByEscalation, setOfficerByEscalation] = useState<Record<string, string>>({});
  const [disputeNotesById, setDisputeNotesById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const escalationsQuery = useCallback(() => governanceService.listEscalationsInScope(), []);
  const officersQuery = useCallback(() => governanceService.listScopedOfficers(), []);
  const reassignQuery = useCallback(() => governanceService.listReassignmentRequests(), []);
  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(200), []);
  const disputesQuery = useCallback(
    () =>
      governanceService.listDisputedResolutions
        ? governanceService.listDisputedResolutions()
        : Promise.resolve({ data: [], error: null }),
    [],
  );

  const {
    data: escalationsData,
    error,
    isLoading,
    refetch: refetchEsc,
  } = useAsyncQuery(escalationsQuery);
  const { data: officersData, refetch: refetchOff } = useAsyncQuery(officersQuery);
  const { data: reassignData, refetch: refetchReassign } = useAsyncQuery(reassignQuery);
  const { data: complaintsData, refetch: refetchComplaints } = useAsyncQuery(complaintsQuery);
  const { data: disputesData, refetch: refetchDisputes } = useAsyncQuery(disputesQuery);

  const escalations = useMemo(() => escalationsData ?? [], [escalationsData]);
  const disputes = useMemo(() => disputesData ?? [], [disputesData]);
  const fieldOfficers = useMemo(
    () => (officersData ?? []).filter((o) => o.role === 'officer' && o.is_active),
    [officersData],
  );
  const officerMap = useMemo(() => new Map(fieldOfficers.map((o) => [o.id, o])), [fieldOfficers]);
  const complaintMap = useMemo(
    () => new Map((complaintsData ?? []).map((c) => [c.id, c])),
    [complaintsData],
  );
  const pendingReassignments = useMemo(
    () => (reassignData ?? []).filter((r) => r.status === 'pending'),
    [reassignData],
  );

  const handleRefresh = () => {
    refetchEsc();
    refetchOff();
    refetchReassign();
    refetchComplaints();
    refetchDisputes();
  };

  const handleDisputeDecision = async (
    item: DisputedResolutionItem,
    decision: 'confirmed_reopen' | 'closed_after_review',
  ) => {
    if (!item.complaint || !supervisorUserId) {
      toast.error('Disputed complaint is outside active supervision scope.');
      return;
    }
    const notes =
      disputeNotesById[item.id]?.trim() ||
      (decision === 'confirmed_reopen'
        ? 'Supervisor confirmed citizen dispute; complaint remains reopened for department rework.'
        : 'Supervisor verified repair evidence and closed disputed ticket.');

    setBusyId(item.id);
    const res = await governanceService.reviewDisputedResolution({
      feedbackId: item.id,
      complaint: item.complaint,
      decision,
      notes,
      actorUserId: supervisorUserId,
      accessToken,
    });
    setBusyId(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`Disputed resolution marked "${decision.replace(/_/g, ' ')}".`);
    handleRefresh();
  };

  const handleEscalationDecision = async (
    esc: EscalationQueueItem,
    decision: 'approved' | 'resolved' | 'rejected',
  ) => {
    if (!esc.complaint || !supervisorUserId) {
      toast.error('Escalated complaint is outside active access scope.');
      return;
    }
    const notes =
      notesByEscalation[esc.id]?.trim() ||
      (decision === 'approved'
        ? 'Escalation approved by supervisor for priority resolution.'
        : decision === 'resolved'
          ? 'Escalation reviewed and cleared by supervisor.'
          : 'Escalation returned to standard department workflow.');

    setBusyId(esc.id);
    const res = await governanceService.reviewEscalation({
      complaint: esc.complaint,
      escalationId: esc.id,
      decision,
      actorUserId: supervisorUserId,
      notes,
    });
    setBusyId(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`Escalation marked "${decision}".`);
    handleRefresh();
  };

  const handleReassignFromQueue = async (
    recordId: string,
    complaintId: string,
    targetOfficerId: string,
    pendingReassignmentId?: string,
  ) => {
    const complaint = complaintMap.get(complaintId);
    const targetOfficer = officerMap.get(targetOfficerId);
    if (!complaint || !targetOfficer || !supervisorUserId) {
      toast.error('Select a valid officer within your authorized supervision scope.');
      return;
    }

    setBusyId(recordId);
    const res = await governanceService.assignOrReassignComplaint({
      complaint,
      targetOfficer,
      actorUserId: supervisorUserId,
      pendingReassignmentId,
      reason: 'Reassigned by Zone Supervisor under escalation/workflow authority.',
      accessToken,
    });
    setBusyId(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`Reassigned ${complaint.complaint_number} to ${targetOfficer.full_name}.`);
    handleRefresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Escalations & Workflow Approvals"
        description="Review escalated complaints, approve or resolve escalation actions, and process scoped officer reassignments."
        actions={
          <Button variant="outline" size="sm" onClick={handleRefresh}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      />

      {/* Pending Officer Reassignment Approvals */}
      {pendingReassignments.length > 0 ? (
        <Card className="border-amber-200 bg-amber-50/30">
          <CardHeader>
            <CardTitle className="text-base">
              Pending Reassignment Approvals ({pendingReassignments.length})
            </CardTitle>
            <CardDescription>
              Approve officer reassignment requests and allocate a replacement field officer.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {pendingReassignments.map((req) => {
              const comp = complaintMap.get(req.complaint_id);
              const selectedOfficerId = officerByEscalation[req.id] ?? '';
              return (
                <div
                  key={req.id}
                  className="flex flex-col justify-between gap-3 rounded-lg border border-amber-200 bg-white p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="text-xs">
                    <p className="font-semibold text-navy-900">
                      {comp ? `${comp.complaint_number} — ${comp.title}` : req.complaint_id}
                    </p>
                    <p className="mt-0.5 text-slate-600">Reason: {req.reason}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Select officer for reassignment ${req.id}`}
                      value={selectedOfficerId}
                      onChange={(e) =>
                        setOfficerByEscalation((prev) => ({ ...prev, [req.id]: e.target.value }))
                      }
                      className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                    >
                      <option value="">Select officer...</option>
                      {fieldOfficers.map((off) => (
                        <option key={off.id} value={off.id}>
                          {off.full_name} ({off.ward_number ?? off.department_code})
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={busyId === req.id || !selectedOfficerId}
                      onClick={() =>
                        void handleReassignFromQueue(req.id, req.complaint_id, selectedOfficerId, req.id)
                      }
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      Approve &amp; Reassign
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      {/* Escalations List */}
      <Card>
        <CardHeader>
          <CardTitle>Escalated Tickets Queue</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading escalations..." />
          ) : error ? (
            <ErrorState message={error} onRetry={handleRefresh} />
          ) : escalations.length === 0 ? (
            <EmptyState
              icon={<AlertTriangle className="h-6 w-6 text-slate-400" />}
              title="No escalations recorded"
              description="Escalated complaints assigned to your supervision scope will appear here."
            />
          ) : (
            <div className="space-y-4">
              {escalations.map((esc) => {
                const escStatus = esc.status ?? 'pending';
                const reassignOfficerId = officerByEscalation[esc.id] ?? '';
                return (
                  <div key={esc.id} className="space-y-3 rounded-lg border border-slate-200 p-4">
                    <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="danger">Level {esc.escalation_level}</Badge>
                          <Badge
                            variant={
                              escStatus === 'approved' || escStatus === 'resolved'
                                ? 'success'
                                : 'warning'
                            }
                          >
                            {escStatus}
                          </Badge>
                          {esc.complaint ? (
                            <>
                              <span className="font-mono text-xs font-semibold text-teal-700">
                                {esc.complaint.complaint_number}
                              </span>
                              <ComplaintSeverityBadge severity={esc.complaint.severity} />
                              <ComplaintStatusBadge status={esc.complaint.status} />
                            </>
                          ) : null}
                        </div>
                        <p className="mt-1.5 text-sm font-semibold text-navy-900">
                          {esc.complaint?.title ?? esc.complaint_id}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-700">Escalation Reason: {esc.reason}</p>
                        {esc.review_notes ? (
                          <p className="mt-0.5 text-xs text-teal-800">
                            Review Notes: {esc.review_notes}
                          </p>
                        ) : null}
                        <p className="mt-0.5 text-xs text-slate-400">
                          Logged {formatDateTime(esc.created_at)}
                        </p>
                      </div>

                      {esc.complaint ? (
                        <Link to={`/supervisor/complaints/${esc.complaint.id}`}>
                          <Button variant="outline" size="sm">
                            <Eye className="h-3.5 w-3.5" />
                            Inspect Full Ticket
                          </Button>
                        </Link>
                      ) : null}
                    </div>

                    <div className="grid gap-2 border-t border-slate-100 pt-3 sm:grid-cols-2">
                      <input
                        aria-label={`Review notes for escalation ${esc.id}`}
                        value={notesByEscalation[esc.id] ?? ''}
                        onChange={(e) =>
                          setNotesByEscalation((prev) => ({ ...prev, [esc.id]: e.target.value }))
                        }
                        placeholder="Supervisor review notes (for approve/resolve)..."
                        className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs"
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={busyId === esc.id || escStatus === 'approved'}
                          onClick={() => void handleEscalationDecision(esc, 'approved')}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve Escalation
                        </Button>
                        <Button
                          type="button"
                          variant="accent"
                          size="sm"
                          disabled={busyId === esc.id || escStatus === 'resolved'}
                          onClick={() => void handleEscalationDecision(esc, 'resolved')}
                        >
                          Resolve Escalation
                        </Button>
                      </div>
                    </div>

                    {esc.complaint ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Reassign officer for escalation ${esc.id}`}
                          value={reassignOfficerId}
                          onChange={(e) =>
                            setOfficerByEscalation((prev) => ({
                              ...prev,
                              [esc.id]: e.target.value,
                            }))
                          }
                          className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                        >
                          <option value="">Reassign to officer in scope...</option>
                          {fieldOfficers.map((off) => (
                            <option key={off.id} value={off.id}>
                              {off.full_name} ({off.ward_number ?? off.zone_name})
                            </option>
                          ))}
                        </select>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busyId === esc.id || !reassignOfficerId}
                          onClick={() =>
                            void handleReassignFromQueue(esc.id, esc.complaint!.id, reassignOfficerId)
                          }
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          Reassign Officer
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Citizen Disputed Resolutions Review */}
      {disputes.length > 0 ? (
        <Card className="border-red-200">
          <CardHeader>
            <CardTitle>Disputed Resolutions &amp; Citizen Feedback Reviews ({disputes.length})</CardTitle>
            <CardDescription>
              Review complaints marked &quot;Issue not resolved&quot; or &quot;Issue partially resolved&quot; by citizens.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {disputes.map((d) => (
              <div key={d.id} className="space-y-3 rounded-lg border border-slate-200 p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={d.verification_outcome === 'not_resolved' ? 'danger' : 'warning'}>
                      {(d.verification_outcome ?? 'not_resolved').replace(/_/g, ' ')}
                    </Badge>
                    <Badge variant="default">Rating {d.rating}/5</Badge>
                    <Badge variant="navy">
                      {(d.supervisor_review_status ?? 'pending_review').replace(/_/g, ' ')}
                    </Badge>
                    {d.complaint ? (
                      <span className="font-mono font-semibold text-teal-700">
                        {d.complaint.complaint_number}
                      </span>
                    ) : null}
                  </div>
                  {d.complaint ? (
                    <Link to={`/supervisor/complaints/${d.complaint.id}`}>
                      <Button variant="outline" size="sm">
                        <Eye className="h-3.5 w-3.5" />
                        Inspect Ticket
                      </Button>
                    </Link>
                  ) : null}
                </div>

                <p className="text-sm font-semibold text-navy-900">
                  {d.complaint?.title ?? d.complaint_id}
                </p>
                {d.feedback_text ? (
                  <p className="text-slate-700">Citizen Comment: {d.feedback_text}</p>
                ) : null}

                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    aria-label={`Dispute review notes for ${d.id}`}
                    value={disputeNotesById[d.id] ?? ''}
                    onChange={(e) =>
                      setDisputeNotesById((prev) => ({ ...prev, [d.id]: e.target.value }))
                    }
                    placeholder="Supervisor adjudication notes..."
                    className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={busyId === d.id}
                      onClick={() => void handleDisputeDecision(d, 'confirmed_reopen')}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Confirm Reopen
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busyId === d.id}
                      onClick={() => void handleDisputeDecision(d, 'closed_after_review')}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Close After Review
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
