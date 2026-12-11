import { fetchAiService } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import type { Complaint, OfficerProfile, ServiceResult, UserProfile, UserRole } from '@/types';

export interface AdminUserDirectoryRow extends UserProfile {
  officer: OfficerProfile | null;
}

export interface UpdateRoleAndScopeInput {
  userId: string;
  role: UserRole;
  departmentId?: string | null;
  zoneId?: string | null;
  wardId?: string | null;
  designation?: string | null;
  escalationSupervisorId?: string | null;
  isActive?: boolean;
}

export interface CreateStaffAccountInput {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  role: UserRole;
  departmentId?: string;
  zoneId?: string;
  wardId?: string;
  designation?: string;
  escalationSupervisorId?: string;
}

export interface CreateStaffAccountResult {
  user_id: string;
  email: string;
  full_name: string;
  role: UserRole;
  officer_id: string | null;
  message: string;
}

export interface BulkOfficerPreviewItem {
  mapping_id: string;
  department_id: string;
  department_code: string;
  department_name: string;
  ward_id: string;
  ward_number: string;
  ward_name: string;
  zone_id: string;
  zone_code: string;
  zone_name: string;
  email: string;
  full_name: string;
  designation: string;
  role: 'officer';
  is_active: boolean;
  escalation_supervisor_id?: string | null;
  action: 'create' | 'skip_existing_mapping' | 'skip_existing_email';
  skip_reason?: string | null;
  existing_officer_id?: string | null;
}

export interface WardCoverageSummary {
  ward_id: string;
  ward_number: string;
  ward_name: string;
  zone_code: string;
  officer_count: number;
  expected_count: number;
}

export interface DepartmentCoverageSummary {
  department_id: string;
  department_code: string;
  department_name: string;
  officer_count: number;
  expected_count: number;
}

export interface BulkOfficerVerificationReport {
  total_expected_mappings: number;
  total_covered_mappings: number;
  total_active_ward_officers: number;
  coverage_complete: boolean;
  counts_by_ward: WardCoverageSummary[];
  counts_by_department: DepartmentCoverageSummary[];
}

export interface BulkOfficerPreviewResponse {
  total_mappings: number;
  will_create_count: number;
  skipped_count: number;
  items: BulkOfficerPreviewItem[];
  verification_report: BulkOfficerVerificationReport;
}

export interface BulkOfficerProvisionItemResult {
  mapping_id: string;
  department_id: string;
  department_code: string;
  department_name: string;
  ward_id: string;
  ward_number: string;
  zone_id: string;
  zone_code: string;
  email: string;
  full_name: string;
  designation: string;
  status: 'created' | 'skipped' | 'failed';
  user_id?: string | null;
  officer_id?: string | null;
  initial_password?: string | null;
  detail?: string | null;
}

export interface BulkOfficerCreateResponse {
  total_mappings: number;
  attempted_count: number;
  created_count: number;
  skipped_count: number;
  failed_count: number;
  results: BulkOfficerProvisionItemResult[];
  verification_report: BulkOfficerVerificationReport;
  message: string;
}

export interface TestCredentialPreviewItem {
  slot_key: string;
  role: 'officer' | 'supervisor';
  email: string;
  full_name: string;
  designation: string;
  zone_id: string;
  zone_code: string;
  zone_name: string;
  ward_id?: string | null;
  ward_number?: string | null;
  ward_name?: string | null;
  department_id?: string | null;
  department_code?: string | null;
  department_name?: string | null;
  is_active: boolean;
  account_status: 'will_create' | 'existing';
  action: 'create' | 'skip_existing';
  reason?: string | null;
  existing_user_id?: string | null;
  existing_officer_id?: string | null;
}

export interface TestCredentialsPreviewResponse {
  officers_found: number;
  supervisors_found: number;
  auth_users_checked: number;
  total_planned_accounts: number;
  will_create_count: number;
  existing_count: number;
  items: TestCredentialPreviewItem[];
}

export interface TestCredentialProvisionResultItem {
  slot_key: string;
  role: 'officer' | 'supervisor';
  email: string;
  full_name: string;
  designation: string;
  zone_id: string;
  zone_code: string;
  zone_name: string;
  ward_id?: string | null;
  ward_number?: string | null;
  ward_name?: string | null;
  department_id?: string | null;
  department_code?: string | null;
  department_name?: string | null;
  account_status: 'created' | 'existing' | 'failed';
  initial_password?: string | null;
  user_id?: string | null;
  officer_id?: string | null;
  login_verified?: boolean | null;
  permission_verified?: boolean | null;
  detail?: string | null;
}

export interface TestCredentialsCreateResponse {
  officers_found: number;
  supervisors_found: number;
  created_count: number;
  existing_count: number;
  failed_count: number;
  verified_login_count: number;
  results: TestCredentialProvisionResultItem[];
  message: string;
}

const STAFF_ROLES: UserRole[] = ['officer', 'department_head', 'supervisor'];

export const adminService = {
  async listUsersWithOfficers(): Promise<ServiceResult<AdminUserDirectoryRow[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const [usersRes, officersRes] = await Promise.all([
      supabase
        .from('users')
        .select('id, full_name, email, phone, role, profile_image, created_at')
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from('officers')
        .select(
          'id, user_id, department_id, ward_id, zone_id, designation, availability_status, escalation_supervisor_id, is_active',
        ),
    ]);

    if (usersRes.error) {
      return { data: null, error: usersRes.error.message };
    }
    if (officersRes.error) {
      return { data: null, error: officersRes.error.message };
    }

    const officerByUserId = new Map<string, OfficerProfile>();
    for (const row of (officersRes.data ?? []) as OfficerProfile[]) {
      officerByUserId.set(row.user_id, row);
    }

    const merged: AdminUserDirectoryRow[] = ((usersRes.data ?? []) as UserProfile[]).map((user) => ({
      ...user,
      officer: officerByUserId.get(user.id) ?? null,
    }));

    return { data: merged, error: null };
  },

  /**
   * Admin-only update of a user's verified role and optional officer department/ward/zone assignment.
   * Enforced server-side by RLS + `trg_users_prevent_role_escalation`.
   */
  async updateUserRoleAndScope(input: UpdateRoleAndScopeInput): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const isStaffRole = STAFF_ROLES.includes(input.role);
    const requiresDept = input.role === 'officer' || input.role === 'department_head';
    if (
      isStaffRole &&
      (!input.zoneId || !input.designation?.trim() || (requiresDept && !input.departmentId))
    ) {
      return {
        data: null,
        error:
          input.role === 'supervisor'
            ? 'Supervisors require Zone and Designation (Department is optional for zone-wide access).'
            : 'Officers and Department Heads require Department, Zone, and Designation.',
      };
    }

    if (isStaffRole && input.wardId) {
      const { data: wardRow, error: wardCheckErr } = await supabase
        .from('wards')
        .select('id, zone_id, is_active')
        .eq('id', input.wardId)
        .maybeSingle();

      if (wardCheckErr) {
        return { data: null, error: wardCheckErr.message };
      }
      if (!wardRow || wardRow.is_active === false) {
        return { data: null, error: 'Selected ward does not exist or is inactive.' };
      }
      if (wardRow.zone_id !== input.zoneId) {
        return {
          data: null,
          error: 'Invalid officer mapping: selected ward does not belong to the chosen zone.',
        };
      }
    }

    const { error: userError } = await supabase
      .from('users')
      .update({ role: input.role })
      .eq('id', input.userId);

    if (userError) {
      return { data: null, error: userError.message };
    }

    if (isStaffRole) {
      const resolvedDeptId = input.departmentId || null;
      const { error: officerError } = await supabase.from('officers').upsert(
        {
          user_id: input.userId,
          department_id: resolvedDeptId,
          zone_id: input.zoneId,
          ward_id: input.wardId || null,
          designation: input.designation!.trim(),
          escalation_supervisor_id: input.escalationSupervisorId || null,
          is_active: input.isActive ?? true,
        },
        { onConflict: 'user_id' },
      );

      if (officerError) {
        return { data: null, error: officerError.message };
      }

      if (input.role === 'supervisor') {
        const targetWardId = input.wardId || null;
        const targetActive = input.isActive ?? true;
        const { data: existingAssignments, error: supFetchErr } = await supabase
          .from('supervisor_assignments')
          .select('id, zone_id, ward_id, department_id, is_active')
          .eq('user_id', input.userId);

        if (supFetchErr) {
          return { data: null, error: supFetchErr.message };
        }

        const rows = existingAssignments ?? [];
        const matching = rows.find(
          (row) =>
            (row.zone_id ?? null) === (input.zoneId ?? null) &&
            (row.ward_id ?? null) === targetWardId &&
            (row.department_id ?? null) === resolvedDeptId,
        );
        const staleIds = rows
          .filter((row) => row.id !== matching?.id && row.is_active)
          .map((row) => row.id);

        if (staleIds.length > 0) {
          const { error: staleErr } = await supabase
            .from('supervisor_assignments')
            .update({ is_active: false })
            .in('id', staleIds);
          if (staleErr) {
            return { data: null, error: staleErr.message };
          }
        }

        if (matching) {
          const { error: matchErr } = await supabase
            .from('supervisor_assignments')
            .update({ is_active: targetActive })
            .eq('id', matching.id);
          if (matchErr) {
            return { data: null, error: matchErr.message };
          }
        } else {
          const { error: insertErr } = await supabase.from('supervisor_assignments').insert({
            user_id: input.userId,
            zone_id: input.zoneId,
            ward_id: targetWardId,
            department_id: resolvedDeptId,
            is_active: targetActive,
          });
          if (insertErr) {
            return { data: null, error: insertErr.message };
          }
        }
      } else {
        const { error: saDeactErr } = await supabase
          .from('supervisor_assignments')
          .update({ is_active: false })
          .eq('user_id', input.userId);
        if (saDeactErr) {
          return { data: null, error: saDeactErr.message };
        }
      }
    } else {
      // If demoted/changed to citizen or admin, deactivate any existing officer & supervisor records
      const { error: deactivateError } = await supabase
        .from('officers')
        .update({ is_active: false })
        .eq('user_id', input.userId);

      if (deactivateError) {
        return { data: null, error: deactivateError.message };
      }

      const { error: saDeactErr } = await supabase
        .from('supervisor_assignments')
        .update({ is_active: false })
        .eq('user_id', input.userId);
      if (saDeactErr) {
        return { data: null, error: saDeactErr.message };
      }
    }

    return { data: null, error: null };
  },

  /**
   * Provisions a new confirmed auth user + role + officer record via the FastAPI Admin endpoint.
   */
  async createStaffAccount(
    input: CreateStaffAccountInput,
    accessToken: string,
  ): Promise<ServiceResult<CreateStaffAccountResult>> {
    try {
      const data = await fetchAiService<CreateStaffAccountResult>('/api/v1/admin/staff', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          email: input.email.trim(),
          password: input.password,
          full_name: input.fullName.trim(),
          phone: input.phone?.trim() || null,
          role: input.role,
          department_id: input.departmentId || null,
          zone_id: input.zoneId || null,
          ward_id: input.wardId || null,
          designation: input.designation?.trim() || null,
          escalation_supervisor_id: input.escalationSupervisorId || null,
        }),
      });
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to create staff account.',
      };
    }
  },

  async previewBulkWardOfficers(
    options: { emailDomain?: string; emailPrefix?: string },
    accessToken: string,
  ): Promise<ServiceResult<BulkOfficerPreviewResponse>> {
    try {
      const data = await fetchAiService<BulkOfficerPreviewResponse>(
        '/api/v1/admin/staff/bulk-officers/preview',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({
            email_domain: options.emailDomain?.trim() || 'smartcivic.gov',
            email_prefix: options.emailPrefix?.trim() || null,
          }),
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to load bulk officer preview.',
      };
    }
  },

  async createBulkWardOfficers(
    options: { emailDomain?: string; emailPrefix?: string; confirm: boolean },
    accessToken: string,
  ): Promise<ServiceResult<BulkOfficerCreateResponse>> {
    try {
      const data = await fetchAiService<BulkOfficerCreateResponse>(
        '/api/v1/admin/staff/bulk-officers/create',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({
            email_domain: options.emailDomain?.trim() || 'smartcivic.gov',
            email_prefix: options.emailPrefix?.trim() || null,
            confirm: options.confirm,
          }),
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to provision bulk officer accounts.',
      };
    }
  },

  async getBulkOfficerVerificationReport(
    accessToken: string,
  ): Promise<ServiceResult<BulkOfficerVerificationReport>> {
    try {
      const data = await fetchAiService<BulkOfficerVerificationReport>(
        '/api/v1/admin/staff/bulk-officers/verification-report',
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to fetch verification report.',
      };
    }
  },

  async previewTestCredentials(
    options: { emailDomain?: string; emailPrefix?: string },
    accessToken: string,
  ): Promise<ServiceResult<TestCredentialsPreviewResponse>> {
    try {
      const data = await fetchAiService<TestCredentialsPreviewResponse>(
        '/api/v1/admin/test-credentials/preview',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({
            email_domain: options.emailDomain?.trim() || 'smartcivic.gov',
            email_prefix: options.emailPrefix?.trim() || null,
          }),
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to preview test credentials.',
      };
    }
  },

  async createTestCredentials(
    options: { emailDomain?: string; emailPrefix?: string; confirm: boolean },
    accessToken: string,
  ): Promise<ServiceResult<TestCredentialsCreateResponse>> {
    try {
      const data = await fetchAiService<TestCredentialsCreateResponse>(
        '/api/v1/admin/test-credentials/create',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({
            email_domain: options.emailDomain?.trim() || 'smartcivic.gov',
            email_prefix: options.emailPrefix?.trim() || null,
            confirm: options.confirm,
          }),
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to provision test credentials.',
      };
    }
  },

  async toggleOfficerActive(userId: string, isActive: boolean): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { error } = await supabase
      .from('officers')
      .update({ is_active: isActive })
      .eq('user_id', userId);

    if (error) {
      return { data: null, error: error.message };
    }
    const { error: saErr } = await supabase
      .from('supervisor_assignments')
      .update({ is_active: isActive })
      .eq('user_id', userId);
    if (saErr) {
      return { data: null, error: saErr.message };
    }
    return { data: null, error: null };
  },

  async resetUserAccess(
    userId: string,
    accessToken: string,
  ): Promise<ServiceResult<{ user_id: string; email: string; message: string }>> {
    try {
      const data = await fetchAiService<{ user_id: string; email: string; message: string }>(
        `/api/v1/admin/users/${userId}/reset-access`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to trigger password reset.',
      };
    }
  },

  async correctComplaintCategory(params: {
    complaint: Complaint;
    category: string;
    subcategory?: string | null;
    reason: string;
    actorUserId: string;
  }): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (!params.category.trim() || params.reason.trim().length < 5) {
      return {
        data: null,
        error: 'Provide a valid category and correction reason (min 5 chars).',
      };
    }

    const { data, error } = await supabase
      .from('complaints')
      .update({
        category: params.category.trim(),
        subcategory: params.subcategory?.trim() || null,
      })
      .eq('id', params.complaint.id)
      .select('*')
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.actorUserId,
      old_status: params.complaint.status,
      new_status: params.complaint.status,
      remarks: `Admin corrected category (${params.complaint.category} -> ${params.category.trim()}): ${params.reason.trim()}`,
    });

    return { data: data as Complaint, error: null };
  },
};
