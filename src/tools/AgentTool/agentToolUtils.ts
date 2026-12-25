// @ts-nocheck
import { feature } from 'bun:bundle'
import { z } from 'zod/v4'
import { clearInvokedSkillsForAgent } from '../../bootstrap/state.js'
import {
  ALL_AGENT_DISALLOWED_TOOLS,
  ASYNC_AGENT_ALLOWED_TOOLS,
  CUSTOM_AGENT_DISALLOWED_TOOLS,
  IN_PROCESS_TEAMMATE_ALLOWED_TOOLS,
} from '../../constants/tools.js'
import { startAgentSummarization } from '../../services/AgentSummary/agentSummary.js'
import type { ForkFollowUp } from '../../types/command.js'
import type { AppState } from '../../state/AppState.js'
import type {
  Tool,
  ToolPermissionContext,
  Tools,
  ToolUseContext,
} from '../../Tool.js'
import { toolMatchesName } from '../../Tool.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from '../SyntheticOutputTool/SyntheticOutputTool.js'
import {
  completeAgentTask as completeAsyncAgent,
  createActivityDescriptionResolver,
  createProgressTracker,
  enqueueAgentNotification,
  failAgentTask as failAsyncAgent,
  finishAgentRun,
  getAgentRunToken,
  getProgressUpdate,
  getTokenCountFromTracker,
  isLocalAgentTask,
  killAsyncAgent,
  type ProgressTracker,
  updateAgentProgress as updateAsyncAgentProgress,
  updateProgressFromMessage,
} from '../../tasks/LocalAgentTask/LocalAgentTask.js'
import { asAgentId } from '../../types/ids.js'
import { isAgentStoppedByUser } from '../../utils/sessionStorage.js'
import type {
  AssistantMessage,
  Message as MessageType,
} from '../../types/message.js'
import { isAgentSwarmsEnabled } from '../../utils/agentSwarmsEnabled.js'
import { logForDebugging } from '../../utils/debug.js'
import { AbortError, errorMessage } from '../../utils/errors.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import { lazySchema } from '../../utils/lazySchema.js'
import {
  extractTextContent,
  getLastAssistantMessage,
} from '../../utils/messages.js'
import type { PermissionMode } from '../../utils/permissions/PermissionMode.js'
import { permissionRuleValueFromString } from '../../utils/permissions/permissionRuleParser.js'
import { withTimeout } from '../../utils/sleep.js'
import {
  buildSubagentHandBackAction,
  buildTranscriptForClassifier,
  classifyYoloAction,
} from '../../utils/permissions/yoloClassifier.js'
import { logError } from '../../utils/log.js'
import { emitTaskProgress as emitTaskProgressEvent } from '../../utils/task/sdkProgress.js'
import { isInProcessTeammate } from '../../utils/teammateContext.js'
import { getTokenCountFromUsage, getTokenUsage } from '../../utils/tokens.js'
import { EXIT_PLAN_MODE_V2_TOOL_NAME } from '../ExitPlanModeTool/constants.js'
import { SEND_MESSAGE_TOOL_NAME } from '../SendMessageTool/constants.js'
import {
  AGENT_TOOL_NAME,
  LEGACY_AGENT_TOOL_NAME,
  ONE_SHOT_BUILTIN_AGENT_TYPES,
} from './constants.js'
import type { AgentDefinition } from './loadAgentsDir.js'
export type ResolvedAgentTools = {
  hasWildcard: boolean
  validTools: string[]
  invalidTools: string[]
  resolvedTools: Tools
  allowedAgentTypes?: string[]
}

export function filterToolsForAgent({
  tools,
  isBuiltIn,
  isAsync = false,
  permissionMode,
}: {
  tools: Tools
  isBuiltIn: boolean
  isAsync?: boolean
  permissionMode?: PermissionMode
}): Tools {
  return tools.filter(tool => {
    // Allow MCP tools for all agents
    if (tool.name.startsWith('mcp__')) {
      return true
    }
    // Allow ExitPlanMode for agents in plan mode (e.g., in-process teammates)
    // This bypasses both the ALL_AGENT_DISALLOWED_TOOLS and async tool filters
    if (
      toolMatchesName(tool, EXIT_PLAN_MODE_V2_TOOL_NAME) &&
      permissionMode === 'plan'
    ) {
      return true
    }
    if (ALL_AGENT_DISALLOWED_TOOLS.has(tool.name)) {
      return false
    }
    if (!isBuiltIn && CUSTOM_AGENT_DISALLOWED_TOOLS.has(tool.name)) {
      return false
    }
    if (isAsync && !ASYNC_AGENT_ALLOWED_TOOLS.has(tool.name)) {
      // Background agents may delegate too: results of agents they spawn are
      // routed back to them, and AgentTool.call() enforces the nesting depth.
      // For in-process teammates it also blocks background and teammate spawns.
      if (toolMatchesName(tool, AGENT_TOOL_NAME)) {
        return true
      }
      if (isAgentSwarmsEnabled() && isInProcessTeammate()) {
        // Allow task tools for in-process teammates to coordinate via shared task list
        if (IN_PROCESS_TEAMMATE_ALLOWED_TOOLS.has(tool.name)) {
          return true
        }
      }
      return false
    }
    return true
  })
}

/**
 * Resolves and validates agent tools against available tools
 * Handles wildcard expansion and validation in one place
 */
export function resolveAgentTools(
  agentDefinition: Pick<
    AgentDefinition,
    'tools' | 'disallowedTools' | 'source' | 'permissionMode'
  >,
  availableTools: Tools,
  isAsync = false,
  isMainThread = false,
): ResolvedAgentTools {
  const {
    tools: agentTools,
    disallowedTools,
    source,
    permissionMode,
  } = agentDefinition
  // When isMainThread is true, skip filterToolsForAgent entirely — the main
  // thread's tool pool is already properly assembled by useMergedTools(), so
  // the sub-agent disallow lists shouldn't apply.
  const filteredAvailableTools = isMainThread
    ? availableTools
    : filterToolsForAgent({
        tools: availableTools,
        isBuiltIn: source === 'built-in',
        isAsync,
        permissionMode,
      })

  // Create a set of disallowed tool names for quick lookup
  const disallowedToolSet = new Set(
    disallowedTools?.map(toolSpec => {
      const { toolName } = permissionRuleValueFromString(toolSpec)
      return toolName
    }) ?? [],
  )

  // Filter available tools based on disallowed list
  const allowedAvailableTools = filteredAvailableTools.filter(
    tool => !disallowedToolSet.has(tool.name),
  )

  // If tools is undefined or ['*'], allow all tools (after filtering disallowed)
  const hasWildcard =
    agentTools === undefined ||
    (agentTools.length === 1 && agentTools[0] === '*')
  if (hasWildcard) {
    return {
      hasWildcard: true,
      validTools: [],
      invalidTools: [],
      resolvedTools: allowedAvailableTools,
    }
  }

  const availableToolMap = new Map<string, Tool>()
  for (const tool of allowedAvailableTools) {
    availableToolMap.set(tool.name, tool)
  }

  const validTools: string[] = []
  const invalidTools: string[] = []
  const resolved: Tool[] = []
  const resolvedToolsSet = new Set<Tool>()
  let allowedAgentTypes: string[] | undefined

  for (const toolSpec of agentTools) {
    // Parse the tool spec to extract the base tool name and any permission pattern
    const { toolName, ruleContent } = permissionRuleValueFromString(toolSpec)

    // Special case: Agent tool carries allowedAgentTypes metadata in its spec
    if (toolName === AGENT_TOOL_NAME) {
      if (ruleContent) {
        // Parse comma-separated agent types: "worker, researcher" → ["worker", "researcher"]
        allowedAgentTypes = ruleContent.split(',').map(s => s.trim())
      }
      // Agent resolves like any other tool: filterToolsForAgent keeps it for
      // subagents, and the spawn depth cap in AgentTool.call() bounds nesting.
    }

    const tool = availableToolMap.get(toolName)
    if (tool) {
      validTools.push(toolSpec)
      if (!resolvedToolsSet.has(tool)) {
        resolved.push(tool)
        resolvedToolsSet.add(tool)
      }
    } else {
      invalidTools.push(toolSpec)
    }
  }

  return {
    hasWildcard: false,
    validTools,
    invalidTools,
    resolvedTools: resolved,
    allowedAgentTypes,
  }
}

export const agentToolResultSchema = lazySchema(() =>
  z.object({
    agentId: z.string(),
    personalityName: z.string().optional(),
    // Optional: older persisted sessions won't have this (resume replays
    // results verbatim without re-validation). Used to gate the sync
    // result trailer — one-shot built-ins skip the SendMessage hint.
    agentType: z.string().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    // Present when the agent was spawned with a `schema`: the validated object
    // from its StructuredOutput call. toolExecution surfaces this as
    // structured_content for SDK consumers.
    structured_output: z.unknown().optional(),
    totalToolUseCount: z.number(),
    totalDurationMs: z.number(),
    totalTokens: z.number(),
    usage: z.object({
      input_tokens: z.number(),
      output_tokens: z.number(),
      cache_creation_input_tokens: z.number().nullable(),
      cache_read_input_tokens: z.number().nullable(),
      server_tool_use: z
        .object({
          web_search_requests: z.number(),
          web_fetch_requests: z.number(),
        })
        .nullable(),
      service_tier: z.enum(['standard', 'priority', 'batch']).nullable(),
      cache_creation: z
        .object({
          ephemeral_1h_input_tokens: z.number(),
          ephemeral_5m_input_tokens: z.number(),
        })
        .nullable(),
    }),
  }),
)

export type AgentToolResult = z.input<ReturnType<typeof agentToolResultSchema>>

/** Case- and separator-insensitive, so `explore` or `general_purpose` still
 * resolves to the agent the model meant. */
function normalizeAgentType(agentType: string): string {
  return agentType
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{White_Space}\p{Pd}_]+/gu, '')
}

/** An exact match wins; otherwise every agent whose normalized name matches. */
export function findAgentsByType<T extends { agentType: string }>(
  agents: T[],
  requested: string,
): T[] {
  const exact = agents.find(a => a.agentType === requested)
  if (exact) return [exact]
  const key = normalizeAgentType(requested)
  return agents.filter(a => normalizeAgentType(a.agentType) === key)
}

/**
 * Whether a run already yielded this message. Compaction yields the messages it
 * kept again after its summary, for consumers that rebuild the history; they
 * are not new progress.
 */
export function isReplayedMessage(
  yielded: readonly MessageType[],
  message: MessageType,
): boolean {
  return message.uuid !== undefined && yielded.some(m => m.uuid === message.uuid)
}

export function countToolUses(messages: MessageType[]): number {
  let count = 0
  // Compaction yields the messages it kept a second time.
  const seen = new Set<string>()
  for (const m of messages) {
    if (m.type === 'assistant') {
      if (m.uuid && seen.has(m.uuid)) continue
      seen.add(m.uuid)
      for (const block of m.message.content) {
        if (block.type === 'tool_use') {
          count++
        }
      }
    }
  }
  return count
}

// API error kinds that cut a run off for capacity reasons rather than because
// the request itself was bad — only these salvage the agent's partial output.
const TRANSIENT_API_ERROR_KINDS: ReadonlySet<string> = new Set([
  'rate_limit',
  'server_error',
])

function describeApiError(message: AssistantMessage): string {
  const text = extractTextContent(message.message.content, '\n')
  const details = [
    message.error && `error type ${message.error}`,
    message.failedRequest &&
      `HTTP ${message.failedRequest.status}, requested model: ${message.failedRequest.model}`,
  ].filter(Boolean)
  return details.length > 0 ? `${text} (${details.join(', ')})` : text
}

/** Why the run failed, if an API error is what ended it. */
export function getTerminalApiError(
  messages: MessageType[],
): string | undefined {
  const last = getLastAssistantMessage(messages)
  return last?.isApiErrorMessage
    ? `Agent terminated early due to an API error: ${describeApiError(last)}`
    : undefined
}

/** The turn cap the run stopped at, if its last event was hitting it. */
function getMaxTurnsReached(messages: MessageType[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type === 'assistant') return undefined
    if (m.type === 'attachment' && m.attachment.type === 'max_turns_reached') {
      return m.attachment.maxTurns
    }
  }
  return undefined
}

/**
 * Input of the last StructuredOutput call that PASSED validation, if any.
 * A failed call (schema mismatch) leaves an error tool_result; only calls
 * whose tool_result is not an error are schema-conforming.
 */
export function extractStructuredOutput(
  messages: MessageType[],
): unknown {
  const succeededIds = new Set<string>()
  for (const m of messages) {
    if (m.type !== 'user') continue
    const content = m.message.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block.type === 'tool_result' && block.is_error !== true) {
        succeededIds.add(block.tool_use_id)
      }
    }
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type !== 'assistant') continue
    for (const block of m.message.content) {
      if (
        block.type === 'tool_use' &&
        block.name === SYNTHETIC_OUTPUT_TOOL_NAME &&
        succeededIds.has(block.id)
      ) {
        return block.input
      }
    }
  }
  return undefined
}

function formatStructuredOutput(output: unknown): string {
  return `Structured output:\n\`\`\`json\n${JSON.stringify(output, null, 2)}\n\`\`\``
}

/** What a run cut off by an API error leaves behind: its last text and any validated structured output. */
function getInterruptedReport(messages: MessageType[]): string | undefined {
  const structuredOutput = extractStructuredOutput(messages)
  const parts = [
    extractPartialResult(messages),
    structuredOutput !== undefined && formatStructuredOutput(structuredOutput),
  ].filter(Boolean)
  return parts.length > 0 ? parts.join('\n\n') : undefined
}

function describePartialRun(error: string): string {
  return `${error}\n\nEverything below is PARTIAL output recovered from the agent before it was cut off. The agent did NOT finish its task — treat these results as incomplete.`
}

/**
 * How a forked skill run ended, if an API error is what ended it. `report` is
 * the work to keep, already marked incomplete; undefined when there is none.
 */
export function getForkApiFailure(
  messages: MessageType[],
  followUp?: ForkFollowUp,
): { error: string; report?: string } | undefined {
  const error = getTerminalApiError(messages)
  if (error === undefined) return undefined
  const kept = followUp?.interrupted(error)
  if (kept !== undefined) return { error, report: kept }
  const partial = getInterruptedReport(messages)
  return {
    error,
    report: partial && `${describePartialRun(error)}\n\n${partial}`,
  }
}

export function finalizeAgentTool(
  agentMessages: MessageType[],
  agentId: string,
  metadata: {
    prompt: string
    resolvedAgentModel: string
    isBuiltInAgent: boolean
    startTime: number
    agentType: string
    isAsync: boolean
    personalityName?: string
    promptFallback?: boolean
    /** Set when the spawn carried a `schema`: a run that ends with no
     * validated StructuredOutput call is a failure, not a text result. */
    requiresStructuredOutput?: boolean
  },
): AgentToolResult {
  const {
    prompt,
    resolvedAgentModel,
    isBuiltInAgent,
    startTime,
    agentType,
    isAsync,
    personalityName,
    promptFallback,
    requiresStructuredOutput,
  } = metadata

  let lastAssistantMessage = getLastAssistantMessage(agentMessages)
  if (lastAssistantMessage === undefined) {
    throw new Error('No assistant messages found')
  }
  // query() surfaces a terminal API error as an assistant message and returns
  // normally, so without this check the error text would be handed back as
  // the agent's finished report. A transient cut-off with earlier text keeps
  // that text, marked partial; anything else fails the run.
  let reportMessages = agentMessages
  let apiErrorNote: string | undefined
  const errorDescription = getTerminalApiError(agentMessages)
  if (errorDescription !== undefined) {
    const withoutErrors = agentMessages.filter(
      m => m.type !== 'assistant' || !m.isApiErrorMessage,
    )
    if (
      !TRANSIENT_API_ERROR_KINDS.has(lastAssistantMessage.error ?? '') ||
      getInterruptedReport(withoutErrors) === undefined
    ) {
      throw new Error(errorDescription)
    }
    reportMessages = withoutErrors
    lastAssistantMessage = getLastAssistantMessage(withoutErrors)!
    apiErrorNote = describePartialRun(errorDescription)
  }
  // Extract text content from the agent's response. If the final assistant
  // message is a pure tool_use block (loop exited mid-turn), fall back to
  // the most recent assistant message that has text content.
  let content = lastAssistantMessage.message.content.filter(
    _ => _.type === 'text',
  )
  if (content.length === 0) {
    for (let i = reportMessages.length - 1; i >= 0; i--) {
      const m = reportMessages[i]!
      if (m.type !== 'assistant') continue
      const textBlocks = m.message.content.filter(_ => _.type === 'text')
      if (textBlocks.length > 0) {
        content = textBlocks
        break
      }
    }
  }

  // The last measured usage: a reply kept through a compaction carries none.
  const usage =
    reportMessages.map(getTokenUsage).findLast(u => u !== undefined) ??
    lastAssistantMessage.message.usage
  const totalTokens = getTokenCountFromUsage(usage)
  const totalToolUseCount = countToolUses(agentMessages)


  // Signal to inference that this subagent's cache chain can be evicted.
  const lastRequestId = lastAssistantMessage.requestId
  if (lastRequestId) {
  }

  if (promptFallback) {
    content = [{ type: 'text', text: '[WARN] This agent\'s custom system prompt failed to build; it ran with a generic fallback prompt and may not have followed its specialization.' }, ...content]
  }

  const maxTurns = getMaxTurnsReached(agentMessages)
  if (maxTurns !== undefined) {
    const progress =
      content.length > 0
        ? 'The text below is PARTIAL output; treat it as incomplete.'
        : 'It was still calling tools and had produced no report.'
    const resumeHint = ONE_SHOT_BUILTIN_AGENT_TYPES.has(agentType)
      ? ''
      : ` Send the agent a message (${SEND_MESSAGE_TOOL_NAME}) to let it continue from where it stopped.`
    content = [
      {
        type: 'text',
        text: `NOTE: this agent stopped at its ${maxTurns}-turn limit before finishing. ${progress}${resumeHint}`,
      },
      ...content,
    ]
  }

  if (apiErrorNote) {
    content = [{ type: 'text', text: apiErrorNote }, ...content]
  }

  // Schema-mode agents may end with a bare StructuredOutput call and no
  // closing text; embed the validated object so the parent (and background
  // completion notifications, which serialize content) always carry it.
  // No validated call means the run failed — same contract as upstream's
  // "subagent completed without calling StructuredOutput" error.
  const structuredOutput = extractStructuredOutput(agentMessages)
  // A run cut off by an API error already says why it has none.
  if (requiresStructuredOutput && structuredOutput === undefined && !apiErrorNote) {
    throw new Error('Agent completed without a valid StructuredOutput call: the schema parameter was set but no call passed validation.')
  }
  if (structuredOutput !== undefined) {
    content = [
      ...content,
      {
        type: 'text',
        text: formatStructuredOutput(structuredOutput),
      },
    ]
  }

  return {
    agentId,
    ...(personalityName && { personalityName }),
    agentType,
    content,
    ...(structuredOutput !== undefined && {
      structured_output: structuredOutput,
    }),
    totalDurationMs: Date.now() - startTime,
    totalTokens,
    totalToolUseCount,
    usage,
  }
}

/**
 * Returns the name of the last tool_use block in an assistant message,
 * or undefined if the message is not an assistant message with tool_use.
 */
export function getLastToolUseName(message: MessageType): string | undefined {
  if (message.type !== 'assistant') return undefined
  const block = message.message.content.findLast(b => b.type === 'tool_use')
  return block?.type === 'tool_use' ? block.name : undefined
}

export function emitTaskProgress(
  tracker: ProgressTracker,
  taskId: string,
  toolUseId: string | undefined,
  description: string,
  startTime: number,
  lastToolName: string,
): void {
  const progress = getProgressUpdate(tracker)
  emitTaskProgressEvent({
    taskId,
    toolUseId,
    description: progress.lastActivity?.activityDescription ?? description,
    startTime,
    totalTokens: progress.tokenCount,
    toolUses: progress.toolUseCount,
    lastToolName,
  })
}

export async function classifyHandoffIfNeeded({
  agentMessages,
  tools,
  toolPermissionContext,
  abortSignal,
  subagentType,
  totalToolUseCount,
  handBackText,
}: {
  agentMessages: MessageType[]
  tools: Tools
  toolPermissionContext: AppState['toolPermissionContext']
  abortSignal: AbortSignal
  subagentType: string
  totalToolUseCount: number
  /** The subagent's final message to its parent — the text the parent acts on. */
  handBackText?: string | null
}): Promise<string | null> {
  if (feature('AUTO_MODE')) {
    if (toolPermissionContext.mode !== 'auto') return null

    // Review when either half has content: a subagent with no reviewable
    // transcript can still hand back text the parent will act on.
    if (
      !handBackText?.trim() &&
      !buildTranscriptForClassifier(agentMessages, tools)
    ) {
      return null
    }

    const classifierResult = await classifyYoloAction(
      agentMessages,
      buildSubagentHandBackAction(handBackText),
      tools,
      toolPermissionContext as ToolPermissionContext,
      abortSignal,
    )

    // Overflow is not a verdict either: the classifier never reviewed the work.
    const notReviewed =
      classifierResult.unavailable || classifierResult.transcriptTooLong
    const handoffDecision = notReviewed
      ? 'unavailable'
      : classifierResult.shouldBlock
        ? 'blocked'
        : 'allowed'

    if (classifierResult.shouldBlock) {
      // When classifier is unavailable, still propagate the sub-agent's
      // results but with a warning so the parent agent can verify the work.
      if (notReviewed) {
        logForDebugging(
          'Handoff classifier unavailable, allowing sub-agent output with warning',
          { level: 'warn' },
        )
        return `Note: The safety classifier was unavailable when reviewing this sub-agent's work. Please carefully verify the sub-agent's actions and output before acting on them.`
      }

      logForDebugging(
        `Handoff classifier flagged sub-agent output: ${classifierResult.reason}`,
        { level: 'warn' },
      )
      return `SECURITY WARNING: This sub-agent performed actions that may violate security policy. Reason: ${classifierResult.reason}. Review the sub-agent's actions carefully before acting on its output.`
    }
  }

  return null
}

/**
 * Extract a partial result string from an agent's accumulated messages.
 * Used when an async agent is killed to preserve what it accomplished.
 * Returns undefined if no text content is found.
 */
export function extractPartialResult(
  messages: MessageType[],
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type !== 'assistant' || m.isApiErrorMessage) continue
    const text = extractTextContent(m.message.content, '\n')
    if (text) {
      return text
    }
  }
  return undefined
}

type SetAppState = (f: (prev: AppState) => AppState) => void

/**
 * Drives a background agent from spawn to terminal notification.
 * Shared between AgentTool's async-from-start path and resumeAgentBackground.
 */
export async function runAsyncAgentLifecycle({
  taskId,
  abortController,
  makeStream,
  metadata,
  description,
  toolUseContext,
  rootSetAppState,
  agentIdForCleanup,
  enableSummarization,
  getWorktreeResult,
  seedMessages,
  followUp,
}: {
  taskId: string
  abortController: AbortController
  makeStream: (
    onCacheSafeParams: ((p: CacheSafeParams) => void) | undefined,
  ) => AsyncGenerator<MessageType, void>
  metadata: Parameters<typeof finalizeAgentTool>[2]
  description: string
  toolUseContext: ToolUseContext
  rootSetAppState: SetAppState
  agentIdForCleanup: string
  enableSummarization: boolean
  getWorktreeResult: () => Promise<{
    worktreePath?: string
    worktreeBranch?: string
  }>
  /** Messages already produced by a prior foreground run of this agent
   * (sync→background transition). Seeded into the result/progress tracking so
   * finalizeAgentTool and partial-result extraction see the full conversation. */
  seedMessages?: MessageType[]
  /** The forked skill's extra turn; makeStream passes its `next` to the run. */
  followUp?: ForkFollowUp
}): Promise<void> {
  const runToken = getAgentRunToken(taskId)
  let worktreeCleanup: ReturnType<typeof getWorktreeResult> | undefined
  let stopSummarization: (() => void) | undefined
  const agentMessages: MessageType[] = []
  // Worktree probe must never block notification. If git/cleanup throws, we
  // still need enqueueAgentNotification to fire so the task flips notified=true
  // and can be evicted from the panel (framework.ts:evictTerminalTask gate).
  // Bound notification latency, but retain run ownership until the actual
  // cleanup settles so a resume cannot race a late worktree deletion.
  const safeWorktreeResult = async () => {
    try {
      worktreeCleanup ??= getWorktreeResult()
      return await withTimeout(worktreeCleanup, 30_000, 'Worktree cleanup timed out')
    } catch (e) {
      logForDebugging(
        `Worktree result failed during agent notification: ${errorMessage(e)}`,
        { level: 'warn' },
      )
      return {}
    }
  }
  // Safety net: if any unexpected throw skips enqueueAgentNotification, the
  // task would stay notified=false and never be evicted from the panel. Track
  // explicitly and force a terminal notification in finally as a last resort.
  let notificationFired = false
  let apiError: string | undefined
  const notify = (
    args: Parameters<typeof enqueueAgentNotification>[0],
  ): void => {
    notificationFired = true
    enqueueAgentNotification(args)
  }
  try {
    const tracker = createProgressTracker()
    const resolveActivity = createActivityDescriptionResolver(
      toolUseContext.options.tools,
    )
    if (seedMessages?.length) {
      for (const seed of seedMessages) {
        const replayed = isReplayedMessage(agentMessages, seed)
        agentMessages.push(seed)
        if (replayed) continue
        updateProgressFromMessage(
          tracker,
          seed,
          resolveActivity,
          toolUseContext.options.tools,
        )
      }
    }
    const onCacheSafeParams = enableSummarization
      ? (params: CacheSafeParams) => {
          const { stop } = startAgentSummarization(
            taskId,
            asAgentId(taskId),
            params,
            rootSetAppState,
          )
          stopSummarization = stop
        }
      : undefined
    for await (const message of makeStream(onCacheSafeParams)) {
      const replayed = isReplayedMessage(agentMessages, message)
      agentMessages.push(message)
      // Append immediately when UI holds the task (retain). Bootstrap reads
      // disk in parallel and UUID-merges the prefix — disk-write-before-yield
      // means live is always a suffix of disk, so merge is order-correct.
      rootSetAppState(prev => {
        const t = prev.tasks[taskId]
        if (!isLocalAgentTask(t) || !t.retain) return prev
        const base = t.messages ?? []
        return {
          ...prev,
          tasks: {
            ...prev.tasks,
            [taskId]: { ...t, messages: [...base, message] },
          },
        }
      })
      if (replayed) continue
      updateProgressFromMessage(
        tracker,
        message,
        resolveActivity,
        toolUseContext.options.tools,
      )
      updateAsyncAgentProgress(
        taskId,
        getProgressUpdate(tracker),
        rootSetAppState,
      )
      const lastToolName = getLastToolUseName(message)
      if (lastToolName) {
        emitTaskProgress(
          tracker,
          taskId,
          toolUseContext.toolUseId,
          description,
          metadata.startTime,
          lastToolName,
        )
      }
    }

    // The run did not finish: report a failure, with what it had so far.
    apiError = getTerminalApiError(agentMessages)
    if (apiError !== undefined) throw new Error(apiError)

    const agentResult = finalizeAgentTool(agentMessages, taskId, metadata)
    if (followUp) {
      const text = extractTextContent(agentResult.content, '\n')
      const finished = followUp.finish(text)
      if (finished !== text) agentResult.content = [{ type: 'text', text: finished }]
    }

    // Mark task completed FIRST so waiters unblock
    // immediately. classifyHandoffIfNeeded (API call) and getWorktreeResult
    // (git exec) are notification embellishments that can hang — they must
    // not gate the status transition (gh-20236).
    completeAsyncAgent(agentResult, rootSetAppState)

    let finalMessage = extractTextContent(agentResult.content, '\n')

    // Parallelize the two independent post-completion awaits: the handoff
    // classifier is a remote API call, worktree probe is a git exec. They
    // don't depend on each other — running them concurrently saves a round-trip
    // when AUTO_MODE is enabled.
    const handoffPromise = feature('AUTO_MODE')
      ? classifyHandoffIfNeeded({
          agentMessages,
          tools: toolUseContext.options.tools,
          toolPermissionContext:
            toolUseContext.getAppState().toolPermissionContext,
          abortSignal: abortController.signal,
          subagentType: metadata.agentType,
          totalToolUseCount: agentResult.totalToolUseCount,
          // The report the parent receives in the task notification — the
          // transcript projection drops assistant text, so without this the
          // classifier never sees what a background agent reported.
          handBackText: finalMessage,
        })
      : Promise.resolve(null)
    const [handoffWarning, worktreeResult] = await Promise.all([
      handoffPromise,
      safeWorktreeResult(),
    ])
    if (handoffWarning) {
      finalMessage = `${handoffWarning}\n\n${finalMessage}`
    }

    notify({
      taskId,
      description,
      status: 'completed',
      setAppState: rootSetAppState,
      finalMessage,
      usage: {
        totalTokens: getTokenCountFromTracker(tracker),
        toolUses: agentResult.totalToolUseCount,
        durationMs: agentResult.totalDurationMs,
      },
      personalityName: agentResult.personalityName,
      toolUseId: toolUseContext.toolUseId,
      maxTurnsReached: getMaxTurnsReached(agentMessages),
      ...worktreeResult,
    })
  } catch (error) {
    if (error instanceof AbortError) {
      // killAsyncAgent is a no-op if TaskStop already set status='killed' —
      // but only this catch handler has agentMessages, so the notification
      // must fire unconditionally. Transition status BEFORE worktree cleanup
      // so waiters unblock even if git hangs (gh-20236).
      killAsyncAgent(taskId, rootSetAppState)
      const worktreeResult = await safeWorktreeResult()
      const lastText = extractPartialResult(agentMessages)
      const partialResult = lastText !== undefined && followUp ? followUp.finish(lastText) : lastText
      notify({
        taskId,
        description,
        status: 'killed',
        setAppState: rootSetAppState,
        stoppedByUser: isAgentStoppedByUser(asAgentId(taskId)),
        personalityName: metadata.personalityName,
        toolUseId: toolUseContext.toolUseId,
        finalMessage: partialResult,
        ...worktreeResult,
      })
      return
    }
    const msg = errorMessage(error)
    failAsyncAgent(taskId, msg, rootSetAppState)
    // Only an API error leaves usable partial work. Other failures, such as a
    // stop hook rejecting the result, must not hand the text back.
    let finalMessage =
      followUp?.interrupted(msg) ??
      (apiError !== undefined ? getInterruptedReport(agentMessages) : undefined)
    const [handoffWarning, worktreeResult] = await Promise.all([
      feature('AUTO_MODE') && finalMessage !== undefined
        ? classifyHandoffIfNeeded({
            agentMessages,
            tools: toolUseContext.options.tools,
            toolPermissionContext:
              toolUseContext.getAppState().toolPermissionContext,
            abortSignal: abortController.signal,
            subagentType: metadata.agentType,
            totalToolUseCount: countToolUses(agentMessages),
            handBackText: finalMessage,
          }).catch(classifierError => {
            logError(classifierError)
            return null
          })
        : null,
      safeWorktreeResult(),
    ])
    if (handoffWarning) finalMessage = `${handoffWarning}\n\n${finalMessage}`
    notify({
      taskId,
      description,
      status: 'failed',
      error: msg,
      finalMessage,
      setAppState: rootSetAppState,
      personalityName: metadata.personalityName,
      toolUseId: toolUseContext.toolUseId,
      ...worktreeResult,
    })
  } finally {
    try {
      // stopSummarization is idempotent (startAgentSummarization tracks a stopped
      // flag), so calling it once in finally covers both success and error paths.
      stopSummarization?.()
      clearInvokedSkillsForAgent(agentIdForCleanup)
      // Last-resort notification: if some unexpected throw skipped both the
      // success and catch enqueue paths, the task stays notified=false and
      // permanently occupies the coordinator panel. Force a minimal failed
      // notification so evictTerminalTask can clean up.
      if (!notificationFired) {
        try {
          failAsyncAgent(taskId, 'Agent terminated unexpectedly', rootSetAppState)
          enqueueAgentNotification({
            taskId,
            description,
            status: 'failed',
            error: 'Agent terminated unexpectedly',
            setAppState: rootSetAppState,
            personalityName: metadata.personalityName,
            toolUseId: toolUseContext.toolUseId,
          })
        } catch (e) {
          logForDebugging(
            `Fallback agent notification failed: ${errorMessage(e)}`,
            { level: 'error' },
          )
        }
      }
    } finally {
      if (worktreeCleanup) {
        const release = () => finishAgentRun(taskId, runToken)
        void worktreeCleanup.then(release, release)
      } else {
        finishAgentRun(taskId, runToken)
      }
    }
  }
}
