const rawAiUrl =
  (import.meta.env.VITE_AI_API_URL as string | undefined)?.trim() ||
  (import.meta.env.VITE_AI_SERVICE_URL as string | undefined)?.trim() ||
  '';

export const AI_SERVICE_BASE_URL = rawAiUrl.replace(/\/+$/, '') || 'http://localhost:8000';

export interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
}

/**
 * Perform a typed JSON request against the FastAPI AI service.
 */
export async function fetchAiService<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const { timeoutMs = 8000, headers, ...rest } = options;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${AI_SERVICE_BASE_URL}${path}`, {
      ...rest,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      let message = `AI service request failed (${response.status})`;
      if (errorText) {
        try {
          const parsed = JSON.parse(errorText) as { detail?: unknown };
          if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
            message = parsed.detail.trim();
          }
        } catch {
          if (!errorText.trim().startsWith('<') && errorText.length <= 240) {
            message = errorText.trim();
          }
        }
      }
      throw new Error(message);
    }

    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}
