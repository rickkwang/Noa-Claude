/**
 * Public repository attribution stripping.
 *
 * Automatically strips Agent/AI attribution from commits and pull requests
 * when working in a public/open-source repository.
 *
 * Controls:
 * - Default: ON for public repositories (auto-detected via git remote & `gh`).
 * - `NOA_STRIP_ATTRIBUTION=1` (or legacy `CLAUDE_CODE_UNDERCOVER=1`): force ON
 *   for all repositories.
 * - `NOA_STRIP_PUBLIC_ATTRIBUTION=0`: opt out of automatic public-repo stripping.
 */

import { getRepoVisibilityCached } from './commitAttribution.js'
import { isEnvDefinedFalsy, isEnvTruthy } from './envUtils.js'

export function shouldStripAgentAttribution(): boolean {
  if (
    isEnvTruthy(process.env.NOA_STRIP_ATTRIBUTION) ||
    isEnvTruthy(process.env.CLAUDE_CODE_UNDERCOVER)
  ) {
    return true
  }
  if (isEnvDefinedFalsy(process.env.NOA_STRIP_PUBLIC_ATTRIBUTION)) {
    return false
  }
  return getRepoVisibilityCached() === 'public'
}

export function getStripAttributionInstructions(): string {
  return `## Public Repository Attribution Policy

This is a public repository. Do NOT include any AI or agent attribution in commit messages, PR titles, or PR descriptions:
- NEVER add \`Co-Authored-By:\` trailers for an AI model or agent
- NEVER add "Generated with Noa", "Generated with Claude", or similar agent/model badges or links
- Write commit messages and PR descriptions directly as a human developer focusing on what changed and why.
`
}

// Compatibility aliases for existing imports
export const isUndercover = shouldStripAgentAttribution
export const getUndercoverInstructions = getStripAttributionInstructions
export function shouldShowUndercoverAutoNotice(): boolean {
  return false
}
