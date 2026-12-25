// @ts-nocheck
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
} from '@anthropic-ai/sdk'
import type { BetaStopReason } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { AFK_MODE_BETA_HEADER } from 'src/constants/betas.js'
import type { SDKAssistantMessageError } from 'src/entrypoints/agentSdkTypes.js'
import type {
  AssistantMessage,
  ApiFailureCategory,
  Message,
  RejectedImages,
  UserMessage,
} from 'src/types/message.js'
import {
  getActiveApiKeyHelperFailure,
  getAnthropicApiKeyWithSource,
  getClaudeAIOAuthTokens,
  getOauthAccountInfo,
  isClaudeAISubscriber,
} from 'src/utils/auth.js'
import {
  createAssistantAPIErrorMessage,
  getImageSourceDigest,
  getPdfSourceDigest,
  NO_RESPONSE_REQUESTED,
} from 'src/utils/messages.js'
import {
  getCanonicalName,
  getDefaultMainLoopModelSetting,
  getDefaultSonnetModel,
  isNonCustomOpusModel,
} from 'src/utils/model/model.js'
import { getModelStrings } from 'src/utils/model/modelStrings.js'
import {
  getAPIProvider,
  isDirectFirstParty,
} from 'src/utils/model/providers.js'
import {
  getIsNonInteractiveSession,
  isLongContext1mCreditsBlocked,
  setLongContext1mCreditsBlocked,
} from '../../bootstrap/state.js'
import {
  API_PDF_MAX_PAGES,
  API_REQUEST_MAX_SIZE,
  PDF_TARGET_RAW_SIZE,
} from '../../constants/apiLimits.js'
import { PRODUCT_USAGE_URL } from '../../constants/links.js'
import { isBareMode, isEnvTruthy } from '../../utils/envUtils.js'
import { formatFileSize } from '../../utils/format.js'
import { ImageResizeError } from '../../utils/imageResizer.js'
import { ImageSizeError } from '../../utils/imageValidation.js'
import {
  type ClaudeAILimits,
  getRateLimitErrorMessage,
  type OverageDisabledReason,
} from '../claudeAiLimits.js'
import { extractConnectionErrorDetails, formatAPIError, hasExhaustedQuota } from './errorUtils.js'

export const API_ERROR_MESSAGE_PREFIX = 'API Error'
export const SCHEMA_ENFORCEMENT_FAILED = 'schema_enforcement_failed'

export class SchemaEnforcementFailedError extends Error {
  constructor() {
    super(
      'The model response did not match the required output schema; the partial response was discarded.',
    )
    this.name = 'SchemaEnforcementFailedError'
  }
}

export function createSchemaEnforcementFailedMessage(): AssistantMessage {
  return createAssistantAPIErrorMessage({
    content: `${API_ERROR_MESSAGE_PREFIX}: The model response did not match the required output schema. The partial response and its tool calls were discarded; retry the request.`,
    apiError: SCHEMA_ENFORCEMENT_FAILED,
    error: 'invalid_request',
  })
}

export function startsWithApiErrorPrefix(text: string): boolean {
  return (
    text.startsWith(API_ERROR_MESSAGE_PREFIX) ||
    text.startsWith(`Please run /login · ${API_ERROR_MESSAGE_PREFIX}`)
  )
}
export const PROMPT_TOO_LONG_ERROR_MESSAGE = 'Prompt is too long'
export const BODY_TOO_LARGE_MESSAGE = 'Request body too large (413). Reduce the request size or compact the conversation.'

// Both limits can be relieved by compaction, but only one is a token limit.
export function isRequestOverflowText(text: string | null | undefined): boolean {
  return text === BODY_TOO_LARGE_MESSAGE || !!text?.startsWith(PROMPT_TOO_LONG_ERROR_MESSAGE)
}

export function isPromptTooLongMessage(msg: AssistantMessage): boolean {
  if (!msg.isApiErrorMessage) {
    return false
  }
  const content = msg.message.content
  if (!Array.isArray(content)) {
    return false
  }
  return content.some(
    block => block.type === 'text' && isRequestOverflowText(block.text),
  )
}

/**
 * Parse actual/limit token counts from a raw prompt-too-long API error
 * message like "prompt is too long: 137500 tokens > 135000 maximum".
 * The raw string may be wrapped in SDK prefixes or JSON envelopes, or
 * have different casing (Vertex), so this is intentionally lenient.
 */
export function parsePromptTooLongTokenCounts(rawMessage: string): {
  actualTokens: number | undefined
  limitTokens: number | undefined
} {
  const match = rawMessage.match(
    /prompt is too long[^0-9]*(\d+)\s*tokens?\s*>\s*(\d+)/i,
  )
  if (match) {
    return {
      actualTokens: parseInt(match[1]!, 10),
      limitTokens: parseInt(match[2]!, 10),
    }
  }
  // OpenAI shape: "This model's maximum context length is 8192 tokens.
  // However, your messages resulted in 9000 tokens..."
  const openaiMatch = rawMessage.match(
    /maximum context length is (\d+)\s*tokens?[^0-9]+(\d+)\s*tokens?/i,
  )
  return {
    actualTokens: openaiMatch ? parseInt(openaiMatch[2]!, 10) : undefined,
    limitTokens: openaiMatch ? parseInt(openaiMatch[1]!, 10) : undefined,
  }
}

/**
 * Matches the Anthropic literal ("prompt is too long"), Bedrock's wording
 * ("input is too long for requested model"), a 413 that names the context
 * window, and the OpenAI Chat Completions context-overflow shapes ("maximum
 * context length is …", error code context_length_exceeded) so reactive
 * compact can fire on every backend.
 */
function isContextOverflowError(error: Error): boolean {
  const lower = error.message.toLowerCase()
  return (
    lower.includes('prompt is too long') ||
    lower.includes('input is too long for requested model') ||
    (error instanceof APIError &&
      error.status === 413 &&
      lower.includes('context window')) ||
    lower.includes('maximum context length') ||
    lower.includes('context_length_exceeded') ||
    // The SDK leaves the body's error code out of the message.
    error.error?.error?.code === 'context_length_exceeded'
  )
}

/**
 * Bedrock's bare overflow, "400 Input is too long.", as plain text (the SDK
 * may append " (path: …, type: …)") or a JSON body. Unlike "input is too long
 * for requested model" it does not say whether tokens or request bytes
 * overflowed, so the caller checks for media.
 */
function isBareInputTooLongError(error: Error): boolean {
  const body = error.message.trim().replace(/^400 /, '')
  if (
    body.includes('policy_blocked') ||
    error.error?.error?.code === 'policy_blocked'
  ) {
    return false
  }
  return body.startsWith('{')
    ? /"message":\s*"input is too long\.?"/i.test(body)
    : /^input is too long\.?(?: \(|$)/i.test(body)
}

function hasMediaBlocks(messages: (UserMessage | AssistantMessage)[]): boolean {
  const isMedia = (block: { type?: string }) =>
    block.type === 'image' || block.type === 'document'
  return messages.some(
    m =>
      m.type === 'user' &&
      Array.isArray(m.message.content) &&
      m.message.content.some(
        block =>
          isMedia(block) ||
          (block.type === 'tool_result' &&
            Array.isArray(block.content) &&
            block.content.some(isMedia)),
      ),
  )
}

// errorDetails prefix for a size rejection that removing media may fix.
const REQUEST_TOO_LARGE_DETAILS_PREFIX = 'request_too_large: '

/**
 * Returns how many tokens over the limit a prompt-too-long error reports,
 * or undefined if the message isn't PTL or its errorDetails are unparseable.
 * Reactive compact uses this gap to jump past multiple groups in one retry
 * instead of peeling one-at-a-time.
 */
export function getPromptTooLongTokenGap(
  msg: AssistantMessage,
): number | undefined {
  if (!isPromptTooLongMessage(msg) || !msg.errorDetails) {
    return undefined
  }
  const { actualTokens, limitTokens } = parsePromptTooLongTokenCounts(
    msg.errorDetails,
  )
  if (actualTokens === undefined || limitTokens === undefined) {
    return undefined
  }
  const gap = actualTokens - limitTokens
  return gap > 0 ? gap : undefined
}

/**
 * Is this raw API error text a media-size rejection that stripImagesFromMessages
 * can fix? Reactive compact's summarize retry uses this to decide whether to
 * strip and retry (media error) or bail (anything else).
 *
 * Patterns MUST stay in sync with the mapAssistantMessageFromError branches
 * that populate errorDetails (PDF pages, image size, many-image dimensions,
 * Bedrock's bare "Input is too long.") and the matching classifyAPIError
 * branches. errorDetails is only set after those branches matched, so API
 * wording drift degrades gracefully (errorDetails stays undefined, caller
 * short-circuits) rather than producing a false negative.
 */
export function isMediaSizeError(raw: string): boolean {
  return (
    raw.startsWith(REQUEST_TOO_LARGE_DETAILS_PREFIX) ||
    (raw.includes('image exceeds') && raw.includes('maximum')) ||
    (raw.includes('image dimensions exceed') && raw.includes('many-image')) ||
    /maximum of \d+ PDF pages/.test(raw)
  )
}

/**
 * Message-level predicate: is this assistant message a media-size rejection?
 * Parallel to isPromptTooLongMessage. Checks errorDetails (the raw API error
 * string the mapAssistantMessageFromError media branches populate) rather
 * than content text, since media errors have per-variant content strings.
 */
export function isMediaSizeErrorMessage(msg: AssistantMessage): boolean {
  return (
    msg.isApiErrorMessage === true &&
    msg.rejectedPdfSource === undefined &&
    msg.errorDetails !== undefined &&
    isMediaSizeError(msg.errorDetails)
  )
}
export const CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE = 'Credit balance is too low'
export const INVALID_API_KEY_ERROR_MESSAGE = 'Not logged in · Please run /login'
export const API_KEY_HELPER_FAILING_ERROR_MESSAGE =
  "Your apiKeyHelper script is failing · This usually means you need to re-authenticate with your provider · Run /status to see the script's error output"
export const INVALID_API_KEY_ERROR_MESSAGE_EXTERNAL =
  'Invalid API key · Fix external API key'
export const BARE_NO_CREDENTIAL_ERROR_MESSAGE =
  "Not logged in · Bare mode doesn't use the sign-in from /login. It reads ANTHROPIC_API_KEY or an apiKeyHelper from --settings: set one and restart"
export const ORG_DISABLED_ERROR_MESSAGE_ENV_KEY_WITH_OAUTH =
  'Your ANTHROPIC_API_KEY belongs to a disabled organization · Unset the environment variable to use your subscription instead'
export const ORG_DISABLED_ERROR_MESSAGE_ENV_KEY =
  'Your ANTHROPIC_API_KEY belongs to a disabled organization · Update or unset the environment variable'
export const TOKEN_REVOKED_ERROR_MESSAGE =
  'OAuth token revoked · Please run /login'
export const CCR_AUTH_ERROR_MESSAGE =
  'Authentication error · This may be a temporary network issue, please try again'
export const REPEATED_529_ERROR_MESSAGE = 'Repeated 529 Overloaded errors'
export const CUSTOM_OFF_SWITCH_MESSAGE =
  'Opus is experiencing high load, please use /model to switch to Sonnet'
export const API_TIMEOUT_ERROR_MESSAGE = 'Request timed out. Check your connection and proxy or gateway timeout settings.'
export const EMPTY_RESPONSE_MESSAGE = 'The API returned no visible response. Please retry your request.'
export function getPdfTooLargeErrorMessage(): string {
  const limits = `max ${API_PDF_MAX_PAGES} pages, ${formatFileSize(PDF_TARGET_RAW_SIZE)}`
  return getIsNonInteractiveSession()
    ? `PDF too large (${limits}). Try reading the file a different way (e.g., extract text with pdftotext).`
    : `PDF too large (${limits}). Double press esc to go back and try again, or use pdftotext to convert to text first.`
}
export function getPdfPasswordProtectedErrorMessage(): string {
  return getIsNonInteractiveSession()
    ? 'PDF is password protected. Try using a CLI tool to extract or convert the PDF.'
    : 'PDF is password protected. Please double press esc to edit your message and try again.'
}
export function getPdfInvalidErrorMessage(): string {
  return getIsNonInteractiveSession()
    ? 'The PDF file was not valid. Try converting it to text first (e.g., pdftotext).'
    : 'The PDF file was not valid. Double press esc to go back and try again with a different file.'
}
export function getImageTooLargeErrorMessage(): string {
  return getIsNonInteractiveSession()
    ? 'Image was too large. Try resizing the image or using a different approach.'
    : 'Image was too large. Double press esc to go back and try again with a smaller image.'
}
export function getRequestTooLargeErrorMessage(
  // The request-level cap is the API's 32MB total, not the 20MB per-PDF target
  limit: string | null = `max ${formatFileSize(API_REQUEST_MAX_SIZE)}`,
): string {
  const head = limit ? `Request too large (${limit}).` : 'Request too large.'
  return getIsNonInteractiveSession()
    ? `${head} Accumulated images and attachments in the conversation pushed the request over the limit. Remove older images or compact the conversation.`
    : `${head} Accumulated images and attachments in the conversation pushed the request over the limit. Run /compact, or double press esc to go back and remove attachments.`
}
/**
 * Fable / Mythos and Opus 5.6 require 30-day data retention and are
 * unavailable under zero data retention unless Anthropic expressly authorized
 * it. A ZDR org gets a 400 on *every* request to them, which reads like a
 * malformed payload unless you know to look at the org's retention setting.
 *
 * Kept as a substring match on the server's wording rather than a model check:
 * the requirement is a property of the org, and any model can become Covered.
 */
export function isDataRetentionRequiredError(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes('data retention') &&
    (lower.includes('must have') || lower.includes('enabled'))
  )
}

export function getDataRetentionErrorMessage(model: string): string {
  return `${model} requires 30-day data retention · Your organization or workspace has it disabled. Enable retention for a workspace, ask your Anthropic account team to authorize this model under zero data retention, or run /model to pick a different one.`
}

export const OAUTH_ORG_NOT_ALLOWED_ERROR_MESSAGE =
  'Your account does not have access to Noa Claude. Please run /login.'

export function getTokenRevokedErrorMessage(): string {
  return getIsNonInteractiveSession()
    ? 'OAuth token revoked. Sign in again with your provider.'
    : TOKEN_REVOKED_ERROR_MESSAGE
}

export function getOauthOrgNotAllowedErrorMessage(): string {
  return getIsNonInteractiveSession()
    ? 'Your organization does not have access to Claude. Please login again or contact your administrator.'
    : OAUTH_ORG_NOT_ALLOWED_ERROR_MESSAGE
}

/**
 * Check if we're in CCR (Noa Claude Remote) mode.
 * In CCR mode, auth is handled via JWTs provided by the infrastructure,
 * not via /login. Transient auth errors should suggest retrying, not logging in.
 */
function isCCRMode(): boolean {
  return isEnvTruthy(process.env.CLAUDE_CODE_REMOTE)
}

// Temp helper to log tool_use/tool_result mismatch errors
function logToolUseToolResultMismatch(
  toolUseId: string,
  messages: Message[],
  messagesForAPI: (UserMessage | AssistantMessage)[],
): void {
  try {
    // Find tool_use in normalized messages
    let normalizedIndex = -1
    for (let i = 0; i < messagesForAPI.length; i++) {
      const msg = messagesForAPI[i]
      if (!msg) continue
      const content = msg.message.content
      if (Array.isArray(content)) {
        for (const block of content) {
          if (
            block.type === 'tool_use' &&
            'id' in block &&
            block.id === toolUseId
          ) {
            normalizedIndex = i
            break
          }
        }
      }
      if (normalizedIndex !== -1) break
    }

    // Find tool_use in original messages
    let originalIndex = -1
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]
      if (!msg) continue
      if (msg.type === 'assistant' && 'message' in msg) {
        const content = msg.message.content
        if (Array.isArray(content)) {
          for (const block of content) {
            if (
              block.type === 'tool_use' &&
              'id' in block &&
              block.id === toolUseId
            ) {
              originalIndex = i
              break
            }
          }
        }
      }
      if (originalIndex !== -1) break
    }

    const normalizedSeq: string[] = []
    for (let i = normalizedIndex + 1; i < messagesForAPI.length; i++) {
      const msg = messagesForAPI[i]
      if (!msg) continue
      const content = msg.message.content
      if (Array.isArray(content)) {
        for (const block of content) {
          const role = msg.message.role
          if (block.type === 'tool_use' && 'id' in block) {
            normalizedSeq.push(`${role}:tool_use:${block.id}`)
          } else if (block.type === 'tool_result' && 'tool_use_id' in block) {
            normalizedSeq.push(`${role}:tool_result:${block.tool_use_id}`)
          } else if (block.type === 'text') {
            normalizedSeq.push(`${role}:text`)
          } else if (block.type === 'thinking') {
            normalizedSeq.push(`${role}:thinking`)
          } else if (block.type === 'image') {
            normalizedSeq.push(`${role}:image`)
          } else {
            normalizedSeq.push(`${role}:${block.type}`)
          }
        }
      } else if (typeof content === 'string') {
        normalizedSeq.push(`${msg.message.role}:string_content`)
      }
    }

    const preNormalizedSeq: string[] = []
    for (let i = originalIndex + 1; i < messages.length; i++) {
      const msg = messages[i]
      if (!msg) continue

      switch (msg.type) {
        case 'user':
        case 'assistant': {
          if ('message' in msg) {
            const content = msg.message.content
            if (Array.isArray(content)) {
              for (const block of content) {
                const role = msg.message.role
                if (block.type === 'tool_use' && 'id' in block) {
                  preNormalizedSeq.push(`${role}:tool_use:${block.id}`)
                } else if (
                  block.type === 'tool_result' &&
                  'tool_use_id' in block
                ) {
                  preNormalizedSeq.push(
                    `${role}:tool_result:${block.tool_use_id}`,
                  )
                } else if (block.type === 'text') {
                  preNormalizedSeq.push(`${role}:text`)
                } else if (block.type === 'thinking') {
                  preNormalizedSeq.push(`${role}:thinking`)
                } else if (block.type === 'image') {
                  preNormalizedSeq.push(`${role}:image`)
                } else {
                  preNormalizedSeq.push(`${role}:${block.type}`)
                }
              }
            } else if (typeof content === 'string') {
              preNormalizedSeq.push(`${msg.message.role}:string_content`)
            }
          }
          break
        }
        case 'attachment':
          if ('attachment' in msg) {
            preNormalizedSeq.push(`attachment:${msg.attachment.type}`)
          }
          break
        case 'system':
          if ('subtype' in msg) {
            preNormalizedSeq.push(`system:${msg.subtype}`)
          }
          break
        case 'progress':
          if (
            'progress' in msg &&
            msg.progress &&
            typeof msg.progress === 'object' &&
            'type' in msg.progress
          ) {
            preNormalizedSeq.push(`progress:${msg.progress.type ?? 'unknown'}`)
          } else {
            preNormalizedSeq.push('progress:unknown')
          }
          break
      }
    }

  } catch (_) {
    // Ignore errors in debug logging
  }
}

// The 429 bodies the API returns when an account is not entitled to a 1M
// context window. Matched on message text because there is no dedicated header.
function isLongContextCreditsError(message: string | undefined): boolean {
  if (!message) {
    return false
  }
  return (
    message.includes('Extra usage is required for long context') ||
    message.includes('Usage credits are required for long context')
  )
}

function isForbiddenAuthError(error: APIError): boolean {
  const body = error.error?.error ?? error.error
  return (
    [body?.type, body?.code, body?.details?.error_code].some(value =>
      ['authentication_error', 'invalid_api_key', 'invalid_token', 'expired_token', 'token_expired'].includes(value),
    ) ||
    /unauthorized|invalid[ _-]api[ _-]key|invalid[ _-]token|expired[ _-]token|token (?:has )?expired|OAuth token has been revoked|OAuth authentication is currently not allowed|x-api-key/i.test(error.message)
  )
}

// A model or endpoint that takes no images at all, in the wording of Anthropic
// and Bedrock, OpenAI, DeepSeek, OpenRouter, and vLLM-style servers.
const IMAGES_UNSUPPORTED = [
  /(?:does not|doesn't|do not|don't) (?:support|accept) (?:the )?(?:image_url|images?|vision|multimodal)\b(?! (?:generation|outputs?|formats?|types?|media|sizes?|dimensions?|edit\w*|larger|bigger|over|above|with|of|that|from))/i,
  /\bimages?(?: (?:inputs?|content|urls?))? (?:(?:is|are) )?not (?:supported|enabled)(?! (?:format|type))/i,
  /image_url is only supported by certain models/i,
  /unknown variant [`'"\\]*image(?:_url)?\b/i,
  /no endpoints found that support image input/i,
  /not support (?:input|content) type:? [`'"\\]*image(?:_url)?(?![\w/])(?! (?:formats?|sizes?|dimensions?))/i,
  /is not a (?:multimodal|vision) model/i,
  /only (?:supports?|accepts?) text[- ]inputs?\b/i,
  /at most 0 image/i,
]
// The wording above, but about one image or one place, not the whole model.
const NOT_ABOUT_MODEL = /\bthis image\b|\banimated\b|\bexceeds?\b|\btoo (?:large|big)\b|\bcorrupt|\bin (?:tool|system) (?:results?|messages?)\b/i
// One image whose bytes the provider could not read.
const IMAGE_DAMAGED = [
  /could not process image/i,
  /image cannot be empty/i,
  /image was specified using the \S+ media type, but/i,
  /image\.source\.base64[^"]*invalid base64/i,
  /does not represent a valid image/i,
  /you uploaded an unsupported image/i,
  /(?:cannot|failed to|could not|unable to) (?:identify|decode|parse|load) (?:the )?image/i,
  /\binvalid image data\b/i,
]

/** Which sent images a rejection covers, when leaving them out can fix it. */
function getRejectedImages(
  error: unknown,
  model: string,
  sent: readonly { role: string; content: unknown }[],
): RejectedImages | undefined {
  // OpenRouter reports a missing image endpoint as 404; strict gateways use 415 or 422.
  if (!(error instanceof APIError) || ![400, 404, 415, 422].includes(error.status ?? 0)) return undefined
  const digests = (messages: typeof sent) => messages.flatMap(({ content }) =>
    Array.isArray(content)
      ? content.flatMap(b => (b.type === 'tool_result' && Array.isArray(b.content) ? b.content : [b]))
      : [],
  ).flatMap(block => getImageSourceDigest(block) ?? [])
  const all = digests(sent)
  if (!all.length) return undefined
  const unsupported = IMAGES_UNSUPPORTED.some(pattern => pattern.test(error.message))
  if (unsupported && !NOT_ABOUT_MODEL.test(error.message)) return { model }
  if (!unsupported && !IMAGE_DAMAGED.some(pattern => pattern.test(error.message))) return undefined
  const path = /\bmessages\.(\d+)\.content\.(\d+)(?:\.tool_result)?(?:\.content\.(\d+))?/.exec(error.message)
  const block = path ? sent[Number(path[1])]?.content?.[Number(path[2])] : undefined
  const named = getImageSourceDigest(path?.[3] === undefined ? block : block?.content?.[Number(path[3])])
  if (named) return { sources: [named] }
  // Unnamed: images the model already answered about were fine.
  const added = digests(sent.slice(sent.findLastIndex(m => m.role === 'assistant') + 1))
  return { sources: [...new Set(added.length ? added : all)] }
}

export function getAssistantMessageFromError(
  error: unknown,
  model: string,
  options?: {
    messages?: Message[]
    messagesForAPI?: (UserMessage | AssistantMessage)[]
    sentMessages?: readonly { role: string; content: unknown }[]
  },
): AssistantMessage {
  const message = mapAssistantMessageFromError(error, model, options)
  let category: ApiFailureCategory = 'other'
  if (error instanceof APIConnectionError) category = 'transient'
  else if (error instanceof ImageSizeError || error instanceof ImageResizeError) category = 'context'
  else if (error instanceof APIError) {
    if (error.status === 403 && message.error === 'rate_limit') category = 'rate_limit'
    else if (error.status === 402 || error.message.includes('Your credit balance is too low') || isLongContextCreditsError(error.message)) category = 'credit'
    else if (isContextOverflowError(error) || isBareInputTooLongError(error) || error.status === 413) category = 'context'
    else if (error.status === 401 || (error.status === 403 && (isForbiddenAuthError(error) || isCCRMode()))) category = 'auth'
    else if (error.status === 404 || error.message.toLowerCase().includes('invalid model name')) category = 'model'
    else if (error.status === 429) category = 'rate_limit'
    else if (error.status !== undefined && error.status >= 500) category = 'transient'
  }
  if (category === 'other' && hasExhaustedQuota(error)) category = 'rate_limit'
  const rejectedImages = getRejectedImages(
    error,
    model,
    options?.sentMessages ?? options?.messagesForAPI?.map(m => m.message) ?? [],
  )
  const status = error instanceof APIError ? error.status : undefined
  return {
    ...message,
    apiFailureCategory: category,
    ...(status !== undefined && { failedRequest: { status, model } }),
    ...(rejectedImages && { rejectedImages }),
  }
}

function mapAssistantMessageFromError(
  error: unknown,
  model: string,
  options?: {
    messages?: Message[]
    messagesForAPI?: (UserMessage | AssistantMessage)[]
    sentMessages?: readonly { role: string; content: unknown }[]
  },
): AssistantMessage {
  // Check for SDK timeout errors
  if (
    error instanceof APIConnectionTimeoutError ||
    (error instanceof APIConnectionError &&
      error.message.toLowerCase().includes('timeout'))
  ) {
    return createAssistantAPIErrorMessage({
      content: API_TIMEOUT_ERROR_MESSAGE,
      error: 'server_error',
    })
  }

  // Check for image size/resize errors (thrown before API call during validation)
  // Use getImageTooLargeErrorMessage() to show "esc esc" hint for CLI users
  // but a generic message for SDK users (non-interactive mode)
  if (error instanceof ImageSizeError || error instanceof ImageResizeError) {
    return createAssistantAPIErrorMessage({
      content: getImageTooLargeErrorMessage(),
    })
  }

  // Check for emergency capacity off switch for Opus PAYG users
  if (
    error instanceof Error &&
    error.message.includes(CUSTOM_OFF_SWITCH_MESSAGE)
  ) {
    return createAssistantAPIErrorMessage({
      content: CUSTOM_OFF_SWITCH_MESSAGE,
      error: 'rate_limit',
    })
  }

  if (
    error instanceof APIError &&
    error.status === 429 &&
    isClaudeAISubscriber()
  ) {
    // A 429 specifically about long-context credits means the optimistic 1M
    // window is not actually available on this account. Latch it so
    // getContextWindowForModel clamps back to 200k for the rest of the
    // session, instead of retrying against a window we cannot fill.
    if (
      isLongContextCreditsError(error.message) &&
      !isLongContext1mCreditsBlocked()
    ) {
      setLongContext1mCreditsBlocked(true)
    }

    // Check if this is the new API with multiple rate limit headers
    const rateLimitType = error.headers?.get?.(
      'anthropic-ratelimit-unified-representative-claim',
    ) as 'five_hour' | 'seven_day' | 'seven_day_opus' | null

    const overageStatus = error.headers?.get?.(
      'anthropic-ratelimit-unified-overage-status',
    ) as 'allowed' | 'allowed_warning' | 'rejected' | null

    // If we have the new headers, use the new message generation
    if (rateLimitType || overageStatus) {
      // Build limits object from error headers to determine the appropriate message
      const limits: ClaudeAILimits = {
        status: 'rejected',
        unifiedRateLimitFallbackAvailable: false,
        isUsingOverage: false,
      }

      // Extract rate limit information from headers
      const resetHeader = error.headers?.get?.(
        'anthropic-ratelimit-unified-reset',
      )
      if (resetHeader) {
        limits.resetsAt = Number(resetHeader)
      }

      if (rateLimitType) {
        limits.rateLimitType = rateLimitType
      }

      if (overageStatus) {
        limits.overageStatus = overageStatus
      }

      const overageResetHeader = error.headers?.get?.(
        'anthropic-ratelimit-unified-overage-reset',
      )
      if (overageResetHeader) {
        limits.overageResetsAt = Number(overageResetHeader)
      }

      const overageDisabledReason = error.headers?.get?.(
        'anthropic-ratelimit-unified-overage-disabled-reason',
      ) as OverageDisabledReason | null
      if (overageDisabledReason) {
        limits.overageDisabledReason = overageDisabledReason
      }

      // Use the new message format for all new API rate limits
      const specificErrorMessage = getRateLimitErrorMessage(limits, model)
      if (specificErrorMessage) {
        return createAssistantAPIErrorMessage({
          content: specificErrorMessage,
          error: 'rate_limit',
        })
      }

      // If getRateLimitErrorMessage returned null, it means the fallback mechanism
      // will handle this silently (e.g., Opus -> Sonnet fallback for eligible users).
      // Return NO_RESPONSE_REQUESTED so no error is shown to the user, but the
      // message is still recorded in conversation history for Claude to see.
      return createAssistantAPIErrorMessage({
        content: NO_RESPONSE_REQUESTED,
        error: 'rate_limit',
      })
    }

    // No quota headers — this is NOT a quota limit. Surface what the API actually
    // said instead of a generic "Rate limit reached". Entitlement rejections
    // (e.g. 1M context without usage credits) and infra capacity 429s land here.
    if (isLongContextCreditsError(error.message)) {
      const hint = getIsNonInteractiveSession()
        ? `turn on usage credits at ${PRODUCT_USAGE_URL} (they take effect in a new session), or use --model to switch to standard context`
        : 'run /usage-credits to turn them on (they take effect after you restart Noa), or /model to switch to standard context'
      return createAssistantAPIErrorMessage({
        content: `${API_ERROR_MESSAGE_PREFIX}: Usage credits required for 1M context · ${hint}`,
        error: 'rate_limit',
      })
    }
    // SDK's APIError.makeMessage prepends "429 " and JSON-stringifies a body
    // without an error message — extract a message from anywhere inside it.
    const stripped = formatAPIError(error).replace(/^429\s+/, '')
    const innerMessage = stripped.match(/"message"\s*:\s*"([^"]*)"/)?.[1]
    const detail = innerMessage || stripped
    return createAssistantAPIErrorMessage({
      content: `${API_ERROR_MESSAGE_PREFIX}: Request rejected (429) · ${detail || 'this may be a temporary capacity or rate-limit issue'}`,
      error: 'rate_limit',
    })
  }

  // Handle prompt too long errors (Vertex returns 413, direct API returns 400,
  // OpenAI-compatible endpoints say "maximum context length is …")
  if (error instanceof Error && isContextOverflowError(error)) {
    // Content stays generic (UI matches on exact string). The raw error with
    // token counts goes into errorDetails — reactive compact's retry loop
    // parses the gap from there via getPromptTooLongTokenGap.
    return createAssistantAPIErrorMessage({
      content: PROMPT_TOO_LONG_ERROR_MESSAGE,
      error: 'invalid_request',
      errorDetails: error.message,
    })
  }

  // Bedrock's bare "Input is too long." also covers a request over the byte
  // cap, which images fill long before tokens run out: with media in (or
  // unknown), let reactive compact strip it; without, it is a token overflow.
  if (
    error instanceof Error &&
    (!(error instanceof APIError) || error.status === 400) &&
    isBareInputTooLongError(error)
  ) {
    if (options?.messagesForAPI && !hasMediaBlocks(options.messagesForAPI)) {
      return createAssistantAPIErrorMessage({
        content: PROMPT_TOO_LONG_ERROR_MESSAGE,
        error: 'invalid_request',
        errorDetails: error.message,
      })
    }
    return createAssistantAPIErrorMessage({
      content: getRequestTooLargeErrorMessage(null),
      error: 'invalid_request',
      errorDetails: `${REQUEST_TOO_LARGE_DETAILS_PREFIX}${error.message}`,
    })
  }

  if (error instanceof Error) {
    const pdfError = /maximum of \d+ PDF pages/.test(error.message)
      ? getPdfTooLargeErrorMessage()
      : error.message.includes('The PDF specified is password protected')
        ? getPdfPasswordProtectedErrorMessage()
        : error.message.includes('The PDF specified was not valid')
          ? getPdfInvalidErrorMessage()
          : undefined
    if (pdfError) {
      const sent = options?.sentMessages ?? options?.messagesForAPI?.map(m => m.message)
      const path = /\bmessages\.(\d+)\.content\.(\d+)(?:\.content\.(\d+))?/.exec(error.message)
      const blocks = path ? sent?.[Number(path[1])]?.content : undefined
      const block = Array.isArray(blocks) ? blocks[Number(path?.[2])] : undefined
      const target = path?.[3] === undefined ? block : block?.content?.[Number(path[3])]
      let rejectedPdfSource = getPdfSourceDigest(target)
      const ambiguous = !path && sent && pdfError !== getPdfTooLargeErrorMessage()
      if (ambiguous) {
        const lastReply = sent.findLastIndex(m => m.role === 'assistant')
        const docs = sent.slice(lastReply + 1).flatMap(({ content }) => Array.isArray(content)
          ? content.flatMap(b => b.type === 'tool_result' && Array.isArray(b.content) ? b.content : [b])
          : []).filter(b => b.type === 'document')
        if (docs.length === 1) rejectedPdfSource = getPdfSourceDigest(docs[0])
      }
      const content = ambiguous && !rejectedPdfSource
        ? `${pdfError} The provider did not identify which PDF was rejected. ${getIsNonInteractiveSession()
          ? 'Start a new session and retry with one PDF at a time.'
          : 'Rewind to before the batch (double press Esc), then read one PDF at a time.'}`
        : pdfError
      return {
        ...createAssistantAPIErrorMessage({ content, error: 'invalid_request', errorDetails: error.message }),
        rejectedPdfSource,
      }
    }
  }

  // Check for image size errors (e.g., "image exceeds 5 MB maximum: 5316852 bytes > 5242880 bytes")
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes('image exceeds') &&
    error.message.includes('maximum')
  ) {
    return createAssistantAPIErrorMessage({
      content: getImageTooLargeErrorMessage(),
      errorDetails: error.message,
    })
  }

  // Check for many-image dimension errors (API enforces stricter 2000px limit for many-image requests)
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes('image dimensions exceed') &&
    error.message.includes('many-image')
  ) {
    return createAssistantAPIErrorMessage({
      content: getIsNonInteractiveSession()
        ? 'An image in the conversation exceeds the dimension limit for many-image requests (2000px). Start a new session with fewer images.'
        : 'An image in the conversation exceeds the dimension limit for many-image requests (2000px). Run /compact to remove old images from context, or start a new session.',
      error: 'invalid_request',
      errorDetails: error.message,
    })
  }

  // Server rejected the afk-mode beta header (plan does not include auto
  // mode). AFK_MODE_BETA_HEADER is '' in non-AUTO_MODE builds,
  // so the truthy guard keeps this inert there.
  if (
    AFK_MODE_BETA_HEADER &&
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes(AFK_MODE_BETA_HEADER) &&
    error.message.includes('anthropic-beta')
  ) {
    return createAssistantAPIErrorMessage({
      content: 'Auto mode is unavailable for your plan',
      error: 'invalid_request',
    })
  }

  // Covered Model on a zero-data-retention org — every request 400s, and the
  // raw message says nothing about which knob to turn. Checked before the
  // generic 400 handlers so it doesn't fall through to "report this to us".
  if (
    error instanceof APIError &&
    error.status === 400 &&
    isDataRetentionRequiredError(error.message)
  ) {
    return createAssistantAPIErrorMessage({
      content: getDataRetentionErrorMessage(model),
      error: 'invalid_request',
    })
  }

  if (error instanceof APIError && error.status === 413) {
    const sent = options?.sentMessages ?? options?.messagesForAPI?.map(m => m.message)
    const mediaLimit = getAPIProvider() === 'vertex' ? 30 * 1024 * 1024 : API_REQUEST_MAX_SIZE
    let mediaBytes = 0
    for (const { content } of sent ?? []) {
      if (!Array.isArray(content)) continue
      for (const block of content) {
        const items = block.type === 'tool_result' && Array.isArray(block.content) ? block.content : [block]
        for (const item of items) {
          if (item.type === 'image' || item.type === 'document') {
            mediaBytes += Buffer.byteLength(JSON.stringify(item), 'utf8')
          }
        }
      }
      if (mediaBytes >= mediaLimit) break
    }
    const mediaAloneOverLimit = mediaBytes >= mediaLimit
    return createAssistantAPIErrorMessage({
      content: mediaAloneOverLimit ? getRequestTooLargeErrorMessage(null) : BODY_TOO_LARGE_MESSAGE,
      error: 'invalid_request',
      errorDetails: mediaAloneOverLimit ? `${REQUEST_TOO_LARGE_DETAILS_PREFIX}${error.message}` : error.message,
    })
  }

  // Check for tool_use/tool_result concurrency error
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes(
      '`tool_use` ids were found without `tool_result` blocks immediately after',
    )
  ) {
    // Log to Statsig if we have the message context
    if (options?.messages && options?.messagesForAPI) {
      const toolUseIdMatch = error.message.match(/toolu_[a-zA-Z0-9]+/)
      const toolUseId = toolUseIdMatch ? toolUseIdMatch[0] : null
      if (toolUseId) {
        logToolUseToolResultMismatch(
          toolUseId,
          options.messages,
          options.messagesForAPI,
        )
      }
    }

    const baseMessage = 'API Error: 400 due to tool use concurrency issues.'
      const rewindInstruction = getIsNonInteractiveSession()
        ? ''
        : ' Run /rewind to recover the conversation.'
      return createAssistantAPIErrorMessage({
        content: baseMessage + rewindInstruction,
        error: 'invalid_request',
      })
  }

  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes('unexpected `tool_use_id` found in `tool_result`')
  ) {
  }

  // Duplicate tool_use IDs (CC-1212). ensureToolResultPairing strips these
  // before send, so hitting this means a new corruption path slipped through.
  // Log for root-causing, and give users a recovery path instead of deadlock.
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes('`tool_use` ids must be unique')
  ) {
    const rewindInstruction = getIsNonInteractiveSession()
      ? ''
      : ' Run /rewind to recover the conversation.'
    return createAssistantAPIErrorMessage({
      content: `API Error: 400 duplicate tool_use ID in conversation history.${rewindInstruction}`,
      error: 'invalid_request',
      errorDetails: error.message,
    })
  }

  // Check for invalid model name error for subscription users trying to use Opus
  if (
    isClaudeAISubscriber() &&
    error instanceof APIError &&
    error.status === 400 &&
    error.message.toLowerCase().includes('invalid model name') &&
    (isNonCustomOpusModel(model) || model === 'opus')
  ) {
    const hint = getIsNonInteractiveSession()
      ? `check your plan and extra usage settings at ${PRODUCT_USAGE_URL}, then run --model to switch models if needed`
      : 'check your plan and /usage-credits settings, or run /model to switch models'
    return createAssistantAPIErrorMessage({
      content:
        `Claude Opus is not currently available for this account. ${hint}. If your plan changed recently, run /logout and /login.`,
      error: 'invalid_request',
    })
  }

  // Check for invalid model name error for Ant users. Claude Code may be
  // defaulting to a custom internal-only model for Ants, and there might be
  // Ants using new or unknown org IDs that haven't been gated in.

  if (
    error instanceof Error &&
    error.message.includes('Your credit balance is too low')
  ) {
    return createAssistantAPIErrorMessage({
      content: CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE,
      error: 'billing_error',
    })
  }
  // "Organization has been disabled" — commonly a stale ANTHROPIC_API_KEY
  // from a previous employer/project overriding subscription auth. Only handle
  // the env-var case; apiKeyHelper and /login-managed keys mean the active
  // auth's org is genuinely disabled with no dormant fallback to point at.
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.toLowerCase().includes('organization has been disabled')
  ) {
    const { source } = getAnthropicApiKeyWithSource()
    // getAnthropicApiKeyWithSource conflates the env var with FD-passed keys
    // under the same source value, and in CCR mode OAuth stays active despite
    // the env var. The three guards ensure we only blame the env var when it's
    // actually set and actually on the wire.
    if (
      source === 'ANTHROPIC_API_KEY' &&
      process.env.ANTHROPIC_API_KEY &&
      !isClaudeAISubscriber()
    ) {
      const hasStoredOAuth = getClaudeAIOAuthTokens()?.accessToken != null
      // Not 'authentication_failed' — that triggers VS Code's showLogin(), but
      // login can't fix this (approved env var keeps overriding OAuth). The fix
      // is configuration-based (unset the var), so invalid_request is correct.
      return createAssistantAPIErrorMessage({
        error: 'invalid_request',
        content: hasStoredOAuth
          ? ORG_DISABLED_ERROR_MESSAGE_ENV_KEY_WITH_OAUTH
          : ORG_DISABLED_ERROR_MESSAGE_ENV_KEY,
      })
    }
  }

  // A failing apiKeyHelper sends the ' ' sentinel, so the API's 401 says
  // nothing about the real cause. Point at /status, which shows the script's
  // captured error, instead of a misleading "invalid key" or "/login".
  if (
    error instanceof APIError &&
    (error.status === 401 || error.status === 403) &&
    getAPIProvider() === 'firstParty'
  ) {
    const helperFailure = getActiveApiKeyHelperFailure()
    if (helperFailure) {
      return createAssistantAPIErrorMessage({
        error: 'invalid_request',
        // --print has no /status, so inline the captured script error there.
        content: getIsNonInteractiveSession()
          ? `Your apiKeyHelper script is failing · Last run ${helperFailure}`
          : API_KEY_HELPER_FAILING_ERROR_MESSAGE,
      })
    }
  }

  if (
    error instanceof Error &&
    error.message.toLowerCase().includes('x-api-key')
  ) {
    // In CCR mode, auth is via JWTs - this is likely a transient network issue
    if (isCCRMode()) {
      return createAssistantAPIErrorMessage({
        error: 'authentication_failed',
        content: CCR_AUTH_ERROR_MESSAGE,
      })
    }

    // Third-party: a provider 401 mentioning "x-api-key" means the provider's
    // key failed — /login can't fix it, and 'authentication_failed' would
    // trigger the VS Code showLogin() prompt. Same gate as the generic
    // 401/403 branch below.
    if (!isDirectFirstParty()) {
      return createAssistantAPIErrorMessage({
        error: 'invalid_request',
        content: `Failed to authenticate. ${API_ERROR_MESSAGE_PREFIX}: ${formatAPIError(error)}`,
      })
    }

    // Check if the API key is from an external source
    const { source } = getAnthropicApiKeyWithSource()
    const isExternalSource =
      source === 'ANTHROPIC_API_KEY' || source === 'apiKeyHelper'

    return createAssistantAPIErrorMessage({
      error: 'authentication_failed',
      content: isExternalSource
        ? INVALID_API_KEY_ERROR_MESSAGE_EXTERNAL
        : isBareMode() && source === 'none'
          ? BARE_NO_CREDENTIAL_ERROR_MESSAGE
          : INVALID_API_KEY_ERROR_MESSAGE,
    })
  }

  // Check for OAuth token revocation error
  if (
    error instanceof APIError &&
    error.status === 403 &&
    error.message.includes('OAuth token has been revoked')
  ) {
    return createAssistantAPIErrorMessage({
      error: 'authentication_failed',
      content: getTokenRevokedErrorMessage(),
    })
  }

  // Check for OAuth organization not allowed error
  if (
    error instanceof APIError &&
    (error.status === 401 || error.status === 403) &&
    error.message.includes(
      'OAuth authentication is currently not allowed for this organization',
    )
  ) {
    return createAssistantAPIErrorMessage({
      error: 'authentication_failed',
      content: getOauthOrgNotAllowedErrorMessage(),
    })
  }

  if (error instanceof APIError && error.status === 403) {
    if (error.message.includes("You've reached your weekly (7-day) usage limit")) {
      return createAssistantAPIErrorMessage({ error: 'rate_limit', content: `Usage limit reached. ${API_ERROR_MESSAGE_PREFIX}: ${formatAPIError(error)}` })
    }
    if (!isCCRMode() && !isForbiddenAuthError(error)) {
      return createAssistantAPIErrorMessage({
        error: 'invalid_request',
        content: `${API_ERROR_MESSAGE_PREFIX}: ${formatAPIError(error)} · Access denied. Check model permissions and organization policy.`,
      })
    }
  }
  if (
    error instanceof APIError &&
    (error.status === 401 || error.status === 403)
  ) {
    // In CCR mode, auth is via JWTs - this is likely a transient network issue
    if (isCCRMode()) {
      return createAssistantAPIErrorMessage({
        error: 'authentication_failed',
        content: CCR_AUTH_ERROR_MESSAGE,
      })
    }

    // /login only fixes first-party OAuth — on third-party providers the key
    // itself failed. 'authentication_failed' triggers the VS Code extension's
    // Anthropic showLogin() prompt, which cannot fix a third-party key, so
    // those failures report as 'invalid_request' instead.
    const thirdParty = !isDirectFirstParty()
    return createAssistantAPIErrorMessage({
      error: thirdParty ? 'invalid_request' : 'authentication_failed',
      content:
        getIsNonInteractiveSession() || thirdParty || isBareMode()
          ? `Failed to authenticate. ${API_ERROR_MESSAGE_PREFIX}: ${formatAPIError(error)}`
          : `Please run /login · ${API_ERROR_MESSAGE_PREFIX}: ${formatAPIError(error)}`,
    })
  }

  // Bedrock errors like "403 You don't have access to the model with the specified model ID."
  // don't contain the actual model ID
  if (
    isEnvTruthy(process.env.CLAUDE_CODE_USE_BEDROCK) &&
    error instanceof Error &&
    error.message.toLowerCase().includes('model id')
  ) {
    const switchCmd = getIsNonInteractiveSession() ? '--model' : '/model'
    const fallbackSuggestion = get3PModelFallbackSuggestion(model)
    return createAssistantAPIErrorMessage({
      content: fallbackSuggestion
        ? `${API_ERROR_MESSAGE_PREFIX} (${model}): ${error.message}. Try ${switchCmd} to switch to ${fallbackSuggestion}.`
        : `${API_ERROR_MESSAGE_PREFIX} (${model}): ${error.message}. Run ${switchCmd} to pick a different model.`,
      error: 'invalid_request',
    })
  }

  // 404 Not Found — usually means the selected model doesn't exist or isn't
  // available. Guide the user to /model so they can pick a valid one.
  // For 3P users, suggest a specific fallback model they can try.
  if (error instanceof APIError && error.status === 404) {
    const switchCmd = getIsNonInteractiveSession() ? '--model' : '/model'
    const fallbackSuggestion = get3PModelFallbackSuggestion(model)
    return createAssistantAPIErrorMessage({
      content: fallbackSuggestion
        ? `The model ${model} is not available on your ${getAPIProvider()} deployment. Try ${switchCmd} to switch to ${fallbackSuggestion}, or ask your admin to enable this model.`
        : `There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run ${switchCmd} to pick a different model.`,
      error: 'invalid_request',
    })
  }

  // Connection errors (non-timeout) — use formatAPIError for detailed messages
  if (error instanceof APIConnectionError) {
    const code = extractConnectionErrorDetails(error)?.code
    const hint = code === 'ECONNREFUSED' || code === 'ConnectionRefused'
      ? ' · Connection refused. Check the API endpoint, proxy and firewall settings.'
      : code === 'ECONNRESET'
        ? ' · Connection dropped. Check the network and any proxy or gateway.'
        : ''
    return createAssistantAPIErrorMessage({
      content: `${API_ERROR_MESSAGE_PREFIX}: ${formatAPIError(error)}${hint}`,
      error: 'server_error',
    })
  }

  if (error instanceof APIError && error.status >= 500) {
    return createAssistantAPIErrorMessage({
      content: `${API_ERROR_MESSAGE_PREFIX}: ${formatAPIError(error)} · Server error. If it persists, check the provider or gateway.`,
      error: 'server_error',
    })
  }

  if (error instanceof Error) {
    return createAssistantAPIErrorMessage({
      content: `${API_ERROR_MESSAGE_PREFIX}: ${error instanceof APIError ? formatAPIError(error) : error.message}`,
      error: 'unknown',
    })
  }
  return createAssistantAPIErrorMessage({
    content: API_ERROR_MESSAGE_PREFIX,
    error: 'unknown',
  })
}

/**
 * For 3P users, suggest a fallback model when the selected model is unavailable.
 * Returns a model name suggestion, or undefined if no suggestion is applicable.
 */
function get3PModelFallbackSuggestion(model: string): string | undefined {
  const provider = getAPIProvider()
  if (provider === 'firstParty' || provider === 'openaiCompatible') {
    return undefined
  }
  // @[MODEL LAUNCH]: Add a fallback suggestion chain for the new model → previous version for 3P
  const m = model.toLowerCase()
  // If the failing model looks like a Fable 5.2 variant, suggest Fable 5.1
  if (m.includes('fable-5-2') || m.includes('fable_5_2')) {
    return getModelStrings().fable51
  }
  // If the failing model looks like a Fable 5.1 variant, suggest Fable 5
  if (m.includes('fable-5-1') || m.includes('fable_5_1')) {
    return getModelStrings().fable5
  }
  // If the failing model looks like a Fable 5 variant, suggest Opus 5.5
  if (m.includes('fable-5') || m.includes('fable_5')) {
    // Upstream's fallback_3p for Fable 5 is Opus 5.5, and when a
    // fable model falls back onto the opus family it prefers an explicitly
    // pinned ANTHROPIC_DEFAULT_OPUS_MODEL over the catalog value.
    return process.env.ANTHROPIC_DEFAULT_OPUS_MODEL || getModelStrings().opus55
  }
  // If the failing model looks like a Haiku 5.5 variant, suggest Haiku 4.5.
  if (m.includes('haiku-5-5') || m.includes('haiku_5_5')) {
    return getModelStrings().haiku45
  }
  // If the failing model looks like a Sonnet 5.6 variant, suggest Sonnet 5.5.
  if (m.includes('sonnet-5-6') || m.includes('sonnet_5_6')) {
    return getModelStrings().sonnet55
  }
  // If the failing model looks like a Sonnet 5.5 variant, suggest Sonnet 5
  // (upstream's fallback_3p). Must precede the Sonnet 5 check, a prefix of it.
  if (m.includes('sonnet-5-5') || m.includes('sonnet_5_5')) {
    return getModelStrings().sonnet5
  }
  // If the failing model looks like a Sonnet 5 variant, suggest Sonnet 4.6
  if (m.includes('sonnet-5') || m.includes('sonnet_5')) {
    return getModelStrings().sonnet46
  }
  // If the failing model looks like an Opus 5.6 variant, suggest Opus 5.5.
  if (m.includes('opus-5-6') || m.includes('opus_5_6')) {
    return getModelStrings().opus55
  }
  // If the failing model looks like an Opus 5.5 variant, suggest Opus 5
  // (upstream's fallback_3p). Must precede the Opus 5 check, a prefix of it.
  if (m.includes('opus-5-5') || m.includes('opus_5_5')) {
    return getModelStrings().opus5
  }
  // If the failing model looks like an Opus 5 variant, suggest Opus 4.8
  if (m.includes('opus-5') || m.includes('opus_5')) {
    return getModelStrings().opus48
  }
  // If the failing model looks like an Opus 4.8 variant, suggest Opus 4.7
  if (m.includes('opus-4-8') || m.includes('opus_4_8')) {
    return getModelStrings().opus47
  }
  // If the failing model looks like an Opus 4.7 variant, suggest Opus 4.6
  if (m.includes('opus-4-7') || m.includes('opus_4_7')) {
    return getModelStrings().opus46
  }
  // If the failing model looks like an Opus 4.6 variant, suggest Opus 4.5
  if (m.includes('opus-4-6') || m.includes('opus_4_6')) {
    return getModelStrings().opus45
  }
  // If the failing model looks like an Opus 4.5 variant, suggest Opus 4.1
  if (m.includes('opus-4-5') || m.includes('opus_4_5')) {
    return getModelStrings().opus41
  }
  // If the failing model looks like a Sonnet 4.6 variant, suggest Sonnet 4.5
  if (m.includes('sonnet-4-6') || m.includes('sonnet_4_6')) {
    return getModelStrings().sonnet45
  }
  // If the failing model looks like a Sonnet 4.5 variant, suggest Sonnet 4
  if (m.includes('sonnet-4-5') || m.includes('sonnet_4_5')) {
    return getModelStrings().sonnet40
  }
  return undefined
}

/**
 * Classifies an API error into a specific error type for analytics tracking.
 * Returns a standardized error type string suitable for Datadog tagging.
 */
export function classifyAPIError(error: unknown): string {
  // Aborted requests
  if (error instanceof Error && error.message === 'Request was aborted.') {
    return 'aborted'
  }

  // Timeout errors
  if (
    error instanceof APIConnectionTimeoutError ||
    (error instanceof APIConnectionError &&
      error.message.toLowerCase().includes('timeout'))
  ) {
    return 'api_timeout'
  }

  // Check for repeated 529 errors
  if (
    error instanceof Error &&
    error.message.includes(REPEATED_529_ERROR_MESSAGE)
  ) {
    return 'repeated_529'
  }

  // Check for emergency capacity off switch
  if (
    error instanceof Error &&
    error.message.includes(CUSTOM_OFF_SWITCH_MESSAGE)
  ) {
    return 'capacity_off_switch'
  }

  // Rate limiting
  if (error instanceof APIError && error.status === 429) {
    return 'rate_limit'
  }

  // Server overload (529)
  if (
    error instanceof APIError &&
    (error.status === 529 || error.type === 'overloaded_error')
  ) {
    return 'server_overload'
  }

  // Prompt/content size errors
  if (
    error instanceof Error &&
    error.message
      .toLowerCase()
      .includes(PROMPT_TOO_LONG_ERROR_MESSAGE.toLowerCase())
  ) {
    return 'prompt_too_long'
  }

  // PDF errors
  if (
    error instanceof Error &&
    /maximum of \d+ PDF pages/.test(error.message)
  ) {
    return 'pdf_too_large'
  }

  if (
    error instanceof Error &&
    error.message.includes('The PDF specified is password protected')
  ) {
    return 'pdf_password_protected'
  }

  // Image size errors
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes('image exceeds') &&
    error.message.includes('maximum')
  ) {
    return 'image_too_large'
  }

  // Many-image dimension errors
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes('image dimensions exceed') &&
    error.message.includes('many-image')
  ) {
    return 'image_too_large'
  }

  // Tool use errors (400)
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes(
      '`tool_use` ids were found without `tool_result` blocks immediately after',
    )
  ) {
    return 'tool_use_mismatch'
  }

  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes('unexpected `tool_use_id` found in `tool_result`')
  ) {
    return 'unexpected_tool_result'
  }

  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.includes('`tool_use` ids must be unique')
  ) {
    return 'duplicate_tool_use_id'
  }

  // Invalid model errors (400)
  if (
    error instanceof APIError &&
    error.status === 400 &&
    error.message.toLowerCase().includes('invalid model name')
  ) {
    return 'invalid_model'
  }

  // Covered Model requested from a zero-data-retention org (400)
  if (
    error instanceof APIError &&
    error.status === 400 &&
    isDataRetentionRequiredError(error.message)
  ) {
    return 'data_retention_required'
  }

  // Credit/billing errors
  if (
    error instanceof Error &&
    error.message
      .toLowerCase()
      .includes(CREDIT_BALANCE_TOO_LOW_ERROR_MESSAGE.toLowerCase())
  ) {
    return 'credit_balance_low'
  }

  // Authentication errors
  if (
    error instanceof Error &&
    error.message.toLowerCase().includes('x-api-key')
  ) {
    return 'invalid_api_key'
  }

  if (
    error instanceof APIError &&
    error.status === 403 &&
    error.message.includes('OAuth token has been revoked')
  ) {
    return 'token_revoked'
  }

  if (
    error instanceof APIError &&
    (error.status === 401 || error.status === 403) &&
    error.message.includes(
      'OAuth authentication is currently not allowed for this organization',
    )
  ) {
    return 'oauth_org_not_allowed'
  }

  if (error instanceof APIError && error.status === 403) {
    if (error.message.includes("You've reached your weekly (7-day) usage limit")) return 'rate_limit'
    if (!isForbiddenAuthError(error) && !isCCRMode()) return 'permission_error'
  }
  if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
    return 'auth_error'
  }

  // Bedrock-specific errors
  if (
    isEnvTruthy(process.env.CLAUDE_CODE_USE_BEDROCK) &&
    error instanceof Error &&
    error.message.toLowerCase().includes('model id')
  ) {
    return 'bedrock_model_access'
  }

  // Status code based fallbacks
  if (error instanceof APIError) {
    const status = error.status
    if (status >= 500) return 'server_error'
    if (status >= 400) return 'client_error'
  }

  // Connection errors - check for SSL/TLS issues first
  if (error instanceof APIConnectionError) {
    const connectionDetails = extractConnectionErrorDetails(error)
    if (connectionDetails?.isSSLError) {
      return 'ssl_cert_error'
    }
    return 'connection_error'
  }

  return 'unknown'
}

export function categorizeRetryableAPIError(
  error: APIError,
): SDKAssistantMessageError {
  if (error.status === 529 || error.type === 'overloaded_error') {
    return 'rate_limit'
  }
  if (error.status === 429) {
    return 'rate_limit'
  }
  if (error.status === 401 || error.status === 403) {
    return 'authentication_failed'
  }
  if (error.status !== undefined && error.status >= 408) {
    return 'server_error'
  }
  return 'unknown'
}

/**
 * Upstream's armed refusal-fallback target: the model a safeguard refusal is
 * re-served on. Verified against the upstream binary: the constant `claude-opus-4-8`,
 * resolved through ANTHROPIC_DEFAULT_OPUS_MODEL when the
 * catalog is unavailable — the same pinned-opus preference the other fallback
 * suggestions in this file use.
 *
 * Upstream additionally routes by refusal category (`bio` to Opus 5, `cyber` to
 * Opus 4.8, anything else to the constant). That refinement is deliberately not
 * ported: the category lives in `stop_details`, which is informational, may be
 * null on a genuine refusal, and is untyped in the SDK Noa pins — and the
 * category-independent target is Opus 4.8 either way, so reading it would only
 * change the `bio` case.
 */
function getRefusalFallbackModel(model: string): string {
  if (getCanonicalName(model) === 'claude-opus-5-6') {
    return getModelStrings().opus55
  }
  // Sonnet 5.6's permitted fallback targets are Sonnet 5.5 and Sonnet 5; name
  // 5.5 because Sonnet 5 does not accept mid-conversation system messages.
  if (getCanonicalName(model) === 'claude-sonnet-5-6') {
    return getModelStrings().sonnet55
  }
  // Sonnet 5.5's own fallback map (cyber and frontier_llm both go to
  // claude-sonnet-5) stays inside the Sonnet family rather than jumping to Opus.
  if (getCanonicalName(model) === 'claude-sonnet-5-5') {
    return getModelStrings().sonnet5
  }
  return process.env.ANTHROPIC_DEFAULT_OPUS_MODEL || getModelStrings().opus48
}

/**
 * Whether upstream arms a refusal fallback for the refusing model.
 *
 * Ported from upstream's guard, in its order: Mythos models return early with no
 * fallback at all, then the model must carry the `refusal_fallback` capability
 * or be a `claude-fable-*`. Everything else — every Sonnet, Haiku, and Opus
 * through 4.8 — keeps the plain refusal error with no model suggestion, because
 * upstream has no better model to send those to.
 */
function hasArmedRefusalFallback(model: string): boolean {
  const canonical = getCanonicalName(model)
  if (canonical.startsWith('claude-mythos-')) return false
  return (
    canonical.startsWith('claude-fable-') ||
    canonical === 'claude-opus-5' ||
    canonical === 'claude-opus-5-5' ||
    canonical === 'claude-opus-5-6' ||
    canonical === 'claude-sonnet-5-6' ||
    canonical === 'claude-sonnet-5-5'
  )
}

export function getErrorMessageIfRefusal(
  stopReason: BetaStopReason | null,
  model: string,
): AssistantMessage | undefined {
  if (stopReason !== 'refusal') {
    return
  }


  const provider = getAPIProvider()
  const isAnthropicDirect =
    provider === 'firstParty' && isDirectFirstParty()
  const policyClause = isAnthropicDirect
    ? 'Noa Claude is unable to respond to this request, which appears to violate our Usage Policy (https://www.anthropic.com/legal/aup).'
    : 'The model provider declined to respond to this request.'
  const baseMessage = getIsNonInteractiveSession()
    ? `${API_ERROR_MESSAGE_PREFIX}: ${policyClause} Try rephrasing the request or attempting a different approach.`
    : `${API_ERROR_MESSAGE_PREFIX}: ${policyClause} Please double press esc to edit your last message or start a new session for Noa Claude to assist with a different task.`

  const canRecommendClaudeModel =
    provider !== 'openaiCompatible' &&
    (provider !== 'firstParty' ||
      isDirectFirstParty() ||
      process.env.ANTHROPIC_DEFAULT_SONNET_MODEL !== undefined)
  // Models with an armed fallback upstream get that fallback suggested; the
  // rest keep the Sonnet suggestion, which is what Noa sent for every refusal
  // before the Fable/Opus 5 safeguards existed. Sending a Fable 5.1 refusal to
  // Sonnet drops two model tiers to escape a classifier that Opus 4.8 does not
  // run, which is not the trade upstream makes.
  const suggestedModel = !canRecommendClaudeModel
    ? undefined
    : hasArmedRefusalFallback(model)
      ? getRefusalFallbackModel(model)
      : getDefaultSonnetModel()
  const modelSuggestion =
    suggestedModel && model !== suggestedModel
      ? ` If you are seeing this refusal repeatedly, try running /model ${suggestedModel} to switch models.`
      : ''

  return createAssistantAPIErrorMessage({
    content: baseMessage + modelSuggestion,
    // Lets the query loop withhold this while its one retry is available.
    apiError: 'refusal',
    error: 'invalid_request',
  })
}
