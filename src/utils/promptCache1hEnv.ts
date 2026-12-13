import { getAPIProvider, isThirdPartyModelProvider } from './model/providers.js'
import { isEnvDefinedFalsy, isEnvTruthy } from './envUtils.js'
import { getInitialSettings } from './settings/settings.js'

/**
 * Query sources covered when the env opt-in is set to a bare boolean.
 *
 * Covers the interactive main thread, the SDK driver, and the single-turn
 * `skipCacheWrite` forks (`compact`, `side_question` for `/btw`, and
 * `prompt_suggestion`) that share the main thread's `CacheSafeParams` prefix.
 * Because those forks place their breakpoint on `messages.length - 2` (an
 * already-cached prefix point), matching the main thread's 1h TTL reads the
 * warm 1h entry instead of causing a 1h↔5m TTL mismatch, without billing a
 * 2x write on their own suffix. Subagents and multi-turn background forks
 * still default to 5m; add `agent:*` explicitly if you want 1h there too.
 */
export const PROMPT_CACHE_1H_DEFAULT_SOURCES = [
  'repl_main_thread*',
  'sdk',
  'compact',
  'side_question',
  'prompt_suggestion',
]

/**
 * Local opt-in for the 1-hour prompt-cache TTL.
 *
 * **Off by default; whether it pays depends on the user's rhythm.** A 1h cache
 * write bills at 2x input against 1.25x for the 5-minute entry, so switching
 * every write to the long TTL only pays when more than 60% of a session's
 * cache-write *volume* follows a gap of five minutes to an hour. That share
 * varies widely between users (2.6% in one set of this repo's transcripts,
 * 48% in another) — measure it from the transcripts' `usage` before opting in.
 * A tight back-to-back rhythm makes it pure surcharge; ask, leave for half an
 * hour, come back to the same session, and it pays. Anthropic-compatible
 * third-party endpoints never get it (see `should1hCacheTTL`).
 *
 * Accepted values: a boolean (`1`/`true`/`on` → {@link
 * PROMPT_CACHE_1H_DEFAULT_SOURCES}, `0`/`false`/`off` → hard off, outranking
 * `ENABLE_PROMPT_CACHING_1H_BEDROCK`), or a comma-separated query-source
 * pattern list for finer control (`repl_main_thread*,agent:*`; a trailing `*`
 * is a prefix match).
 */
export function getPromptCache1hEnvAllowlist(): string[] | undefined {
  const raw =
    process.env.NOA_CLAUDE_PROMPT_CACHE_1H ??
    process.env.CLAUDE_CODE_PROMPT_CACHE_1H
  if (raw === undefined || raw.trim() === '') {
    return undefined
  }
  if (isEnvTruthy(raw)) {
    return PROMPT_CACHE_1H_DEFAULT_SOURCES
  }
  if (isEnvDefinedFalsy(raw)) {
    return []
  }
  const patterns = raw
    .split(',')
    .map(pattern => pattern.trim())
    .filter(pattern => pattern.length > 0)
  return patterns.length > 0 ? patterns : undefined
}

export function matchAllowlist(querySource: string, allowlist: string[]): boolean {
  return allowlist.some(pattern =>
    pattern.endsWith('*')
      ? querySource.startsWith(pattern.slice(0, -1))
      : querySource === pattern,
  )
}

// Sources that follow `promptCacheTtl`: the main conversation plus the two
// helpers upstream groups with it (permission classifier, memory relevance
// pick). Deliberately wider than PROMPT_CACHE_1H_DEFAULT_SOURCES: an explicit
// setting is a statement about the whole main-conversation group, while the
// bare-boolean env opt-in stays narrow so existing users' 1h writes (billed at
// 2x) do not grow to cover the back-to-back helper calls.
const MAIN_CONVERSATION_SOURCES = [
  ...PROMPT_CACHE_1H_DEFAULT_SOURCES,
  'auto_mode',
  'memdir_relevance',
]

/**
 * `promptCacheTtl` / `subagentPromptCacheTtl` settings, consulted only when
 * the env opt-in is unset. Main-conversation sources use the former, every
 * other source the latter. undefined = unset.
 */
export function getPromptCacheTtlSetting(
  querySource: string | undefined,
): '5m' | '1h' | undefined {
  if (querySource === undefined) return undefined
  const settings = getInitialSettings()
  return matchAllowlist(querySource, MAIN_CONVERSATION_SOURCES)
    ? settings.promptCacheTtl
    : settings.subagentPromptCacheTtl
}

export function getPromptCache1hPolicy(querySource?: string) {
  if (isThirdPartyModelProvider()) {
    return { enabled: false, reason: 'third_party_endpoint' }
  }
  const patterns = getPromptCache1hEnvAllowlist()
  if (patterns !== undefined) {
    if (!patterns.length) return { enabled: false, reason: 'disabled_env' }
    if (querySource === undefined) {
      return { enabled: false, reason: 'missing_query_source' }
    }
    const enabled = matchAllowlist(querySource, patterns)
    return { enabled, reason: enabled ? 'enabled_env' : 'allowlist_miss' }
  }

  const ttl = getPromptCacheTtlSetting(querySource)
  if (ttl !== undefined) {
    const enabled = ttl === '1h'
    return { enabled, reason: enabled ? 'enabled_setting' : 'disabled_setting' }
  }

  if (
    getAPIProvider() === 'bedrock' &&
    isEnvTruthy(process.env.ENABLE_PROMPT_CACHING_1H_BEDROCK)
  ) {
    return { enabled: true, reason: 'enabled_bedrock_env' }
  }
  return { enabled: false, reason: 'default' }
}

export function should1hCacheTTL(querySource?: string): boolean {
  return getPromptCache1hPolicy(querySource).enabled
}
