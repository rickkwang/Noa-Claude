import { describe, expect, test } from 'bun:test'
import {
  buildCompactMemoryLines,
  buildSearchingPastContextSection,
} from '../../memdir/memdir.js'
import {
  parseSelectedMemoriesResponse,
  resolveMemorySelectorModel,
} from '../../memdir/findRelevantMemories.js'
import { isAutoDreamEnabled } from '../../services/autoDream/config.js'
import { buildConsolidationPrompt } from '../../services/autoDream/consolidationPrompt.js'
import { hasEnoughContextForMemoryRecall } from '../../utils/attachments.js'

describe('autoDream default configuration', () => {
  test('isAutoDreamEnabled defaults to true when not explicitly configured', () => {
    expect(isAutoDreamEnabled()).toBe(true)
  })
})

describe('searching past context prompt sections', () => {
  test('buildSearchingPastContextSection emits memory and transcript search commands', () => {
    const lines = buildSearchingPastContextSection('/tmp/noa-mem')
    const joined = lines.join('\n')
    expect(joined).toContain('## Searching past context')
    expect(joined).toContain('/tmp/noa-mem')
    expect(joined).toContain('*.md')
    expect(joined).toContain('*.jsonl')
  })

  test('buildCompactMemoryLines includes past-context search hint', () => {
    const joined = buildCompactMemoryLines('/tmp/noa-mem').join('\n')
    expect(joined).toContain('/tmp/noa-mem')
    expect(joined).toContain('*.jsonl')
    expect(joined).toContain('[[name]]')
  })
})

describe('hasEnoughContextForMemoryRecall', () => {
  test('accepts multi-word space-delimited prompts', () => {
    expect(hasEnoughContextForMemoryRecall('fix login bug')).toBe(true)
    expect(hasEnoughContextForMemoryRecall('check tests')).toBe(true)
  })

  test('rejects empty or single-word ASCII prompts', () => {
    expect(hasEnoughContextForMemoryRecall('')).toBe(false)
    expect(hasEnoughContextForMemoryRecall('   ')).toBe(false)
    expect(hasEnoughContextForMemoryRecall('ok')).toBe(false)
    expect(hasEnoughContextForMemoryRecall('continue')).toBe(false)
  })

  test('accepts CJK prompts without spaces when >= 4 CJK characters', () => {
    expect(hasEnoughContextForMemoryRecall('帮我看看登录问题')).toBe(true)
    expect(hasEnoughContextForMemoryRecall('记忆系统')).toBe(true)
    expect(hasEnoughContextForMemoryRecall('好的')).toBe(false)
    expect(hasEnoughContextForMemoryRecall('继续吧')).toBe(false)
  })
})

describe('parseSelectedMemoriesResponse', () => {
  const valid = new Set(['user_role.md', 'feedback_testing.md', 'project_auth.md'])

  test('parses strict JSON output and filters unknown filenames', () => {
    const result = parseSelectedMemoriesResponse(
      '{"selected_memories": ["user_role.md", "unknown.md", "project_auth.md"]}',
      valid,
    )
    expect(result).toEqual(['user_role.md', 'project_auth.md'])
  })

  test('parses markdown-fenced JSON from providers without structured outputs', () => {
    const result = parseSelectedMemoriesResponse(
      '```json\n{"selected_memories": ["feedback_testing.md"]}\n```',
      valid,
    )
    expect(result).toEqual(['feedback_testing.md'])
  })

  test('handles prose-wrapped JSON and malformed input gracefully', () => {
    const wrapped = parseSelectedMemoriesResponse(
      'Here are the relevant files:\n{"selected_memories": ["user_role.md"]}',
      valid,
    )
    expect(wrapped).toEqual(['user_role.md'])
    expect(parseSelectedMemoriesResponse('not json at all', valid)).toEqual([])
    expect(parseSelectedMemoriesResponse('Use {user_role.md} please', valid)).toEqual([])
    expect(parseSelectedMemoriesResponse('{"selected_memories": "bad"}', valid)).toEqual([])
  })
})

describe('resolveMemorySelectorModel', () => {
  test('uses sessionModel on third-party providers when ANTHROPIC_DEFAULT_SONNET_MODEL is unset', () => {
    const origBaseUrl = process.env.ANTHROPIC_BASE_URL
    const origSonnet = process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
    try {
      process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
      delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
      expect(resolveMemorySelectorModel('deepseek-chat')).toBe('deepseek-chat')
    } finally {
      if (origBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL
      else process.env.ANTHROPIC_BASE_URL = origBaseUrl
      if (origSonnet === undefined) delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
      else process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = origSonnet
    }
  })

  test('honors ANTHROPIC_DEFAULT_SONNET_MODEL override when explicitly set', () => {
    const origSonnet = process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
    try {
      process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'custom-sonnet-alias'
      expect(resolveMemorySelectorModel('deepseek-chat')).toBe('custom-sonnet-alias')
    } finally {
      if (origSonnet === undefined) delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
      else process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = origSonnet
    }
  })
})

describe('dream consolidation prompt enhancements', () => {
  test('includes wikilink maintenance, 4KB bloat guard, and high-decay project priority', () => {
    const prompt = buildConsolidationPrompt('/tmp/mem', '/tmp/transcripts', '', false)
    expect(prompt).toContain('[[name]]')
    expect(prompt).toContain('under 4KB')
    expect(prompt).toContain('high-decay `project` memories')
  })
})
