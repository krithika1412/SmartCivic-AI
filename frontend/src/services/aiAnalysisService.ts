import { AI_SERVICE_BASE_URL, fetchAiService, formatAiConnectionError } from '@/lib/api';
import type { AIServiceHealth, ServiceResult } from '@/types';

export interface ComplaintAnalysisInput {
  title: string;
  description: string;
  latitude?: number;
  longitude?: number;
  address?: string;
}

export interface ComplaintAnalysisOutput {
  status: string;
  suggested_category?: string | null;
  suggested_priority?: string | null;
  suggested_department_code?: string | null;
  confidence?: number | null;
  message: string;
}

export interface AlternativeCategoryScore {
  category: string;
  confidence: number;
}

export interface AnalyzeTextResult {
  predicted_category: string;
  predicted_subcategory: string;
  confidence: number;
  alternative_categories: AlternativeCategoryScore[];
  keywords: string[];
  reason: string;
  model_type: string;
  confidence_threshold: number;
  fallback_used: boolean;
  suggested_priority: string;
  suggested_department_code: string;
}

export interface ImageQualityMetrics {
  original_width: number;
  original_height: number;
  resized_width: number;
  resized_height: number;
  blur_score: number;
  mean_brightness: number;
  contrast_std: number;
  edge_density: number;
  is_blurred: boolean;
  is_too_dark: boolean;
  is_overexposed: boolean;
  is_low_detail: boolean;
}

export interface SingleImageAnalysisResult {
  filename: string;
  content_type: string;
  file_size_bytes: number;
  predicted_image_category: string;
  visible_damage_indicators: string[];
  image_confidence: number | null;
  image_analysis_summary: string;
  model_type: string;
  model_loaded: boolean;
  fallback_used: boolean;
  uncertainty_reason: string | null;
  quality_metrics: ImageQualityMetrics;
}

export interface AnalyzeImagesResult {
  total_images: number;
  usable_images: number;
  predicted_image_category: string;
  visible_damage_indicators: string[];
  image_confidence: number | null;
  image_analysis_summary: string;
  model_type: string;
  model_loaded: boolean;
  fallback_used: boolean;
  results: SingleImageAnalysisResult[];
}

/** AI complaint analysis service client communicating with FastAPI. */
export const aiAnalysisService = {
  async checkHealth(): Promise<ServiceResult<AIServiceHealth>> {
    try {
      const data = await fetchAiService<AIServiceHealth>('/health', { method: 'GET' });
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to reach AI service';
      return { data: null, error: message };
    }
  },

  async analyzeText(params: {
    title: string;
    description: string;
  }): Promise<ServiceResult<AnalyzeTextResult>> {
    try {
      const data = await fetchAiService<AnalyzeTextResult>('/analyze-text', {
        method: 'POST',
        body: JSON.stringify(params),
      });
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'NLP classification request failed';
      return { data: null, error: message };
    }
  },

  async analyzeImages(files: File[]): Promise<ServiceResult<AnalyzeImagesResult>> {
    if (files.length === 0) {
      return { data: null, error: 'Select at least one image to analyze.' };
    }

    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file);
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 45000);
    const url = `${AI_SERVICE_BASE_URL}/analyze-image`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        let detail = `Image analysis failed (HTTP ${response.status})`;
        if (errorText) {
          try {
            const parsed = JSON.parse(errorText) as { detail?: unknown };
            if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
              detail = parsed.detail.trim();
            }
          } catch {
            if (!errorText.trim().startsWith('<') && errorText.length <= 240) {
              detail = errorText.trim();
            }
          }
        }
        throw new Error(detail);
      }

      const data = (await response.json()) as AnalyzeImagesResult;
      return { data, error: null };
    } catch (err) {
      if (import.meta.env.DEV) {
        console.warn('[SmartCivic AI] analyzeImages failure:', {
          url,
          origin: typeof window !== 'undefined' ? window.location.origin : 'ssr',
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return { data: null, error: formatAiConnectionError(err) };
    } finally {
      window.clearTimeout(timer);
    }
  },

  async analyzeComplaint(
    payload: ComplaintAnalysisInput,
  ): Promise<ServiceResult<ComplaintAnalysisOutput>> {
    try {
      const data = await fetchAiService<ComplaintAnalysisOutput>('/api/v1/analyze', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI analysis request failed';
      return { data: null, error: message };
    }
  },
};
