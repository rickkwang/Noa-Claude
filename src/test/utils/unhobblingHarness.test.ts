import { afterEach, describe, expect, test } from 'bun:test'
import { getLocalTimeReminder } from '../../bootstrap/state.js'
import {
  isVerificationAgentEnabled,
  VERIFICATION_AGENT,
} from '../../tools/AgentTool/built-in/verificationAgent.js'
import { BashTool } from '../../tools/BashTool/BashTool.js'
import { TodoWriteTool } from '../../tools/TodoWriteTool/TodoWriteTool.js'
import { getTokenUsageAttachment } from '../../utils/attachments.js'

const ENV_KEYS = [
  'NOA_CLAUDE_VERIFICATION_AGENT',
  'CLAUDE_CODE_VERIFICATION_AGENT',
  'CLAUDE_CODE_ENABLE_TOKEN_USAGE_ATTACHMENT',
] as const

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
  {}
for (const key of ENV_KEYS) {
  savedEnv[key] = process.env[key]
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const val = savedEnv[key]
    if (val === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = val
    }
  }
})

describe('unhobbling harness optimizations (P0 + P1)', () => {
  test('verification agent is opt-in by default and respects env overrides', () => {
    delete process.env.NOA_CLAUDE_VERIFICATION_AGENT
    delete process.env.CLAUDE_CODE_VERIFICATION_AGENT
    expect(isVerificationAgentEnabled()).toBe(false)

    process.env.NOA_CLAUDE_VERIFICATION_AGENT = '1'
    expect(isVerificationAgentEnabled()).toBe(true)

    process.env.NOA_CLAUDE_VERIFICATION_AGENT = '0'
    expect(isVerificationAgentEnabled()).toBe(false)

    delete process.env.NOA_CLAUDE_VERIFICATION_AGENT
    process.env.CLAUDE_CODE_VERIFICATION_AGENT = 'true'
    expect(isVerificationAgentEnabled()).toBe(true)

    expect(VERIFICATION_AGENT.criticalSystemReminder_EXPERIMENTAL).toBeUndefined()
  })

  test('TodoWrite tool_result does not inject verification nudge', () => {
    const block = TodoWriteTool.mapToolResultToToolResultBlockParam(
      { oldTodos: [], newTodos: [] },
      'toolu_1',
    )
    expect(typeof block.content === 'string' ? block.content : '').not.toContain(
      'spawn the verification agent',
    )
  })

  test('localTimeReminder defaults to true for REPL sessions', () => {
    expect(getLocalTimeReminder()).toBe(true)
  })

  test('token_usage attachment emits by default at >= 30% usage and respects env toggle', () => {
    delete process.env.CLAUDE_CODE_ENABLE_TOKEN_USAGE_ATTACHMENT

    const makeAssistantMsg = (inputTokens: number) =>
      ({
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'ok' }],
          usage: {
            input_tokens: inputTokens,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 100,
          },
        },
      }) as any

    const low = getTokenUsageAttachment(
      [makeAssistantMsg(10_000)],
      'claude-sonnet-4-6',
      100_000,
    )
    expect(low).toEqual([])

    const high = getTokenUsageAttachment(
      [makeAssistantMsg(35_000)],
      'claude-sonnet-4-6',
      100_000,
    )
    expect(high).toHaveLength(1)
    expect(high[0]).toMatchObject({
      type: 'token_usage',
      used: 35_100,
      total: 80_000,
      remaining: 44_900,
    })

    process.env.CLAUDE_CODE_ENABLE_TOKEN_USAGE_ATTACHMENT = '0'
    expect(
      getTokenUsageAttachment(
        [makeAssistantMsg(80_000)],
        'claude-sonnet-4-6',
        100_000,
      ),
    ).toEqual([])

    process.env.CLAUDE_CODE_ENABLE_TOKEN_USAGE_ATTACHMENT = '1'
    const forced = getTokenUsageAttachment(
      [makeAssistantMsg(1_000)],
      'claude-sonnet-4-6',
      100_000,
    )
    expect(forced).toHaveLength(1)
  })

  test('BashTool appends elapsed/timeout note only for slow foreground commands', () => {
    const fast = BashTool.mapToolResultToToolResultBlockParam(
      {
        stdout: 'ok',
        stderr: '',
        interrupted: false,
        elapsedMs: 1200,
        timeoutMs: 120_000,
      },
      'toolu_fast',
    )
    expect(fast.content).toBe('ok')

    const slow = BashTool.mapToolResultToToolResultBlockParam(
      {
        stdout: 'done',
        stderr: '',
        interrupted: false,
        elapsedMs: 8_400,
        timeoutMs: 120_000,
      },
      'toolu_slow',
    )
    expect(slow.content).toBe('done\n(elapsed: 8s / timeout: 120s)')

    const bg = BashTool.mapToolResultToToolResultBlockParam(
      {
        stdout: '',
        stderr: '',
        interrupted: false,
        backgroundTaskId: 'bg_123',
        elapsedMs: 10_000,
        timeoutMs: 120_000,
      },
      'toolu_bg',
    )
    expect(typeof bg.content === 'string' ? bg.content : '').not.toContain(
      '(elapsed:',
    )
  })
})
