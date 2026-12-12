import { sanitizeUploadFilename, validateImageUpload } from '@/lib/fileValidation';
import { supabase } from '@/lib/supabase';
import { validateStatusTransition } from '@/lib/workflow';
import { complaintService } from '@/services/complaintService';
import { insertRoleNotifications } from '@/services/notificationService';
import type {
  Complaint,
  ComplaintHistory,
  ComplaintMedia,
  ComplaintStatus,
  Department,
  MediaPurpose,
  RoutingHistoryEntry,
  ServiceResult,
  Ward,
  Zone,
} from '@/types';

export interface OfficerComplaintFullDetail {
  complaint: Complaint;
  department: Department | null;
  ward: Ward | null;
  zone: Zone | null;
  assignedOfficerLabel: string | null;
  history: ComplaintHistory[];
  routingAudit?: RoutingHistoryEntry[];
  citizenPhotos: Array<ComplaintMedia & { signedUrl: string | null }>;
  inspectionPhotos: Array<ComplaintMedia & { signedUrl: string | null }>;
  resolutionPhotos: Array<ComplaintMedia & { signedUrl: string | null }>;
}

/**
 * Officer workflow service backed directly by Supabase PostgreSQL + Storage + RLS.
 * All mutations enforce `can_access_complaint` via RLS so officers cannot modify out-of-scope tickets.
 */
export const officerService = {
  async getComplaintWorkspace(
    complaintId: string,
  ): Promise<ServiceResult<OfficerComplaintFullDetail>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data: row, error: fetchErr } = await supabase
      .from('complaints')
      .select('*')
      .eq('id', complaintId)
      .maybeSingle();

    if (fetchErr) {
      return { data: null, error: fetchErr.message };
    }
    if (!row) {
      return { data: null, error: 'Complaint not found or outside your permission scope.' };
    }

    const complaint = row as Complaint;

    const [historyRes, mediaRes, deptRes, wardRes, zoneRes, officerRes, routingRes] = await Promise.all([
      complaintService.listComplaintHistory(complaint.id),
      supabase
        .from('complaint_media')
        .select('id, complaint_id, file_path, media_type, media_purpose, uploaded_by, uploaded_at')
        .eq('complaint_id', complaint.id)
        .order('uploaded_at', { ascending: false }),
      complaint.assigned_department_id
        ? supabase
            .from('departments')
            .select(
              'id, department_name, department_code, description, main_department_id, contact_email, require_resolution_proof, is_active',
            )
            .eq('id', complaint.assigned_department_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      complaint.ward_id
        ? supabase
            .from('wards')
            .select('id, ward_number, ward_name, zone_id, boundary_geojson, is_active')
            .eq('id', complaint.ward_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      complaint.zone_id
        ? supabase
            .from('zones')
            .select('id, zone_name, zone_code')
            .eq('id', complaint.zone_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      complaint.assigned_officer_id
        ? supabase
            .from('officers')
            .select('id, designation, user_id')
            .eq('id', complaint.assigned_officer_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      supabase
        .from('routing_history')
        .select(
          'id, complaint_id, category, subcategory, ward_id, zone_id, department_id, officer_id, fallback_officer_id, routing_status, routing_priority, used_fallback, escalated, explanation, created_at',
        )
        .eq('complaint_id', complaint.id)
        .order('created_at', { ascending: false })
        .limit(10),
    ]);

    let assignedOfficerLabel: string | null = null;
    if (officerRes.data) {
      const off = officerRes.data as { id: string; designation: string; user_id: string };
      const { data: userRow } = await supabase
        .from('users')
        .select('full_name')
        .eq('id', off.user_id)
        .maybeSingle();
      assignedOfficerLabel = userRow?.full_name
        ? `${userRow.full_name} (${off.designation})`
        : off.designation;
    }

    const mediaRows = (mediaRes.data ?? []) as ComplaintMedia[];
    const mediaWithUrls = await Promise.all(
      mediaRows.map(async (item) => ({
        ...item,
        signedUrl: await complaintService.getSignedMediaUrl(item.file_path),
      })),
    );

    const citizenPhotos = mediaWithUrls.filter(
      (m) => !m.media_purpose || m.media_purpose === 'citizen_evidence',
    );
    const inspectionPhotos = mediaWithUrls.filter((m) => m.media_purpose === 'officer_inspection');
    const resolutionPhotos = mediaWithUrls.filter((m) => m.media_purpose === 'officer_resolution');

    return {
      data: {
        complaint,
        department: (deptRes.data as Department | null) ?? null,
        ward: (wardRes.data as Ward | null) ?? null,
        zone: (zoneRes.data as Zone | null) ?? null,
        assignedOfficerLabel,
        history: historyRes.data ?? [],
        routingAudit: (routingRes.data ?? []) as RoutingHistoryEntry[],
        citizenPhotos,
        inspectionPhotos,
        resolutionPhotos,
      },
      error: null,
    };
  },

  async transitionStatus(params: {
    complaint: Complaint;
    nextStatus: ComplaintStatus;
    officerUserId: string;
    remarks?: string;
    completionSummary?: string;
    requireResolutionProof?: boolean;
    resolutionPhotoCount?: number;
  }): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const validation = validateStatusTransition({
      currentStatus: params.complaint.status,
      nextStatus: params.nextStatus,
      actorRole: 'officer',
      remarks: params.remarks,
      completionSummary: params.completionSummary,
      requireResolutionProof: params.requireResolutionProof,
      resolutionPhotoCount: params.resolutionPhotoCount,
    });

    if (!validation.valid) {
      return { data: null, error: validation.error };
    }

    const effectiveNextStatus: ComplaintStatus = params.nextStatus;

    const nowIso = new Date().toISOString();
    const updateFields: Record<string, unknown> = {
      status: effectiveNextStatus,
    };

    if (effectiveNextStatus === 'accepted' && !params.complaint.accepted_at) {
      updateFields.accepted_at = nowIso;
    }
    if (effectiveNextStatus === 'in_progress' && !params.complaint.started_at) {
      updateFields.started_at = nowIso;
    }
    if (effectiveNextStatus === 'awaiting_verification') {
      updateFields.supervisor_verification_status = 'pending';
      updateFields.work_completion_summary =
        params.completionSummary?.trim() || params.remarks?.trim() || null;
    }
    if (effectiveNextStatus === 'resolved') {
      updateFields.resolved_at = nowIso;
      updateFields.work_completion_summary =
        params.completionSummary?.trim() || params.remarks?.trim() || null;
    }
    if (effectiveNextStatus === 'rejected') {
      updateFields.rejection_reason = params.remarks?.trim() || null;
    }

    const { data: updated, error: updateErr } = await supabase
      .from('complaints')
      .update(updateFields)
      .eq('id', params.complaint.id)
      .select('*')
      .single();

    if (updateErr) {
      return { data: null, error: updateErr.message };
    }

    const historyRemark =
      params.remarks?.trim() ||
      params.completionSummary?.trim() ||
      `Officer updated status to ${effectiveNextStatus.replace('_', ' ')}`;

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.officerUserId,
      old_status: params.complaint.status,
      new_status: effectiveNextStatus,
      remarks:
        effectiveNextStatus === 'awaiting_verification'
          ? `Submitted for Supervisor Verification: ${historyRemark}`
          : historyRemark,
    });

    let departmentLabel = 'Responsible Department';
    if (effectiveNextStatus === 'resolved' && params.complaint.assigned_department_id) {
      try {
        const { data: deptRow } = await supabase
          .from('departments')
          .select('department_name, department_code')
          .eq('id', params.complaint.assigned_department_id)
          .maybeSingle();
        if (deptRow?.department_name) {
          departmentLabel = deptRow.department_code
            ? `${deptRow.department_name} (${deptRow.department_code})`
            : deptRow.department_name;
        }
      } catch {
        // Non-blocking fallback
      }
    }

    const resolvedDateStr = new Date(nowIso).toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });

    const statusTitle =
      effectiveNextStatus === 'accepted'
        ? `Officer Accepted: ${params.complaint.complaint_number}`
        : effectiveNextStatus === 'in_progress'
          ? `Work Started: ${params.complaint.complaint_number}`
          : effectiveNextStatus === 'on_hold'
            ? `Complaint ${params.complaint.complaint_number} Put On Hold`
            : effectiveNextStatus === 'rejected'
              ? `Complaint ${params.complaint.complaint_number} Rejected`
              : effectiveNextStatus === 'awaiting_verification'
                ? `Work Completed — Pending Supervisor Verification: ${params.complaint.complaint_number}`
                : effectiveNextStatus === 'resolved'
                  ? `Your Complaint Has Been Resolved! (${params.complaint.complaint_number})`
                  : `Complaint ${params.complaint.complaint_number} ${effectiveNextStatus.replace('_', ' ')}`;

    const statusMessage =
      effectiveNextStatus === 'resolved'
        ? `Your complaint ${params.complaint.complaint_number} (${params.complaint.category}) has been marked as resolved by ${departmentLabel} on ${resolvedDateStr}. Remarks: ${historyRemark}. Please review the resolution details and provide your feedback.`
        : effectiveNextStatus === 'awaiting_verification'
          ? `Field work for ${params.complaint.complaint_number} is complete and awaiting Zone Supervisor verification. Completion summary: ${historyRemark}`
          : effectiveNextStatus === 'on_hold'
            ? `Complaint ${params.complaint.complaint_number} was placed on hold. Reason: ${historyRemark}`
            : effectiveNextStatus === 'rejected'
              ? `Complaint ${params.complaint.complaint_number} was closed as rejected. Reason: ${historyRemark}`
              : historyRemark;

    let shouldInsertResolutionNotif = true;
    if (effectiveNextStatus === 'resolved') {
      try {
        const { data: existingRes } = await supabase
          .from('notifications')
          .select('id, created_at')
          .eq('complaint_id', params.complaint.id)
          .eq('notification_type', 'resolution')
          .order('created_at', { ascending: false })
          .limit(1);
        const latestNotifTs = existingRes?.[0]?.created_at
          ? new Date(existingRes[0].created_at as string).getTime()
          : 0;
        const complaintUpdatedTs = new Date(params.complaint.updated_at).getTime();
        // Prevent duplicate notification if status update to 'resolved' is retried without a reopen cycle
        if (
          latestNotifTs > 0 &&
          (params.complaint.status === 'resolved' || latestNotifTs >= complaintUpdatedTs)
        ) {
          shouldInsertResolutionNotif = false;
        }
      } catch {
        shouldInsertResolutionNotif = true;
      }
    }

    const notificationsToInsert: Array<Record<string, unknown>> = [];
    if (effectiveNextStatus !== 'resolved' || shouldInsertResolutionNotif) {
      notificationsToInsert.push({
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title: statusTitle,
        message: statusMessage,
        notification_type: effectiveNextStatus === 'resolved' ? 'resolution' : 'status_update',
        target_role: 'citizen',
        is_read: false,
      });
    }

    if (effectiveNextStatus === 'resolved' && shouldInsertResolutionNotif) {
      notificationsToInsert.push({
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title: `Feedback Requested: ${params.complaint.complaint_number}`,
        message: 'Please rate and share feedback on the completed repair from your complaint details page.',
        notification_type: 'feedback_request',
        target_role: 'citizen',
        is_read: false,
      });
    }

    await insertRoleNotifications(notificationsToInsert);

    return { data: updated as Complaint, error: null };
  },

  async requestAdditionalInfo(params: {
    complaint: Complaint;
    actorUserId: string;
    question: string;
    holdComplaint?: boolean;
  }): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (params.question.trim().length < 5) {
      return { data: null, error: 'Enter a clear request for the citizen (minimum 5 characters).' };
    }

    const nextStatus: ComplaintStatus = params.holdComplaint ? 'on_hold' : params.complaint.status;
    const { data: updated, error: updErr } = await supabase
      .from('complaints')
      .update({
        status: nextStatus,
        info_requested_at: new Date().toISOString(),
        info_request_message: params.question.trim(),
      })
      .eq('id', params.complaint.id)
      .select('*')
      .single();

    if (updErr) {
      return { data: null, error: updErr.message };
    }

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.actorUserId,
      old_status: params.complaint.status,
      new_status: nextStatus,
      remarks: `Additional information requested: ${params.question.trim()}`,
    });

    await insertRoleNotifications([
      {
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title: `Additional Information Requested: ${params.complaint.complaint_number}`,
        message: params.question.trim(),
        notification_type: 'info_request',
        target_role: 'citizen',
        is_read: false,
      },
    ]);

    return { data: updated as Complaint, error: null };
  },

  async addProgressRemark(
    complaint: Complaint,
    officerUserId: string,
    remarks: string,
  ): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (remarks.trim().length < 3) {
      return { data: null, error: 'Progress remark cannot be empty.' };
    }

    const { error: histErr } = await supabase.from('complaint_history').insert({
      complaint_id: complaint.id,
      changed_by: officerUserId,
      old_status: complaint.status,
      new_status: complaint.status,
      remarks: remarks.trim(),
    });

    if (histErr) {
      return { data: null, error: histErr.message };
    }

    await insertRoleNotifications([
      {
        user_id: complaint.citizen_id,
        complaint_id: complaint.id,
        title: `Officer Update on ${complaint.complaint_number}`,
        message: remarks.trim(),
        notification_type: 'status_update',
        target_role: 'citizen',
        is_read: false,
      },
    ]);

    return { data: null, error: null };
  },

  async uploadOfficerPhoto(
    officerUserId: string,
    complaintId: string,
    file: File,
    purpose: Extract<MediaPurpose, 'officer_inspection' | 'officer_resolution'>,
  ): Promise<ServiceResult<ComplaintMedia>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const validation = validateImageUpload(file);
    if (!validation.valid) {
      return { data: null, error: validation.error };
    }

    const safeName = sanitizeUploadFilename(file.name);
    const storagePath = `${officerUserId}/${complaintId}/${Date.now()}-${safeName}`;

    const { error: uploadErr } = await supabase.storage
      .from('complaint-media')
      .upload(storagePath, file, { cacheControl: '3600', upsert: false });

    if (uploadErr) {
      return { data: null, error: uploadErr.message };
    }

    const { data, error: mediaErr } = await supabase
      .from('complaint_media')
      .insert({
        complaint_id: complaintId,
        file_path: storagePath,
        media_type: 'image',
        media_purpose: purpose,
        uploaded_by: officerUserId,
      })
      .select('id, complaint_id, file_path, media_type, media_purpose, uploaded_by, uploaded_at')
      .single();

    if (mediaErr) {
      return { data: null, error: mediaErr.message };
    }

    return { data: data as ComplaintMedia, error: null };
  },

  async requestReassignment(
    complaint: Complaint,
    officerUserId: string,
    reason: string,
  ): Promise<ServiceResult<null>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (reason.trim().length < 5) {
      return { data: null, error: 'Enter a clear reassignment reason (minimum 5 characters).' };
    }

    const { error: reqErr } = await supabase.from('complaint_reassignments').insert({
      complaint_id: complaint.id,
      requested_by: officerUserId,
      reason: reason.trim(),
      status: 'pending',
    });

    if (reqErr) {
      return { data: null, error: reqErr.message };
    }

    await supabase
      .from('complaints')
      .update({
        reassignment_requested: true,
        reassignment_reason: reason.trim(),
      })
      .eq('id', complaint.id);

    await supabase.from('complaint_history').insert({
      complaint_id: complaint.id,
      changed_by: officerUserId,
      old_status: complaint.status,
      new_status: complaint.status,
      remarks: `Reassignment requested: ${reason.trim()}`,
    });

    try {
      const { data: myOfficer } = await supabase
        .from('officers')
        .select('escalation_supervisor_id')
        .eq('user_id', officerUserId)
        .eq('is_active', true)
        .maybeSingle();

      if (myOfficer?.escalation_supervisor_id) {
        await insertRoleNotifications([
          {
            user_id: myOfficer.escalation_supervisor_id,
            complaint_id: complaint.id,
            title: `Assistance / Reassignment Requested: ${complaint.complaint_number}`,
            message: reason.trim(),
            notification_type: 'escalation',
            target_role: 'supervisor',
            is_read: false,
          },
        ]);
      }
    } catch {
      // Non-blocking: request record and timeline entry already persisted
    }

    return { data: null, error: null };
  },

  async escalateComplaint(params: {
    complaint: Complaint;
    officerUserId: string;
    supervisorUserId: string | null;
    reason: string;
  }): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }
    if (params.reason.trim().length < 5) {
      return { data: null, error: 'Enter an escalation reason (minimum 5 characters).' };
    }

    const validation = validateStatusTransition({
      currentStatus: params.complaint.status,
      nextStatus: 'escalated',
      remarks: params.reason,
    });
    if (!validation.valid) {
      return { data: null, error: validation.error };
    }

    const targetSupervisor = params.supervisorUserId || params.officerUserId;
    const { error: escErr } = await supabase.from('complaint_escalations').insert({
      complaint_id: params.complaint.id,
      escalated_to: targetSupervisor,
      escalation_level: 1,
      reason: params.reason.trim(),
    });

    if (escErr) {
      return { data: null, error: escErr.message };
    }

    const { data: updated, error: updErr } = await supabase
      .from('complaints')
      .update({ status: 'escalated' })
      .eq('id', params.complaint.id)
      .select('*')
      .single();

    if (updErr) {
      return { data: null, error: updErr.message };
    }

    await supabase.from('complaint_history').insert({
      complaint_id: params.complaint.id,
      changed_by: params.officerUserId,
      old_status: params.complaint.status,
      new_status: 'escalated',
      remarks: `Escalated to supervisor: ${params.reason.trim()}`,
    });

    await insertRoleNotifications([
      {
        user_id: targetSupervisor,
        complaint_id: params.complaint.id,
        title: `Escalated Complaint: ${params.complaint.complaint_number}`,
        message: params.reason.trim(),
        notification_type: 'escalation',
        target_role: 'supervisor',
        is_read: false,
      },
      {
        user_id: params.complaint.citizen_id,
        complaint_id: params.complaint.id,
        title: `Complaint ${params.complaint.complaint_number} Escalated`,
        message: 'Your complaint has been escalated to a supervisor for priority review.',
        notification_type: 'escalation',
        target_role: 'citizen',
        is_read: false,
      },
    ]);

    return { data: updated as Complaint, error: null };
  },
};
