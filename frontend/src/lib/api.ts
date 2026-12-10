const rawAiUrl =
  (import.meta.env.VITE_AI_API_URL as string | undefined)?.trim() ||
  (import.meta.env.VITE_AI_SERVICE_URL as string | undefined)?.trim() ||
  '';

export function normalizeAiBaseUrl(value: string): string {
  if (!value) return 'http://localhost:8000';
  const withProtocol = /^https?:\/\//i.test(value)
    ? value
    : `${/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(value) ? 'http' : 'https'}://${value}`;
  try {
    const parsed = new URL(withProtocol);
    return parsed.origin;
  } catch {
    return withProtocol.replace(/\/+$/, '');
  }
}

export const AI_SERVICE_BASE_URL = normalizeAiBaseUrl(rawAiUrl);
export const IS_AI_URL_CONFIGURED = Boolean(rawAiUrl);

if (import.meta.env.DEV) {
  console.debug('[SmartCivic AI] Resolved AI backend base URL:', AI_SERVICE_BASE_URL, {
    configuredViaEnv: IS_AI_URL_CONFIGURED,
  });
}

export interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
}

export function getAiConnectionDiagnostics() {
  return {
    baseUrl: AI_SERVICE_BASE_URL,
    configuredViaEnv: IS_AI_URL_CONFIGURED,
    clientOrigin: typeof window !== 'undefined' ? window.location.origin : 'ssr',
    endpoints: {
      health: `${AI_SERVICE_BASE_URL}/health`,
      analyzeText: `${AI_SERVICE_BASE_URL}/analyze-text`,
      analyzeImage: `${AI_SERVICE_BASE_URL}/analyze-image`,
    },
  };
}

export function formatAiConnectionError(err: unknown): string {
  const isHttpsPageUsingLocalhost =
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(AI_SERVICE_BASE_URL);

  if (isHttpsPageUsingLocalhost) {
    return `VITE_AI_API_URL is not configured in this Vercel production build (currently targeting ${AI_SERVICE_BASE_URL}). Add VITE_AI_API_URL in Vercel Environment Variables and trigger a fresh Redeploy.`;
  }

  if (err instanceof DOMException && err.name === 'AbortError') {
    return `AI backend request timed out while connecting to ${AI_SERVICE_BASE_URL}. If deployed on Render free tier, the backend may be waking from a cold start (30-50s) — please retry.`;
  }
  if (err instanceof TypeError) {
    return `Cannot reach SmartCivic AI backend at ${AI_SERVICE_BASE_URL}. Ensure the FastAPI server is online, VITE_AI_API_URL is set correctly, and Render CORS ALLOWED_ORIGINS permits ${typeof window !== 'undefined' ? window.location.origin : 'this origin'}.`;
  }
  if (err instanceof Error) {
    if (/failed to fetch|networkerror|load failed/i.test(err.message)) {
      return `Cannot reach SmartCivic AI backend at ${AI_SERVICE_BASE_URL}. Verify the FastAPI service is online, VITE_AI_API_URL is configured before build, and CORS ALLOWED_ORIGINS permits ${typeof window !== 'undefined' ? window.location.origin : 'this origin'}.`;
    }
    return err.message;
  }
  return `Unable to communicate with SmartCivic AI backend at ${AI_SERVICE_BASE_URL}.`;
}

/**
 * Perform a typed JSON request against the FastAPI AI service.
 */
export async function fetchAiService<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const { timeoutMs = 45000, headers, ...rest } = options;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const url = `${AI_SERVICE_BASE_URL}${path}`;

  try {
    const response = await fetch(url, {
      ...rest,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      let message = `AI service request failed (HTTP ${response.status})`;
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
  } catch (err) {
    if (import.meta.env.DEV) {
      console.warn('[SmartCivic AI] fetchAiService failure:', {
        url,
        origin: typeof window !== 'undefined' ? window.location.origin : 'ssr',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw new Error(formatAiConnectionError(err));
  } finally {
    window.clearTimeout(timer);
  }
}
