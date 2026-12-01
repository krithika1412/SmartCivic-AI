import { useCallback, useMemo, useState } from 'react';
import { Eye, RefreshCw, Search, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { ComplaintSeverityBadge, ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import { SlaBadge } from '@/components/common/SlaBadge';
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import { wardService } from '@/services/wardService';
import type { ComplaintSeverity, ComplaintStatus } from '@/types';

const SEVERITY_RANK: Record<ComplaintSeverity, number> = {
  High: 3,
  Medium: 2,
  Low: 1,
};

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

type SortOption = 'priority' | 'sla_deadline' | 'newest';

export function OfficerQueuePage() {
  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(100), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);

  const { data, error, isLoading, refetch } = useAsyncQuery(complaintsQuery);
  const { data: wardsData } = useAsyncQuery(wardsQuery);

  const complaints = useMemo(() => data ?? [], [data]);
  const wards = useMemo(() => wardsData ?? [], [wardsData]);
  const wardMap = useMemo(() => new Map(wards.map((w) => [w.id, w])), [wards]);

  const [nowMs, setNowMs] = useState(() => Date.now());

  // Search & Filter controls
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [wardFilter, setWardFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('priority');

  const categoryOptions = useMemo(
    () => Array.from(new Set(complaints.map((c) => c.category))).sort(),
    [complaints],
  );

  const filteredAndSorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const filtered = complaints.filter((c) => {
      if (categoryFilter && c.category !== categoryFilter) return false;
      if (severityFilter && c.severity !== severityFilter) return false;
      if (statusFilter && c.status !== statusFilter) return false;
      if (wardFilter && c.ward_id !== wardFilter) return false;
      if (dateFilter && !c.created_at.startsWith(dateFilter)) return false;

      if (q) {
        const matchNum = c.complaint_number.toLowerCase().includes(q);
        const matchTitle = c.title.toLowerCase().includes(q);
        const matchDesc = c.description.toLowerCase().includes(q);
        if (!matchNum && !matchTitle && !matchDesc) return false;
      }

      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'priority') {
        const sevDiff = (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0);
        if (sevDiff !== 0) return sevDiff;
        const riskDiff = (b.risk_score ?? 0) - (a.risk_score ?? 0);
        if (riskDiff !== 0) return riskDiff;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
      if (sortBy === 'sla_deadline') {
        const aDue = a.due_at ? new Date(a.due_at).getTime() : Number.MAX_SAFE_INTEGER;
        const bDue = b.due_at ? new Date(b.due_at).getTime() : Number.MAX_SAFE_INTEGER;
        return aDue - bDue;
      }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }, [
    complaints,
    searchQuery,
    categoryFilter,
    severityFilter,
    statusFilter,
    wardFilter,
    dateFilter,
    sortBy,
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Officer Assigned Queue"
        description="Search, filter, sort by priority or SLA deadline, and execute resolution actions."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNowMs(Date.now());
              refetch();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      />

      {/* Search, Filter & Sort Toolbar */}
      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
            <Input
              aria-label="Search complaint number or description"
              placeholder="Search complaint # (SC-2026-...) or description..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
          </div>

          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="">All Categories</option>
            {categoryOptions.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="">All Severities</option>
            <option value="High">High</option>
            <option value="Medium">Medium</option>
            <option value="Low">Low</option>
          </select>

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

          <Input
            type="date"
            aria-label="Filter by date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
          />

          <select
            aria-label="Sort complaints"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-navy-900"
          >
            <option value="priority">Sort: Priority (High → Low)</option>
            <option value="sla_deadline">Sort: SLA Deadline (Earliest)</option>
            <option value="newest">Sort: Newest First</option>
          </select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Work Orders in Scope ({filteredAndSorted.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading officer queue..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : filteredAndSorted.length === 0 ? (
            <EmptyState
              title="No matching complaints in queue"
              description="Try adjusting your filters or check back when new complaints are routed to your ward."
            />
          ) : (
            <div className="space-y-3">
              {filteredAndSorted.map((item) => {
                const ward = item.ward_id ? wardMap.get(item.ward_id) : null;
                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 p-3.5 sm:flex-row sm:items-center"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium text-navy-900">{item.title}</p>
                        {(item.supporting_reports_count ?? 0) > 0 ? (
                          <Badge variant="teal">
                            <Users className="h-3 w-3" />
                            {item.supporting_reports_count} supporting
                          </Badge>
                        ) : null}
                        {item.duplicate_review_status === 'suggested_review' ? (
                          <Badge variant="warning">Duplicate Suggestion</Badge>
                        ) : null}
                        {item.reassignment_requested ? (
                          <Badge variant="warning">Reassignment Requested</Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-slate-500">
                        <span className="font-mono font-medium text-teal-700">
                          {item.complaint_number}
                        </span>{' '}
                        • {item.category}
                        {ward ? ` • ${ward.ward_number}` : ''}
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
                      <Link to={`/officer/queue/${item.id}`}>
                        <Button variant="outline" size="sm">
                          <Eye className="h-3.5 w-3.5" />
                          Inspect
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
