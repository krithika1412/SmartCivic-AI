import { fetchAiService } from '@/lib/api';
import type { ComplaintSeverity, ServiceResult } from '@/types';

export interface RiskFactorScore {
  factor_key: string;
  label: string;
  score: number;
  weight: number;
  weighted_contribution: number;
  explanation: string;
  evidence_sources: string[];
  evidence_available: boolean;
}

export interface RiskAssessmentResult {
  risk_score: number;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  db_severity: ComplaintSeverity;
  factor_scores: RiskFactorScore[];
  reason: string;
  confidence: number;
  uncertainty_notes: string[];
  review_recommended: boolean;
  review_reason: string | null;
  corroborating_sources_count: number;
  high_severity_capped: boolean;
  thresholds_used: Record<string, number>;
}

export interface RiskEngineConfig {
  medium_threshold: number;
  high_threshold: number;
  review_confidence_threshold: number;
  factor_weights: Record<string, number>;
}

export const riskService = {
  async getConfig(): Promise<ServiceResult<RiskEngineConfig>> {
    try {
      const data = await fetchAiService<RiskEngineConfig>('/api/v1/risk-config', {
        method: 'GET',
      });
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Unable to load risk engine config.',
      };
    }
  },

  async updateConfig(
    payload: Partial<RiskEngineConfig>,
    accessToken: string,
  ): Promise<ServiceResult<RiskEngineConfig>> {
    try {
      const data = await fetchAiService<RiskEngineConfig>('/api/v1/admin/risk-config', {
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
        error: err instanceof Error ? err.message : 'Unable to update risk engine config.',
      };
    }
  },

  async overrideSeverity(
    complaintId: string,
    newSeverity: ComplaintSeverity,
    reason: string,
    accessToken: string,
  ): Promise<ServiceResult<{ message: string; active_severity: ComplaintSeverity }>> {
    try {
      const data = await fetchAiService<{ message: string; active_severity: ComplaintSeverity }>(
        `/api/v1/complaints/${complaintId}/severity`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            new_severity: newSeverity,
            reason,
          }),
        },
      );
      return { data, error: null };
    } catch (err) {
      return {
        data: null,
        error: err instanceof Error ? err.message : 'Severity update failed.',
      };
    }
  },
};
