import { describe, expect, test } from 'bun:test'
import {
  buildCompactMemoryLines,
  buildSearchingPastContextSection,
} from '../../memdir/memdir.js'
import {
  parseSelectedMemoriesResponse,
  resolveMemorySelectorModel,
} from '../../memdir/findRelevantMemories.js'
import {
  isAutoDreamEnabled,
  isAutoDreamRunning,
  setAutoDreamRunning,
} from '../../services/autoDream/config.js'
import { buildConsolidationPrompt } from '../../services/autoDream/consolidationPrompt.js'
import {
  executeExtractMemories,
  initExtractMemories,
} from '../../services/extractMemories/extractMemories.js'
import {
  awaitMemoryPrefetchBounded,
  hasEnoughContextForMemoryRecall,
  type MemoryPrefetch,
} from '../../utils/attachments.js'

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

describe('dream consolidation prompt', () => {
  test('corrects contradicted facts without extra topic maintenance rules', () => {
    const prompt = buildConsolidationPrompt('/tmp/mem', '/tmp/transcripts', '')
    expect(prompt).toContain('Deleting contradicted facts')
    expect(prompt).toContain('if two files disagree, fix the wrong one')
    expect(prompt).not.toMatch(/\[\[name\]\]|under 4KB|high-decay|conflicts with <other file>/)
  })
})

describe('awaitMemoryPrefetchBounded', () => {
  test('returns attachments immediately when prefetch finishes within budget', async () => {
    const fakeAttachment = { type: 'relevant_memories' as const, memories: [] }
    const handle: MemoryPrefetch = {
      promise: new Promise(resolve => setTimeout(() => resolve([fakeAttachment]), 10)),
      settledAt: null,
      consumedOnIteration: -1,
      [Symbol.dispose]() {},
    }
    const result = await awaitMemoryPrefetchBounded(handle, 200)
    expect(result).toEqual([fakeAttachment])
  })

  test('returns null on timeout so post-tool loop can still consume later', async () => {
    let resolveLater!: (v: never[]) => void
    const handle: MemoryPrefetch = {
      promise: new Promise(resolve => {
        resolveLater = resolve
      }),
      settledAt: null,
      consumedOnIteration: -1,
      [Symbol.dispose]() {},
    }
    const result = await awaitMemoryPrefetchBounded(handle, 20)
    expect(result).toBeNull()
    expect(handle.consumedOnIteration).toBe(-1)
    resolveLater([])
  })
})

describe('autoDream running state coordination', () => {
  test('executeExtractMemories defers without touching app state while auto-dream is running', async () => {
    initExtractMemories()
    let appStateAccessed = false
    const fakeContext = {
      messages: [
        {
          type: 'user',
          uuid: 'u1',
          message: { role: 'user', content: 'please remember my preference for bun tests' },
        },
      ],
      toolUseContext: {
        agentId: undefined,
        getAppState: () => {
          appStateAccessed = true
          throw new Error('should not be reached while auto-dream is running')
        },
      },
    } as never

    setAutoDreamRunning(true)
    try {
      expect(isAutoDreamRunning()).toBe(true)
      await executeExtractMemories(fakeContext)
      expect(appStateAccessed).toBe(false)
    } finally {
      setAutoDreamRunning(false)
    }
    expect(isAutoDreamRunning()).toBe(false)
  })
})
