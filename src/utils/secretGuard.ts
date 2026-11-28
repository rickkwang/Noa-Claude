/**
 * Noa Claude file-write secret guard.
 *
 * Prevents accidentally persisting high-confidence credentials into agent
 * memory, rules, or instruction files (default mode), or into any non-.env
 * file when `NOA_SECRET_GUARD=all` is set.
 *
 * Controlled by `NOA_SECRET_GUARD`:
 * - unset / "default" / "memory": guard memory, rules, CLAUDE.md, AGENTS.md, NOA.md
 * - "all" / "strict": guard all non-.env files
 * - "0" / "false" / "off" / "none": disable guard
 */

import { basename } from 'path'
import { scanForSecrets } from './secretScanner.js'

export type SecretGuardMode = 'default' | 'all' | 'off'

const PROTECTED_DOC_NAMES = new Set([
  'claude.md',
  'claude.local.md',
  'agents.md',
  'noa.md',
])

const PROTECTED_DIR_PATTERN =
  /(?:^|\/)(?:\.noa|\.claude)\/(?:(?:projects\/[^/]+\/)?(?:memory|team-memory)|rules)(?:\/|$)/i

export function getSecretGuardMode(): SecretGuardMode {
  const raw = process.env.NOA_SECRET_GUARD?.trim().toLowerCase()
  if (!raw || raw === 'default' || raw === 'memory' || raw === '1' || raw === 'true') {
    return 'default'
  }
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'none') {
    return 'off'
  }
  if (raw === 'all' || raw === 'strict') {
    return 'all'
  }
  return 'default'
}

export function isEnvFilePath(filePath: string): boolean {
  const normalized = filePath.replaceAll('\\', '/')
  const base = basename(normalized).toLowerCase()
  return base === '.env' || base.startsWith('.env.') || base.endsWith('.env')
}

export function isProtectedAgentDocPath(filePath: string): boolean {
  const normalized = filePath.replaceAll('\\', '/')
  const base = basename(normalized).toLowerCase()
  if (PROTECTED_DOC_NAMES.has(base)) {
    return true
  }
  return PROTECTED_DIR_PATTERN.test(normalized)
}

/**
 * Check if a file write/edit introduces potential secrets into a guarded path.
 * Returns a user-facing error message if blocked, or null if allowed.
 */
export function checkFileWriteSecrets(
  filePath: string,
  content: string,
): string | null {
  const mode = getSecretGuardMode()
  if (mode === 'off') {
    return null
  }
  if (isEnvFilePath(filePath)) {
    return null
  }
  if (mode === 'default' && !isProtectedAgentDocPath(filePath)) {
    return null
  }

  const matches = scanForSecrets(content)
  if (matches.length === 0) {
    return null
  }

  const labels = matches.map(m => m.label).join(', ')
  return (
    `Content contains potential secrets (${labels}) and cannot be written to ${filePath}. ` +
    'Remove the sensitive content and try again (or set NOA_SECRET_GUARD=0 to bypass).'
  )
}
