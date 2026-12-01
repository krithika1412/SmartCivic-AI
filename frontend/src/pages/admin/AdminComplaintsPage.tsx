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
import { formatDateTime } from '@/lib/utils';
import { complaintService } from '@/services/complaintService';
import { routingService } from '@/services/routingService';
import { wardService } from '@/services/wardService';
import type { ComplaintStatus } from '@/types';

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

export function AdminComplaintsPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [dupFilter, setDupFilter] = useState('');

  const complaintsQuery = useCallback(() => complaintService.listScopedComplaints(250), []);
  const deptsQuery = useCallback(() => routingService.listDepartments(), []);
  const wardsQuery = useCallback(() => wardService.listWards(), []);

  const {
    data: complaintsData,
    error,
    isLoading,
    refetch,
  } = useAsyncQuery(complaintsQuery);
  const { data: deptsData } = useAsyncQuery(deptsQuery);
  const { data: wardsData } = useAsyncQuery(wardsQuery);

  const complaints = useMemo(() => complaintsData ?? [], [complaintsData]);
  const departments = useMemo(() => deptsData ?? [], [deptsData]);
  const wards = useMemo(() => wardsData ?? [], [wardsData]);

  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const wardMap = useMemo(() => new Map(wards.map((w) => [w.id, w])), [wards]);
  const categoryOptions = useMemo(
    () => Array.from(new Set(complaints.map((c) => c.category))).sort(),
    [complaints],
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return complaints.filter((c) => {
      if (categoryFilter && c.category !== categoryFilter) return false;
      if (severityFilter && c.severity !== severityFilter) return false;
      if (statusFilter && c.status !== statusFilter) return false;
      if (deptFilter && c.assigned_department_id !== deptFilter) return false;
      if (dupFilter && (c.duplicate_review_status ?? 'none') !== dupFilter) return false;
      if (q) {
        const hit =
          c.complaint_number.toLowerCase().includes(q) ||
          c.title.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [complaints, searchQuery, categoryFilter, severityFilter, statusFilter, deptFilter, dupFilter]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Admin Complaint Management"
        description="Inspect all city complaints, audit AI analysis & routing, reassign, override severity, correct category, and review duplicates."
        badge={<Badge variant="navy">Full Governance</Badge>}
        actions={
          <Button variant="outline" size="sm" onClick={refetch}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      />

      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400" />
            <Input
              aria-label="Search all complaints"
              placeholder="Search complaint #, title, or description..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
          </div>

          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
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
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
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
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          >
            <option value="">All Statuses</option>
            {ALL_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st.replace('_', ' ')}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by department"
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          >
            <option value="">All Departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.department_name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by duplicate review"
            value={dupFilter}
            onChange={(e) => setDupFilter(e.target.value)}
            className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          >
            <option value="">All Duplicate States</option>
            <option value="suggested_review">Suggested Duplicate Review</option>
            <option value="confirmed_duplicate">Confirmed Duplicate</option>
            <option value="linked_primary">Linked Primary</option>
          </select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>All Complaints ({filtered.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingState message="Loading city complaints..." />
          ) : error ? (
            <ErrorState message={error} onRetry={refetch} />
          ) : filtered.length === 0 ? (
            <EmptyState
              title="No matching complaints"
              description="Adjust your search or filter criteria."
            />
          ) : (
            <div className="space-y-3">
              {filtered.map((item) => {
                const dept = item.assigned_department_id
                  ? deptMap.get(item.assigned_department_id)
                  : undefined;
                const ward = item.ward_id ? wardMap.get(item.ward_id) : undefined;
                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 p-3.5 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium text-navy-900">{item.title}</p>
                        {(item.supporting_reports_count ?? 0) > 0 ? (
                          <Badge variant="teal">
                            <Users className="h-3 w-3" />
                            {item.supporting_reports_count} supporting
                          </Badge>
                        ) : null}
                        {item.duplicate_review_status === 'suggested_review' ? (
                          <Badge variant="warning">Duplicate Review</Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-slate-500">
                        <span className="font-mono font-semibold text-teal-700">
                          {item.complaint_number}
                        </span>{' '}
                        • {item.category}
                        {dept ? ` • ${dept.department_code}` : ''}
                        {ward ? ` • ${ward.ward_number}` : ''} •{' '}
                        {formatDateTime(item.created_at)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <ComplaintSeverityBadge severity={item.severity} />
                      <ComplaintStatusBadge status={item.status} />
                      <Link to={`/admin/complaints/${item.id}`}>
                        <Button variant="primary" size="sm">
                          <Eye className="h-3.5 w-3.5" />
                          Audit &amp; Manage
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
