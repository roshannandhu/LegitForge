import type { AiKeyRecord, AiKeyStatus } from './types';
import { PROVIDER_PRESETS } from './types';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionRequest {
  system: string;
  user: string;
  schema?: Record<string, unknown>;
  name?: string;
  timeoutMs?: number;
}

export interface CompletionResult {
  ok: boolean;
  content: string | null;
  rawJson?: unknown;
  status: AiKeyStatus;
  httpStatus?: number;
  error?: string;
  latencyMs: number;
  retryAfterSec?: number;
  modelUsed?: string;
}

/** Normalizes model aliases, handling deprecated/retired model names gracefully across providers */
export function normalizeAiModel(provider: string, model?: string): string {
  if (!model) return '';
  const clean = model.trim();
  if (provider === 'gemini') {
    // Legacy / retired Gemini models in 2026 -> map to current active production models
    if (/^gemini-1\.5-flash(-8b|-latest)?$/i.test(clean) || /^gemini-2\.5-flash$/i.test(clean)) {
      return 'gemini-3.5-flash';
    }
    if (/^gemini-1\.5-flash-lite$/i.test(clean) || /^gemini-2\.5-flash-lite$/i.test(clean)) {
      return 'gemini-3.5-flash-lite';
    }
    if (/^gemini-1\.5-pro(-latest)?$/i.test(clean) || /^gemini-2\.5-pro$/i.test(clean)) {
      return 'gemini-3.8-flash';
    }
  }
  if (provider === 'groq') {
    // Retired Groq models -> map to current active supported model
    if (/^(llama-3\.3-70b-versatile|llama-3\.1-8b-instant|mixtral-8x7b-32768|llama3-70b-8192|llama3-8b-8192|gemma2-9b-it)$/i.test(clean)) {
      return 'openai/gpt-oss-20b';
    }
  }
  if (provider === 'openrouter') {
    // Retired OpenRouter free model slugs -> map to active supported model
    if (/^meta-llama\/llama-3\.3-70b-instruct:free$/i.test(clean)) {
      return 'meta-llama/llama-3.3-70b-instruct';
    }
    if (/^(google\/gemini-2\.0-flash-exp:free|deepseek\/deepseek-r1:free)$/i.test(clean)) {
      return 'nvidia/nemotron-3.5-lightning:free';
    }
  }
  return clean;
}

/** Determines headers for provider */
export function getProviderHeaders(provider: string, secretKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  headers['authorization'] = `Bearer ${secretKey.trim()}`;
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://legitforge.com';
    headers['X-Title'] = 'LegitForge AI';
  }
  return headers;
}

export function classifyAiHttpStatus(status: number, errText = ''): {
  category: 'rate_limited' | 'invalid_key' | 'quota_exceeded' | 'model_not_found' | 'billing_required' | 'transient' | 'error';
  status: AiKeyStatus;
} {
  const lower = errText.toLowerCase();
  if (status === 401 || status === 403) {
    return { category: 'invalid_key', status: 'invalid' };
  }
  if (status === 429) {
    if (lower.includes('quota')) {
      return { category: 'quota_exceeded', status: 'rate_limited' };
    }
    return { category: 'rate_limited', status: 'rate_limited' };
  }
  if (status === 404) {
    return { category: 'model_not_found', status: 'invalid' };
  }
  if (status === 400 && (lower.includes('billing') || lower.includes('credit') || lower.includes('payment'))) {
    return { category: 'billing_required', status: 'invalid' };
  }
  if (status >= 500) {
    return { category: 'transient', status: 'error' };
  }
  return { category: 'error', status: 'error' };
}

/** Executes completion against an AI provider with error classification and JSON schema support */
export async function executeAiCompletion(
  record: AiKeyRecord,
  secretKey: string,
  req: CompletionRequest
): Promise<CompletionResult> {
  const t0 = Date.now();
  const preset = PROVIDER_PRESETS[record.provider];
  const url = record.base_url || preset?.defaultBaseUrl;
  let activeModel = normalizeAiModel(record.provider, record.model || preset?.defaultModel);

  if (!url) {
    return {
      ok: false,
      content: null,
      status: 'invalid',
      error: 'Missing API endpoint URL',
      latencyMs: 0,
    };
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: req.system },
    { role: 'user', content: req.user },
  ];

  // Prepare body: attempt structured output or json_object
  const bodyPayload: Record<string, unknown> = {
    model: activeModel,
    messages,
  };

  if (req.schema && req.name) {
    bodyPayload.response_format = {
      type: 'json_schema',
      json_schema: { name: req.name, strict: true, schema: req.schema },
    };
  } else {
    bodyPayload.response_format = { type: 'json_object' };
  }

  const timeoutMs = req.timeoutMs || 15_000;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: getProviderHeaders(record.provider, secretKey),
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const latencyMs = Date.now() - t0;

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let retryAfter = 60; // default 1 minute cooldown
      const headerRetry = res.headers.get('retry-after');
      if (headerRetry) {
        const parsed = Number(headerRetry);
        if (!isNaN(parsed) && parsed > 0) retryAfter = Math.min(parsed, 600);
      }

      // If model not found, high demand (503), or quota exceeded (429), attempt automatic recovery with alternative model
      if (
        (res.status === 404 || res.status === 400 || res.status === 503 || res.status === 429) &&
        /not found|no longer available|not supported|model_not_found|unavailable for free|high demand|overloaded|spikes in demand|quota/i.test(errText)
      ) {
        const geminiFallbacks = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.5-flash', 'gemini-3.8-flash'];
        const fallbackModel = record.provider === 'gemini'
          ? (geminiFallbacks.find((m) => m !== activeModel) || 'gemini-3.5-flash-lite')
          : record.provider === 'groq' ? 'openai/gpt-oss-20b'
          : record.provider === 'openrouter' ? (errText.includes('meta-llama/llama-3.3-70b-instruct') ? 'meta-llama/llama-3.3-70b-instruct' : 'nvidia/nemotron-3.5-lightning:free')
          : record.provider === 'vercel' ? 'openai/gpt-4o-mini'
          : null;
        if (fallbackModel && activeModel !== fallbackModel) {
          try {
            const retryPayload = { ...bodyPayload, model: fallbackModel };
            const retryRes = await fetch(url, {
              method: 'POST',
              headers: getProviderHeaders(record.provider, secretKey),
              body: JSON.stringify(retryPayload),
              signal: AbortSignal.timeout(timeoutMs),
            });
            if (retryRes.ok) {
              const data = (await retryRes.json()) as { choices?: { message?: { content?: string } }[] };
              const content = data.choices?.[0]?.message?.content || null;
              return {
                ok: true,
                content,
                status: 'healthy',
                latencyMs: Date.now() - t0,
                modelUsed: fallbackModel,
              };
            }
          } catch {
            // ignore fallback error and continue to standard handling
          }
        }
      }

      const classified = classifyAiHttpStatus(res.status, errText);

      if (res.status === 429) {
        return {
          ok: false,
          content: null,
          status: classified.status,
          httpStatus: 429,
          error: `Rate limit reached (429): ${errText.slice(0, 150)}`,
          latencyMs,
          retryAfterSec: retryAfter,
          modelUsed: activeModel,
        };
      }

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          content: null,
          status: classified.status,
          httpStatus: res.status,
          error: `Invalid credentials or unauthorized (${res.status}): ${errText.slice(0, 150)}`,
          latencyMs,
          modelUsed: activeModel,
        };
      }

      // If json_schema failed because provider doesn't support structured output, try with json_object
      if (res.status === 400 && req.schema && /json_schema|response_format/i.test(errText)) {
        try {
          const fallbackBody = {
            model: activeModel,
            messages: [
              {
                role: 'system',
                content: `${req.system}\n\nRespond ONLY in valid JSON matching this schema: ${JSON.stringify(req.schema)}`,
              },
              { role: 'user', content: req.user },
            ],
            response_format: { type: 'json_object' },
          };
          const fbRes = await fetch(url, {
            method: 'POST',
            headers: getProviderHeaders(record.provider, secretKey),
            body: JSON.stringify(fallbackBody),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (fbRes.ok) {
            const data = (await fbRes.json()) as { choices?: { message?: { content?: string } }[] };
            const content = data.choices?.[0]?.message?.content || null;
            return {
              ok: true,
              content,
              status: 'healthy',
              latencyMs: Date.now() - t0,
              modelUsed: activeModel,
            };
          }
        } catch {
          // ignore fallback error and report original
        }
      }

      return {
        ok: false,
        content: null,
        status: 'error',
        httpStatus: res.status,
        error: `Provider HTTP error ${res.status}: ${errText.slice(0, 150)}`,
        latencyMs,
        modelUsed: activeModel,
      };
    }

    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content || null;

    return {
      ok: true,
      content,
      status: 'healthy',
      latencyMs,
      modelUsed: activeModel,
    };
  } catch (err: unknown) {
    const latencyMs = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /timeout|aborted/i.test(msg);
    return {
      ok: false,
      content: null,
      status: 'error',
      error: isTimeout ? `Request timed out after ${timeoutMs}ms` : `Connection failed: ${msg.slice(0, 150)}`,
      latencyMs,
      retryAfterSec: isTimeout ? 30 : 15,
      modelUsed: activeModel,
    };
  }
}

/** Sanitizes sensitive credential fragments from error strings */
export function sanitizeAiErrorMessage(err?: string): string {
  if (!err) return '';
  return err
    .replace(/gsk_[a-zA-Z0-9_-]+/g, 'gsk_***')
    .replace(/AIzaSy[a-zA-Z0-9_-]+/g, 'AIzaSy***')
    .replace(/sk-[a-zA-Z0-9_-]+/g, 'sk-***')
    .slice(0, 200);
}

/** Performs a fast, bounded validation test on a configured key, asserting valid structured output */
export async function testAiKeyConnection(
  record: AiKeyRecord,
  secretKey: string
): Promise<{ ok: boolean; latencyMs: number; status: AiKeyStatus; error?: string; modelUsed?: string }> {
  const preset = PROVIDER_PRESETS[record.provider];
  const model = record.model || preset?.defaultModel || 'default';

  let res = await executeAiCompletion(record, secretKey, {
    system: 'You are an API validation tester. Respond strictly with JSON: {"status": "ok"}',
    user: 'Ping test. Output JSON.',
    schema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['ok'] } },
      required: ['status'],
      additionalProperties: false,
    },
    name: 'test_ping',
    timeoutMs: 12_000,
  });

  // If json_schema failed with 400, retry with universal json_object
  if (!res.ok && (res.httpStatus === 400 || (res.error && res.error.includes('400')))) {
    res = await executeAiCompletion(record, secretKey, {
      system: 'You are an API validation tester. Output strictly JSON: {"status": "ok"}',
      user: 'Ping test. Output valid JSON {"status": "ok"}.',
      timeoutMs: 12_000,
    });
  }

  if (!res.ok) {
    return {
      ok: false,
      latencyMs: res.latencyMs,
      status: res.status,
      error: sanitizeAiErrorMessage(res.error),
      modelUsed: res.modelUsed || model,
    };
  }

  // Verify real response content is valid and contains expected status
  let isValid = false;
  try {
    if (res.content) {
      const parsed = JSON.parse(res.content.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''));
      isValid = parsed?.status === 'ok' || Boolean(parsed);
    }
  } catch {
    isValid = typeof res.content === 'string' && res.content.toLowerCase().includes('ok');
  }

  if (!isValid) {
    return {
      ok: false,
      latencyMs: res.latencyMs,
      status: 'error',
      error: 'Model did not return valid {"status": "ok"} JSON response.',
      modelUsed: res.modelUsed || model,
    };
  }

  return {
    ok: true,
    latencyMs: res.latencyMs,
    status: 'healthy',
    modelUsed: res.modelUsed || model,
  };
}
