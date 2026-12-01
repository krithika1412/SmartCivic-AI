import type { Complaint, OfficerProfile, UserProfile, Ward, Zone } from '@/types';

export const CLOSED_STATUSES = new Set(['resolved', 'closed', 'rejected']);
export const PENDING_STATUSES = new Set(['submitted', 'triaged', 'assigned']);
export const IN_PROGRESS_STATUSES = new Set([
  'accepted',
  'in_progress',
  'on_hold',
  'awaiting_verification',
  'reopened',
  'escalated',
]);
export const REVIEW_QUEUE_STATUSES = new Set(['awaiting_verification', 'resolved']);

export interface ScopedOfficerSummary extends OfficerProfile {
  full_name: string;
  email: string;
  role: UserProfile['role'];
  department_name?: string | null;
  department_code?: string | null;
  ward_number?: string | null;
  ward_name?: string | null;
  zone_name?: string | null;
  zone_code?: string | null;
}

export interface GovernanceComplaintSummary {
  total: number;
  pending: number;
  inProgress: number;
  highPriorityOpen: number;
  highRiskOpen: number;
  overdueOpen: number;
  escalated: number;
  awaitingReview: number;
  resolvedOrClosed: number;
  slaViolationsTotal: number;
  slaEvaluatedCount: number;
  slaComplianceRate: number;
}

export interface BreakdownBucket {
  key: string;
  label: string;
  total: number;
  open: number;
  highPriority: number;
  overdue: number;
  slaViolations: number;
  resolved: number;
}

export interface OfficerPerformanceRow {
  officerId: string;
  userId: string;
  fullName: string;
  designation: string;
  availabilityStatus: OfficerProfile['availability_status'];
  wardLabel: string;
  totalAssigned: number;
  openCount: number;
  resolvedCount: number;
  overdueOpen: number;
  slaComplianceRate: number;
}

export function isSlaViolated(complaint: Complaint, nowMs: number): boolean {
  if (!complaint.due_at) return false;
  const dueMs = new Date(complaint.due_at).getTime();
  if (Number.isNaN(dueMs)) return false;

  if (complaint.status === 'resolved' || complaint.status === 'closed') {
    if (!complaint.resolved_at) return false;
    return new Date(complaint.resolved_at).getTime() > dueMs;
  }

  if (complaint.status === 'rejected') return false;
  return dueMs < nowMs;
}

export function isOpenOverdue(complaint: Complaint, nowMs: number): boolean {
  if (CLOSED_STATUSES.has(complaint.status) || !complaint.due_at) return false;
  const dueMs = new Date(complaint.due_at).getTime();
  return !Number.isNaN(dueMs) && dueMs < nowMs;
}

export function computeComplaintMetrics(
  complaints: Complaint[],
  nowMs: number,
): GovernanceComplaintSummary {
  let pending = 0;
  let inProgress = 0;
  let highPriorityOpen = 0;
  let highRiskOpen = 0;
  let overdueOpen = 0;
  let escalated = 0;
  let awaitingReview = 0;
  let resolvedOrClosed = 0;
  let slaViolationsTotal = 0;
  let slaEvaluatedCount = 0;

  for (const c of complaints) {
    const isClosed = CLOSED_STATUSES.has(c.status);
    if (PENDING_STATUSES.has(c.status)) pending += 1;
    if (IN_PROGRESS_STATUSES.has(c.status)) inProgress += 1;
    if (c.status === 'escalated') escalated += 1;
    if (REVIEW_QUEUE_STATUSES.has(c.status)) awaitingReview += 1;
    if (c.status === 'resolved' || c.status === 'closed') resolvedOrClosed += 1;

    if (!isClosed) {
      if (c.severity === 'High') highPriorityOpen += 1;
      if (c.severity === 'High' || c.risk_score >= 70) highRiskOpen += 1;
      if (isOpenOverdue(c, nowMs)) overdueOpen += 1;
    }

    if (c.due_at && c.status !== 'rejected') {
      slaEvaluatedCount += 1;
      if (isSlaViolated(c, nowMs)) slaViolationsTotal += 1;
    }
  }

  const slaComplianceRate =
    slaEvaluatedCount > 0
      ? Math.round(((slaEvaluatedCount - slaViolationsTotal) / slaEvaluatedCount) * 100)
      : 100;

  return {
    total: complaints.length,
    pending,
    inProgress,
    highPriorityOpen,
    highRiskOpen,
    overdueOpen,
    escalated,
    awaitingReview,
    resolvedOrClosed,
    slaViolationsTotal,
    slaEvaluatedCount,
    slaComplianceRate,
  };
}

function accumulateBucket(
  map: Map<string, BreakdownBucket>,
  key: string,
  label: string,
  complaint: Complaint,
  nowMs: number,
) {
  const existing = map.get(key) ?? {
    key,
    label,
    total: 0,
    open: 0,
    highPriority: 0,
    overdue: 0,
    slaViolations: 0,
    resolved: 0,
  };
  existing.total += 1;
  if (!CLOSED_STATUSES.has(complaint.status)) {
    existing.open += 1;
    if (complaint.severity === 'High') existing.highPriority += 1;
    if (isOpenOverdue(complaint, nowMs)) existing.overdue += 1;
  }
  if (complaint.status === 'resolved' || complaint.status === 'closed') {
    existing.resolved += 1;
  }
  if (isSlaViolated(complaint, nowMs)) {
    existing.slaViolations += 1;
  }
  map.set(key, existing);
}

export function groupComplaintsByCategory(complaints: Complaint[], nowMs: number): BreakdownBucket[] {
  const map = new Map<string, BreakdownBucket>();
  for (const c of complaints) {
    accumulateBucket(map, c.category, c.category, c, nowMs);
  }
  return Array.from(map.values()).sort((a, b) => b.total - a.total);
}

export function groupComplaintsBySeverity(complaints: Complaint[], nowMs: number): BreakdownBucket[] {
  const map = new Map<string, BreakdownBucket>();
  for (const sev of ['High', 'Medium', 'Low']) {
    map.set(sev, {
      key: sev,
      label: sev,
      total: 0,
      open: 0,
      highPriority: 0,
      overdue: 0,
      slaViolations: 0,
      resolved: 0,
    });
  }
  for (const c of complaints) {
    accumulateBucket(map, c.severity, c.severity, c, nowMs);
  }
  return Array.from(map.values());
}

export function groupComplaintsByWard(
  complaints: Complaint[],
  wards: Ward[],
  nowMs: number,
): BreakdownBucket[] {
  const wardById = new Map(wards.map((w) => [w.id, w]));
  const map = new Map<string, BreakdownBucket>();
  for (const c of complaints) {
    const ward = c.ward_id ? wardById.get(c.ward_id) : undefined;
    const key = ward ? ward.id : 'unmapped';
    const label = ward ? `${ward.ward_number} — ${ward.ward_name}` : 'Unmapped / Manual Ward';
    accumulateBucket(map, key, label, c, nowMs);
  }
  return Array.from(map.values()).sort((a, b) => b.open - a.open || b.total - a.total);
}

export function groupComplaintsByZone(
  complaints: Complaint[],
  zones: Zone[],
  nowMs: number,
): BreakdownBucket[] {
  const zoneById = new Map(zones.map((z) => [z.id, z]));
  const map = new Map<string, BreakdownBucket>();
  for (const c of complaints) {
    const zone = c.zone_id ? zoneById.get(c.zone_id) : undefined;
    const key = zone ? zone.id : 'unmapped-zone';
    const label = zone ? `${zone.zone_name} (${zone.zone_code})` : 'Unassigned Zone';
    accumulateBucket(map, key, label, c, nowMs);
  }
  return Array.from(map.values()).sort((a, b) => b.total - a.total);
}

export function computeOfficerPerformance(
  complaints: Complaint[],
  officers: ScopedOfficerSummary[],
  nowMs: number,
): OfficerPerformanceRow[] {
  return officers
    .filter((o) => o.role === 'officer' && o.is_active)
    .map((officer) => {
      const assigned = complaints.filter((c) => c.assigned_officer_id === officer.id);
      let openCount = 0;
      let resolvedCount = 0;
      let overdueOpen = 0;
      let slaEvaluated = 0;
      let slaViolations = 0;

      for (const c of assigned) {
        if (!CLOSED_STATUSES.has(c.status)) {
          openCount += 1;
          if (isOpenOverdue(c, nowMs)) overdueOpen += 1;
        }
        if (c.status === 'resolved' || c.status === 'closed') {
          resolvedCount += 1;
        }
        if (c.due_at && c.status !== 'rejected') {
          slaEvaluated += 1;
          if (isSlaViolated(c, nowMs)) slaViolations += 1;
        }
      }

      const slaComplianceRate =
        slaEvaluated > 0 ? Math.round(((slaEvaluated - slaViolations) / slaEvaluated) * 100) : 100;

      return {
        officerId: officer.id,
        userId: officer.user_id,
        fullName: officer.full_name,
        designation: officer.designation,
        availabilityStatus: officer.availability_status,
        wardLabel: officer.ward_number
          ? `${officer.ward_number} — ${officer.ward_name ?? ''}`.trim()
          : officer.zone_name ?? 'Department-wide',
        totalAssigned: assigned.length,
        openCount,
        resolvedCount,
        overdueOpen,
        slaComplianceRate,
      };
    })
    .sort((a, b) => b.openCount - a.openCount || b.totalAssigned - a.totalAssigned);
}
