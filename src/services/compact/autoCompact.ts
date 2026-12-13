import { feature } from 'bun:bundle'
import {
  getIsNonInteractiveSession,
  getSdkBetas,
  getSessionId,
  isLongContext1mCreditsBlocked,
} from '../../bootstrap/state.js'
import type { QuerySource } from '../../constants/querySource.js'
import type { ToolUseContext } from '../../Tool.js'
import type { Message } from '../../types/message.js'
import { getGlobalConfig, saveGlobalConfig } from '../../utils/config.js'
import { getContextWindowForModel } from '../../utils/context.js'
import { hasNative1mContext } from '../../utils/model/native1m.js'
import { logForDebugging } from '../../utils/debug.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import { logError } from '../../utils/log.js'
import { getTokenUsage, tokenCountWithEstimation } from '../../utils/tokens.js'
import {
  roughTokenCountEstimationForMessage,
  roughTokenCountEstimationForMessages,
} from '../tokenEstimation.js'
import { getEffortModelKey } from '../../utils/effort.js'
import { getEnabledSettingSources } from '../../utils/settings/constants.js'
import { getSettingsForSource } from '../../utils/settings/settings.js'
import { getMarketingNameForModel } from '../../utils/model/model.js'
import { isModelAllowed } from '../../utils/model/modelAllowlist.js'
import { currentLimits } from '../claudeAiLimits.js'
import { createAttachmentMessage } from '../../utils/attachments.js'
import {
  normalizeAttachmentForAPI,
  SYNTHETIC_MODEL,
} from '../../utils/messages.js'
import {
  noteOverflowCanCompact,
  overflowReminderText,
  type PendingOverflow,
  settleOverflow,
  takeOverflow,
} from './classifierOverflowCompact.js'
import { getMaxOutputTokensForModel } from '../api/claude.js'
import { notifyCompaction } from '../api/promptCacheBreakDetection.js'
import {
  beginCompactLifecycle,
  type CompactionResult,
  ERROR_MESSAGE_COMPACT_BLOCKED_BY_HOOK,
  compactConversation,
  endCompactLifecycle,
  isCompactionUserAbort,
  partialCompactConversation,
  type PreCompactHookResult,
  type RecompactionInfo,
} from './compact.js'
import {
  armPrecompute,
  consumePrecompute,
  isPrecomputeEnabled,
  tryDeferBesideTurn,
} from './precomputedCompact.js'
import { runPostCompactCleanup } from './postCompactCleanup.js'
import { runReactiveCompaction, type ReactiveCompactOutcome } from './reactiveCompact.js'
import { executePreCompactHooks } from '../../utils/hooks.js'

// Reserve this many tokens for output during compaction
// Based on p99.99 of compact summary output being 17,387 tokens.
const MAX_OUTPUT_TOKENS_FOR_SUMMARY = 20_000

// Safety floor: ensure effective context never drops below this value
// This prevents compact threshold from becoming negative and triggering infinite loops
const MIN_EFFECTIVE_CONTEXT_FLOOR = 13_000

function getSummaryOutputReserve(model: string): number {
  return Math.min(getMaxOutputTokensForModel(model), MAX_OUTPUT_TOKENS_FOR_SUMMARY)
}

/**
 * The model's real context window minus the summary output reserve, ignoring
 * any /autocompact window. That setting says when to compact, not how much
 * the API accepts — so the hard blocking limit is measured against this.
 */
export function getModelEffectiveContextWindowSize(model: string): number {
  return Math.max(
    getContextWindowForModel(model, getSdkBetas()) -
      getSummaryOutputReserve(model),
    MIN_EFFECTIVE_CONTEXT_FLOOR,
  )
}

const AUTO_COMPACT_WINDOW_MIN = 100_000
const AUTO_COMPACT_WINDOW_MAX = 1_000_000

const warnedEnvValues = new Set<string>()
function warnEnvOnce(raw: string, message: string): void {
  if (warnedEnvValues.has(raw)) return
  warnedEnvValues.add(raw)
  logForDebugging(message, { level: 'warn' })
}

/**
 * Parses CLAUDE_CODE_AUTO_COMPACT_WINDOW like upstream: a `k` or `M` suffix
 * (200k, 1M), exponent or digit-grouped numbers, otherwise a leading-integer
 * parseInt. Invalid values return undefined so the /autocompact setting
 * applies; valid ones are clamped to [100k, 1M].
 */
export function parseAutoCompactWindowEnv(raw: string): number | undefined {
  const s = raw.trim()
  const suffix = s.slice(-1).toLowerCase()
  const multiplier = suffix === 'm' ? 1_000_000 : suffix === 'k' ? 1000 : undefined
  const n =
    multiplier !== undefined
      ? Math.round(parseFloat(s) * multiplier)
      : /^[+-]?(\d+(\.\d*)?|\.\d+)[eE][+-]?\d+$/.test(s)
        ? Number(s)
        : /^[+-]?\d{1,3}([_,\u00A0\u202F ])\d{3}(?:\1\d{3})*$/.test(s)
          ? parseInt(s.replace(/[_,\u00A0\u202F ]/g, ''), 10)
          : parseInt(s, 10)
  // Called on every threshold read, so warn once per distinct value.
  if (!Number.isInteger(n) || n <= 0) {
    warnEnvOnce(
      raw,
      `CLAUDE_CODE_AUTO_COMPACT_WINDOW=${raw} is not a positive number; using the settings value`,
    )
    return undefined
  }
  const clamped = Math.min(Math.max(n, AUTO_COMPACT_WINDOW_MIN), AUTO_COMPACT_WINDOW_MAX)
  if (clamped !== n) {
    warnEnvOnce(
      raw,
      `CLAUDE_CODE_AUTO_COMPACT_WINDOW=${raw} clamped to ${clamped} (allowed range ${AUTO_COMPACT_WINDOW_MIN}-${AUTO_COMPACT_WINDOW_MAX})`,
    )
  }
  return clamped
}

export type AutoCompactWindowSource =
  | 'env'
  | 'settings'
  | 'experiment'
  | 'model-default'
  | 'unknown-model'
  | 'auto'

export type AutoCompactWindowResolution = {
  /** The window in effect: the configured value capped to the model's window. */
  window: number
  /** The requested value, or the model's window when nothing is configured. */
  configured: number
  source: AutoCompactWindowSource
}

/**
 * The model's `auto`-setting value from settings: per-model entry first, then
 * the top-level value, taking the highest-priority file that sets either. Same
 * lookup as effort, so `/autocompact` and `/effort` agree on what "this model"
 * means.
 */
function getSettingsAutoCompactWindow(
  model: string,
): number | 'auto' | undefined {
  const key = getEffortModelKey(model)
  for (const source of [...getEnabledSettingSources()].reverse()) {
    const settings = getSettingsForSource(source)
    const table = settings?.modelSettings
    const scoped =
      table &&
      (Object.hasOwn(table, key) && table[key]?.autoCompactWindow !== undefined
        ? table[key]
        : Object.entries(table).find(
            ([name, entry]) =>
              entry?.autoCompactWindow !== undefined &&
              getEffortModelKey(name) === key,
          )?.[1])
    if (scoped?.autoCompactWindow !== undefined) {
      return scoped.autoCompactWindow
    }
    if (settings?.autoCompactWindow !== undefined) {
      return settings.autoCompactWindow
    }
  }
  return undefined
}

/**
 * A window set above the settings files: a session value, or an agent's
 * ceiling wrapping the value it inherits. `undefined` reads the settings files,
 * `'auto'` skips them. A ceiling only lowers the window it resolves to.
 */
export type AutoCompactWindowOverride =
  | number
  | 'auto'
  | { inner?: AutoCompactWindowOverride; ceiling: number }

// Upstream's default window for models that bill past 200k without credits.
const AUTO_COMPACT_BILLED_CAP = 200_000

/**
 * Where the auto-compact window comes from, mirroring upstream's aE. The source
 * decides the label `/autocompact` shows and whether compaction is routed
 * through the reactive compactor (every source except "auto").
 */
export function resolveAutoCompactWindow(
  model: string,
  override?: AutoCompactWindowOverride,
): AutoCompactWindowResolution {
  const contextWindow = getContextWindowForModel(model, getSdkBetas())

  if (typeof override === 'object') {
    const inner = resolveAutoCompactWindow(model, override.inner)
    if (inner.source === 'env' || inner.window <= override.ceiling) return inner
    return {
      window: Math.min(contextWindow, override.ceiling),
      configured: override.ceiling,
      source: 'settings',
    }
  }

  // Empty means unset, which upstream does not parse or warn about.
  const envRaw = process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
  const fromEnv = envRaw ? parseAutoCompactWindowEnv(envRaw) : undefined
  if (fromEnv !== undefined) {
    return {
      window: Math.min(contextWindow, fromEnv),
      configured: fromEnv,
      source: 'env',
    }
  }

  const configured =
    override === undefined ? getSettingsAutoCompactWindow(model) : override
  if (typeof configured === 'number') {
    return {
      window: Math.min(contextWindow, configured),
      configured,
      source: 'settings',
    }
  }

  // Credits-blocked accounts get the 200k default for models that would
  // otherwise bill past it; DISABLE_COMPACT with a max-tokens value opts out.
  const compactMaxTokens = isEnvTruthy(process.env.DISABLE_COMPACT)
    ? Number(process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS)
    : NaN
  if (
    contextWindow < 1_000_000 &&
    contextWindow > AUTO_COMPACT_BILLED_CAP &&
    isLongContext1mCreditsBlocked() &&
    !(compactMaxTokens > 0)
  ) {
    return {
      window: Math.min(contextWindow, AUTO_COMPACT_BILLED_CAP),
      configured: AUTO_COMPACT_BILLED_CAP,
      source: 'model-default',
    }
  }

  // Upstream reads this flag from a cached store that defaults to on, so the
  // resolver (which can run before config is readable) falls back the same way.
  let enabled = true
  try {
    enabled = isAutoCompactEnabled()
  } catch {
    enabled = true
  }
  // Upstream reports no model-based source while auto-compact is off.
  if (!enabled) {
    return { window: contextWindow, configured: contextWindow, source: 'auto' }
  }
  if (contextWindow >= 1_000_000) {
    if (lowerAuto.active && isLowerAutoModel(model, contextWindow)) {
      return { window: LOWER_AUTO_WINDOW, configured: LOWER_AUTO_WINDOW, source: 'experiment' }
    }
    return { window: contextWindow, configured: contextWindow, source: 'model-default' }
  }
  // A [1m] suffix is an explicit opt-in, and an unresolved inference profile
  // cannot be identified, so neither is treated as unknown.
  const unknownModel =
    !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT) &&
    !/\[1m\]$/i.test(model) &&
    !model.includes('application-inference-profile') &&
    getMarketingNameForModel(model) === undefined
  return {
    window: contextWindow,
    configured: contextWindow,
    source: unknownModel ? 'unknown-model' : 'auto',
  }
}

// The auto window for models that serve 1M natively: compacting near 400k
// instead of 1M lowers the cost of every turn in a long session.
const LOWER_AUTO_WINDOW = 400_000
// A conversation this large when the lower window would first apply is a long
// one, which may keep 1M (see updateLowerAutoWindow).
const LOWER_AUTO_LONG_CONTEXT = 200_000

// Per process: whether the lower window applies, and the session, first
// message and model it was last checked for.
const lowerAuto: { active: boolean; requestSeen: boolean; checkedFor?: string } = {
  active: false,
  requestSeen: false,
}
const lowerAutoNoticedSessions = new Set<string>()

function isLowerAutoModel(model: string, contextWindow: number): boolean {
  const pct = parseFloat(process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ?? '')
  return (
    contextWindow === 1_000_000 &&
    hasNative1mContext(model) &&
    !(pct > 0 && pct <= 100)
  )
}

/**
 * Before each main-thread request: turns the lower auto window on for native
 * 1M models left on auto, and keeps 1M for a long conversation that already
 * outgrew it. A conversation of 200k+ tokens is only switched on the first
 * request of the process (a resume), and then only when no response in it went
 * past 400k and it is not already past the lower threshold; otherwise it stays
 * on 1M until a compaction brings it under 200k. Returns the one-time notice
 * to show when a long conversation runs on the lower window.
 */
export function updateLowerAutoWindow(
  messages: Message[],
  model: string,
  querySource: QuerySource | undefined,
  agentId: string | undefined,
  override?: AutoCompactWindowOverride,
): string | undefined {
  if (agentId !== undefined || !isPrecomputeOwner(querySource)) return undefined
  const firstRequest = !lowerAuto.requestSeen
  lowerAuto.requestSeen = true
  const sessionId = getSessionId()
  const checkedFor = `${sessionId} ${messages[0]?.uuid} ${getEffortModelKey(model)}`
  const recheck = !lowerAuto.active || lowerAuto.checkedFor !== checkedFor
  lowerAuto.checkedFor = checkedFor

  const source = resolveAutoCompactWindow(model, override).source
  if (
    !isLowerAutoModel(model, getContextWindowForModel(model, getSdkBetas())) ||
    (source !== 'model-default' && source !== 'experiment')
  ) {
    return undefined
  }
  if (!recheck && lowerAutoNoticedSessions.has(sessionId)) return undefined

  const tokens = tokenCountWithEstimation(messages)
  const long = tokens >= LOWER_AUTO_LONG_CONTEXT
  if (!lowerAuto.active && long && !firstRequest) return undefined
  if (recheck) {
    lowerAuto.active = true
    if (long) {
      const anyUsage = messages.some(m => getTokenUsage(m) !== undefined)
      const outgrown =
        (!messages.some(m => m.type === 'assistant') &&
          tokens >= getAutoCompactThreshold(model, LOWER_AUTO_WINDOW)) ||
        messages.some(m => {
          if (m.type !== 'assistant') return false
          const usage = getTokenUsage(m)
          const input = usage
            ? usage.input_tokens +
              (usage.cache_creation_input_tokens ?? 0) +
              (usage.cache_read_input_tokens ?? 0)
            : anyUsage
              ? 0
              : tokens
          return input > LOWER_AUTO_WINDOW
        })
      if (outgrown) {
        lowerAuto.active = false
        logForDebugging(`autocompact: keeping 1M for this conversation (${tokens} tokens)`)
        return undefined
      }
    }
  }
  // Shown where a person reads the session: the terminal, or a host that says
  // it renders notices (the desktop app).
  if (
    !long ||
    (getIsNonInteractiveSession() && !isEnvTruthy(process.env.NOA_CLAUDE_HOST_NOTICES))
  ) {
    return undefined
  }
  if (lowerAutoNoticedSessions.has(sessionId) || getGlobalConfig().lowerAutoWindowNoticeShown) {
    return undefined
  }
  lowerAutoNoticedSessions.add(sessionId)
  // A window raised for the fixed load is not near 400k; the notice would be wrong.
  if (resolveFixedLoadWindowOverride(messages, model, tokens, override).raisedTo !== undefined) {
    return undefined
  }
  saveGlobalConfig(current => ({ ...current, lowerAutoWindowNoticeShown: true }))
  return 'This session is on auto, which now autocompacts near 400k tokens instead of 1m to lower the cost of long sessions. To opt out, run /autocompact 1m.'
}

/**
 * The lower window a fresh conversation would get on its first request, for
 * /autocompact and /context to show before it is sent.
 */
export function previewLowerAutoWindow(
  model: string,
  messages: readonly Message[],
  override?: AutoCompactWindowOverride,
): number | undefined {
  if (
    lowerAuto.requestSeen ||
    messages.some(m => m.type === 'assistant') ||
    !isAutoCompactEnabled() ||
    resolveAutoCompactWindow(model, override).source !== 'model-default' ||
    !isLowerAutoModel(model, getContextWindowForModel(model, getSdkBetas()))
  ) {
    return undefined
  }
  return LOWER_AUTO_WINDOW
}

// Returns the auto-compact window minus the summary output reserve
export function getEffectiveContextWindowSize(
  model: string,
  override?: AutoCompactWindowOverride,
): number {
  const reservedTokensForSummary = getSummaryOutputReserve(model)
  const contextWindow = resolveAutoCompactWindow(model, override).window

  const effectiveContext = contextWindow - reservedTokensForSummary

  // Safety floor: ensure effective context never drops below minimum
  // This prevents compact threshold from becoming negative
  return Math.max(effectiveContext, MIN_EFFECTIVE_CONTEXT_FLOOR)
}

export type AutoCompactTrackingState = {
  compacted: boolean
  turnCounter: number
  // Unique ID per turn
  turnId: string
  // Consecutive autocompact failures. Reset on success.
  // Used as a circuit breaker to stop retrying when the context is
  // irrecoverably over the limit (e.g., prompt_too_long).
  consecutiveFailures?: number
  // Consecutive compacts that each happened within RAPID_REFILL_TURN_WINDOW
  // turns of the previous one. Feeds the rapid-refill breaker.
  consecutiveRapidRefills?: number
  // The most recent compact removed at least half of the context; raises the
  // rapid-refill limit (see rapidRefillLimit).
  compactFreedRoom?: boolean
}

// Rapid-refill breaker. If compaction fires, the
// context refills past the threshold within a few turns, and compaction fires
// again — repeatedly — something in the loop is re-inflating context faster
// than summarization can shrink it (e.g. a huge file read or tool result in
// the preserved tail). Compacting forever burns a summary call every few
// turns; trip instead and surface an error.
export const RAPID_REFILL_TURN_WINDOW = 3
export const RAPID_REFILL_MAX_CONSECUTIVE = 3
// When the latest compact freed most of the context, the refill comes from new
// work (say, many large files read in one turn), so allow a longer streak. It
// still ends a turn that keeps re-reading something compaction must drop.
export const RAPID_REFILL_MAX_AFTER_FREED_ROOM = 10
export const AUTOCOMPACT_THRASHING_MESSAGE =
  'Autocompact is thrashing: the context kept refilling to the limit within 3 turns of each compact. ' +
  'A file being read or a tool output is likely too large for the context window. ' +
  'Try reading in smaller chunks, or use /clear to start fresh.'

/**
 * Consecutive compacts that each happened within RAPID_REFILL_TURN_WINDOW
 * turns of the previous one. Any gap >= the window (or no prior compact)
 * resets the streak to 0.
 */
export function countConsecutiveRapidRefills(
  tracking: AutoCompactTrackingState | undefined,
): number {
  return tracking?.compacted === true &&
    tracking.turnCounter < RAPID_REFILL_TURN_WINDOW
    ? (tracking.consecutiveRapidRefills ?? 0) + 1
    : 0
}

export function rapidRefillLimit(
  tracking: AutoCompactTrackingState | undefined,
): number {
  return tracking?.compactFreedRoom
    ? RAPID_REFILL_MAX_AFTER_FREED_ROOM
    : RAPID_REFILL_MAX_CONSECUTIVE
}

/**
 * Whether a compact removed at least half of the context. A compact that kept
 * most of it (for example a huge tool result in the kept tail) cannot outrun a
 * refill; one that freed most of it is progress, so reading many large files
 * in one turn does not count as thrashing.
 */
export function compactFreedRoom(before: Message[], after: Message[]): boolean {
  // Same estimator on both sides: API usage would add the fixed system and
  // tool load to `before` only and make nearly every compact look roomy.
  return (
    roughTokenCountEstimationForMessages(after) <=
    roughTokenCountEstimationForMessages(before) / 2
  )
}

export const AUTOCOMPACT_BUFFER_TOKENS = 13_000
export const BESIDE_TURN_BUFFER_TOKENS = 8_000
export const WARNING_THRESHOLD_BUFFER_TOKENS = 20_000
export const ERROR_THRESHOLD_BUFFER_TOKENS = 10_000
export const MANUAL_COMPACT_BUFFER_TOKENS = 3_000

// Stop trying autocompact after this many consecutive failures. A context
// that is irrecoverably over the limit otherwise spends a doomed summary call
// on every turn.
const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3

export function getAutoCompactThreshold(
  model: string,
  override?: AutoCompactWindowOverride,
): number {
  const effectiveContextWindow = getEffectiveContextWindowSize(model, override)

  const autocompactThreshold =
    effectiveContextWindow - AUTOCOMPACT_BUFFER_TOKENS

  // Override for easier testing of autocompact
  const envPercent = process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE
  if (envPercent) {
    const parsed = parseFloat(envPercent)
    if (!isNaN(parsed) && parsed > 0 && parsed <= 100) {
      const percentageThreshold = Math.floor(
        effectiveContextWindow * (parsed / 100),
      )
      return Math.min(percentageThreshold, autocompactThreshold)
    }
  }

  return autocompactThreshold
}

export function calculateTokenWarningState(
  tokenUsage: number,
  model: string,
  override?: AutoCompactWindowOverride,
): {
  percentLeft: number
  isAboveWarningThreshold: boolean
  isAboveErrorThreshold: boolean
  isAboveAutoCompactThreshold: boolean
  isAtBlockingLimit: boolean
} {
  const autoCompactThreshold = getAutoCompactThreshold(model, override)
  const threshold = isAutoCompactEnabled()
    ? autoCompactThreshold
    : getEffectiveContextWindowSize(model, override)

  const percentLeft =
    threshold > 0
      ? Math.max(
          0,
          Math.round(((threshold - tokenUsage) / threshold) * 100),
        )
      : 0

  const warningThreshold = threshold - WARNING_THRESHOLD_BUFFER_TOKENS
  const errorThreshold = threshold - ERROR_THRESHOLD_BUFFER_TOKENS

  const isAboveWarningThreshold = tokenUsage >= warningThreshold
  const isAboveErrorThreshold = tokenUsage >= errorThreshold

  const isAboveAutoCompactThreshold =
    isAutoCompactEnabled() && tokenUsage >= autoCompactThreshold

  const defaultBlockingLimit =
    getModelEffectiveContextWindowSize(model) - MANUAL_COMPACT_BUFFER_TOKENS

  // Allow override for testing
  const blockingLimitOverride = process.env.CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE
  const parsedOverride = blockingLimitOverride
    ? parseInt(blockingLimitOverride, 10)
    : NaN
  const blockingLimit =
    !isNaN(parsedOverride) && parsedOverride > 0
      ? parsedOverride
      : defaultBlockingLimit

  const isAtBlockingLimit = tokenUsage >= blockingLimit

  return {
    percentLeft,
    isAboveWarningThreshold,
    isAboveErrorThreshold,
    isAboveAutoCompactThreshold,
    isAtBlockingLimit,
  }
}

export function isAutoCompactEnabled(): boolean {
  if (isEnvTruthy(process.env.DISABLE_COMPACT)) {
    return false
  }
  // Allow disabling just auto-compact (keeps manual /compact working)
  if (isEnvTruthy(process.env.DISABLE_AUTO_COMPACT)) {
    return false
  }
  // Check if user has disabled auto-compact in their settings
  const userConfig = getGlobalConfig()
  return userConfig.autoCompactEnabled
}

/**
 * Background forks that carry the parent conversation for a one-shot side
 * task (next-prompt suggestion, away/agent progress summaries, speculative
 * execution). When one overflows, the side task is simply skipped: compacting
 * it would spend a full summary call on throwaway context, and the post-compact
 * cleanup resets process-wide state the main thread still relies on.
 */
const BACKGROUND_FORK_QUERY_SOURCES: ReadonlySet<string> = new Set([
  'agent_summary',
  'away_summary',
  'prompt_suggestion',
  'speculation',
])

export function isBackgroundForkQuerySource(
  querySource: QuerySource | undefined,
): boolean {
  return querySource !== undefined && BACKGROUND_FORK_QUERY_SOURCES.has(querySource)
}

type FixedLoadResolution = {
  effectiveOverride: AutoCompactWindowOverride | undefined
  raisedFrom?: number
  raisedTo?: number
  fixedLoadTokens: number
}

function evaluateShouldAutoCompact(
  messages: Message[],
  model: string,
  querySource: QuerySource | undefined,
  snipTokensFreed: number,
  tokenCount: number,
  fixedLoad: FixedLoadResolution,
): boolean {
  // Recursion guards: session_memory and compact are forked agents that
  // would deadlock.
  if (querySource === 'session_memory' || querySource === 'compact') {
    return false
  }
  if (isBackgroundForkQuerySource(querySource)) {
    return false
  }

  if (!isAutoCompactEnabled()) {
    return false
  }

  const effectiveOverride = fixedLoad.effectiveOverride
  const threshold = getAutoCompactThreshold(model, effectiveOverride)
  const effectiveWindow = getEffectiveContextWindowSize(model, effectiveOverride)

  // Threshold collapses to ~0 when effective window hits its floor (small
  // CLAUDE_CODE_AUTO_COMPACT_WINDOW or an unusually small context model).
  // Any post-compact context (~10-30K of boundary+summary+attachments)
  // would then exceed threshold and re-trigger compact immediately; the
  // consecutiveFailures circuit breaker only catches failures, so a
  // successful re-compact loop runs forever. Refuse here — manual /compact
  // still works, and PTL-driven reactive compact handles genuine overflow.
  if (threshold <= 0) {
    logForDebugging(
      `autocompact: refused (threshold=${threshold} effective=${effectiveWindow} — window too small)`,
      { level: 'warn' },
    )
    return false
  }

  logForDebugging(
    `autocompact: tokens=${tokenCount} threshold=${threshold} effectiveWindow=${effectiveWindow}${snipTokensFreed > 0 ? ` snipFreed=${snipTokensFreed}` : ''}${fixedLoad.raisedTo ? ` raisedFrom=${fixedLoad.raisedFrom} raisedTo=${fixedLoad.raisedTo}` : ''}`,
  )

  const { isAboveAutoCompactThreshold } = calculateTokenWarningState(
    tokenCount,
    model,
    effectiveOverride,
  )

  if (
    isAboveAutoCompactThreshold &&
    isFixedPrefixOverThreshold(tokenCount, messages, threshold)
  ) {
    const prefixTokens =
      tokenCount - roughTokenCountEstimationForMessages(messages)
    logForDebugging(
      `autocompact: fixed prefix ~${prefixTokens} > threshold ${threshold} — compaction cannot help`,
      { level: 'warn' },
    )
  }

  return isAboveAutoCompactThreshold
}

export async function shouldAutoCompact(
  messages: Message[],
  model: string,
  querySource?: QuerySource,
  // Snip removes messages but the surviving assistant's usage still reflects
  // pre-snip context, so tokenCountWithEstimation can't see the savings.
  // Subtract the rough-delta that snip already computed.
  snipTokensFreed = 0,
  override?: AutoCompactWindowOverride,
): Promise<boolean> {
  if (
    querySource === 'session_memory' ||
    querySource === 'compact' ||
    isBackgroundForkQuerySource(querySource) ||
    !isAutoCompactEnabled()
  ) {
    return false
  }
  const tokenCount = tokenCountWithEstimation(messages) - snipTokensFreed
  const fixedLoad = resolveFixedLoadWindowOverride(
    messages,
    model,
    tokenCount,
    override,
  )
  return evaluateShouldAutoCompact(
    messages,
    model,
    querySource,
    snipTokensFreed,
    tokenCount,
    fixedLoad,
  )
}

const FIXED_LOAD_WINDOW_ROUNDING_STEP = 10_000
const FIXED_LOAD_NOTIFY_DELTA_TOKENS = 20_000
// High-resolution images resize up to 2000x2000 (~5,333 tokens per
// tokenEstimation.ts); 6,000 is a safe upper bound so image-heavy turns are
// never misattributed to fixed prefix load.
const UPPER_BOUND_IMAGE_TOKENS = 6_000
// Multi-page PDFs are billed primarily by page count (~1.5k-3k tokens/page, up
// to Anthropic's 100-page limit) regardless of byte size. When page count is
// unavailable synchronously (base64/url/file documents), use the full
// conservative ceiling so a small-byte, high-page-count PDF is never
// misattributed to fixed prefix load.
const UPPER_BOUND_DOCUMENT_MAX_TOKENS = 300_000
const MAX_NOTIFIED_CEILING_ENTRIES = 64

/**
 * Conservative upper bound on the token count of a string so subtracting it
 * from total API usage yields a safe lower bound on the fixed prefix (never
 * mistaking dense JSON/code or CJK conversation text for fixed system load).
 * ASCII counts at 0.5 tokens/char; non-ASCII counts at 2 tokens/char.
 */
function upperBoundTextTokens(text: string): number {
  let ascii = 0
  let nonAscii = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) ascii++
    else nonAscii++
  }
  return Math.ceil(ascii / 2 + nonAscii * 2)
}

function upperBoundDocumentTokens(block: Record<string, unknown>): number {
  const source = block.source
  if (!source || typeof source !== 'object') {
    return UPPER_BOUND_DOCUMENT_MAX_TOKENS
  }
  const s = source as Record<string, unknown>
  if (s.type === 'text' && typeof s.data === 'string') {
    return upperBoundTextTokens(s.data)
  }
  if (s.type === 'content' && Array.isArray(s.content)) {
    return upperBoundContentTokens(s.content)
  }
  return UPPER_BOUND_DOCUMENT_MAX_TOKENS
}

function upperBoundContentTokens(content: unknown): number {
  if (typeof content === 'string') return upperBoundTextTokens(content)
  if (!Array.isArray(content)) return 0
  let tokens = 0
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    if (b.type === 'text' && typeof b.text === 'string') {
      tokens += upperBoundTextTokens(b.text)
    } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
      tokens += upperBoundTextTokens(b.thinking)
    } else if (b.type === 'tool_use') {
      if (typeof b.name === 'string') tokens += upperBoundTextTokens(b.name)
      if (b.input !== undefined) {
        try {
          tokens += upperBoundTextTokens(JSON.stringify(b.input))
        } catch {
          // Ignore unserializable inputs
        }
      }
    } else if (b.type === 'tool_result') {
      tokens += upperBoundContentTokens(b.content)
    } else if (b.type === 'image') {
      tokens += UPPER_BOUND_IMAGE_TOKENS
    } else if (b.type === 'document') {
      tokens += upperBoundDocumentTokens(b)
    } else if (b.type === 'redacted_thinking' && typeof b.data === 'string') {
      tokens += upperBoundTextTokens(b.data)
    } else {
      try {
        tokens += upperBoundTextTokens(JSON.stringify(b))
      } catch {
        // Ignore unserializable blocks
      }
    }
  }
  return tokens
}

function upperBoundForMessage(msg: Message): number {
  if (msg.type === 'user' || msg.type === 'assistant') {
    return upperBoundContentTokens(msg.message?.content)
  }
  if (msg.type === 'attachment' && msg.attachment) {
    const normalized = normalizeAttachmentForAPI(msg.attachment)
    let total = 0
    for (const userMsg of normalized) {
      total += upperBoundContentTokens(userMsg.message.content)
    }
    return total
  }
  return 0
}

// WeakMap cache keyed by the message's content array (or message object for
// string/attachment messages) so historical messages aren't rescanned
// character-by-character on every turn. Automatically GC'd when messages drop.
const upperBoundMessageCache = new WeakMap<object, number>()

function upperBoundMessageTokens(messages: readonly Message[]): number {
  let tokens = 0
  for (const msg of messages) {
    if (!msg) continue
    const cacheKey =
      (msg.type === 'user' || msg.type === 'assistant') &&
      Array.isArray(msg.message?.content)
        ? msg.message.content
        : msg
    const cached = upperBoundMessageCache.get(cacheKey)
    if (cached !== undefined) {
      tokens += cached
      continue
    }
    const val = Math.max(
      roughTokenCountEstimationForMessage(msg),
      upperBoundForMessage(msg),
    )
    upperBoundMessageCache.set(cacheKey, val)
    tokens += val
  }
  return tokens
}

/**
 * When a configured auto-compact window (smaller than the model's real window)
 * leaves less than half its threshold for conversation because the fixed
 * prefix (system prompt, tool schemas, userContext) already eats >50%, raise
 * the effective window to `2 * fixedLoad + buffer + summaryReserve` (rounded
 * up to 10k steps and capped at the model's real context window or any
 * explicit subagent ceiling) so the session does not thrash into the
 * rapid-refill breaker. Explicit env overrides and credits-blocked model
 * defaults are honored as-is.
 */
export function resolveFixedLoadWindowOverride(
  messages: Message[],
  model: string,
  tokenCount: number,
  override?: AutoCompactWindowOverride,
): FixedLoadResolution {
  const resolved = resolveAutoCompactWindow(model, override)
  const modelContextWindow = getContextWindowForModel(model, getSdkBetas())
  const maxAllowedWindow =
    typeof override === 'object'
      ? Math.min(modelContextWindow, override.ceiling)
      : modelContextWindow
  if (
    resolved.source === 'env' ||
    resolved.source === 'model-default' ||
    resolved.window >= maxAllowedWindow
  ) {
    return { effectiveOverride: override, fixedLoadTokens: 0 }
  }
  const messageTokensUpperBound = upperBoundMessageTokens(messages)
  const fixedLoadTokens = Math.max(0, tokenCount - messageTokensUpperBound)
  const threshold = getAutoCompactThreshold(model, override)
  if (threshold <= 0 || fixedLoadTokens <= threshold / 2) {
    return { effectiveOverride: override, fixedLoadTokens }
  }
  const rawTarget =
    Math.ceil(2 * fixedLoadTokens) +
    AUTOCOMPACT_BUFFER_TOKENS +
    getSummaryOutputReserve(model)
  const roundedTarget =
    Math.ceil(rawTarget / FIXED_LOAD_WINDOW_ROUNDING_STEP) *
    FIXED_LOAD_WINDOW_ROUNDING_STEP
  const targetWindow = Math.min(maxAllowedWindow, roundedTarget)
  if (targetWindow <= resolved.window) {
    return { effectiveOverride: override, fixedLoadTokens }
  }
  return {
    effectiveOverride: targetWindow,
    raisedFrom: resolved.window,
    raisedTo: targetWindow,
    fixedLoadTokens,
  }
}

/**
 * Does the part of the request compaction cannot shrink — system prompt, tool
 * schemas, userContext — already clear the threshold on its own?
 *
 * When it does, every compaction succeeds and the very next turn re-triggers,
 * because summarizing messages can't touch the thing that's actually too big
 * (usually a large MCP tool set). The rapid-refill breaker catches that
 * symptom; this names the cause so the log says what to go turn off.
 *
 * Subtracts with roughTokenCountEstimationForMessages, not
 * estimateMessageTokens: tokenCount comes from tokenCountWithEstimation, which
 * is real usage plus roughTokenCountEstimationForMessages of the tail, so this
 * is the one estimator that cancels. estimateMessageTokens skips messages
 * whose content is a plain string, which would charge every such user turn to
 * the prefix and fire on conversations that have no prefix problem.
 *
 * Still a diagnostic, not a number to act on: the remainder is the prefix plus
 * whatever the estimator got wrong.
 */
export function isFixedPrefixOverThreshold(
  tokenCount: number,
  messages: Message[],
  threshold: number,
): boolean {
  return (
    Math.max(0, tokenCount - roughTokenCountEstimationForMessages(messages)) >
    threshold
  )
}

// Precompute keeps the recent tail verbatim after the summary. Bound the tail
// to this fraction of the auto-compact threshold so the post-compact context
// (summary + tail + overhead) lands with headroom and doesn't immediately
// re-trigger compaction. Beyond this, the armed summary is too stale to help
// and we fall back to a fresh synchronous compact.
const PRECOMPUTE_TAIL_BUDGET_FRACTION = 0.4

function precomputeTailBudget(
  model: string,
  override?: AutoCompactWindowOverride,
): number {
  return Math.floor(
    getAutoCompactThreshold(model, override) * PRECOMPUTE_TAIL_BUDGET_FRACTION,
  )
}

/**
 * True only for the main conversation's own query loop.
 *
 * Precompute keeps a SINGLE module-level slot, but query() is shared: subagents
 * ('agent:*' from AgentTool/SkillTool/swarm), the forked summarizers ('compact',
 * 'session_memory') and every other side-query drive the same loop with their
 * own message arrays. Letting them arm can't corrupt anything — consume matches
 * the armed pivot by uuid, so a foreign slot is discarded rather than used — but
 * they would thrash the slot, throwing away in-flight background summaries the
 * main thread paid for, and burn the shared per-cycle re-arm budget on summaries
 * that can never be consumed. So this is an allowlist, not a denylist.
 */
function isPrecomputeOwner(querySource?: QuerySource): boolean {
  if (!querySource) return false
  // Output-style variants suffix the value, hence startsWith (see QuerySource).
  return querySource.startsWith('repl_main_thread') || querySource === 'sdk'
}

/**
 * Arm a background precompute when the context has entered the warning band
 * (compaction is imminent) but hasn't yet crossed the auto-compact threshold.
 * Fire-and-forget and cheap-no-op when precompute is disabled.
 */
function maybeArmPrecompute(
  messages: Message[],
  context: ToolUseContext,
  cacheSafeParams: CacheSafeParams,
  model: string,
  querySource?: QuerySource,
  override: AutoCompactWindowOverride | undefined = context.options.autoCompactWindow,
): void {
  if (!isPrecomputeEnabled()) return
  if (!isPrecomputeOwner(querySource)) return
  if (!isAutoCompactEnabled()) return
  const tokenCount = tokenCountWithEstimation(messages)
  const { isAboveWarningThreshold, isAboveAutoCompactThreshold } =
    calculateTokenWarningState(tokenCount, model, override)
  // Only in the warning band: at/over threshold is the consume path, not arm.
  if (!isAboveWarningThreshold || isAboveAutoCompactThreshold) return
  armPrecompute({
    messages,
    context,
    cacheSafeParams,
    maxTailTokens: precomputeTailBudget(model, override),
  })
}

let keepTailEnvWarned = false

/** The keep-tail partial path is gone; say so once when the old toggle is still set. */
function warnIfKeepTailEnvIgnored(context: ToolUseContext): void {
  if (keepTailEnvWarned || process.env.CLAUDE_CODE_AUTOCOMPACT_KEEP_TAIL === undefined) return
  keepTailEnvWarned = true
  const text =
    'CLAUDE_CODE_AUTOCOMPACT_KEEP_TAIL is ignored: auto-compact summarizes the whole conversation'
  logForDebugging(text, { level: 'warn' })
  context.addNotification?.({
    key: 'autocompact-keep-tail-env-ignored',
    text,
    priority: 'immediate',
    color: 'warning',
  })
}

/**
 * Whether this query source may compact at all. Forked summarizers and
 * background side-task forks never do (see shouldAutoCompact).
 */
function canAutoCompactSource(querySource: QuerySource | undefined): boolean {
  if (isEnvTruthy(process.env.DISABLE_COMPACT)) return false
  if (!isAutoCompactEnabled()) return false
  return (
    querySource !== undefined &&
    querySource !== 'compact' &&
    querySource !== 'session_memory' &&
    !isBackgroundForkQuerySource(querySource)
  )
}

function isQuotaRejectedWithoutOverage(limits: {
  status: string
  resetsAt?: number
  isUsingOverage?: boolean
  overageInUse?: boolean
}): boolean {
  return (
    limits.status === 'rejected' &&
    limits.resetsAt !== undefined &&
    Number.isFinite(limits.resetsAt) &&
    limits.isUsingOverage !== true &&
    limits.overageInUse !== true
  )
}

/**
 * The model the conversation last requested, when it has a larger window than
 * the current one and the current window would block. Read from
 * `requestedModel`, not the response's `message.model`: a gateway may name a
 * different model there, which would summarize on a model nobody picked.
 * Upstream also gates this on the model's recognition and billing state, which
 * Noa has no source for; the window comparison stands in for "recognized".
 */
function findLargerWindowModel(
  messages: Message[],
  model: string,
  snipTokensFreed: number,
  override?: AutoCompactWindowOverride,
): string | undefined {
  let candidate: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.type === 'assistant' && message.message.model !== SYNTHETIC_MODEL) {
      candidate = message.requestedModel
      break
    }
  }
  if (candidate === undefined || candidate === model) return undefined
  // Upstream's gates: the candidate is recognized and allowed by the model
  // allowlist, has the larger window, and the account is not rejected for
  // quota (rejected without overage).
  if (getMarketingNameForModel(candidate) === undefined) return undefined
  if (!isModelAllowed(candidate)) return undefined
  if (getContextWindowForModel(candidate, getSdkBetas()) <= getContextWindowForModel(model, getSdkBetas())) {
    return undefined
  }
  if (isQuotaRejectedWithoutOverage(currentLimits)) return undefined
  const tokenCount = tokenCountWithEstimation(messages) - snipTokensFreed
  return calculateTokenWarningState(tokenCount, model, override).isAtBlockingLimit
    ? candidate
    : undefined
}

/**
 * Compacts through the reactive ladder. Used when the window is configured,
 * when a classifier overflow is pending, and for the larger-window retry (with
 * the summary request sent to that model).
 */
function compactRouted(
  messages: Message[],
  toolUseContext: ToolUseContext,
  cacheSafeParams: CacheSafeParams,
  querySource: QuerySource,
  summaryModel?: string,
  override: AutoCompactWindowOverride | undefined = toolUseContext.options.autoCompactWindow,
): Promise<ReactiveCompactOutcome> {
  // A ready precompute summary is swapped in before the reactive compactor
  // runs, as upstream does; the swap skips the pre-compact hooks, which only
  // run when the summary is produced fresh.
  if (summaryModel === undefined && isPrecomputeOwner(querySource) && isPrecomputeEnabled()) {
    const model = toolUseContext.options.mainLoopModel
    const pre = consumePrecompute({
      messages,
      maxTailTokens: precomputeTailBudget(model, override),
    })
    if (pre) {
      return partialCompactConversation(
        messages,
        pre.pivotIndex,
        toolUseContext,
        cacheSafeParams,
        undefined,
        'up_to',
        {
          trigger: 'auto',
          suppressFollowUpQuestions: true,
          autoCompactThreshold: getAutoCompactThreshold(model, override),
          precomputedSummary: pre.summaryText,
        },
      ).then(
        result => {
          runPostCompactCleanup(querySource)
          return { kind: 'compacted' as const, result }
        },
        error => {
          if (!isCompactionUserAbort(error, toolUseContext.abortController.signal)) {
            logError(error)
          }
          return { kind: 'failed' as const }
        },
      )
    }
  }
  const context =
    summaryModel === undefined
      ? toolUseContext
      : {
          ...toolUseContext,
          options: { ...toolUseContext.options, mainLoopModel: summaryModel },
        }
  return runReactiveCompaction({
    messages,
    cacheSafeParams: { ...cacheSafeParams, toolUseContext: context },
    querySource,
  })
}

const raisedLoadNotifiedCeiling = new Map<string, number>()

function notifyFixedLoadWindowRaised(
  context: ToolUseContext,
  raisedFrom: number,
  raisedTo: number,
): void {
  const agentKey = `${getSessionId()}:${context.agentId ?? 'main'}`
  const prev = raisedLoadNotifiedCeiling.get(agentKey)
  if (prev !== undefined && raisedTo < prev + FIXED_LOAD_NOTIFY_DELTA_TOKENS) {
    return
  }
  if (raisedLoadNotifiedCeiling.size >= MAX_NOTIFIED_CEILING_ENTRIES) {
    const oldestKey = raisedLoadNotifiedCeiling.keys().next().value
    if (oldestKey !== undefined) {
      raisedLoadNotifiedCeiling.delete(oldestKey)
    }
  }
  raisedLoadNotifiedCeiling.set(agentKey, raisedTo)
  const fromLabel = `${Math.round(raisedFrom / 1000)}k`
  const toLabel = `${Math.round(raisedTo / 1000)}k`
  const text = `Raised this conversation's auto-compact window from ${fromLabel} to ${toLabel} tokens to fit the fixed context load.`
  logForDebugging(`autocompact: ${text}`)
  context.addNotification?.({
    key: 'autocompact-fixed-load-raised',
    text,
    priority: 'low',
    color: 'warning',
  })
}

export async function autoCompactIfNeeded(
  messages: Message[],
  toolUseContext: ToolUseContext,
  cacheSafeParams: CacheSafeParams,
  querySource?: QuerySource,
  tracking?: AutoCompactTrackingState,
  snipTokensFreed?: number,
): Promise<{
  wasCompacted: boolean
  compactionResult?: CompactionResult
  consecutiveFailures?: number
  // Set when the rapid-refill breaker tripped (value = streak length). No
  // compaction was attempted — the caller should end the turn.
  rapidRefillTripped?: number
  // Streak length to persist into the next tracking state on success.
  consecutiveRapidRefills?: number
}> {
  if (isEnvTruthy(process.env.DISABLE_COMPACT)) {
    return { wasCompacted: false }
  }

  warnIfKeepTailEnvIgnored(toolUseContext)
  const canCompact = canAutoCompactSource(querySource)
  noteOverflowCanCompact(toolUseContext.agentId, canCompact)
  const model = toolUseContext.options.mainLoopModel
  const override = toolUseContext.options.autoCompactWindow
  let failures = tracking?.consecutiveFailures

  // Larger-window retry: when the current window would block and the last
  // served model had a larger one, summarize with that model. Skipped once a
  // previous compaction has failed.
  if ((failures ?? 0) === 0 && querySource !== undefined && canCompact) {
    const largerModel = findLargerWindowModel(messages, model, snipTokensFreed ?? 0, override)
    if (largerModel !== undefined) {
      logForDebugging(
        `autocompact: summarizing with larger-window model ${largerModel} (current window would block)`,
      )
      const outcome = await compactRouted(
        messages,
        toolUseContext,
        cacheSafeParams,
        querySource,
        largerModel,
      )
      if (outcome.kind === 'compacted') {
        const pendingOverflow = takeOverflow({
          messages,
          agentId: toolUseContext.agentId,
          mode: toolUseContext.getAppState().toolPermissionContext.mode,
          canCompact,
        })
        if (pendingOverflow !== undefined) {
          settleOverflow(toolUseContext.agentId, pendingOverflow, false)
        }
        return {
          wasCompacted: true,
          compactionResult: outcome.result,
          consecutiveFailures: 0,
          consecutiveRapidRefills: countConsecutiveRapidRefills(tracking),
        }
      }
      if (outcome.kind === 'hook_blocked') {
        return { wasCompacted: false, consecutiveFailures: failures }
      }
      failures = (failures ?? 0) + 1
    }
  }

  const currentMode = toolUseContext.getAppState().toolPermissionContext.mode
  const forced = takeOverflow({
    messages,
    agentId: toolUseContext.agentId,
    mode: currentMode,
    canCompact,
  })

  // Circuit breaker: stop retrying after N consecutive failures.
  // Without this, sessions where context is irrecoverably over the limit
  // hammer the API with doomed compaction attempts on every turn. A pending
  // classifier overflow bypasses it: its compaction is what unblocks the turn.
  if (forced === undefined && (failures ?? 0) >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES) {
    return { wasCompacted: false }
  }

  const tokenCount = tokenCountWithEstimation(messages) - (snipTokensFreed ?? 0)
  const fixedLoad = resolveFixedLoadWindowOverride(
    messages,
    model,
    tokenCount,
    override,
  )
  const effectiveOverride = fixedLoad.effectiveOverride
  // Announce the raise only where autocompact would use it.
  if (
    fixedLoad.raisedFrom !== undefined &&
    fixedLoad.raisedTo !== undefined &&
    querySource !== 'session_memory' &&
    querySource !== 'compact' &&
    !isBackgroundForkQuerySource(querySource) &&
    isAutoCompactEnabled()
  ) {
    notifyFixedLoadWindowRaised(
      toolUseContext,
      fixedLoad.raisedFrom,
      fixedLoad.raisedTo,
    )
  }

  const shouldCompact =
    forced !== undefined ||
    evaluateShouldAutoCompact(
      messages,
      model,
      querySource,
      snipTokensFreed ?? 0,
      tokenCount,
      fixedLoad,
    )

  if (!shouldCompact) {
    // Below threshold: arm a background precompute if we're in the warning band
    // so the eventual compaction can consume a ready summary instead of blocking.
    maybeArmPrecompute(
      messages,
      toolUseContext,
      cacheSafeParams,
      model,
      querySource,
      effectiveOverride,
    )
    return { wasCompacted: false, consecutiveFailures: failures }
  }

  // Rapid-refill breaker. Checked before spending a summary call: when the
  // streak trips, the summary would be wasted — the turn is dying either way.
  const consecutiveRapidRefills = countConsecutiveRapidRefills(tracking)
  if (consecutiveRapidRefills >= rapidRefillLimit(tracking)) {
    logForDebugging(
      `autocompact: rapid-refill breaker tripped — ${consecutiveRapidRefills} consecutive refills within <${RAPID_REFILL_TURN_WINDOW} turns each (last was ${tracking?.turnCounter} turns)`,
      { level: 'warn' },
    )
    if (forced !== undefined) {
      settleOverflow(toolUseContext.agentId, forced, false)
    }
    return { wasCompacted: false, rapidRefillTripped: consecutiveRapidRefills }
  }

  const routed =
    forced !== undefined ||
    resolveAutoCompactWindow(model, effectiveOverride).source !== 'auto'

  // Beside-turn precompute: if context just crossed the threshold but still
  // fits within the safe buffer band, arm (or let finish) a background summary
  // and defer synchronous compaction for at most one turn. Never defers when a
  // ready summary is already waiting to be consumed, on forced overflows,
  // during a rapid-refill streak / failure state, or on a non-routed
  // recompaction chain (which refuses to consume precomputed summaries).
  if (
    forced === undefined &&
    isPrecomputeOwner(querySource) &&
    isPrecomputeEnabled() &&
    (failures ?? 0) === 0 &&
    consecutiveRapidRefills === 0 &&
    (routed || tracking?.compacted !== true)
  ) {
    const threshold = getAutoCompactThreshold(model, effectiveOverride)
    const besideTurnLimit = Math.min(
      threshold + BESIDE_TURN_BUFFER_TOKENS,
      getEffectiveContextWindowSize(model, effectiveOverride) -
        MANUAL_COMPACT_BUFFER_TOKENS,
    )
    if (
      tokenCount < besideTurnLimit &&
      tryDeferBesideTurn({
        messages,
        context: toolUseContext,
        cacheSafeParams,
        maxTailTokens: precomputeTailBudget(model, effectiveOverride),
      })
    ) {
      logForDebugging(
        `[PRECOMPUTE] beside-turn: deferring sync compact for 1 turn (tokens=${tokenCount}, threshold=${threshold}, limit=${besideTurnLimit})`,
      )
      return { wasCompacted: false, consecutiveFailures: failures }
    }
  }

  if (routed && querySource !== undefined) {
    return finishRoutedCompaction({
      outcome: await compactRouted(
        messages,
        toolUseContext,
        cacheSafeParams,
        querySource,
        undefined,
        effectiveOverride,
      ),
      forced,
      toolUseContext,
      failures,
      consecutiveRapidRefills,
    })
  }

  const recompactionInfo: RecompactionInfo = {
    isRecompactionInChain: tracking?.compacted === true,
    turnsSincePreviousCompact: tracking?.turnCounter ?? -1,
    previousCompactTurnId: tracking?.turnId,
    autoCompactThreshold: getAutoCompactThreshold(model, effectiveOverride),
    querySource,
  }

  // autoCompactIfNeeded owns the compact_start / compact_end lifecycle for the
  // auto path; compactConversation does not emit those events itself.
  beginCompactLifecycle(toolUseContext)

  try {
    const preCompactHookResult: PreCompactHookResult =
      await executePreCompactHooks(
        { trigger: 'auto', customInstructions: null },
        toolUseContext.abortController.signal,
      )
    // A hook veto is a decision, not a failure: skip this attempt and leave
    // the circuit breaker's failure count where it was.
    if (preCompactHookResult.blockedBy) {
      logForDebugging(
        `autocompact: ${ERROR_MESSAGE_COMPACT_BLOCKED_BY_HOOK}: ${preCompactHookResult.blockedBy}`,
        { level: 'warn' },
      )
      return {
        wasCompacted: false,
        consecutiveFailures: failures,
      }
    }

    toolUseContext.onCompactProgress?.({ type: 'compact_start' })

    // Precomputed compaction: if a background summary is ready for the current
    // (append-only) message set, consume it — rebuilds the result via partial
    // 'up_to' keeping the current tail verbatim, skipping the summary API call.
    // Skipped when a pre-compact hook injected custom instructions the armed
    // summary didn't honor, or when we're already re-compacting in a chain
    // (a prior compact under-relieved, so force full for max relief). On any
    // mismatch, consumePrecompute returns null and we fall through to full
    // compaction.
    //
    // Gated on isPrecomputeOwner for the same reason arming is: a subagent
    // compacting its own context would find the main thread's slot, fail the
    // uuid match, and DISCARD a summary it never had a claim to (also resetting
    // the shared re-arm budget). Only the owner touches the slot.
    if (
      isPrecomputeOwner(querySource) &&
      !preCompactHookResult.newCustomInstructions &&
      !recompactionInfo.isRecompactionInChain &&
      isPrecomputeEnabled()
    ) {
      const pre = consumePrecompute({
        messages,
        maxTailTokens: precomputeTailBudget(model, effectiveOverride),
      })
      if (pre) {
        const compactionResult = await partialCompactConversation(
          messages,
          pre.pivotIndex,
          toolUseContext,
          cacheSafeParams,
          undefined, // no user feedback on the auto path
          'up_to', // keep the recent tail, summary covers the older prefix
          {
            trigger: 'auto',
            suppressFollowUpQuestions: true,
            preCompactHookResult,
            ownsLifecycle: false, // autoCompactIfNeeded owns begin/endCompactLifecycle
            autoCompactThreshold: recompactionInfo.autoCompactThreshold,
            precomputedSummary: pre.summaryText,
          },
        )
        runPostCompactCleanup(querySource)
        if (feature('PROMPT_CACHE_BREAK_DETECTION')) {
          notifyCompaction(querySource ?? 'compact', toolUseContext.agentId)
        }
        return {
          wasCompacted: true,
          compactionResult,
          consecutiveFailures: 0,
          consecutiveRapidRefills,
        }
      }
    }

    const compactionResult = await compactConversation(
      messages,
      toolUseContext,
      cacheSafeParams,
      true, // Suppress user questions for autocompact
      undefined, // Hook instructions are merged from preCompactHookResult
      true, // isAutoCompact
      recompactionInfo,
      preCompactHookResult,
    )

    runPostCompactCleanup(querySource)

    return {
      wasCompacted: true,
      compactionResult,
      // Reset failure count on success
      consecutiveFailures: 0,
      consecutiveRapidRefills,
    }
  } catch (error) {
    if (isCompactionUserAbort(error, toolUseContext.abortController.signal)) {
      return {
        wasCompacted: false,
        consecutiveFailures: failures,
      }
    }

    logError(error)
    // Increment consecutive failure count for circuit breaker.
    // The caller threads this through autoCompactTracking so the
    // next query loop iteration can skip futile retry attempts.
    const nextFailures = (failures ?? 0) + 1
    if (nextFailures >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES) {
      logForDebugging(
        `autocompact: circuit breaker tripped after ${nextFailures} consecutive failures — skipping future attempts this session`,
        { level: 'warn' },
      )
    }
    return { wasCompacted: false, consecutiveFailures: nextFailures }
  } finally {
    endCompactLifecycle(toolUseContext)
  }
}

function finishRoutedCompaction(args: {
  outcome: ReactiveCompactOutcome
  forced: PendingOverflow | undefined
  toolUseContext: ToolUseContext
  failures: number | undefined
  consecutiveRapidRefills: number
}): {
  wasCompacted: boolean
  compactionResult?: CompactionResult
  consecutiveFailures?: number
  consecutiveRapidRefills?: number
} {
  const { outcome, forced, toolUseContext, failures } = args
  const aborted = toolUseContext.abortController.signal.aborted
  if (forced !== undefined) {
    settleOverflow(toolUseContext.agentId, forced, aborted)
  }
  if (outcome.kind === 'hook_blocked') {
    return { wasCompacted: false, consecutiveFailures: failures }
  }
  if (outcome.kind === 'failed') {
    if (aborted) {
      return { wasCompacted: false, consecutiveFailures: failures }
    }
    const nextFailures = (failures ?? 0) + 1
    if (nextFailures >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES) {
      logForDebugging(
        `autocompact: circuit breaker tripped after ${nextFailures} consecutive failures (reactive path) — skipping future attempts this session`,
        { level: 'warn' },
      )
    }
    return { wasCompacted: false, consecutiveFailures: nextFailures }
  }
  const result =
    forced === undefined
      ? outcome.result
      : {
          ...outcome.result,
          attachments: [
            ...outcome.result.attachments,
            createAttachmentMessage({
              type: 'critical_system_reminder',
              content: overflowReminderText(forced.deniedToolNames),
            }),
          ],
        }
  return {
    wasCompacted: true,
    compactionResult: result,
    consecutiveFailures: 0,
    consecutiveRapidRefills: args.consecutiveRapidRefills,
  }
}
