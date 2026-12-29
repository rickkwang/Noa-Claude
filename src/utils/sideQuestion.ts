// @ts-nocheck
/**
 * Side Question ("/btw") feature - allows asking quick questions without
 * interrupting the main agent context.
 *
 * Uses runForkedAgent to leverage prompt caching from the parent context
 * while keeping the side question response separate from main conversation.
 */

import { getSessionId } from '../bootstrap/state.js'
import { API_ERROR_MESSAGE_PREFIX } from '../services/api/errors.js'
import { formatAPIError } from '../services/api/errorUtils.js'
import { EMPTY_USAGE, type NonNullableUsage } from '../services/api/logging.js'
import { BASH_TOOL_NAME } from '../tools/BashTool/toolName.js'
import { FILE_READ_TOOL_NAME } from '../tools/FileReadTool/prompt.js'
import { GLOB_TOOL_NAME } from '../tools/GlobTool/prompt.js'
import { GREP_TOOL_NAME } from '../tools/GrepTool/prompt.js'
import type { CanUseToolFn } from '../hooks/useCanUseTool.js'
import type { ToolUseContext } from '../Tool.js'
import type { Message, SystemAPIErrorMessage } from '../types/message.js'
import { SEND_MESSAGE_TOOL_NAME } from '../tools/SendMessageTool/constants.js'
import { TOOL_SEARCH_TOOL_NAME } from '../tools/ToolSearchTool/constants.js'
import { type BtwExchange, type BtwHistory, getBtwHistory } from './btwHistory.js'
import { type CacheSafeParams, runForkedAgent } from './forkedAgent.js'
import {
  createAssistantMessage,
  createUserMessage,
  extractTextContent,
} from './messages.js'
import { hasPermissionsToUseTool } from './permissions/permissions.js'
import { loadBtwExchanges, saveBtwEntry } from './sessionStorage.js'

// Pattern to detect "/btw" at start of input (case-insensitive, word boundary)
const BTW_PATTERN = /^\/btw\b/gi

// The system-reminder tells the model not to write tool-call markup as text, but
// it sometimes does anyway — and a fabricated tool result reads exactly like a
// real one. Detect the markup and label the answer as not executed.
const ANTML_PREFIX = 'antml:'
const LEAKED_TOOL_CALL_PATTERN = new RegExp(
  `<(?:${ANTML_PREFIX})?(?:function_calls>|invoke name=)|</(?:${ANTML_PREFIX})?(?:function_calls|invoke)>`,
)
const READING_TOOLS = new Set([
  FILE_READ_TOOL_NAME,
  GREP_TOOL_NAME,
  GLOB_TOOL_NAME,
  BASH_TOOL_NAME,
])
// SendMessage passes something on to the main conversation; its definition is
// deferred, so it has to be loaded first.
const MESSAGING_TOOLS = new Set([SEND_MESSAGE_TOOL_NAME, TOOL_SEARCH_TOOL_NAME])
// Requests per question, the answer included.
const MAX_TURNS = 12
// How much of the earlier exchanges is replayed.
const MAX_REPLAYED_EXCHANGES = 20
const MAX_REPLAYED_ANSWER_CHARS = 8_000
const MAX_REPLAYED_CHARS = 80_000
// The same for a fork, whose prompt is passed on the command line.
const MAX_FORKED_CHARS = 24_000
const NOT_EXECUTED_NOTICE =
  "_The tool calls in this answer were only written as text: any tool calls or tool output shown above were not executed and may not reflect your actual files or data. Ask in the main conversation to check._"
// Replayed in place of such an answer, so the next side question doesn't
// see fabricated tool output as established context.
const LEAKED_TOOL_CALL_OMITTED =
  '(That answer wrote tool calls as text. Nothing was executed, so it is omitted here.)'
// An API error ended the answer partway; the partial text is kept but marked,
// and not replayed as if it were complete.
const CUT_OFF_NOTICE =
  '_(This answer was cut off before it finished. Ask again to retry.)_'
const CUT_OFF_OMITTED =
  '(That answer was cut off before it finished, so it is omitted here.)'
// Given to tool calls of the running turn that have no result yet, so the
// side question doesn't read them as failed.
const TOOL_IN_PROGRESS =
  '[No result yet \u2014 this call is still in progress in the main conversation (running, awaiting approval, or queued)]'

export function containsLeakedToolCall(text: string): boolean {
  return LEAKED_TOOL_CALL_PATTERN.test(text)
}

/**
 * Find positions of "/btw" keyword at the start of text for highlighting.
 * Similar to findThinkingTriggerPositions in thinking.ts.
 */
export function findBtwTriggerPositions(text: string): Array<{
  word: string
  start: number
  end: number
}> {
  const positions: Array<{ word: string; start: number; end: number }> = []
  const matches = text.matchAll(BTW_PATTERN)

  for (const match of matches) {
    if (match.index !== undefined) {
      positions.push({
        word: match[0],
        start: match.index,
        end: match.index + match[0].length,
      })
    }
  }

  return positions
}

export type SideQuestionRetry = {
  retryAttempt: number
  maxRetries: number
  retryInMs: number
  status: number | undefined
}

export type SideQuestionResult = {
  response: string | null
  /** A notice written by us (tool-call attempt, API error), not a model answer. */
  synthetic: boolean
  usage: NonNullableUsage
  aborted?: true
}

const SIDE_QUESTION_REMINDER = `<system-reminder>This is a side question from the user, asked beside the conversation above. You are a separate instance that answers it: the main conversation carries on by itself and sees neither the question nor your answer, so don't continue its work, and don't describe yourself as interrupted.

- You can read and search files with ${FILE_READ_TOOL_NAME}, ${GREP_TOOL_NAME} and ${GLOB_TOOL_NAME}, or with read-only shell commands. Every other tool call is refused, whatever was allowed above: you cannot edit files, run anything that changes state, or start agents.
- Look things up only when the answer needs it; if the conversation already answers the question, answer right away.
- Never write tool calls or tool output as text. If something can't be checked by reading, say so and suggest asking in the main conversation.
- Answer directly and briefly, and don't promise further work. The user may follow up with another side question.</system-reminder>`

/** The latest exchanges that fit in `maxChars`, with answers fit to be repeated. */
function replayableExchanges(
  exchanges: readonly BtwExchange[],
  maxChars: number,
): { question: string; answer: string }[] {
  const replayed: { question: string; answer: string }[] = []
  let chars = 0
  for (const { question, response } of exchanges
    .slice(-MAX_REPLAYED_EXCHANGES)
    .reverse()) {
    const answer = containsLeakedToolCall(response)
      ? LEAKED_TOOL_CALL_OMITTED
      : response.endsWith(CUT_OFF_NOTICE)
        ? CUT_OFF_OMITTED
        : response.length > MAX_REPLAYED_ANSWER_CHARS
          ? `${response.slice(0, MAX_REPLAYED_ANSWER_CHARS)}\n\n(shortened here)`
          : response
    chars += question.length + answer.length
    if (chars > maxChars) break
    replayed.unshift({ question, answer })
  }
  return replayed
}

/** Earlier side questions, replayed as prior user/assistant turns. */
export function buildBtwHistoryMessages(
  exchanges: readonly BtwExchange[],
): Message[] {
  return replayableExchanges(exchanges, MAX_REPLAYED_CHARS).flatMap(
    ({ question, answer }) => [
      createUserMessage({ content: question }),
      createAssistantMessage({ content: answer }),
    ],
  )
}

/**
 * What a session forked from a side question is asked: the question, with the
 * answer it got and the exchanges before it, which the session has not seen.
 */
export function buildBtwForkPrompt(
  { question, response }: BtwExchange,
  earlier: readonly BtwExchange[],
): string {
  const answer = response.slice(0, MAX_REPLAYED_ANSWER_CHARS)
  const before = replayableExchanges(earlier, MAX_FORKED_CHARS - answer.length)
  return [
    question,
    `(This was a side question. Pick up from the answer it got, below, rather than answering again: finish it if it was cut off, and check or do what it couldn't. If nothing is left, say so. This session hasn't seen that answer, so include its gist.)`,
    ...(before.length > 0
      ? [
          `Side questions before it:\n\n${before
            .map(e => `Q: ${e.question}\nA: ${e.answer}`)
            .join('\n\n')}`,
        ]
      : []),
    `The answer:\n\n${answer}`,
  ].join('\n\n')
}

/**
 * Placeholder results for the tool calls of the latest assistant response that
 * have none yet. Without them the API request would pair those calls with a
 * synthetic error result, and the answer would call a running command failed.
 */
export function buildInProgressToolResults(
  messages: readonly Message[],
): Message | undefined {
  const last = messages.findLast(m => m.type === 'assistant')
  if (!last) return undefined
  const answered = new Set<string>()
  const calls: string[] = []
  for (const message of messages) {
    if (message.type === 'user' && Array.isArray(message.message.content)) {
      for (const block of message.message.content) {
        if (block.type === 'tool_result') answered.add(block.tool_use_id)
      }
    } else if (
      message.type === 'assistant' &&
      message.message.id === last.message.id
    ) {
      for (const block of message.message.content) {
        if (block.type === 'tool_use') calls.push(block.id)
      }
    }
  }
  const pending = calls.filter(id => !answered.has(id))
  if (pending.length === 0) return undefined
  return createUserMessage({
    content: pending.map(id => ({
      type: 'tool_result' as const,
      tool_use_id: id,
      content: TOOL_IN_PROGRESS,
    })),
    isMeta: true,
  })
}

/**
 * Lets a side question look things up: reads and searches this session may
 * already do without asking. Everything else is refused, never prompted for.
 */
const canReadOnly = readOnlyGate(
  'A side question can only read and search files this session may already read. Answer with what you have, or say it has to be asked in the main conversation.',
  'side_question',
)

/**
 * Whether the desktop app keeps this session, a side chat, from changing anything. The variable holds the worktree its
 * main conversation has moved to.
 */
export const isReadOnlySideChat = (): boolean =>
  !!process.env.NOA_CLAUDE_READ_ONLY_SIDE_CHAT

/** What such a side chat may use: the tools stay listed, which keeps its parent's cached prompt prefix. */
export function readOnlySideChatTools(canUseTool: CanUseToolFn): CanUseToolFn {
  const canRead = readOnlyGate(
    'This side chat can only read and search files in its folder and in the worktree the main conversation has moved to. Say that a change has to be asked for in the main conversation.',
    'side_chat',
    process.env.NOA_CLAUDE_READ_ONLY_SIDE_CHAT,
  )
  return (tool, ...rest) =>
    (MESSAGING_TOOLS.has(tool.name) ? canUseTool : canRead)(tool, ...rest)
}

function readOnlyGate(message: string, reason: string, directory?: string): CanUseToolFn {
  return async (tool, input, context, assistantMessage, toolUseID, forceDecision) => {
    // A hook wants the user asked first, and nobody is asked here.
    if (forceDecision && forceDecision.behavior !== 'allow') {
      return {
        behavior: 'deny' as const,
        message: forceDecision.message || message,
        decisionReason: forceDecision.decisionReason ?? { type: 'other' as const, reason },
      }
    }
    if (
      READING_TOOLS.has(tool.name) &&
      tool.inputSchema.safeParse(input).success &&
      tool.isReadOnly(input)
    ) {
      const decision = await hasPermissionsToUseTool(
        tool,
        input,
        directory ? withDirectory(context, directory) : context,
        assistantMessage,
        toolUseID,
      )
      if (decision.behavior === 'allow') return decision
    }
    return {
      behavior: 'deny' as const,
      message,
      decisionReason: { type: 'other' as const, reason },
    }
  }
}

/** Lets one more directory be read without naming it in the prompt, which would lose the cached prefix. */
function withDirectory(context: ToolUseContext, directory: string): ToolUseContext {
  return {
    ...context,
    getAppState: () => {
      const state = context.getAppState()
      const { additionalWorkingDirectories } = state.toolPermissionContext
      return {
        ...state,
        toolPermissionContext: {
          ...state.toolPermissionContext,
          additionalWorkingDirectories: new Map(additionalWorkingDirectories).set(
            directory,
            { path: directory, source: 'session' as const },
          ),
        },
      }
    },
  }
}

/** This session's side questions, with those of an earlier run of it. */
export async function openBtwHistory(): Promise<BtwHistory> {
  const history = getBtwHistory()
  if (!history.loaded) {
    history.loaded = true
    const saved = await loadBtwExchanges(getSessionId())
    for (const { question, response, agentId } of saved) {
      history.append(question, response, agentId)
    }
  }
  return history
}

/** Drops the given exchanges, and with them everything asked so far on resume. */
export function clearBtwExchanges(cleared: readonly BtwExchange[]): void {
  const history = getBtwHistory()
  history.replace(history.exchanges.filter(e => !cleared.includes(e)))
  saveBtwEntry(getSessionId(), { cleared: true })
  for (const exchange of history.exchanges) {
    saveBtwEntry(getSessionId(), exchange)
  }
}

/**
 * Run a side question using a forked agent.
 * Shares the parent's prompt cache — no thinking override, no cache write.
 * It can read and search files, and change nothing.
 *
 * Earlier /btw exchanges from this session are replayed before the question
 * (`threadHistory`), and a real answer is appended to that history. A caller
 * that keeps its own thread passes `history` instead.
 */
export async function runSideQuestion({
  question,
  cacheSafeParams,
  abortController,
  onRetry,
  onActivity,
  onText,
  threadHistory = true,
  history: exchanges,
  turnInProgress = true,
  agentId,
}: {
  question: string
  cacheSafeParams: CacheSafeParams
  abortController?: AbortController
  onRetry?: (retry: SideQuestionRetry) => void
  /** Told what it looks up, as it does. */
  onActivity?: (activity: string) => void
  /** Told the answer so far, as it is written. */
  onText?: (text: string) => void
  threadHistory?: boolean
  history?: readonly BtwExchange[]
  /** Whether the last tool calls without a result may still be running. */
  turnInProgress?: boolean
  /** The subagent the question is about, when asked from its transcript. */
  agentId?: string
}): Promise<SideQuestionResult> {
  const history = threadHistory ? getBtwHistory() : null
  const historyMessages = buildBtwHistoryMessages(
    exchanges ?? history?.exchanges.filter(e => e.agentId === agentId) ?? [],
  )
  const inProgress = turnInProgress
    ? buildInProgressToolResults(cacheSafeParams.forkContextMessages)
    : undefined

  try {
    const agentResult = await runForkedAgent({
      promptMessages: [
        ...(inProgress ? [inProgress] : []),
        ...historyMessages,
        createUserMessage({
          content: `${SIDE_QUESTION_REMINDER}\n\n${question}`,
        }),
      ],
      // Do NOT override thinkingConfig — thinking is part of the API cache key,
      // and diverging from the main thread's config busts the prompt cache.
      // Adaptive thinking on a quick Q&A has negligible overhead.
      cacheSafeParams,
      canUseTool: async (tool, input, ...rest) => {
        const decision = await canReadOnly(tool, input, ...rest)
        const activity = decision.behavior === 'allow' && tool.getActivityDescription?.(input)
        if (activity) onActivity?.(activity)
        return decision
      },
      querySource: 'side_question',
      forkLabel: 'side_question',
      maxTurns: MAX_TURNS,
      // No future request shares this suffix; skip writing cache entries.
      skipCacheWrite: true,
      // Sidechain entries are filtered out of resume/branch/stats anyway, so
      // recording would only re-write the whole fork context to the session log
      // (awaited before the first token) for nobody to read.
      skipTranscript: true,
      // A hook that approves a tool must not get around canReadOnly.
      overrides: { abortController, requireCanUseTool: true },
      onText,
      onMessage: message => {
        if (isAPIErrorMessage(message)) {
          onRetry?.({
            retryAttempt: message.retryAttempt,
            maxRetries: message.maxRetries,
            retryInMs: message.retryInMs,
            status: message.error?.status,
          })
        }
      },
    })

    const { response, synthetic } = extractSideQuestionResponse(
      agentResult.messages,
    )
    if (history && response && !synthetic) {
      history.append(question, response, agentId)
      saveBtwEntry(getSessionId(), { question, response, agentId })
    }
    return { response, synthetic, usage: agentResult.totalUsage }
  } catch (error) {
    if (abortController?.signal.aborted) {
      return {
        response: null,
        synthetic: false,
        usage: EMPTY_USAGE,
        aborted: true,
      }
    }
    throw error
  }
}

/**
 * Extract a display string from forked agent messages.
 *
 * IMPORTANT: claude.ts yields one AssistantMessage PER CONTENT BLOCK, not one
 * per API response. With adaptive thinking enabled (inherited from the main
 * thread to preserve the cache key), a thinking response arrives as:
 *   messages[0] = assistant { content: [thinking_block] }
 *   messages[1] = assistant { content: [text_block] }
 * So flatten every assistant message — picking the first one can yield a
 * thinking-only message with no text, which surfaces as "No response received".
 *
 * Other paths that leave no text to show:
 *   - Model attempts tool_use → content = [thinking, tool_use], no text.
 *     Rare — the system-reminder usually prevents this, but handled here.
 *   - API error exhausts retries → query yields system api_error + user
 *     interruption, no assistant message at all.
 */
export function extractSideQuestionResponse(messages: Message[]): {
  response: string | null
  synthetic: boolean
} {
  // Flatten all assistant content blocks across the per-block messages. An
  // API error arrives as an assistant message too; it is not part of the answer.
  // What it wrote before its last look-up is not part of the answer either.
  const answerFrom = messages.findLastIndex(m => m.type === 'user') + 1
  const blocksOf = (from: readonly Message[]) =>
    from.flatMap(m =>
      m.type === 'assistant' && !m.isApiErrorMessage ? m.message.content : [],
    )
  const assistantBlocks = blocksOf(messages.slice(answerFrom))
  const apiErrorMessage = messages.find(
    m => m.type === 'assistant' && m.isApiErrorMessage === true,
  )

  if (assistantBlocks.length > 0) {
    // Concatenate all text blocks (there's normally at most one, but be safe).
    const text = extractTextContent(assistantBlocks, '\n\n').trim()
    if (text) {
      return {
        response: [
          text,
          ...(containsLeakedToolCall(text) ? [NOT_EXECUTED_NOTICE] : []),
          ...(apiErrorMessage ? [CUT_OFF_NOTICE] : []),
        ].join('\n\n'),
        synthetic: false,
      }
    }

    // No text — check if the model tried to call a tool despite instructions.
    const toolUse = assistantBlocks.find(b => b.type === 'tool_use')
    if (toolUse) {
      const toolName = 'name' in toolUse ? toolUse.name : 'a tool'
      return {
        response: `(The model tried to call ${toolName} instead of answering directly. Try rephrasing or ask in the main conversation.)`,
        synthetic: true,
      }
    }
  }
  if (!apiErrorMessage && answerFrom > 0 && blocksOf(messages).length > 0) {
    return {
      response:
        '(It was still looking things up when it ran out of steps. Ask something narrower, or ask in the main conversation.)',
      synthetic: true,
    }
  }

  const apiErrorText = apiErrorMessage
    ? extractTextContent(apiErrorMessage.message.content, '\n\n').trim()
    : ''
  if (apiErrorText) {
    return {
      response: `(API error: ${
        apiErrorText.startsWith(`${API_ERROR_MESSAGE_PREFIX}: `)
          ? apiErrorText.slice(API_ERROR_MESSAGE_PREFIX.length + 2)
          : apiErrorText
      })`,
      synthetic: true,
    }
  }

  // No assistant content — likely API error exhausted retries. Surface the
  // first system api_error message so the user sees what happened.
  const apiErr = messages.find(isAPIErrorMessage)
  if (apiErr) {
    return {
      response: `(API error: ${formatAPIError(apiErr.error)})`,
      synthetic: true,
    }
  }

  return { response: null, synthetic: false }
}

function isAPIErrorMessage(message: Message): message is SystemAPIErrorMessage {
  return (
    message.type === 'system' &&
    'subtype' in message &&
    message.subtype === 'api_error'
  )
}
