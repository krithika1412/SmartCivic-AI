import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Clock,
  FilePlus2,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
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
import { supabase } from '@/lib/supabase';
import { complaintService } from '@/services/complaintService';
import { notificationService } from '@/services/notificationService';
import type { ComplaintHistory, ComplaintMedia, NotificationItem } from '@/types';

const PENDING_STATUSES = [
  'submitted',
  'triaged',
  'assigned',
  'accepted',
  'awaiting_verification',
  'on_hold',
  'escalated',
  'reopened',
];
let citizenHomeChannelSeq = 0;

export function CitizenHomePage() {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const userId = profile?.id;

  const complaintsQuery = useCallback(
    () => complaintService.listMyComplaints(userId ?? ''),
    [userId],
  );
  const {
    data: complaintsData,
    error: complaintsError,
    isLoading: isLoadingComplaints,
    refetch: refetchComplaints,
  } = useAsyncQuery(complaintsQuery, { enabled: Boolean(userId) });

  const notifsQuery = useCallback(
    () => notificationService.listForUser(userId ?? ''),
    [userId],
  );
  const {
    data: notifsData,
    error: notifsError,
    isLoading: isLoadingNotifs,
    refetch: refetchNotifs,
    setData: setNotifsData,
  } = useAsyncQuery(notifsQuery, { enabled: Boolean(userId) });

  const complaints = complaintsData ?? [];
  const notifications = notifsData ?? [];

  const [selectedComplaintId, setSelectedComplaintId] = useState<string | null>(null);
  const activeComplaint =
    complaints.find((c) => c.id === selectedComplaintId) ?? complaints[0] ?? null;

  const [timeline, setTimeline] = useState<ComplaintHistory[]>([]);
  const [resolutionProofs, setResolutionProofs] = useState<
    Array<ComplaintMedia & { signedUrl: string | null }>
  >([]);
  const [isLoadingTimeline, setIsLoadingTimeline] = useState(false);

  const activeComplaintId = activeComplaint?.id;
  const activeComplaintStatus = activeComplaint?.status;
  const activeComplaintUpdatedAt = activeComplaint?.updated_at;

  useEffect(() => {
    if (!activeComplaintId) {
      return;
    }
    let active = true;
    const loadDetails = async () => {
      setIsLoadingTimeline(true);
      const historyRes = await complaintService.listComplaintHistory(activeComplaintId);
      let proofList: Array<ComplaintMedia & { signedUrl: string | null }> = [];
      if (typeof complaintService.listComplaintMedia === 'function') {
        try {
          const mediaRes = await complaintService.listComplaintMedia(activeComplaintId);
          const officerProofs = (mediaRes.data ?? []).filter(
            (m) => m.media_purpose === 'officer_resolution',
          );
          proofList = await Promise.all(
            officerProofs.map(async (item) => ({
              ...item,
              signedUrl:
                typeof complaintService.getSignedMediaUrl === 'function'
                  ? await complaintService.getSignedMediaUrl(item.file_path)
                  : null,
            })),
          );
        } catch {
          proofList = [];
        }
      }
      if (!active) return;
      setTimeline(historyRes.data ?? []);
      setResolutionProofs(proofList);
      setIsLoadingTimeline(false);
    };
    void loadDetails();
    return () => {
      active = false;
    };
  }, [activeComplaintId, activeComplaintStatus, activeComplaintUpdatedAt]);

  useEffect(() => {
    if (!userId) return;
    return notificationService.subscribeToUserNotifications(
      userId,
      (incoming: NotificationItem) => {
        setNotifsData((prev) => {
          const list = prev ?? [];
          if (list.some((item) => item.id === incoming.id)) return list;
          return [incoming, ...list];
        });
        refetchComplaints();
      },
      profile?.role,
    );
  }, [userId, profile?.role, setNotifsData, refetchComplaints]);

  useEffect(() => {
    if (
      !supabase ||
      !userId ||
      typeof supabase.channel !== 'function' ||
      import.meta.env.MODE === 'test'
    ) {
      return;
    }

    const client = supabase;
    citizenHomeChannelSeq += 1;
    const channelName = `citizen-home-complaints:${userId}:${citizenHomeChannelSeq}`;
    let channel: ReturnType<typeof client.channel> | null = null;

    try {
      channel = client.channel(channelName);
      channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'complaints',
          filter: `citizen_id=eq.${userId}`,
        },
        () => {
          refetchComplaints();
        },
      );
      channel.subscribe();
    } catch {
      // Realtime errors never crash Citizen Dashboard
    }

    return () => {
      if (channel && typeof client.removeChannel === 'function') {
        void client.removeChannel(channel);
      }
    };
  }, [userId, refetchComplaints]);

  const pendingCount = complaints.filter((c) => PENDING_STATUSES.includes(c.status)).length;
  const inProgressCount = complaints.filter((c) => c.status === 'in_progress').length;
  const resolvedCount = complaints.filter(
    (c) =>
      ['resolved', 'closed'].includes(c.status) &&
      c.supervisor_verification_status !== 'pending' &&
      c.supervisor_verification_status !== 'rejected',
  ).length;
  const visibleTimeline = activeComplaintId ? timeline : [];
  const visibleProofs = activeComplaintId ? resolutionProofs : [];

  const handleRefreshAll = () => {
    refetchComplaints();
    refetchNotifs();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Welcome, ${profile?.full_name ?? 'Citizen'}`}
        description="Submit civic complaints, monitor automated department routing, and track live resolution timelines."
        badge={<Badge variant="teal">Citizen Portal</Badge>}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleRefreshAll}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            <Link to="/citizen/submit">
              <Button variant="accent" size="sm">
                <FilePlus2 className="h-4 w-4" />
                Quick Report Issue
              </Button>
            </Link>
          </>
        }
      />

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Total Submitted</CardDescription>
            <CardTitle className="text-2xl">
              {isLoadingComplaints ? '—' : complaints.length}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Pending / Triaged</CardDescription>
            <CardTitle className="text-2xl text-amber-700">
              {isLoadingComplaints ? '—' : pendingCount}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>In Progress</CardDescription>
            <CardTitle className="text-2xl text-teal-700">
              {isLoadingComplaints ? '—' : inProgressCount}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Completed / Verified</CardDescription>
            <CardTitle className="text-2xl text-emerald-700">
              {isLoadingComplaints ? '—' : resolvedCount}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      {/* Main Content Grid: Recent Complaints + Status Timeline + Notifications */}
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Recent Complaints */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Recent Complaints</CardTitle>
              <CardDescription>
                Select any ticket to preview its timeline or open full tracking details.
              </CardDescription>
            </div>
            <Link to="/citizen/complaints">
              <Button variant="ghost" size="sm">
                View All
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </CardHeader>
          <CardContent>
            {isLoadingComplaints ? (
              <LoadingState message="Fetching your complaints..." />
            ) : complaintsError ? (
              <ErrorState message={complaintsError} onRetry={refetchComplaints} />
            ) : complaints.length === 0 ? (
              <EmptyState
                title="No complaints submitted yet"
                description="Once you file a civic complaint, its tracking ID, priority, and department routing status will appear here."
                action={
                  <Link to="/citizen/submit">
                    <Button variant="primary" size="sm">
                      <FilePlus2 className="h-4 w-4" />
                      Quick Report Issue
                    </Button>
                  </Link>
                }
              />
            ) : (
              <div className="space-y-3">
                {complaints.slice(0, 5).map((item) => {
                  const isSelected = activeComplaint?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`flex flex-col justify-between gap-3 rounded-lg border p-3.5 transition-colors sm:flex-row sm:items-center ${
                        isSelected
                          ? 'border-teal-500 bg-teal-50/40'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedComplaintId(item.id)}
                        className="text-left cursor-pointer"
                      >
                        <p className="text-sm font-semibold text-navy-900">{item.title}</p>
                        <p className="text-xs text-slate-500">
                          <span className="font-mono font-medium text-teal-700">
                            {item.complaint_number}
                          </span>{' '}
                          • {item.category} • {formatDateTime(item.created_at)}
                        </p>
                        {item.supervisor_verification_remarks ? (
                          <p className="mt-1 text-xs text-slate-700">
                            <span className="font-medium">Supervisor remarks:</span>{' '}
                            {item.supervisor_verification_remarks}
                            {item.supervisor_verified_at
                              ? ` (${formatDateTime(item.supervisor_verified_at)})`
                              : ''}
                          </p>
                        ) : null}
                      </button>
                      <div className="flex flex-wrap items-center gap-2">
                        <ComplaintSeverityBadge severity={item.severity} />
                        <ComplaintStatusBadge
                          status={item.status}
                          supervisorVerificationStatus={item.supervisor_verification_status}
                        />
                        <Link to={`/citizen/complaints/${item.id}`}>
                          <Button variant="outline" size="sm">
                            Details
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

        {/* Notifications */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-teal-600" />
                Notifications
              </CardTitle>
              <CardDescription>Live updates on your tickets</CardDescription>
            </div>
            <Link to="/notifications" className="text-xs font-medium text-teal-600 hover:text-teal-700">
              View all
            </Link>
          </CardHeader>
          <CardContent>
            {isLoadingNotifs ? (
              <LoadingState message="Loading notifications..." className="py-6" />
            ) : notifsError ? (
              <ErrorState message={notifsError} onRetry={refetchNotifs} />
            ) : notifications.length === 0 ? (
              <EmptyState
                title="No notifications yet"
                description="Routing alerts and officer progress updates will appear here automatically."
              />
            ) : (
              <ul className="space-y-2.5">
                {notifications.slice(0, 5).map((notif) => (
                  <li key={notif.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (!notif.is_read && notificationService.markAsRead) {
                          setNotifsData((prev) =>
                            (prev ?? []).map((item) =>
                              item.id === notif.id ? { ...item, is_read: true } : item,
                            ),
                          );
                          void notificationService.markAsRead(notif.id);
                        }
                        if (notif.complaint_id) {
                          navigate(`/citizen/complaints/${notif.complaint_id}`);
                        } else {
                          navigate('/notifications');
                        }
                      }}
                      className={`w-full cursor-pointer rounded-lg border p-3 text-left text-xs transition-colors hover:border-teal-300 ${
                        notif.is_read
                          ? 'border-slate-200 bg-white'
                          : 'border-teal-200 bg-teal-50/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-navy-900">{notif.title}</p>
                        {!notif.is_read ? <Badge variant="teal">New</Badge> : null}
                      </div>
                      <p className="mt-1 text-slate-600">{notif.message}</p>
                      <p className="mt-1 text-[11px] text-slate-400">
                        {formatDateTime(notif.created_at)}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Complaint Status Timeline */}
      <Card>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-teal-600" />
              Complaint Status Timeline
            </CardTitle>
            <CardDescription>
              {activeComplaint
                ? `Audit history for ${activeComplaint.complaint_number} — ${activeComplaint.title}`
                : 'Submit or select a complaint to inspect its step-by-step resolution timeline.'}
            </CardDescription>
          </div>
          {activeComplaint ? (
            <Link to={`/citizen/complaints/${activeComplaint.id}`}>
              <Button variant="outline" size="sm">
                Open Full Ticket
              </Button>
            </Link>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-4">
          {activeComplaint &&
          (activeComplaint.supervisor_verification_status === 'approved' ||
            activeComplaint.supervisor_verification_status === 'rejected' ||
            Boolean(activeComplaint.supervisor_verification_remarks) ||
            visibleProofs.length > 0) ? (
            <div
              data-testid="dashboard-supervisor-summary"
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold uppercase text-slate-500">
                  Supervisor Verification &amp; Resolution Proof
                </p>
                <ComplaintStatusBadge
                  status={activeComplaint.status}
                  supervisorVerificationStatus={activeComplaint.supervisor_verification_status}
                />
              </div>
              {activeComplaint.supervisor_verification_remarks ? (
                <p className="text-sm text-slate-800">
                  {activeComplaint.supervisor_verification_remarks}
                </p>
              ) : null}
              {activeComplaint.supervisor_verified_at ? (
                <p className="text-slate-500">
                  Verified / Reviewed at {formatDateTime(activeComplaint.supervisor_verified_at)}
                </p>
              ) : null}
              {visibleProofs.length > 0 ? (
                <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
                  {visibleProofs.map((img) =>
                    img.signedUrl ? (
                      <img
                        key={img.id}
                        src={img.signedUrl}
                        alt="Officer resolution proof"
                        className="h-20 w-full rounded-lg border border-slate-200 object-cover"
                      />
                    ) : null,
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
          {!activeComplaint ? (
            <EmptyState
              title="No complaint selected"
              description="Your latest complaint timeline will appear here as soon as you submit a grievance."
            />
          ) : isLoadingTimeline ? (
            <LoadingState message="Loading status timeline..." className="py-6" />
          ) : visibleTimeline.length === 0 ? (
            <EmptyState
              title="Awaiting first status transition"
              description="Timeline events are logged automatically as your complaint moves from submission to resolution."
            />
          ) : (
            <ol className="relative ml-3 space-y-4 border-l-2 border-slate-200 pl-6">
              {visibleTimeline.map((event) => (
                <li key={event.id} className="relative">
                  <span className="absolute -left-[31px] top-1 h-3 w-3 rounded-full border-2 border-white bg-teal-600" />
                  <div className="flex flex-wrap items-center gap-2">
                    <ComplaintStatusBadge status={event.new_status} />
                    <span className="text-xs text-slate-400">
                      {formatDateTime(event.created_at)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-slate-700">
                    {event.remarks || `Status transitioned to ${event.new_status.replace('_', ' ')}`}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      {/* Quick Portal Shortcuts */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Link to="/citizen/submit" className="block">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <FilePlus2 className="mb-1 h-5 w-5 text-teal-600" />
              <CardTitle>Submit a New Civic Complaint</CardTitle>
              <CardDescription>
                4-step guided intake with drag-and-drop photos, interactive map pin, and automated
                AI routing.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
        <Link to="/citizen/map" className="block">
          <Card className="h-full transition-colors hover:border-teal-500">
            <CardHeader>
              <MapPin className="mb-1 h-5 w-5 text-navy-700" />
              <CardTitle>Civic Ward &amp; Complaint Map</CardTitle>
              <CardDescription>
                Inspect municipal ward polygons and your mapped complaints on OpenStreetMap.
              </CardDescription>
            </CardHeader>
          </Card>
        </Link>
      </div>
    </div>
  );
}
