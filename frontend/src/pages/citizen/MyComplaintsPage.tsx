import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Eye,
  FilePlus2,
  HandHelping,
  Image as ImageIcon,
  MapPin,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { supabase } from '@/lib/supabase';
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import { notificationService } from '@/services/notificationService';
import { routingService } from '@/services/routingService';
import { wardService } from '@/services/wardService';
import type { ComplaintStatus } from '@/types';

const PAGE_SIZE = 10;
let myComplaintsChannelSeq = 0;

const STATUS_OPTIONS: Array<{ value: ComplaintStatus; label: string }> = [
  { value: 'submitted', label: 'Submitted' },
  { value: 'triaged', label: 'Triaged' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'awaiting_verification', label: 'Pending Supervisor Verification' },
  { value: 'on_hold', label: 'On Hold' },
  { value: 'escalated', label: 'Escalated' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'closed', label: 'Verified & Completed (Closed)' },
  { value: 'reopened', label: 'Reopened – Verification Rejected' },
  { value: 'rejected', label: 'Rejected' },
];

export function MyComplaintsPage() {
  const { profile, session } = useAuth();
  const userId = profile?.id;

  const query = useCallback(
    () => complaintService.listMyComplaints(userId ?? ''),
    [userId],
  );
  const { data, error, isLoading, refetch } = useAsyncQuery(query, {
    enabled: Boolean(userId),
  });
  const complaints = useMemo(() => data ?? [], [data]);

  const categoriesQuery = useCallback(() => complaintService.listCategories(), []);
  const { data: categoriesData } = useAsyncQuery(categoriesQuery);

  const departmentsQuery = useCallback(async () => {
    if (!routingService.listDepartments) {
      return { data: [], error: null };
    }
    try {
      return await routingService.listDepartments();
    } catch {
      return { data: [], error: null };
    }
  }, []);
  const { data: departmentsData } = useAsyncQuery(departmentsQuery);

  const wardsQuery = useCallback(async () => {
    if (!wardService.listWards) {
      return { data: [], error: null };
    }
    try {
      return await wardService.listWards();
    } catch {
      return { data: [], error: null };
    }
  }, []);
  const { data: wardsData } = useAsyncQuery(wardsQuery);

  const zonesQuery = useCallback(async () => {
    if (!wardService.listZones) {
      return { data: [], error: null };
    }
    try {
      return await wardService.listZones();
    } catch {
      return { data: [], error: null };
    }
  }, []);
  const { data: zonesData } = useAsyncQuery(zonesQuery);

  const [thumbnailsByComplaint, setThumbnailsByComplaint] = useState<Record<string, string>>({});

  useEffect(() => {
    if (complaints.length === 0 || !complaintService.listCitizenMediaThumbnails) {
      return;
    }
    let active = true;
    const ids = complaints.map((c) => c.id);
    complaintService
      .listCitizenMediaThumbnails(ids)
      .then((map) => {
        if (!active || !map) return;
        setThumbnailsByComplaint(map);
      })
      .catch(() => {
        // Non-blocking: cards still render without thumbnail preview
      });
    return () => {
      active = false;
    };
  }, [complaints]);

  // Realtime subscription so newly submitted/updated complaints appear automatically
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
    myComplaintsChannelSeq += 1;
    const channelName = `citizen-complaints:${userId}:${myComplaintsChannelSeq}`;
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
          refetch();
        },
      );
      channel.subscribe();
    } catch {
      // Realtime failures never crash complaint history rendering
    }

    return () => {
      if (channel && typeof client.removeChannel === 'function') {
        void client.removeChannel(channel);
      }
    };
  }, [userId, refetch]);

  useEffect(() => {
    if (!userId || typeof notificationService.subscribeToUserNotifications !== 'function') {
      return;
    }
    return notificationService.subscribeToUserNotifications(
      userId,
      () => {
        refetch();
      },
      profile?.role,
    );
  }, [userId, profile?.role, refetch]);

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [sortOrder, setSortOrder] = useState<'latest' | 'oldest'>('latest');
  const [currentPage, setCurrentPage] = useState(1);

  // Support / corroborate an existing complaint by complaint number
  const [showSupportForm, setShowSupportForm] = useState(false);
  const [supportNumber, setSupportNumber] = useState('');
  const [supportDetails, setSupportDetails] = useState('');
  const [isSupporting, setIsSupporting] = useState(false);

  const departmentById = useMemo(() => {
    const map = new Map<string, string>();
    for (const dept of departmentsData ?? []) {
      map.set(dept.id, `${dept.department_name} (${dept.department_code})`);
    }
    return map;
  }, [departmentsData]);

  const wardById = useMemo(() => {
    const map = new Map<string, { ward_number: string; ward_name: string }>();
    for (const ward of wardsData ?? []) {
      map.set(ward.id, { ward_number: ward.ward_number, ward_name: ward.ward_name });
    }
    return map;
  }, [wardsData]);

  const zoneById = useMemo(() => {
    const map = new Map<string, string>();
    for (const zone of zonesData ?? []) {
      map.set(zone.id, zone.zone_name);
    }
    return map;
  }, [zonesData]);

  const categoryOptions = useMemo(() => {
    const names = new Set<string>();
    for (const cat of categoriesData ?? []) names.add(cat.category_name);
    for (const c of complaints) names.add(c.category);
    return Array.from(names).sort();
  }, [categoriesData, complaints]);

  const filteredComplaints = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    const list = complaints.filter((c) => {
      if (statusFilter && c.status !== statusFilter) return false;
      if (categoryFilter && c.category !== categoryFilter) return false;
      if (term) {
        const matchesNumber = c.complaint_number.toLowerCase().includes(term);
        const matchesTitle = c.title.toLowerCase().includes(term);
        const matchesAddress = (c.address ?? '').toLowerCase().includes(term);
        if (!matchesNumber && !matchesTitle && !matchesAddress) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      const aTime = new Date(a.created_at).getTime();
      const bTime = new Date(b.created_at).getTime();
      return sortOrder === 'latest' ? bTime - aTime : aTime - bTime;
    });
  }, [complaints, searchTerm, statusFilter, categoryFilter, sortOrder]);

  const totalPages = Math.max(1, Math.ceil(filteredComplaints.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedComplaints = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredComplaints.slice(start, start + PAGE_SIZE);
  }, [filteredComplaints, safePage]);

  const handleSupportIncident = async (event: FormEvent) => {
    event.preventDefault();
    if (!session?.access_token) {
      toast.error('You must be signed in to support an existing complaint.');
      return;
    }
    if (!supportNumber.trim() || supportDetails.trim().length < 5) {
      toast.error('Enter a valid complaint number and supporting details.');
      return;
    }

    setIsSupporting(true);
    const res = await complaintService.corroborateComplaint(
      supportNumber.trim(),
      supportDetails.trim(),
      session.access_token,
    );
    setIsSupporting(false);

    if (res.error || !res.data) {
      toast.error(res.error ?? 'Unable to attach supporting report.');
      return;
    }

    toast.success(res.data.message);
    setSupportNumber('');
    setSupportDetails('');
    setShowSupportForm(false);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="My Complaints"
        description="Search by complaint number, filter by status or category, and inspect live department updates."
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowSupportForm((prev) => !prev)}
            >
              <HandHelping className="h-4 w-4" />
              Support Existing Incident
            </Button>
            <Button variant="outline" size="sm" onClick={refetch}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            <Link to="/citizen/submit">
              <Button variant="accent" size="sm">
                <FilePlus2 className="h-4 w-4" />
                Submit Complaint
              </Button>
            </Link>
          </>
        }
      />

      {showSupportForm ? (
        <Card className="border-teal-200 bg-teal-50/30">
          <CardHeader>
            <CardTitle>Report Same Incident / Support Existing Complaint</CardTitle>
            <CardDescription>
              Already know an active complaint number (e.g. SC-2026-00001) for the same civic issue?
              Attach a supporting observation to elevate its community impact without filing a
              duplicate ticket.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSupportIncident} className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="support-number">Existing Complaint Number</Label>
                <Input
                  id="support-number"
                  value={supportNumber}
                  onChange={(e) => setSupportNumber(e.target.value)}
                  placeholder="SC-2026-00001"
                  required
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="support-details">Additional Observation</Label>
                <Input
                  id="support-details"
                  value={supportDetails}
                  onChange={(e) => setSupportDetails(e.target.value)}
                  placeholder="Describe what you observed at the same location..."
                  required
                />
              </div>
              <div className="flex items-center gap-2 sm:col-span-3">
                <Button type="submit" variant="primary" size="sm" disabled={isSupporting}>
                  {isSupporting ? 'Submitting...' : 'Submit Supporting Report'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowSupportForm(false)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {/* Search, Filters & Sort */}
      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
            <Input
              aria-label="Search by complaint number or title"
              placeholder="Search by complaint # (e.g. SC-2026-00001), title, or address..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCurrentPage(1);
              }}
              className="pl-9"
            />
          </div>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
          >
            <option value="">All Statuses</option>
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
          >
            <option value="">All Categories</option>
            {categoryOptions.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
          <select
            aria-label="Sort complaints"
            value={sortOrder}
            onChange={(e) => {
              setSortOrder(e.target.value as 'latest' | 'oldest');
              setCurrentPage(1);
            }}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
          >
            <option value="latest">Sort: Latest First</option>
            <option value="oldest">Sort: Oldest First</option>
          </select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>Complaint History ({filteredComplaints.length})</CardTitle>
          {filteredComplaints.length > 0 ? (
            <p className="text-xs text-slate-500">
              Showing {(safePage - 1) * PAGE_SIZE + 1}–
              {Math.min(safePage * PAGE_SIZE, filteredComplaints.length)} of{' '}
              {filteredComplaints.length}
            </p>
          ) : null}
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading your complaints..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : filteredComplaints.length === 0 ? (
            <EmptyState
              title={complaints.length === 0 ? 'No complaints found' : 'No matching complaints'}
              description={
                complaints.length === 0
                  ? 'You do not have any complaints recorded in Supabase yet.'
                  : 'Try clearing your search query or status/category filters.'
              }
              action={
                complaints.length === 0 ? (
                  <Link to="/citizen/submit">
                    <Button variant="primary" size="sm">
                      Submit Your First Complaint
                    </Button>
                  </Link>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchTerm('');
                      setStatusFilter('');
                      setCategoryFilter('');
                    }}
                  >
                    Clear Filters
                  </Button>
                )
              }
            />
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3">
                {paginatedComplaints.map((c) => {
                  const thumbUrl = thumbnailsByComplaint[c.id];
                  const wardInfo = c.ward_id ? wardById.get(c.ward_id) : null;
                  const zoneName = c.zone_id ? zoneById.get(c.zone_id) : null;
                  const deptLabel = c.assigned_department_id
                    ? (departmentById.get(c.assigned_department_id) ?? 'Assigned Department')
                    : 'Awaiting Department Assignment';
                  const locationText =
                    c.address ||
                    (typeof c.latitude === 'number' && typeof c.longitude === 'number'
                      ? `${c.latitude.toFixed(4)}, ${c.longitude.toFixed(4)}`
                      : 'Location recorded');

                  return (
                    <article
                      key={c.id}
                      className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-teal-300 sm:flex-row sm:items-start"
                    >
                      <div className="flex min-w-0 flex-1 gap-3.5">
                        <div className="hidden h-20 w-24 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 sm:flex sm:items-center sm:justify-center">
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={`Evidence for ${c.complaint_number}`}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <ImageIcon className="h-5 w-5 text-slate-300" />
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-teal-700">
                              {c.complaint_number}
                            </span>
                            <ComplaintSeverityBadge severity={c.severity} />
                            <ComplaintStatusBadge
                              status={c.status}
                              supervisorVerificationStatus={c.supervisor_verification_status}
                            />
                          </div>

                          <h3 className="truncate text-sm font-semibold text-navy-900">
                            {c.title}
                          </h3>

                          <p className="text-xs text-slate-600">
                            <span className="font-medium text-slate-800">{c.category}</span>
                            {c.subcategory ? ` • ${c.subcategory}` : ''}
                          </p>
                          {c.supervisor_verification_remarks ? (
                            <p className="text-xs text-slate-700">
                              <span className="font-medium">Supervisor remarks:</span>{' '}
                              {c.supervisor_verification_remarks}
                              {c.supervisor_verified_at
                                ? ` • Reviewed ${formatDateTime(c.supervisor_verified_at)}`
                                : ''}
                            </p>
                          ) : null}

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs text-slate-500">
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="h-3.5 w-3.5 text-slate-400" />
                              {formatDateTime(c.created_at)}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3.5 w-3.5 text-slate-400" />
                              {locationText}
                            </span>
                            <span>
                              {wardInfo
                                ? `Ward ${wardInfo.ward_number} (${wardInfo.ward_name})`
                                : 'Ward pending'}
                              {zoneName ? ` • ${zoneName}` : ''}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Building2 className="h-3.5 w-3.5 text-slate-400" />
                              {deptLabel}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center justify-end gap-2 self-end sm:self-center">
                        <Link to={`/citizen/complaints/${c.id}`}>
                          <Button variant="outline" size="sm">
                            <Eye className="h-3.5 w-3.5" />
                            View
                          </Button>
                        </Link>
                      </div>
                    </article>
                  );
                })}
              </div>

              {totalPages > 1 ? (
                <div className="flex items-center justify-between border-t border-slate-200 pt-4 text-xs text-slate-600">
                  <span>
                    Page {safePage} of {totalPages}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={safePage <= 1}
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Previous
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={safePage >= totalPages}
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
