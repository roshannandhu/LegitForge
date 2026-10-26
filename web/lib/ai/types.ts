/** Multi-Provider AI Engine types, provider presets, and SSRF security validators. */

export type AiProvider = 'gemini' | 'groq' | 'openrouter' | 'deepseek' | 'vercel' | 'custom';

export type AiKeyStatus = 'healthy' | 'rate_limited' | 'invalid' | 'error';

export interface AiKeyRecord {
  id: string;
  provider: AiProvider;
  name: string;
  api_key_encrypted: string;
  key_nonce: string;
  key_version: number;
  masked_key: string;
  model: string;
  base_url: string;
  is_active: number;
  status: AiKeyStatus;
  cooldown_until: string | null;
  last_used_at: string | null;
  last_test_at: string | null;
  last_error: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ProviderPreset {
  provider: AiProvider;
  label: string;
  defaultBaseUrl: string;
  defaultModel: string;
  recommendedModels: { id: string; name: string; freeTier: boolean }[];
  placeholderKey: string;
  docsUrl: string;
}

export const PROVIDER_PRESETS: Record<AiProvider, ProviderPreset> = {
  gemini: {
    provider: 'gemini',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    defaultModel: 'gemini-3.5-flash-lite',
    recommendedModels: [
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite (Fast, Generous Free Quota, Recommended)', freeTier: true },
      { id: 'gemini-flash-lite-latest', name: 'Gemini Flash-Lite Latest (Auto-updating, High Quota)', freeTier: true },
      { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash (Standard Flash)', freeTier: true },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash (Advanced Intelligence)', freeTier: true },
    ],
    placeholderKey: 'AQ.Ab... or AIzaSy...',
    docsUrl: 'https://aistudio.google.com/app/apikey',
  },
  groq: {
    provider: 'groq',
    label: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    defaultModel: 'openai/gpt-oss-20b',
    recommendedModels: [
      { id: 'openai/gpt-oss-20b', name: 'OpenAI GPT-OSS 20B (Fast, Free Tier, Recommended)', freeTier: true },
      { id: 'openai/gpt-oss-120b', name: 'OpenAI GPT-OSS 120B (High Intelligence)', freeTier: true },
      { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B (128k Context)', freeTier: true },
      { id: 'whisper-large-v3-turbo', name: 'Whisper Large v3 Turbo (Voice Transcription)', freeTier: true },
    ],
    placeholderKey: 'gsk_...',
    docsUrl: 'https://console.groq.com/keys',
  },
  openrouter: {
    provider: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct',
    recommendedModels: [
      { id: 'meta-llama/llama-3.3-70b-instruct', name: 'Meta Llama 3.3 70B Instruct (High Capability)', freeTier: false },
      { id: 'nvidia/nemotron-3.5-lightning:free', name: 'NVIDIA Nemotron 3.5 Lightning (Free Tier, Recommended)', freeTier: true },
      { id: 'minimax/minimax-m3.1-flash:free', name: 'MiniMax M3.1 Flash (Free Tier)', freeTier: true },
      { id: 'google/gemma-4-31b-it:free', name: 'Google Gemma 4 31B (Free Tier)', freeTier: true },
    ],
    placeholderKey: 'sk-or-v1-...',
    docsUrl: 'https://openrouter.ai/keys',
  },
  deepseek: {
    provider: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/chat/completions',
    defaultModel: 'deepseek-chat',
    recommendedModels: [
      { id: 'deepseek-chat', name: 'DeepSeek V3 (Chat)', freeTier: false },
      { id: 'deepseek-reasoner', name: 'DeepSeek R1 (Reasoner)', freeTier: false },
    ],
    placeholderKey: 'sk-...',
    docsUrl: 'https://platform.deepseek.com/api_keys',
  },
  vercel: {
    provider: 'vercel',
    label: 'Vercel AI Gateway (Optional)',
    defaultBaseUrl: 'https://ai-gateway.vercel.sh/v1/chat/completions',
    defaultModel: 'openai/gpt-4o-mini',
    recommendedModels: [
      { id: 'openai/gpt-4o-mini', name: 'GPT-4o Mini (Vercel Route, Fast & Efficient)', freeTier: true },
      { id: 'meta-llama/llama-3.3-70b-instruct', name: 'Llama 3.3 70B (High Capability)', freeTier: false },
    ],
    placeholderKey: 'v_gw_...',
    docsUrl: 'https://vercel.com/docs/ai-gateway',
  },
  custom: {
    provider: 'custom',
    label: 'Custom OpenAI-Compatible',
    defaultBaseUrl: '',
    defaultModel: '',
    recommendedModels: [],
    placeholderKey: 'Key or token',
    docsUrl: '',
  },
};

/** Strict SSRF prevention for custom and external AI endpoints. */
export function validateEndpointUrl(urlStr: string): { ok: boolean; error?: string; cleanUrl?: string } {
  if (!urlStr || typeof urlStr !== 'string') return { ok: false, error: 'Endpoint URL is required.' };
  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only secure HTTPS endpoints are allowed.' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, ''); // URL keeps the brackets around an IPv6 literal

  // Prohibit local, private, link-local, loopback, or metadata addresses
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.lan') ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '::1' ||
    hostname === '169.254.169.254' || // AWS / GCP / Azure metadata service
    hostname === 'metadata.google.internal' ||
    hostname === '100.100.100.200'
  ) {
    return { ok: false, error: 'Requests to private, loopback, or metadata addresses are prohibited.' };
  }

  const privateV4 = (a: number, b: number) =>
    a === 10 || // 10.0.0.0/8
    a === 127 || // 127.0.0.0/8
    a === 0 || // 0.0.0.0/8
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 169 && b === 254); // 169.254.0.0/16

  // IPv4 Private Range Check
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ipv4 && privateV4(Number(ipv4[1]), Number(ipv4[2]))) {
    return { ok: false, error: 'Requests to private IP addresses are prohibited.' };
  }

  // IPv6 literals: unspecified, unique-local (fc00::/7), link-local (fe80::/10), site-local (fec0::/10)
  // and IPv4-mapped / -compatible (URL turns ::ffff:127.0.0.1 into ::ffff:7f00:1) holding a private IPv4
  if (hostname.includes(':')) {
    const first = parseInt(hostname.split(':')[0] || '0', 16);
    const v4 = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(hostname);
    const hi = v4 ? parseInt(v4[1], 16) : -1;
    if (
      hostname === '::' ||
      (first & 0xfe00) === 0xfc00 ||
      (first & 0xffc0) === 0xfe80 ||
      (first & 0xffc0) === 0xfec0 ||
      (v4 && privateV4(hi >> 8, hi & 0xff))
    ) {
      return { ok: false, error: 'Requests to private IP addresses are prohibited.' };
    }
  }

  // Ensure path ends with completions if path is root
  return { ok: true, cleanUrl: parsed.toString() };
}
