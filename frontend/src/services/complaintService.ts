import { fetchAiService } from '@/lib/api';
import { sanitizeUploadFilename, validateImageUpload } from '@/lib/fileValidation';
import { supabase } from '@/lib/supabase';
import type {
  Complaint,
  ComplaintCategory,
  ComplaintEscalation,
  ComplaintFeedback,
  ComplaintHistory,
  ComplaintMedia,
  ComplaintReport,
  Department,
  MediaPurpose,
  ServiceResult,
  SlaRule,
  VerificationOutcome,
  Ward,
  Zone,
} from '@/types';

export interface VerifyResolutionInput {
  complaintId: string;
  citizenId: string;
  verificationOutcome: VerificationOutcome;
  rating: number;
  feedbackText?: string;
  reopenIfNotResolved?: boolean;
  supportPhotos?: File[];
  accessToken?: string;
}

export interface VerifyResolutionResult {
  feedback_id?: string;
  complaint_id: string;
  verification_outcome: VerificationOutcome;
  resolution_cycle: number;
  reopened_complaint: boolean;
  new_complaint_status: string;
  supervisor_review_status: string;
  message: string;
}

export interface CreateComplaintInput {
  citizen_id: string;
  title: string;
  description: string;
  category: string;
  subcategory?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  address?: string | null;
  ward_id?: string | null;
  zone_id?: string | null;
}

export interface ComplaintDetailData {
  complaint: Complaint;
  department: Department | null;
  ward: Ward | null;
  zone: Zone | null;
  assignedOfficerLabel?: string | null;
  supervisorLabel?: string | null;
  history: ComplaintHistory[];
  media: Array<ComplaintMedia & { signedUrl: string | null }>;
  reports: ComplaintReport[];
  feedback: ComplaintFeedback[];
}

export interface ProcessImageEvidence {
  image_category?: string;
  image_confidence?: number | null;
  visible_damage_indicators?: string[];
  image_usable_count?: number;
}

export interface ProcessComplaintResult {
  complaint_id: string;
  complaint_number: string;
  status: string;
  category: string;
  severity: string;
  ai_confidence: number | null;
  text_predicted_category?: string | null;
  text_confidence?: number | null;
  image_predicted_category?: string | null;
  image_confidence?: number | null;
  needs_human_review?: boolean;
  ward_code: string | null;
  zone_code: string | null;
  assigned_department_code: string | null;
  assigned_department_name: string | null;
  due_at: string | null;
  message: string;
}

export interface CorroborateComplaintResult {
  complaint_number: string;
  status: string;
  message: string;
}

/** Complaint & workflow data service backed by Supabase PostgreSQL + Storage + FastAPI triage. */
export const complaintService = {
  async listMyComplaints(citizenId: string): Promise<ServiceResult<Complaint[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    let effectiveCitizenId = citizenId;
    if (typeof supabase.auth?.getUser === 'function') {
      try {
        const { data: authData } = await supabase.auth.getUser();
        if (authData?.user?.id) {
          effectiveCitizenId = authData.user.id;
        }
      } catch {
        // Fall back to caller-supplied citizenId when auth client is mocked/offline
      }
    }

    if (!effectiveCitizenId) {
      return { data: null, error: 'You must be signed in to view your complaint history.' };
    }

    const { data, error } = await supabase
      .from('complaints')
      .select('*')
      .eq('citizen_id', effectiveCitizenId)
      .order('created_at', { ascending: false });

    if (error) {
      if (import.meta.env.DEV) {
        console.error('Supabase complaint history query failed:', error);
      }
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as Complaint[], error: null };
  },

  async getComplaintDetail(complaintId: string): Promise<ServiceResult<ComplaintDetailData>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data: complaintRow, error: complaintError } = await supabase
      .from('complaints')
      .select('*')
      .eq('id', complaintId)
      .maybeSingle();

    if (complaintError) {
      return { data: null, error: complaintError.message };
    }
    if (!complaintRow) {
      return { data: null, error: 'Complaint not found or access denied.' };
    }

    const complaint = complaintRow as Complaint;

    const [historyRes, mediaRes, reportsRes, feedbackRes, deptRes, wardRes, zoneRes] =
      await Promise.all([
        this.listComplaintHistory(complaint.id),
        this.listComplaintMedia(complaint.id),
        this.listComplaintReports(complaint.id),
        this.listComplaintFeedback(complaint.id),
        complaint.assigned_department_id
          ? supabase
              .from('departments')
              .select('id, department_name, department_code, description, main_department_id, contact_email, is_active')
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
      ]);

    const mediaWithUrls = await Promise.all(
      (mediaRes.data ?? []).map(async (item) => {
        const signedUrl = await this.getSignedMediaUrl(item.file_path);
        return { ...item, signedUrl };
      }),
    );

    let assignedOfficerLabel: string | null = null;
    let supervisorLabel: string | null = null;
    if (complaint.assigned_officer_id) {
      try {
        const { data: offRow } = await supabase
          .from('officers')
          .select('designation, user_id, escalation_supervisor_id')
          .eq('id', complaint.assigned_officer_id)
          .maybeSingle();
        if (offRow) {
          const off = offRow as {
            designation: string;
            user_id: string;
            escalation_supervisor_id?: string | null;
          };
          const { data: offUser } = await supabase
            .from('users')
            .select('full_name')
            .eq('id', off.user_id)
            .maybeSingle();
          assignedOfficerLabel = offUser?.full_name
            ? `${offUser.full_name} (${off.designation})`
            : off.designation;

          if (off.escalation_supervisor_id) {
            const { data: supUser } = await supabase
              .from('users')
              .select('full_name')
              .eq('id', off.escalation_supervisor_id)
              .maybeSingle();
            if (supUser?.full_name) {
              supervisorLabel = supUser.full_name;
            }
          }
        }
      } catch {
        // Non-blocking if RLS restricts staff identity fields
      }
    }

    return {
      data: {
        complaint,
        department: (deptRes.data as Department | null) ?? null,
        ward: (wardRes.data as Ward | null) ?? null,
        zone: (zoneRes.data as Zone | null) ?? null,
        assignedOfficerLabel,
        supervisorLabel,
        history: historyRes.data ?? [],
        media: mediaWithUrls,
        reports: reportsRes.data ?? [],
        feedback: feedbackRes.data ?? [],
      },
      error: null,
    };
  },

  /**
   * Lists complaints accessible to the authenticated officer/supervisor/dept-head via RLS.
   */
  async listScopedComplaints(limit = 50): Promise<ServiceResult<Complaint[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaints')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as Complaint[], error: null };
  },

  async listAssignedComplaints(officerId: string): Promise<ServiceResult<Complaint[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaints')
      .select('*')
      .eq('assigned_officer_id', officerId)
      .order('created_at', { ascending: false });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as Complaint[], error: null };
  },

  async listDepartmentComplaints(departmentId: string): Promise<ServiceResult<Complaint[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaints')
      .select('*')
      .eq('assigned_department_id', departmentId)
      .order('created_at', { ascending: false });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as Complaint[], error: null };
  },

  async listCategories(): Promise<ServiceResult<ComplaintCategory[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaint_categories')
      .select('id, category_name, subcategories, default_department_id, active')
      .eq('active', true)
      .order('category_name', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as ComplaintCategory[], error: null };
  },

  async listSlaRules(): Promise<ServiceResult<SlaRule[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('sla_rules')
      .select('id, category, severity, resolution_hours')
      .order('category', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as SlaRule[], error: null };
  },

  async listComplaintHistory(complaintId: string): Promise<ServiceResult<ComplaintHistory[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaint_history')
      .select('id, complaint_id, changed_by, old_status, new_status, remarks, created_at')
      .eq('complaint_id', complaintId)
      .order('created_at', { ascending: true });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as ComplaintHistory[], error: null };
  },

  async listEscalations(): Promise<ServiceResult<ComplaintEscalation[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaint_escalations')
      .select('id, complaint_id, escalated_to, escalation_level, reason, created_at')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as ComplaintEscalation[], error: null };
  },

  /**
   * Citizen submission strictly sets status to 'submitted' and risk_score to 0 while omitting
   * staff/AI triage & assignment fields so RLS WITH CHECK passes without allowing tampering.
   */
  async createComplaint(input: CreateComplaintInput): Promise<ServiceResult<Complaint>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    let effectiveCitizenId = input.citizen_id;
    if (typeof supabase.auth?.getUser === 'function') {
      try {
        const { data: authData, error: authError } = await supabase.auth.getUser();
        if (authData?.user?.id) {
          effectiveCitizenId = authData.user.id;
        } else if (typeof supabase.auth?.getSession === 'function') {
          const { data: sessionData } = await supabase.auth.getSession();
          if (sessionData?.session?.user?.id) {
            effectiveCitizenId = sessionData.session.user.id;
          } else if (authError || !effectiveCitizenId) {
            return {
              data: null,
              error: 'Your login session has expired. Please sign in again before submitting a complaint.',
            };
          }
        }
      } catch {
        // Preserve caller-supplied citizen_id when auth helper is unavailable in tests
      }
    }

    if (!effectiveCitizenId) {
      return {
        data: null,
        error: 'Unable to determine authenticated citizen ID. Please sign in again.',
      };
    }

    const insertPayload = {
      citizen_id: effectiveCitizenId,
      title: input.title,
      description: input.description ?? '',
      category: input.category,
      subcategory: input.subcategory ?? null,
      status: 'submitted' as const,
      risk_score: 0,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      address: input.address ?? null,
      ward_id: input.ward_id ?? null,
      zone_id: input.zone_id ?? null,
    };

    const runInsert = () =>
      supabase!.from('complaints').insert(insertPayload).select('*').single();

    let { data, error } = await runInsert();

    // Self-heal once if public.users row was missing (complaints_citizen_id_fkey) or owner RLS pre-sync failed
    if (
      error &&
      /complaints_citizen_id_fkey|row-level security policy for table "?complaints"?/i.test(
        error.message,
      ) &&
      typeof supabase.rpc === 'function'
    ) {
      try {
        const rpcRes = await supabase.rpc('ensure_current_user_profile');
        if (!rpcRes?.error) {
          const retryRes = await runInsert();
          data = retryRes.data;
          error = retryRes.error;
        }
      } catch {
        // Keep the original database error if helper RPC is not yet deployed
      }
    }

    if (error || !data) {
      const rawMsg = error?.message ?? 'Supabase did not return the saved complaint record.';
      if (import.meta.env.DEV) {
        console.error('Supabase complaint insert failed:', error);
      }
      const msg = /complaints_citizen_id_fkey/i.test(rawMsg)
        ? 'Your user profile record is not initialized in public.users yet. Apply migration 202612100015_fix_complaint_insert_and_history_rls.sql or contact support.'
        : /row-level security policy/i.test(rawMsg)
          ? `Database security policy rejected this complaint: ${rawMsg}`
          : rawMsg;
      return { data: null, error: msg };
    }

    return { data: data as Complaint, error: null };
  },

  async uploadComplaintImage(
    userId: string,
    complaintId: string,
    file: File,
    mediaPurpose: MediaPurpose = 'citizen_evidence',
  ): Promise<ServiceResult<ComplaintMedia>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const validation = validateImageUpload(file);
    if (!validation.valid) {
      return { data: null, error: validation.error };
    }

    const safeName = sanitizeUploadFilename(file.name);
    const storagePath = `${userId}/${complaintId}/${Date.now()}-${safeName}`;

    const { error: uploadError } = await supabase.storage
      .from('complaint-media')
      .upload(storagePath, file, {
        cacheControl: '3600',
        upsert: false,
      });

    if (uploadError) {
      return { data: null, error: uploadError.message };
    }

    const { data: mediaRow, error: mediaError } = await supabase
      .from('complaint_media')
      .insert({
        complaint_id: complaintId,
        file_path: storagePath,
        media_type: 'image',
        media_purpose: mediaPurpose,
        uploaded_by: userId,
      })
      .select('id, complaint_id, file_path, media_type, media_purpose, uploaded_by, uploaded_at')
      .single();

    if (mediaError) {
      return { data: null, error: mediaError.message };
    }

    return { data: mediaRow as ComplaintMedia, error: null };
  },

  async getSignedMediaUrl(filePath: string): Promise<string | null> {
    if (!supabase) return null;
    const { data, error } = await supabase.storage
      .from('complaint-media')
      .createSignedUrl(filePath, 3600);
    if (error) return null;
    return data?.signedUrl ?? null;
  },

  async processComplaintPipeline(
    complaintId: string,
    accessToken: string,
    imageEvidence?: ProcessImageEvidence,
  ): Promise<ServiceResult<ProcessComplaintResult>> {
    try {
      const data = await fetchAiService<ProcessComplaintResult>(
        `/api/v1/complaints/${complaintId}/process`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          body: imageEvidence ? JSON.stringify(imageEvidence) : undefined,
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Automated triage service unavailable.',
      };
    }
  },

  async listCitizenMediaThumbnails(
    complaintIds: string[],
  ): Promise<Record<string, string>> {
    if (!supabase || complaintIds.length === 0) return {};
    try {
      const { data, error } = await supabase
        .from('complaint_media')
        .select('complaint_id, file_path, media_type, uploaded_at')
        .in('complaint_id', complaintIds)
        .eq('media_type', 'image')
        .order('uploaded_at', { ascending: true });
      if (error || !data) return {};

      const firstByComplaint = new Map<string, string>();
      for (const row of data as Array<{ complaint_id: string; file_path: string }>) {
        if (!firstByComplaint.has(row.complaint_id)) {
          firstByComplaint.set(row.complaint_id, row.file_path);
        }
      }

      const entries = await Promise.all(
        Array.from(firstByComplaint.entries()).map(async ([cid, path]) => {
          const url = await this.getSignedMediaUrl(path);
          return url ? ([cid, url] as const) : null;
        }),
      );
      return Object.fromEntries(entries.filter((e): e is readonly [string, string] => e !== null));
    } catch {
      return {};
    }
  },

  async corroborateComplaint(
    complaintNumber: string,
    additionalDescription: string,
    accessToken: string,
  ): Promise<ServiceResult<CorroborateComplaintResult>> {
    try {
      const data = await fetchAiService<CorroborateComplaintResult>(
        '/api/v1/complaints/corroborate',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            complaint_number: complaintNumber,
            additional_description: additionalDescription,
          }),
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Failed to submit corroborating report.',
      };
    }
  },

  async listComplaintMedia(complaintId: string): Promise<ServiceResult<ComplaintMedia[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaint_media')
      .select('id, complaint_id, file_path, media_type, media_purpose, uploaded_by, uploaded_at')
      .eq('complaint_id', complaintId)
      .order('uploaded_at', { ascending: false });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as ComplaintMedia[], error: null };
  },

  async listComplaintReports(complaintId: string): Promise<ServiceResult<ComplaintReport[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaint_reports')
      .select('id, complaint_id, citizen_id, additional_description, created_at')
      .eq('complaint_id', complaintId)
      .order('created_at', { ascending: false });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as ComplaintReport[], error: null };
  },

  async addComplaintReport(
    complaintId: string,
    citizenId: string,
    additionalDescription: string,
  ): Promise<ServiceResult<ComplaintReport>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaint_reports')
      .insert({
        complaint_id: complaintId,
        citizen_id: citizenId,
        additional_description: additionalDescription,
      })
      .select('id, complaint_id, citizen_id, additional_description, created_at')
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as ComplaintReport, error: null };
  },

  async listComplaintFeedback(complaintId: string): Promise<ServiceResult<ComplaintFeedback[]>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaint_feedback')
      .select(
        'id, complaint_id, citizen_id, rating, feedback_text, verification_outcome, resolution_cycle, reopened_complaint, supervisor_review_status, supervisor_reviewed_by, supervisor_review_notes, supervisor_reviewed_at, created_at',
      )
      .eq('complaint_id', complaintId)
      .order('created_at', { ascending: false });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data ?? []) as ComplaintFeedback[], error: null };
  },

  async submitFeedback(params: {
    complaintId: string;
    citizenId: string;
    rating: number;
    feedbackText?: string;
    verificationOutcome?: VerificationOutcome;
  }): Promise<ServiceResult<ComplaintFeedback>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    const { data, error } = await supabase
      .from('complaint_feedback')
      .insert({
        complaint_id: params.complaintId,
        citizen_id: params.citizenId,
        rating: params.rating,
        feedback_text: params.feedbackText ?? null,
        verification_outcome: params.verificationOutcome ?? 'accepted',
      })
      .select(
        'id, complaint_id, citizen_id, rating, feedback_text, verification_outcome, resolution_cycle, reopened_complaint, supervisor_review_status, supervisor_reviewed_by, supervisor_review_notes, supervisor_reviewed_at, created_at',
      )
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as ComplaintFeedback, error: null };
  },

  /**
   * Submits citizen resolution verification ('accepted' | 'partially_resolved' | 'not_resolved'),
   * uploads any supporting dispute photos, enforces one feedback per resolution cycle,
   * reopens unresolved complaints, and notifies department/supervisor.
   */
  async verifyResolution(
    input: VerifyResolutionInput,
  ): Promise<ServiceResult<VerifyResolutionResult>> {
    if (!supabase) {
      return { data: null, error: 'Supabase is not configured.', isUnconfigured: true };
    }

    if (
      (input.verificationOutcome === 'not_resolved' ||
        input.verificationOutcome === 'partially_resolved') &&
      (!input.feedbackText || input.feedbackText.trim().length < 5)
    ) {
      return {
        data: null,
        error: 'Please enter comments (minimum 5 characters) explaining why the issue is unresolved or partial.',
      };
    }

    // Upload supporting dispute photos first if attached
    if (input.supportPhotos && input.supportPhotos.length > 0) {
      for (const file of input.supportPhotos) {
        const upRes = await this.uploadComplaintImage(
          input.citizenId,
          input.complaintId,
          file,
          'citizen_dispute',
        );
        if (upRes.error) {
          return { data: null, error: `Failed to upload ${file.name}: ${upRes.error}` };
        }
      }
    }

    if (input.accessToken) {
      try {
        const backendRes = await fetchAiService<VerifyResolutionResult>(
          `/api/v1/complaints/${input.complaintId}/verify-resolution`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${input.accessToken}` },
            body: JSON.stringify({
              verification_outcome: input.verificationOutcome,
              rating: input.rating,
              feedback_text: input.feedbackText?.trim() || null,
              reopen_if_not_resolved: input.reopenIfNotResolved ?? true,
            }),
          },
        );
        return { data: backendRes, error: null };
      } catch (err) {
        // If AI service responds with an authorization/validation error (HTTP 4xx), surface it directly
        if (err instanceof Error && /(Unauthorized|403|409|400|422|already)/i.test(err.message)) {
          return { data: null, error: err.message };
        }
        // Otherwise fall back to Supabase transactional RPC if AI backend is offline
      }
    }

    const { data: rpcRow, error: rpcErr } = await supabase.rpc(
      'submit_citizen_resolution_verification',
      {
        p_complaint_id: input.complaintId,
        p_verification_outcome: input.verificationOutcome,
        p_rating: input.rating,
        p_feedback_text: input.feedbackText?.trim() || null,
        p_reopen_if_not_resolved: input.reopenIfNotResolved ?? true,
      },
    );

    if (rpcErr) {
      return { data: null, error: rpcErr.message };
    }

    const fb = rpcRow as ComplaintFeedback | null;
    const reopened = Boolean(fb?.reopened_complaint);
    return {
      data: {
        feedback_id: fb?.id,
        complaint_id: input.complaintId,
        verification_outcome: input.verificationOutcome,
        resolution_cycle: fb?.resolution_cycle ?? 1,
        reopened_complaint: reopened,
        new_complaint_status: reopened
          ? 'reopened'
          : input.verificationOutcome === 'accepted'
            ? 'closed'
            : 'resolved',
        supervisor_review_status: fb?.supervisor_review_status ?? 'none',
        message: reopened
          ? 'Complaint reopened and assigned department/supervisor notified.'
          : 'Resolution verification and feedback recorded.',
      },
      error: null,
    };
  },
};
