import { useCallback, useMemo, useState } from 'react';
import { Eye, RefreshCw, Search, UserCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { SlaBadge } from '@/components/common/SlaBadge';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { isOpenOverdue, type ScopedOfficerSummary } from '@/lib/governanceMetrics';
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import { governanceService } from '@/services/governanceService';
import { wardService } from '@/services/wardService';
import type { Complaint, ComplaintSeverity, ComplaintStatus } from '@/types';

const ALL_STATUSES: ComplaintStatus[] = [
  'submitted',
  'triaged',
  'assigned',
  'accepted',
  'in_progress',
  'awaiting_verification',
  'on_hold',
  'escalated',
  'resolved',
  'closed',
  'reopened',
  'rejected',
];

type PresetView = 'all' | 'pending' | 'high_priority' | 'overdue' | 'review_work' | 'reassignments';

export function DepartmentComplaintsPage() {
  const { session, profile } = useAuth();
  const departmentId = profile?.officer?.department_id;
  const actorUserId = profile?.id ?? '';
  const accessToken = session?.access_token ?? '';

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [searchQuery, setSearchQuery] = useState('');
  const [preset, setPreset] = useState<PresetView>('all');
  const [statusFilter, setStatusFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [wardFilter, setWardFilter] = useState('');
  const [selectedOfficerByComplaint, setSelectedOfficerByComplaint] = useState<
    Record<string, string>
  >({});
  const [assigningId, setAssigningId] = useState<string | null>(null);

  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(250), []);
  const officersQuery = useCallback(() => governanceService.listScopedOfficers(), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);

  const {
    data: complaintsData,
    error,
    isLoading,
    refetch: refetchComplaints,
  } = useAsyncQuery(complaintsQuery, { enabled: Boolean(departmentId) });
  const { data: officersData, refetch: refetchOfficers } = useAsyncQuery(officersQuery, {
    enabled: Boolean(departmentId),
  });
  const { data: wardsData } = useAsyncQuery(wardsQuery, { enabled: Boolean(departmentId) });

  const complaints = useMemo(() => complaintsData ?? [], [complaintsData]);
  const fieldOfficers = useMemo(
    () => (officersData ?? []).filter((o) => o.role === 'officer' && o.is_active),
    [officersData],
  );
  const officerById = useMemo(
    () => new Map(fieldOfficers.map((o) => [o.id, o])),
    [fieldOfficers],
  );
  const wards = useMemo(() => wardsData ?? [], [wardsData]);
  const wardById = useMemo(() => new Map(wards.map((w) => [w.id, w])), [wards]);

  const handleRefresh = () => {
    setNowMs(Date.now());
    refetchComplaints();
    refetchOfficers();
  };

  const filteredComplaints = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return complaints.filter((c) => {
      if (preset === 'pending' && !['submitted', 'triaged', 'assigned'].includes(c.status)) {
        return false;
      }
      if (preset === 'high_priority' && (c.severity !== 'High' || ['closed', 'rejected', 'resolved'].includes(c.status))) {
        return false;
      }
      if (preset === 'overdue' && !isOpenOverdue(c, nowMs)) {
        return false;
      }
      if (preset === 'review_work' && !['resolved', 'awaiting_verification'].includes(c.status)) {
        return false;
      }
      if (preset === 'reassignments' && !c.reassignment_requested) {
        return false;
      }

      if (statusFilter && c.status !== statusFilter) return false;
      if (severityFilter && c.severity !== severityFilter) return false;
      if (wardFilter && c.ward_id !== wardFilter) return false;

      if (q) {
        const matchNum = c.complaint_number.toLowerCase().includes(q);
        const matchTitle = c.title.toLowerCase().includes(q);
        const matchDesc = c.description.toLowerCase().includes(q);
        if (!matchNum && !matchTitle && !matchDesc) return false;
      }

      return true;
    });
  }, [complaints, preset, statusFilter, severityFilter, wardFilter, searchQuery, nowMs]);

  const handleQuickAssign = async (complaint: Complaint) => {
    const officerId =
      selectedOfficerByComplaint[complaint.id] ?? complaint.assigned_officer_id ?? '';
    const targetOfficer: ScopedOfficerSummary | undefined = officerById.get(officerId);

    if (!targetOfficer || !actorUserId) {
      toast.error('Select an active department officer to assign.');
      return;
    }

    setAssigningId(complaint.id);
    const res = await governanceService.assignOrReassignComplaint({
      complaint,
      targetOfficer,
      actorUserId,
      reason: complaint.reassignment_requested
        ? 'Approved reassignment and allocated department officer.'
        : 'Assigned by Department Head.',
      accessToken,
    });
    setAssigningId(null);

    if (res.error) {
      toast.error(res.error);
      return;
    }

    toast.success(`Assigned ${complaint.complaint_number} to ${targetOfficer.full_name}.`);
    handleRefresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Department Complaint Queue"
        description="View all department complaints, assign or reassign officers within authorized scope, and review completed work."
        actions={
          <Button variant="outline" size="sm" onClick={handleRefresh}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      />

      {/* Preset Tabs + Search & Filters */}
      <Card>
        <CardContent className="space-y-4 pt-5">
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['all', 'All Department Tickets'],
                ['pending', 'Pending'],
                ['high_priority', 'High Priority'],
                ['overdue', 'Overdue SLA'],
                ['review_work', 'Completed Work Review'],
                ['reassignments', 'Reassignment Requests'],
              ] as Array<[PresetView, string]>
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                size="sm"
                variant={preset === key ? 'primary' : 'outline'}
                onClick={() => setPreset(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="relative sm:col-span-2">
              <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
              <Input
                aria-label="Search department complaints"
                placeholder="Search complaint #, title, or description..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
              />
            </div>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="">All Statuses</option>
              {ALL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st.replace('_', ' ')}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by severity"
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as ComplaintSeverity | '')}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="">All Severities</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Low">Low</option>
            </select>

            <select
              aria-label="Filter by ward"
              value={wardFilter}
              onChange={(e) => setWardFilter(e.target.value)}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="">All Wards</option>
              {wards.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.ward_number} — {w.ward_name}
                </option>
              ))}
            </select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Scoped Department Tickets ({filteredComplaints.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {!departmentId ? (
            <EmptyState
              title="Department Not Assigned"
              description="Link an `officers` record with `department_id` in Supabase to load department tickets."
            />
          ) : isLoading ? (
            <LoadingState message="Loading department queue..." />
          ) : error ? (
            <ErrorState message={error} onRetry={handleRefresh} />
          ) : filteredComplaints.length === 0 ? (
            <EmptyState
              title="No matching department tickets"
              description="Adjust your search/filters or check back when new complaints are routed."
            />
          ) : (
            <div className="space-y-3">
              {filteredComplaints.map((item) => {
                const currentOfficer = item.assigned_officer_id
                  ? officerById.get(item.assigned_officer_id)
                  : undefined;
                const ward = item.ward_id ? wardById.get(item.ward_id) : undefined;
                const selectVal =
                  selectedOfficerByComplaint[item.id] ?? item.assigned_officer_id ?? '';

                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-3 rounded-lg border border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div className="space-y-1">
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
                        <span className="font-mono font-semibold text-teal-700">
                          {item.complaint_number}
                        </span>{' '}
                        • {item.category}
                        {ward ? ` • ${ward.ward_number}` : ''}
                        {currentOfficer ? ` • Assigned: ${currentOfficer.full_name}` : ' • Unassigned'}
                        {item.due_at ? ` • SLA: ${formatDateTime(item.due_at)}` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <ComplaintSeverityBadge severity={item.severity} />
                      <ComplaintStatusBadge status={item.status} />
                      <SlaBadge
                        dueAt={item.due_at}
                        status={item.status}
                        resolvedAt={item.resolved_at}
                        nowMs={nowMs}
                      />

                      <select
                        aria-label={`Assign officer for ${item.complaint_number}`}
                        value={selectVal}
                        onChange={(e) =>
                          setSelectedOfficerByComplaint((prev) => ({
                            ...prev,
                            [item.id]: e.target.value,
                          }))
                        }
                        className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-navy-900"
                      >
                        <option value="">Select officer...</option>
                        {fieldOfficers.map((off) => (
                          <option key={off.id} value={off.id}>
                            {off.full_name} ({off.availability_status.replace('_', ' ')})
                          </option>
                        ))}
                      </select>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={assigningId === item.id || !selectVal}
                        onClick={() => void handleQuickAssign(item)}
                      >
                        <UserCheck className="h-3.5 w-3.5" />
                        {assigningId === item.id ? 'Assigning...' : 'Assign'}
                      </Button>

                      <Link to={`/department/complaints/${item.id}`}>
                        <Button variant="primary" size="sm">
                          <Eye className="h-3.5 w-3.5" />
                          Manage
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
    </div>
  );
}
