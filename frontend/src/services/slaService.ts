import { fetchAiService } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import type {
  ComplaintSeverity,
  EscalationNotificationPolicy,
  ServiceResult,
  SlaRule,
} from '@/types';

export interface SlaSweepResult {
  checked_complaints: number;
  unacknowledged_escalations: number;
  sla_warnings: number;
  overdue_breaches: number;
  overdue_escalations: number;
  feedback_requests: number;
  notifications_dispatched: number;
  ran_at: string;
}

export const slaService = {
  async listSlaRules(): Promise<ServiceResult<SlaRule[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('sla_rules')
      .select(
        'id, category, severity, department_id, priority_tier, resolution_hours, acknowledgement_hours, is_active',
      )
      .order('category', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as SlaRule[], error: null };
  },

  async createOrUpdateSlaRule(input: {
    id?: string;
    category: string;
    severity: ComplaintSeverity;
    department_id?: string | null;
    priority_tier?: 'standard' | 'priority' | 'critical' | null;
    resolution_hours: number;
    acknowledgement_hours: number;
  }): Promise<ServiceResult<SlaRule>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const payload = {
      category: input.category.trim(),
      severity: input.severity,
      department_id: input.department_id || null,
      priority_tier: input.priority_tier || null,
      resolution_hours: Math.max(1, Math.round(input.resolution_hours)),
      acknowledgement_hours: Math.max(1, Math.round(input.acknowledgement_hours)),
      is_active: true,
    };

    const query = input.id
      ? supabase.from('sla_rules').update(payload).eq('id', input.id)
      : supabase.from('sla_rules').insert(payload);

    const { data, error } = await query
      .select(
        'id, category, severity, department_id, priority_tier, resolution_hours, acknowledgement_hours, is_active',
      )
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as SlaRule, error: null };
  },

  async deleteSlaRule(ruleId: string): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { error } = await supabase.from('sla_rules').delete().eq('id', ruleId);
    if (error) {
      return { data: null, error: error.message };
    }
    return { data: null, error: null };
  },

  async listPolicies(): Promise<ServiceResult<EscalationNotificationPolicy[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('escalation_notification_policies')
      .select(
        'id, policy_name, department_id, severity, unacknowledged_escalation_hours, sla_warning_before_hours, escalation_cooldown_hours, auto_escalate_high_severity, notify_in_app, notify_email, is_active, updated_at',
      )
      .order('policy_name', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as EscalationNotificationPolicy[], error: null };
  },

  async upsertPolicy(
    input: Omit<EscalationNotificationPolicy, 'id' | 'updated_at'> & { id?: string },
  ): Promise<ServiceResult<EscalationNotificationPolicy>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const payload = {
      ...(input.id ? { id: input.id } : {}),
      policy_name: input.policy_name.trim(),
      department_id: input.department_id || null,
      severity: input.severity || null,
      unacknowledged_escalation_hours: Math.max(1, input.unacknowledged_escalation_hours),
      sla_warning_before_hours: Math.max(0, input.sla_warning_before_hours),
      escalation_cooldown_hours: Math.max(1, input.escalation_cooldown_hours),
      auto_escalate_high_severity: input.auto_escalate_high_severity,
      notify_in_app: input.notify_in_app,
      notify_email: input.notify_email,
      is_active: input.is_active,
    };

    const { data, error } = await supabase
      .from('escalation_notification_policies')
      .upsert(payload, { onConflict: 'policy_name' })
      .select(
        'id, policy_name, department_id, severity, unacknowledged_escalation_hours, sla_warning_before_hours, escalation_cooldown_hours, auto_escalate_high_severity, notify_in_app, notify_email, is_active, updated_at',
      )
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as EscalationNotificationPolicy, error: null };
  },

  async runSlaMonitorSweep(accessToken: string): Promise<ServiceResult<SlaSweepResult>> {
    try {
      const data = await fetchAiService<SlaSweepResult>('/api/v1/admin/sla/run-sweep', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to run SLA monitoring sweep.',
      };
    }
  },
};
