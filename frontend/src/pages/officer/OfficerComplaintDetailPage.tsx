import { useCallback, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Camera,
  CheckCircle2,
  Clock,
  GitMerge,
  History,
  MapPin,
  MessageSquarePlus,
  Play,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  Users,
  XCircle,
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
import { OfficerAccountNotice } from '@/components/officer/OfficerAccountNotice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { formatDateTime } from '@/lib/utils';
import { getAllowedNextStatuses } from '@/lib/workflow';
import {
  duplicateService,
  type OfficerDuplicateOverview,
} from '@/services/duplicateService';
import {
  officerService,
  type OfficerComplaintFullDetail,
} from '@/services/officerService';
import { riskService } from '@/services/riskService';
import type { ComplaintSeverity, ComplaintStatus } from '@/types';

export function OfficerComplaintDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { session, profile } = useAuth();
  const accessToken = session?.access_token ?? '';
  const officerUserId = profile?.id ?? '';
  const hasValidOfficerScope = Boolean(profile?.officer && profile.officer.is_active);

  const workspaceQuery = useCallback(
    () => officerService.getComplaintWorkspace(id ?? ''),
    [id],
  );
  const {
    data: workspace,
    error: workspaceError,
    isLoading: isLoadingWorkspace,
    refetch: refetchWorkspace,
  } = useAsyncQuery<OfficerComplaintFullDetail>(workspaceQuery, {
    enabled: Boolean(id && hasValidOfficerScope),
  });

  const dupQuery = useCallback(
    () => duplicateService.getOfficerDuplicateOverview(id ?? '', accessToken),
    [id, accessToken],
  );
  const {
    data: dupData,
    isLoading: isLoadingDup,
    refetch: refetchDup,
  } = useAsyncQuery<OfficerDuplicateOverview>(dupQuery, {
    enabled: Boolean(id && accessToken && hasValidOfficerScope),
  });

  // Action states
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selectedNextStatus, setSelectedNextStatus] = useState<ComplaintStatus | ''>('');
  const [statusRemarks, setStatusRemarks] = useState('');
  const [isTransitioning, setIsTransitioning] = useState(false);

  const [progressRemark, setProgressRemark] = useState('');
  const [isAddingRemark, setIsAddingRemark] = useState(false);

  const [infoQuestion, setInfoQuestion] = useState('');
  const [isRequestingInfo, setIsRequestingInfo] = useState(false);

  const [completionSummary, setCompletionSummary] = useState<string | null>(null);
  const [isUploadingInspection, setIsUploadingInspection] = useState(false);
  const [isUploadingResolution, setIsUploadingResolution] = useState(false);

  const [reassignmentReason, setReassignmentReason] = useState('');
  const [isRequestingReassign, setIsRequestingReassign] = useState(false);

  const [escalationReason, setEscalationReason] = useState('');
  const [isEscalating, setIsEscalating] = useState(false);

  const [newSeverity, setNewSeverity] = useState<ComplaintSeverity | ''>('');
  const [severityReason, setSeverityReason] = useState('');
  const [isUpdatingSeverity, setIsUpdatingSeverity] = useState(false);

  const [isSubmittingMerge, setIsSubmittingMerge] = useState(false);

  const handleRefresh = () => {
    setNowMs(Date.now());
    setSelectedNextStatus('');
    refetchWorkspace();
    refetchDup();
  };

  const allowedForComplaint = workspace?.complaint
    ? getAllowedNextStatuses(workspace.complaint.status, 'officer')
    : [];
  const effectiveNextStatus: ComplaintStatus | '' =
    selectedNextStatus && allowedForComplaint.includes(selectedNextStatus)
      ? selectedNextStatus
      : (allowedForComplaint[0] ?? '');
  const effectiveCompletionSummary =
    completionSummary ?? workspace?.complaint.work_completion_summary ?? '';
  const effectiveNewSeverity: ComplaintSeverity =
    newSeverity || workspace?.complaint.severity || 'Medium';

  const runQuickTransition = async (nextStatus: ComplaintStatus, remarks: string) => {
    if (!workspace || !officerUserId) return;
    setIsTransitioning(true);
    const res = await officerService.transitionStatus({
      complaint: workspace.complaint,
      nextStatus,
      officerUserId,
      remarks,
      completionSummary: effectiveCompletionSummary,
      requireResolutionProof: workspace.department?.require_resolution_proof ?? true,
      resolutionPhotoCount: workspace.resolutionPhotos.length,
    });
    setIsTransitioning(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`Complaint moved to "${nextStatus.replace('_', ' ')}"`);
    handleRefresh();
  };

  const handleStatusChangeForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!effectiveNextStatus) return;
    await runQuickTransition(effectiveNextStatus, statusRemarks);
    setStatusRemarks('');
  };

  const handleAddProgressRemark = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspace || !officerUserId) return;
    setIsAddingRemark(true);
    const res = await officerService.addProgressRemark(
      workspace.complaint,
      officerUserId,
      progressRemark,
    );
    setIsAddingRemark(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setProgressRemark('');
    toast.success('Progress remark logged & citizen notified.');
    handleRefresh();
  };

  const handleRequestAdditionalInfo = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspace || !officerUserId) return;
    setIsRequestingInfo(true);
    const res = await officerService.requestAdditionalInfo({
      complaint: workspace.complaint,
      actorUserId: officerUserId,
      question: infoQuestion,
      holdComplaint: true,
    });
    setIsRequestingInfo(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setInfoQuestion('');
    toast.success('Additional information requested from citizen.');
    handleRefresh();
  };

  const handlePhotoUpload = async (
    event: ChangeEvent<HTMLInputElement>,
    purpose: 'officer_inspection' | 'officer_resolution',
  ) => {
    const files = Array.from(event.target.files ?? []);
    if (!files.length || !workspace || !officerUserId) return;

    if (purpose === 'officer_inspection') setIsUploadingInspection(true);
    else setIsUploadingResolution(true);

    let uploaded = 0;
    for (const file of files) {
      const res = await officerService.uploadOfficerPhoto(
        officerUserId,
        workspace.complaint.id,
        file,
        purpose,
      );
      if (res.error) {
        toast.error(`Failed to upload ${file.name}: ${res.error}`);
      } else {
        uploaded += 1;
      }
    }

    if (purpose === 'officer_inspection') setIsUploadingInspection(false);
    else setIsUploadingResolution(false);

    if (uploaded > 0) {
      toast.success(`Uploaded ${uploaded} ${purpose === 'officer_inspection' ? 'inspection' : 'resolution'} photo(s).`);
      handleRefresh();
    }
    event.target.value = '';
  };

  const handleSubmitForVerification = async (event: FormEvent) => {
    event.preventDefault();
    await runQuickTransition('awaiting_verification', effectiveCompletionSummary);
  };

  const handleRequestReassignment = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspace || !officerUserId) return;
    setIsRequestingReassign(true);
    const res = await officerService.requestReassignment(
      workspace.complaint,
      officerUserId,
      reassignmentReason,
    );
    setIsRequestingReassign(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setReassignmentReason('');
    toast.success('Reassignment request submitted to department head.');
    handleRefresh();
  };

  const handleEscalate = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspace || !officerUserId) return;
    setIsEscalating(true);
    const res = await officerService.escalateComplaint({
      complaint: workspace.complaint,
      officerUserId,
      supervisorUserId: profile?.officer?.escalation_supervisor_id ?? null,
      reason: escalationReason,
    });
    setIsEscalating(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    setEscalationReason('');
    toast.success('Complaint escalated to supervisor.');
    handleRefresh();
  };

  const handleSeverityOverride = async (event: FormEvent) => {
    event.preventDefault();
    if (!id || !accessToken) return;
    if (severityReason.trim().length < 5) {
      toast.error('Enter a justification (minimum 5 characters).');
      return;
    }

    setIsUpdatingSeverity(true);
    const res = await riskService.overrideSeverity(
      id,
      effectiveNewSeverity,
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

  const handleMergeDecision = async (action: 'confirm' | 'dismiss') => {
    if (!id || !accessToken) return;
    setIsSubmittingMerge(true);
    const res = await duplicateService.submitMergeDecision(
      id,
      {
        action,
        primary_complaint_id:
          (dupData?.primary_complaint?.id as string | undefined) ?? undefined,
      },
      accessToken,
    );
    setIsSubmittingMerge(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(res.data?.message ?? 'Merge decision recorded.');
    handleRefresh();
  };

  if (!hasValidOfficerScope) {
    return (
      <div className="space-y-4">
        <Link to="/officer">
          <Button variant="outline" size="sm">
            <ArrowLeft className="h-4 w-4" />
            Back to Dashboard
          </Button>
        </Link>
        <OfficerAccountNotice profile={profile} />
      </div>
    );
  }

  if (isLoadingWorkspace) {
    return <LoadingState message="Loading officer resolution workspace..." />;
  }

  if (workspaceError || !workspace) {
    return (
      <div className="space-y-4">
        <Link to="/officer/queue">
          <Button variant="outline" size="sm">
            <ArrowLeft className="h-4 w-4" />
            Back to Queue
          </Button>
        </Link>
        <ErrorState message={workspaceError ?? 'Complaint not found.'} onRetry={handleRefresh} />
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

  const allowedNextStatuses = getAllowedNextStatuses(complaint.status, 'officer');
  const canAccept = ['submitted', 'triaged', 'assigned', 'reopened'].includes(complaint.status);
  const canStartWork = ['accepted', 'assigned', 'on_hold', 'reopened'].includes(complaint.status);
  const requireProof = department?.require_resolution_proof ?? true;
  const riskReason =
    (complaint.risk_assessment?.reason as string | undefined) ||
    'Hybrid multi-factor risk evaluation recorded during triage.';
  const isOverdue =
    !['resolved', 'closed', 'rejected'].includes(complaint.status) &&
    Boolean(complaint.due_at && new Date(complaint.due_at).getTime() < nowMs);

  const primaryObj = dupData?.primary_complaint;
  const primaryNumber =
    (primaryObj?.complaint_number as string | undefined) ?? complaint.complaint_number;
  const supportingCount =
    dupData?.supporting_reports_count ?? complaint.supporting_reports_count ?? 0;
  const dupConfidence = dupData?.duplicate_confidence ?? complaint.duplicate_confidence ?? null;
  const dupReviewStatus =
    dupData?.duplicate_review_status ?? complaint.duplicate_review_status ?? 'none';

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${complaint.complaint_number} — ${complaint.title}`}
        description={`Submitted ${formatDateTime(complaint.created_at)} • ${
          complaint.due_at ? `SLA Deadline: ${formatDateTime(complaint.due_at)}` : 'No SLA set'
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
            <Link to="/officer/queue">
              <Button variant="outline" size="sm">
                <ArrowLeft className="h-3.5 w-3.5" />
                Queue
              </Button>
            </Link>
            <Button variant="outline" size="sm" onClick={handleRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />

      {/* Quick Officer Workflow Action Bar */}
      <Card className="border-teal-200 bg-teal-50/30">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-5">
          <div className="flex flex-wrap items-center gap-2">
            {canAccept ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={isTransitioning}
                onClick={() =>
                  void runQuickTransition('accepted', 'Officer accepted ticket for field action.')
                }
              >
                <UserCheck className="h-4 w-4" />
                Accept Complaint
              </Button>
            ) : null}
            {canStartWork ? (
              <Button
                type="button"
                variant="accent"
                size="sm"
                disabled={isTransitioning}
                onClick={() =>
                  void runQuickTransition('in_progress', 'Field inspection and repair started.')
                }
              >
                <Play className="h-4 w-4" />
                Start Work
              </Button>
            ) : null}
            {complaint.reassignment_requested ? (
              <Badge variant="warning">Reassignment Requested</Badge>
            ) : null}
          </div>
          <span className="text-xs text-slate-600">
            Assigned Officer: <strong>{assignedOfficerLabel || 'Unassigned / Scope Pool'}</strong>
          </span>
        </CardContent>
      </Card>

      {/* Core Details, AI Risk, Routing & Map */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Complaint &amp; AI Triage Details</CardTitle>
            <CardDescription>
              AI Category: <strong>{complaint.category}</strong>
              {complaint.subcategory ? ` • Subcategory: ${complaint.subcategory}` : ''}
              {` • AI Severity: ${complaint.ai_severity ?? complaint.severity}`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <p className="whitespace-pre-line text-slate-800">
              {complaint.description || 'Submitted via visual evidence without text description.'}
            </p>

            <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2">
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Assigned Department</p>
                <p className="mt-1 flex items-center gap-1.5 font-semibold text-navy-900">
                  <Building2 className="h-4 w-4 text-teal-600" />
                  {department
                    ? `${department.department_name} (${department.department_code})`
                    : 'Unassigned'}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Location, Ward &amp; Zone</p>
                <p className="mt-1 flex items-center gap-1.5 text-slate-800">
                  <MapPin className="h-4 w-4 text-teal-600" />
                  {complaint.address || 'No street address'}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {ward ? `${ward.ward_number} — ${ward.ward_name}` : 'Unassigned Ward'}
                  {zone ? ` (${zone.zone_name})` : ''}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">
                  Risk Score &amp; Explanation
                </p>
                <p className="mt-1 font-semibold text-navy-900">
                  {complaint.risk_score}/100 ({complaint.severity})
                </p>
                <p className="mt-0.5 text-xs text-slate-600">{riskReason}</p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Routing Explanation</p>
                <p className="mt-1 text-xs text-slate-600">
                  {complaint.routing_explanation || 'Standard department/ward routing.'}
                </p>
              </div>
            </div>

            {/* Citizen Evidence Photos */}
            <div>
              <p className="mb-2 text-xs font-medium uppercase text-slate-400">
                Citizen Uploaded Photos ({citizenPhotos.length})
              </p>
              {citizenPhotos.length === 0 ? (
                <p className="text-xs text-slate-500">No citizen photos attached.</p>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {citizenPhotos.map((img) => (
                    <div
                      key={img.id}
                      className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                    >
                      {img.signedUrl ? (
                        <img
                          src={img.signedUrl}
                          alt="Citizen evidence"
                          className="h-28 w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-28 items-center justify-center text-xs text-slate-500">
                          Stored photo
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Map & Coordinates */}
        <Card>
          <CardHeader>
            <CardTitle>Map &amp; Coordinates</CardTitle>
            <CardDescription>
              {typeof complaint.latitude === 'number' && typeof complaint.longitude === 'number'
                ? `${complaint.latitude.toFixed(5)}, ${complaint.longitude.toFixed(5)}`
                : 'No GPS pin provided'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {typeof complaint.latitude === 'number' && typeof complaint.longitude === 'number' ? (
              <CivicLocationMap
                selectedPosition={[complaint.latitude, complaint.longitude]}
                zoom={15}
                heightClassName="h-64"
              />
            ) : (
              <EmptyState
                icon={<MapPin className="h-6 w-6 text-slate-400" />}
                title="No GPS Pin"
                description="Citizen submitted manual ward/address details."
              />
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

      {/* Officer Inspection & Resolution Photos + Mark Resolved */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Camera className="h-4 w-4 text-teal-600" />
              Field Inspection &amp; Resolution Proof Photos
            </CardTitle>
            <CardDescription>
              {requireProof
                ? 'Department policy requires at least 1 resolution photo and completion summary before resolving.'
                : 'Upload field inspection and post-repair photos to Supabase Storage.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <p className="text-xs font-semibold text-navy-900">
                  Inspection Photos ({inspectionPhotos.length})
                </p>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50">
                  <Camera className="h-3.5 w-3.5" />
                  {isUploadingInspection ? 'Uploading...' : 'Upload Inspection Photo'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    aria-label="Upload inspection photos"
                    className="hidden"
                    disabled={isUploadingInspection}
                    onChange={(e) => void handlePhotoUpload(e, 'officer_inspection')}
                  />
                </label>
                {inspectionPhotos.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {inspectionPhotos.map((p) =>
                      p.signedUrl ? (
                        <img
                          key={p.id}
                          src={p.signedUrl}
                          alt="Inspection"
                          className="h-20 w-full rounded object-cover"
                        />
                      ) : null,
                    )}
                  </div>
                ) : null}
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <p className="text-xs font-semibold text-navy-900">
                  Resolution Proof Photos ({resolutionPhotos.length})
                </p>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100">
                  <Camera className="h-3.5 w-3.5" />
                  {isUploadingResolution ? 'Uploading...' : 'Upload Resolution Proof'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    aria-label="Upload resolution photos"
                    className="hidden"
                    disabled={isUploadingResolution}
                    onChange={(e) => void handlePhotoUpload(e, 'officer_resolution')}
                  />
                </label>
                {resolutionPhotos.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {resolutionPhotos.map((p) =>
                      p.signedUrl ? (
                        <img
                          key={p.id}
                          src={p.signedUrl}
                          alt="Resolution proof"
                          className="h-20 w-full rounded object-cover"
                        />
                      ) : null,
                    )}
                  </div>
                ) : null}
              </div>
            </div>

            <form
              onSubmit={handleSubmitForVerification}
              className="space-y-3 border-t border-slate-100 pt-4"
            >
              <div className="space-y-1.5">
                <Label htmlFor="completion-summary">Work Completion Description</Label>
                <textarea
                  id="completion-summary"
                  rows={3}
                  value={effectiveCompletionSummary}
                  onChange={(e) => setCompletionSummary(e.target.value)}
                  placeholder="Describe repairs completed, materials used, and site verification..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  required
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={
                    isTransitioning || !allowedNextStatuses.includes('awaiting_verification')
                  }
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Submit for Supervisor Verification
                </Button>
              </div>
              <p className="text-xs text-slate-500">
                Completed field work moves to Pending Supervisor Verification until approved by the
                Zone Supervisor.
              </p>
            </form>
          </CardContent>
        </Card>

        {/* Validated Status Change & Progress Remarks */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MessageSquarePlus className="h-4 w-4 text-teal-600" />
              Status Transition &amp; Progress Remarks
            </CardTitle>
            <CardDescription>
              All status updates follow the validated workflow, record audit history, and notify
              the citizen.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <form onSubmit={handleStatusChangeForm} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="next-status">Change Status</Label>
                <select
                  id="next-status"
                  value={effectiveNextStatus}
                  onChange={(e) => setSelectedNextStatus(e.target.value as ComplaintStatus)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm capitalize"
                >
                  {allowedNextStatuses.map((st) => (
                    <option key={st} value={st}>
                      {st.replace('_', ' ')}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="status-remarks">
                  Remarks{' '}
                  {effectiveNextStatus === 'rejected'
                    ? '(Mandatory Rejection Reason)'
                    : effectiveNextStatus === 'on_hold'
                      ? '(Mandatory Hold Reason)'
                      : ''}
                </Label>
                <input
                  id="status-remarks"
                  value={statusRemarks}
                  onChange={(e) => setStatusRemarks(e.target.value)}
                  required={effectiveNextStatus === 'rejected' || effectiveNextStatus === 'on_hold'}
                  placeholder={
                    effectiveNextStatus === 'rejected'
                      ? 'Mandatory reason for rejecting complaint...'
                      : effectiveNextStatus === 'on_hold'
                        ? 'Mandatory reason for placing complaint on hold...'
                        : 'Optional notes recorded in timeline...'
                  }
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={isTransitioning || !effectiveNextStatus}
              >
                Apply Status Transition
              </Button>
            </form>

            <form
              onSubmit={handleAddProgressRemark}
              className="space-y-3 border-t border-slate-100 pt-4"
            >
              <div className="space-y-1.5">
                <Label htmlFor="progress-remark">Add Progress Remark (Without Changing Status)</Label>
                <input
                  id="progress-remark"
                  value={progressRemark}
                  onChange={(e) => setProgressRemark(e.target.value)}
                  placeholder="Share field progress update with citizen..."
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  required
                />
              </div>
              <Button type="submit" variant="outline" size="sm" disabled={isAddingRemark}>
                {isAddingRemark ? 'Logging...' : 'Log Progress Remark'}
              </Button>
            </form>

            <form
              onSubmit={handleRequestAdditionalInfo}
              className="space-y-3 border-t border-slate-100 pt-4"
            >
              <div className="space-y-1.5">
                <Label htmlFor="additional-info-question">Request Additional Info from Citizen</Label>
                <input
                  id="additional-info-question"
                  value={infoQuestion}
                  onChange={(e) => setInfoQuestion(e.target.value)}
                  placeholder="Ask citizen for landmark, photo, or access timing (puts ticket on hold)..."
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  required
                />
              </div>
              <Button type="submit" variant="outline" size="sm" disabled={isRequestingInfo}>
                {isRequestingInfo ? 'Sending...' : 'Request Additional Info'}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Request Reassignment, Escalate & Field Severity Override */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Request Reassignment</CardTitle>
            <CardDescription>Notify department head if out of specialty or capacity.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleRequestReassignment} className="space-y-3">
              <textarea
                rows={2}
                aria-label="Reassignment reason"
                value={reassignmentReason}
                onChange={(e) => setReassignmentReason(e.target.value)}
                placeholder="Reason for reassignment request..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                required
              />
              <Button type="submit" variant="outline" size="sm" disabled={isRequestingReassign}>
                {isRequestingReassign ? 'Submitting...' : 'Request Reassignment'}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5 text-base">
              <ArrowUpRight className="h-4 w-4 text-red-600" />
              Escalate to Supervisor
            </CardTitle>
            <CardDescription>Escalate urgent or blocked incidents to zone supervisor.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleEscalate} className="space-y-3">
              <textarea
                rows={2}
                aria-label="Escalation reason"
                value={escalationReason}
                onChange={(e) => setEscalationReason(e.target.value)}
                placeholder="Reason for escalation..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                required
              />
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                disabled={isEscalating || !allowedNextStatuses.includes('escalated')}
              >
                {isEscalating ? 'Escalating...' : 'Escalate Complaint'}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5 text-base">
              <ShieldAlert className="h-4 w-4 text-teal-600" />
              Field Severity Override
            </CardTitle>
            <CardDescription>
              AI Severity: {complaint.ai_severity ?? complaint.severity} (preserved separately).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSeverityOverride} className="space-y-2.5">
              <select
                aria-label="Revised severity"
                value={effectiveNewSeverity}
                onChange={(e) => setNewSeverity(e.target.value as ComplaintSeverity)}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
              >
                <option value="Low">Low</option>
                <option value="Medium">Medium</option>
                <option value="High">High</option>
              </select>
              <input
                aria-label="Severity override reason"
                value={severityReason}
                onChange={(e) => setSeverityReason(e.target.value)}
                placeholder="Field reason for severity change..."
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                required
              />
              <Button type="submit" variant="primary" size="sm" disabled={isUpdatingSeverity}>
                Update Severity
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Duplicate Support Overview & Merge History */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <GitMerge className="h-4 w-4 text-teal-600" />
                Supporting Reports &amp; Duplicates ({supportingCount})
              </CardTitle>
              <CardDescription>
                Primary: {primaryNumber}
                {dupConfidence !== null && dupConfidence !== undefined
                  ? ` • Duplicate Confidence: ${Math.round(dupConfidence * 100)}%`
                  : ''}
              </CardDescription>
            </div>
            <Users className="h-4 w-4 text-slate-400" />
          </CardHeader>
          <CardContent className="space-y-3">
            {dupReviewStatus === 'suggested_review' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs">
                <span className="font-medium text-amber-900">
                  Duplicate suggestion pending manual verification
                </span>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="accent"
                    size="sm"
                    disabled={isSubmittingMerge}
                    onClick={() => void handleMergeDecision('confirm')}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Confirm Merge
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isSubmittingMerge}
                    onClick={() => void handleMergeDecision('dismiss')}
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Dismiss
                  </Button>
                </div>
              </div>
            ) : null}

            {isLoadingDup ? (
              <LoadingState message="Loading supporting reports..." className="py-4" />
            ) : !dupData || dupData.supporting_items.length === 0 ? (
              <EmptyState
                title="No linked duplicates or supporting reports"
                description="Citizen corroborations and merged duplicates appear here anonymously."
              />
            ) : (
              <div className="space-y-2">
                {dupData.supporting_items.map((item, idx) => (
                  <div
                    key={`${item.reporter_label}-${idx}`}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"
                  >
                    <p className="font-semibold text-navy-900">
                      {item.reporter_label}
                      {item.complaint_number ? ` • ${item.complaint_number}` : ''}
                    </p>
                    <p className="mt-1 text-slate-600">{item.description}</p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-teal-600" />
              Complaint Timeline &amp; Merge History
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {history.length === 0 ? (
              <EmptyState title="No history entries yet" description="Actions will appear here." />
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

            {dupData && dupData.merge_history.length > 0 ? (
              <div className="space-y-2 border-t border-slate-100 pt-3">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-navy-900">
                  <History className="h-3.5 w-3.5 text-teal-600" />
                  Merge History
                </p>
                {dupData.merge_history.map((mh) => (
                  <div key={mh.id} className="rounded border border-slate-200 p-2 text-xs">
                    <Badge variant="navy">{mh.action.replace(/_/g, ' ')}</Badge>{' '}
                    <span className="text-slate-600">{mh.notes}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
