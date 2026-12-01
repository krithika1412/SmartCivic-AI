import { supabase } from '@/lib/supabase';
import type {
  Complaint,
  ComplaintFeedback,
  Department,
  ServiceResult,
  UserRole,
  Ward,
  Zone,
} from '@/types';

export interface OverviewMetrics {
  totalCitizens: number;
  totalOfficers: number;
  totalDepartments: number;
  activeDepartments: number;
  totalWards: number;
  totalComplaints: number;
  pendingComplaints: number;
  highSeverityComplaints: number;
  inProgressComplaints: number;
  resolvedComplaints: number;
  overdueComplaints: number;
  resolutionRate: number;
}

export interface AnalyticsDataset {
  complaints: Complaint[];
  feedbacks: ComplaintFeedback[];
  departments: Department[];
  wards: Ward[];
  zones: Zone[];
}

const EXECUTIVE_ANALYTICS_ROLES = new Set<UserRole>(['admin', 'department_head', 'supervisor']);

const PENDING_STATUSES = new Set(['submitted', 'triaged', 'assigned']);
const IN_PROGRESS_STATUSES = new Set([
  'accepted',
  'in_progress',
  'on_hold',
  'awaiting_verification',
  'escalated',
  'reopened',
]);
const RESOLVED_STATUSES = new Set(['resolved', 'closed']);
const CLOSED_STATUSES = new Set(['resolved', 'closed', 'rejected']);

/** Analytics service querying live Supabase aggregates across citizens, staff, wards, and complaints. */
export const analyticsService = {
  async getOverviewMetrics(): Promise<ServiceResult<OverviewMetrics>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const [citizensRes, officersRes, deptsRes, wardsRes, complaintsRes] = await Promise.all([
      supabase.from('users').select('id', { count: 'exact', head: true }).eq('role', 'citizen'),
      supabase.from('officers').select('id', { count: 'exact', head: true }).eq('is_active', true),
      supabase.from('departments').select('id, is_active'),
      supabase.from('wards').select('id', { count: 'exact', head: true }),
      supabase.from('complaints').select('id, status, severity, due_at'),
    ]);

    const firstError =
      citizensRes.error ||
      officersRes.error ||
      deptsRes.error ||
      wardsRes.error ||
      complaintsRes.error;

    if (firstError) {
      return { data: null, error: firstError.message };
    }

    const depts = (deptsRes.data ?? []) as Array<{ id: string; is_active: boolean }>;
    const complaints = (complaintsRes.data ?? []) as Array<{
      id: string;
      status: string;
      severity: string;
      due_at?: string | null;
    }>;

    const nowMs = Date.now();
    let pendingComplaints = 0;
    let highSeverityComplaints = 0;
    let inProgressComplaints = 0;
    let resolvedComplaints = 0;
    let overdueComplaints = 0;

    for (const c of complaints) {
      if (PENDING_STATUSES.has(c.status)) pendingComplaints += 1;
      if (c.severity === 'High') highSeverityComplaints += 1;
      if (IN_PROGRESS_STATUSES.has(c.status)) inProgressComplaints += 1;
      if (RESOLVED_STATUSES.has(c.status)) resolvedComplaints += 1;

      if (!CLOSED_STATUSES.has(c.status) && c.due_at) {
        const dueMs = new Date(c.due_at).getTime();
        if (!Number.isNaN(dueMs) && dueMs < nowMs) {
          overdueComplaints += 1;
        }
      }
    }

    const totalComplaints = complaints.length;
    const resolutionRate =
      totalComplaints > 0 ? Math.round((resolvedComplaints / totalComplaints) * 100) : 0;

    return {
      data: {
        totalCitizens: citizensRes.count ?? 0,
        totalOfficers: officersRes.count ?? 0,
        totalDepartments: depts.length,
        activeDepartments: depts.filter((d) => d.is_active).length,
        totalWards: wardsRes.count ?? 0,
        totalComplaints,
        pendingComplaints,
        highSeverityComplaints,
        inProgressComplaints,
        resolvedComplaints,
        overdueComplaints,
        resolutionRate,
      },
      error: null,
    };
  },

  /**
   * Loads database-scoped analytics data strictly for authorized management roles
   * (Admin, Department Head, Supervisor). RLS further restricts rows to verified scope.
   */
  async getAnalyticsDataset(
    role: UserRole | undefined,
  ): Promise<ServiceResult<AnalyticsDataset>> {
    if (!role || !EXECUTIVE_ANALYTICS_ROLES.has(role)) {
      return {
        data: null,
        error: 'Unauthorized: Civic analytics and reports require Admin, Department Head, or Supervisor authorization.',
      };
    }

    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const [complaintsRes, feedbackRes, deptsRes, wardsRes, zonesRes] = await Promise.all([
      supabase.from('complaints').select('*').order('created_at', { ascending: false }).limit(1000),
      supabase
        .from('complaint_feedback')
        .select(
          'id, complaint_id, citizen_id, rating, feedback_text, verification_outcome, resolution_cycle, reopened_complaint, supervisor_review_status, supervisor_reviewed_by, supervisor_review_notes, supervisor_reviewed_at, created_at',
        )
        .limit(1000),
      supabase
        .from('departments')
        .select('id, department_name, department_code, main_department_id, is_active')
        .order('department_name', { ascending: true }),
      supabase
        .from('wards')
        .select('id, ward_number, ward_name, zone_id, is_active')
        .order('ward_number', { ascending: true }),
      supabase.from('zones').select('id, zone_name, zone_code').order('zone_name', { ascending: true }),
    ]);

    const firstError =
      complaintsRes.error ||
      feedbackRes.error ||
      deptsRes.error ||
      wardsRes.error ||
      zonesRes.error;
    if (firstError) {
      return { data: null, error: firstError.message };
    }

    return {
      data: {
        complaints: (complaintsRes.data ?? []) as Complaint[],
        feedbacks: (feedbackRes.data ?? []) as ComplaintFeedback[],
        departments: (deptsRes.data ?? []) as Department[],
        wards: (wardsRes.data ?? []) as Ward[],
        zones: (zonesRes.data ?? []) as Zone[],
      },
      error: null,
    };
  },
};
