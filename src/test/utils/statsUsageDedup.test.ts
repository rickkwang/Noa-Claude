import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Message } from '../../types/message.js'
import {
  createSidechainTranscriptRecorder,
  flushSessionStorage,
  getAgentTranscriptPath,
  getProjectDir,
} from '../../utils/sessionStorage.js'
import { aggregateClaudeCodeStatsForRange } from '../../utils/stats.js'
import { clearStaleUsage } from '../../utils/tokens.js'

const savedConfigDir = process.env.CLAUDE_CONFIG_DIR
let configDir: string

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'noa-stats-dedup-'))
  process.env.CLAUDE_CONFIG_DIR = configDir
})

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir
  rmSync(configDir, { recursive: true, force: true })
})

function assistantEntry(
  id: string,
  block: Record<string, unknown>,
  usage: Record<string, number>,
  timestamp: string,
) {
  return {
    type: 'assistant',
    uuid: `${id}-${String(block.type)}`,
    timestamp,
    sessionId: 's1',
    message: {
      id,
      role: 'assistant',
      model: 'claude-opus-5',
      content: [block],
      usage,
    },
  }
}

describe('stats token usage', () => {
  test('counts one API response once, not once per content-block entry', async () => {
    const now = new Date().toISOString()
    // message_start snapshot on the first block, final usage on the last.
    const snapshot = {
      input_tokens: 2,
      output_tokens: 0,
      cache_read_input_tokens: 90_000,
      cache_creation_input_tokens: 1_000,
    }
    const final = { ...snapshot, output_tokens: 300 }
    const entries = [
      { type: 'user', uuid: 'u1', timestamp: now, sessionId: 's1', message: { role: 'user', content: 'hi' } },
      assistantEntry('msg_a', { type: 'thinking', thinking: '' }, snapshot, now),
      assistantEntry('msg_a', { type: 'text', text: 'ok' }, snapshot, now),
      assistantEntry('msg_a', { type: 'tool_use', id: 't1', name: 'Read', input: {} }, final, now),
    ]
    const projectDir = join(configDir, 'projects', 'p')
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(
      join(projectDir, 's1.jsonl'),
      entries.map(e => JSON.stringify(e)).join('\n') + '\n',
    )

    const stats = await aggregateClaudeCodeStatsForRange('7d')
    const usage = stats.modelUsage['claude-opus-5']!

    expect(usage.cacheReadInputTokens).toBe(90_000)
    expect(usage.cacheCreationInputTokens).toBe(1_000)
    expect(usage.inputTokens).toBe(2)
    expect(usage.outputTokens).toBe(300)
  })

  test('counts a response replayed into a forked transcript once', async () => {
    const now = new Date().toISOString()
    const usage = {
      input_tokens: 2,
      output_tokens: 100,
      cache_read_input_tokens: 50_000,
      cache_creation_input_tokens: 500,
    }
    const user = { type: 'user', uuid: 'u1', timestamp: now, sessionId: 's1', message: { role: 'user', content: 'hi' } }
    const parent = assistantEntry('msg_p', { type: 'text', text: 'ok' }, usage, now)
    const projectDir = join(configDir, 'projects', 'p')
    const subagentsDir = join(projectDir, 's1', 'subagents')
    mkdirSync(subagentsDir, { recursive: true })
    writeFileSync(join(projectDir, 's1.jsonl'), [user, parent].map(e => JSON.stringify(e)).join('\n') + '\n')
    // The compact fork's transcript replays the parent's history.
    writeFileSync(
      join(subagentsDir, 'agent-acompact-abc.jsonl'),
      [user, parent].map(e => JSON.stringify({ ...e, isSidechain: true })).join('\n') + '\n',
    )

    const stats = await aggregateClaudeCodeStatsForRange('7d')
    expect(stats.modelUsage['claude-opus-5']!.cacheReadInputTokens).toBe(50_000)
  })

  test('counts an entry re-appended with its finalized usage once', async () => {
    const now = new Date().toISOString()
    const user = { type: 'user', uuid: 'u1', timestamp: now, sessionId: 's1', message: { role: 'user', content: 'hi' } }
    const block = { type: 'tool_use', id: 't1', name: 'Read', input: {} }
    // Written before message_delta, then appended again once finalized.
    const unfinalized = assistantEntry('msg_a', block, { input_tokens: 0, output_tokens: 0 }, now)
    const finalized = assistantEntry('msg_a', block, { input_tokens: 5, output_tokens: 40, cache_read_input_tokens: 9_000 }, now)
    const projectDir = join(configDir, 'projects', 'p')
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(
      join(projectDir, 's1.jsonl'),
      [user, unfinalized, finalized].map(e => JSON.stringify(e)).join('\n') + '\n',
    )

    const stats = await aggregateClaudeCodeStatsForRange('7d')
    expect(stats.totalMessages).toBe(2)
    expect(stats.dailyActivity.reduce((n, d) => n + d.toolCallCount, 0)).toBe(1)
    expect(stats.modelUsage['claude-opus-5']!.cacheReadInputTokens).toBe(9_000)
  })

  test('keeps the usage of subagent replies a compaction kept', async () => {
    const savedPersistence = process.env.TEST_ENABLE_SESSION_PERSISTENCE
    process.env.TEST_ENABLE_SESSION_PERSISTENCE = '1'
    // Memoized, so it may still point at another test's config dir.
    getProjectDir.cache.clear?.()
    try {
      const usage = { input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 500 }
      const entry = assistantEntry('msg_k', { type: 'text', text: 'ok' }, usage, new Date().toISOString())
      const reply = { ...entry, message: { ...entry.message, stop_reason: 'end_turn' } } as unknown as Message
      const agentId = 'a0123456789abcdef'
      {
        await using transcript = createSidechainTranscriptRecorder(agentId, [])
        await transcript.record(reply)
        // The query loop yields kept messages again after the summary.
        await transcript.record(clearStaleUsage([reply])[0]!)
      }
      await flushSessionStorage()
      const lines = readFileSync(getAgentTranscriptPath(agentId as never), 'utf8').trim().split('\n')
      expect(lines.length).toBe(2)
      const stats = await aggregateClaudeCodeStatsForRange('7d')
      expect(stats.modelUsage['claude-opus-5']!.cacheReadInputTokens).toBe(50_000)
    } finally {
      getProjectDir.cache.clear?.()
      if (savedPersistence === undefined) delete process.env.TEST_ENABLE_SESSION_PERSISTENCE
      else process.env.TEST_ENABLE_SESSION_PERSISTENCE = savedPersistence
    }
  })
})
