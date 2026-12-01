import { fetchAiService } from '@/lib/api';
import type { ServiceResult } from '@/types';

export interface DuplicateCandidate {
  complaint_id: string;
  complaint_number: string;
  title: string;
  category: string;
  subcategory?: string | null;
  status: string;
  address?: string | null;
  ward_id?: string | null;
  distance_meters?: number | null;
  time_diff_hours?: number | null;
  text_similarity: number;
  image_similarity?: number | null;
  similarity_score: number;
  match_level: 'high' | 'suggestion';
  reasons: string[];
}

export interface DuplicateCheckResult {
  status: string;
  has_potential_duplicates: boolean;
  potential_duplicates: string[];
  candidates: DuplicateCandidate[];
  similarity_threshold: number;
  suggestion_threshold: number;
  max_distance_meters: number;
  message: string;
}

export interface SupportingReportSummary {
  source_type: 'corroboration_report' | 'linked_duplicate';
  reporter_label: string;
  complaint_number?: string | null;
  title?: string | null;
  description: string;
  status?: string | null;
  duplicate_confidence?: number | null;
  created_at: string;
}

export interface OfficerDuplicateOverview {
  primary_complaint: Record<string, unknown>;
  supporting_reports_count: number;
  duplicate_confidence?: number | null;
  duplicate_review_status: string;
  supporting_items: SupportingReportSummary[];
  merge_history: Array<{
    id: string;
    primary_complaint_id: string;
    duplicate_complaint_id?: string | null;
    confidence_score?: number | null;
    action: string;
    notes?: string | null;
    created_at: string;
  }>;
}

export interface DuplicateDetectionConfig {
  similarity_threshold: number;
  suggestion_threshold: number;
  max_distance_meters: number;
  max_time_window_hours: number;
}

/** Duplicate complaint detection & Officer merge review service client. */
export const duplicateService = {
  async getConfig(): Promise<ServiceResult<DuplicateDetectionConfig>> {
    try {
      const data = await fetchAiService<DuplicateDetectionConfig>('/api/v1/duplicate-config', {
        method: 'GET',
      });
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Unable to load duplicate config.',
      };
    }
  },

  async updateConfig(
    payload: Partial<DuplicateDetectionConfig>,
    accessToken: string,
  ): Promise<ServiceResult<DuplicateDetectionConfig>> {
    try {
      const data = await fetchAiService<DuplicateDetectionConfig>('/api/v1/admin/duplicate-config', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(payload),
      });
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Unable to update duplicate config.',
      };
    }
  },
  async checkDuplicates(
    params: {
      title: string;
      description: string;
      category?: string;
      subcategory?: string;
      latitude?: number | null;
      longitude?: number | null;
      ward_id?: string | null;
    },
    accessToken?: string,
  ): Promise<ServiceResult<DuplicateCheckResult>> {
    try {
      const headers: Record<string, string> = {};
      if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
      }
      const data = await fetchAiService<DuplicateCheckResult>('/api/v1/check-duplicates', {
        method: 'POST',
        headers,
        body: JSON.stringify(params),
      });
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Duplicate check request failed';
      return { data: null, error: message };
    }
  },

  async getOfficerDuplicateOverview(
    complaintId: string,
    accessToken: string,
  ): Promise<ServiceResult<OfficerDuplicateOverview>> {
    try {
      const data = await fetchAiService<OfficerDuplicateOverview>(
        `/api/v1/officer/complaints/${complaintId}/duplicates`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Unable to load duplicate details.',
      };
    }
  },

  async submitMergeDecision(
    complaintId: string,
    payload: { action: 'confirm' | 'dismiss'; primary_complaint_id?: string; notes?: string },
    accessToken: string,
  ): Promise<ServiceResult<{ status: string; message: string }>> {
    try {
      const data = await fetchAiService<{ status: string; message: string }>(
        `/api/v1/officer/complaints/${complaintId}/merge-decision`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(payload),
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Merge decision request failed.',
      };
    }
  },
};
