// @ts-nocheck
import { getOriginalCwd } from '../bootstrap/state.js'
import { getCwd } from './cwd.js'
import { logForDebugging } from './debug.js'
import { execFileNoThrowWithCwd } from './execFileNoThrow.js'
import { getRemoteUrlForDir } from './git/gitFilesystem.js'
import { findGitRoot } from './git.js'
import { sequential } from './sequential.js'

/**
 * Well-known public git hosting domains. Remotes on these hosts default to
 * 'public' unless explicitly confirmed private (e.g. via `gh repo view`).
 * Self-hosted or internal git servers not in this set default to 'private'.
 */
const PUBLIC_GIT_HOSTS = new Set([
  'github.com',
  'gitlab.com',
  'codeberg.org',
  'bitbucket.org',
  'sr.ht',
  'git.sr.ht',
  'gitee.com',
])

export type RepoVisibility = 'public' | 'private' | 'none'

/**
 * Extract the normalized lowercase hostname from an HTTPS, SSH, or SCP-style git remote URL.
 */
export function extractRemoteHost(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim()
  if (!trimmed) return null

  // Standard URL form: https://github.com/owner/repo.git, ssh://git@github.com/owner/repo.git
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      return new URL(trimmed).hostname.toLowerCase()
    } catch {
      return null
    }
  }

  // SCP-like SSH form: git@github.com:owner/repo.git
  const scpMatch = /^(?:[^@\s/]+@)?([^:/\s]+):/.exec(trimmed)
  if (scpMatch?.[1]) {
    return scpMatch[1].toLowerCase()
  }

  return null
}

/**
 * Return true if the remote URL points to a well-known public code hosting platform.
 */
export function isPublicGitHost(remoteUrl: string): boolean {
  const host = extractRemoteHost(remoteUrl)
  return host !== null && PUBLIC_GIT_HOSTS.has(host)
}

/**
 * Get the repo root for attribution operations.
 * Uses getCwd() which respects agent worktree overrides (AsyncLocalStorage),
 * then resolves to git root to handle `cd subdir` case.
 * Falls back to getOriginalCwd() if git root can't be determined.
 */
export function getAttributionRepoRoot(): string {
  const cwd = getCwd()
  return findGitRoot(cwd) ?? getOriginalCwd()
}

// Cache for repository visibility classification, keyed by repo root.
const repoVisibilityCache = new Map<string, RepoVisibility>()
let testRepoVisibilityOverride: RepoVisibility | null = null

/**
 * Synchronously return the cached repository visibility for the current repo root.
 * Returns null if the async check hasn't run yet for this repo.
 */
export function getRepoVisibilityCached(): RepoVisibility | null {
  if (testRepoVisibilityOverride !== null) {
    return testRepoVisibilityOverride
  }
  if (repoVisibilityCache.size === 0) {
    return null
  }
  return repoVisibilityCache.get(getAttributionRepoRoot()) ?? null
}

/**
 * Test hook: set or clear the cached repository visibility.
 */
export function _setRepoVisibilityForTesting(value: RepoVisibility | null): void {
  testRepoVisibilityOverride = value
  if (value === null) {
    repoVisibilityCache.clear()
  }
}

async function queryGitHubRepoIsPrivate(cwd: string): Promise<boolean | null> {
  try {
    const result = await execFileNoThrowWithCwd(
      'gh',
      ['repo', 'view', '--json', 'isPrivate', '-q', '.isPrivate'],
      { cwd, timeout: 2500 },
    )
    if (result.code !== 0) return null
    const out = result.stdout.trim().toLowerCase()
    if (out === 'true') return true
    if (out === 'false') return false
    return null
  } catch {
    return null
  }
}

export type DetectRepoVisibilityDeps = {
  getRemoteUrl?: (cwd: string) => Promise<string | null>
  checkGitHubIsPrivate?: (cwd: string) => Promise<boolean | null>
}

/**
 * Classify whether a repository is public, private, or has no remote.
 * On public hosting platforms (github.com, gitlab.com, etc.), fails safe to
 * 'public' whenever privacy cannot be positively confirmed so Agent attribution
 * is never leaked to an open-source repository.
 */
export async function classifyRepoVisibility(
  cwd: string,
  deps?: DetectRepoVisibilityDeps,
): Promise<RepoVisibility> {
  const getRemoteUrl = deps?.getRemoteUrl ?? getRemoteUrlForDir
  const remoteUrl = await getRemoteUrl(cwd)
  if (!remoteUrl) {
    return 'none'
  }

  const host = extractRemoteHost(remoteUrl)
  if (!host || !PUBLIC_GIT_HOSTS.has(host)) {
    return 'private'
  }

  if (host === 'github.com') {
    const checkGitHubIsPrivate =
      deps?.checkGitHubIsPrivate ?? queryGitHubRepoIsPrivate
    const isPrivate = await checkGitHubIsPrivate(cwd)
    if (isPrivate === true) return 'private'
    if (isPrivate === false) return 'public'
  }

  // Fail-safe: on public hosting domains, treat unconfirmed repos as public.
  return 'public'
}

/**
 * Detect and cache the current repository's visibility per repo root.
 */
export const detectRepoVisibility = sequential(
  async (): Promise<RepoVisibility> => {
    if (testRepoVisibilityOverride !== null) {
      return testRepoVisibilityOverride
    }
    const cwd = getAttributionRepoRoot()
    const cached = repoVisibilityCache.get(cwd)
    if (cached !== undefined) {
      return cached
    }
    const visibility = await classifyRepoVisibility(cwd)
    repoVisibilityCache.set(cwd, visibility)
    logForDebugging(`[Attribution] Repo visibility classified as: ${visibility}`)
    return visibility
  },
)
