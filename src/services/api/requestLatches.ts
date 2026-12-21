import { APIError } from '@anthropic-ai/sdk'
import { getMaxThinkingTokensForModel } from '../../utils/context.js'
import { logForDebugging } from '../../utils/debug.js'
import { getAPIProvider } from '../../utils/model/providers.js'
import { modelThinkingCannotBeDisabled } from '../../utils/thinking.js'

// Request fields an endpoint rejected with a 400, per provider, base URL and
// model, for the rest of the process. Requests leave them out from then on, so
// a model or an Anthropic-compatible proxy that lacks a feature degrades
// instead of failing every request. Only optional fields qualify: never
// messages, tools or model.
const rejectedFields = new Map<string, Set<string>>()
const sentBetas = new Map<string, readonly string[]>()
// The output-token ceiling an endpoint named when it rejected max_tokens.
const outputCaps = new Map<string, number>()

// Effort-only system messages in `messages` (per-message effort). Not an
// optional root: only these messages are dropped, never the conversation.
export const PER_TURN_EFFORT_FIELD = 'messages.output_config'

export function isRequestFieldRejected(model: string, field: string): boolean {
  return rejectedFields.get(endpointKey(model))?.has(field) ?? false
}

const OPTIONAL_ROOTS = new Set([
  'thinking',
  'output_config',
  'context_management',
  'speed',
  'metadata',
  'temperature',
  'top_p',
  'top_k',
])

export function getRequestLatchSummary(): string {
  const keys = new Set([...rejectedFields.keys(), ...outputCaps.keys()])
  return [...keys].flatMap(key => {
    const model = key.slice(key.lastIndexOf('|') + 1)
    if (key !== endpointKey(model)) return []
    const cap = outputCaps.get(key)
    const entries = [
      ...(rejectedFields.get(key) ?? []),
      ...(cap !== undefined ? [`max_tokens ≤ ${cap}`] : []),
    ]
    return [`${model}: ${entries.join(', ')}`]
  }).join('; ')
}

// OpenAI: "max_tokens is too large: 32000. This model supports at most 8192
// completion tokens, whereas you provided 32000."
// Anthropic: "max_tokens: 32000 > 8192, which is the maximum allowed number of
// output tokens for …"
function parseOutputTokensCap(message: string): number | undefined {
  const match =
    /supports at most (\d+) completion tokens/i.exec(message) ??
    /max_tokens: \d+ > (\d+), which is the maximum allowed number of output tokens/.exec(message)
  const cap = match ? parseInt(match[1]!, 10) : NaN
  return cap > 0 ? cap : undefined
}

function endpointKey(model: string): string {
  const provider = getAPIProvider()
  const baseUrl = provider === 'openaiCompatible' ? process.env.OPENAI_BASE_URL : process.env.ANTHROPIC_BASE_URL
  return `${provider}|${baseUrl ?? ''}|${model}`
}

export function classifyRejectedField(
  message: string,
  betas: readonly string[],
): string | undefined {
  const lower = message.toLowerCase()
  const thinkingType =
    /thinking\.type[^a-z]{1,8}(enabled|adaptive)[^]*?not supported/i.exec(message) ??
    /\b(adaptive) thinking is not supported/i.exec(message)
  if (thinkingType) return `thinking.type:${thinkingType[1]!.toLowerCase()}`
  // Only the parameter itself: a rejected effort *value* is not a missing field.
  if (
    (lower.includes('effort parameter') && lower.includes('not support')) ||
    lower.includes('output_config.effort: extra inputs are not permitted')
  ) {
    return 'output_config.effort'
  }
  // "messages.3.output_config: Extra inputs are not permitted": the beta header
  // is missing or unknown to the endpoint. "requires a model that supports
  // per-turn effort": the model does not accept effort-only system messages.
  if (
    /messages\.\d+\.output_config/.test(message) ||
    lower.includes('requires a model that supports per-turn effort')
  ) {
    return PER_TURN_EFFORT_FIELD
  }
  const thinkingField = /thinking\.(?:adaptive|enabled)\.(display|block_binding)\b/.exec(message)
  if (thinkingField) return `thinking.${thinkingField[1]}`
  if (/anthropic[-_]beta/.test(message)) {
    const beta = betas.find(b => message.includes(b))
    if (beta) return `beta:${beta}`
  }
  if (
    lower.includes('cache_control') &&
    /not permitted|cannot be set|unknown (?:name|field)|unrecognized|additional propert|not supported/.test(lower)
  ) {
    return /\bttl\b/.test(lower) ? 'cache_control.ttl' : 'cache_control'
  }
  const named =
    /\b([a-z_]+(?:\.[a-z_]+)?): Extra inputs are not permitted/.exec(message) ??
    /unknown field [`'"]?([a-z_]+(?:\.[a-z_]+)?)/i.exec(message) ??
    /Unrecognized request arguments? supplied: ([a-z_]+)/i.exec(message)
  const field = named?.[1]
  return field && OPTIONAL_ROOTS.has(field.split('.')[0]!) ? field : undefined
}

// Returns the newly rejected field, or undefined when the error is not a
// field rejection or that field is already left out (retrying cannot help).
export function healRejectedRequest(
  error: unknown,
  model: string,
): string | undefined {
  if (!(error instanceof APIError) || error.status !== 400) return undefined
  const key = endpointKey(model)
  const cap = parseOutputTokensCap(error.message)
  if (cap !== undefined) {
    const current = outputCaps.get(key)
    if (current !== undefined && current <= cap) return undefined
    outputCaps.set(key, cap)
    logForDebugging(
      `[request-latch] ${model} caps max_tokens at ${cap}; clamping for the rest of the session and retrying`,
      { level: 'warn' },
    )
    return 'max_tokens'
  }
  const field = classifyRejectedField(error.message, sentBetas.get(key) ?? [])
  if (!field) return undefined
  const fields = rejectedFields.get(key) ?? new Set<string>()
  if (fields.has(field)) return undefined
  fields.add(field)
  rejectedFields.set(key, fields)
  logForDebugging(
    `[request-latch] ${model} rejected ${field}; leaving it out for the rest of the session and retrying`,
    { level: 'warn' },
  )
  return field
}

function stripCacheControl<T>(blocks: T, ttlOnly = false): T {
  if (!Array.isArray(blocks)) return blocks
  return blocks.map(block => {
    if (!block || typeof block !== 'object' || !('cache_control' in block)) return block
    if (ttlOnly) {
      const control = (block as Record<string, any>).cache_control
      if (!control || typeof control !== 'object' || !('ttl' in control)) return block
      const { ttl: _, ...rest } = control
      return { ...block, cache_control: rest }
    }
    const { cache_control: _, ...rest } = block as Record<string, unknown>
    return rest
  }) as T
}

function rewriteThinking(
  thinking: Record<string, unknown> | undefined,
  fields: Set<string>,
  maxTokens: number,
  model: string,
): Record<string, unknown> | undefined {
  if (!thinking) return thinking
  if (fields.has('thinking.type:adaptive') && fields.has('thinking.type:enabled')) return undefined
  if (thinking.type === 'adaptive' && fields.has('thinking.type:adaptive')) {
    // Always-on models also reject the manual budget fallback. Omitting the
    // field retains their server-side adaptive default instead of causing a
    // second, guaranteed 400.
    if (modelThinkingCannotBeDisabled(model)) return undefined
    return {
      type: 'enabled',
      budget_tokens: Math.min(maxTokens - 1, getMaxThinkingTokensForModel(model)),
    }
  }
  if (thinking.type === 'enabled' && fields.has('thinking.type:enabled')) {
    return { type: 'adaptive' }
  }
  return thinking
}

export function applyRequestLatches<T extends object>(params: T, model: string): T {
  const key = endpointKey(model)
  const fields = rejectedFields.get(key)
  const out = { ...params } as Record<string, any>
  const cap = outputCaps.get(key)
  if (cap !== undefined && typeof out.max_tokens === 'number' && out.max_tokens > cap) {
    out.max_tokens = cap
    // budget_tokens must stay below max_tokens and at or above 1024.
    const budget = out.thinking?.budget_tokens
    if (typeof budget === 'number' && budget >= cap) {
      if (cap > 1024) out.thinking = { ...out.thinking, budget_tokens: cap - 1 }
      else delete out.thinking
    }
  }
  if (fields) {
    out.thinking = rewriteThinking(out.thinking, fields, out.max_tokens, model)
    if (out.thinking === undefined) delete out.thinking
    for (const field of fields) {
      if (field.startsWith('thinking.type:')) continue
      if (field === PER_TURN_EFFORT_FIELD) {
        out.messages = out.messages?.filter((m: Record<string, unknown>) => !(m.role === 'system' && 'output_config' in m))
        continue
      }
      if (field.startsWith('beta:')) {
        out.betas = out.betas?.filter((beta: string) => beta !== field.slice(5))
      } else if (field === 'cache_control' || field === 'cache_control.ttl') {
        const ttlOnly = field === 'cache_control.ttl'
        out.system = stripCacheControl(out.system, ttlOnly)
        out.tools = stripCacheControl(out.tools, ttlOnly)
        out.messages = out.messages?.map((m: Record<string, unknown>) => ({
          ...m,
          content: stripCacheControl(m.content, ttlOnly),
        }))
      } else {
        const [root, leaf] = field.split('.') as [string, string | undefined]
        if (!leaf) {
          delete out[root]
        } else if (out[root] && typeof out[root] === 'object') {
          const { [leaf]: _, ...rest } = out[root]
          if (Object.keys(rest).length > 0) out[root] = rest
          else delete out[root]
        }
      }
    }
    if (out.betas?.length === 0) delete out.betas
  }
  sentBetas.set(key, out.betas ?? [])
  return out as T
}
