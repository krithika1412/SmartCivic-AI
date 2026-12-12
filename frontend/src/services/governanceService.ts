import { fetchAiService } from '@/lib/api';
import type { ScopedOfficerSummary } from '@/lib/governanceMetrics';
import { supabase } from '@/lib/supabase';
import { validateStatusTransition } from '@/lib/workflow';
import { insertRoleNotifications } from '@/services/notificationService';
import type {
  Complaint,
  ComplaintEscalation,
  ComplaintFeedback,
  ComplaintStatus,
  Department,
  EscalationStatus,
  OfficerProfile,
  ReassignmentRequestRecord,
  ServiceResult,
  SupervisorAssignment,
  UserProfile,
  Ward,
  Zone,
} from '@/types';

export interface EscalationQueueItem extends ComplaintEscalation {
  complaint: Complaint | null;
}

export interface DisputedResolutionItem extends ComplaintFeedback {
  complaint: Complaint | null;
}

export interface SupervisorScopeLabel {
  id: string;
  zoneLabel: string | null;
  wardLabel: string | null;
  departmentLabel: string | null;
}

export const governanceService = {
  /**
   * Lists staff records visible within the caller's verified database RLS scope (`officers_select_scope`).
   */
  async listScopedOfficers(): Promise<ServiceResult<ScopedOfficerSummary[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data: officerRows, error: offErr } = await supabase
      .from('officers')
      .select(
        'id, user_id, department_id, ward_id, zone_id, designation, availability_status, escalation_supervisor_id, is_active',
      )
      .order('designation', { ascending: true });

    if (offErr) {
      return { data: null, error: offErr.message };
    }

    const officers = (officerRows ?? []) as OfficerProfile[];
    if (officers.length === 0) {
      return { data: [], error: null };
    }

    const userIds = Array.from(new Set(officers.map((o) => o.user_id)));
    const [usersRes, deptsRes, wardsRes, zonesRes] = await Promise.all([
      supabase
        .from('users')
        .select('id, full_name, email, phone, role, created_at')
        .in('id', userIds),
      supabase.from('departments').select('id, department_name, department_code, is_active'),
      supabase.from('wards').select('id, ward_number, ward_name, zone_id, is_active'),
      supabase.from('zones').select('id, zone_name, zone_code'),
    ]);

    if (usersRes.error) {
      return { data: null, error: usersRes.error.message };
    }

    const userMap = new Map(((usersRes.data ?? []) as UserProfile[]).map((u) => [u.id, u]));
    const deptMap = new Map(((deptsRes.data ?? []) as Department[]).map((d) => [d.id, d]));
    const wardMap = new Map(((wardsRes.data ?? []) as Ward[]).map((w) => [w.id, w]));
    const zoneMap = new Map(((zonesRes.data ?? []) as Zone[]).map((z) => [z.id, z]));

    const merged: ScopedOfficerSummary[] = officers.map((off) => {
      const user = userMap.get(off.user_id);
      const dept = off.department_id ? deptMap.get(off.department_id) : undefined;
      const ward = off.ward_id ? wardMap.get(off.ward_id) : undefined;
      const zone = zoneMap.get(off.zone_id);
      return {
        ...off,
        full_name: user?.full_name ?? off.designation,
        email: user?.email ?? '',
        role: user?.role ?? 'officer',
        department_name: dept?.department_name ?? null,
        department_code: dept?.department_code ?? null,
        ward_number: ward?.ward_number ?? null,
        ward_name: ward?.ward_name ?? null,
        zone_name: zone?.zone_name ?? null,
        zone_code: zone?.zone_code ?? null,
      };
    });

    return { data: merged, error: null };
  },

  async listSupervisorScopeLabels(
    userId: string,
  ): Promise<ServiceResult<SupervisorScopeLabel[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const [assignRes, zonesRes, wardsRes, deptsRes] = await Promise.all([
      supabase
        .from('supervisor_assignments')
        .select('id, user_id, zone_id, ward_id, department_id, is_active, created_at')
        .eq('user_id', userId)
        .eq('is_active', true),
      supabase.from('zones').select('id, zone_name, zone_code'),
      supabase.from('wards').select('id, ward_number, ward_name, zone_id, is_active'),
      supabase.from('departments').select('id, department_name, department_code, is_active'),
    ]);

    if (assignRes.error) {
      // Fall back gracefully if migration 0010 is not applied yet
      return { data: [], error: null };
    }

    const zoneMap = new Map(((zonesRes.data ?? []) as Zone[]).map((z) => [z.id, z]));
    const wardMap = new Map(((wardsRes.data ?? []) as Ward[]).map((w) => [w.id, w]));
    const deptMap = new Map(((deptsRes.data ?? []) as Department[]).map((d) => [d.id, d]));

    const labels: SupervisorScopeLabel[] = ((assignRes.data ?? []) as SupervisorAssignment[]).map(
      (sa) => {
        const z = sa.zone_id ? zoneMap.get(sa.zone_id) : undefined;
        const w = sa.ward_id ? wardMap.get(sa.ward_id) : undefined;
        const d = sa.department_id ? deptMap.get(sa.department_id) : undefined;
        return {
          id: sa.id,
          zoneLabel: z ? `${z.zone_name} (${z.zone_code})` : null,
          wardLabel: w ? `${w.ward_number} — ${w.ward_name}` : null,
          departmentLabel: d ? `${d.department_name} (${d.department_code})` : null,
        };
      },
    );

    return { data: labels, error: null };
  },

  async listReassignmentRequests(
    complaintId?: string,
  ): Promise<ServiceResult<ReassignmentRequestRecord[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    let query = supabase
      .from('complaint_reassignments')
      .select('id, complaint_id, requested_by, reason, status, reviewed_by, created_at')
      .order('created_at', { ascending: false })
      .limit(100);

    if (complaintId) {
      query = query.eq('complaint_id', complaintId);
    }

    const { data, error } = await query;
    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as ReassignmentRequestRecord[], error: null };
  },

  async listEscalationsInScope(): Promise<ServiceResult<EscalationQueueItem[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data: escRows, error: escErr } = await supabase
      .from('complaint_escalations')
      .select(
        'id, complaint_id, escalated_to, escalated_by, escalation_level, reason, status, reviewed_by, review_notes, reviewed_at, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(100);

    if (escErr) {
      return { data: null, error: escErr.message };
    }

    const escalations = (escRows ?? []) as ComplaintEscalation[];
    if (escalations.length === 0) {
      return { data: [], error: null };
    }

    const complaintIds = Array.from(new Set(escalations.map((e) => e.complaint_id)));
    const { data: compRows } = await supabase
      .from('complaints')
      .select('*')
      .in('id', complaintIds);

    const compMap = new Map(((compRows ?? []) as Complaint[]).map((c) => [c.id, c]));
    return {
      data: escalations.map((esc) => ({
        ...esc,
        complaint: compMap.get(esc.complaint_id) ?? null,
      })),
      error: null,
    };
  },

  /**
   * Assigns or reassigns a complaint to a target officer within authorized RLS scope.
   * Database trigger `trg_complaints_enforce_staff_scope` validates department/zone scope server-side.
   */
  async assignOrReassignComplaint(params: {
    complaint: Complaint;
    targetOfficer: ScopedOfficerSummary;
    actorUserId: string;
    reason: string;
    pendingReassignmentId?: string;
  }): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (!params.targetOfficer.is_active) {
      return { data: null, error: 'Selected officer account is inactive.' };
    }
    if (!params.targetOfficer.department_id) {
      return {
        data: null,
        error: 'Complaints must be assigned to an active department officer or department head.',
      };
    }
    if (params.reason.trim().length < 5) {
      return { data: null, error: 'Provide an assignment note (minimum 5 characters).' };
    }

    const nextStatus: ComplaintStatus =
      params.complaint.status === 'submitted' || params.complaint.status === 'triaged'
        ? 'assigned'
        : params.complaint.status;

    const { data: updated, error: updErr } = await supabase
      .from('complaints')
      .update({
        assigned_officer_id: params.targetOfficer.id,
        assigned_department_id: params.targetOfficer.department_id,
        status: nextStatus,
        reassignment_requested: false,
        reassignment_reason: null,
      })
      .eq('id', params.complaint.id)
      .select('*')
      .single();

    if (updErr) {
      return { data: null, error: updErr.message };
    }

    if (params.pendingReassignmentId) {
      await supabase
        .from('complaint_reassignments')
        .update({ status: 'approved', reviewed_by: params.actorUserId })
        .eq('id', params.pendingReassignmentId);
    } else if (params.complaint.reassignment_requested) {
      await supabase
        .from('complaint_reassignments')
        .update({ status: 'approved', reviewed_by: params.actorUserId })
        .eq('complaint_id', params.complaint.id)
        .eq('status', 'pending');
    }

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.actorUserId,
      old_status: params.complaint.status,
      new_status: nextStatus,
      remarks: `Assigned/Reassigned to ${params.targetOfficer.full_name} (${params.targetOfficer.designation}): ${params.reason.trim()}`,
    });

    await insertRoleNotifications([
      {
        user_id: params.targetOfficer.user_id,
        complaint_id: params.complaint.id,
        title: `Ticket Assigned: ${params.complaint.complaint_number}`,
        message: `${params.complaint.title} — ${params.reason.trim()}`,
        notification_type: 'assignment',
        target_role: 'officer',
        is_read: false,
      },
      {
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title: `Officer Assigned for ${params.complaint.complaint_number}`,
        message: `Your complaint has been assigned to ${params.targetOfficer.full_name} (${params.targetOfficer.designation}).`,
        notification_type: 'assignment',
        target_role: 'citizen',
        is_read: false,
      },
    ]);

    return { data: updated as Complaint, error: null };
  },

  /**
   * Approves or resolves an escalation record, or creates an approved escalation up to supervisor.
   */
  async reviewEscalation(params: {
    complaint: Complaint;
    decision: Extract<EscalationStatus, 'approved' | 'rejected' | 'resolved'>;
    actorUserId: string;
    notes: string;
    escalationId?: string;
    supervisorUserId?: string | null;
  }): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (params.notes.trim().length < 5) {
      return { data: null, error: 'Enter review notes (minimum 5 characters).' };
    }

    const nowIso = new Date().toISOString();

    if (params.escalationId) {
      const { error: updEscErr } = await supabase
        .from('complaint_escalations')
        .update({
          status: params.decision,
          reviewed_by: params.actorUserId,
          review_notes: params.notes.trim(),
          reviewed_at: nowIso,
        })
        .eq('id', params.escalationId);

      if (updEscErr) {
        return { data: null, error: updEscErr.message };
      }
    } else if (params.decision === 'approved') {
      const targetUser = params.supervisorUserId || params.actorUserId;
      const { error: insEscErr } = await supabase.from('complaint_escalations').insert({
        complaint_id: params.complaint.id,
        escalated_to: targetUser,
        escalated_by: params.actorUserId,
        escalation_level: 2,
        reason: params.notes.trim(),
        status: 'approved',
        reviewed_by: params.actorUserId,
        review_notes: params.notes.trim(),
        reviewed_at: nowIso,
      });
      if (insEscErr) {
        return { data: null, error: insEscErr.message };
      }
    }

    let updatedComplaint = params.complaint;
    const shouldMoveToEscalated =
      params.decision === 'approved' &&
      params.complaint.status !== 'escalated' &&
      !['resolved', 'closed', 'rejected'].includes(params.complaint.status);

    if (shouldMoveToEscalated) {
      const { data: compRow, error: compErr } = await supabase
        .from('complaints')
        .update({ status: 'escalated' })
        .eq('id', params.complaint.id)
        .select('*')
        .single();
      if (compErr) {
        return { data: null, error: compErr.message };
      }
      updatedComplaint = compRow as Complaint;
    }

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.actorUserId,
      old_status: params.complaint.status,
      new_status: updatedComplaint.status,
      remarks: `Escalation ${params.decision}: ${params.notes.trim()}`,
    });

    const notifications: Array<Record<string, unknown>> = [
      {
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title: `Escalation Update: ${params.complaint.complaint_number}`,
        message: `Your complaint escalation status was marked "${params.decision}".`,
        notification_type: 'escalation' as const,
        target_role: 'citizen',
        is_read: false,
      },
    ];

    if (params.supervisorUserId && params.decision === 'approved' && params.supervisorUserId !== params.actorUserId) {
      notifications.push({
        user_id: params.supervisorUserId,
        complaint_id: params.complaint.id,
        title: `Approved Escalation: ${params.complaint.complaint_number}`,
        message: params.notes.trim(),
        notification_type: 'escalation' as const,
        target_role: 'supervisor',
        is_read: false,
      });
    }

    if (params.complaint.assigned_officer_id) {
      try {
        const { data: offRow } = await supabase
          .from('officers')
          .select('user_id')
          .eq('id', params.complaint.assigned_officer_id)
          .eq('is_active', true)
          .maybeSingle();
        if (offRow?.user_id && offRow.user_id !== params.actorUserId) {
          notifications.push({
            user_id: offRow.user_id,
            complaint_id: params.complaint.id,
            title: `Supervisor Escalation Response: ${params.complaint.complaint_number}`,
            message: `Decision (${params.decision}): ${params.notes.trim()}`,
            notification_type: 'escalation' as const,
            target_role: 'officer',
            is_read: false,
          });
        }
      } catch {
        // Non-blocking: citizen & supervisor notices still send cleanly
      }
    }

    await insertRoleNotifications(notifications);
    return { data: updatedComplaint, error: null };
  },

  /**
   * Reviews completed field work: either Verify & Close ('closed') or Reopen ('reopened') with mandatory reason.
   */
  async reviewCompletedWork(params: {
    complaint: Complaint;
    decision: 'closed' | 'reopened';
    actorUserId: string;
    notes: string;
    assignedOfficerUserId?: string | null;
  }): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const check = validateStatusTransition({
      currentStatus: params.complaint.status,
      nextStatus: params.decision,
      remarks: params.notes,
    });
    if (!check.valid) {
      return { data: null, error: check.error };
    }

    const nowIso = new Date().toISOString();
    const trimmedNotes = params.notes.trim();
    const updatePayload: Record<string, unknown> = {
      status: params.decision,
    };

    if (params.decision === 'closed') {
      if (params.complaint.supervisor_verification_status !== 'approved') {
        updatePayload.supervisor_verification_status = 'approved';
        updatePayload.supervisor_verified_by = params.actorUserId;
        updatePayload.supervisor_verified_at = nowIso;
        updatePayload.supervisor_verification_remarks = trimmedNotes;
      }
      if (!params.complaint.resolved_at) {
        updatePayload.resolved_at = nowIso;
      }
    } else if (params.decision === 'reopened') {
      updatePayload.supervisor_verification_status = 'rejected';
      updatePayload.supervisor_verified_by = params.actorUserId;
      updatePayload.supervisor_verified_at = nowIso;
      updatePayload.supervisor_verification_remarks = trimmedNotes;
      updatePayload.resolved_at = null;
    }

    const { data: updated, error: updErr } = await supabase
      .from('complaints')
      .update(updatePayload)
      .eq('id', params.complaint.id)
      .select('*')
      .single();

    if (updErr) {
      return { data: null, error: updErr.message };
    }

    const actionLabel =
      params.decision === 'closed'
        ? 'Completed work verified and complaint closed'
        : 'Resolution rejected as inadequate; complaint reopened';

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.actorUserId,
      old_status: params.complaint.status,
      new_status: params.decision,
      remarks: `${actionLabel}: ${params.notes.trim()}`,
    });

    const notices: Array<Record<string, unknown>> = [
      {
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title:
          params.decision === 'closed'
            ? `Complaint Closed: ${params.complaint.complaint_number}`
            : `Complaint Reopened: ${params.complaint.complaint_number}`,
        message: params.notes.trim(),
        notification_type: params.decision === 'closed' ? ('resolution' as const) : ('status_update' as const),
        target_role: 'citizen',
        is_read: false,
      },
    ];

    if (params.assignedOfficerUserId && params.assignedOfficerUserId !== params.actorUserId) {
      notices.push({
        user_id: params.assignedOfficerUserId,
        complaint_id: params.complaint.id,
        title:
          params.decision === 'closed'
            ? `Work Approved: ${params.complaint.complaint_number}`
            : `Action Required — Reopened: ${params.complaint.complaint_number}`,
        message: params.notes.trim(),
        notification_type: 'status_update',
        target_role: 'officer',
        is_read: false,
      });
    }

    await insertRoleNotifications(notices);
    return { data: updated as Complaint, error: null };
  },

  /**
   * Sends a coordination notice from Supervisor/Department Head to a scoped staff colleague.
   */
  async contactDepartmentHead(params: {
    senderUserId: string;
    targetDeptHeadUserId: string;
    subject: string;
    message: string;
    complaint?: Complaint | null;
  }): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (params.subject.trim().length < 3 || params.message.trim().length < 5) {
      return {
        data: null,
        error: 'Enter both a subject (3+ chars) and message (5+ chars).',
      };
    }

    const { error: notifErr } = await supabase.from('notifications').insert({
      user_id: params.targetDeptHeadUserId,
      complaint_id: params.complaint?.id ?? null,
      title: params.subject.trim(),
      message: params.message.trim(),
      notification_type: params.complaint ? 'escalation' : 'info',
      is_read: false,
    });

    if (notifErr) {
      return { data: null, error: notifErr.message };
    }

    if (params.complaint) {
      await supabase.from('complaint_history').insert({
        complaint_id: params.complaint.id,
        changed_by: params.senderUserId,
        old_status: params.complaint.status,
        new_status: params.complaint.status,
        remarks: `Supervisor contacted department head (${params.subject.trim()}): ${params.message.trim()}`,
      });
    }

    return { data: null, error: null };
  },

  async listDisputedResolutions(): Promise<ServiceResult<DisputedResolutionItem[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data: fbRows, error: fbErr } = await supabase
      .from('complaint_feedback')
      .select(
        'id, complaint_id, citizen_id, rating, feedback_text, verification_outcome, resolution_cycle, reopened_complaint, supervisor_review_status, supervisor_reviewed_by, supervisor_review_notes, supervisor_reviewed_at, created_at',
      )
      .in('verification_outcome', ['not_resolved', 'partially_resolved'])
      .order('created_at', { ascending: false })
      .limit(50);

    if (fbErr) {
      return { data: null, error: fbErr.message };
    }

    const items = (fbRows ?? []) as ComplaintFeedback[];
    if (items.length === 0) {
      return { data: [], error: null };
    }

    const ids = Array.from(new Set(items.map((i) => i.complaint_id)));
    const { data: compRows } = await supabase.from('complaints').select('*').in('id', ids);
    const compMap = new Map(((compRows ?? []) as Complaint[]).map((c) => [c.id, c]));

    return {
      data: items.map((fb) => ({
        ...fb,
        complaint: compMap.get(fb.complaint_id) ?? null,
      })),
      error: null,
    };
  },

  async reviewDisputedResolution(params: {
    feedbackId: string;
    complaint: Complaint;
    decision: 'confirmed_reopen' | 'closed_after_review';
    notes: string;
    actorUserId: string;
    accessToken?: string;
  }): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (params.notes.trim().length < 5) {
      return { data: null, error: 'Enter dispute review notes (minimum 5 characters).' };
    }

    if (params.accessToken) {
      try {
        await fetchAiService(`/api/v1/supervisor/disputes/${params.feedbackId}/review`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${params.accessToken}` },
          body: JSON.stringify({
            decision: params.decision,
            notes: params.notes.trim(),
          }),
        });
        return { data: null, error: null };
      } catch (err) {
        if (err instanceof Error && /(403|404|400|422)/.test(err.message)) {
          return { data: null, error: err.message };
        }
      }
    }

    const nextStatus: ComplaintStatus =
      params.decision === 'confirmed_reopen' ? 'reopened' : 'closed';

    const { error: fbErr } = await supabase
      .from('complaint_feedback')
      .update({
        supervisor_review_status: params.decision,
        supervisor_reviewed_by: params.actorUserId,
        supervisor_review_notes: params.notes.trim(),
        supervisor_reviewed_at: new Date().toISOString(),
      })
      .eq('id', params.feedbackId);

    if (fbErr) {
      return { data: null, error: fbErr.message };
    }

    await supabase
      .from('complaints')
      .update({ status: nextStatus })
      .eq('id', params.complaint.id);

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.actorUserId,
      old_status: params.complaint.status,
      new_status: nextStatus,
      remarks: `Supervisor dispute review (${params.decision.replace(/_/g, ' ')}): ${params.notes.trim()}`,
    });

    const disputeNotices: Array<Record<string, unknown>> = [
      {
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title: `Supervisor Reviewed Verification: ${params.complaint.complaint_number}`,
        message: params.notes.trim(),
        notification_type: 'status_update',
        target_role: 'citizen',
        is_read: false,
      },
    ];

    if (params.complaint.assigned_officer_id) {
      try {
        const { data: offRow } = await supabase
          .from('officers')
          .select('user_id')
          .eq('id', params.complaint.assigned_officer_id)
          .eq('is_active', true)
          .maybeSingle();
        if (offRow?.user_id && offRow.user_id !== params.actorUserId) {
          disputeNotices.push({
            user_id: offRow.user_id,
            complaint_id: params.complaint.id,
            title: `Supervisor Escalation Response: ${params.complaint.complaint_number}`,
            message: `Supervisor decision (${params.decision.replace(/_/g, ' ')}): ${params.notes.trim()}`,
            notification_type: params.decision === 'confirmed_reopen' ? 'escalation' : 'status_update',
            target_role: 'officer',
            is_read: false,
          });
        }
      } catch {
        // Non-blocking
      }
    }

    await insertRoleNotifications(disputeNotices);

    return { data: null, error: null };
  },

  /**
   * Supervisor Resolution Verification workflow:
   * - Approved -> marks complaint 'resolved' ('Supervisor Verified'), logs audit history, and notifies citizen & officer.
   * - Rejected -> requires mandatory remarks (>= 5 chars), sets 'reopened' & 'supervisor_verification_status = rejected',
   *   optionally reassigns to an active in-scope officer, and notifies officer & citizen.
   */
  async verifyResolutionBySupervisor(params: {
    complaint: Complaint;
    decision: 'approved' | 'rejected';
    remarks: string;
    actorUserId: string;
    assignedOfficerUserId?: string | null;
    reassignOfficer?: ScopedOfficerSummary | null;
    accessToken?: string;
  }): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const trimmedRemarks = params.remarks.trim();
    if (params.decision === 'rejected' && trimmedRemarks.length < 5) {
      return {
        data: null,
        error: 'Mandatory rejection remarks (minimum 5 characters) are required to return the complaint for rework.',
      };
    }

    if (params.accessToken) {
      try {
        await fetchAiService(
          `/api/v1/supervisor/complaints/${params.complaint.id}/verify-resolution`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${params.accessToken}` },
            body: JSON.stringify({
              decision: params.decision,
              remarks: trimmedRemarks || undefined,
              reassign_officer_id:
                params.decision === 'rejected' ? params.reassignOfficer?.id ?? null : null,
            }),
          },
        );
        const { data: refreshed } = await supabase
          .from('complaints')
          .select('*')
          .eq('id', params.complaint.id)
          .maybeSingle();
        if (refreshed) {
          return { data: refreshed as Complaint, error: null };
        }
      } catch (err) {
        if (err instanceof Error && /(403|404|400|422)/.test(err.message)) {
          return { data: null, error: err.message };
        }
      }
    }

    const nowIso = new Date().toISOString();
    const effectiveRemarks =
      trimmedRemarks || 'Supervisor verified completed field work and resolution evidence.';
    const nextStatus: ComplaintStatus = params.decision === 'approved' ? 'resolved' : 'reopened';
    const updatePayload: Record<string, unknown> = {
      status: nextStatus,
      supervisor_verification_status: params.decision,
      supervisor_verified_by: params.actorUserId,
      supervisor_verified_at: nowIso,
      supervisor_verification_remarks: effectiveRemarks,
      resolved_at: params.decision === 'approved' ? params.complaint.resolved_at || nowIso : null,
    };

    if (params.decision === 'rejected' && params.reassignOfficer) {
      if (!params.reassignOfficer.is_active || !params.reassignOfficer.department_id) {
        return { data: null, error: 'Selected replacement officer must be active and mapped to a department.' };
      }
      updatePayload.assigned_officer_id = params.reassignOfficer.id;
      updatePayload.assigned_department_id = params.reassignOfficer.department_id;
    }

    const { data: updated, error: updErr } = await supabase
      .from('complaints')
      .update(updatePayload)
      .eq('id', params.complaint.id)
      .select('*')
      .single();

    if (updErr) {
      return { data: null, error: updErr.message };
    }

    const historyRemark =
      params.decision === 'approved'
        ? `Supervisor verified resolution: ${effectiveRemarks}`
        : `Supervisor rejected resolution and reopened: ${effectiveRemarks}`;

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.actorUserId,
      old_status: params.complaint.status,
      new_status: nextStatus,
      remarks: historyRemark,
    });

    const notices: Array<Record<string, unknown>> = [];
    if (params.decision === 'approved') {
      notices.push(
        {
          user_id: params.complaint.citizen_id,
          complaint_id: params.complaint.id,
          title: `Your Complaint Has Been Resolved! (${params.complaint.complaint_number})`,
          message: `Your complaint ${params.complaint.complaint_number} (${params.complaint.category}) has been verified and resolved by the Zone Supervisor. Remarks: ${effectiveRemarks}. Please review and submit your feedback.`,
          notification_type: 'resolution',
          target_role: 'citizen',
          is_read: false,
        },
        {
          user_id: params.complaint.citizen_id,
          complaint_id: params.complaint.id,
          title: `Feedback Requested: ${params.complaint.complaint_number}`,
          message: 'Supervisor verification is complete. Please rate and confirm the completed resolution.',
          notification_type: 'feedback_request',
          target_role: 'citizen',
          is_read: false,
        },
      );
    } else {
      notices.push({
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title: `Rework Ordered After Inspection: ${params.complaint.complaint_number}`,
        message: `Zone Supervisor requested field rework before closing ${params.complaint.complaint_number}: ${effectiveRemarks}`,
        notification_type: 'status_update',
        target_role: 'citizen',
        is_read: false,
      });
    }

    const notifyOfficerUid =
      (params.decision === 'rejected' && params.reassignOfficer?.user_id) ||
      params.assignedOfficerUserId;
    if (notifyOfficerUid && notifyOfficerUid !== params.actorUserId) {
      notices.push({
        user_id: notifyOfficerUid,
        complaint_id: params.complaint.id,
        title:
          params.decision === 'approved'
            ? `Work Approved by Supervisor: ${params.complaint.complaint_number}`
            : `Action Required — Verification Rejected: ${params.complaint.complaint_number}`,
        message: effectiveRemarks,
        notification_type: params.decision === 'approved' ? 'status_update' : 'escalation',
        target_role: 'officer',
        is_read: false,
      });
    }

    await insertRoleNotifications(notices);

    return { data: updated as Complaint, error: null };
  },
};
