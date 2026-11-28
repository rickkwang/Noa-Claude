import { afterEach, describe, expect, test } from 'bun:test'
import {
  checkFileWriteSecrets,
  getSecretGuardMode,
  isEnvFilePath,
  isProtectedAgentDocPath,
} from '../../utils/secretGuard.js'
import { redactSecrets, scanForSecrets } from '../../utils/secretScanner.js'

const FAKE_GITHUB_PAT = `ghp_${'a'.repeat(36)}`
const FAKE_AWS_KEY = `AKIA${'A'.repeat(16)}`

describe('secretGuard', () => {
  const prevMode = process.env.NOA_SECRET_GUARD

  afterEach(() => {
    if (prevMode === undefined) {
      delete process.env.NOA_SECRET_GUARD
    } else {
      process.env.NOA_SECRET_GUARD = prevMode
    }
  })

  test('classifies env files and protected agent doc paths', () => {
    expect(isEnvFilePath('/repo/.env')).toBe(true)
    expect(isEnvFilePath('/repo/.env.local')).toBe(true)
    expect(isEnvFilePath('/repo/prod.env')).toBe(true)
    expect(isEnvFilePath('/repo/src/env.ts')).toBe(false)

    expect(isProtectedAgentDocPath('/repo/CLAUDE.md')).toBe(true)
    expect(isProtectedAgentDocPath('/repo/AGENTS.md')).toBe(true)
    expect(isProtectedAgentDocPath('/repo/.noa/rules/style.md')).toBe(true)
    expect(isProtectedAgentDocPath('/Users/u/.claude/projects/p/memory/notes.md')).toBe(true)
    expect(isProtectedAgentDocPath('/repo/src/index.ts')).toBe(false)
  })

  test('default mode blocks secrets in memory/rules/CLAUDE.md but allows regular code and .env', () => {
    delete process.env.NOA_SECRET_GUARD
    expect(getSecretGuardMode()).toBe('default')

    const err = checkFileWriteSecrets(
      '/Users/u/.noa/memory/creds.md',
      `token = ${FAKE_GITHUB_PAT}`,
    )
    expect(err).not.toBeNull()
    expect(err).toContain('GitHub PAT')
    expect(err).not.toContain(FAKE_GITHUB_PAT)

    expect(
      checkFileWriteSecrets('/repo/CLAUDE.md', `aws=${FAKE_AWS_KEY}`),
    ).toContain('AWS Access Token')

    expect(
      checkFileWriteSecrets('/repo/src/fixture.ts', `const t = '${FAKE_GITHUB_PAT}'`),
    ).toBeNull()
    expect(
      checkFileWriteSecrets('/repo/.env', `GITHUB_TOKEN=${FAKE_GITHUB_PAT}`),
    ).toBeNull()
  })

  test('all mode blocks secrets in regular code while still allowing .env', () => {
    process.env.NOA_SECRET_GUARD = 'all'
    expect(getSecretGuardMode()).toBe('all')

    expect(
      checkFileWriteSecrets('/repo/src/config.ts', `const t = '${FAKE_GITHUB_PAT}'`),
    ).toContain('GitHub PAT')
    expect(
      checkFileWriteSecrets('/repo/.env.local', `GITHUB_TOKEN=${FAKE_GITHUB_PAT}`),
    ).toBeNull()
  })

  test('off mode disables scanning', () => {
    process.env.NOA_SECRET_GUARD = '0'
    expect(getSecretGuardMode()).toBe('off')
    expect(
      checkFileWriteSecrets('/repo/CLAUDE.md', `token = ${FAKE_GITHUB_PAT}`),
    ).toBeNull()
  })

  test('scanForSecrets and redactSecrets handle matches without leaking values', () => {
    const matches = scanForSecrets(`key=${FAKE_AWS_KEY} pat=${FAKE_GITHUB_PAT}`)
    expect(matches.map(m => m.ruleId)).toEqual(['aws-access-token', 'github-pat'])

    const redacted = redactSecrets(`key=${FAKE_AWS_KEY} pat=${FAKE_GITHUB_PAT}`)
    expect(redacted).toBe('key=[REDACTED] pat=[REDACTED]')
  })
})
