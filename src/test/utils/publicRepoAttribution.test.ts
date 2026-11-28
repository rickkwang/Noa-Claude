import { afterEach, describe, expect, test } from 'bun:test'
import {
  _setRepoVisibilityForTesting,
  classifyRepoVisibility,
  extractRemoteHost,
  isPublicGitHost,
} from '../../utils/commitAttribution.js'
import {
  getAttributionTexts,
  getEnhancedPRAttribution,
} from '../../utils/attribution.js'
import {
  getStripAttributionInstructions,
  shouldStripAgentAttribution,
} from '../../utils/undercover.js'

const savedEnv = {
  NOA_STRIP_ATTRIBUTION: process.env.NOA_STRIP_ATTRIBUTION,
  NOA_STRIP_PUBLIC_ATTRIBUTION: process.env.NOA_STRIP_PUBLIC_ATTRIBUTION,
  CLAUDE_CODE_UNDERCOVER: process.env.CLAUDE_CODE_UNDERCOVER,
  ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
}

afterEach(() => {
  _setRepoVisibilityForTesting(null)
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
})

describe('extractRemoteHost and isPublicGitHost', () => {
  test('parses HTTPS, SSH URL, and SCP-style remotes', () => {
    expect(extractRemoteHost('https://github.com/owner/repo.git')).toBe('github.com')
    expect(extractRemoteHost('ssh://git@gitlab.com/owner/repo.git')).toBe('gitlab.com')
    expect(extractRemoteHost('git@github.com:owner/repo.git')).toBe('github.com')
    expect(extractRemoteHost('git@git.internal.example:team/app.git')).toBe(
      'git.internal.example',
    )
    expect(extractRemoteHost('')).toBeNull()
  })

  test('identifies well-known public code hosts', () => {
    expect(isPublicGitHost('git@github.com:org/repo.git')).toBe(true)
    expect(isPublicGitHost('https://gitlab.com/org/repo')).toBe(true)
    expect(isPublicGitHost('https://codeberg.org/org/repo')).toBe(true)
    expect(isPublicGitHost('https://gitee.com/org/repo.git')).toBe(true)
    expect(isPublicGitHost('git@git.corp.local:org/repo.git')).toBe(false)
  })
})

describe('classifyRepoVisibility', () => {
  test('returns none when there is no remote', async () => {
    const result = await classifyRepoVisibility('/tmp/no-remote', {
      getRemoteUrl: async () => null,
    })
    expect(result).toBe('none')
  })

  test('returns private for self-hosted / non-public hosts', async () => {
    const result = await classifyRepoVisibility('/tmp/internal', {
      getRemoteUrl: async () => 'git@git.mycompany.internal:eng/service.git',
    })
    expect(result).toBe('private')
  })

  test('uses gh visibility check on github.com when available', async () => {
    expect(
      await classifyRepoVisibility('/tmp/gh-private', {
        getRemoteUrl: async () => 'git@github.com:user/secret-repo.git',
        checkGitHubIsPrivate: async () => true,
      }),
    ).toBe('private')

    expect(
      await classifyRepoVisibility('/tmp/gh-public', {
        getRemoteUrl: async () => 'https://github.com/user/open-source.git',
        checkGitHubIsPrivate: async () => false,
      }),
    ).toBe('public')
  })

  test('fails safe to public on public hosts when gh check is unavailable', async () => {
    expect(
      await classifyRepoVisibility('/tmp/gh-unknown', {
        getRemoteUrl: async () => 'https://github.com/user/repo.git',
        checkGitHubIsPrivate: async () => null,
      }),
    ).toBe('public')

    expect(
      await classifyRepoVisibility('/tmp/gitlab', {
        getRemoteUrl: async () => 'https://gitlab.com/user/repo.git',
      }),
    ).toBe('public')
  })
})

describe('shouldStripAgentAttribution and getAttributionTexts', () => {
  test('strips attribution automatically in public repos by default', () => {
    delete process.env.NOA_STRIP_ATTRIBUTION
    delete process.env.NOA_STRIP_PUBLIC_ATTRIBUTION
    delete process.env.CLAUDE_CODE_UNDERCOVER

    _setRepoVisibilityForTesting('public')
    expect(shouldStripAgentAttribution()).toBe(true)
    expect(getAttributionTexts()).toEqual({ commit: '', pr: '' })
    expect(getStripAttributionInstructions()).toContain('public repository')
  })

  test('preserves default PR attribution in private or local repos', () => {
    delete process.env.NOA_STRIP_ATTRIBUTION
    delete process.env.NOA_STRIP_PUBLIC_ATTRIBUTION
    delete process.env.CLAUDE_CODE_UNDERCOVER
    process.env.ANTHROPIC_MODEL = 'claude-sonnet-4-6'

    _setRepoVisibilityForTesting('private')
    expect(shouldStripAgentAttribution()).toBe(false)
    expect(getAttributionTexts().pr).not.toBe('')

    _setRepoVisibilityForTesting('none')
    expect(shouldStripAgentAttribution()).toBe(false)
  })

  test('supports opt-out via NOA_STRIP_PUBLIC_ATTRIBUTION=0 and force-on via NOA_STRIP_ATTRIBUTION=1', () => {
    _setRepoVisibilityForTesting('public')
    process.env.NOA_STRIP_PUBLIC_ATTRIBUTION = '0'
    expect(shouldStripAgentAttribution()).toBe(false)

    _setRepoVisibilityForTesting('private')
    process.env.NOA_STRIP_ATTRIBUTION = '1'
    expect(shouldStripAgentAttribution()).toBe(true)
    expect(getAttributionTexts()).toEqual({ commit: '', pr: '' })
  })

  test('getEnhancedPRAttribution strips attribution in public repos without relying on USER_TYPE', async () => {
    delete process.env.NOA_STRIP_ATTRIBUTION
    delete process.env.NOA_STRIP_PUBLIC_ATTRIBUTION
    delete process.env.CLAUDE_CODE_UNDERCOVER

    _setRepoVisibilityForTesting('public')
    const result = await getEnhancedPRAttribution(() => ({}) as never)
    expect(result).toBe('')
  })
})
