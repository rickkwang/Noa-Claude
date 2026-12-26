// @ts-nocheck
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from '@anthropic-ai/sdk'
import { isDebugMode, logForDebugging } from '../../utils/debug.js'
import { logError } from '../../utils/log.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { getSessionId } from '../../bootstrap/state.js'
import { getActiveProviderEffortLevels } from '../../utils/model/providerModels.js'
import {
  azureOpenAIEndpoint,
  azureOpenAIRequestUrl,
  chatReasoningSignature,
  classifyOpenAICompatibleError,
  isOfficialGeminiChatEndpoint,
  type GeminiToolThoughtSignature,
  resolveMaxTokensParam,
} from './openaiCompatibleHelpers.js';
import { MALFORMED_RESPONSE_MESSAGE, providerErrorFields } from './errorUtils.js'
import {
  buildResponsesBody,
  collectAnthropicMessage,
  prefixDigest,
  responsesStreamToAnthropic,
} from './openaiResponses.js'

type OpenAIContentPart = { type: string; text?: string; image_url?: { url: string } }

type GoogleExtraContent = { google?: { thought_signature?: string } }

type OpenAIToolCall = {
  id: string
  type: 'function'
  extra_content?: GoogleExtraContent
  function: { name: string; arguments: string; extra_content?: GoogleExtraContent }
}

type OpenAIMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | OpenAIContentPart[]
  tool_calls?: OpenAIToolCall[]
  tool_call_id?: string
  name?: string
  reasoning_content?: string
}

type OpenAITool = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
    strict?: boolean
  }
}

type OpenAIStreamChunk = {
  id: string
  model?: string
  choices?: Array<{
    delta: {
      role?: string
      content?: string | null
      // DeepSeek-R1 / GLM reasoning streams.
      reasoning_content?: string | null
      // The same, as OpenRouter, Groq and newer vLLM name it.
      reasoning?: string | null
      tool_calls?: Array<{
        index: number
        id?: string
        type?: string
        extra_content?: GoogleExtraContent
        function?: { name?: string; arguments?: string; extra_content?: GoogleExtraContent }
      }>
    }
    finish_reason?: string | null
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
  }
  // Providers that signal failure inside a 200 SSE stream.
  error?: { message?: string; type?: string; code?: string; details?: { error_code?: string } }
}

type AnthropicLikeMessage = {
  id: string
  type: 'message'
  role: 'assistant'
  content: Array<Record<string, unknown>>
  model: string
  stop_reason: 'tool_use' | 'max_tokens' | 'end_turn' | null
  stop_sequence: null
  usage: {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens: number
    cache_read_input_tokens: number
  }
}

function makeMessageId(): string {
  return `msg_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}

// Non-canonical providers (llama.cpp derivatives, old Azure) omit tool_call
// ids — synthesize one or the whole call is dropped while stop_reason still
// reports tool_use.
function makeToolUseId(): string {
  return `toolu_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}

/**
 * Map Anthropic effort levels to OpenAI Chat Completions `reasoning_effort`.
 * OpenAI accepts: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | null
 * Gemini OpenAI-compat accepts the same field with low/medium/high/minimal/none.
 *
 * `max` is only portable to an endpoint that documents it (DeepSeek names it
 * alongside low/high). For the generic opt-in case the provider profile
 * declares no levels, and getSupportedEffortLevelsForModel has already clamped
 * 'max' down to 'xhigh' before the request is built; mapping it here to
 * 'xhigh' keeps that behavior if 'max' is injected directly via
 * CLAUDE_CODE_EXTRA_BODY.
 */
function mapAnthropicEffortToOpenAI(
  effort: string,
  providerSupportsMax: boolean,
): 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined {
  switch (effort) {
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
      return effort
    case 'max':
      return providerSupportsMax ? 'max' : 'xhigh'
    default:
      return undefined
  }
}

function convertSystemPrompt(system: unknown): string {
  if (!system) return ''
  if (typeof system === 'string') {
    return system.startsWith('x-anthropic-billing-header:') ? '' : system
  }
  if (Array.isArray(system)) {
    return system
      .map((block: { type?: string; text?: string }) => {
        if (block.type !== 'text') return ''
        const text = block.text ?? ''
        return text.startsWith('x-anthropic-billing-header:') ? '' : text
      })
      .filter(Boolean)
      .join('\n\n')
  }
  return String(system)
}

function convertContentBlocks(
  content: unknown,
): string | OpenAIContentPart[] {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return String(content ?? '')

  const parts: OpenAIContentPart[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
        parts.push({ type: 'text', text: block.text ?? '' })
        break
      case 'image': {
        const src = block.source
        if (src?.type === 'base64') {
          parts.push({
            type: 'image_url',
            image_url: {
              url: `data:${src.media_type};base64,${src.data}`,
            },
          })
        } else if (src?.type === 'url') {
          parts.push({ type: 'image_url', image_url: { url: src.url } })
        }
        break
      }
      case 'thinking':
        if (block.thinking) {
          parts.push({ type: 'text', text: `<thinking>${block.thinking}</thinking>` })
        }
        break
      default:
        if (block.text) {
          parts.push({ type: 'text', text: block.text })
        }
    }
  }

  if (parts.length === 0) return ''
  if (parts.length === 1 && parts[0]!.type === 'text') return parts[0]!.text ?? ''
  return parts
}

function readGeminiToolSignature(call: {
  extra_content?: GoogleExtraContent
  function?: { extra_content?: GoogleExtraContent }
}): GeminiToolThoughtSignature | undefined {
  const root = call.extra_content?.google?.thought_signature
  if (typeof root === 'string' && root) return { value: root, placement: 'call' }
  const nested = call.function?.extra_content?.google?.thought_signature
  if (typeof nested === 'string' && nested) return { value: nested, placement: 'function' }
  return undefined
}

function supportsToolResultImages(baseURL: string, model: string): boolean {
  const override = process.env.CLAUDE_CODE_OPENAI_TOOL_RESULT_IMAGES
  if (override !== undefined) return isEnvTruthy(override)
  const id = model.toLowerCase()
  let host: string
  try {
    host = new URL(baseURL).hostname
  } catch {
    return false
  }
  // A compatible URL alone says nothing about the selected model's modalities.
  if (host === 'api.openai.com') {
    return /^(?:gpt-4o|gpt-4\.1)(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/.test(id) ||
      /^(?:gpt-6\.2-(?:astra|sol)|gpt-6\.3-astra)$/.test(id)
  }
  return host === 'generativelanguage.googleapis.com' &&
    /^gemini-(?:2\.5-(?:pro|flash|flash-lite)|3\.8-flash|4-(?:hydrogen|neon|carbon))$/.test(id)
}

function convertMessages(
  messages: Array<{ role: string; message?: { role?: string; content?: unknown }; content?: unknown }>,
  system: unknown,
  reasoningSignature: string,
  forwardToolImages: boolean,
  replayPlainTurnReasoning: boolean,
  useGeminiSignatures: boolean,
): OpenAIMessage[] {
  const result: OpenAIMessage[] = []
  let toolImages: OpenAIContentPart[] = []
  function pushUserContent(content?: string | OpenAIContentPart[]) {
    if (toolImages.length > 0) {
      const parts = Array.isArray(content)
        ? content
        : content ? [{ type: 'text', text: content }] : []
      result.push({ role: 'user', content: [...toolImages, ...parts] })
      toolImages = []
    } else if (content !== undefined) {
      result.push({ role: 'user', content })
    }
  }
  const sysText = convertSystemPrompt(system)
  if (sysText) {
    result.push({ role: 'system', content: sysText })
  }

  for (const msg of messages) {
    const inner = msg.message ?? msg
    const role = (inner as { role?: string }).role ?? msg.role
    const content = (inner as { content?: unknown }).content

    if (role === 'user') {
      if (Array.isArray(content)) {
        const toolResults = content.filter((b: { type?: string }) => b.type === 'tool_result')
        const otherContent = content.filter((b: { type?: string }) => b.type !== 'tool_result')

        for (const tr of toolResults) {
          // Tool messages accept text only. Keep every tool result paired and
          // attach screenshots in a user message after the complete result batch.
          const images: OpenAIContentPart[] = []
          const trContent = Array.isArray(tr.content)
            ? tr.content.map((part: {
              type?: string; text?: string
              source?: { type?: string; media_type?: string; data?: string }
            }) => {
              const src = part.source
              if (forwardToolImages && part.type === 'image' &&
                  src?.type === 'base64' && src.data &&
                  /^image\/(png|jpeg|gif|webp)$/.test(src.media_type ?? '')) {
                images.push({
                  type: 'image_url',
                  image_url: { url: `data:${src.media_type};base64,${src.data}` },
                })
                return '[image attached after tool results]'
              }
              return part.text ??
                (part.type && part.type !== 'text'
                  ? `[${part.type} omitted: not supported by this provider]`
                  : '')
            }).join('\n')
            : typeof tr.content === 'string'
              ? tr.content
              : JSON.stringify(tr.content ?? '')
          if (images.length > 0) {
            toolImages.push(
              { type: 'text', text: `Images from tool result ${tr.tool_use_id ?? 'unknown'}:` },
              ...images,
            )
          }
          result.push({
            role: 'tool',
            tool_call_id: tr.tool_use_id ?? 'unknown',
            content: tr.is_error ? `Error: ${trContent}` : trContent,
          })
        }

        if (otherContent.length > 0) {
          pushUserContent(convertContentBlocks(otherContent))
        }
      } else {
        pushUserContent(convertContentBlocks(content))
      }
    } else if (role === 'assistant') {
      pushUserContent()
      if (Array.isArray(content)) {
        const toolUses = content.filter((b: { type?: string }) => b.type === 'tool_use')
        const textContent = content.filter(
          (b: { type?: string }) => b.type !== 'tool_use' && b.type !== 'thinking',
        )
        const assistantMsg: OpenAIMessage = {
          role: 'assistant',
          content: convertContentBlocks(textContent) as string,
        }
        if (toolUses.length > 0) {
          assistantMsg.tool_calls = toolUses.map((tu: {
            id?: string; name?: string; input?: unknown
            geminiToolThoughtSignature?: GeminiToolThoughtSignature
          }): OpenAIToolCall => {
            const signature = useGeminiSignatures ? tu.geminiToolThoughtSignature : undefined
            const metadata = signature && typeof signature.value === 'string' && signature.value
              ? { google: { thought_signature: signature.value } }
              : undefined
            return {
              id: tu.id ?? `call_${Math.random().toString(36).slice(2)}`,
              type: 'function',
              ...(metadata && signature?.placement === 'call' && { extra_content: metadata }),
              function: {
                name: tu.name ?? 'unknown',
                arguments: typeof tu.input === 'string' ? tu.input : JSON.stringify(tu.input ?? {}),
                ...(metadata && signature?.placement === 'function' && { extra_content: metadata }),
              },
            }
          })
        }
        // DeepSeek now requires all prior reasoning on requests with tools.
        // Keep other endpoints on the narrower tool-call replay behavior.
        if (toolUses.length > 0 || replayPlainTurnReasoning) {
          const reasoning = content
            .filter(
              (b: { type?: string; signature?: string }) =>
                b.type === 'thinking' && b.signature === reasoningSignature,
            )
            .map((b: { thinking?: string }) => b.thinking ?? '')
            .join('')
          if (reasoning) {
            assistantMsg.reasoning_content = reasoning
          }
        }
        result.push(assistantMsg)
      } else {
        result.push({ role: 'assistant', content: convertContentBlocks(content) as string })
      }
    }
  }

  pushUserContent()
  return result
}

// JSON Schema meta keywords OpenAI rejects inside a strict-mode function schema.
const STRICT_UNSUPPORTED_KEYS = new Set(['$schema', '$id'])

/**
 * Recursively rewrite a JSON Schema into the subset OpenAI accepts in strict
 * function-calling mode: every object must list ALL of its properties in
 * `required` and set `additionalProperties: false`, at every level (nested
 * objects, array items, and anyOf/oneOf/allOf branches). The previous
 * implementation only touched the top-level `required`, so any tool with a
 * nested optional field (SendMessageTool, and most MCP tools) produced a schema
 * OpenAI/Azure reject with a 400 under strict mode.
 *
 * Optional fields are forced required rather than widened to nullable: tools are
 * written against the Anthropic API where "optional" means "absent", so making
 * the model emit a typed value is safer than letting it send explicit `null`.
 * The cost is that optional params become mandatory under strict mode — which is
 * why strict is opt-in (CLAUDE_CODE_OPENAI_STRICT_TOOLS) rather than the default.
 */
function normalizeSchemaForStrict(node: unknown, isRoot = true): unknown {
  if (Array.isArray(node)) {
    return node.map(item => normalizeSchemaForStrict(item, false))
  }
  if (!node || typeof node !== 'object') {
    return node
  }
  const schema = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema)) {
    // Only strip meta keywords at the schema root — zod emits `$schema` there.
    // Deeper down these names can be real property names inside a `properties`
    // map, which must be preserved.
    if (isRoot && STRICT_UNSUPPORTED_KEYS.has(key)) continue
    out[key] = normalizeSchemaForStrict(value, false)
  }
  // Any object node (including array-form `type: ['object', 'null']` and
  // dictionary objects that carry no `properties`) must be closed under strict
  // mode: list every declared property as required and forbid extras. Open
  // dictionaries have no strict-valid form, so they collapse to a closed empty
  // object — degenerate but accepted, where leaving the schema untouched 400s.
  const type = out.type
  if (type === 'object' || (Array.isArray(type) && type.includes('object'))) {
    const props = out.properties
    out.required =
      props && typeof props === 'object' ? Object.keys(props) : []
    out.additionalProperties = false
  }
  return out
}

function convertTools(
  tools: Array<{ name: string; description?: string; input_schema?: Record<string, unknown> }>,
  strictMode: boolean,
): OpenAITool[] {
  return tools
    .map(t => {
      const schema = { ...(t.input_schema ?? { type: 'object', properties: {} }) } as Record<
        string,
        unknown
      >
      return {
        type: 'function' as const,
        function: {
          name: t.name,
          description: t.description ?? '',
          // Default (non-strict): pass the schema through unchanged. zod already
          // emits valid `required`/`additionalProperties`, and every
          // OpenAI-compatible provider accepts non-strict function schemas, so
          // honest optionality is preserved across all providers. Strict mode is
          // an opt-in reliability tweak for OpenAI/Azure.
          parameters: strictMode
            ? (normalizeSchemaForStrict(schema) as Record<string, unknown>)
            : schema,
          ...(strictMode ? { strict: true } : {}),
        },
      }
    })
}

// OpenAI wire format accepts only "none"|"auto"|"required" or
// {type:"function",function:{name}} — Anthropic's object shapes must be mapped
// or strict endpoints 400 (compact sends {type:'none'} unconditionally).
function convertToolChoice(toolChoice: unknown): unknown {
  if (typeof toolChoice !== 'object' || toolChoice === null) return toolChoice
  const { type, name } = toolChoice as { type?: string; name?: string }
  switch (type) {
    case 'auto':
      return 'auto'
    case 'none':
      return 'none'
    case 'any':
      return 'required'
    case 'tool':
      return name ? { type: 'function', function: { name } } : 'auto'
    default:
      logForDebugging(`[openaiShim] tool_choice type "${type}" not portable, dropping`, {
        level: 'warn',
      })
      return undefined
  }
}

function convertChunkUsage(
  usage: OpenAIStreamChunk['usage'] | undefined,
): AnthropicLikeMessage['usage'] | undefined {
  if (!usage) return undefined
  const promptTokens = usage.prompt_tokens ?? 0
  const cacheRead = Math.min(
    promptTokens,
    Math.max(0, usage.prompt_tokens_details?.cached_tokens ?? 0),
  )
  return {
    input_tokens: promptTokens - cacheRead,
    output_tokens: usage.completion_tokens ?? 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cacheRead,
  }
}

async function* openaiStreamToAnthropic(
  response: Response,
  model: string,
  signal: AbortSignal | undefined,
  reasoningSignature: string,
  useGeminiSignatures: boolean,
): AsyncGenerator<Record<string, unknown>> {
  const messageId = makeMessageId()
  let contentBlockIndex = 0
  const activeToolCalls = new Map<number, { id: string; name: string; index: number }>()
  // Providers that split id and name across deltas: buffer until the name
  // arrives — a tool_use block opened with an empty name is unusable
  // downstream. Arguments accumulate meanwhile.
  const pendingToolCalls = new Map<number, {
    id?: string; name?: string; args: string; signature?: GeminiToolThoughtSignature
  }>()
  // Which non-tool block is currently open, if any. Thinking (reasoning_content)
  // and text are mutually exclusive segments; tool_use blocks close either.
  let openBlock: 'thinking' | 'text' | null = null
  let lastStopReason: 'tool_use' | 'max_tokens' | 'end_turn' | null = null
  let hasEmittedFinalUsage = false
  let hasProcessedFinishReason = false

  yield {
    type: 'message_start',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
  }

  const reader = response.body?.getReader()
  if (!reader) return

  // cleanupStream() aborts the stream's controller when the idle watchdog
  // fires; cancelling the reader is what wakes a read() blocked on a silent
  // connection; the fetch signal stops covering the body once headers land.
  const cancelReader = () => {
    reader.cancel().catch(() => {})
  }
  if (signal?.aborted) cancelReader()
  else signal?.addEventListener('abort', cancelReader, { once: true })

  const decoder = new TextDecoder()
  let buffer = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        buffer += decoder.decode()
      } else {
        buffer += decoder.decode(value, { stream: true })
      }
      const lines = done ? (buffer.trim() ? [buffer] : []) : buffer.split('\n')
      buffer = done ? '' : (lines.pop() ?? '')

      for (const line of lines) {
        const trimmed = line.trim()
        // The space after `data:` is optional per the SSE spec; some providers
        // (llama.cpp, vLLM builds) emit `data:{...}` with none.
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.startsWith('data: ')
        ? trimmed.slice(6)
        : trimmed.slice(5)
      if (!payload || payload === '[DONE]') continue

      let chunk: OpenAIStreamChunk
      try {
        chunk = JSON.parse(payload)
      } catch {
        continue
      }

      // Some providers report failures as a 200 stream with an error object
      // mid-stream. Surface it so the caller's non-streaming fallback can
      // retry instead of silently ending the turn empty.
      if (!chunk.choices?.length && chunk.error) {
        const fields = providerErrorFields(chunk.error)
        throw Object.assign(new Error(
          `OpenAI-compatible stream error: ${chunk.error.message ?? fields.code ?? fields.type}`,
        ), { error: fields })
      }

      const chunkUsage = convertChunkUsage(chunk.usage)

      for (const choice of chunk.choices ?? []) {
        const delta = choice.delta

        // Map provider reasoning streams to Anthropic thinking blocks so
        // reasoning-heavy models (DeepSeek, GLM, OpenRouter/Groq) don't
        // render a blank UI or a silently empty reply. The marker signature
        // lets convertMessages replay it as `reasoning_content`; text from a
        // `reasoning` field is shown only, since such hosts may reject that name.
        const reasoning = delta.reasoning_content ||
          (typeof delta.reasoning === 'string' ? delta.reasoning : '')
        if (reasoning) {
          if (openBlock !== 'thinking') {
            if (openBlock) {
              yield { type: 'content_block_stop', index: contentBlockIndex }
              contentBlockIndex++
            }
            yield {
              type: 'content_block_start',
              index: contentBlockIndex,
              content_block: { type: 'thinking', thinking: '' },
            }
            yield {
              type: 'content_block_delta',
              index: contentBlockIndex,
              delta: { type: 'signature_delta', signature: delta.reasoning_content ? reasoningSignature : `${reasoningSignature}#display` },
            }
            openBlock = 'thinking'
          }
          yield {
            type: 'content_block_delta',
            index: contentBlockIndex,
            delta: { type: 'thinking_delta', thinking: reasoning },
          }
        }

        // Some providers send `content: ""` with every reasoning or tool delta;
        // it must not close the open block.
        if (delta.content) {
          if (openBlock !== 'text') {
            if (openBlock) {
              yield { type: 'content_block_stop', index: contentBlockIndex }
              contentBlockIndex++
            }
            yield {
              type: 'content_block_start',
              index: contentBlockIndex,
              content_block: { type: 'text', text: '' },
            }
            openBlock = 'text'
          }
          yield {
            type: 'content_block_delta',
            index: contentBlockIndex,
            delta: { type: 'text_delta', text: delta.content },
          }
        }

        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            // Gemini may send its opaque signature after the function name.
            // Delay only this endpoint's tool blocks until the call is complete.
            if (useGeminiSignatures) {
              const pending = pendingToolCalls.get(tc.index) ?? { args: '' }
              if (tc.id) pending.id = tc.id
              if (tc.function?.name) pending.name = tc.function.name
              if (tc.function?.arguments) pending.args += tc.function.arguments
              pending.signature ??= readGeminiToolSignature(tc)
              pendingToolCalls.set(tc.index, pending)
              continue
            }

            // Idempotent on id+name: non-canonical providers re-echo them on
            // every delta (one call would otherwise split into N blocks, all
            // but the last never closed). Providers that omit the id get a
            // synthesized one instead of losing the call.
            let active = activeToolCalls.get(tc.index)
            if (!active) {
              const pending = pendingToolCalls.get(tc.index) ?? { args: '' }
              if (tc.id) pending.id = tc.id
              if (tc.function?.name) pending.name = tc.function.name
              if (tc.function?.arguments) pending.args += tc.function.arguments
              if (!pending.name) {
                pendingToolCalls.set(tc.index, pending)
                continue
              }
              pendingToolCalls.delete(tc.index)

              if (openBlock) {
                yield { type: 'content_block_stop', index: contentBlockIndex }
                contentBlockIndex++
                openBlock = null
              }

              const toolBlockIndex = contentBlockIndex
              active = {
                id: pending.id ?? makeToolUseId(),
                name: pending.name,
                index: toolBlockIndex,
              }
              activeToolCalls.set(tc.index, active)

              yield {
                type: 'content_block_start',
                index: toolBlockIndex,
                content_block: {
                  type: 'tool_use',
                  id: active.id,
                  name: active.name,
                  input: {},
                },
              }
              contentBlockIndex++

              if (pending.args) {
                yield {
                  type: 'content_block_delta',
                  index: toolBlockIndex,
                  delta: {
                    type: 'input_json_delta',
                    partial_json: pending.args,
                  },
                }
              }
            } else if (tc.function?.arguments) {
              yield {
                type: 'content_block_delta',
                index: active.index,
                delta: {
                  type: 'input_json_delta',
                  partial_json: tc.function.arguments,
                },
              }
            }
          }
        }

        if (choice.finish_reason && !hasProcessedFinishReason) {
          hasProcessedFinishReason = true
          if (openBlock) {
            yield { type: 'content_block_stop', index: contentBlockIndex }
            contentBlockIndex++
            openBlock = null
          }
          let completeGeminiCall = false
          if (useGeminiSignatures && ['stop', 'tool_calls'].includes(choice.finish_reason)) {
            for (const [, tc] of [...pendingToolCalls].sort(([a], [b]) => a - b)) {
              if (!tc.name) continue
              const index = contentBlockIndex++
              yield {
                type: 'content_block_start', index,
                content_block: {
                  type: 'tool_use', id: tc.id ?? makeToolUseId(), name: tc.name, input: {},
                  ...(tc.signature && { geminiToolThoughtSignature: tc.signature }),
                },
              }
              if (tc.args) yield {
                type: 'content_block_delta', index,
                delta: { type: 'input_json_delta', partial_json: tc.args },
              }
              yield { type: 'content_block_stop', index }
              completeGeminiCall = true
            }
          }
          for (const [, tc] of activeToolCalls) {
            yield { type: 'content_block_stop', index: tc.index }
          }
          if (contentBlockIndex === 0) {
            // A reply with no output at all still needs a block: the caller
            // retries without streaming when that block turns out empty.
            yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
            yield { type: 'content_block_stop', index: contentBlockIndex++ }
          }
          const stopReason =
            choice.finish_reason === 'tool_calls' || completeGeminiCall
              ? 'tool_use'
              : choice.finish_reason === 'length'
                ? 'max_tokens'
                : 'end_turn'
          lastStopReason = stopReason
          yield {
            type: 'message_delta',
            delta: { stop_reason: stopReason, stop_sequence: null },
            ...(chunkUsage ? { usage: chunkUsage } : {}),
          }
          if (chunkUsage) {
            hasEmittedFinalUsage = true
          }
        }
      }

      if (
        !hasEmittedFinalUsage &&
        chunkUsage &&
        (chunk.choices?.length ?? 0) === 0
      ) {
        yield {
          type: 'message_delta',
          delta: { stop_reason: lastStopReason, stop_sequence: null },
          usage: chunkUsage,
        }
        hasEmittedFinalUsage = true
      }
    }
      if (done) break
    }
  } finally {
    signal?.removeEventListener('abort', cancelReader)
    reader.cancel().catch(() => {})
    reader.releaseLock()
  }

  // An aborted stream or mid-stream disconnect without finish_reason is
  // incomplete; emitting message_stop would mask truncation as a complete turn.
  if (signal?.aborted || !hasProcessedFinishReason) return

  yield { type: 'message_stop' }
}

class OpenAIShimStream {
  controller = new AbortController()
  private generator: AsyncGenerator<Record<string, unknown>>
  private onUserAbort?: () => void

  constructor(
    response: Response,
    model: string,
    convert: (
      response: Response,
      model: string,
      signal: AbortSignal,
    ) => AsyncGenerator<Record<string, unknown>>,
    private userSignal?: AbortSignal,
  ) {
    if (userSignal) {
      this.onUserAbort = () => {
        if (!this.controller.signal.aborted) {
          this.controller.abort(userSignal.reason)
        }
      }
      if (userSignal.aborted) {
        this.onUserAbort()
      } else {
        userSignal.addEventListener('abort', this.onUserAbort, { once: true })
      }
    }
    this.generator = convert(
      response,
      model,
      this.controller.signal,
    )
  }

  async *[Symbol.asyncIterator]() {
    try {
      yield* this.generator
    } catch (error) {
      // As the SDK's Stream: a read cut off by the caller's abort ends the
      // stream quietly. fetch rejects it with the raw abort reason (Esc
      // aborts with the string 'user-cancel'), which would otherwise surface
      // as a bare "API Error".
      if (this.userSignal?.aborted) return
      throw error
    } finally {
      if (this.userSignal && this.onUserAbort) {
        this.userSignal.removeEventListener('abort', this.onUserAbort)
      }
    }
  }
}

class OpenAIShimMessages {
  constructor(private config: {
    apiKey?: string
    baseURL: string
    defaultHeaders: Record<string, string>
    timeoutMs: number
    fetchOverride?: typeof fetch
    // Send /responses instead of /chat/completions (Sign in with ChatGPT).
    responsesApi?: boolean
  }) {
    this.reasoningSignature = chatReasoningSignature(config.baseURL)
    this.useGeminiSignatures = isOfficialGeminiChatEndpoint(config.baseURL)
  }

  private reasoningSignature: string
  private useGeminiSignatures: boolean

  create(
    params: {
      model: string
      messages: Array<{ role: string; message?: { role?: string; content?: unknown }; content?: unknown }>
      system?: unknown
      tools?: Array<{ name: string; description?: string; input_schema?: Record<string, unknown> }>
      tool_choice?: unknown
      output_config?: unknown
      max_tokens?: number
      temperature?: number
      stream?: boolean
      stop_sequences?: string[]
      metadata?: Record<string, unknown>
      thinking?: unknown
    },
    options?: { signal?: AbortSignal; headers?: Record<string, string>; timeout?: number },
  ) {
    const promise = (async () => {
      if (this.config.responsesApi) {
        // Anthropic's server-side web_search tool (WebSearchTool's request)
        // becomes OpenAI's hosted web_search; the rest are function tools.
        const isWebSearch = (t: { type?: string }) =>
          typeof t.type === 'string' && t.type.startsWith('web_search_')
        const functionTools = params.tools?.filter(t => !isWebSearch(t))
        const body = buildResponsesBody({
          model: params.model,
          instructions: convertSystemPrompt(params.system),
          messages: params.messages,
          tools: functionTools?.length ? convertTools(functionTools, false) : undefined,
          webSearch: params.tools?.some(isWebSearch),
          toolChoice:
            params.tool_choice !== undefined
              ? convertToolChoice(params.tool_choice)
              : undefined,
          effort: (params.output_config as { effort?: unknown } | undefined)?.effort,
          promptCacheKey: getSessionId(),
        })
        if (isDebugMode()) logForDebugging(`[openaiShim] /responses prefix ${prefixDigest(body)}`)
        const response = await this._post('/responses', body, options)
        // The route only streams; non-streaming callers get the drained stream.
        const stream = new OpenAIShimStream(
          response,
          params.model,
          responsesStreamToAnthropic,
          options?.signal,
        )
        if (params.stream) return stream
        const message = await collectAnthropicMessage(stream)
        if (options?.signal?.aborted) throw new APIUserAbortError()
        return message
      }

      const response = await this._doRequest(params, options)
      if (params.stream) {
        return new OpenAIShimStream(
          response,
          params.model,
          (res, model, signal) =>
            openaiStreamToAnthropic(res, model, signal, this.reasoningSignature, this.useGeminiSignatures),
          options?.signal,
        )
      }

      const data = await response.json()
      if (!data?.choices?.[0]?.message) throw new Error(MALFORMED_RESPONSE_MESSAGE)
      return this._convertNonStreamingResponse(data, params.model)
    })().catch(error => {
      // As the SDK's makeRequest: an aborted caller gets APIUserAbortError,
      // whatever the fetch rejected with, so claude.ts treats it as Esc.
      if (options?.signal?.aborted) throw new APIUserAbortError()
      throw error
    })

    ;(promise as unknown as Record<string, unknown>).withResponse = async () => {
      const data = await promise
      return { data, response: new Response(), request_id: makeMessageId() }
    }

    return promise as Promise<AnthropicLikeMessage | OpenAIShimStream> & {
      withResponse: () => Promise<{
        data: AnthropicLikeMessage | OpenAIShimStream
        response: Response
        request_id: string
      }>
    }
  }

  private async _doRequest(
    params: {
      model: string
      messages: Array<{ role: string; message?: { role?: string; content?: unknown }; content?: unknown }>
      system?: unknown
      tools?: Array<{ name: string; description?: string; input_schema?: Record<string, unknown> }>
      tool_choice?: unknown
      output_config?: unknown
      max_tokens?: number
      temperature?: number
      stream?: boolean
      stop_sequences?: string[]
      metadata?: Record<string, unknown>
      thinking?: unknown
    },
    options?: { signal?: AbortSignal; headers?: Record<string, string>; timeout?: number },
  ): Promise<Response> {
    if (params.thinking !== undefined) {
      // Anthropic-style thinking has no portable OpenAI equivalent. Drop it
      // explicitly and log so callers see why extended reasoning isn't
      // happening on this provider.
      logForDebugging(
        `[openaiShim] thinking parameter dropped (not supported on OpenAI-compatible endpoint at ${this.config.baseURL})`,
        { level: 'warn' },
      )
    }

    // Anthropic output_config is {format, effort, task_budget}. We translate
    // `effort` → top-level `reasoning_effort` (the field name accepted by both
    // OpenAI Chat Completions and Gemini's OpenAI-compat endpoint) in two
    // cases: the provider profile declares effort levels for this model (the
    // documented DeepSeek/Kimi shape, which also gates the /effort UI), or the
    // user opts in via CLAUDE_CODE_OPENAI_REASONING_EFFORT for an endpoint
    // with no profile declaration (any truthy value accepted by isEnvTruthy,
    // matching the capability gate in effort.ts). `format` and `task_budget`
    // have no portable OpenAI equivalent and are dropped.
    const providerEffortLevels = getActiveProviderEffortLevels(params.model)
    let reasoningEffort: string | undefined
    if (params.output_config !== undefined) {
      const outputConfig = params.output_config as Record<string, unknown>
      if (
        (isEnvTruthy(process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT) ||
          (providerEffortLevels?.length ?? 0) > 0) &&
        typeof outputConfig.effort === 'string'
      ) {
        reasoningEffort = mapAnthropicEffortToOpenAI(
          outputConfig.effort,
          providerEffortLevels?.includes('max') ?? false,
        )
      }
      const droppedKeys = Object.keys(outputConfig).filter(
        k => k !== 'effort' || reasoningEffort === undefined,
      )
      if (droppedKeys.length > 0) {
        logForDebugging(
          `[openaiShim] output_config keys dropped: ${droppedKeys.join(', ')} (not portable to OpenAI shape at ${this.config.baseURL})`,
          { level: 'warn' },
        )
      }
    }

    const body: Record<string, unknown> = {
      model: params.model,
      messages: convertMessages(
        params.messages,
        params.system,
        this.reasoningSignature,
        supportsToolResultImages(this.config.baseURL, params.model),
        (params.tools?.length ?? 0) > 0 && this.reasoningSignature === 'openai-chat-reasoning:api.deepseek.com',
        this.useGeminiSignatures,
      ),
      stream: !!params.stream,
      // Opt out of provider-side retention/training. This is the only transport
      // where the field exists — the Anthropic Messages API has no `store`.
      // Same escape hatch as stream_options below: an endpoint that rejects
      // unknown fields can drop it rather than being unusable.
      ...(isEnvTruthy(process.env.CLAUDE_CODE_OPENAI_DISABLE_STORE)
        ? {}
        : { store: false }),
      // OpenAI (and OpenAI-compatible endpoints) omit token usage from the
      // streamed response unless usage reporting is explicitly requested. Without
      // this the final usage-only chunk never arrives, so cost/token tracking
      // reports zero for every streamed turn. The field is part of the OpenAI
      // spec; the rare endpoint that rejects it can opt out via
      // CLAUDE_CODE_OPENAI_DISABLE_STREAM_USAGE.
      ...(params.stream &&
      !isEnvTruthy(process.env.CLAUDE_CODE_OPENAI_DISABLE_STREAM_USAGE)
        ? { stream_options: { include_usage: true } }
        : {}),
      ...(params.max_tokens !== undefined
        ? {
            [resolveMaxTokensParam(this.config.baseURL, params.model)]: params.max_tokens,
          }
        : {}),
      ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
      ...(params.stop_sequences ? { stop: params.stop_sequences } : {}),
      ...(params.tools
        ? {
            tools: convertTools(
              params.tools,
              isEnvTruthy(process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS),
            ),
          }
        : {}),
      ...(params.tool_choice !== undefined
        ? { tool_choice: convertToolChoice(params.tool_choice) }
        : {}),
      ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
      // Cache-routing affinity on official OpenAI Chat Completions without risking 400s on third-party servers.
      ...(this.reasoningSignature === 'openai-chat-reasoning:api.openai.com' ? { prompt_cache_key: getSessionId() } : {}),
    }

    return this._post('/chat/completions', body, options)
  }

  private async _post(
    path: string,
    body: Record<string, unknown>,
    options?: { signal?: AbortSignal; headers?: Record<string, string>; timeout?: number },
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.config.defaultHeaders,
      ...(options?.headers ?? {}),
    }

    const apiKey = this.config.apiKey ?? process.env.OPENAI_API_KEY ?? ''
    if (apiKey && !headers['x-goog-api-key']) {
      if (azureOpenAIEndpoint(this.config.baseURL)) {
        if (!Object.keys(headers).some(key => key.toLowerCase() === 'api-key')) {
          headers['api-key'] = apiKey
        }
      } else {
        headers.Authorization = `Bearer ${apiKey}`
      }
    }

    const url = azureOpenAIRequestUrl(this.config.baseURL, path)
    const fetchImpl = this.config.fetchOverride ?? globalThis.fetch
    // Honor the timeout client.ts passes in — the Anthropic SDK client applies
    // its `timeout` option itself, but this shim must. Match SDK semantics
    // exactly: the timeout covers only time-to-headers and is disarmed the
    // moment fetch settles (node_modules/@anthropic-ai/sdk/client.js:336,350),
    // so a healthy streaming body longer than timeoutMs is NOT killed. Abort
    // with a TimeoutError reason — isAbortError only matches 'AbortError', so
    // this never masquerades as a user Esc.
    const timeoutController = new AbortController()
    const timeoutId = setTimeout(
      () =>
        timeoutController.abort(
          new DOMException('The operation timed out.', 'TimeoutError'),
        ),
      options?.timeout ?? this.config.timeoutMs,
    )
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeoutController.signal])
      : timeoutController.signal
    let response: Response
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      })
    } catch (error) {
      if (options?.signal?.aborted) {
        throw error
      }
      if (
        timeoutController.signal.aborted ||
        (error instanceof Error && error.name === 'TimeoutError')
      ) {
        throw new APIConnectionTimeoutError()
      }
      if (error instanceof APIError) {
        throw error
      }
      throw new APIConnectionError({ cause: error as Error })
    } finally {
      clearTimeout(timeoutId)
    }

    if (!response.ok) {
      const errorBody = await response.text().catch(() => 'unknown error')
      const classification = classifyOpenAICompatibleError(
        response.status,
        errorBody,
      )
      // Don't echo the raw response body to the user — providers sometimes
      // include sensitive context (request IDs, key fragments, internal
      // paths) in 5xx/429 bodies. Pull out the structured error.message
      // when the body is well-formed JSON; otherwise show just the
      // classification.
      let structuredMessage: string | undefined
      let fields = providerErrorFields(null)
      try {
        const parsed = JSON.parse(errorBody)
        fields = providerErrorFields(parsed?.error ?? parsed)
        const candidate =
          (typeof parsed?.error?.message === 'string' && parsed.error.message) ||
          (typeof parsed?.message === 'string' && parsed.message) ||
          undefined
        if (candidate) structuredMessage = candidate
      } catch {
        // not JSON — fall through, show classification only
      }
      const message = structuredMessage
        ? `${classification} ${structuredMessage}`
        : classification
      // Throw an APIError-shaped error so upstream `instanceof APIError`
      // checks (claude.ts retry/logging paths) can read .status, .headers,
      // and .requestID instead of falling through to the plain-Error branch
      // and losing those fields.
      throw new APIError(
        response.status,
        { error: { ...fields, message } },
        message,
        // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
        new globalThis.Headers(response.headers),
      )
    }

    return response
  }

  private _convertNonStreamingResponse(
    data: {
      id?: string
      model?: string
      choices?: Array<{
        message?: {
          role?: string
          content?: string | null
          reasoning_content?: string | null
          reasoning?: string | null
          tool_calls?: Array<{
            id?: string
            extra_content?: GoogleExtraContent
            function: { name: string; arguments: string; extra_content?: GoogleExtraContent }
          }>
        }
        finish_reason?: string
      }>
      usage?: OpenAIStreamChunk['usage']
    },
    model: string,
  ): AnthropicLikeMessage {
    const choice = data.choices?.[0]
    const content: Array<Record<string, unknown>> = []

    if (choice?.message?.reasoning_content) {
      content.push({
        type: 'thinking',
        thinking: choice.message.reasoning_content,
        signature: this.reasoningSignature,
      })
    } else if (typeof choice?.message?.reasoning === 'string' && choice.message.reasoning) {
      content.push({
        type: 'thinking',
        thinking: choice.message.reasoning,
        signature: `${this.reasoningSignature}#display`,
      })
    }

    if (choice?.message?.content) {
      content.push({ type: 'text', text: choice.message.content })
    }

    if (choice?.message?.tool_calls) {
      for (const tc of choice.message.tool_calls) {
        let input: unknown
        try {
          input = JSON.parse(tc.function.arguments)
        } catch {
          input = { raw: tc.function.arguments }
        }
        const signature = this.useGeminiSignatures ? readGeminiToolSignature(tc) : undefined
        content.push({
          type: 'tool_use',
          id: tc.id ?? makeToolUseId(),
          name: tc.function.name,
          input,
          ...(signature && { geminiToolThoughtSignature: signature }),
        })
      }
    }

    const stopReason =
      choice?.finish_reason === 'tool_calls' ||
        (this.useGeminiSignatures && choice?.finish_reason === 'stop' && !!choice.message?.tool_calls?.length)
        ? 'tool_use'
        : choice?.finish_reason === 'length'
          ? 'max_tokens'
          : 'end_turn'

    return {
      id: data.id ?? makeMessageId(),
      type: 'message',
      role: 'assistant',
      content,
      model: data.model ?? model,
      stop_reason: stopReason,
      stop_sequence: null,
      usage: convertChunkUsage(data.usage ?? {})!,
    }
  }
}

export function createOpenAIShimClient(config: {
  apiKey?: string
  baseURL: string
  defaultHeaders: Record<string, string>
  timeoutMs: number
  fetchOverride?: typeof fetch
  responsesApi?: boolean
}) {
  const messages = new OpenAIShimMessages(config)
  return {
    messages,
    beta: { messages },
    models: {
      async *list() {
        return
      },
    },
  }
}
