import { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  Printer,
  RefreshCw,
  RotateCcw,
  Star,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { toast } from 'sonner';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { LoadingState } from '@/components/common/LoadingState';
import { PageHeader } from '@/components/common/PageHeader';
import { ComplaintStatusBadge } from '@/components/common/StatusBadge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { InfoTooltip } from '@/components/ui/tooltip';
import { useAuth } from '@/contexts/AuthContext';
import { useAsyncQuery } from '@/hooks/useAsyncQuery';
import {
  buildCategoryBarData,
  buildComplaintsCsv,
  buildDepartmentPerformanceReport,
  buildMonthlyTrends,
  buildSeverityDonutData,
  buildStatusDistributionData,
  buildSummaryTableCsv,
  buildWardPerformanceReport,
  computeCivicKpis,
  filterAnalyticsComplaints,
  triggerCsvDownload,
  type AnalyticsFilterState,
} from '@/lib/civicAnalytics';
import { formatDateTime } from '@/lib/utils';
import { analyticsService } from '@/services/analyticsService';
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

type ReportTab = 'monthly' | 'department' | 'ward' | 'high_priority';

interface CivicAnalyticsReportModuleProps {
  title: string;
  description: string;
  badgeLabel: string;
}

const EMPTY_FILTERS: AnalyticsFilterState = {
  dateFrom: '',
  dateTo: '',
  wardId: '',
  zoneId: '',
  departmentId: '',
  category: '',
  severity: '',
  status: '',
};

export function CivicAnalyticsReportModule({
  title,
  description,
  badgeLabel,
}: CivicAnalyticsReportModuleProps) {
  const { profile } = useAuth();
  const role = profile?.role;

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [filters, setFilters] = useState<AnalyticsFilterState>(EMPTY_FILTERS);
  const [activeReportTab, setActiveReportTab] = useState<ReportTab>('monthly');

  const query = useCallback(() => analyticsService.getAnalyticsDataset(role), [role]);
  const { data, error, isLoading, refetch } = useAsyncQuery(query, {
    enabled: Boolean(role),
  });

  const allComplaints = useMemo(() => data?.complaints ?? [], [data?.complaints]);
  const feedbacks = useMemo(() => data?.feedbacks ?? [], [data?.feedbacks]);
  const departments = useMemo(() => data?.departments ?? [], [data?.departments]);
  const wards = useMemo(() => data?.wards ?? [], [data?.wards]);
  const zones = useMemo(() => data?.zones ?? [], [data?.zones]);

  const handleRefresh = () => {
    setNowMs(Date.now());
    refetch();
  };

  const categoryOptions = useMemo(
    () => Array.from(new Set(allComplaints.map((c) => c.category))).sort(),
    [allComplaints],
  );

  const visibleWards = useMemo(
    () => (filters.zoneId ? wards.filter((w) => w.zone_id === filters.zoneId) : wards),
    [wards, filters.zoneId],
  );

  const filteredComplaints = useMemo(
    () => filterAnalyticsComplaints(allComplaints, filters),
    [allComplaints, filters],
  );

  const kpis = useMemo(
    () => computeCivicKpis(filteredComplaints, feedbacks, nowMs),
    [filteredComplaints, feedbacks, nowMs],
  );
  const categoryBarData = useMemo(
    () => buildCategoryBarData(filteredComplaints),
    [filteredComplaints],
  );
  const severityDonutData = useMemo(
    () => buildSeverityDonutData(filteredComplaints),
    [filteredComplaints],
  );
  const monthlyTrends = useMemo(
    () => buildMonthlyTrends(filteredComplaints, nowMs),
    [filteredComplaints, nowMs],
  );
  const wardReport = useMemo(
    () => buildWardPerformanceReport(filteredComplaints, wards, zones, nowMs),
    [filteredComplaints, wards, zones, nowMs],
  );
  const deptReport = useMemo(
    () => buildDepartmentPerformanceReport(filteredComplaints, departments, nowMs),
    [filteredComplaints, departments, nowMs],
  );
  const statusData = useMemo(
    () => buildStatusDistributionData(filteredComplaints),
    [filteredComplaints],
  );
  const highPriorityTickets = useMemo(
    () => filteredComplaints.filter((c) => c.severity === 'High'),
    [filteredComplaints],
  );

  const handleDownloadComplaintsCsv = () => {
    if (filteredComplaints.length === 0) {
      toast.error('No complaint rows to export.');
      return;
    }
    const csv = buildComplaintsCsv({
      complaints: filteredComplaints,
      departments,
      wards,
      zones,
      nowMs,
    });
    triggerCsvDownload('smartcivic-complaints-report.csv', csv);
    toast.success(`Downloaded ${filteredComplaints.length} complaint record(s) as CSV.`);
  };

  const handleDownloadSummaryReportCsv = () => {
    let filename = 'smartcivic-summary-report.csv';
    let csv = '';

    if (activeReportTab === 'monthly') {
      filename = 'smartcivic-monthly-report.csv';
      csv = buildSummaryTableCsv(
        ['Month', 'Total', 'Resolved', 'Pending', 'High Severity', 'Avg Resolution (h)', 'SLA Violations'],
        monthlyTrends.map((m) => [
          m.month,
          m.total,
          m.resolved,
          m.pending,
          m.highSeverity,
          m.avgResolutionHours ?? '—',
          m.slaViolated,
        ]),
      );
    } else if (activeReportTab === 'department') {
      filename = 'smartcivic-department-performance.csv';
      csv = buildSummaryTableCsv(
        ['Department', 'Code', 'Total', 'Pending', 'In Progress', 'Resolved', 'High Severity', 'Overdue', 'SLA Compliance %', 'Avg Resolution (h)'],
        deptReport.map((d) => [
          d.departmentName,
          d.departmentCode,
          d.total,
          d.pending,
          d.inProgress,
          d.resolved,
          d.highSeverity,
          d.overdue,
          d.slaComplianceRate ?? '—',
          d.avgResolutionHours ?? '—',
        ]),
      );
    } else if (activeReportTab === 'ward') {
      filename = 'smartcivic-ward-performance.csv';
      csv = buildSummaryTableCsv(
        ['Ward', 'Zone', 'Total', 'Pending', 'High Severity', 'Resolved', 'SLA Violations', 'Top Category'],
        wardReport.map((w) => [
          w.wardLabel,
          w.zoneName,
          w.total,
          w.pending,
          w.highSeverity,
          w.resolved,
          w.slaViolations,
          w.topCategory,
        ]),
      );
    } else {
      filename = 'smartcivic-high-priority-report.csv';
      csv = buildComplaintsCsv({
        complaints: highPriorityTickets,
        departments,
        wards,
        zones,
        nowMs,
      });
    }

    triggerCsvDownload(filename, csv);
    toast.success(`Exported ${filename}.`);
  };

  const handlePrintPdf = () => {
    window.print();
  };

  if (role && !['admin', 'department_head', 'supervisor'].includes(role)) {
    return (
      <ErrorState
        title="Unauthorized Access"
        message="Civic analytics and downloadable reports are restricted to authorized Admin, Department Head, and Supervisor roles."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        description={description}
        badge={<Badge variant="navy">{badgeLabel}</Badge>}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Button variant="outline" size="sm" onClick={handleRefresh}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            <Button variant="outline" size="sm" onClick={handleDownloadComplaintsCsv}>
              <Download className="h-3.5 w-3.5" />
              Export Complaints CSV
            </Button>
            <Button variant="outline" size="sm" onClick={handleDownloadSummaryReportCsv}>
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Export Filtered Report CSV
            </Button>
            <Button variant="primary" size="sm" onClick={handlePrintPdf}>
              <Printer className="h-3.5 w-3.5" />
              Print / Save PDF
            </Button>
          </div>
        }
      />

      {/* 7 Analytics Filters */}
      <Card className="print:hidden">
        <CardContent className="space-y-3 pt-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Input
              type="date"
              aria-label="Filter date from"
              value={filters.dateFrom}
              onChange={(e) => setFilters((f) => ({ ...f, dateFrom: e.target.value }))}
            />
            <Input
              type="date"
              aria-label="Filter date to"
              value={filters.dateTo}
              onChange={(e) => setFilters((f) => ({ ...f, dateTo: e.target.value }))}
            />
            <select
              aria-label="Filter by zone"
              value={filters.zoneId}
              onChange={(e) => setFilters((f) => ({ ...f, zoneId: e.target.value, wardId: '' }))}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Zones</option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.zone_name} ({z.zone_code})
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by ward"
              value={filters.wardId}
              onChange={(e) => setFilters((f) => ({ ...f, wardId: e.target.value }))}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Wards</option>
              {visibleWards.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.ward_number} — {w.ward_name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by department"
              value={filters.departmentId}
              onChange={(e) => setFilters((f) => ({ ...f, departmentId: e.target.value }))}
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
              aria-label="Filter by category"
              value={filters.category}
              onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value }))}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Categories</option>
              {categoryOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by severity"
              value={filters.severity}
              onChange={(e) => setFilters((f) => ({ ...f, severity: e.target.value }))}
              className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="">All Severities</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Low">Low</option>
            </select>
            <div className="flex gap-2">
              <select
                aria-label="Filter by status"
                value={filters.status}
                onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}
                className="flex h-10 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              >
                <option value="">All Statuses</option>
                {ALL_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st.replace('_', ' ')}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Reset analytics filters"
                onClick={() => setFilters(EMPTY_FILTERS)}
                className="h-10"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <LoadingState message="Computing analytics and performance reports from Supabase..." />
      ) : error ? (
        <ErrorState message={error} onRetry={handleRefresh} />
      ) : (
        <>
          {/* 8 KPI Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Total Complaints</CardDescription>
                <CardTitle className="text-2xl">{kpis.totalComplaints}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Complaints Received Today</CardDescription>
                <CardTitle className="text-2xl text-teal-700">{kpis.receivedToday}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Pending Complaints</CardDescription>
                <CardTitle className="text-2xl text-navy-800">{kpis.pendingComplaints}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>High-Severity Complaints</CardDescription>
                <CardTitle className="text-2xl text-red-600">
                  {kpis.highSeverityComplaints}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Resolved Complaints</CardDescription>
                <CardTitle className="text-2xl text-emerald-700">
                  {kpis.resolvedComplaints}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardDescription>Average Resolution Time</CardDescription>
                  <InfoTooltip
                    label="Average Resolution Time info"
                    content="Mean hours elapsed between complaint creation and resolved timestamp for closed tickets."
                  />
                </div>
                <CardTitle className="text-2xl">
                  {kpis.avgResolutionHours !== null ? `${kpis.avgResolutionHours}h` : '—'}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardDescription>SLA Violation Rate</CardDescription>
                  <InfoTooltip
                    label="SLA Violation Rate info"
                    content="Percentage of SLA-tracked complaints resolved after due_at or currently open past deadline."
                  />
                </div>
                <CardTitle className="flex items-center gap-1.5 text-2xl text-red-700">
                  <AlertTriangle className="h-5 w-5" />
                  {kpis.slaViolationRate !== null ? `${kpis.slaViolationRate}%` : '—'}
                </CardTitle>
                <p className="text-xs text-slate-500">
                  {kpis.slaViolatedCount} / {kpis.slaEvaluatedCount} tracked
                </p>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Average Citizen Rating</CardDescription>
                <CardTitle className="flex items-center gap-1.5 text-2xl text-amber-600">
                  <Star className="h-5 w-5" />
                  {kpis.satisfactionScore !== null ? `${kpis.satisfactionScore} / 5` : '—'}
                </CardTitle>
                <p className="text-xs text-slate-500">
                  {kpis.satisfactionCount} citizen rating(s)
                </p>
              </CardHeader>
            </Card>
          </div>

          {/* Citizen Feedback & Resolution Verification Metrics */}
          <div className="grid gap-4 sm:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardDescription>Satisfaction Percentage</CardDescription>
                  <InfoTooltip
                    label="Satisfaction Percentage info"
                    content="Share of verified citizen feedback cycles marked accepted or rated 4 stars and above."
                  />
                </div>
                <CardTitle className="text-2xl text-emerald-700">
                  {kpis.satisfactionPercentage !== null ? `${kpis.satisfactionPercentage}%` : '—'}
                </CardTitle>
                <p className="text-xs text-slate-500">
                  Resolutions accepted / high-rated by citizens
                </p>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardDescription>Reopened Complaint Percentage</CardDescription>
                  <InfoTooltip
                    label="Reopened Complaint Percentage info"
                    content="Share of resolved tickets reopened due to unresolved citizen verification disputes."
                  />
                </div>
                <CardTitle className="text-2xl text-amber-700">
                  {kpis.reopenedPercentage !== null ? `${kpis.reopenedPercentage}%` : '—'}
                </CardTitle>
                <p className="text-xs text-slate-500">
                  Complaints requiring post-resolution rework
                </p>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Complaints Marked Not Resolved</CardDescription>
                <CardTitle className="text-2xl text-red-600">{kpis.notResolvedCount}</CardTitle>
                <p className="text-xs text-slate-500">
                  Citizen-disputed resolutions flagged for follow-up
                </p>
              </CardHeader>
            </Card>
          </div>

          {filteredComplaints.length === 0 ? (
            <EmptyState
              title="No complaint data matches these filters"
              description="Adjust your date range, zone, ward, department, category, severity, or status filters."
            />
          ) : (
            <>
              {/* 8 Recharts Visualizations */}
              <div className="grid gap-6 lg:grid-cols-2">
                {/* 1. Complaints by Category (Bar) */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">1. Complaints by Category</CardTitle>
                  </CardHeader>
                  <CardContent className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={categoryBarData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="total" name="Complaints" fill="#1e3a5f" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                {/* 2. Complaints by Severity (Donut) */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">2. Complaints by Severity</CardTitle>
                  </CardHeader>
                  <CardContent className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={severityDonutData}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={50}
                          outerRadius={80}
                          label
                        >
                          {severityDonutData.map((slice) => (
                            <Cell key={slice.name} fill={slice.color} />
                          ))}
                        </Pie>
                        <Tooltip />
                        <Legend />
                      </PieChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                {/* 3. Monthly Complaint Trends (Line) */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">3. Monthly Complaint Trends</CardTitle>
                  </CardHeader>
                  <CardContent className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={monthlyTrends}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Legend />
                        <Line type="monotone" dataKey="total" name="Total Complaints" stroke="#1e3a5f" strokeWidth={2} />
                        <Line type="monotone" dataKey="highSeverity" name="High Severity" stroke="#dc2626" strokeWidth={2} />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                {/* 4. Ward-wise Complaint Count (Bar) */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">4. Ward-wise Complaint Count</CardTitle>
                  </CardHeader>
                  <CardContent className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={wardReport}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="wardLabel" tick={{ fontSize: 10 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="total" name="Total" fill="#0d9488" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                {/* 5. Department Performance (Bar) */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">5. Department Performance</CardTitle>
                  </CardHeader>
                  <CardContent className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={deptReport}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="departmentCode" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Legend />
                        <Bar dataKey="resolved" name="Resolved" fill="#0d9488" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="overdue" name="Overdue" fill="#dc2626" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                {/* 6. Resolution vs Pending Trends (Line) */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">6. Resolution vs Pending Trends</CardTitle>
                  </CardHeader>
                  <CardContent className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={monthlyTrends}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Legend />
                        <Line type="monotone" dataKey="resolved" name="Resolved" stroke="#0d9488" strokeWidth={2} />
                        <Line type="monotone" dataKey="pending" name="Pending / Open" stroke="#d97706" strokeWidth={2} />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                {/* 7. SLA Compliance Chart (Bar) */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">7. SLA Compliance vs Violations</CardTitle>
                  </CardHeader>
                  <CardContent className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={monthlyTrends}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Legend />
                        <Bar dataKey="slaCompliant" name="Within SLA" fill="#0d9488" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="slaViolated" name="SLA Violated" fill="#dc2626" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                {/* 8. Complaint Status Distribution (Bar) */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">8. Complaint Status Distribution</CardTitle>
                  </CardHeader>
                  <CardContent className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={statusData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="count" name="Complaints" fill="#2b4c7e" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>

              {/* Structured Report Views (Monthly, Department, Ward, High Priority) */}
              <Card>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <CardTitle>Printable &amp; Exportable Reports</CardTitle>
                    <CardDescription>
                      Switch report tables below to inspect, print/save as PDF, or export as CSV.
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-2 print:hidden">
                    {(
                      [
                        ['monthly', 'Monthly Report'],
                        ['department', 'Department Performance'],
                        ['ward', 'Ward Performance'],
                        ['high_priority', 'High-Priority Complaints'],
                      ] as Array<[ReportTab, string]>
                    ).map(([tabKey, tabLabel]) => (
                      <Button
                        key={tabKey}
                        type="button"
                        size="sm"
                        variant={activeReportTab === tabKey ? 'primary' : 'outline'}
                        onClick={() => setActiveReportTab(tabKey)}
                      >
                        {tabLabel}
                      </Button>
                    ))}
                  </div>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  {activeReportTab === 'monthly' ? (
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-2 pr-3">Month</th>
                          <th className="py-2 pr-3">Total</th>
                          <th className="py-2 pr-3">Resolved</th>
                          <th className="py-2 pr-3">Pending / Open</th>
                          <th className="py-2 pr-3">High Severity</th>
                          <th className="py-2 pr-3">Avg Resolution</th>
                          <th className="py-2">SLA Violations</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {monthlyTrends.map((m) => (
                          <tr key={m.month}>
                            <td className="py-2 pr-3 font-semibold text-navy-900">{m.month}</td>
                            <td className="py-2 pr-3">{m.total}</td>
                            <td className="py-2 pr-3 text-emerald-700">{m.resolved}</td>
                            <td className="py-2 pr-3">{m.pending}</td>
                            <td className="py-2 pr-3 text-red-600">{m.highSeverity}</td>
                            <td className="py-2 pr-3">
                              {m.avgResolutionHours !== null ? `${m.avgResolutionHours}h` : '—'}
                            </td>
                            <td className="py-2">{m.slaViolated}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : activeReportTab === 'department' ? (
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-2 pr-3">Department</th>
                          <th className="py-2 pr-3">Total</th>
                          <th className="py-2 pr-3">Pending</th>
                          <th className="py-2 pr-3">Resolved</th>
                          <th className="py-2 pr-3">High</th>
                          <th className="py-2 pr-3">Overdue</th>
                          <th className="py-2 pr-3">SLA Compliance</th>
                          <th className="py-2">Avg Resolution</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {deptReport.map((d) => (
                          <tr key={d.departmentId}>
                            <td className="py-2 pr-3 font-semibold text-navy-900">
                              {d.departmentName} ({d.departmentCode})
                            </td>
                            <td className="py-2 pr-3">{d.total}</td>
                            <td className="py-2 pr-3">{d.pending}</td>
                            <td className="py-2 pr-3 text-emerald-700">{d.resolved}</td>
                            <td className="py-2 pr-3 text-red-600">{d.highSeverity}</td>
                            <td className="py-2 pr-3 text-red-700">{d.overdue}</td>
                            <td className="py-2 pr-3">
                              {d.slaComplianceRate !== null ? `${d.slaComplianceRate}%` : '—'}
                            </td>
                            <td className="py-2">
                              {d.avgResolutionHours !== null ? `${d.avgResolutionHours}h` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : activeReportTab === 'ward' ? (
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-2 pr-3">Ward</th>
                          <th className="py-2 pr-3">Zone</th>
                          <th className="py-2 pr-3">Total</th>
                          <th className="py-2 pr-3">Pending</th>
                          <th className="py-2 pr-3">High</th>
                          <th className="py-2 pr-3">Resolved</th>
                          <th className="py-2 pr-3">SLA Violations</th>
                          <th className="py-2">Top Category</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {wardReport.map((w) => (
                          <tr key={w.wardId}>
                            <td className="py-2 pr-3 font-semibold text-navy-900">{w.wardLabel}</td>
                            <td className="py-2 pr-3">{w.zoneName}</td>
                            <td className="py-2 pr-3">{w.total}</td>
                            <td className="py-2 pr-3">{w.pending}</td>
                            <td className="py-2 pr-3 text-red-600">{w.highSeverity}</td>
                            <td className="py-2 pr-3 text-emerald-700">{w.resolved}</td>
                            <td className="py-2 pr-3">{w.slaViolations}</td>
                            <td className="py-2">{w.topCategory}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : highPriorityTickets.length === 0 ? (
                    <p className="text-xs text-slate-500">No high-priority complaints in filter scope.</p>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-2 pr-3">Complaint #</th>
                          <th className="py-2 pr-3">Title</th>
                          <th className="py-2 pr-3">Category</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2 pr-3">Risk Score</th>
                          <th className="py-2">Created</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {highPriorityTickets.map((c) => (
                          <tr key={c.id}>
                            <td className="py-2 pr-3 font-mono font-semibold text-teal-700">
                              {c.complaint_number}
                            </td>
                            <td className="py-2 pr-3 font-medium text-navy-900">{c.title}</td>
                            <td className="py-2 pr-3">{c.category}</td>
                            <td className="py-2 pr-3">
                              <ComplaintStatusBadge status={c.status} />
                            </td>
                            <td className="py-2 pr-3">{c.risk_score}/100</td>
                            <td className="py-2 text-slate-500">{formatDateTime(c.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </>
      )}
    </div>
  );
}
