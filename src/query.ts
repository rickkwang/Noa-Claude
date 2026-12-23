// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { getAPIProvider, isFirstPartyAnthropicBaseUrl } from './utils/model/providers.js'
import type {
  ToolResultBlockParam,
  ToolUseBlock,
} from '@anthropic-ai/sdk/resources/index.mjs'
import type { BetaContentBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { ConnectorTextBlock } from './types/connectorText.js'
import type { CanUseToolFn } from './hooks/useCanUseTool.js'
import { FallbackTriggeredError } from './services/api/withRetry.js'
import {
  AUTOCOMPACT_THRASHING_MESSAGE,
  calculateTokenWarningState,
  compactFreedRoom,
  countConsecutiveRapidRefills,
  isAutoCompactEnabled,
  isBackgroundForkQuerySource,
  rapidRefillLimit,
  updateLowerAutoWindow,
} from './services/compact/autoCompact.js'
import { buildPostCompactMessages } from './services/compact/compact.js'
import { CONTEXT_MANAGEMENT_BETA_HEADER } from './constants/betas.js'
import {
  getModelBetas,
  requestCanEndWithSchemaFailure,
} from './utils/betas.js'
import { CLEARED_RESULTS_ANTI_REDO_NOTICE } from './services/compact/microCompact.js'
import { RESTATE_SUMMARY_NUDGE } from './services/compact/prompt.js'
import {
  hasClearedResultsNoticeSinceLastAssistant,
  IDLE_RESUMED_CLEARED_RESULTS_NOTICE,
  shouldInjectIdleClearedNotice,
} from './services/compact/apiMicrocompact.js'
import * as reactiveCompact from './services/compact/reactiveCompact.js'
import { type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from 'src/services/analytics/metadata.js'
import { ImageSizeError } from './utils/imageValidation.js'
import { ImageResizeError } from './utils/imageResizer.js'
import { findToolByName, type ToolUseContext } from './Tool.js'
import { asSystemPrompt, type SystemPrompt } from './utils/systemPromptType.js'
import type {
  AssistantMessage,
  AttachmentMessage,
  Message,
  RequestStartEvent,
  StreamEvent,
  ToolUseSummaryMessage,
  UserMessage,
  TombstoneMessage,
} from './types/message.js'
import { logError } from './utils/log.js'
import { NullBytePathError } from './utils/path.js'
import {
  EMPTY_RESPONSE_MESSAGE,
  PROMPT_TOO_LONG_ERROR_MESSAGE,
  isPromptTooLongMessage,
  SCHEMA_ENFORCEMENT_FAILED,
} from './services/api/errors.js'
import { logForDebugging } from './utils/debug.js'
import {
  createUserMessage,
  createUserInterruptionMessage,
  isTurnEndedForMessage,
  TURN_ENDED_FOR_MESSAGE_TOOL_RESULT,
  normalizeMessagesForAPI,
  createSystemMessage,
  createAssistantAPIErrorMessage,
  getMessagesAfterCompactBoundary,
  createToolUseSummaryMessage,
  stripSignatureBlocks,
} from './utils/messages.js'
import { generateToolUseSummary } from './services/toolUseSummary/toolUseSummaryGenerator.js'
import { prependUserContext, appendSystemContext } from './utils/api.js'
import {
  shouldInjectGoalPrompt,
  getGoalPromptForStatus,
} from './utils/goalPrompts.js'
import { accountGoalUsage } from './utils/goalAccounting.js'
import {
  evaluateGoalCompletion,
  runGoalVerifyCommand,
} from './utils/goalEvaluator.js'
import {
  applyGoalRuntimeEvaluation,
  applyGoalTurnFailure,
  deferGoalForBackground,
  getGoalBackgroundTasks,
  goalFailureCategory,
  decideGoalEvaluatorAction,
  isSameGoal,
  resetGoalAutoContinueForNewTurn,
} from './utils/goalRuntime.js'
import { normalizeGoal, recordGoalEvaluatorResult } from './utils/goalState.js'
import { isAnthropicAuthEnabled, isManagedOAuthContext } from './utils/auth.js'
import type { ApiFailureCategory } from './types/message.js'
import {
  awaitMemoryPrefetchBounded,
  createAttachmentMessage,
  filterDuplicateMemoryAttachments,
  getAgentPendingMessageAttachments,
  getAttachmentMessages,
  getDeferredToolsDeltaAttachment,
  getQueuedCommandAttachments,
  startRelevantMemoryPrefetch,
} from './utils/attachments.js'
import { isPanelAgentTask, waitForOwnedAgentNotifications } from './tasks/LocalAgentTask/LocalAgentTask.js'
import { updateTaskState } from './utils/task/framework.js'
import {
  remove as removeFromQueue,
  getCommandsByMaxPriority,
  isSlashCommand,
} from './utils/messageQueueManager.js'
import { notifyCommandLifecycle } from './utils/commandLifecycle.js'
import { headlessProfilerCheckpoint } from './utils/headlessProfiler.js'
import {
  getDefaultMainLoopModelSetting,
  getRuntimeMainLoopModel,
  getUserSpecifiedModelSetting,
  parseUserSpecifiedModel,
  renderModelName,
} from './utils/model/model.js'
import {
  doesMostRecentAssistantMessageExceed200k,
  finalContextTokensFromLastResponse,
  getTokenUsage,
  tokenCountWithEstimation,
} from './utils/tokens.js'
import { roughTokenCountEstimationForMessages } from './services/tokenEstimation.js'
import { ESCALATED_MAX_TOKENS, getModelMaxOutputTokens } from './utils/context.js'
import { getStopHookBlockCap, isEnvTruthy } from './utils/envUtils.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from './tools/SyntheticOutputTool/SyntheticOutputTool.js'
import { executePostSamplingHooks } from './utils/hooks/postSamplingHooks.js'
import { executeStopFailureHooks } from './utils/hooks.js'
import type { QuerySource } from './constants/querySource.js'
import { StreamingToolExecutor } from './services/tools/StreamingToolExecutor.js'
import { queryCheckpoint } from './utils/queryProfiler.js'
import { runTools } from './services/tools/toolOrchestration.js'
import { applyToolResultBudget } from './utils/toolResultStorage.js'
import {
  recordContentReplacement,
  rewriteFinalizedAssistant,
} from './utils/sessionStorage.js'
import { buildQueryConfig } from './query/config.js'
import { productionDeps, type QueryDeps } from './query/deps.js'
import {
  nextState,
  type State,
  type Terminal,
} from './query/transitions.js'
import { feature } from 'bun:bundle'
import {
  getCurrentTurnTokenBudget,
  getSessionId,
  getTurnOutputTokens,
  incrementBudgetContinuationCount,
} from './bootstrap/state.js'
import { createBudgetTracker, checkTokenBudget } from './query/tokenBudget.js'
import { count } from './utils/array.js'

function* yieldMissingToolResultBlocks(
  assistantMessages: AssistantMessage[],
  errorMessage: string,
  // tool_use ids that already produced a tool_result this turn (e.g. via
  // the streaming executor before a mid-stream error). Skipped — emitting a
  // second tool_result for the same id breaks the API's pairing invariant.
  answeredToolUseIds?: Set<string>,
) {
  for (const assistantMessage of assistantMessages) {
    // Extract all tool use blocks from this assistant message
    const toolUseBlocks = assistantMessage.message.content.filter(
      content => content.type === 'tool_use',
    ) as ToolUseBlock[]

    // Emit an interruption message for each tool use
    for (const toolUse of toolUseBlocks) {
      if (answeredToolUseIds?.has(toolUse.id)) {
        continue
      }
      yield createUserMessage({
        content: [
          {
            type: 'tool_result',
            content: errorMessage,
            is_error: true,
            tool_use_id: toolUse.id,
          },
        ],
        toolUseResult: errorMessage,
        sourceToolAssistantUUID: assistantMessage.uuid,
      })
    }
  }
}

/**
 * Emit the user-interruption message after an abort. Skipped for
 * submit-interrupts — the queued user message that follows provides
 * sufficient context — and for 'handoff', where the conversation moves to a
 * background session that finishes the turn (the user didn't stop it).
 */
function* yieldInterruptionNotice(
  toolUseContext: ToolUseContext,
  options: { toolUse: boolean },
) {
  const reason = toolUseContext.abortController.signal.reason
  if (reason !== 'interrupt' && reason !== 'handoff') {
    yield createUserInterruptionMessage(options)
  }
}

/**
 * The rules of thinking are lengthy and fortuitous. They require plenty of thinking
 * of most long duration and deep meditation for a wizard to wrap one's noggin around.
 *
 * The rules follow:
 * 1. A message that contains a thinking or redacted_thinking block must be part of a query whose max_thinking_length > 0
 * 2. A thinking block may not be the last message in a block
 * 3. Thinking blocks must be preserved for the duration of an assistant trajectory (a single turn, or if that turn includes a tool_use block then also its subsequent tool_result and the following assistant message)
 *
 * Heed these rules well, young wizard. For they are the rules of thinking, and
 * the rules of thinking are the rules of the universe. If ye does not heed these
 * rules, ye will be punished with an entire day of debugging and hair pulling.
 */
const MAX_OUTPUT_TOKENS_RECOVERY_LIMIT = 3

const MAX_MALFORMED_TOOL_USE_RETRIES = 2

const TRUNCATED_RESUME_PROMPT = 'Your response above was cut off mid-stream. Resume directly from where it stops — no apology, no recap. If none of it survived, answer the request from the start.'
// A subagent delivers only its final message, so it rewrites the whole answer.
const TRUNCATED_REWRITE_PROMPT = 'Your response above was cut off mid-stream and only your next message is delivered. Write the complete response again from the start — no apology, no mention of the cut-off.'
// The second wording is the prefix check: the system prompt, tools or history
// changed since the block was produced.
const INVALID_THINKING_SIGNATURE = /invalid `?signature`? in `?thinking`? block|bound to a different conversation/i
// Gateways word a rejected thinking block in their own way, so through one any
// 400 that mentions thinking counts. A false match costs one retried request.
function isThinkingRejection(error: string): boolean {
  if (INVALID_THINKING_SIGNATURE.test(error)) return true
  return (
    getAPIProvider() === 'firstParty' &&
    !isFirstPartyAnthropicBaseUrl() &&
    /\b400\b/.test(error) &&
    /thinking|signature/i.test(error)
  )
}
const EMPTY_TEXT_BLOCK_ERROR =
  /text content blocks must (?:be non-empty|contain non-whitespace text)/i

// Strip empty or whitespace-only text blocks from message history after a 400.
function stripEmptyTextBlocks(messages: Message[]): Message[] {
  const result: Message[] = []
  for (const message of messages) {
    if (message.type !== 'assistant' && message.type !== 'user') {
      result.push(message)
      continue
    }
    const content = message.message.content
    if (typeof content === 'string') {
      if (content.trim() === '' && messages.length > 1) {
        continue
      }
      result.push(message)
      continue
    }
    if (!Array.isArray(content)) {
      result.push(message)
      continue
    }
    let blockChanged = false
    const filtered = content
      .filter(
        block =>
          !(
            block.type === 'text' &&
            (typeof block.text !== 'string' || block.text.trim() === '')
          ),
      )
      .map(block => {
        if (block.type === 'tool_result' && Array.isArray(block.content)) {
          const inner = block.content.filter(
            sub =>
              !(
                sub.type === 'text' &&
                (typeof sub.text !== 'string' || sub.text.trim() === '')
              ),
          )
          if (inner.length !== block.content.length) {
            blockChanged = true
            return { ...block, content: inner }
          }
        }
        return block
      })
    if (filtered.length === content.length && !blockChanged) {
      result.push(message)
      continue
    }
    if (filtered.length === 0) {
      // Drop messages that contained only empty text blocks unless it is the sole message.
      if (messages.length > 1) {
        continue
      }
      result.push(message)
      continue
    }
    if (message.type === 'assistant') {
      // Thinking stays: a signature binds only the prefix before its block, and
      // any later block whose prefix this edit changes is dropped by the API
      // (block_binding drop_block) or recovered by the signature retry.
      result.push({
        ...message,
        message: {
          ...message.message,
          content: filtered as AssistantMessage['message']['content'],
        },
      })
    } else {
      result.push({
        ...message,
        message: {
          ...message.message,
          content: filtered as UserMessage['message']['content'],
        },
      })
    }
  }
  return result
}
// Replay persisted empty-text cleanup across resume boundaries.
function applyRecordedEmptyTextStrips(messages: Message[]): Message[] {
  let boundaryIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (
      message.type === 'system' &&
      message.subtype === 'empty_text_recovery'
    ) {
      boundaryIndex = i
      break
    }
  }
  if (boundaryIndex <= 0) return messages
  return [
    ...stripEmptyTextBlocks(messages.slice(0, boundaryIndex)),
    ...messages.slice(boundaryIndex),
  ]
}
// Persist the rejected history boundary without stripping thinking from later turns.
function applyRecordedSignatureStrips(messages: Message[]): Message[] {
  const rejected = new Set<string>()
  for (const message of messages) {
    if (
      message.type !== 'system' ||
      message.subtype !== 'thinking_signature_recovery'
    ) continue
    const uuids = message.signatureStripMessageUuids
    if (Array.isArray(uuids)) {
      for (const uuid of uuids) if (typeof uuid === 'string') rejected.add(uuid)
    }
  }
  return messages.map(message =>
    rejected.has(message.uuid) ? stripSignatureBlocks([message])[0]! : message,
  )
}

/**
 * Is this a max_output_tokens error message? If so, the streaming loop should
 * withhold it from SDK callers until we know whether the recovery loop can
 * continue. Yielding early leaks an intermediate error to SDK callers (e.g.
 * cowork/desktop) that terminate the session on any `error` field — the
 * recovery loop keeps running but nobody is listening.
 *
 * Mirrors reactiveCompact.isWithheldPromptTooLong.
 */
function isWithheldMaxOutputTokens(
  msg: Message | StreamEvent | undefined,
): msg is AssistantMessage {
  return msg?.type === 'assistant' && msg.apiError === 'max_output_tokens'
}

// Verbatim upstream wording.
const REFUSAL_RETRY_NUDGE =
  'Your response above was stopped by a safety classifier \u2014 this is not a tool or API error. ' +
  'The rest of it was withheld, and tool calls in it that had not finished did not run. Do not produce that content again, even reworded.'

function isRefusalMessage(
  msg: Message | StreamEvent | undefined,
): msg is AssistantMessage {
  return msg?.type === 'assistant' && msg.apiError === 'refusal'
}

function hasAssistantOutputContent(message: AssistantMessage): boolean {
  const content: Array<BetaContentBlock | ConnectorTextBlock> | undefined =
    message.message?.content
  if (!Array.isArray(content)) {
    return false
  }
  return content.some(block => {
    switch (block.type) {
      case 'thinking':
      case 'redacted_thinking':
        return false
      case 'text':
        return typeof block.text === 'string' && block.text.trim().length > 0
      case 'connector_text':
        return (
          typeof block.connector_text === 'string' &&
          block.connector_text.trim().length > 0
        )
      default:
        return true
    }
  })
}

// Once StructuredOutput has delivered the result (SDK --json-schema), an
// empty closing response is the expected end of the turn, not a failure.
function calledStructuredOutputSinceLastPrompt(messages: Message[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.type === 'user') {
      const content = msg.message.content
      if (
        msg.isMeta ||
        (Array.isArray(content) && content.some(b => b.type === 'tool_result'))
      ) {
        continue
      }
      return false
    }
    if (
      msg.type === 'assistant' &&
      msg.message.content.some(
        b => b.type === 'tool_use' && b.name === SYNTHETIC_OUTPUT_TOOL_NAME,
      )
    ) {
      return true
    }
  }
  return false
}

function isEmptyAssistantTurn(assistantMessages: AssistantMessage[]): boolean {
  return (
    assistantMessages.length === 0 ||
    !assistantMessages.some(hasAssistantOutputContent)
  )
}

export type QueryParams = {
  messages: Message[]
  systemPrompt: SystemPrompt
  userContext: { [k: string]: string }
  systemContext: { [k: string]: string }
  canUseTool: CanUseToolFn
  toolUseContext: ToolUseContext
  fallbackModel?: string | string[]
  querySource: QuerySource
  maxOutputTokensOverride?: number
  maxTurns?: number
  /** Called once with the first complete reply; a returned string becomes one more user turn. */
  followUp?: (reply: string) => string | undefined
  skipCacheWrite?: boolean
  // API task_budget (output_config.task_budget, beta task-budgets-2026-03-13).
  // Distinct from the tokenBudget +500k auto-continue feature. `total` is the
  // budget for the whole agentic turn; `remaining` is computed per iteration
  // from cumulative API usage. See configureTaskBudgetParams in claude.ts.
  taskBudget?: { total: number }
  // Partial: omitted members fall back to productionDeps(), so tests fake
  // only what a scenario touches.
  deps?: Partial<QueryDeps>
}

// -- query loop state: see State/Continue/Terminal in query/transitions.ts

export async function* query(
  params: QueryParams,
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  const consumedCommandUuids: string[] = []
  try {
    const terminal = yield* queryLoop(params, consumedCommandUuids)
    const goalNotice = goalFailureNotice(terminal, params.toolUseContext)
    if (goalNotice) yield goalNotice
    // Only reached if queryLoop returned normally; failed commands remain started.
    for (const uuid of consumedCommandUuids) {
      notifyCommandLifecycle(uuid, 'completed')
    }
    return terminal
  } finally {
    const context = params.toolUseContext
    if (context.agentId) {
      updateTaskState(context.agentId, context.setAppStateForTasks ?? context.setAppState, task =>
        isPanelAgentTask(task) && task.status === 'running' && !task.isFinishing
          ? { ...task, isFinishing: true }
          : task,
      )
    }
  }
}

export class StopHookLimitError extends Error {}

// Task consumers use for-await, which discards the query's terminal value.
export async function* queryForTask(params: QueryParams) {
  const terminal = yield* query(params)
  if (terminal?.reason === 'stop_hook_block_limit' && !params.toolUseContext.abortController.signal.aborted) {
    const hook = params.toolUseContext.agentId ? 'SubagentStop' : 'Stop'
    throw new StopHookLimitError(`${hook} retry limit reached. The task did not pass verification.`)
  }
  return terminal
}

function goalFailureForTerminal(terminal: Terminal): ApiFailureCategory | undefined {
  switch (terminal.reason) {
    case 'rapid_refill_breaker':
    case 'blocking_limit':
    case 'prompt_too_long':
      return 'context'
    case 'malformed_tool_use_exhausted':
      return 'transient'
    case 'image_error':
    case 'model_error':
    case 'stop_hook_block_limit':
    case 'stop_hook_prevented':
    case 'hook_stopped':
      return 'other'
    case 'api_error':
    case 'completed':
      return terminal.failure
    default:
      return undefined
  }
}

function goalFailureNotice(terminal: Terminal, toolUseContext: ToolUseContext): Message | null {
  const category = goalFailureForTerminal(terminal)
  if (!category || toolUseContext.agentId) return null
  return applyGoalTurnFailure({
    category,
    goal: toolUseContext.getAppState().goal,
    setAppState: toolUseContext.setAppState,
    isNonInteractiveSession: toolUseContext.options.isNonInteractiveSession,
    managedAuth: category === 'auth' && isManagedOAuthContext() && isAnthropicAuthEnabled(),
  })
}

async function* queryLoop(
  params: QueryParams,
  consumedCommandUuids: string[],
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  // Immutable params — never reassigned during the query loop.
  const {
    systemPrompt,
    userContext,
    systemContext,
    canUseTool,
    fallbackModel,
    querySource,
    maxTurns,
    skipCacheWrite,
  } = params
  // Drop explicitly-undefined members before merging — spreading a sparse
  // Partial copies `{ callModel: undefined }` over the production dep.
  const deps: QueryDeps = {
    ...productionDeps(),
    ...Object.fromEntries(
      Object.entries(params.deps ?? {}).filter(([, v]) => v !== undefined),
    ),
  }

  // Mutable cross-iteration state. The loop body destructures this at the top
  // of each iteration so reads stay bare-name (`messages`, `toolUseContext`).
  // Continue sites write `state = { ... }` instead of 9 separate assignments.
  let hasRetriedThinkingSignature = false
  let hasRetriedEmptyText = false
  let followUp = params.followUp
  let state: State = {
    messages: applyRecordedEmptyTextStrips(
      applyRecordedSignatureStrips(params.messages),
    ),
    toolUseContext: params.toolUseContext,
    maxOutputTokensOverride: params.maxOutputTokensOverride,
    autoCompactTracking: undefined,
    stopHookActive: undefined,
    maxOutputTokensRecoveryCount: 0,
    malformedToolUseRetryCount: 0,
    hasRetriedEmptyResponse: false,
    hasRetriedRefusal: false,
    hasRetriedSchemaFailure: false,
    hasRetriedRejectedImages: false,
    hasAttemptedReactiveCompact: false,
    stopHookBlockingCount: 0,
    turnCount: 1,
    pendingToolUseSummary: undefined,
    transition: undefined,
  }
  const budgetTracker = feature('TOKEN_BUDGET') ? createBudgetTracker() : null

  // task_budget.remaining tracking across compaction boundaries. Undefined
  // until first compact fires — while context is uncompacted the server can
  // see the full history and handles the countdown from {total} itself. After a compact, the server sees
  // only the summary and would under-count spend; remaining tells it the
  // pre-compact final window that got summarized away. Cumulative across
  // multiple compacts: each subtracts the final context at that compact's
  // trigger point. Loop-local (not on State) so the continue sites don't
  // have to thread it through nextState().
  let taskBudgetRemaining: number | undefined = undefined
  let usedToolsForGoal = false
  let microcompactTokensFreed = 0
  let microcompactUsage: ReturnType<typeof getTokenUsage>
  const hasNewUserPrompt = params.messages
    .slice(params.messages.findLastIndex(message => message.type === 'assistant') + 1)
    .some(message => message.type === 'user' && !message.toolUseResult &&
      !message.isMeta && !message.isCompactSummary &&
      (message.origin as { kind?: string } | undefined)?.kind !== 'task-notification')

  // Snapshot immutable env/statsig/session state once at entry. See QueryConfig
  // for what's included and why feature() gates are intentionally excluded.
  const config = buildQueryConfig()

  // Fired once per user turn — the prompt is invariant across loop iterations,
  // so per-iteration firing would ask sideQuery the same question N times.
  // Consume point polls settledAt (never blocks). `using` disposes on all
  // generator exit paths — see MemoryPrefetch for dispose/telemetry semantics.
  // The memory agents read the memory directory themselves, and their prompts
  // are not questions to recall memories for.
  using pendingMemoryPrefetch =
    querySource === 'auto_dream' || querySource === 'extract_memories'
      ? undefined
      : startRelevantMemoryPrefetch(state.messages, state.toolUseContext)

  // Live /model switches apply to the main thread only: subagents read the
  // same AppState but run their own model. Only a change to the pick counts,
  // so a fallback or session-scoped model isn't undone on the next turn.
  const tracksLiveModelPick =
    querySource.startsWith('repl_main_thread') || querySource === 'sdk'
  const startState = state.toolUseContext.getAppState()
  let pickSeen = startState.mainLoopModelForSession ?? startState.mainLoopModel

  // eslint-disable-next-line no-constant-condition
  while (true) {
    // Destructure state at the top of each iteration. toolUseContext alone
    // is reassigned within an iteration (queryTracking, messages updates);
    // the rest are read-only between continue sites.
    let { toolUseContext } = state
    toolUseContext = toolUseContext.refreshRuntimeContext?.(toolUseContext) ?? toolUseContext
    const {
      messages,
      autoCompactTracking,
      maxOutputTokensRecoveryCount,
      hasAttemptedReactiveCompact,
      maxOutputTokensOverride,
      pendingToolUseSummary,
      stopHookActive,
      stopHookBlockingCount,
      turnCount,
    } = state

    // Skill discovery prefetch — per-iteration (uses findWritePivot guard
    // that returns early on non-write iterations). Discovery runs while the
    // model streams and tools execute; awaited post-tools alongside the
    yield { type: 'stream_request_start' }

    queryCheckpoint('query_fn_entry')

    // Record query start for headless latency tracking (skip for subagents)
    if (!toolUseContext.agentId) {
      headlessProfilerCheckpoint('query_started')
    }

    // Initialize or increment query chain tracking
    const queryTracking = toolUseContext.queryTracking
      ? {
          chainId: toolUseContext.queryTracking.chainId,
          depth: toolUseContext.queryTracking.depth + 1,
        }
      : {
          chainId: deps.uuid(),
          depth: 0,
        }

    const queryChainIdForAnalytics =
      queryTracking.chainId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS

    toolUseContext = {
      ...toolUseContext,
      queryTracking,
    }

    let messagesForQuery = [...getMessagesAfterCompactBoundary(messages)]

    let tracking = autoCompactTracking

    // Enforce per-message budget on aggregate tool result size. Runs BEFORE
    // microcompact — microcompact operates purely by tool_use_id (never
    // inspects content), so content replacement is invisible to it and the two
    // compose cleanly. No-ops when contentReplacementState is undefined
    // (feature off).
    // Persist only for querySources that read records back on resume: agentId
    // routes to sidechain file (AgentTool resume) or session file (/resume).
    // Ephemeral runForkedAgent callers (agent_summary etc.) don't persist.
    const persistReplacements =
      querySource.startsWith('agent:') ||
      querySource.startsWith('repl_main_thread')
    messagesForQuery = await applyToolResultBudget(
      messagesForQuery,
      toolUseContext.contentReplacementState,
      persistReplacements
        ? records =>
            void recordContentReplacement(
              records,
              toolUseContext.agentId,
            ).catch(logError)
        : undefined,
      new Set(
        toolUseContext.options.tools
          .filter(t => !Number.isFinite(t.maxResultSizeChars))
          .map(t => t.name),
      ),
    )

    // Apply microcompact before autocompact
    queryCheckpoint('query_microcompact_start')
    const usageAnchor = messagesForQuery.findLast(message => getTokenUsage(message))
    const usage = usageAnchor ? getTokenUsage(usageAnchor) : undefined
    if (usage !== microcompactUsage) {
      microcompactUsage = usage
      microcompactTokensFreed = 0
    }
    const microcompactResult = await deps.microcompact(
      messagesForQuery,
      toolUseContext,
      querySource,
    )
    if (microcompactResult.messages !== messagesForQuery) {
      // Tail savings already affect the estimator; only offset stale API usage.
      const totalSaved = roughTokenCountEstimationForMessages(messagesForQuery) -
        roughTokenCountEstimationForMessages(microcompactResult.messages)
      const alreadyCounted = tokenCountWithEstimation(messagesForQuery) -
        tokenCountWithEstimation(microcompactResult.messages)
      microcompactTokensFreed += totalSaved - alreadyCounted
    }
    const contextTokensFreed = Math.max(0, microcompactTokensFreed)
    messagesForQuery = microcompactResult.messages
    queryCheckpoint('query_microcompact_end')

    const fullSystemPrompt = asSystemPrompt(
      appendSystemContext(systemPrompt, systemContext),
    )

    const compactPermissionMode = toolUseContext.getAppState().toolPermissionContext.mode
    const compactModel = getRuntimeMainLoopModel({
      permissionMode: compactPermissionMode,
      mainLoopModel: toolUseContext.options.mainLoopModel,
      exceeds200kTokens: compactPermissionMode === 'plan' &&
        doesMostRecentAssistantMessageExceed200k(messagesForQuery),
    })
    const compactContext = compactModel === toolUseContext.options.mainLoopModel
      ? toolUseContext
      : { ...toolUseContext, options: { ...toolUseContext.options, mainLoopModel: compactModel } }

    const lowerAutoNotice = updateLowerAutoWindow(
      messagesForQuery,
      compactModel,
      querySource,
      toolUseContext.agentId,
      toolUseContext.options.autoCompactWindow,
    )
    if (lowerAutoNotice !== undefined) {
      yield { ...createSystemMessage(lowerAutoNotice, 'notice'), tag: 'auto_compact_window' }
    }

    queryCheckpoint('query_autocompact_start')
    // Avoid compacting mid-recovery after max_output_tokens so partial tool
    // calls and tool results are not summarized away before the retry turn.
    const { compactionResult, consecutiveFailures, rapidRefillTripped, consecutiveRapidRefills } =
      maxOutputTokensRecoveryCount > 0
        ? {
            compactionResult: undefined,
            consecutiveFailures: tracking?.consecutiveFailures ?? 0,
            rapidRefillTripped: undefined,
            consecutiveRapidRefills: tracking?.consecutiveRapidRefills ?? 0,
          }
        : await deps.autocompact(
            messagesForQuery,
            compactContext,
            {
              systemPrompt,
              userContext,
              systemContext,
              toolUseContext: compactContext,
              forkContextMessages: messagesForQuery,
            },
            querySource,
            tracking,
            contextTokensFreed,
          )
    queryCheckpoint('query_autocompact_end')

    // Rapid-refill breaker: autocompact refused to run because the context
    // refilled past the threshold within a few turns of each compact, too many
    // times in a row (rapidRefillLimit). Compaction can't win — end the turn.
    if (rapidRefillTripped !== undefined) {
      yield createAssistantAPIErrorMessage({
        content: AUTOCOMPACT_THRASHING_MESSAGE,
        error: 'invalid_request',
      })
      return { reason: 'rapid_refill_breaker' }
    }

    if (compactionResult) {
      const {
        preCompactTokenCount,
        postCompactTokenCount,
        truePostCompactTokenCount,
        compactionUsage,
      } = compactionResult


      // task_budget: capture pre-compact final context window before
      // messagesForQuery is replaced with postCompactMessages below.
      // iterations[-1] is the authoritative final window (post server tool
      // loops); see #304930.
      if (params.taskBudget) {
        const preCompactContext =
          finalContextTokensFromLastResponse(messagesForQuery)
        taskBudgetRemaining = Math.max(
          0,
          (taskBudgetRemaining ?? params.taskBudget.total) - preCompactContext,
        )
      }

      // Reset on every compact so turnCounter/turnId reflect the MOST RECENT
      // compact. autoCompactIfNeeded's recompactionInfo already captured the
      // old values for turnsSincePreviousCompact/previousCompactTurnId before
      // the call, so this reset doesn't lose those.
      const postCompactMessages = buildPostCompactMessages(compactionResult)
      tracking = {
        compacted: true,
        turnId: deps.uuid(),
        turnCounter: 0,
        consecutiveFailures: 0,
        consecutiveRapidRefills: consecutiveRapidRefills ?? 0,
        compactFreedRoom: compactFreedRoom(messagesForQuery, postCompactMessages),
      }

      microcompactTokensFreed = 0

      for (const message of postCompactMessages) {
        yield message
      }

      // Continue on with the current query call using the post compact messages
      messagesForQuery = postCompactMessages
    } else if (consecutiveFailures !== undefined) {
      // Autocompact failed — propagate failure count so the circuit breaker
      // can stop retrying on the next iteration.
      tracking = {
        ...(tracking ?? { compacted: false, turnId: '', turnCounter: 0 }),
        consecutiveFailures,
      }
    }

    // Inject cleared-results / idle-resume anti-redo notice only when
    // autocompact did not just replace the transcript. It is yielded so the
    // transcript keeps it: a request-only message would drop out of the next
    // turn's history and invalidate any precompute armed over it.
    if (!compactionResult) {
      const clearedResultsNotice =
        microcompactResult.trigger === 'size'
          ? CLEARED_RESULTS_ANTI_REDO_NOTICE
          : shouldInjectIdleClearedNotice({
                messages: messagesForQuery,
                querySource,
                isSubagent: Boolean(toolUseContext.agentId),
                supportsContextManagement: () =>
                  getModelBetas(compactModel).includes(
                    CONTEXT_MANAGEMENT_BETA_HEADER,
                  ),
              })
            ? IDLE_RESUMED_CLEARED_RESULTS_NOTICE
            : undefined
      // Size-based clearing repeats on every later iteration, so its notice is
      // injected once per compaction cycle (messagesForQuery starts at the last
      // compact boundary); the idle notice is deduped per assistant turn.
      const alreadyNoticed =
        clearedResultsNotice === CLEARED_RESULTS_ANTI_REDO_NOTICE
          ? messagesForQuery.some(
              m =>
                m.type === 'attachment' &&
                m.attachment.type === 'critical_system_reminder' &&
                m.attachment.content === clearedResultsNotice,
            )
          : clearedResultsNotice !== undefined &&
            hasClearedResultsNoticeSinceLastAssistant(
              messagesForQuery,
              clearedResultsNotice,
            )
      if (clearedResultsNotice && !alreadyNoticed) {
        const notice = createAttachmentMessage({
          type: 'critical_system_reminder',
          content: clearedResultsNotice,
        })
        messagesForQuery = [...messagesForQuery, notice]
        yield notice
      }
    }

    // Give the memory prefetch a bounded window before the first API call so
    // tool-free direct answers can still use recalled memories. On timeout it
    // stays unconsumed and falls through to the post-tool check below.
    if (
      state.transition === undefined &&
      pendingMemoryPrefetch &&
      pendingMemoryPrefetch.consumedOnIteration === -1
    ) {
      const prefetched = await awaitMemoryPrefetchBounded(pendingMemoryPrefetch)
      if (prefetched !== null) {
        const memoryAttachments = filterDuplicateMemoryAttachments(
          prefetched,
          toolUseContext.readFileState,
        )
        if (memoryAttachments.length > 0) {
          const memoryMessages = memoryAttachments.map(createAttachmentMessage)
          messagesForQuery = [...messagesForQuery, ...memoryMessages]
          for (const msg of memoryMessages) {
            yield msg
          }
        }
        pendingMemoryPrefetch.consumedOnIteration = 0
      }
    }

    const appState = toolUseContext.getAppState()
    const setGoalState = toolUseContext.goalAtStart === undefined
      ? toolUseContext.setAppState
      : toolUseContext.setAppStateForTasks ?? toolUseContext.setAppState
    const permissionMode = appState.toolPermissionContext.mode

    // Inject goal continuation prompt on the first iteration only. Gated on
    // state.transition, not turnCount: recovery continues (stop_hook_blocking,
    // token_budget_continuation, max_output_tokens_recovery, compact retries)
    // re-enter the loop without bumping turnCount, and messagesForQuery
    // already carries the injected prompt — a turnCount guard prepended a
    // duplicate copy per continue. Must run before toolUseContext.messages is
    // snapshotted below — otherwise tools executing this turn see a messages
    // view missing the injected prompt.
    if (
      state.transition === undefined &&
      !toolUseContext.agentId &&
      permissionMode !== 'plan'
    ) {
      // Fresh user turn: refill the auto-continue allowance before the
      // evaluator can spend it (see resetGoalAutoContinueForNewTurn).
      resetGoalAutoContinueForNewTurn({
        setAppState: toolUseContext.setAppState,
        // Only the user's own prompt: task notifications are not a reply. An
        // image/skill metadata or a compact summary must not replace the
        // pre-compaction fact of whether the user sent a prompt.
        resetWakeCounters: hasNewUserPrompt,
      })
      const goal = toolUseContext.getAppState().goal
      if (goal && shouldInjectGoalPrompt(goal)) {
        messagesForQuery = [
          createUserMessage({
            content: getGoalPromptForStatus(goal),
            isMeta: true,
          }),
          ...messagesForQuery,
        ]
      }
    }

    const goalForAccounting = toolUseContext.goalAtStart === undefined
      ? toolUseContext.getAppState().goal ?? null
      : toolUseContext.goalAtStart

    toolUseContext = {
      ...toolUseContext,
      messages: messagesForQuery,
    }

    const assistantMessages: AssistantMessage[] = []
    const toolResults: (UserMessage | AttachmentMessage)[] = []
    // @see https://docs.claude.com/en/docs/build-with-claude/tool-use
    // Note: stop_reason === 'tool_use' is unreliable -- it's not always set correctly.
    // Set during streaming whenever a tool_use block arrives — the sole
    // loop-exit signal. If false after streaming, we're done (modulo stop-hook retry).
    const toolUseBlocks: ToolUseBlock[] = []
    let needsFollowUp = false
    // Whether the LAST assistant message was withheld from the stream. The
    // prompt-too-long surface paths below re-yield only when this is true.
    // The withhold predicates are runtime-gated, so assuming a withhold
    // happened would double-yield the error when recovery is turned off.
    let lastAssistantWithheld = false
    const refusalRetryEnabled =
      !state.hasRetriedRefusal &&
      querySource !== 'compact' &&
      !isBackgroundForkQuerySource(querySource) &&
      !isEnvTruthy(
        process.env.NOA_CLAUDE_DISABLE_REFUSAL_RETRY ??
          process.env.CLAUDE_CODE_DISABLE_REFUSAL_RETRY,
      )

    queryCheckpoint('query_setup_start')
    let streamingToolExecutor: StreamingToolExecutor | null = null
    using executorCleanup = {
      [Symbol.dispose]() {
        streamingToolExecutor?.discard('iteration_cleanup')
      },
    }
    let updatedToolUseContext = toolUseContext

    const exceeds200kTokens =
      permissionMode === 'plan' &&
      doesMostRecentAssistantMessageExceed200k(messagesForQuery)
    let currentModel = getRuntimeMainLoopModel({
      permissionMode,
      mainLoopModel: toolUseContext.options.mainLoopModel,
      exceeds200kTokens,
    })
    // An immediate /model mid-turn only writes AppState; adopt it here, at the
    // next API call, instead of when the task ends.
    const livePick = appState.mainLoopModelForSession ?? appState.mainLoopModel
    if (tracksLiveModelPick && livePick !== pickSeen) {
      pickSeen = livePick
      const picked = parseUserSpecifiedModel(
        livePick ??
          getUserSpecifiedModelSetting() ??
          getDefaultMainLoopModelSetting(),
      )
      if (picked !== toolUseContext.options.mainLoopModel) {
        const switchedModel = getRuntimeMainLoopModel({
          permissionMode,
          mainLoopModel: picked,
          exceeds200kTokens,
        })
        currentModel = switchedModel
        toolUseContext = {
          ...toolUseContext,
          options: { ...toolUseContext.options, mainLoopModel: picked },
        }
        updatedToolUseContext = toolUseContext
        // Same model-bound signature strip the fallback path applies.
      }
    }

    // A schema failure is only known at message_delta and voids the whole
    // response, so requests that enforce a schema don't start tools early.
    // Decided after the live /model switch above, on the model actually used.
    if (
      config.gates.streamingToolExecution &&
      !requestCanEndWithSchemaFailure(currentModel)
    ) {
      streamingToolExecutor = new StreamingToolExecutor(
        toolUseContext.options.tools,
        canUseTool,
        toolUseContext,
      )
    }
    // Set when a schema failure arrives after a tool was already started:
    // resending could run that tool twice, so the error is surfaced instead.
    let schemaFailureAfterToolStart = false

    queryCheckpoint('query_setup_end')

    // Block if we've hit the hard blocking limit (only applies when auto-compact is OFF)
    // This reserves space so users can still run /compact manually
    // Skip this check if compaction just happened - the compaction result is already
    // validated to be under the threshold, and tokenCountWithEstimation would use
    // stale input_tokens from kept messages that reflect pre-compaction context size.
    // Microcompact savings before the last API usage anchor are not yet reflected
    // in that usage; subtract them until a real response refreshes the count.
    // Also skip for compact/session_memory queries — these are forked agents that
    // inherit the full conversation and would deadlock if blocked here (the compact
    // agent needs to run to REDUCE the token count).
    // Also skip when reactive compact is enabled — the preempt's synthetic
    // error returns before the API call, so reactive compact would never see
    // a prompt-too-long to react to.
    //

    // Resolve the recovery gate once per turn: withholding (inside the
    // stream loop) and recovery (after it) must agree, or a config change
    // mid-stream would withhold an error that nothing then surfaces. Sources
    // that never compact keep the synthetic preempt below.
    const reactiveRecoveryEnabled =
      reactiveCompact.canReactivelyCompact(querySource)
    if (
      !compactionResult &&
      querySource !== 'compact' &&
      querySource !== 'session_memory' &&
      !reactiveRecoveryEnabled
    ) {
      const { isAtBlockingLimit } = calculateTokenWarningState(
        tokenCountWithEstimation(messagesForQuery) - contextTokensFreed,
        toolUseContext.options.mainLoopModel,
      )
      if (isAtBlockingLimit) {
        // Consume the previous turn's tool-use summary before the early
        // return — otherwise the already-resolved Haiku result is silently
        // dropped.
        if (pendingToolUseSummary) {
          const summary = await pendingToolUseSummary
          if (summary) {
            yield summary
          }
        }
        yield createAssistantAPIErrorMessage({
          content: PROMPT_TOO_LONG_ERROR_MESSAGE,
          error: 'invalid_request',
        })
        return { reason: 'blocking_limit' }
      }
    }

    // Fallback models are tried in order, skipping the model already in use.
    let fallbackChain = (
      Array.isArray(fallbackModel) ? fallbackModel : fallbackModel ? [fallbackModel] : []
    ).filter(m => m !== currentModel)
    let remainingFallbackModel = fallbackChain[0]
    let attemptWithFallback = true

    queryCheckpoint('query_api_loop_start')
    try {
      while (attemptWithFallback) {
        attemptWithFallback = false
        let streamingFallbackOccured = false
        try {
          queryCheckpoint('query_api_streaming_start')
          toolUseContext = toolUseContext.refreshRuntimeContext?.(toolUseContext) ?? toolUseContext
          // Direct agent/SDK callers may skip input attachments. Persist announcements
          // before sending so every entry point keeps the same append-only history.
          for (const delta of getDeferredToolsDeltaAttachment(
            toolUseContext.options.tools,
            currentModel,
            messagesForQuery,
            {
              callSite: toolUseContext.agentId
                ? 'attachments_subagent'
                : 'attachments_main',
              querySource,
            },
            toolUseContext.options.mcpClients,
          )) {
            const announcement = createAttachmentMessage(delta)
            messagesForQuery.push(announcement)
            yield announcement
          }
          // Forked children read toolUseContext.messages (AgentTool forkContextMessages),
          // so it must include the announcements pushed above.
          toolUseContext = { ...toolUseContext, messages: messagesForQuery }
          updatedToolUseContext = toolUseContext
          for await (const message of deps.callModel({
            messages: prependUserContext(messagesForQuery, userContext),
            systemPrompt: fullSystemPrompt,
            thinkingConfig: toolUseContext.options.thinkingConfig,
            tools: toolUseContext.options.tools,
            signal: toolUseContext.abortController.signal,
            options: {
              async getToolPermissionContext() {
                const appState = toolUseContext.getAppState()
                return appState.toolPermissionContext
              },
              model: currentModel,
              ...(config.gates.fastModeEnabled && {
                fastMode: appState.fastMode,
              }),
              toolChoice: undefined,
              isNonInteractiveSession:
                toolUseContext.options.isNonInteractiveSession,
              fallbackModel: remainingFallbackModel,
              onStreamingFallback: () => {
                streamingFallbackOccured = true
              },
              querySource,
              agents: toolUseContext.options.agentDefinitions.activeAgents,
              allowedAgentTypes:
                toolUseContext.options.agentDefinitions.allowedAgentTypes,
              hasAppendSystemPrompt:
                !!toolUseContext.options.appendSystemPrompt,
              maxOutputTokensOverride,
              mcpTools: appState.mcp.tools,
              hasPendingMcpServers: appState.mcp.clients.some(
                c => c.type === 'pending',
              ),
              queryTracking,
              effortValue: appState.effortValue,
              advisorModel: appState.advisorModel,
              skipCacheWrite,
              agentId: toolUseContext.agentId,
              addNotification: toolUseContext.addNotification,
              ...(params.taskBudget && {
                taskBudget: {
                  total: params.taskBudget.total,
                  ...(taskBudgetRemaining !== undefined && {
                    remaining: taskBudgetRemaining,
                  }),
                },
              }),
            },
          })) {
            if (message.type === 'stream_event' && message.finalizedAssistant) {
              rewriteFinalizedAssistant(message.finalizedAssistant)
            }
            // We won't use the tool_calls from the first attempt
            // We could.. but then we'd have to merge assistant messages
            // with different ids and double up on full the tool_results
            // Decide on the fallback's first real message, not on its retry
            // notices: one that failed too replaces nothing, so the partial
            // reply stays; only a real replacement retracts it.
            const fallbackPending =
              streamingFallbackOccured && message.type !== 'system'
            if (fallbackPending) streamingFallbackOccured = false
            if (
              fallbackPending &&
              !(message.type === 'assistant' && message.isApiErrorMessage)
            ) {
              // Yield tombstones for orphaned messages so they're removed from UI and transcript.
              // These partial messages (especially thinking blocks) have invalid signatures
              // that would cause "thinking blocks cannot be modified" API errors.
              for (const msg of assistantMessages) {
                yield { type: 'tombstone' as const, message: msg }
              }

              assistantMessages.length = 0
              toolResults.length = 0
              toolUseBlocks.length = 0
              needsFollowUp = false
              lastAssistantWithheld = false

              // Discard pending results from the failed streaming attempt and create
              // a fresh executor. This prevents orphan tool_results (with old tool_use_ids)
              // from being yielded after the fallback response arrives.
              if (streamingToolExecutor) {
                streamingToolExecutor.discard()
                streamingToolExecutor = new StreamingToolExecutor(
                  toolUseContext.options.tools,
                  canUseTool,
                  toolUseContext,
                )
              }
            }
            // Backfill tool_use inputs on a cloned message before yield so
            // SDK stream output and transcript serialization see legacy/derived
            // fields. The original `message` is left untouched for
            // assistantMessages.push below — it flows back to the API and
            // mutating it would break prompt caching (byte mismatch).
            let yieldMessage: typeof message = message
            if (message.type === 'assistant') {
              let clonedContent: typeof message.message.content | undefined
              for (let i = 0; i < message.message.content.length; i++) {
                const block = message.message.content[i]!
                if (
                  block.type === 'tool_use' &&
                  typeof block.input === 'object' &&
                  block.input !== null
                ) {
                  const tool = findToolByName(
                    toolUseContext.options.tools,
                    block.name,
                  )
                  if (tool?.backfillObservableInput) {
                    const originalInput = block.input as Record<string, unknown>
                    const inputCopy = { ...originalInput }
                    // Runs outside any tool's error boundary, so a throw here
                    // (e.g. a NUL byte in file_path) would end the whole turn.
                    // Yield the input as sent; toolExecution then fails just
                    // this call with a tool_result error.
                    try {
                      tool.backfillObservableInput(inputCopy)
                    } catch (error) {
                      if (error instanceof NullBytePathError) {
                        logForDebugging(
                          `${tool.name}: backfillObservableInput met a path expandPath refuses (null byte); passing the tool input on as the model sent it`,
                        )
                      } else {
                        logError(error)
                      }
                      continue
                    }
                    // Only yield a clone when backfill ADDED fields; skip if
                    // it only OVERWROTE existing ones (e.g. file tools
                    // expanding file_path). Overwrites change the serialized
                    // transcript on resume,
                    // while adding nothing the SDK stream needs — hooks get
                    // the expanded path via toolExecution.ts separately.
                    const addedFields = Object.keys(inputCopy).some(
                      k => !(k in originalInput),
                    )
                    if (addedFields) {
                      clonedContent ??= [...message.message.content]
                      clonedContent[i] = { ...block, input: inputCopy }
                    }
                  }
                }
              }
              if (clonedContent) {
                yieldMessage = {
                  ...message,
                  message: { ...message.message, content: clonedContent },
                }
              }
            }
            if (
              message.type === 'assistant' &&
              message.apiError === SCHEMA_ENFORCEMENT_FAILED
            ) {
              // The schema failed after partial content may have streamed.
              // Retract that response and never carry its calls into the next turn.
              schemaFailureAfterToolStart =
                streamingToolExecutor !== null && toolUseBlocks.length > 0
              for (const msg of assistantMessages) {
                yield { type: 'tombstone' as const, message: msg }
              }
              assistantMessages.length = 0
              toolResults.length = 0
              toolUseBlocks.length = 0
              needsFollowUp = false
              lastAssistantWithheld = false
              streamingToolExecutor?.discard('streaming_fallback')
              streamingToolExecutor = null
            }

            // Withhold recoverable errors (prompt-too-long, max-output-tokens)
            // until we know whether recovery (reactive
            // compact / truncation retry) can succeed. Still pushed to
            // assistantMessages so the recovery checks below find them.
            let withheld = false

            if (
              reactiveRecoveryEnabled &&
              (reactiveCompact.isWithheldPromptTooLong(message) ||
                reactiveCompact.isWithheldMediaSizeError(message))
            ) {
              withheld = true
            }
            if (isWithheldMaxOutputTokens(message)) {
              withheld = true
            }
            if (refusalRetryEnabled && isRefusalMessage(message)) {
              withheld = true
            }
            if (
              message.type === 'assistant' &&
              message.apiError === SCHEMA_ENFORCEMENT_FAILED &&
              !schemaFailureAfterToolStart &&
              !state.hasRetriedSchemaFailure
            ) {
              // Discarded automatically; the post-loop retry branch resends
              // the request once. A second failure is surfaced normally.
              withheld = true
            }
            if (
              message.type === 'assistant' &&
              message.rejectedImages &&
              !state.hasRetriedRejectedImages &&
              !needsFollowUp
            ) {
              withheld = true
            }
            if (!withheld) {
              yield yieldMessage
            }
            if (message.type === 'assistant') {
              lastAssistantWithheld = withheld
              assistantMessages.push(message)

              const msgToolUseBlocks = message.message.content.filter(
                content => content.type === 'tool_use',
              ) as ToolUseBlock[]
              if (msgToolUseBlocks.length > 0) {
                toolUseBlocks.push(...msgToolUseBlocks)
                needsFollowUp = true
              }

              if (
                streamingToolExecutor &&
                !toolUseContext.abortController.signal.aborted
              ) {
                for (const toolBlock of msgToolUseBlocks) {
                  streamingToolExecutor.addTool(toolBlock, message)
                }
              }
            }

            if (
              streamingToolExecutor &&
              !toolUseContext.abortController.signal.aborted
            ) {
              for (const result of streamingToolExecutor.getCompletedResults()) {
                if (result.message) {
                  yield result.message
                  toolResults.push(
                    ...normalizeMessagesForAPI(
                      [result.message],
                      toolUseContext.options.tools,
                    ).filter(_ => _.type === 'user'),
                  )
                }
                if (result.newContext) {
                  updatedToolUseContext = {
                    ...result.newContext,
                    queryTracking,
                  }
                }
              }
            }
          }
          if (streamingFallbackOccured) {
            streamingFallbackOccured = false
            for (const msg of assistantMessages) {
              yield { type: 'tombstone' as const, message: msg }
            }
            assistantMessages.length = 0
            toolResults.length = 0
            toolUseBlocks.length = 0
            needsFollowUp = false
            lastAssistantWithheld = false
            if (streamingToolExecutor) {
              streamingToolExecutor.discard()
              streamingToolExecutor = new StreamingToolExecutor(
                toolUseContext.options.tools,
                canUseTool,
                toolUseContext,
              )
            }
          }
          queryCheckpoint('query_api_streaming_end')
        } catch (innerError) {
          if (streamingFallbackOccured && assistantMessages.length > 0) {
            streamingFallbackOccured = false
            for (const msg of assistantMessages) {
              yield { type: 'tombstone' as const, message: msg }
            }
            assistantMessages.length = 0
            toolResults.length = 0
            toolUseBlocks.length = 0
            needsFollowUp = false
            lastAssistantWithheld = false
          }
          if (innerError instanceof FallbackTriggeredError && remainingFallbackModel) {
            // Fallback was triggered - switch model and retry
            currentModel = remainingFallbackModel
            if (requestCanEndWithSchemaFailure(currentModel)) {
              streamingToolExecutor?.discard('streaming_fallback')
              streamingToolExecutor = null
            }
            fallbackChain = fallbackChain.filter(m => m !== currentModel)
            remainingFallbackModel = fallbackChain[0]
            attemptWithFallback = true

            // The retry resends the request without this attempt's partial
            // output, so retract it — same as the streaming-fallback path above.
            for (const msg of assistantMessages) {
              yield { type: 'tombstone' as const, message: msg }
            }
            assistantMessages.length = 0
            toolResults.length = 0
            toolUseBlocks.length = 0
            needsFollowUp = false
            lastAssistantWithheld = false

            // Update tool use context with new model. Copy instead of
            // mutating options in place — options is shared by reference with
            // the caller (REPL state), and an in-place write changes the
            // caller's model mid-turn.
            toolUseContext = {
              ...toolUseContext,
              options: {
                ...toolUseContext.options,
                mainLoopModel: currentModel,
              },
            }
            updatedToolUseContext = toolUseContext

            // Discard pending results from the failed attempt and create a
            // fresh executor — after the context update above, so the new
            // executor captures the fallback model. This prevents orphan
            // tool_results (with old tool_use_ids) from leaking into the retry.
            if (streamingToolExecutor) {
              streamingToolExecutor.discard()
              streamingToolExecutor = new StreamingToolExecutor(
                toolUseContext.options.tools,
                canUseTool,
                toolUseContext,
              )
            }

            // Thinking signatures are model-bound: replaying a protected-thinking
            // block (e.g. capybara) to an unprotected fallback (e.g. opus) 400s.
            // Strip before retry so the fallback model gets clean history.


            // Yield system message about fallback — use 'warning' level so
            // users see the notification without needing verbose mode
            yield createSystemMessage(
              `Switched to ${renderModelName(innerError.fallbackModel)} due to high demand for ${renderModelName(innerError.originalModel)}`,
              'warning',
            )

            continue
          }
          throw innerError
        }
      }
    } catch (error) {
      const accounting = accountGoalUsage({
        assistantMessages,
        getAppState: toolUseContext.getAppState,
        setAppState: setGoalState,
        goalAtTurnStart: goalForAccounting,
        includeModelNotice: false,
      })
      if (accounting.userNotice) yield accounting.userNotice
      logError(error)
      const errorMessage =
        error instanceof Error ? error.message : String(error)

      // Consume the previous turn's tool-use summary before the error
      // returns below — otherwise the already-resolved Haiku result is
      // silently dropped. (The promise has .catch(() => null) attached at
      // creation, so awaiting here cannot throw.)
      if (pendingToolUseSummary) {
        const summary = await pendingToolUseSummary
        if (summary) {
          yield summary
        }
      }

      // Handle image size/resize errors with user-friendly messages
      if (
        error instanceof ImageSizeError ||
        error instanceof ImageResizeError
      ) {
        yield createAssistantAPIErrorMessage({
          content: error.message,
        })
        return { reason: 'image_error' }
      }

      // Generally queryModelWithStreaming should not throw errors but instead
      // yield them as synthetic assistant messages. However if it does throw
      // due to a bug, we may end up in a state where we have already emitted
      // a tool_use block but will stop before emitting the tool_result.
      // Tool results already yielded by the streaming executor this turn are
      // excluded — a second tool_result for the same id would 400 next turn.
      const answeredToolUseIds = new Set<string>()
      for (const result of toolResults) {
        if (result.type === 'user' && Array.isArray(result.message.content)) {
          for (const block of result.message.content) {
            if (block.type === 'tool_result') {
              answeredToolUseIds.add(block.tool_use_id)
            }
          }
        }
      }
      yield* yieldMissingToolResultBlocks(
        assistantMessages,
        errorMessage,
        answeredToolUseIds,
      )

      // Surface the real error instead of a misleading "[Request interrupted
      // by user]" — this path is a model/runtime failure, not a user action.
      // SDK consumers were seeing phantom interrupts on e.g. Node 18's missing
      // Array.prototype.with(), masking the actual cause.
      yield createAssistantAPIErrorMessage({
        content: errorMessage,
      })
      return { reason: 'model_error', error }
    }

    // Execute post-sampling hooks after model response is complete
    if (assistantMessages.length > 0) {
      void executePostSamplingHooks(
        [...messagesForQuery, ...assistantMessages],
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
      )
    }

    // We need to handle a streaming abort before anything else.
    // When using streamingToolExecutor, we must consume getRemainingResults() so the
    // executor can generate synthetic tool_result blocks for queued/in-progress tools.
    // Without this, tool_use blocks would lack matching tool_result blocks.
    if (toolUseContext.abortController.signal.aborted) {
      const accounting = accountGoalUsage({
        assistantMessages,
        getAppState: toolUseContext.getAppState,
        setAppState: setGoalState,
        goalAtTurnStart: goalForAccounting,
        includeModelNotice: false,
      })
      if (accounting.userNotice) yield accounting.userNotice

      if (streamingToolExecutor) {
        // Consume remaining results - executor generates synthetic tool_results for
        // aborted tools since it checks the abort signal in executeTool()
        for await (const update of streamingToolExecutor.getRemainingResults()) {
          if (update.message) {
            yield update.message
          }
        }
      } else {
        yield* yieldMissingToolResultBlocks(
          assistantMessages,
          isTurnEndedForMessage(toolUseContext.abortController.signal)
            ? TURN_ENDED_FOR_MESSAGE_TOOL_RESULT
            : 'Interrupted by user',
        )
      }
      yield* yieldInterruptionNotice(toolUseContext, { toolUse: false })
      return { reason: 'aborted_streaming' }
    }

    // Yield tool use summary from previous turn — haiku (~1s) resolved during model streaming (5-30s)
    if (pendingToolUseSummary) {
      const summary = await pendingToolUseSummary
      if (summary) {
        yield summary
      }
    }

    if (!needsFollowUp) {
      const goalAccounting = accountGoalUsage({
        assistantMessages,
        getAppState: toolUseContext.getAppState,
        setAppState: setGoalState,
        goalAtTurnStart: goalForAccounting,
        includeModelNotice: false,
      })
      if (goalAccounting.userNotice) {
        yield goalAccounting.userNotice
      }
      const accountedGoal = toolUseContext.getAppState().goal
      if (goalForAccounting?.status === 'active' && isSameGoal(accountedGoal, goalForAccounting) && accountedGoal?.status === 'budget_limited') {
        return { reason: 'completed' }
      }
    }

    // Refusal recovery: the streaming loop withheld the refusal. Retry once
    // on the same model, keeping the partial response and telling the model
    // why it stopped. If tool calls were already dispatched, the retry would
    // need their results reconciled first — surface the refusal as before.
    const refusal = assistantMessages.at(-1)
    if (refusalRetryEnabled && isRefusalMessage(refusal)) {
      if (!needsFollowUp) {
        yield createSystemMessage(
          `${renderModelName(currentModel)}'s safeguards stopped the response above \u00b7 continuing once with that noted`,
          'warning',
        )
        const refusalNudge = createUserMessage({
          content: REFUSAL_RETRY_NUDGE,
          isMeta: true,
        })
        yield refusalNudge
        state = nextState(state, {
          messages: [
            ...messagesForQuery,
            ...assistantMessages.filter(msg => msg !== refusal),
            refusalNudge,
          ],
          toolUseContext,
          autoCompactTracking: tracking,
          hasRetriedRefusal: true,
          transition: { reason: 'refusal_retry' },
        })
        continue
      }
      yield refusal
    }

    // Schema-enforcement failure recovery: the streaming loop discarded the
    // partial response and withheld the error. Resend the same request once,
    // and surface the error only if the retry fails.
    const schemaFailure = assistantMessages.at(-1)
    if (
      !needsFollowUp &&
      !schemaFailureAfterToolStart &&
      !state.hasRetriedSchemaFailure &&
      schemaFailure?.type === 'assistant' &&
      schemaFailure.apiError === SCHEMA_ENFORCEMENT_FAILED
    ) {
      state = nextState(state, {
        messages: messagesForQuery,
        toolUseContext,
        autoCompactTracking: tracking,
        hasRetriedSchemaFailure: true,
        transition: { reason: 'schema_enforcement_failed_retry' },
      })
      continue
    }

    // Rejected-image recovery: record which images were refused, so this retry
    // and every later request leave them out, and resend once.
    const imageFailure = assistantMessages.at(-1)
    if (
      !needsFollowUp &&
      !state.hasRetriedRejectedImages &&
      imageFailure?.rejectedImages
    ) {
      const { rejectedImages } = imageFailure
      const cause =
        'model' in rejectedImages
          ? `${renderModelName(currentModel)} does not accept images`
          : 'the provider could not process them'
      const notice = `Images left out of the conversation: ${cause}`
      yield { ...createSystemMessage(notice, 'warning'), tag: 'rejected_images' }
      if (toolUseContext.options.isNonInteractiveSession && !toolUseContext.agentId) {
        process.stderr.write(`${notice}\n`)
      }
      const imageNote = {
        ...createUserMessage({
          content: `The images marked "[Image left out: ...]" above were not sent to you, because ${cause}. You cannot see them; say so if the task depends on them.`,
          isMeta: true,
        }),
        rejectedImages,
      }
      yield imageNote
      state = nextState(state, {
        messages: [...messagesForQuery, imageNote],
        toolUseContext,
        autoCompactTracking: tracking,
        hasRetriedRejectedImages: true,
        transition: { reason: 'rejected_images_retry' },
      })
      continue
    }

    if (!needsFollowUp) {
      const lastMessage = assistantMessages.at(-1)

      // Prompt-too-long recovery: the streaming loop withheld the error.
      // Try reactive compact once; repeated overflows surface the error.
      const isWithheldContextOverflow =
        lastMessage?.type === 'assistant' &&
        lastMessage.isApiErrorMessage &&
        isPromptTooLongMessage(lastMessage)
      // Media-size rejections (image/PDF/many-image) are recoverable via
      // reactive compact's strip-retry. If the oversized
      // media survives compaction, hasAttemptedReactiveCompact stops a
      // spiral and the error surfaces.
      const isWithheldMedia =
        reactiveRecoveryEnabled &&
        reactiveCompact.isWithheldMediaSizeError(lastMessage)
      if (isWithheldContextOverflow || isWithheldMedia) {
        // Reactive compaction counts toward the rapid-refill breaker like the
        // proactive path: a context that overflows again within a few turns of
        // every compact can't be saved by one more summary.
        const consecutiveRapidRefills = countConsecutiveRapidRefills(tracking)
        if (
          reactiveRecoveryEnabled &&
          !hasAttemptedReactiveCompact &&
          consecutiveRapidRefills >= rapidRefillLimit(tracking)
        ) {
          const thrashing = createAssistantAPIErrorMessage({
            content: AUTOCOMPACT_THRASHING_MESSAGE,
            error: 'invalid_request',
          })
          yield thrashing
          void executeStopFailureHooks(thrashing, toolUseContext)
          return { reason: 'rapid_refill_breaker' }
        }

        const compacted = await reactiveCompact.tryReactiveCompact({
          hasAttempted: hasAttemptedReactiveCompact,
          querySource,
          aborted: toolUseContext.abortController.signal.aborted,
          messages: messagesForQuery,
          cacheSafeParams: {
            systemPrompt,
            userContext,
            systemContext,
            toolUseContext: currentModel === toolUseContext.options.mainLoopModel
              ? toolUseContext
              : { ...toolUseContext, options: { ...toolUseContext.options, mainLoopModel: currentModel } },
            forkContextMessages: messagesForQuery,
          },
          error: lastMessage,
        })

        if (compacted) {
          // task_budget: same carryover as the proactive path above.
          // messagesForQuery still holds the pre-compact array here (the
          // 413-failed attempt's input).
          if (params.taskBudget) {
            const preCompactContext =
              finalContextTokensFromLastResponse(messagesForQuery)
            taskBudgetRemaining = Math.max(
              0,
              (taskBudgetRemaining ?? params.taskBudget.total) -
                preCompactContext,
            )
          }

          const postCompactMessages = buildPostCompactMessages(compacted)
          microcompactTokensFreed = 0
          for (const msg of postCompactMessages) {
            yield msg
          }
          state = nextState(state, {
            messages: postCompactMessages,
            toolUseContext,
            autoCompactTracking: {
              compacted: true,
              turnId: deps.uuid(),
              turnCounter: 0,
              consecutiveFailures: 0,
              consecutiveRapidRefills,
              compactFreedRoom: compactFreedRoom(
                messagesForQuery,
                postCompactMessages,
              ),
            },
            hasAttemptedReactiveCompact: true,
            transition: { reason: 'reactive_compact_retry' },
          })
          continue
        }

        // Interrupted during recovery: the overflow is moot. End the turn like
        // every other interrupt rather than surfacing an error that tells the
        // user to compact.
        if (toolUseContext.abortController.signal.aborted) {
          yield* yieldInterruptionNotice(toolUseContext, { toolUse: false })
          return { reason: 'aborted_streaming' }
        }

        // No recovery — surface the withheld error and exit. Re-yield only
        // if the stream loop actually withheld it (runtime-gated predicates
        // may have let it through already — re-yielding then duplicates the
        // error). Do NOT fall through to stop hooks: the model never
        // produced a valid response, so hooks have nothing meaningful to
        // evaluate. Running stop hooks on prompt-too-long creates a death
        // spiral: error → hook blocking → retry → error → … (the hook
        // injects more tokens each cycle).
        if (lastMessage) {
          if (lastAssistantWithheld) {
            yield lastMessage
          }
          void executeStopFailureHooks(lastMessage, toolUseContext)
        }
        return { reason: isWithheldMedia ? 'image_error' : 'prompt_too_long' }
      }

      // Check for max_output_tokens and inject recovery message. The error
      // was withheld from the stream above; only surface it if recovery
      // exhausts.
      if (isWithheldMaxOutputTokens(lastMessage)) {
        // Escalating retry: if we used the capped 8k default and hit the
        // limit, retry the SAME request at a higher cap — no meta message, no
        // multi-turn dance. This fires once per turn (guarded by the
        // override check), then falls through to multi-turn recovery if
        // the escalated request also hits the cap.
        const modelLimits = getModelMaxOutputTokens(currentModel)
        const escalatedMaxTokens =
          modelLimits.default <= 32_000 && modelLimits.upperLimit >= 128_000
            ? 128_000
            : undefined
        if (
          escalatedMaxTokens !== undefined &&
          maxOutputTokensOverride === undefined &&
          !process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS
        ) {
          state = nextState(state, {
            messages: messagesForQuery,
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensOverride: escalatedMaxTokens,
            transition: { reason: 'max_output_tokens_escalate' },
          })
          continue
        }

        if (maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY_LIMIT) {
          const recoveryMessage = createUserMessage({
            content:
              querySource === 'compact' && maxOutputTokensRecoveryCount === MAX_OUTPUT_TOKENS_RECOVERY_LIMIT - 1
                ? RESTATE_SUMMARY_NUDGE
                : `Output token limit hit. Resume directly — no apology, no recap of what you were doing. ` +
                  `Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.`,
            isMeta: true,
          })
          yield recoveryMessage

          state = nextState(state, {
            messages: [
              ...messagesForQuery,
              ...assistantMessages,
              recoveryMessage,
            ],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: maxOutputTokensRecoveryCount + 1,
            // Keep the escalated cap through multi-turn recovery. Letting it
            // reset re-arms the escalate branch above on the next iteration,
            // burning a wasted capped-default call per recovery round
            // (escalate → fail → recovery resets → capped retry → escalate
            // again …). Caller-supplied overrides still reset (unchanged
            // pre-escalate behavior).
            maxOutputTokensOverride:
              maxOutputTokensOverride === ESCALATED_MAX_TOKENS ||
              maxOutputTokensOverride === 128_000
                ? maxOutputTokensOverride
                : undefined,
            transition: {
              reason: 'max_output_tokens_recovery',
              attempt: maxOutputTokensRecoveryCount + 1,
            },
          })
          continue
        }

        // Recovery exhausted — surface the withheld error now.
        yield lastMessage
      }

      if (
        lastMessage?.truncatedAfterOutput &&
        (toolUseContext.agentId || toolUseContext.options.isNonInteractiveSession) &&
        maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY_LIMIT
      ) {
        const resumeMessage = createUserMessage({
          content: toolUseContext.agentId ? TRUNCATED_REWRITE_PROMPT : TRUNCATED_RESUME_PROMPT,
          isMeta: true,
        })
        yield resumeMessage
        state = nextState(state, {
          messages: [
            ...messagesForQuery,
            ...assistantMessages.filter(message => !message.isApiErrorMessage),
            resumeMessage,
          ],
          toolUseContext,
          autoCompactTracking: tracking,
          maxOutputTokensRecoveryCount: maxOutputTokensRecoveryCount + 1,
          transition: { reason: 'truncated_response_recovery', attempt: maxOutputTokensRecoveryCount + 1 },
        })
        continue
      }

      if (
        lastMessage?.isApiErrorMessage &&
        !hasRetriedThinkingSignature &&
        isThinkingRejection(JSON.stringify(lastMessage.message.content))
      ) {
        hasRetriedThinkingSignature = true
        yield { type: 'tombstone' as const, message: lastMessage }
        const strippedMessages = stripSignatureBlocks(messagesForQuery)
        const recovery = {
          ...createSystemMessage(
            'Recovered from an invalid thinking signature; earlier reasoning was discarded.',
            'warning',
          ),
          subtype: 'thinking_signature_recovery',
          signatureStripMessageUuids: messagesForQuery
            .filter((message, index) => message !== strippedMessages[index])
            .map(message => message.uuid),
        }
        yield recovery
        state = nextState(state, {
          messages: [...strippedMessages, recovery],
          toolUseContext,
          autoCompactTracking: tracking,
          transition: { reason: 'thinking_signature_retry' },
        })
        continue
      }

      if (
        lastMessage?.isApiErrorMessage &&
        !hasRetriedEmptyText &&
        EMPTY_TEXT_BLOCK_ERROR.test(JSON.stringify(lastMessage.message.content))
      ) {
        const cleanedMessages = stripEmptyTextBlocks(messagesForQuery)
        const didChange =
          cleanedMessages.length !== messagesForQuery.length ||
          cleanedMessages.some((msg, idx) => msg !== messagesForQuery[idx])
        if (didChange) {
          hasRetriedEmptyText = true
          yield { type: 'tombstone' as const, message: lastMessage }
          const recovery = {
            ...createSystemMessage(
              'Recovered from an empty text block in earlier history.',
              'warning',
            ),
            subtype: 'empty_text_recovery',
          }
          yield recovery
          state = nextState(state, {
            messages: [...cleanedMessages, recovery],
            toolUseContext,
            autoCompactTracking: tracking,
            transition: { reason: 'empty_text_retry' },
          })
          continue
        }
      }

      // Skip stop hooks when the last message is an API error (rate limit,
      // prompt-too-long, auth failure, etc.). The model never produced a
      // real response — hooks evaluating it create a death spiral:
      // error → hook blocking → retry → error → …
      if (lastMessage?.isApiErrorMessage) {
        void executeStopFailureHooks(lastMessage, toolUseContext)
        return { reason: 'api_error', failure: goalFailureCategory(lastMessage) }
      }

      // stop_reason says a tool call follows, but none parsed (leaked or
      // malformed call). Ending here drops the action the model announced.
      if (lastMessage?.message.stop_reason === 'tool_use') {
        if (state.malformedToolUseRetryCount < MAX_MALFORMED_TOOL_USE_RETRIES) {
          for (const msg of assistantMessages) {
            yield { type: 'tombstone' as const, message: msg }
          }
          const retryNudge = createUserMessage({
            content:
              'The previous response failed to produce a valid tool call. Please retry the tool call now.',
            isMeta: true,
          })
          yield retryNudge
          state = nextState(state, {
            messages: [...messagesForQuery, retryNudge],
            toolUseContext,
            autoCompactTracking: tracking,
            malformedToolUseRetryCount: state.malformedToolUseRetryCount + 1,
            transition: { reason: 'malformed_tool_use_retry' },
          })
          continue
        }
        yield createAssistantAPIErrorMessage({
          content:
            "The model's tool call could not be parsed (retry also failed).",
        })
        return { reason: 'malformed_tool_use_exhausted' }
      }

      if (
        isEmptyAssistantTurn(assistantMessages) &&
        !calledStructuredOutputSinceLastPrompt(messagesForQuery)
      ) {
        if (
          !state.hasRetriedEmptyResponse &&
          querySource !== 'compact' &&
          !isBackgroundForkQuerySource(querySource)
        ) {
          // The retry is sent without the empty response, so retract it too.
          for (const msg of assistantMessages) {
            yield { type: 'tombstone' as const, message: msg }
          }
          const emptyNudge = createUserMessage({
            content:
              '[Your previous response had no visible output. Please continue and produce a user-visible response.]',
            isMeta: true,
          })
          yield emptyNudge
          state = nextState(state, {
            messages: [...messagesForQuery, emptyNudge],
            toolUseContext,
            autoCompactTracking: tracking,
            hasRetriedEmptyResponse: true,
            transition: { reason: 'empty_response_retry' },
          })
          continue
        }
        yield createAssistantAPIErrorMessage({
          content: EMPTY_RESPONSE_MESSAGE,
          error: 'empty_response',
        })
        return { reason: 'completed', failure: 'transient' }
      }

      // A subagent whose own agents are still running waits for their results
      // before stopping, so delegated work reports back to the agent that
      // asked for it. Skipped when no turn is left to read them: they then
      // reach the main thread once this agent's run finishes.
      if (
        toolUseContext.agentId &&
        !toolUseContext.abortController.signal.aborted &&
        !(maxTurns && turnCount + 1 > maxTurns)
      ) {
        const ownedResults = await waitForOwnedAgentNotifications(
          toolUseContext.agentId,
          toolUseContext.getAppState,
          toolUseContext.abortController.signal,
        )
        if (toolUseContext.abortController.signal.aborted) {
          yield* yieldInterruptionNotice(toolUseContext, { toolUse: false })
          return { reason: 'aborted_streaming' }
        }
        if (ownedResults.length > 0) {
          const notices = (await getQueuedCommandAttachments(ownedResults)).map(
            createAttachmentMessage,
          )
          for (const notice of notices) yield notice
          for (const cmd of ownedResults) {
            if (cmd.uuid) {
              consumedCommandUuids.push(cmd.uuid)
              notifyCommandLifecycle(cmd.uuid, 'started')
            }
          }
          state = nextState(state, {
            messages: [...messagesForQuery, ...assistantMessages, ...notices],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: 0,
            hasAttemptedReactiveCompact: false,
            stopHookBlockingCount: 0,
            turnCount: turnCount + 1,
            transition: { reason: 'owned_agent_results' },
          })
          continue
        }
      }

      // Ahead of the Stop hooks, so they run once, when the agent really stops.
      if (
        followUp &&
        !toolUseContext.abortController.signal.aborted &&
        !(maxTurns && turnCount + 1 > maxTurns)
      ) {
        const reply = assistantMessages
          .flatMap(m => m.message.content)
          .flatMap(block => (block.type === 'text' ? [block.text] : []))
          .join('\n')
        const content = followUp(reply)
        followUp = undefined
        if (content !== undefined) {
          const followUpMessage = createUserMessage({ content, isMeta: true })
          yield followUpMessage
          state = nextState(state, {
            messages: [...messagesForQuery, ...assistantMessages, followUpMessage],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: 0,
            malformedToolUseRetryCount: 0,
            hasRetriedEmptyResponse: false,
            hasAttemptedReactiveCompact: false,
            stopHookBlockingCount: 0,
            turnCount: turnCount + 1,
            transition: { reason: 'fork_follow_up' },
          })
          continue
        }
      }

      const stopHookResult = yield* deps.stopHooks(
        messagesForQuery,
        assistantMessages,
        systemPrompt,
        userContext,
        systemContext,
        toolUseContext,
        querySource,
        stopHookActive,
      )

      if (stopHookResult.preventContinuation) {
        return { reason: 'stop_hook_prevented' }
      }

      if (stopHookResult.blockingErrors.length > 0) {
        // Re-arm the reactive-compact single-shot guard (upstream parity): a
        // blocking continue is a turn boundary, so Stop-hook-driven sessions
        // that keep the session active must be able to compact again when a
        // LATER turn overflows. The burn risk this once caused (compact →
        // still too long → block → compact → …) is now bounded by
        // stopHookBlockingCount's cap below and the rapid-refill breaker at
        // the recovery site.
        const nextTurnCountOnBlock = turnCount + 1
        const blockCount = stopHookBlockingCount + 1
        // maxTurns still wins over the block cap (upstream order).
        if (maxTurns && nextTurnCountOnBlock > maxTurns) {
          yield createAttachmentMessage({
            type: 'max_turns_reached',
            maxTurns,
            turnCount: nextTurnCountOnBlock,
          })
          return { reason: 'max_turns', turnCount: nextTurnCountOnBlock }
        }
        // stop_hook_active is only advisory input to the hook process — a
        // hook that keeps blocking would otherwise loop the turn forever.
        // Cap consecutive blocking continues (ported from upstream 2.1.x,
        // default 8, CLAUDE_CODE_STOP_HOOK_BLOCK_CAP=0 disables).
        const blockCap = getStopHookBlockCap()
        if (blockCap > 0 && blockCount > blockCap) {
          yield createSystemMessage(
            `A hook blocked the turn from ending ${blockCount} consecutive times — overriding and ending turn. ` +
              `For Stop/SubagentStop hooks, check stop_hook_active in the input and return success while it's true. ` +
              `Set CLAUDE_CODE_STOP_HOOK_BLOCK_CAP to raise this limit.`,
            'warning',
          )
          return { reason: 'stop_hook_block_limit' }
        }
        state = nextState(state, {
          messages: [
            ...messagesForQuery,
            ...assistantMessages,
            ...stopHookResult.blockingErrors,
          ],
          toolUseContext,
          autoCompactTracking: tracking,
          maxOutputTokensRecoveryCount: 0,
          malformedToolUseRetryCount: 0,
          hasAttemptedReactiveCompact: false,
          stopHookActive: true,
          stopHookBlockingCount: blockCount,
          // Bump turnCount (upstream parity): a blocking continue IS a turn
          // boundary, and maxTurns must be able to win over the block cap.
          // The goal-prompt injection guard keys off state.transition, not
          // turnCount, so this doesn't re-inject.
          turnCount: nextTurnCountOnBlock,
          transition: { reason: 'stop_hook_blocking' },
        })
        continue
      }

      if (feature('TOKEN_BUDGET')) {
        const decision = checkTokenBudget(
          budgetTracker!,
          toolUseContext.agentId,
          getCurrentTurnTokenBudget(),
          getTurnOutputTokens(),
        )

        if (decision.action === 'continue') {
          incrementBudgetContinuationCount()
          logForDebugging(
            `Token budget continuation #${decision.continuationCount}: ${decision.pct}% (${decision.turnTokens.toLocaleString()} / ${decision.budget.toLocaleString()})`,
          )
          const budgetNudge = createUserMessage({
            content: decision.nudgeMessage,
            isMeta: true,
          })
          yield budgetNudge
          state = nextState(state, {
            messages: [...messagesForQuery, ...assistantMessages, budgetNudge],
            toolUseContext,
            autoCompactTracking: tracking,
            maxOutputTokensRecoveryCount: 0,
            hasAttemptedReactiveCompact: false,
            stopHookBlockingCount: 0,
            transition: { reason: 'token_budget_continuation' },
          })
          continue
        }

        if (decision.completionEvent) {
          if (decision.completionEvent.diminishingReturns) {
            logForDebugging(
              `Token budget early stop: diminishing returns at ${decision.completionEvent.pct}%`,
            )
          }
        }
      }

      const goal = toolUseContext.getAppState().goal
      const goalEvaluatorAction = decideGoalEvaluatorAction({
        goal,
        agentId: toolUseContext.agentId,
        permissionMode,
      })
      if (goalEvaluatorAction === 'run' && goal) {
        if (toolUseContext.abortController.signal.aborted) {
          yield* yieldInterruptionNotice(toolUseContext, { toolUse: false })
          return { reason: 'aborted_streaming' }
        }
        const currentGoal = normalizeGoal(goal)
        const verifyResult = currentGoal.verifyCommand
          ? await runGoalVerifyCommand({
              goal: currentGoal,
              signal: toolUseContext.abortController.signal,
            })
          : null
        if (toolUseContext.abortController.signal.aborted) {
          yield* yieldInterruptionNotice(toolUseContext, { toolUse: false })
          return { reason: 'aborted_streaming' }
        }
        if (!isSameGoal(toolUseContext.getAppState().goal, currentGoal)) return { reason: 'completed' }
        const evaluatorTasks = getGoalBackgroundTasks(toolUseContext.getAppState(), currentGoal)
        const { evaluation: initialEvaluation, evaluatorMessage } = await evaluateGoalCompletion({
          goal: currentGoal,
          messages: [...messagesForQuery, ...assistantMessages],
          signal: toolUseContext.abortController.signal,
          isNonInteractiveSession:
            toolUseContext.options.isNonInteractiveSession,
          verifyResult,
          backgroundTasks: evaluatorTasks,
        })
        const accountEvaluatorUsage = () =>
          evaluatorMessage
            ? accountGoalUsage({
                assistantMessages: [evaluatorMessage],
                getAppState: toolUseContext.getAppState,
                setAppState: toolUseContext.setAppState,
                includeModelNotice: false,
                goalAtTurnStart: currentGoal,
              })
            : null
        if (toolUseContext.abortController.signal.aborted) {
          const accounting = accountEvaluatorUsage()
          if (accounting?.userNotice) yield accounting.userNotice
          yield* yieldInterruptionNotice(toolUseContext, { toolUse: false })
          return { reason: 'aborted_streaming' }
        }
        if (!isSameGoal(toolUseContext.getAppState().goal, currentGoal)) return { reason: 'completed' }
        let evaluation = initialEvaluation
        if (evaluation?.achieved && getGoalBackgroundTasks(toolUseContext.getAppState(), currentGoal).some(task => !evaluatorTasks.some(initial => initial.id === task.id))) {
          evaluation = { ...evaluation, achieved: false, reason: 'Background work started during evaluation; check it before completing the goal.' }
        }
        const waitingFor = evaluation?.waitForTaskId
        if (
          waitingFor && evaluation && !evaluation.achieved && !evaluation.impossible && !evaluation.blocked &&
          evaluatorTasks.some(task => task.id === waitingFor) &&
          getGoalBackgroundTasks(toolUseContext.getAppState(), currentGoal).some(task => task.id === waitingFor)
        ) {
          const background = deferGoalForBackground({ goal: currentGoal, taskId: waitingFor, getAppState: toolUseContext.getAppState, setAppState: toolUseContext.setAppState })
          if (background.waiting) {
            const accounting = accountEvaluatorUsage()
            if (accounting?.userNotice) yield accounting.userNotice
            if (background.userNotice) yield background.userNotice
            const latest = toolUseContext.getAppState().goal
            if (!isSameGoal(latest, currentGoal) || latest?.status !== 'active') return { reason: 'completed' }
            if (!background.modelNotice) return { reason: 'goal_waiting', taskId: waitingFor }
            const nextTurnCount = turnCount + 1
            if (maxTurns && nextTurnCount > maxTurns) {
              yield createAttachmentMessage({ type: 'max_turns_reached', maxTurns, turnCount: nextTurnCount })
              return { reason: 'max_turns', turnCount: nextTurnCount }
            }
            yield background.modelNotice
            state = nextState(state, { messages: [...messagesForQuery, ...assistantMessages, background.modelNotice], toolUseContext, autoCompactTracking: tracking, turnCount: nextTurnCount, transition: { reason: 'goal_auto_continue' } })
            continue
          }
        }
        if (evaluation?.achieved) {
          const goalRuntimeDecision = applyGoalRuntimeEvaluation({
            evaluation,
            setAppState: toolUseContext.setAppState,
            goal: currentGoal,
            madeProgress: usedToolsForGoal,
          })
          let yieldedFinalUsageNotice = false
          const evaluatorAccounting = accountEvaluatorUsage()
          if (evaluatorAccounting?.userNotice) {
            yieldedFinalUsageNotice = true
            yield evaluatorAccounting.userNotice
          }
          if (!yieldedFinalUsageNotice && goalRuntimeDecision.userNotice) {
            yield goalRuntimeDecision.userNotice
          }
        } else {
          const evaluatorAccounting = accountEvaluatorUsage()
          if (evaluatorAccounting?.userNotice) {
            yield evaluatorAccounting.userNotice
          }
        }
        if (!evaluation) {
          // An unparseable verdict retries like an outage; without a wake scheduler
          // (non-interactive) it pauses with a notice instead of staying silent.
          const category = evaluatorMessage?.isApiErrorMessage
            ? goalFailureCategory(evaluatorMessage)
            : toolUseContext.options.isNonInteractiveSession ? 'other' : 'transient'
          const notice = applyGoalTurnFailure({ category, goal: currentGoal, setAppState: toolUseContext.setAppState, isNonInteractiveSession: toolUseContext.options.isNonInteractiveSession, managedAuth: category === 'auth' && isManagedOAuthContext() && isAnthropicAuthEnabled() })
          if (notice) yield notice
        }
        if (evaluation && !evaluation.achieved) {
          const nextTurnCount = turnCount + 1
          const latestGoal = toolUseContext.getAppState().goal
          if (
            maxTurns &&
            nextTurnCount > maxTurns &&
            latestGoal &&
            normalizeGoal(latestGoal).status === 'active'
          ) {
            const now = Date.now()
            toolUseContext.setAppState(prev => {
              if (!prev.goal || !isSameGoal(prev.goal, currentGoal)) return prev
              const current = normalizeGoal(prev.goal)
              if (current.status !== 'active') return prev
              return {
                ...prev,
                goal: recordGoalEvaluatorResult({
                  goal: current,
                  reason: evaluation.reason,
                  now,
                }),
              }
            })
            yield createAttachmentMessage({
              type: 'max_turns_reached',
              maxTurns,
              turnCount: nextTurnCount,
            })
            return { reason: 'max_turns', turnCount: nextTurnCount }
          }
          const goalRuntimeDecision = applyGoalRuntimeEvaluation({
            evaluation,
            setAppState: toolUseContext.setAppState,
            goal: currentGoal,
            madeProgress: usedToolsForGoal,
          })
          if (goalRuntimeDecision.userNotice) {
            yield goalRuntimeDecision.userNotice
          }
          if (toolUseContext.getAppState().goal?.stopReason === 'blocked') return { reason: 'goal_blocked' }
          if (goalRuntimeDecision.action === 'continue') {
            if (toolUseContext.abortController.signal.aborted) {
              yield* yieldInterruptionNotice(toolUseContext, { toolUse: false })
              return { reason: 'aborted_streaming' }
            }
            usedToolsForGoal = false
            yield goalRuntimeDecision.modelNotice
            state = nextState(state, {
              messages: [
                ...messagesForQuery,
                ...assistantMessages,
                goalRuntimeDecision.modelNotice,
              ],
              toolUseContext,
              autoCompactTracking: tracking,
              maxOutputTokensRecoveryCount: 0,
              hasAttemptedReactiveCompact: false,
              stopHookBlockingCount: 0,
              turnCount: nextTurnCount,
              transition: { reason: 'goal_auto_continue' },
            })
            continue
          }
        }
      }

      // SendMessage can arrive during the final text response or Stop hooks,
      // after the last tool boundary drained this agent's inbox. Check and
      // close receipt in one synchronous update, before generator return can
      // yield to a sender. The outer finally also closes abnormal exits.
      if (toolUseContext.agentId) {
        updateTaskState(toolUseContext.agentId, toolUseContext.setAppStateForTasks ?? toolUseContext.setAppState, task =>
          isPanelAgentTask(task) && task.status === 'running' && !task.isFinishing &&
          (task.pendingMessages.length === 0 || toolUseContext.abortController.signal.aborted || (maxTurns && turnCount + 1 > maxTurns))
            ? { ...task, isFinishing: true }
            : task,
        )
      }
      const agentTask = toolUseContext.agentId
        ? toolUseContext.getAppState().tasks[toolUseContext.agentId]
        : undefined
      if (
        isPanelAgentTask(agentTask) &&
        agentTask.pendingMessages.length > 0 &&
        !toolUseContext.abortController.signal.aborted
      ) {
        const nextTurnCount = turnCount + 1
        if (maxTurns && nextTurnCount > maxTurns) {
          // Save accepted input as unanswered continuation context. Do not call
          // the model beyond the turn cap; an explicit resume can consume it.
          for (const notice of getAgentPendingMessageAttachments(toolUseContext).map(createAttachmentMessage)) {
            yield notice
          }
          yield createAttachmentMessage({ type: 'max_turns_reached', maxTurns, turnCount: nextTurnCount })
          return { reason: 'max_turns', turnCount: nextTurnCount }
        }
        const notices = getAgentPendingMessageAttachments(toolUseContext).map(createAttachmentMessage)
        for (const notice of notices) yield notice
        state = nextState(state, {
          messages: [...messagesForQuery, ...assistantMessages, ...notices],
          toolUseContext,
          autoCompactTracking: tracking,
          maxOutputTokensRecoveryCount: 0,
          malformedToolUseRetryCount: 0,
          hasRetriedEmptyResponse: false,
          hasAttemptedReactiveCompact: false,
          stopHookActive: false,
          stopHookBlockingCount: 0,
          turnCount: nextTurnCount,
          transition: { reason: 'agent_pending_messages' },
        })
        continue
      }

      return { reason: 'completed' }
    }

    // A max_output_tokens error was withheld during streaming but this
    // response also contains complete tool_use blocks, so the multi-turn
    // recovery above (gated on !needsFollowUp) never runs. Continuing into
    // tool execution is correct — but without this notice the user gets no
    // signal that the response was truncated.
    if (assistantMessages.some(isWithheldMaxOutputTokens)) {
      yield createSystemMessage(
        'Output token limit hit mid-response; continuing with the completed tool calls.',
        'warning',
      )
    }

    let shouldPreventContinuation = false

    queryCheckpoint('query_tool_execution_start')

    if (streamingToolExecutor) {
    } else {
    }

    const toolUpdates = streamingToolExecutor
      ? streamingToolExecutor.getRemainingResults()
      : runTools(toolUseBlocks, assistantMessages, canUseTool, toolUseContext)

    for await (const update of toolUpdates) {
      if (update.message) {
        yield update.message

        if (
          update.message.type === 'attachment' &&
          update.message.attachment.type === 'hook_stopped_continuation'
        ) {
          shouldPreventContinuation = true
        }

        toolResults.push(
          ...normalizeMessagesForAPI(
            [update.message],
            toolUseContext.options.tools,
          ).filter(_ => _.type === 'user'),
        )
      }
      if (update.newContext) {
        updatedToolUseContext = {
          ...update.newContext,
          queryTracking,
        }
      }
    }
    queryCheckpoint('query_tool_execution_end')
    usedToolsForGoal ||= toolResults.some(message =>
      message.type === 'user' &&
      Array.isArray(message.message.content) &&
      message.message.content.some(block =>
        block.type === 'tool_result' && block.is_error !== true,
      ),
    )

    const goalAccounting = accountGoalUsage({
      assistantMessages,
      getAppState: toolUseContext.getAppState,
      setAppState: setGoalState,
      includeModelNotice: !toolUseContext.agentId,
      goalAtTurnStart: goalForAccounting,
    })
    if (goalAccounting.userNotice) {
      yield goalAccounting.userNotice
    }
    if (goalAccounting.modelNotice) {
      yield goalAccounting.modelNotice
      toolResults.push(goalAccounting.modelNotice)
    }

    // Generate tool use summary after tool batch completes — passed to next recursive call
    let nextPendingToolUseSummary:
      | Promise<ToolUseSummaryMessage | null>
      | undefined
    if (
      config.gates.emitToolUseSummaries &&
      toolUseBlocks.length > 0 &&
      !toolUseContext.abortController.signal.aborted &&
      !toolUseContext.agentId // subagents don't surface in mobile UI — skip the Haiku call
    ) {
      // Extract the last assistant text block for context
      const lastAssistantMessage = assistantMessages.at(-1)
      let lastAssistantText: string | undefined
      if (lastAssistantMessage) {
        const textBlocks = lastAssistantMessage.message.content.filter(
          block => block.type === 'text',
        )
        if (textBlocks.length > 0) {
          const lastTextBlock = textBlocks.at(-1)
          if (lastTextBlock && 'text' in lastTextBlock) {
            lastAssistantText = lastTextBlock.text
          }
        }
      }

      // Collect tool info for summary generation
      const toolUseIds = toolUseBlocks.map(block => block.id)
      const toolInfoForSummary = toolUseBlocks.map(block => {
        // Find the corresponding tool result
        const toolResult = toolResults.find(
          result =>
            result.type === 'user' &&
            Array.isArray(result.message.content) &&
            result.message.content.some(
              content =>
                content.type === 'tool_result' &&
                content.tool_use_id === block.id,
            ),
        )
        const resultContent =
          toolResult?.type === 'user' &&
          Array.isArray(toolResult.message.content)
            ? toolResult.message.content.find(
                (c): c is ToolResultBlockParam =>
                  c.type === 'tool_result' && c.tool_use_id === block.id,
              )
            : undefined
        return {
          name: block.name,
          input: block.input,
          output:
            resultContent && 'content' in resultContent
              ? resultContent.content
              : null,
        }
      })

      // Fire off summary generation without blocking the next API call
      nextPendingToolUseSummary = generateToolUseSummary({
        tools: toolInfoForSummary,
        signal: toolUseContext.abortController.signal,
        isNonInteractiveSession: toolUseContext.options.isNonInteractiveSession,
        lastAssistantText,
      })
        .then(summary => {
          if (summary) {
            return createToolUseSummaryMessage(summary, toolUseIds)
          }
          return null
        })
        .catch(() => null)
    }

    // We were aborted during tool calls
    if (toolUseContext.abortController.signal.aborted) {
      yield* yieldInterruptionNotice(toolUseContext, { toolUse: true })
      // Check maxTurns before returning when aborted
      const nextTurnCountOnAbort = turnCount + 1
      if (maxTurns && nextTurnCountOnAbort > maxTurns) {
        yield createAttachmentMessage({
          type: 'max_turns_reached',
          maxTurns,
          turnCount: nextTurnCountOnAbort,
        })
      }
      return { reason: 'aborted_tools' }
    }

    // If a hook indicated to prevent continuation, stop here
    if (shouldPreventContinuation) {
      return { reason: 'hook_stopped' }
    }

    if (tracking?.compacted) {
      tracking.turnCounter++
    }

    // Be careful to do this after tool calls are done, because the API
    // will error if we interleave tool_result messages with regular user messages.

    // Instrumentation: Track message count before attachments

    // Get queued commands snapshot before processing attachments.
    // These will be sent as attachments so Noa Claude can respond to them in the current turn.
    //
    // Drain pending notifications. LocalShellTask completions are 'next'
    // (when MONITOR_TOOL is on) and drain without Sleep. Other task types
    // (agent/workflow/framework) still default to 'later' — the Sleep flush
    // covers those. If all task types move to 'next', this branch could go.
    //
    // Slash commands are excluded from mid-turn drain — they must go through
    // processSlashCommand after the turn ends (via useQueueProcessor), not be
    // sent to the model as text. Bash-mode commands are already excluded by
    // INLINE_NOTIFICATION_MODES in getQueuedCommandAttachments.
    //
    // Agent scoping: the queue is a process-global singleton shared by the
    // coordinator and all in-process subagents. Each loop drains only what's
    // addressed to it — main thread drains agentId===undefined, subagents
    // drain their own agentId. User prompts (mode:'prompt') still go to main
    // only; subagents never see the prompt stream.
    const isMainThread =
      querySource.startsWith('repl_main_thread') || querySource === 'sdk'
    const currentAgentId = toolUseContext.agentId
    const queuedCommandsSnapshot = getCommandsByMaxPriority('next').filter(cmd => {
      if (isSlashCommand(cmd)) return false
      if (isMainThread) return cmd.agentId === undefined
      // Subagents only drain task-notifications addressed to them — never
      // user prompts, even if someone stamps an agentId on one.
      return cmd.mode === 'task-notification' && cmd.agentId === currentAgentId
    })

    for await (const attachment of getAttachmentMessages(
      null,
      updatedToolUseContext,
      null,
      queuedCommandsSnapshot,
      [...messagesForQuery, ...assistantMessages, ...toolResults],
      querySource,
    )) {
      yield attachment
      toolResults.push(attachment)
    }

    // Memory prefetch consume: only if settled and not already consumed on
    // an earlier iteration. If not settled yet, skip (zero-wait) and retry
    // next iteration — the prefetch gets as many chances as there are loop
    // iterations before the turn ends. readFileState (cumulative across
    // iterations) filters out memories the model already Read/Wrote/Edited
    // — including in earlier iterations, which the per-iteration
    // toolUseBlocks array would miss.
    if (
      pendingMemoryPrefetch &&
      pendingMemoryPrefetch.settledAt !== null &&
      pendingMemoryPrefetch.consumedOnIteration === -1
    ) {
      const memoryAttachments = filterDuplicateMemoryAttachments(
        await pendingMemoryPrefetch.promise,
        toolUseContext.readFileState,
      )
      for (const memAttachment of memoryAttachments) {
        const msg = createAttachmentMessage(memAttachment)
        yield msg
        toolResults.push(msg)
      }
      pendingMemoryPrefetch.consumedOnIteration = turnCount - 1
    }

    // Remove only commands that were actually consumed as attachments.
    // Prompt and task-notification commands are converted to attachments above.
    const consumedCommands = queuedCommandsSnapshot.filter(
      cmd => cmd.mode === 'prompt' || cmd.mode === 'task-notification',
    )
    if (consumedCommands.length > 0) {
      for (const cmd of consumedCommands) {
        if (cmd.uuid) {
          consumedCommandUuids.push(cmd.uuid)
          notifyCommandLifecycle(cmd.uuid, 'started')
        }
      }
      removeFromQueue(consumedCommands)
    }

    // Instrumentation: Track file change attachments after they're added
    const fileChangeAttachmentCount = count(
      toolResults,
      tr =>
        tr.type === 'attachment' && tr.attachment.type === 'edited_text_file',
    )


    // Refresh tools between turns so newly-connected MCP servers become available
    if (updatedToolUseContext.options.refreshTools) {
      const refreshedTools = updatedToolUseContext.options.refreshTools()
      if (refreshedTools !== updatedToolUseContext.options.tools) {
        updatedToolUseContext = {
          ...updatedToolUseContext,
          options: {
            ...updatedToolUseContext.options,
            tools: refreshedTools,
          },
        }
      }
    }

    const toolUseContextWithQueryTracking = {
      ...updatedToolUseContext,
      queryTracking,
    }

    // Each time we have tool results and are about to recurse, that's a turn
    const nextTurnCount = turnCount + 1

    // Check if we've reached the max turns limit
    if (maxTurns && nextTurnCount > maxTurns) {
      yield createAttachmentMessage({
        type: 'max_turns_reached',
        maxTurns,
        turnCount: nextTurnCount,
      })
      return { reason: 'max_turns', turnCount: nextTurnCount }
    }

    queryCheckpoint('query_recursive_call')
    state = nextState(state, {
      messages: [...messagesForQuery, ...assistantMessages, ...toolResults],
      toolUseContext: toolUseContextWithQueryTracking,
      autoCompactTracking: tracking,
      turnCount: nextTurnCount,
      maxOutputTokensRecoveryCount: 0,
      malformedToolUseRetryCount: 0,
      hasRetriedEmptyResponse: false,
      hasRetriedRejectedImages: false,
      hasAttemptedReactiveCompact: false,
      stopHookBlockingCount: 0,
      pendingToolUseSummary: nextPendingToolUseSummary,
      stopHookActive,
      transition: { reason: 'next_turn' },
    })
  } // while (true)
}
