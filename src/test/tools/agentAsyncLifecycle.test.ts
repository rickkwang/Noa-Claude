import { describe, expect, test } from 'bun:test'
// Import order matters: AgentTool.tsx must evaluate before agentToolUtils.
// There is a pre-existing circular dependency between them; entering the
// chain via agentToolUtils hits a TDZ on agentToolResultSchema.
import '../../tools/AgentTool/AgentTool.js'
import { runAsyncAgentLifecycle } from '../../tools/AgentTool/agentToolUtils.js'
import { AbortError } from '../../utils/errors.js'
import { dequeue } from '../../utils/messageQueueManager.js'
import { StopHookLimitError } from '../../query.js'
import {
  createAssistantAPIErrorMessage,
  createAssistantMessage,
  createUserMessage,
} from '../../utils/messages.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

function makeTask(agentId: string): Record<string, any> {
  return {
    type: 'local_agent',
    status: 'running',
    agentId,
    notified: false,
    pendingMessages: [],
    retain: false,
  }
}

function makeStore(task: Record<string, any>) {
  let state: any = {
    tasks: { [task.agentId]: task },
    // enqueueAgentNotification → abortSpeculation reads this
    speculation: { status: 'idle' },
  }
  return {
    getState: () => state,
    setAppState: (f: (prev: any) => any) => {
      state = f(state)
    },
  }
}

const metadata = {
  prompt: 'do the thing',
  resolvedAgentModel: 'test-model',
  isBuiltInAgent: true,
  startTime: Date.now(),
  agentType: 'general-purpose',
  isAsync: true,
  personalityName: undefined,
}

function baseArgs(
  task: Record<string, any>,
  store: ReturnType<typeof makeStore>,
  makeStream: () => AsyncGenerator<any, void>,
) {
  return {
    taskId: task.agentId,
    abortController: new AbortController(),
    makeStream,
    metadata,
    description: 'test task',
    toolUseContext: { options: { tools: [] } } as any,
    rootSetAppState: store.setAppState,
    agentIdForCleanup: task.agentId,
    enableSummarization: false,
    getWorktreeResult: async () => ({}),
  }
}

async function* streamOf(...messages: any[]): AsyncGenerator<any, void> {
  for (const m of messages) yield m
}

describe('runAsyncAgentLifecycle', () => {
  test('followUp result reaches the notification when the run completes and when it fails', async () => {
    for (const fails of [false, true]) {
      const task = makeTask(`agent-finish-${fails}`)
      const store = makeStore(task)
      // The notification queue is process-global; drop leftovers from other tests
      // so dequeue() returns this run's notification, not a stale one.
      while (dequeue()) {}
      await runAsyncAgentLifecycle({
        ...baseArgs(task, store, async function* () {
          yield createAssistantMessage({ content: 'last words' })
          if (fails) throw new Error('provider down')
        }),
        followUp: {
          next: () => undefined,
          finish: (last: string) => `first list kept; ended with: ${last}`,
          interrupted: (reason: string) => `first list kept; ended with: ${reason}`,
        },
      })
      const value = dequeue()?.value
      expect(value).toContain(`<status>${fails ? 'failed' : 'completed'}</status>`)
      expect(value).toContain(`<result>first list kept; ended with: ${fails ? 'provider down' : 'last words'}</result>`)
    }
  })

  test('completed run transitions status, notifies, and counts seeded messages in the result', async () => {
    const task = makeTask('agent-complete')
    const store = makeStore(task)
    // finalizeAgentTool takes content from the LAST assistant message but
    // counts tool uses across all messages — a tool_use in the seed proves
    // seeding reached finalize.
    const seed = createAssistantMessage({
      content: [{ type: 'tool_use', id: 'tu_seed', name: 'Bash', input: {} }],
    })
    const streamed = createAssistantMessage({ content: 'stream text from background' })

    await runAsyncAgentLifecycle({
      ...baseArgs(task, store, () => streamOf(streamed)),
      seedMessages: [seed],
    })

    const final = store.getState().tasks['agent-complete']
    expect(final.status).toBe('completed')
    expect(final.notified).toBe(true)
    expect(final.result.totalToolUseCount).toBe(1)
    expect(JSON.stringify(final.result.content)).toContain(
      'stream text from background',
    )
  })

  test('abort transitions to killed and still notifies with the seeded partial result', async () => {
    const task = makeTask('agent-killed')
    const store = makeStore(task)
    const seed = createAssistantMessage({ content: 'partial work before kill' })

    await runAsyncAgentLifecycle({
      ...baseArgs(task, store, async function* () {
        throw new AbortError()
      }),
      seedMessages: [seed],
    })

    const final = store.getState().tasks['agent-killed']
    expect(final.status).toBe('killed')
    expect(final.notified).toBe(true)
    // The notification's finalMessage is extractPartialResult(agentMessages),
    // which must include the SEEDED foreground work — otherwise the parent
    // loses everything the agent did before backgrounding.
    let killedNotification: string | undefined
    let cmd
    while ((cmd = dequeue())) {
      if (typeof cmd.value === 'string' && cmd.value.includes('agent-killed')) {
        killedNotification = cmd.value
      }
    }
    expect(killedNotification).toBeDefined()
    expect(killedNotification).toContain('partial work before kill')
  })

  test('retain=true task accumulates streamed messages on the task record', async () => {
    const task = makeTask('agent-retain')
    task.retain = true
    const store = makeStore(task)
    const seed = createAssistantMessage({ content: 'seed line' })
    const streamed = createAssistantMessage({ content: 'streamed line' })

    await runAsyncAgentLifecycle({
      ...baseArgs(task, store, () => streamOf(streamed)),
      seedMessages: [seed],
    })

    const final = store.getState().tasks['agent-retain']
    expect(final.status).toBe('completed')
    // Only streamed messages are appended live — seeds were already written
    // to disk by the foreground run and are merged from disk by the reader.
    const texts = (final.messages ?? []).map((m: any) =>
      JSON.stringify(m.message?.content ?? m),
    )
    expect(texts.some((t: string) => t.includes('streamed line'))).toBe(true)
    expect(texts.some((t: string) => t.includes('seed line'))).toBe(false)
  })

  test('stream error transitions to failed and notifies', async () => {
    const task = makeTask('agent-failed')
    const store = makeStore(task)

    await runAsyncAgentLifecycle({
      ...baseArgs(task, store, async function* () {
        throw new Error('boom')
      }),
    })

    const final = store.getState().tasks['agent-failed']
    expect(final.status).toBe('failed')
    expect(final.error).toBe('boom')
    expect(final.notified).toBe(true)
  })

  test('a failed run hands back its work after an API error, but not after a stop hook rejects it', async () => {
    const work = [
      createAssistantMessage({
        content: [
          { type: 'text', text: 'partial work' },
          { type: 'tool_use', id: 'out_1', name: 'StructuredOutput', input: { answer: 42 } },
        ] as never,
      }),
      createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'out_1', content: 'ok' }] }),
    ]
    const notificationFor = async (id: string, end: () => AsyncGenerator<any, void>) => {
      while (dequeue()) {}
      const task = makeTask(id)
      const store = makeStore(task)
      await runAsyncAgentLifecycle({
        ...baseArgs(task, store, async function* () {
          yield* streamOf(...work)
          yield* end()
        }),
        toolUseContext: {
          options: { tools: [] },
          getAppState: () => ({ toolPermissionContext: { mode: 'default' } }),
        } as any,
      })
      expect(store.getState().tasks[id].status).toBe('failed')
      return String(dequeue()?.value)
    }

    const cutOff = await notificationFor('agent-api-error', () =>
      streamOf(createAssistantAPIErrorMessage({ content: 'API Error: 529', error: 'server_error' })),
    )
    expect(cutOff).toContain('<status>failed</status>')
    expect(cutOff).toContain('partial work')
    expect(cutOff).toContain('Structured output:')
    expect(cutOff).toContain('42')

    const rejected = await notificationFor('agent-hook-limit', async function* () {
      throw new StopHookLimitError('verification failed')
    })
    expect(rejected).toContain('verification failed')
    expect(rejected).not.toContain('partial work')
    expect(rejected).not.toContain('Structured output:')
  })

  test('runs without seedMessages (async-from-start path unchanged)', async () => {
    const task = makeTask('agent-noseed')
    const store = makeStore(task)
    const streamed = createAssistantMessage({ content: 'only stream' })

    await runAsyncAgentLifecycle({
      ...baseArgs(task, store, () => streamOf(streamed)),
    })

    const final = store.getState().tasks['agent-noseed']
    expect(final.status).toBe('completed')
    expect(JSON.stringify(final.result)).toContain('only stream')
  })
})
