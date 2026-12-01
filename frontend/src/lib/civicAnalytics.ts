import {
  CLOSED_STATUSES,
  isOpenOverdue,
  isSlaViolated,
  PENDING_STATUSES,
} from '@/lib/governanceMetrics';
import type {
  Complaint,
  ComplaintFeedback,
  ComplaintSeverity,
  Department,
  Ward,
  Zone,
} from '@/types';

export interface AnalyticsFilterState {
  dateFrom: string;
  dateTo: string;
  wardId: string;
  zoneId: string;
  departmentId: string;
  category: string;
  severity: string;
  status: string;
}

export interface CivicKpiSummary {
  totalComplaints: number;
  receivedToday: number;
  pendingComplaints: number;
  highSeverityComplaints: number;
  resolvedComplaints: number;
  avgResolutionHours: number | null;
  slaViolationRate: number | null;
  slaViolatedCount: number;
  slaEvaluatedCount: number;
  satisfactionScore: number | null;
  satisfactionCount: number;
  satisfactionPercentage: number | null;
  reopenedPercentage: number | null;
  notResolvedCount: number;
}

export interface ChartSlice {
  name: string;
  value: number;
  color?: string;
}

export interface MonthlyTrendPoint {
  month: string;
  total: number;
  resolved: number;
  pending: number;
  highSeverity: number;
  slaCompliant: number;
  slaViolated: number;
  avgResolutionHours: number | null;
}

export interface DepartmentReportRow {
  departmentId: string;
  departmentName: string;
  departmentCode: string;
  total: number;
  pending: number;
  inProgress: number;
  resolved: number;
  highSeverity: number;
  overdue: number;
  slaComplianceRate: number | null;
  avgResolutionHours: number | null;
}

export interface WardReportRow {
  wardId: string;
  wardLabel: string;
  zoneName: string;
  total: number;
  pending: number;
  highSeverity: number;
  resolved: number;
  slaViolations: number;
  topCategory: string;
}

export function filterAnalyticsComplaints(
  complaints: Complaint[],
  filters: AnalyticsFilterState,
): Complaint[] {
  return complaints.filter((c) => {
    const createdDay = c.created_at.slice(0, 10);
    if (filters.dateFrom && createdDay < filters.dateFrom) return false;
    if (filters.dateTo && createdDay > filters.dateTo) return false;
    if (filters.wardId && c.ward_id !== filters.wardId) return false;
    if (filters.zoneId && c.zone_id !== filters.zoneId) return false;
    if (filters.departmentId && c.assigned_department_id !== filters.departmentId) return false;
    if (filters.category && c.category !== filters.category) return false;
    if (filters.severity && c.severity !== filters.severity) return false;
    if (filters.status && c.status !== filters.status) return false;
    return true;
  });
}

function getResolutionHours(complaint: Complaint): number | null {
  if (!['resolved', 'closed'].includes(complaint.status) || !complaint.resolved_at) {
    return null;
  }
  const start = new Date(complaint.created_at).getTime();
  const end = new Date(complaint.resolved_at).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return (end - start) / 3_600_000;
}

export function computeCivicKpis(
  complaints: Complaint[],
  feedbacks: ComplaintFeedback[],
  nowMs: number,
): CivicKpiSummary {
  const todayKey = new Date(nowMs).toISOString().slice(0, 10);
  const complaintIdSet = new Set(complaints.map((c) => c.id));

  let receivedToday = 0;
  let pendingComplaints = 0;
  let highSeverityComplaints = 0;
  let resolvedComplaints = 0;
  let resolutionHoursSum = 0;
  let resolutionHoursCount = 0;
  let slaViolatedCount = 0;
  let slaEvaluatedCount = 0;

  for (const c of complaints) {
    if (c.created_at.slice(0, 10) === todayKey) receivedToday += 1;
    if (PENDING_STATUSES.has(c.status)) pendingComplaints += 1;
    if (c.severity === 'High') highSeverityComplaints += 1;
    if (c.status === 'resolved' || c.status === 'closed') resolvedComplaints += 1;

    const resHrs = getResolutionHours(c);
    if (resHrs !== null) {
      resolutionHoursSum += resHrs;
      resolutionHoursCount += 1;
    }

    if (c.due_at && c.status !== 'rejected') {
      slaEvaluatedCount += 1;
      if (isSlaViolated(c, nowMs)) slaViolatedCount += 1;
    }
  }

  const relevantFeedback = feedbacks.filter((f) => complaintIdSet.has(f.complaint_id));
  const satisfactionScore =
    relevantFeedback.length > 0
      ? Number(
          (
            relevantFeedback.reduce((acc, f) => acc + f.rating, 0) / relevantFeedback.length
          ).toFixed(2),
        )
      : null;

  const satisfiedCount = relevantFeedback.filter(
    (f) => f.verification_outcome === 'accepted' || (!f.verification_outcome && f.rating >= 4),
  ).length;
  const satisfactionPercentage =
    relevantFeedback.length > 0
      ? Number(((satisfiedCount / relevantFeedback.length) * 100).toFixed(1))
      : null;

  const reopenedComplaintsCount = complaints.filter(
    (c) => (c.reopen_count ?? 0) > 0 || c.status === 'reopened',
  ).length;
  const reopenedPercentage =
    complaints.length > 0
      ? Number(((reopenedComplaintsCount / complaints.length) * 100).toFixed(1))
      : null;

  const notResolvedIds = new Set<string>();
  for (const c of complaints) {
    if (c.citizen_verification_status === 'not_resolved') notResolvedIds.add(c.id);
  }
  for (const f of relevantFeedback) {
    if (f.verification_outcome === 'not_resolved') notResolvedIds.add(f.complaint_id);
  }

  return {
    totalComplaints: complaints.length,
    receivedToday,
    pendingComplaints,
    highSeverityComplaints,
    resolvedComplaints,
    avgResolutionHours:
      resolutionHoursCount > 0
        ? Number((resolutionHoursSum / resolutionHoursCount).toFixed(1))
        : null,
    slaViolationRate:
      slaEvaluatedCount > 0
        ? Number(((slaViolatedCount / slaEvaluatedCount) * 100).toFixed(1))
        : null,
    slaViolatedCount,
    slaEvaluatedCount,
    satisfactionScore,
    satisfactionCount: relevantFeedback.length,
    satisfactionPercentage,
    reopenedPercentage,
    notResolvedCount: notResolvedIds.size,
  };
}

export function buildSeverityDonutData(complaints: Complaint[]): ChartSlice[] {
  const colors: Record<ComplaintSeverity, string> = {
    High: '#dc2626',
    Medium: '#d97706',
    Low: '#0d9488',
  };
  return (['High', 'Medium', 'Low'] as ComplaintSeverity[]).map((sev) => ({
    name: sev,
    value: complaints.filter((c) => c.severity === sev).length,
    color: colors[sev],
  }));
}

export function buildCategoryBarData(complaints: Complaint[]) {
  const map = new Map<string, { name: string; total: number; pending: number; resolved: number }>();
  for (const c of complaints) {
    const cur = map.get(c.category) ?? { name: c.category, total: 0, pending: 0, resolved: 0 };
    cur.total += 1;
    if (PENDING_STATUSES.has(c.status)) cur.pending += 1;
    if (c.status === 'resolved' || c.status === 'closed') cur.resolved += 1;
    map.set(c.category, cur);
  }
  return Array.from(map.values()).sort((a, b) => b.total - a.total);
}

export function buildStatusDistributionData(complaints: Complaint[]) {
  const map = new Map<string, number>();
  for (const c of complaints) {
    map.set(c.status, (map.get(c.status) ?? 0) + 1);
  }
  return Array.from(map.entries())
    .map(([status, count]) => ({
      name: status.replace('_', ' '),
      rawStatus: status,
      count,
    }))
    .sort((a, b) => b.count - a.count);
}

export function buildMonthlyTrends(
  complaints: Complaint[],
  nowMs: number,
): MonthlyTrendPoint[] {
  const map = new Map<
    string,
    MonthlyTrendPoint & { resHrsSum: number; resHrsCount: number }
  >();

  for (const c of complaints) {
    const month = c.created_at.slice(0, 7);
    const cur = map.get(month) ?? {
      month,
      total: 0,
      resolved: 0,
      pending: 0,
      highSeverity: 0,
      slaCompliant: 0,
      slaViolated: 0,
      avgResolutionHours: null,
      resHrsSum: 0,
      resHrsCount: 0,
    };
    cur.total += 1;
    if (c.status === 'resolved' || c.status === 'closed') cur.resolved += 1;
    else if (!CLOSED_STATUSES.has(c.status)) cur.pending += 1;
    if (c.severity === 'High') cur.highSeverity += 1;

    if (c.due_at && c.status !== 'rejected') {
      if (isSlaViolated(c, nowMs)) cur.slaViolated += 1;
      else cur.slaCompliant += 1;
    }

    const resHrs = getResolutionHours(c);
    if (resHrs !== null) {
      cur.resHrsSum += resHrs;
      cur.resHrsCount += 1;
    }
    map.set(month, cur);
  }

  return Array.from(map.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({
      month: m.month,
      total: m.total,
      resolved: m.resolved,
      pending: m.pending,
      highSeverity: m.highSeverity,
      slaCompliant: m.slaCompliant,
      slaViolated: m.slaViolated,
      avgResolutionHours:
        m.resHrsCount > 0 ? Number((m.resHrsSum / m.resHrsCount).toFixed(1)) : null,
    }));
}

export function buildDepartmentPerformanceReport(
  complaints: Complaint[],
  departments: Department[],
  nowMs: number,
): DepartmentReportRow[] {
  const deptMap = new Map(departments.map((d) => [d.id, d]));
  const grouped = new Map<string, Complaint[]>();

  for (const c of complaints) {
    const key = c.assigned_department_id ?? 'unassigned';
    const arr = grouped.get(key) ?? [];
    arr.push(c);
    grouped.set(key, arr);
  }

  return Array.from(grouped.entries())
    .map(([deptId, list]) => {
      const dept = deptMap.get(deptId);
      let pending = 0;
      let inProgress = 0;
      let resolved = 0;
      let highSeverity = 0;
      let overdue = 0;
      let slaEval = 0;
      let slaViol = 0;
      let resSum = 0;
      let resCnt = 0;

      for (const c of list) {
        if (PENDING_STATUSES.has(c.status)) pending += 1;
        else if (!CLOSED_STATUSES.has(c.status)) inProgress += 1;
        if (c.status === 'resolved' || c.status === 'closed') resolved += 1;
        if (c.severity === 'High') highSeverity += 1;
        if (isOpenOverdue(c, nowMs)) overdue += 1;
        if (c.due_at && c.status !== 'rejected') {
          slaEval += 1;
          if (isSlaViolated(c, nowMs)) slaViol += 1;
        }
        const hrs = getResolutionHours(c);
        if (hrs !== null) {
          resSum += hrs;
          resCnt += 1;
        }
      }

      return {
        departmentId: deptId,
        departmentName: dept?.department_name ?? 'Unassigned / Central Queue',
        departmentCode: dept?.department_code ?? 'UNASSIGNED',
        total: list.length,
        pending,
        inProgress,
        resolved,
        highSeverity,
        overdue,
        slaComplianceRate:
          slaEval > 0 ? Math.round(((slaEval - slaViol) / slaEval) * 100) : null,
        avgResolutionHours: resCnt > 0 ? Number((resSum / resCnt).toFixed(1)) : null,
      };
    })
    .sort((a, b) => b.total - a.total);
}

export function buildWardPerformanceReport(
  complaints: Complaint[],
  wards: Ward[],
  zones: Zone[],
  nowMs: number,
): WardReportRow[] {
  const wardMap = new Map(wards.map((w) => [w.id, w]));
  const zoneMap = new Map(zones.map((z) => [z.id, z]));
  const grouped = new Map<string, Complaint[]>();

  for (const c of complaints) {
    const key = c.ward_id ?? 'unmapped';
    const arr = grouped.get(key) ?? [];
    arr.push(c);
    grouped.set(key, arr);
  }

  return Array.from(grouped.entries())
    .map(([wardId, list]) => {
      const w = wardMap.get(wardId);
      const z = w?.zone_id ? zoneMap.get(w.zone_id) : undefined;
      let pending = 0;
      let highSeverity = 0;
      let resolved = 0;
      let slaViolations = 0;
      const catCounts = new Map<string, number>();

      for (const c of list) {
        if (PENDING_STATUSES.has(c.status)) pending += 1;
        if (c.severity === 'High') highSeverity += 1;
        if (c.status === 'resolved' || c.status === 'closed') resolved += 1;
        if (isSlaViolated(c, nowMs)) slaViolations += 1;
        catCounts.set(c.category, (catCounts.get(c.category) ?? 0) + 1);
      }

      const topCategory =
        Array.from(catCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'None';

      return {
        wardId,
        wardLabel: w ? `${w.ward_number} — ${w.ward_name}` : 'Unmapped / Manual Ward',
        zoneName: z?.zone_name ?? w?.zones?.zone_name ?? '—',
        total: list.length,
        pending,
        highSeverity,
        resolved,
        slaViolations,
        topCategory,
      };
    })
    .sort((a, b) => b.total - a.total);
}

function csvEscape(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildComplaintsCsv(params: {
  complaints: Complaint[];
  departments: Department[];
  wards: Ward[];
  zones: Zone[];
  nowMs: number;
}): string {
  const deptMap = new Map(params.departments.map((d) => [d.id, d]));
  const wardMap = new Map(params.wards.map((w) => [w.id, w]));
  const zoneMap = new Map(params.zones.map((z) => [z.id, z]));

  const headers = [
    'Complaint Number',
    'Title',
    'Category',
    'Subcategory',
    'Severity',
    'Status',
    'Department',
    'Zone',
    'Ward',
    'Created At',
    'SLA Deadline',
    'Resolved At',
    'Resolution Hours',
    'SLA Breached',
    'Supporting Reports',
    'Risk Score',
  ];

  const rows = params.complaints.map((c) => {
    const dept = c.assigned_department_id ? deptMap.get(c.assigned_department_id) : undefined;
    const ward = c.ward_id ? wardMap.get(c.ward_id) : undefined;
    const zone = c.zone_id ? zoneMap.get(c.zone_id) : undefined;
    const hrs = getResolutionHours(c);
    return [
      c.complaint_number,
      c.title,
      c.category,
      c.subcategory ?? '',
      c.severity,
      c.status,
      dept?.department_name ?? '',
      zone?.zone_name ?? '',
      ward ? `${ward.ward_number} - ${ward.ward_name}` : '',
      c.created_at,
      c.due_at ?? '',
      c.resolved_at ?? '',
      hrs !== null ? hrs.toFixed(1) : '',
      isSlaViolated(c, params.nowMs) ? 'Yes' : 'No',
      c.supporting_reports_count ?? 0,
      c.risk_score,
    ]
      .map(csvEscape)
      .join(',');
  });

  return [headers.map(csvEscape).join(','), ...rows].join('\r\n');
}

export function buildSummaryTableCsv(headers: string[], rows: Array<Array<string | number | null>>): string {
  return [
    headers.map(csvEscape).join(','),
    ...rows.map((r) => r.map(csvEscape).join(',')),
  ].join('\r\n');
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
