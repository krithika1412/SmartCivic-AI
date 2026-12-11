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
    if (isStaffRole && (!input.departmentId || !input.zoneId || !input.designation?.trim())) {
      return {
        data: null,
        error: 'Staff roles require Department, Zone, and Designation.',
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
      const { error: officerError } = await supabase.from('officers').upsert(
        {
          user_id: input.userId,
          department_id: input.departmentId,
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
    } else {
      // If demoted/changed to citizen or admin, deactivate any existing officer record
      const { error: deactivateError } = await supabase
        .from('officers')
        .update({ is_active: false })
        .eq('user_id', input.userId);

      if (deactivateError) {
        return { data: null, error: deactivateError.message };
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
