import type { ToolUseBlock } from '@anthropic-ai/sdk/resources/index.mjs'
import { APIConnectionError } from '@anthropic-ai/sdk'
import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import type { ToolUseContext } from '../../Tool.js'
import { query } from '../../query.js'
import type { QueryDeps } from '../../query/deps.js'
import type { Terminal } from '../../query/transitions.js'
import { FallbackTriggeredError } from '../../services/api/withRetry.js'
import type { Message } from '../../types/message.js'
import {
  createAssistantAPIErrorMessage,
  createAssistantMessage,
  createSystemAPIErrorMessage,
  createUserMessage,
} from '../../utils/messages.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { createThreadGoal } from '../../utils/goalState.js'
import {
  CLEARED_RESULTS_ANTI_REDO_NOTICE,
  clearOldToolResults,
} from '../../services/compact/microCompact.js'
import { tokenCountWithEstimation } from '../../utils/tokens.js'

// Loop-level tests for queryLoop's recovery paths, driven through QueryDeps
// injection (same harness as streamingToolExecution.test.ts). Each test
// asserts the externally observable contract: which messages reach the
// consumer, what the model sees on retry, and the Terminal reason.

function createContext(
  tools: ToolUseContext['options']['tools'] = [],
  goal?: Record<string, unknown>,
): ToolUseContext {
  const appState = {
    toolPermissionContext: { mode: 'default' },
    agentDefinitions: {
      activeAgents: [],
      allAgents: [],
      allowedAgentTypes: [],
    },
    sessionHooks: new Map(),
    mcp: { tools: [], clients: [] },
    fastMode: false,
    effortValue: undefined,
    advisorModel: undefined,
    goal,
  }
  return {
    options: {
      commands: [],
      debug: false,
      mainLoopModel: 'main-model',
      tools,
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: {
        activeAgents: [],
        allAgents: [],
        allowedAgentTypes: [],
      },
    },
    abortController: new AbortController(),
    readFileState: {} as ToolUseContext['readFileState'],
    getAppState: () => appState as unknown as ReturnType<ToolUseContext['getAppState']>,
    setAppState: () => {},
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    messages: [],
  } as ToolUseContext
}

function makeDeps(
  callModel: QueryDeps['callModel'],
  overrides?: Partial<QueryDeps>,
): Partial<QueryDeps> {
  let uuidCounter = 0
  return {
    uuid: () =>
      `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, '0')}`,
    microcompact: async messages => ({ messages }),
    autocompact: async () => ({ wasCompacted: false }),
    callModel,
    ...overrides,
  } as Partial<QueryDeps>
}

// Drives the generator manually so the Terminal return value is observable —
// production callers use for-await and discard it.
async function drain(params: {
  deps: Partial<QueryDeps>
  toolUseContext?: ToolUseContext
  maxTurns?: number
  fallbackModel?: string
  messages?: Message[]
}): Promise<{ events: Message[]; terminal: Terminal }> {
  const gen = query({
    messages: params.messages ?? [createUserMessage({ content: 'start' })],
    systemPrompt: asSystemPrompt([]),
    userContext: {},
    systemContext: {},
    canUseTool: async (_tool, input) => ({
      behavior: 'allow',
      updatedInput: input,
    }),
    toolUseContext: params.toolUseContext ?? createContext(),
    querySource: 'repl_main_thread',
    deps: params.deps,
    maxTurns: params.maxTurns,
    fallbackModel: params.fallbackModel,
  })
  const events: Message[] = []
  let result = await gen.next()
  while (!result.done) {
    events.push(result.value as Message)
    result = await gen.next()
  }
  return { events, terminal: result.value }
}

function maxOutputTokensError() {
  return createAssistantAPIErrorMessage({
    content: 'max output tokens reached',
    apiError: 'max_output_tokens',
  })
}

function yieldedMaxOutputTokensErrors(events: Message[]) {
  return events.filter(
    e => e.type === 'assistant' && e.apiError === 'max_output_tokens',
  )
}

describe('query loop recovery', () => {
  test.each(['prefix', 'tail', 'no-usage', 'split-response', 'retry', 'malformed-retry', 'refresh'])(
    'microcompact savings use the API anchor correctly: %s',
    async position => {
      const context = createContext()
      const history: Message[] = []
      for (let i = 0; i < 3; i++) {
        history.push(createAssistantMessage({ content: [{
          type: 'tool_use', id: `read-${i}`, name: 'Read', input: { file_path: `/tmp/read-${i}` },
        }] }))
        history.push(createUserMessage({ content: [{
          type: 'tool_result', tool_use_id: `read-${i}`, content: 'x'.repeat(80000),
        }] }))
      }
      const anchor = createAssistantMessage({ content: 'Continue.' })
      anchor.message.usage.input_tokens = 185000
      anchor.message.usage.output_tokens = 10
      anchor.message.model = 'claude-sonnet-4-6'
      if (position === 'tail') history.unshift(anchor)
      else if (position !== 'no-usage') history.push(anchor)
      if (position === 'split-response') {
        const sibling = createAssistantMessage({ content: 'Sibling.' })
        sibling.message.model = anchor.message.model
        sibling.message.id = anchor.message.id
        history.unshift(sibling)
      }
      const observed: number[] = []
      let calls = 0
      const { terminal } = await drain({
        messages: history,
        toolUseContext: context,
        deps: makeDeps(async function* () {
          calls++
          if (position === 'retry' && calls === 1) yield maxOutputTokensError()
          else if (position === 'malformed-retry' && calls === 1) {
            const response = createAssistantMessage({ content: 'Calling a tool.' })
            response.message.model = anchor.message.model
            response.message.usage.input_tokens = 100000
            response.message.stop_reason = 'tool_use'
            yield response
          }
          else if (position === 'refresh' && calls === 1) {
            const response = createAssistantMessage({ content: [{
              type: 'tool_use', id: 'refresh', name: 'UnknownTool', input: {},
            }] })
            response.message.model = anchor.message.model
            response.message.usage.input_tokens = 100000
            response.message.usage.output_tokens = 10
            yield response
          }
          else yield createAssistantMessage({ content: 'Done.' })
        }, {
          microcompact: async messages => ({ messages: clearOldToolResults(messages, 1)?.messages ?? messages }),
          autocompact: async (messages, _context, _cache, _source, _tracking, tokensFreed = 0) => {
            observed.push(tokenCountWithEstimation(messages) - tokensFreed)
            return { wasCompacted: false }
          },
        }),
      })
      expect(terminal.reason).toBe('completed')
      expect(observed).toHaveLength(['retry', 'malformed-retry', 'refresh'].includes(position) ? 2 : 1)
      // Two 80K-character results become short markers; no second subtraction
      // when the changed results are already after the API usage anchor.
      for (const [index, count] of observed.entries()) {
        if (position === 'refresh' && index === 1) {
          expect(count).toBeGreaterThan(100000)
          expect(count).toBeLessThan(101000)
        } else if (['prefix', 'retry', 'malformed-retry', 'refresh'].includes(position)) {
          expect(count).toBeGreaterThan(144000)
          expect(count).toBeLessThan(146000)
        } else if (position === 'tail' || position === 'split-response') {
          expect(count).toBeGreaterThan(204000)
          expect(count).toBeLessThan(206000)
        } else {
          expect(count).toBeGreaterThan(19000)
          expect(count).toBeLessThan(21000)
        }
      }
    },
  )

  test('the cleared-results notice is yielded so the transcript keeps it', async () => {
    const seen: Message[][] = []
    const { events, terminal } = await drain({
      deps: makeDeps(async function* ({ messages }) {
        seen.push(messages)
        yield createAssistantMessage({ content: 'Done.' })
      }, {
        microcompact: async messages => ({ messages, trigger: 'size' }),
      }),
    })
    const isNotice = (m: Message) =>
      m.type === 'attachment' &&
      m.attachment.type === 'critical_system_reminder' &&
      m.attachment.content === CLEARED_RESULTS_ANTI_REDO_NOTICE
    expect(terminal.reason).toBe('completed')
    expect(events.filter(isNotice)).toHaveLength(1)
    expect(seen[0]!.filter(isNotice)).toHaveLength(1)
  })

  test('exhausted empty responses schedule recovery for an active interactive goal', async () => {
    const context = createContext()
    let appState = { ...context.getAppState(), goal: createThreadGoal({ objective: 'Finish fixture', tokenBudget: null, now: Date.now() }) }
    context.getAppState = () => appState
    context.setAppState = update => { appState = update(appState) as typeof appState }
    context.options.isNonInteractiveSession = false
    const { events } = await drain({ toolUseContext: context, deps: makeDeps(async function* () {}) })
    expect(events.filter(e => e.type === 'assistant').map(e => String(e.error))).toContain('empty_response')
    expect(appState.goal.status === 'paused' || appState.goal.retryAt !== null).toBe(true)
  }, 5000)

  test('max_output_tokens: retries at a higher cap before injecting a resume prompt', async () => {
    const callMessages: Message[][] = []
    const outputCaps: (number | undefined)[] = []
    const deps = makeDeps(async function* ({ messages, options }) {
      callMessages.push(messages)
      outputCaps.push(options.maxOutputTokensOverride)
      if (callMessages.length <= 2) {
        yield maxOutputTokensError()
        return
      }
      yield createAssistantMessage({ content: 'recovered' })
    })

    const { events, terminal } = await drain({ deps })

    expect(outputCaps).toEqual([undefined, 128_000, 128_000])
    expect(callMessages[1]).toEqual(callMessages[0]!)
    const retryPrompt = callMessages[2]!.at(-1)!
    expect(retryPrompt.type).toBe('user')
    expect(String(retryPrompt.message?.content)).toContain(
      'Output token limit hit',
    )
    // The withheld error never reached the consumer.
    expect(yieldedMaxOutputTokensErrors(events)).toHaveLength(0)
    expect(terminal).toEqual({ reason: 'completed' })
  }, 5000)

  test('max_output_tokens: surfaces the error after the recovery limit is exhausted', async () => {
    let calls = 0
    const deps = makeDeps(async function* () {
      calls += 1
      yield maxOutputTokensError()
    })

    const { events, terminal } = await drain({ deps })

    // Initial attempt, one cap escalation, then three continuation attempts.
    expect(calls).toBe(5)
    // Only the final, unrecoverable error surfaces to the consumer.
    expect(yieldedMaxOutputTokensErrors(events)).toHaveLength(1)
    expect(terminal).toMatchObject({ reason: 'api_error' })
  }, 5000)

  test('model fallback: retries on the fallback model without mutating caller options', async () => {
    const observedModels: string[] = []
    const deps = makeDeps(async function* ({ options }) {
      observedModels.push(options.model)
      if (observedModels.length === 1) {
        throw new FallbackTriggeredError('main-model', 'fallback-model')
      }
      yield createAssistantMessage({ content: 'done on fallback' })
    })
    const toolUseContext = createContext()

    const { events, terminal } = await drain({
      deps,
      toolUseContext,
      fallbackModel: 'fallback-model',
    })

    expect(observedModels).toEqual(['main-model', 'fallback-model'])
    const warning = events.find(
      e => e.type === 'system' && String(e.content).includes('Switched to'),
    )
    expect(warning).toBeDefined()
    // e942fd09 regression guard: options is shared by reference with the
    // caller; the fallback switch must copy, not mutate.
    expect(toolUseContext.options.mainLoopModel).toBe('main-model')
    expect(terminal).toEqual({ reason: 'completed' })
  }, 5000)

  // Partial output from the abandoned attempt is not resent to the fallback
  // model, so it must not survive in the transcript either.
  test('model fallback: partial output from the first model is retracted', async () => {
    const callMessages: Message[][] = []
    const deps = makeDeps(async function* ({ messages }) {
      callMessages.push(messages)
      if (callMessages.length === 1) {
        yield createAssistantMessage({ content: 'partial from main' })
        throw new FallbackTriggeredError('main-model', 'fallback-model')
      }
      yield createAssistantMessage({ content: 'done on fallback' })
    })
    const start = createUserMessage({ content: 'start' })

    const { events } = await drain({
      deps,
      messages: [start],
      fallbackModel: 'fallback-model',
    })

    const retracted = new Set(
      events.flatMap(e =>
        (e as { type: string }).type === 'tombstone'
          ? [(e as unknown as { message: Message }).message]
          : [],
      ),
    )
    const transcript = [start, ...events].filter(
      e => (e.type === 'user' || e.type === 'assistant') && !retracted.has(e),
    )
    expect(transcript.slice(0, -1)).toEqual(callMessages[1]!)
  }, 5000)

  test('streaming fallback that also fails keeps the partial reply', async () => {
    const partial = createAssistantMessage({ content: 'partial before the drop' })
    const deps = makeDeps(async function* ({ options }) {
      yield partial
      options.onStreamingFallback?.()
      // The non-streaming fallback's retries announce themselves first.
      yield createSystemAPIErrorMessage(new APIConnectionError({}), 500, 1, 10)
      yield createAssistantAPIErrorMessage({ content: 'Connection error.' })
    })

    const { events, terminal } = await drain({ deps })

    expect(
      events.some(
        e =>
          (e as { type: string }).type === 'tombstone' &&
          (e as unknown as { message: Message }).message === partial,
      ),
    ).toBe(false)
    expect(terminal.reason).toBe('api_error')
  }, 5000)

  test('streaming fallback that succeeds retracts the partial reply', async () => {
    const partial = createAssistantMessage({ content: 'partial before the drop' })
    const deps = makeDeps(async function* ({ options }) {
      yield partial
      options.onStreamingFallback?.()
      yield createSystemAPIErrorMessage(new APIConnectionError({}), 500, 1, 10)
      yield createAssistantMessage({ content: 'full reply' })
    })

    const { events } = await drain({ deps })

    expect(
      events.some(
        e =>
          (e as { type: string }).type === 'tombstone' &&
          (e as unknown as { message: Message }).message === partial,
      ),
    ).toBe(true)
  }, 5000)

  test('empty assistant turn: yields a retryable empty_response error instead of silence', async () => {
    const deps = makeDeps(async function* () {
      // Model produced nothing.
    })

    const { events, terminal } = await drain({ deps })

    const errorEvent = events.find(
      e => e.type === 'assistant' && e.isApiErrorMessage,
    )
    expect(errorEvent).toBeDefined()
    expect(errorEvent!.error).toBe('empty_response')
    expect(terminal).toEqual({ reason: 'completed', failure: 'transient' })
  }, 5000)

  test('empty assistant turn: nudges once, and the nudged answer ends the turn', async () => {
    const callMessages: Message[][] = []
    const deps = makeDeps(async function* ({ messages }) {
      callMessages.push(messages)
      if (callMessages.length === 1) return
      yield createAssistantMessage({ content: 'answer' })
    })

    const { events, terminal } = await drain({ deps })

    expect(callMessages).toHaveLength(2)
    expect(JSON.stringify(callMessages[1]!.at(-1))).toContain(
      'had no visible output',
    )
    expect(events.some(e => e.type === 'assistant' && e.isApiErrorMessage)).toBe(false)
    expect(terminal).toEqual({ reason: 'completed' })
  }, 5000)

  // The next turn's history is rebuilt from what the loop yields, so it must
  // match what the retry sent: nudge recorded, empty response retracted.
  test('empty assistant turn: the transcript replays exactly what the retry sent', async () => {
    const callMessages: Message[][] = []
    const deps = makeDeps(async function* ({ messages }) {
      callMessages.push(messages)
      yield createAssistantMessage({
        content:
          callMessages.length === 1
            ? [{ type: 'thinking', thinking: 'hm', signature: 'sig' }]
            : 'answer',
      })
    })
    const start = createUserMessage({ content: 'start' })

    const { events } = await drain({ deps, messages: [start] })

    const retracted = new Set(
      events.flatMap(e =>
        (e as { type: string }).type === 'tombstone'
          ? [(e as unknown as { message: Message }).message]
          : [],
      ),
    )
    const transcript = [start, ...events].filter(
      e => (e.type === 'user' || e.type === 'assistant') && !retracted.has(e),
    )
    expect(transcript.slice(0, -1)).toEqual(callMessages[1]!)
  }, 5000)

  test('empty assistant turn after StructuredOutput: ends cleanly, no nudge or error', async () => {
    const toolUse = createAssistantMessage({
      content: [
        { type: 'tool_use', id: 'so1', name: 'StructuredOutput', input: { ok: true } },
      ],
    })
    const toolResult = createUserMessage({
      content: [{ type: 'tool_result', tool_use_id: 'so1', content: 'ok' }],
    })
    let calls = 0
    const deps = makeDeps(async function* () {
      calls++
    })

    const { events, terminal } = await drain({
      deps,
      messages: [createUserMessage({ content: 'start' }), toolUse, toolResult],
    })

    expect(calls).toBe(1)
    expect(events.some(e => e.type === 'assistant' && e.isApiErrorMessage)).toBe(false)
    expect(terminal).toEqual({ reason: 'completed' })
  }, 5000)

  test('malformed tool call: drops the broken response and retries once', async () => {
    const callMessages: Message[][] = []
    const deps = makeDeps(async function* ({ messages }) {
      callMessages.push(messages)
      if (callMessages.length === 1) {
        const broken = createAssistantMessage({ content: 'Let me edit it.' })
        broken.message!.stop_reason = 'tool_use'
        yield broken
        return
      }
      yield createAssistantMessage({ content: 'done' })
    })

    const { events, terminal } = await drain({ deps })

    expect(callMessages).toHaveLength(2)
    const retry = JSON.stringify(callMessages[1])
    expect(retry).toContain('failed to produce a valid tool call')
    expect(retry).not.toContain('Let me edit it.')
    expect(events.some(e => (e as { type: string }).type === 'tombstone')).toBe(true)
    expect(terminal).toEqual({ reason: 'completed' })
  }, 5000)

  test('malformed tool call: failing after two retries surfaces an error', async () => {
    let calls = 0
    const deps = makeDeps(async function* () {
      calls++
      const broken = createAssistantMessage({ content: 'Let me edit it.' })
      broken.message!.stop_reason = 'tool_use'
      yield broken
    })

    const { events, terminal } = await drain({ deps })

    expect(calls).toBe(3)
    const error = events.find(e => e.type === 'assistant' && e.isApiErrorMessage)
    expect(JSON.stringify(error)).toContain('could not be parsed')
    expect(terminal).toEqual({ reason: 'malformed_tool_use_exhausted' })
  }, 5000)

  test('stop hook blocking: feeds the error back to the model with stop_hook_active set', async () => {
    const callMessages: Message[][] = []
    const stopHookActiveFlags: Array<boolean | undefined> = []
    let alreadyBlocked = false

    const stopHooks: QueryDeps['stopHooks'] = async function* (
      _messages,
      _assistant,
      _systemPrompt,
      _userContext,
      _systemContext,
      _toolUseContext,
      _querySource,
      stopHookActive,
    ) {
      stopHookActiveFlags.push(stopHookActive)
      if (!alreadyBlocked) {
        alreadyBlocked = true
        return {
          blockingErrors: [
            createUserMessage({
              content: 'Stop hook: lint failed, fix it',
              isMeta: true,
            }),
          ],
          preventContinuation: false,
        }
      }
      return { blockingErrors: [], preventContinuation: false }
    }

    const deps = makeDeps(
      async function* ({ messages }) {
        callMessages.push(messages)
        yield createAssistantMessage({ content: `attempt ${callMessages.length}` })
      },
      { stopHooks },
    )

    const { terminal } = await drain({ deps })

    // Blocking error triggers one re-query with the error appended …
    expect(callMessages.length).toBe(2)
    const feedback = callMessages[1]!.at(-1)!
    expect(String(feedback.message?.content)).toContain('lint failed')
    // … and the second stop-hook round sees stop_hook_active so a
    // misbehaving hook can break the cycle.
    expect(stopHookActiveFlags).toEqual([undefined, true])
    expect(terminal).toEqual({ reason: 'completed' })
  }, 5000)

  test('stop hook block cap: a hook that always blocks is overridden after the cap', async () => {
    const prevCap = process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP
    process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = '2'
    try {
      let modelCalls = 0
      const stopHooks: QueryDeps['stopHooks'] = async function* () {
        // A misbehaving hook that blocks every time, ignoring
        // stop_hook_active. Without the cap this loops forever.
        return {
          blockingErrors: [
            createUserMessage({ content: 'Stop hook: still bad', isMeta: true }),
          ],
          preventContinuation: false,
        }
      }
      const deps = makeDeps(
        async function* () {
          modelCalls += 1
          yield createAssistantMessage({ content: 'done' })
        },
        { stopHooks },
      )

      const { events, terminal } = await drain({ deps })

      // Initial attempt + 2 allowed blocking continues; the 3rd block
      // (count 3 > cap 2) ends the turn.
      expect(modelCalls).toBe(3)
      const warning = events.find(
        e =>
          e.type === 'system' &&
          String(e.content).includes('A hook blocked the turn from ending'),
      )
      expect(warning).toBeDefined()
      expect(terminal).toEqual({ reason: 'stop_hook_block_limit' })
    } finally {
      if (prevCap === undefined) {
        delete process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP
      } else {
        process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = prevCap
      }
    }
  }, 5000)

  test('stop hook blocking: maxTurns still wins over the block cap', async () => {
    const stopHooks: QueryDeps['stopHooks'] = async function* () {
      return {
        blockingErrors: [
          createUserMessage({ content: 'Stop hook: blocked', isMeta: true }),
        ],
        preventContinuation: false,
      }
    }
    const deps = makeDeps(
      async function* () {
        yield createAssistantMessage({ content: 'done' })
      },
      { stopHooks },
    )

    const { events, terminal } = await drain({ deps, maxTurns: 2 })

    expect(terminal).toEqual({ reason: 'max_turns', turnCount: 3 })
    const attachment = events.find(
      e =>
        e.type === 'attachment' && e.attachment?.type === 'max_turns_reached',
    )
    expect(attachment).toBeDefined()
  }, 5000)

  test('rapid refill breaker: autocompact trip ends the turn before any model call', async () => {
    let modelCalls = 0
    const deps = makeDeps(
      async function* () {
        modelCalls += 1
        yield createAssistantMessage({ content: 'unreachable' })
      },
      {
        autocompact: async () => ({
          wasCompacted: false,
          rapidRefillTripped: 3,
        }),
      },
    )

    const { events, terminal } = await drain({ deps })

    expect(modelCalls).toBe(0)
    const errorEvent = events.find(
      e => e.type === 'assistant' && e.isApiErrorMessage,
    )
    expect(errorEvent).toBeDefined()
    expect(JSON.stringify(errorEvent)).toContain('Autocompact is thrashing')
    expect(terminal).toEqual({ reason: 'rapid_refill_breaker' })
  }, 5000)

  test('stop hook preventContinuation: ends the turn with stop_hook_prevented', async () => {
    let modelCalls = 0
    const stopHooks: QueryDeps['stopHooks'] = async function* () {
      return { blockingErrors: [], preventContinuation: true }
    }
    const deps = makeDeps(
      async function* () {
        modelCalls += 1
        yield createAssistantMessage({ content: 'done' })
      },
      { stopHooks },
    )

    const { terminal } = await drain({ deps })

    expect(modelCalls).toBe(1)
    expect(terminal).toEqual({ reason: 'stop_hook_prevented' })
  }, 5000)

  test('goal prompt: injected once even when a stop-hook block re-enters the loop', async () => {
    // budget_limited passes shouldInjectGoalPrompt but skips the goal
    // evaluator (which only runs for 'active' and would fork a side-query).
    const goal = {
      objective: 'finish the migration',
      status: 'budget_limited',
      tokenBudget: 1000,
      verifyCommand: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      autoContinueTurns: 0,
      maxAutoContinueTurns: 10,
      lastEvaluatorReason: null,
      completedAt: null,
      stopReason: null,
      createdAt: 0,
      updatedAt: 0,
    }

    const callMessages: Message[][] = []
    let alreadyBlocked = false
    const stopHooks: QueryDeps['stopHooks'] = async function* () {
      if (!alreadyBlocked) {
        alreadyBlocked = true
        return {
          blockingErrors: [
            createUserMessage({ content: 'Stop hook: blocked', isMeta: true }),
          ],
          preventContinuation: false,
        }
      }
      return { blockingErrors: [], preventContinuation: false }
    }
    const deps = makeDeps(
      async function* ({ messages }) {
        callMessages.push(messages)
        yield createAssistantMessage({ content: 'done' })
      },
      { stopHooks },
    )

    const { terminal } = await drain({
      deps,
      toolUseContext: createContext([], goal),
    })

    expect(callMessages.length).toBe(2)
    // Regression guard: stop_hook_blocking re-enters the loop without
    // bumping turnCount; a turnCount===1 injection guard prepended a second
    // copy of the goal prompt on the retry iteration.
    for (const call of callMessages) {
      const goalPromptCount = call.filter(
        m =>
          m.type === 'attachment' &&
          m.attachment.type === 'critical_system_reminder' &&
          m.attachment.content.includes('<untrusted_objective>'),
      ).length
      expect(goalPromptCount).toBe(1)
    }
    expect(terminal).toEqual({ reason: 'completed' })
  }, 5000)

  test('deps: explicitly-undefined members fall back to production deps', async () => {
    const deps = makeDeps(async function* () {
      yield createAssistantMessage({ content: 'ok' })
    })
    // A sparse Partial<QueryDeps> can carry undefined values; they must not
    // clobber production implementations (uuid here — calling undefined()
    // would throw at queryTracking setup).
    deps.uuid = undefined

    const { terminal } = await drain({ deps })

    expect(terminal).toEqual({ reason: 'completed' })
  }, 5000)

  test('maxTurns: stops the tool-use loop with a max_turns terminal and attachment', async () => {
    const inputSchema = z.object({})
    const tool = {
      name: 'LoopTool',
      inputSchema,
      async call() {
        return { data: { output: 'ok' } }
      },
      async description() {
        return 'loop tool'
      },
      isConcurrencySafe() {
        return true
      },
      isReadOnly() {
        return true
      },
      isEnabled() {
        return true
      },
      async checkPermissions() {
        return { behavior: 'allow' }
      },
      async prompt() {
        return ''
      },
      userFacingName() {
        return 'LoopTool'
      },
      toAutoClassifierInput() {
        return ''
      },
      mapToolResultToToolResultBlockParam(
        content: { output: string },
        toolUseID: string,
      ) {
        return {
          type: 'tool_result',
          tool_use_id: toolUseID,
          content: content.output,
        }
      },
      renderToolUseMessage() {
        return null
      },
      maxResultSizeChars: 1000,
    } as never

    let calls = 0
    const deps = makeDeps(async function* () {
      calls += 1
      yield createAssistantMessage({
        content: [
          {
            type: 'tool_use',
            id: `toolu_loop_${calls}`,
            name: 'LoopTool',
            input: {},
          } as ToolUseBlock,
        ],
      })
    })

    const { events, terminal } = await drain({
      deps,
      toolUseContext: createContext([tool]),
      maxTurns: 2,
    })

    expect(calls).toBe(2)
    expect(terminal).toEqual({ reason: 'max_turns', turnCount: 3 })
    const attachment = events.find(
      e =>
        e.type === 'attachment' &&
        e.attachment?.type === 'max_turns_reached',
    )
    expect(attachment).toBeDefined()
  }, 5000)
})
