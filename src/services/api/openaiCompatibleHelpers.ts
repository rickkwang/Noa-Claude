/**
 * The marker signature on thinking blocks built from a Chat Completions
 * `reasoning_content` stream. Not a real signature: normalizeMessagesForAPI
 * drops unsigned thinking, and DeepSeek requires prior `reasoning_content`
 * in requests that carry tools. Scoped to the endpoint host so
 * a transcript resumed against another endpoint never replays it there.
 */
export function chatReasoningSignature(baseURL: string): string {
  let host = baseURL;
  try {
    host = new URL(baseURL).host;
  } catch {}
  return `openai-chat-reasoning:${host}`;
}

export function readTrimmedOverride(
  key: keyof NodeJS.ProcessEnv,
): string | undefined {
  return process.env[key]?.trim();
}

function includesAny(haystack: string, needles: string[]): boolean {
  return needles.some(needle => haystack.includes(needle));
}

export function isOfficialGeminiChatEndpoint(baseURL: string | undefined): boolean {
  if (!baseURL) return false
  try {
    const { protocol, hostname, pathname } = new URL(baseURL)
    return protocol === 'https:' && hostname === 'generativelanguage.googleapis.com' &&
      /^\/v1(?:beta)?\/openai\/?$/.test(pathname)
  } catch {
    return false
  }
}

export type GeminiToolThoughtSignature = {
  value: string
  placement: 'call' | 'function'
}

export function azureOpenAIEndpoint(baseURL: string): 'v1' | 'legacy' | undefined {
  try {
    const { hostname, pathname } = new URL(baseURL)
    if (!['.openai.azure.com', '.cognitiveservices.azure.com', '.services.ai.azure.com']
      .some(suffix => hostname.endsWith(suffix))) return
    if (/\/openai\/v1\/?$/i.test(pathname)) return 'v1'
    if (/\/openai\/deployments\/[^/]+\/?$/i.test(pathname)) return 'legacy'
  } catch {}
}

export function azureOpenAIRequestUrl(baseURL: string, path: string): string {
  const endpoint = azureOpenAIEndpoint(baseURL)
  if (!endpoint) return baseURL.replace(/\/+$/, '') + path
  const url = new URL(baseURL)
  url.pathname = url.pathname.replace(/\/+$/, '') + path
  if (endpoint === 'legacy' && !url.searchParams.has('api-version')) {
    url.searchParams.set('api-version', readTrimmedOverride('OPENAI_API_VERSION') || '2024-10-21')
  }
  return url.toString()
}

export function resolveMaxTokensParam(
  baseURL: string,
  model: string,
): 'max_tokens' | 'max_completion_tokens' {
  const override = readTrimmedOverride('OPENAI_MAX_TOKENS_PARAM');
  if (override === 'max_tokens' || override === 'max_completion_tokens') {
    return override;
  }
  if (azureOpenAIEndpoint(baseURL)) return 'max_completion_tokens';
  try {
    if (new URL(baseURL).hostname === 'api.openai.com' &&
        /^(?:o\d+(?:-|$)|gpt-[56](?:[.-]|$))/i.test(model)) {
      return 'max_completion_tokens';
    }
  } catch {}
  return 'max_tokens';
}

export function classifyOpenAICompatibleError(
  status: number,
  body: string,
): string {
  const lowered = body.toLowerCase();
  // The returned text must itself carry "maximum context length": the shim
  // only appends the provider's wording when the body is JSON, and
  // errors.ts recognizes context overflow (→ reactive compact) by message
  // text alone. A bare 413 counts too, unlike on the Anthropic path: this
  // transport has no strip-media retry for oversized bodies, so compaction
  // is the only recovery (e.g. nginx's 1MB default body limit in front of a
  // self-hosted server), and reactive compact runs at most once per turn.
  if (
    status === 413 ||
    includesAny(lowered, [
      'prompt is too long',
      'maximum context length',
      'context_length_exceeded',
    ])
  ) {
    return `OpenAI-compatible context overflow (${status}): maximum context length exceeded.`;
  }
  if (
    status === 401 ||
    status === 403 ||
    includesAny(lowered, ['unauthorized', 'invalid api key', 'authentication'])
  ) {
    return `OpenAI-compatible auth error (${status}). Check API key/token and provider-specific auth headers.`;
  }
  if (
    status === 404 ||
    status === 405 ||
    includesAny(lowered, ['not found', 'no route', 'unknown path'])
  ) {
    return `OpenAI-compatible endpoint mismatch (${status}). Verify OPENAI_BASE_URL path compatibility (for example /v1/chat/completions vs provider-specific route).`;
  }
  if (status === 429 || lowered.includes('rate limit')) {
    return `OpenAI-compatible rate limit (${status}).`;
  }
  return `OpenAI-compatible request failed (${status}).`;
}
