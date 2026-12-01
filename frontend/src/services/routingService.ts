import { fetchAiService } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import type {
  ComplaintCategory,
  Department,
  DepartmentWardMapping,
  FallbackStrategy,
  OfficerProfile,
  RoutingFallbackRule,
  RoutingHistoryEntry,
  ServiceResult,
  UserProfile,
} from '@/types';

export interface RoutingLookupResult {
  status: string;
  department_id?: string | null;
  department_code?: string | null;
  department_name?: string | null;
  officer_id?: string | null;
  routing_status?: string | null;
  routing_priority?: number | null;
  used_fallback?: boolean;
  escalated?: boolean;
  sla_hours?: number | null;
  explanation?: string | null;
  message: string;
}

export interface OfficerWorkloadItem {
  officer: OfficerProfile;
  user: Pick<UserProfile, 'id' | 'full_name' | 'email' | 'role'> | null;
  openComplaintsCount: number;
}

const OPEN_STATUSES = new Set([
  'submitted',
  'triaged',
  'assigned',
  'in_progress',
  'on_hold',
  'escalated',
]);

/** Automated complaint routing & Admin mapping configuration service. */
export const routingService = {
  async listDepartments(): Promise<ServiceResult<Department[]>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase
      .from('departments')
      .select(
        'id, department_name, department_code, description, main_department_id, contact_email, require_resolution_proof, is_active',
      )
      .order('department_name', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as Department[], error: null };
  },

  async upsertDepartment(input: {
    id?: string;
    department_name: string;
    department_code: string;
    description?: string | null;
    main_department_id?: string | null;
    contact_email?: string | null;
    require_resolution_proof?: boolean;
    is_active: boolean;
  }): Promise<ServiceResult<Department>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const payload = {
      department_name: input.department_name.trim(),
      department_code: input.department_code.trim().toUpperCase(),
      description: input.description?.trim() || null,
      main_department_id: input.main_department_id || null,
      contact_email: input.contact_email?.trim() || null,
      require_resolution_proof: input.require_resolution_proof ?? true,
      is_active: input.is_active,
    };

    const query = input.id
      ? supabase.from('departments').update(payload).eq('id', input.id)
      : supabase.from('departments').insert(payload);

    const { data, error } = await query
      .select(
        'id, department_name, department_code, description, main_department_id, contact_email, require_resolution_proof, is_active',
      )
      .single();

    if (error) {
      return { data: null, error: error.message };
    }
    return { data: data as Department, error: null };
  },

  async toggleDepartmentActive(
    departmentId: string,
    isActive: boolean,
  ): Promise<ServiceResult<Department>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('departments')
      .update({ is_active: isActive })
      .eq('id', departmentId)
      .select(
        'id, department_name, department_code, description, main_department_id, contact_email, require_resolution_proof, is_active',
      )
      .single();

    if (error) {
      return { data: null, error: error.message };
    }
    return { data: data as Department, error: null };
  },

  async upsertCategoryMapping(input: {
    id?: string;
    category_name: string;
    subcategories: string[];
    default_department_id: string | null;
    active: boolean;
  }): Promise<ServiceResult<ComplaintCategory>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const payload = {
      ...(input.id ? { id: input.id } : {}),
      category_name: input.category_name.trim(),
      subcategories: input.subcategories,
      default_department_id: input.default_department_id || null,
      active: input.active,
    };

    const { data, error } = await supabase
      .from('complaint_categories')
      .upsert(payload, { onConflict: 'category_name' })
      .select('id, category_name, subcategories, default_department_id, active')
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as ComplaintCategory, error: null };
  },

  async listDepartmentWardMappings(): Promise<ServiceResult<DepartmentWardMapping[]>> {
    if (!supabase) {
      return {
        data: null,
        error: 'Supabase is not configured.',
        isUnconfigured: true,
      };
    }

    const { data, error } = await supabase
      .from('department_ward_mapping')
      .select('id, department_id, ward_id, zone_id, routing_priority')
      .order('routing_priority', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as DepartmentWardMapping[], error: null };
  },

  async upsertDepartmentWardMapping(input: {
    department_id: string;
    ward_id: string;
    zone_id: string;
    routing_priority: number;
  }): Promise<ServiceResult<DepartmentWardMapping>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('department_ward_mapping')
      .upsert(input, { onConflict: 'department_id,ward_id' })
      .select('id, department_id, ward_id, zone_id, routing_priority')
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as DepartmentWardMapping, error: null };
  },

  async deleteDepartmentWardMapping(mappingId: string): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { error } = await supabase
      .from('department_ward_mapping')
      .delete()
      .eq('id', mappingId);

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: null, error: null };
  },

  async listOfficerWorkloads(): Promise<ServiceResult<OfficerWorkloadItem[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const [officersRes, usersRes, complaintsRes] = await Promise.all([
      supabase
        .from('officers')
        .select(
          'id, user_id, department_id, ward_id, zone_id, designation, availability_status, escalation_supervisor_id, is_active',
        ),
      supabase.from('users').select('id, full_name, email, role'),
      supabase.from('complaints').select('id, assigned_officer_id, status'),
    ]);

    const firstError = officersRes.error || usersRes.error || complaintsRes.error;
    if (firstError) {
      return { data: null, error: firstError.message };
    }

    const userMap = new Map<string, Pick<UserProfile, 'id' | 'full_name' | 'email' | 'role'>>();
    for (const u of (usersRes.data ?? []) as Array<Pick<UserProfile, 'id' | 'full_name' | 'email' | 'role'>>) {
      userMap.set(u.id, u);
    }

    const workloadMap = new Map<string, number>();
    for (const c of (complaintsRes.data ?? []) as Array<{ assigned_officer_id: string | null; status: string }>) {
      if (c.assigned_officer_id && OPEN_STATUSES.has(c.status)) {
        workloadMap.set(c.assigned_officer_id, (workloadMap.get(c.assigned_officer_id) ?? 0) + 1);
      }
    }

    const items: OfficerWorkloadItem[] = ((officersRes.data ?? []) as OfficerProfile[]).map((off) => ({
      officer: off,
      user: userMap.get(off.user_id) ?? null,
      openComplaintsCount: workloadMap.get(off.id) ?? 0,
    }));

    return { data: items, error: null };
  },

  async updateOfficerWardAssignment(
    officerId: string,
    wardId: string | null,
  ): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { error } = await supabase
      .from('officers')
      .update({ ward_id: wardId || null })
      .eq('id', officerId);

    if (error) {
      return { data: null, error: error.message };
    }
    return { data: null, error: null };
  },

  async listFallbackRules(): Promise<ServiceResult<RoutingFallbackRule[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('routing_fallback_rules')
      .select(
        'id, department_id, zone_id, ward_id, fallback_officer_id, fallback_strategy, notify_supervisor, notify_main_department, is_active, created_at',
      )
      .order('created_at', { ascending: false });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as RoutingFallbackRule[], error: null };
  },

  async createFallbackRule(input: {
    department_id?: string | null;
    zone_id?: string | null;
    ward_id?: string | null;
    fallback_officer_id?: string | null;
    fallback_strategy: FallbackStrategy;
    notify_supervisor: boolean;
    notify_main_department: boolean;
  }): Promise<ServiceResult<RoutingFallbackRule>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('routing_fallback_rules')
      .insert({
        department_id: input.department_id || null,
        zone_id: input.zone_id || null,
        ward_id: input.ward_id || null,
        fallback_officer_id: input.fallback_officer_id || null,
        fallback_strategy: input.fallback_strategy,
        notify_supervisor: input.notify_supervisor,
        notify_main_department: input.notify_main_department,
        is_active: true,
      })
      .select('*')
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as RoutingFallbackRule, error: null };
  },

  async deleteFallbackRule(ruleId: string): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { error } = await supabase
      .from('routing_fallback_rules')
      .delete()
      .eq('id', ruleId);

    if (error) {
      return { data: null, error: error.message };
    }
    return { data: null, error: null };
  },

  async listRoutingHistory(limit = 50): Promise<ServiceResult<RoutingHistoryEntry[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('routing_history')
      .select(
        'id, complaint_id, category, subcategory, ward_id, zone_id, department_id, officer_id, fallback_officer_id, routing_status, routing_priority, used_fallback, escalated, explanation, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as RoutingHistoryEntry[], error: null };
  },

  async previewRouting(params: {
    category: string;
    subcategory?: string;
    priority: string;
    ward_code?: string;
    ward_id?: string;
    zone_id?: string;
  }): Promise<ServiceResult<RoutingLookupResult>> {
    try {
      const data = await fetchAiService<RoutingLookupResult>('/api/v1/route', {
        method: 'POST',
        body: JSON.stringify(params),
      });
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Routing service request failed';
      return { data: null, error: message };
    }
  },
};
