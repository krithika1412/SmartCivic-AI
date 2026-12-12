import { useCallback, useMemo, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
} from 'lucide-react';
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
import { governanceService } from '@/services/governanceService';
import { officerService, type OfficerComplaintFullDetail } from '@/services/officerService';
import { wardService } from '@/services/wardService';

type VerificationQueueTab = 'pending' | 'verified' | 'reopened' | 'all';

export function SupervisorVerificationQueuePage() {
  const { session, profile } = useAuth();
  const supervisorUserId = profile?.id ?? '';
  const hasActiveScope = Boolean(profile?.officer && profile.officer.is_active);
  const accessToken = session?.access_token ?? '';

  const [activeTab, setActiveTab] = useState<VerificationQueueTab>('pending');
  const [wardFilter, setWardFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [remarksById, setRemarksById] = useState<Record<string, string>>({});
  const [reassignOfficerById, setReassignOfficerById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedDetailById, setExpandedDetailById] = useState<
    Record<string, OfficerComplaintFullDetail>
  >({});
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);

  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(250), []);
  const officersQuery = useCallback(() => governanceService.listScopedOfficers(), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);

  const {
    data: complaintsData,
    error,
    isLoading,
    refetch: refetchComplaints,
  } = useAsyncQuery(complaintsQuery);
  const { data: officersData, refetch: refetchOfficers } = useAsyncQuery(officersQuery);
  const { data: wardsData } = useAsyncQuery(wardsQuery);

  const complaints = useMemo(() => complaintsData ?? [], [complaintsData]);
  const officers = useMemo(() => officersData ?? [], [officersData]);
  const wards = useMemo(() => wardsData ?? [], [wardsData]);

  const fieldOfficers = useMemo(
    () => officers.filter((o) => o.role === 'officer' && o.is_active),
    [officers],
  );
  const officerById = useMemo(() => new Map(officers.map((o) => [o.id, o])), [officers]);
  const wardById = useMemo(() => new Map(wards.map((w) => [w.id, w])), [wards]);

  const counts = useMemo(() => {
    const pending = complaints.filter(
      (c) => c.status === 'awaiting_verification' || c.supervisor_verification_status === 'pending',
    ).length;
    const verified = complaints.filter(
      (c) =>
        c.supervisor_verification_status === 'approved' ||
        c.status === 'resolved' ||
        c.status === 'closed',
    ).length;
    const reopened = complaints.filter(
      (c) => c.status === 'reopened' || c.supervisor_verification_status === 'rejected',
    ).length;
    return { pending, verified, reopened, all: complaints.length };
  }, [complaints]);

  const filteredComplaints = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    return complaints.filter((c) => {
      if (activeTab === 'pending') {
        if (
          c.status !== 'awaiting_verification' &&
          c.supervisor_verification_status !== 'pending'
        ) {
          return false;
        }
      } else if (activeTab === 'verified') {
        if (
          c.supervisor_verification_status !== 'approved' &&
          c.status !== 'resolved' &&
          c.status !== 'closed'
        ) {
          return false;
        }
      } else if (activeTab === 'reopened') {
        if (c.status !== 'reopened' && c.supervisor_verification_status !== 'rejected') {
          return false;
        }
      }

      if (wardFilter && c.ward_id !== wardFilter) {
        return false;
      }

      if (needle) {
        const matches =
          c.complaint_number.toLowerCase().includes(needle) ||
          c.title.toLowerCase().includes(needle) ||
          c.category.toLowerCase().includes(needle);
        if (!matches) return false;
      }

      return true;
    });
  }, [complaints, activeTab, wardFilter, searchQuery]);

  const handleRefresh = () => {
    refetchComplaints();
    refetchOfficers();
  };

  const handleInspectEvidence = async (complaintId: string) => {
    if (expandedDetailById[complaintId]) {
      setExpandedDetailById((prev) => {
        const copy = { ...prev };
        delete copy[complaintId];
        return copy;
      });
      return;
    }

    setLoadingDetailId(complaintId);
    const res = await officerService.getComplaintWorkspace(complaintId);
    setLoadingDetailId(null);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Unable to load resolution evidence.');
      return;
    }
    setExpandedDetailById((prev) => ({ ...prev, [complaintId]: res.data! }));
  };

  const handleDecision = async (
    complaintId: string,
    decision: 'approved' | 'rejected',
  ) => {
    const complaint = complaints.find((c) => c.id === complaintId);
    if (!complaint || !supervisorUserId) return;

    const remarks = remarksById[complaintId]?.trim() ?? '';
    if (decision === 'rejected' && remarks.length < 5) {
      toast.error('Enter mandatory rejection remarks (minimum 5 characters).');
      return;
    }

    const assignedOff = complaint.assigned_officer_id
      ? officerById.get(complaint.assigned_officer_id)
      : undefined;
    const selectedReassignId = reassignOfficerById[complaintId];
    const reassignOfficer = selectedReassignId
      ? fieldOfficers.find((o) => o.id === selectedReassignId) ?? null
      : null;

    setBusyId(complaintId);
    const res = await governanceService.verifyResolutionBySupervisor({
      complaint,
      decision,
      remarks:
        remarks ||
        'Supervisor inspected officer proof images and verified satisfactory site clearance.',
      actorUserId: supervisorUserId,
      assignedOfficerUserId: assignedOff?.user_id ?? null,
      reassignOfficer,
      accessToken,
    });
    setBusyId(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    setRemarksById((prev) => ({ ...prev, [complaintId]: '' }));
    toast.success(
      decision === 'approved'
        ? `Resolution verified for ${complaint.complaint_number}; citizen notified.`
        : `Resolution rejected and ${complaint.complaint_number} returned as reopened.`,
    );
    handleRefresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Supervisor Resolution Verification Queue"
        description="Inspect officer completion summaries and proof photos across your zone before approving resolutions or returning tickets for rework."
        badge={<Badge variant="navy">Zone Verification Gate</Badge>}
        actions={
          <Button variant="outline" size="sm" onClick={handleRefresh}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      />

      {!hasActiveScope ? (
        <Card className="border-amber-300 bg-amber-50">
          <CardContent className="pt-4 text-xs text-amber-950">
            <strong>Supervisor Activation / Zone Scope Required:</strong> Your account does not
            currently have an active zone assignment in <code>officers</code> /{' '}
            <code>supervisor_assignments</code>. Verification approval and rejection controls remain
            disabled until an Admin activates your zone mapping.
          </CardContent>
        </Card>
      ) : null}

      {/* Filter Tabs & Controls */}
      <Card>
        <CardContent className="flex flex-col gap-3 pt-5 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['pending', `Pending Verification (${counts.pending})`],
                ['verified', `Supervisor Verified (${counts.verified})`],
                ['reopened', `Reopened / Rejected (${counts.reopened})`],
                ['all', `All Zone Tickets (${counts.all})`],
              ] as Array<[VerificationQueueTab, string]>
            ).map(([tabKey, label]) => (
              <Button
                key={tabKey}
                type="button"
                variant={activeTab === tabKey ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setActiveTab(tabKey)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                aria-label="Search verification queue"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search SC-2026-... or title"
                className="h-9 rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs"
              />
            </div>
            <select
              aria-label="Filter queue by ward"
              value={wardFilter}
              onChange={(e) => setWardFilter(e.target.value)}
              className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Zone Wards</option>
              {wards.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.ward_number} — {w.ward_name}
                </option>
              ))}
            </select>
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <LoadingState message="Loading zone verification queue..." />
      ) : error ? (
        <ErrorState message={error} onRetry={handleRefresh} />
      ) : filteredComplaints.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck className="h-7 w-7 text-slate-400" />}
          title="No complaints match this verification filter"
          description="Officer resolution submissions in your assigned zone will appear here once field work is marked ready for verification."
        />
      ) : (
        <div className="space-y-4">
          {filteredComplaints.map((c) => {
            const ward = c.ward_id ? wardById.get(c.ward_id) : undefined;
            const assignedOff = c.assigned_officer_id
              ? officerById.get(c.assigned_officer_id)
              : undefined;
            const detail = expandedDetailById[c.id];
            const canVerify = [
              'awaiting_verification',
              'resolved',
              'in_progress',
              'escalated',
            ].includes(c.status);
            const canReject = [
              'awaiting_verification',
              'resolved',
              'closed',
              'escalated',
            ].includes(c.status);
            const compatibleOfficers = fieldOfficers.filter(
              (o) => (!c.zone_id || o.zone_id === c.zone_id) && (!c.ward_id || !o.ward_id || o.ward_id === c.ward_id),
            );

            return (
              <Card key={c.id} className="border-slate-200">
                <CardHeader className="pb-3">
                  <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-teal-700">
                          {c.complaint_number}
                        </span>
                        <ComplaintSeverityBadge severity={c.severity} />
                        <ComplaintStatusBadge status={c.status} />
                        {c.supervisor_verification_status === 'approved' ? (
                          <Badge variant="success">Supervisor Verified</Badge>
                        ) : c.supervisor_verification_status === 'rejected' ? (
                          <Badge variant="danger">Verification Rejected</Badge>
                        ) : null}
                      </div>
                      <CardTitle className="text-base">{c.title}</CardTitle>
                      <CardDescription>
                        {c.category}
                        {c.subcategory ? ` • ${c.subcategory}` : ''} •{' '}
                        {ward ? `${ward.ward_number} (${ward.ward_name})` : 'Manual Ward'} • Officer:{' '}
                        {assignedOff ? `${assignedOff.full_name} (${assignedOff.designation})` : 'Unassigned'}
                      </CardDescription>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={loadingDetailId === c.id}
                        onClick={() => void handleInspectEvidence(c.id)}
                      >
                        <Camera className="h-3.5 w-3.5" />
                        {loadingDetailId === c.id
                          ? 'Loading Proof...'
                          : detail
                            ? 'Hide Evidence'
                            : 'View Evidence & Proof'}
                      </Button>
                      <Link to={`/supervisor/complaints/${c.id}`}>
                        <Button variant="outline" size="sm">
                          <Eye className="h-3.5 w-3.5" />
                          Full Details
                        </Button>
                      </Link>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-3 text-xs">
                  <p className="text-slate-700">
                    <strong>Citizen Description:</strong>{' '}
                    {c.description || 'Submitted via visual evidence.'}
                  </p>
                  {c.work_completion_summary ? (
                    <div className="rounded-lg border border-teal-200 bg-teal-50/40 p-2.5 text-slate-800">
                      <strong>Officer Resolution Remarks:</strong> {c.work_completion_summary}
                    </div>
                  ) : null}
                  {c.supervisor_verification_remarks ? (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-slate-700">
                      <strong>Latest Supervisor Decision Note:</strong>{' '}
                      {c.supervisor_verification_remarks}{' '}
                      {c.supervisor_verified_at
                        ? `(${formatDateTime(c.supervisor_verified_at)})`
                        : ''}
                    </div>
                  ) : null}

                  {detail ? (
                    <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-2">
                      <div>
                        <p className="mb-1.5 font-semibold text-slate-600">
                          Original Citizen Evidence ({detail.citizenPhotos.length})
                        </p>
                        {detail.citizenPhotos.length === 0 ? (
                          <p className="text-slate-400">No citizen photos attached.</p>
                        ) : (
                          <div className="grid grid-cols-2 gap-2">
                            {detail.citizenPhotos.map((p) =>
                              p.signedUrl ? (
                                <img
                                  key={p.id}
                                  src={p.signedUrl}
                                  alt="Original complaint evidence"
                                  className="h-24 w-full rounded object-cover"
                                />
                              ) : null,
                            )}
                          </div>
                        )}
                      </div>
                      <div>
                        <p className="mb-1.5 font-semibold text-slate-600">
                          Officer Resolution Proof ({detail.resolutionPhotos.length})
                        </p>
                        {detail.resolutionPhotos.length === 0 ? (
                          <p className="text-slate-400">No resolution photos uploaded yet.</p>
                        ) : (
                          <div className="grid grid-cols-2 gap-2">
                            {detail.resolutionPhotos.map((p) =>
                              p.signedUrl ? (
                                <img
                                  key={p.id}
                                  src={p.signedUrl}
                                  alt="Officer resolution proof"
                                  className="h-24 w-full rounded object-cover"
                                />
                              ) : null,
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : null}

                  <div className="grid gap-2 border-t border-slate-100 pt-3 lg:grid-cols-3">
                    <input
                      aria-label={`Verification remarks for ${c.id}`}
                      value={remarksById[c.id] ?? ''}
                      onChange={(e) =>
                        setRemarksById((prev) => ({ ...prev, [c.id]: e.target.value }))
                      }
                      placeholder="Verification notes (mandatory if rejecting resolution)..."
                      className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs lg:col-span-2"
                    />
                    <select
                      aria-label={`Reassign officer on reject for ${c.id}`}
                      value={reassignOfficerById[c.id] ?? ''}
                      onChange={(e) =>
                        setReassignOfficerById((prev) => ({ ...prev, [c.id]: e.target.value }))
                      }
                      className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                    >
                      <option value="">Keep current officer if rejected</option>
                      {compatibleOfficers.map((off) => (
                        <option key={off.id} value={off.id}>
                          Reassign to: {off.full_name} ({off.ward_number ?? off.department_code})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="accent"
                      size="sm"
                      disabled={
                        !hasActiveScope ||
                        busyId === c.id ||
                        !canVerify ||
                        c.supervisor_verification_status === 'approved'
                      }
                      onClick={() => void handleDecision(c.id, 'approved')}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approve Resolution
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={!hasActiveScope || busyId === c.id || !canReject}
                      onClick={() => void handleDecision(c.id, 'rejected')}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reject &amp; Reopen
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
