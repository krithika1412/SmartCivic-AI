import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  Camera,
  CheckCircle2,
  Clock,
  Cpu,
  Mail,
  MapPin,
  MessageSquarePlus,
  RefreshCw,
  ShieldCheck,
  Star,
  UserCheck,
} from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { CivicLocationMap } from '@/components/maps/CivicLocationMap';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { validateImageUpload } from '@/lib/fileValidation';
import { supabase } from '@/lib/supabase';
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import { notificationService } from '@/services/notificationService';
import type { Complaint, ComplaintHistory, VerificationOutcome } from '@/types';

let detailChannelSeq = 0;

interface ProgressStage {
  key: string;
  label: string;
  completed: boolean;
  current: boolean;
  timestamp: string | null;
}

function buildComplaintProgressStages(
  complaint: Complaint,
  history: ComplaintHistory[],
): ProgressStage[] {
  const findHistoryTimestamp = (statuses: string[]): string | null => {
    const match = history.find((entry) => statuses.includes(entry.new_status));
    return match?.created_at ?? null;
  };

  const statusOrder = [
    'submitted',
    'triaged',
    'assigned',
    'accepted',
    'in_progress',
    'awaiting_verification',
    'resolved',
    'closed',
  ];
  const currentRank = statusOrder.indexOf(complaint.status);

  const stageSpecs: Array<{
    key: string;
    label: string;
    completed: boolean;
    timestamp: string | null;
  }> = [
    {
      key: 'submitted',
      label: 'Submitted',
      completed: Boolean(complaint.created_at),
      timestamp: complaint.created_at,
    },
    {
      key: 'ai_analysis',
      label: 'AI Analysis',
      completed:
        complaint.ai_confidence !== null && complaint.ai_confidence !== undefined
          ? true
          : Boolean(complaint.ai_severity) ||
            currentRank >= 1 ||
            Boolean(findHistoryTimestamp(['triaged'])),
      timestamp: findHistoryTimestamp(['triaged']),
    },
    {
      key: 'department_assigned',
      label: 'Department Assigned',
      completed:
        Boolean(complaint.assigned_department_id) ||
        Boolean(complaint.assigned_at) ||
        currentRank >= 2,
      timestamp: complaint.assigned_at ?? findHistoryTimestamp(['assigned']),
    },
    {
      key: 'officer_assigned',
      label: 'Officer Assigned',
      completed: Boolean(complaint.assigned_officer_id),
      timestamp: complaint.assigned_officer_id
        ? (complaint.assigned_at ?? findHistoryTimestamp(['assigned']))
        : null,
    },
    {
      key: 'accepted',
      label: 'Accepted',
      completed:
        ['accepted', 'in_progress', 'awaiting_verification', 'resolved', 'closed'].includes(
          complaint.status,
        ) ||
        Boolean(complaint.accepted_at) ||
        Boolean(findHistoryTimestamp(['accepted'])),
      timestamp: complaint.accepted_at ?? findHistoryTimestamp(['accepted']),
    },
    {
      key: 'in_progress',
      label: 'In Progress',
      completed:
        ['in_progress', 'awaiting_verification', 'resolved', 'closed'].includes(
          complaint.status,
        ) ||
        Boolean(complaint.started_at) ||
        Boolean(findHistoryTimestamp(['in_progress'])),
      timestamp: complaint.started_at ?? findHistoryTimestamp(['in_progress']),
    },
    {
      key: 'resolved',
      label:
        complaint.status === 'awaiting_verification' ||
        complaint.supervisor_verification_status === 'pending'
          ? 'Pending Supervisor Verification'
          : 'Resolved',
      completed:
        (['resolved', 'closed'].includes(complaint.status) &&
          complaint.supervisor_verification_status !== 'pending') ||
        complaint.supervisor_verification_status === 'approved' ||
        Boolean(complaint.resolved_at),
      timestamp:
        complaint.supervisor_verified_at ??
        complaint.resolved_at ??
        findHistoryTimestamp(['resolved', 'awaiting_verification']),
    },
    {
      key: 'closed',
      label: 'Closed',
      completed: complaint.status === 'closed',
      timestamp: findHistoryTimestamp(['closed']),
    },
  ];

  // Mark the next uncompleted step (or final step if reopened/closed) as current
  const firstPendingIndex = stageSpecs.findIndex((stage) => !stage.completed);
  const currentIndex =
    firstPendingIndex === -1
      ? stageSpecs.length - 1
      : Math.max(0, firstPendingIndex);

  return stageSpecs.map((stage, idx) => ({
    ...stage,
    current: !stage.completed && idx === currentIndex,
  }));
}

const OUTCOME_LABELS: Record<VerificationOutcome, string> = {
  accepted: 'Resolution accepted',
  partially_resolved: 'Issue partially resolved',
  not_resolved: 'Issue not resolved',
};

export function ComplaintDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { session, profile } = useAuth();

  const query = useCallback(
    () => complaintService.getComplaintDetail(id ?? ''),
    [id],
  );
  const { data, error, isLoading, refetch } = useAsyncQuery(query, {
    enabled: Boolean(id),
  });

  // Realtime subscription on complaint & audit history updates with clean teardown
  useEffect(() => {
    if (
      !supabase ||
      !id ||
      typeof supabase.channel !== 'function' ||
      import.meta.env.MODE === 'test'
    ) {
      return;
    }

    const client = supabase;
    detailChannelSeq += 1;
    const channelName = `complaint-detail:${id}:${detailChannelSeq}`;
    let channel: ReturnType<typeof client.channel> | null = null;

    try {
      channel = client.channel(channelName);
      channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'complaints',
          filter: `id=eq.${id}`,
        },
        () => {
          refetch();
        },
      );
      channel.on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'complaint_history',
          filter: `complaint_id=eq.${id}`,
        },
        () => {
          refetch();
        },
      );
      channel.subscribe();
    } catch {
      // Realtime errors never crash the detail view
    }

    return () => {
      if (channel && typeof client.removeChannel === 'function') {
        void client.removeChannel(channel);
      }
    };
  }, [id, refetch]);

  // Immediate refresh when a verification/status notification arrives or tab regains visibility
  useEffect(() => {
    const userId = profile?.id;
    const unsubNotif =
      userId && id && typeof notificationService.subscribeToUserNotifications === 'function'
        ? notificationService.subscribeToUserNotifications(
            userId,
            (incoming) => {
              if (!incoming.complaint_id || incoming.complaint_id === id) {
                refetch();
              }
            },
            profile?.role,
          )
        : () => undefined;

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refetch();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      unsubNotif();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [id, profile?.id, profile?.role, refetch]);

  const [additionalInfo, setAdditionalInfo] = useState('');
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);

  const [verificationOutcome, setVerificationOutcome] = useState<VerificationOutcome>('accepted');
  const [rating, setRating] = useState<number>(5);
  const [feedbackText, setFeedbackText] = useState('');
  const [disputePhotos, setDisputePhotos] = useState<File[]>([]);
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState(false);

  const handleAddReport = async (event: FormEvent) => {
    event.preventDefault();
    if (!id || !profile?.id) return;
    if (additionalInfo.trim().length < 5) {
      toast.error('Please enter at least 5 characters of additional details.');
      return;
    }

    setIsSubmittingReport(true);
    const res = await complaintService.addComplaintReport(
      id,
      profile.id,
      additionalInfo.trim(),
    );
    setIsSubmittingReport(false);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    setAdditionalInfo('');
    toast.success('Additional information attached to complaint.');
    refetch();
  };

  const handleDisputePhotoSelect = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    if (!files.length) return;
    const validFiles: File[] = [];
    for (const file of files) {
      const check = validateImageUpload(file);
      if (!check.valid) {
        toast.error(check.error);
        continue;
      }
      validFiles.push(file);
    }
    if (validFiles.length > 0) {
      setDisputePhotos((prev) => [...prev, ...validFiles].slice(0, 5));
    }
    event.target.value = '';
  };

  const handleSubmitVerification = async (event: FormEvent) => {
    event.preventDefault();
    if (!id || !profile?.id) return;

    setIsSubmittingFeedback(true);
    const res = await complaintService.verifyResolution({
      complaintId: id,
      citizenId: profile.id,
      verificationOutcome,
      rating,
      feedbackText: feedbackText.trim() || undefined,
      reopenIfNotResolved: true,
      supportPhotos: disputePhotos,
      accessToken: session?.access_token,
    });
    setIsSubmittingFeedback(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Failed to record verification.');
      return;
    }

    setFeedbackText('');
    setDisputePhotos([]);
    toast.success(res.data.message);
    refetch();
  };

  if (isLoading) {
    return <LoadingState message="Loading complaint details..." />;
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <Link to="/citizen/complaints">
          <Button variant="outline" size="sm">
            <ArrowLeft className="h-4 w-4" />
            Back to My Complaints
          </Button>
        </Link>
        <ErrorState message={error ?? 'Complaint not found.'} onRetry={refetch} />
      </div>
    );
  }

  const {
    complaint,
    department,
    ward,
    zone,
    history,
    media,
    reports,
    feedback,
    assignedOfficerLabel,
    supervisorLabel,
  } = data;
  const progressStages = buildComplaintProgressStages(complaint, history);
  const currentCycle = complaint.resolution_cycle ?? 1;
  const currentCycleFeedback =
    feedback.find((f) => (f.resolution_cycle ?? 1) === currentCycle) ?? null;
  const isPendingSupervisorVerification =
    complaint.status === 'awaiting_verification' ||
    complaint.supervisor_verification_status === 'pending';
  const canVerifyResolution =
    ['resolved', 'closed'].includes(complaint.status) &&
    !isPendingSupervisorVerification &&
    !currentCycleFeedback &&
    profile?.id === complaint.citizen_id;

  const citizenEvidencePhotos = media.filter(
    (m) => !m.media_purpose || m.media_purpose === 'citizen_evidence',
  );
  const resolutionProofPhotos = media.filter((m) => m.media_purpose === 'officer_resolution');
  const citizenDisputePhotos = media.filter((m) => m.media_purpose === 'citizen_dispute');

  const latestResolutionHistory = [...history]
    .reverse()
    .find((h) => h.new_status === 'resolved' || h.new_status === 'awaiting_verification');
  const resolutionRemarks =
    complaint.work_completion_summary || latestResolutionHistory?.remarks || null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={complaint.title}
        description={`Complaint Reference ${complaint.complaint_number} • ID ${complaint.id.slice(0, 8)} • Submitted ${formatDateTime(complaint.created_at)}`}
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <ComplaintSeverityBadge severity={complaint.severity} />
            <ComplaintStatusBadge
              status={complaint.status}
              supervisorVerificationStatus={complaint.supervisor_verification_status}
            />
            {(complaint.reopen_count ?? 0) > 0 ? (
              <Badge variant="warning">Reopened {complaint.reopen_count}x</Badge>
            ) : null}
          </div>
        }
        actions={
          <>
            <Link to="/citizen/complaints">
              <Button variant="outline" size="sm">
                <ArrowLeft className="h-3.5 w-3.5" />
                All Complaints
              </Button>
            </Link>
            <Button variant="outline" size="sm" onClick={refetch}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </>
        }
      />

      {/* Core Metadata, Assignment & AI Analysis */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Complaint Summary</CardTitle>
            <CardDescription>
              {complaint.category}
              {complaint.subcategory ? ` • ${complaint.subcategory}` : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="whitespace-pre-line text-sm text-slate-700">
              {complaint.description?.trim()
                ? complaint.description
                : 'Image-only submission (no text description provided).'}
            </p>

            {/* Assignment & Location Details */}
            <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2">
              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Assigned Department</p>
                <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-navy-900">
                  <Building2 className="h-4 w-4 text-teal-600" />
                  {department
                    ? `${department.department_name} (${department.department_code})`
                    : 'Awaiting Department Assignment'}
                </p>
                {department?.contact_email ? (
                  <p className="mt-1 flex items-center gap-1 text-xs text-slate-500">
                    <Mail className="h-3.5 w-3.5 text-slate-400" />
                    {department.contact_email}
                  </p>
                ) : null}
              </div>

              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Assigned Officer</p>
                <p className="mt-1 flex items-center gap-1.5 text-sm font-medium text-navy-900">
                  <UserCheck className="h-4 w-4 text-teal-600" />
                  {assignedOfficerLabel || 'Awaiting Officer Assignment'}
                </p>
                {complaint.assigned_at ? (
                  <p className="mt-0.5 text-xs text-slate-500">
                    Assigned {formatDateTime(complaint.assigned_at)}
                  </p>
                ) : null}
                {supervisorLabel ? (
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                    <ShieldCheck className="h-3.5 w-3.5 text-slate-400" />
                    Supervisor: {supervisorLabel}
                  </p>
                ) : null}
              </div>

              <div>
                <p className="text-xs font-medium uppercase text-slate-400">Ward &amp; Zone</p>
                <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-700">
                  <MapPin className="h-4 w-4 text-teal-600" />
                  {ward ? `Ward ${ward.ward_number} — ${ward.ward_name}` : 'Ward identification pending'}
                  {zone ? ` (${zone.zone_name})` : ''}
                </p>
              </div>

              <div>
                <p className="text-xs font-medium uppercase text-slate-400">SLA Target Due</p>
                <p className="mt-1 text-sm text-slate-700">
                  {complaint.due_at ? formatDateTime(complaint.due_at) : 'Calculated on triage'}
                </p>
              </div>

              <div className="sm:col-span-2">
                <p className="text-xs font-medium uppercase text-slate-400">
                  Location Address &amp; Coordinates
                </p>
                <p className="mt-1 text-sm text-slate-700">
                  {complaint.address || 'Not provided'}
                </p>
                {typeof complaint.latitude === 'number' && typeof complaint.longitude === 'number' ? (
                  <p className="mt-0.5 font-mono text-xs text-slate-500">
                    GPS: {complaint.latitude.toFixed(6)}, {complaint.longitude.toFixed(6)}
                  </p>
                ) : null}
              </div>
            </div>

            {/* AI Analysis Summary */}
            <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-4">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-indigo-900">
                <Cpu className="h-4 w-4 text-indigo-600" />
                AI Analysis Result
              </p>
              <div className="mt-2.5 grid gap-3 text-xs sm:grid-cols-4">
                <div>
                  <span className="text-slate-500">Predicted Severity</span>
                  <p className="mt-0.5 font-semibold capitalize text-navy-900">
                    {complaint.ai_severity ?? complaint.severity}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">AI Confidence</span>
                  <p className="mt-0.5 font-semibold text-navy-900">
                    {complaint.ai_confidence !== null && complaint.ai_confidence !== undefined
                      ? `${Math.round(complaint.ai_confidence * 100)}%`
                      : 'Pending AI scoring'}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Risk Score</span>
                  <p className="mt-0.5 font-semibold text-navy-900">
                    {complaint.risk_score !== null && complaint.risk_score !== undefined
                      ? `${Number(complaint.risk_score).toFixed(2)} / 1.00`
                      : 'Pending risk check'}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Verification</span>
                  <p className="mt-0.5 font-semibold text-navy-900">
                    {complaint.status === 'submitted' &&
                    (complaint.ai_confidence === null || complaint.ai_confidence === undefined)
                      ? 'Pending manual / AI review'
                      : 'Automated analysis recorded'}
                  </p>
                </div>
              </div>
            </div>

            {citizenEvidencePhotos.length > 0 ? (
              <div>
                <p className="mb-2 text-xs font-medium uppercase text-slate-400">
                  Your Submitted Evidence ({citizenEvidencePhotos.length})
                </p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {citizenEvidencePhotos.map((item) => (
                    <div
                      key={item.id}
                      className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                    >
                      {item.signedUrl ? (
                        <img
                          src={item.signedUrl}
                          alt="Complaint attachment"
                          className="h-32 w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-32 items-center justify-center px-2 text-center text-xs text-slate-500">
                          Media stored ({item.media_type})
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        {/* Location Map */}
        <Card>
          <CardHeader>
            <CardTitle>Incident Map</CardTitle>
            <CardDescription>
              {typeof complaint.latitude === 'number' && typeof complaint.longitude === 'number'
                ? `${complaint.latitude.toFixed(5)}, ${complaint.longitude.toFixed(5)}`
                : 'No GPS coordinates recorded'}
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
                title="No GPS Pin Attached"
                description="This complaint was submitted using manual zone/ward location details."
              />
            )}
          </CardContent>
        </Card>
      </div>

      {/* Resolution Remarks, Resolution Proof Photos & Citizen Verification */}
      <Card className="border-teal-200">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-teal-600" />
            Resolution Details, Proof &amp; Citizen Verification
          </CardTitle>
          <CardDescription>
            Review the officer&apos;s resolution remarks and uploaded repair photos, confirm whether
            the issue is resolved, and rate service quality (Cycle #{currentCycle}).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Officer Resolution Remarks & Proof Photos */}
          <div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 lg:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase text-slate-500">
                Officer Resolution Remarks
              </p>
              <p className="text-sm text-slate-800">
                {resolutionRemarks || 'No resolution remarks logged yet.'}
              </p>
              {complaint.resolved_at ? (
                <p className="text-xs text-slate-500">
                  Resolved at {formatDateTime(complaint.resolved_at)}
                </p>
              ) : null}
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold uppercase text-slate-500">
                Uploaded Resolution Images ({resolutionProofPhotos.length})
              </p>
              {resolutionProofPhotos.length === 0 ? (
                <p className="text-xs text-slate-500">No resolution photos uploaded yet.</p>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {resolutionProofPhotos.map((img) =>
                    img.signedUrl ? (
                      <img
                        key={img.id}
                        src={img.signedUrl}
                        alt="Officer resolution proof"
                        className="h-24 w-full rounded-lg border border-slate-200 object-cover"
                      />
                    ) : null,
                  )}
                </div>
              )}
            </div>
          </div>

          {isPendingSupervisorVerification ||
          complaint.supervisor_verification_status === 'approved' ||
          complaint.supervisor_verification_status === 'rejected' ||
          Boolean(complaint.supervisor_verification_remarks) ||
          Boolean(complaint.supervisor_verified_at) ? (
            <div
              data-testid="citizen-supervisor-verification"
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase text-slate-500">
                  Supervisor Verification
                </p>
                {complaint.supervisor_verification_status === 'approved' ? (
                  <Badge variant="success">
                    {complaint.status === 'closed' ? 'Verified & Completed' : 'Supervisor Verified'}
                  </Badge>
                ) : complaint.supervisor_verification_status === 'rejected' ||
                  complaint.status === 'reopened' ? (
                  <Badge variant="danger">Reopened – Verification Rejected</Badge>
                ) : (
                  <Badge variant="warning">Pending Supervisor Verification</Badge>
                )}
              </div>
              {complaint.supervisor_verification_remarks ? (
                <p className="text-sm text-slate-800">{complaint.supervisor_verification_remarks}</p>
              ) : isPendingSupervisorVerification ? (
                <p className="text-xs text-slate-600">
                  The officer submitted completed repair work and proof photos for Zone Supervisor
                  inspection before final citizen confirmation.
                </p>
              ) : null}
              {complaint.supervisor_verification_status === 'rejected' ? (
                <p className="text-xs font-medium text-red-700">
                  Supervisor returned this complaint for additional rework. It is reopened and not
                  marked completed.
                </p>
              ) : null}
              {complaint.supervisor_verified_at ? (
                <p className="text-xs text-slate-500">
                  {complaint.supervisor_verification_status === 'approved'
                    ? 'Verified at '
                    : 'Reviewed at '}
                  {formatDateTime(complaint.supervisor_verified_at)}
                </p>
              ) : null}
            </div>
          ) : null}

          {citizenDisputePhotos.length > 0 ? (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase text-amber-700">
                Citizen Follow-Up / Dispute Supporting Photos ({citizenDisputePhotos.length})
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {citizenDisputePhotos.map((img) =>
                  img.signedUrl ? (
                    <img
                      key={img.id}
                      src={img.signedUrl}
                      alt="Citizen dispute support"
                      className="h-24 w-full rounded-lg border border-amber-200 object-cover"
                    />
                  ) : null,
                )}
              </div>
            </div>
          ) : null}

          {/* Verification Submission Form or Current Cycle Summary */}
          {currentCycleFeedback ? (
            <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 text-amber-500">
                  {Array.from({ length: currentCycleFeedback.rating }).map((_, idx) => (
                    <Star key={idx} className="h-4 w-4 fill-current" />
                  ))}
                  <span className="ml-2 text-sm font-semibold text-emerald-950">
                    {currentCycleFeedback.rating} / 5
                  </span>
                </div>
                <Badge variant="teal">
                  {OUTCOME_LABELS[currentCycleFeedback.verification_outcome ?? 'accepted']}
                </Badge>
              </div>
              {currentCycleFeedback.feedback_text ? (
                <p className="text-sm text-emerald-900">{currentCycleFeedback.feedback_text}</p>
              ) : null}
              <p className="text-xs text-emerald-700">
                Verified Cycle #{currentCycleFeedback.resolution_cycle ?? 1} on{' '}
                {formatDateTime(currentCycleFeedback.created_at)}
              </p>
            </div>
          ) : !canVerifyResolution ? (
            <EmptyState
              title={
                complaint.status === 'reopened'
                  ? 'Complaint Reopened for Rework'
                  : isPendingSupervisorVerification
                    ? 'Pending Supervisor Verification'
                    : 'Verification & Feedback Unlocks After Resolution'
              }
              description={
                complaint.status === 'reopened'
                  ? 'Your dispute or supervisor review reopened this ticket and notified the department. Once officers resubmit and the Zone Supervisor approves, a new verification cycle unlocks.'
                  : isPendingSupervisorVerification
                    ? 'Officer repair work is submitted and currently undergoing Zone Supervisor quality verification. Once approved, you can inspect the proof photos and submit your rating.'
                    : `Current status is "${complaint.status.replace('_', ' ')}". Once verified and resolved, you can confirm whether the issue is fixed and submit a 1–5 rating.`
              }
            />
          ) : (
            <form onSubmit={handleSubmitVerification} className="space-y-4 border-t border-slate-100 pt-4">
              <div className="space-y-2">
                <Label>Resolution Verification Outcome</Label>
                <div className="grid gap-2 sm:grid-cols-3">
                  {(
                    [
                      ['accepted', 'Resolution accepted'],
                      ['partially_resolved', 'Issue partially resolved'],
                      ['not_resolved', 'Issue not resolved'],
                    ] as Array<[VerificationOutcome, string]>
                  ).map(([val, label]) => (
                    <label
                      key={val}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border p-3 text-xs font-medium transition-colors ${
                        verificationOutcome === val
                          ? 'border-teal-600 bg-teal-50 text-teal-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="verification_outcome"
                        value={val}
                        checked={verificationOutcome === val}
                        onChange={() => setVerificationOutcome(val)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>

              {verificationOutcome === 'not_resolved' ? (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <span>
                    Selecting <strong>Issue not resolved</strong> will reopen the complaint, queue
                    it for Supervisor review, and notify the assigned department immediately.
                  </span>
                </div>
              ) : null}

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="feedback-rating">Satisfaction Rating (1–5)</Label>
                  <select
                    id="feedback-rating"
                    value={rating}
                    onChange={(e) => setRating(Number(e.target.value))}
                    className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  >
                    <option value={5}>5 — Excellent Resolution</option>
                    <option value={4}>4 — Good</option>
                    <option value={3}>3 — Satisfactory</option>
                    <option value={2}>2 — Needs Improvement</option>
                    <option value={1}>1 — Unsatisfactory</option>
                  </select>
                </div>

                {verificationOutcome !== 'accepted' ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="dispute-photos">Upload Supporting Photos (Optional)</Label>
                    <label className="flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50">
                      <Camera className="h-4 w-4 text-teal-600" />
                      <span>
                        {disputePhotos.length > 0
                          ? `${disputePhotos.length} photo(s) selected`
                          : 'Attach photos showing remaining issue'}
                      </span>
                      <input
                        id="dispute-photos"
                        aria-label="Upload dispute supporting photos"
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        multiple
                        className="hidden"
                        onChange={handleDisputePhotoSelect}
                      />
                    </label>
                  </div>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="feedback-text">
                  Comments{' '}
                  {verificationOutcome !== 'accepted'
                    ? '(Required — explain what remains unresolved)'
                    : '(Optional)'}
                </Label>
                <textarea
                  id="feedback-text"
                  rows={3}
                  value={feedbackText}
                  onChange={(e) => setFeedbackText(e.target.value)}
                  required={verificationOutcome !== 'accepted'}
                  placeholder={
                    verificationOutcome === 'accepted'
                      ? 'Share feedback on timeliness and work quality...'
                      : 'Describe why the issue is still unresolved or partially resolved...'
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400"
                />
              </div>

              <Button
                type="submit"
                variant={verificationOutcome === 'not_resolved' ? 'destructive' : 'accent'}
                size="sm"
                disabled={isSubmittingFeedback}
              >
                {isSubmittingFeedback
                  ? 'Submitting Verification...'
                  : verificationOutcome === 'not_resolved'
                    ? 'Submit & Reopen Complaint'
                    : 'Submit Verification & Rating'}
              </Button>
            </form>
          )}

          {/* Previous Verification Cycles History */}
          {feedback.length > 0 ? (
            <div className="space-y-2 border-t border-slate-100 pt-4">
              <p className="text-xs font-semibold uppercase text-slate-500">
                Verification Activity Log ({feedback.length})
              </p>
              {feedback.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-navy-900">
                      Cycle #{entry.resolution_cycle ?? 1} —{' '}
                      {OUTCOME_LABELS[entry.verification_outcome ?? 'accepted']} ({entry.rating}/5)
                    </span>
                    <span className="text-slate-400">{formatDateTime(entry.created_at)}</span>
                  </div>
                  {entry.feedback_text ? (
                    <p className="mt-1 text-slate-700">{entry.feedback_text}</p>
                  ) : null}
                  {entry.supervisor_review_status && entry.supervisor_review_status !== 'none' ? (
                    <p className="mt-1 font-medium text-teal-800">
                      Supervisor Review: {entry.supervisor_review_status.replace(/_/g, ' ')}
                      {entry.supervisor_review_notes ? ` — ${entry.supervisor_review_notes}` : ''}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Visual 8-Stage Complaint Progress Timeline */}
      <Card>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-teal-600" />
              Complaint Progress Stages
            </CardTitle>
            <CardDescription>
              Real-time 8-stage workflow tracker from submission through verified closure.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={refetch}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh Status
          </Button>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {progressStages.map((stage, index) => (
              <li
                key={stage.key}
                className={`rounded-xl border p-3 text-xs ${
                  stage.completed
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : stage.current
                      ? 'border-teal-300 bg-teal-50/60 ring-1 ring-teal-300'
                      : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-navy-900">
                    {index + 1}. {stage.label}
                  </span>
                  {stage.completed ? (
                    <Badge variant="success">Done</Badge>
                  ) : stage.current ? (
                    <Badge variant="teal">Current</Badge>
                  ) : (
                    <Badge variant="outline">Pending</Badge>
                  )}
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500">
                  {stage.timestamp ? formatDateTime(stage.timestamp) : 'Awaiting milestone'}
                </p>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {/* Status Timeline & Officer Updates + Additional Info */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-teal-600" />
              Status Timeline &amp; Officer Updates
            </CardTitle>
            <CardDescription>
              Live audit history recorded in Supabase `complaint_history`.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {history.length === 0 ? (
              <EmptyState
                title="No timeline entries yet"
                description="Status transitions and officer remarks will appear here."
              />
            ) : (
              <ol className="relative ml-3 space-y-4 border-l-2 border-slate-200 pl-6">
                {history.map((entry) => (
                  <li key={entry.id} className="relative">
                    <span className="absolute -left-[31px] top-1 h-3 w-3 rounded-full border-2 border-white bg-teal-600" />
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.old_status ? (
                        <>
                          <Badge variant="outline" className="capitalize">
                            {entry.old_status.replace('_', ' ')}
                          </Badge>
                          <span className="text-xs text-slate-400">→</span>
                        </>
                      ) : null}
                      <ComplaintStatusBadge status={entry.new_status} />
                      <span className="text-xs text-slate-400">
                        {formatDateTime(entry.created_at)}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-slate-700">
                      {entry.remarks || 'Status updated by municipal staff'}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MessageSquarePlus className="h-4 w-4 text-teal-600" />
              Additional Information &amp; Follow-up Reports
            </CardTitle>
            <CardDescription>
              Add clarifying observations or respond to officer requests for details.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleAddReport} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="additional-info">Add Update / Supporting Detail</Label>
                <textarea
                  id="additional-info"
                  rows={3}
                  value={additionalInfo}
                  onChange={(e) => setAdditionalInfo(e.target.value)}
                  placeholder="Provide additional context for the assigned department..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                  required
                />
              </div>
              <Button type="submit" variant="primary" size="sm" disabled={isSubmittingReport}>
                {isSubmittingReport ? 'Submitting...' : 'Submit Additional Information'}
              </Button>
            </form>

            {reports.length > 0 ? (
              <div className="space-y-2 border-t border-slate-100 pt-4">
                <p className="text-xs font-medium uppercase text-slate-400">
                  Submitted Updates ({reports.length})
                </p>
                {reports.map((rep) => (
                  <div key={rep.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
                    <p className="text-slate-700">{rep.additional_description}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      {formatDateTime(rep.created_at)}
                    </p>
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
