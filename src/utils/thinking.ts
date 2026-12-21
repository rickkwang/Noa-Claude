// @ts-nocheck
// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import type { Theme } from './theme.js'
import { feature } from 'bun:bundle'
import { getCanonicalName } from './model/model.js'
import { get3PModelCapabilityOverride } from './model/modelSupportOverrides.js'
import {
  activeProviderRejectsDisabledThinking,
  activeProviderSupportsThinking,
} from './model/providerModels.js'
import {
  getAPIProvider,
  isDirectFirstParty,
  isThirdPartyAnthropicCompatibleProvider,
} from './model/providers.js'
import { getSettingsWithErrors } from './settings/settings.js'

export type ThinkingConfig =
  | { type: 'adaptive' }
  | { type: 'enabled'; budgetTokens: number }
  | { type: 'disabled' }

/**
 * Build-time gate (feature) + runtime gate (GrowthBook). The build flag
 * controls code inclusion in external builds; the GB flag controls rollout.
 */
export function isUltrathinkEnabled(): boolean {
  if (!feature('ULTRATHINK')) {
    return false
  }
  return (true)
}

/**
 * Check if text contains the "ultrathink" keyword.
 */
export function hasUltrathinkKeyword(text: string): boolean {
  return /\bultrathink\b/i.test(text)
}

/**
 * Find positions of "ultrathink" keyword in text (for UI highlighting/notification)
 */
export function findThinkingTriggerPositions(text: string): Array<{
  word: string
  start: number
  end: number
}> {
  const positions: Array<{ word: string; start: number; end: number }> = []
  // Fresh /g literal each call — String.prototype.matchAll copies lastIndex
  // from the source regex, so a shared instance would leak state from
  // hasUltrathinkKeyword's .test() into this call on the next render.
  const matches = text.matchAll(/\bultrathink\b/gi)

  for (const match of matches) {
    if (match.index !== undefined) {
      positions.push({
        word: match[0],
        start: match.index,
        end: match.index + match[0].length,
      })
    }
  }

  return positions
}

const RAINBOW_COLORS: Array<keyof Theme> = [
  'rainbow_red',
  'rainbow_orange',
  'rainbow_yellow',
  'rainbow_green',
  'rainbow_blue',
  'rainbow_indigo',
  'rainbow_violet',
]

const RAINBOW_SHIMMER_COLORS: Array<keyof Theme> = [
  'rainbow_red_shimmer',
  'rainbow_orange_shimmer',
  'rainbow_yellow_shimmer',
  'rainbow_green_shimmer',
  'rainbow_blue_shimmer',
  'rainbow_indigo_shimmer',
  'rainbow_violet_shimmer',
]

export function getRainbowColor(
  charIndex: number,
  shimmer: boolean = false,
): keyof Theme {
  const colors = shimmer ? RAINBOW_SHIMMER_COLORS : RAINBOW_COLORS
  return colors[charIndex % colors.length]!
}

// TODO(inigo): add support for probing unknown models via API error detection
// Provider-aware thinking support detection (aligns with modelSupportsISP in betas.ts)
export function modelSupportsThinking(model: string): boolean {
  if (modelThinkingCannotBeDisabled(model)) return true
  const supported3P = get3PModelCapabilityOverride(model, 'thinking')
  if (supported3P !== undefined) {
    return supported3P
  }
  if (activeProviderSupportsThinking(model)) return true
  // IMPORTANT: Do not change thinking support without notifying the model
  // launch DRI and research. This can greatly affect model quality and bashing.
  const canonical = getCanonicalName(model)
  // Direct 1P and Foundry: all Claude 4+ models (including Haiku 4.5).
  if (getAPIProvider() === 'foundry' || isDirectFirstParty()) {
    return !canonical.includes('claude-3-')
  }
  // Third-party Anthropic-compatible (custom ANTHROPIC_BASE_URL): mirror effort
  // handling. Do not trust model names behind a proxy; require the explicit
  // SUPPORTED_CAPABILITIES override above.
  if (isThirdPartyAnthropicCompatibleProvider()) {
    return false
  }
  // Bedrock/Vertex: every Claude 4+ model, as upstream (its thinking gate is
  // provider-independent: anything but claude-3-*).
  return (
    canonical.includes('sonnet-4') ||
    canonical.includes('sonnet-5') ||
    canonical.includes('opus-4') ||
    canonical.includes('claude-opus-5') ||
    canonical.includes('haiku-4') ||
    canonical.includes('fable-5') ||
    canonical.includes('mythos')
  )
}

// @[MODEL LAUNCH]: Add the new model to the allowlist if it supports adaptive thinking.
export function modelSupportsAdaptiveThinking(model: string): boolean {
  const supported3P = get3PModelCapabilityOverride(model, 'adaptive_thinking')
  if (supported3P !== undefined) {
    return supported3P
  }
  const canonical = getCanonicalName(model)
  const provider = getAPIProvider()
  const directFirstParty = isDirectFirstParty()

  // Adaptive thinking is a property of the model, not the platform: upstream's
  // gate reads the catalog's `adaptive_thinking` capability on every provider.
  // An earlier Bedrock/Vertex carve-out sent budget_tokens to Opus 4.7+ and
  // Sonnet 5 there, which those models reject with a 400.
  if (
    canonical.includes('opus-4-6') ||
    canonical.includes('opus-4-7') ||
    canonical.includes('opus-4-8') ||
    canonical.includes('claude-opus-5') ||
    canonical.includes('fable-5') ||
    canonical.includes('mythos') ||
    canonical.includes('sonnet-5') ||
    canonical.includes('sonnet-4-6') ||
    canonical.includes('haiku-5-5')
  ) {
    return true
  }
  // Exclude any other known legacy models (allowlist above catches 4-6 variants first)
  if (
    canonical.includes('opus') ||
    canonical.includes('sonnet') ||
    canonical.includes('haiku')
  ) {
    return false
  }
  // IMPORTANT: Do not change adaptive thinking support without notifying the
  // model launch DRI and research. This can greatly affect model quality and
  // bashing.

  // Newer models (4.6+) are all trained on adaptive thinking and MUST have it
  // enabled for model testing. DO NOT default to false for first party, otherwise
  // we may silently degrade model quality.

  // Default to true for unknown model strings on 1P and Foundry (because Foundry
  // is a proxy). Do not default to true for other 3P as they have different formats
  // for their model strings.
  return directFirstParty || provider === 'foundry'
}

// Opus 4.7+ omit thinking content by default — adaptive `thinking` blocks
// stream with empty text unless display is set to 'summarized'. On Opus 4.6 /
// Sonnet 4.6 summarized is already the default and `display` is a no-op/newer
// field, so we only opt in for models that omit by default. Since we stream
// reasoning to the user (the "Thinking…" UI), restore visible progress.
// @[MODEL LAUNCH]: Add new models that omit thinking content by default.
export function modelOmitsThinkingByDefault(model: string): boolean {
  const canonical = getCanonicalName(model)
  return (
    canonical.includes('opus-4-7') ||
    canonical.includes('opus-4-8') ||
    canonical.includes('claude-opus-5') ||
    canonical.includes('fable-5') ||
    canonical.includes('mythos') ||
    canonical.includes('sonnet-5') ||
    canonical.includes('haiku-5-5')
  )
}

// Models that accept `display: 'updates'`, which returns only the notes written
// between tool calls. The preview model predates the setting.
export function modelSupportsProgressUpdates(model: string): boolean {
  return (
    modelOmitsThinkingByDefault(model) &&
    !model.includes('mythos-preview')
  )
}

export type SessionThinkingDisplay = 'summarized' | 'updates' | 'omitted'

// What a control client asked for. undefined: never asked. null: asked, then
// returned to the default handling.
let sessionThinkingDisplay: SessionThinkingDisplay | null | undefined

export function setSessionThinkingDisplay(
  value: SessionThinkingDisplay | null | undefined,
): void {
  sessionThinkingDisplay = value
}

export function getSessionThinkingDisplay():
  | SessionThinkingDisplay
  | null
  | undefined {
  return sessionThinkingDisplay
}

// Print mode with text output (or non-verbose json) never shows thinking, so
// the request asks for it to be omitted instead of streaming text nobody reads.
// Set once by the headless entrypoint; stream-json keeps the model default.
let headlessOmitsThinkingDisplay = false

export function setHeadlessOmitsThinkingDisplay(value: boolean): void {
  headlessOmitsThinkingDisplay = value
}

export function getHeadlessOmitsThinkingDisplay(): boolean {
  return headlessOmitsThinkingDisplay
}

// Sonnet 5 is adaptive-by-default: omitting `thinking` entirely still runs
// adaptive thinking (unlike Opus 4.7/4.8, where omitting means no thinking).
// To actually disable thinking on Sonnet 5 the request must send an explicit
// {type: 'disabled'} — see claude.ts, which otherwise just omits the param
// when thinking is turned off.
// @[MODEL LAUNCH]: Add new models that require an explicit thinking:{type:'disabled'}
// to turn thinking off (i.e. omitting the param still runs adaptive thinking).
export function modelRequiresExplicitThinkingDisable(model: string): boolean {
  // Opus 5.5 / Sonnet 5.5 share the 'claude-opus-5' / 'sonnet-5' prefixes but
  // reject {type:'disabled'}.
  if (modelThinkingCannotBeDisabled(model)) return false
  const canonical = getCanonicalName(model)
  return (
    canonical.includes('sonnet-5') ||
    canonical.includes('claude-opus-5') ||
    canonical.includes('claude-haiku-5-5')
  )
}

/**
 * Models whose thinking cannot be turned off at all: the Fable / Mythos family
 * and Opus 5.5 run adaptive thinking always, and an explicit {type:'disabled'}
 * is a 400 at every effort level. Sonnet 5.5 also 400s on `disabled` (catalog
 * capability `rejects_disabled_thinking`); its only off switch is
 * {type:'between_tools'}, which we do not send, so it is treated the same way.
 *
 * Distinct from modelRequiresExplicitThinkingDisable, which marks the opposite
 * problem — models (Sonnet 5, Opus 5, Haiku 5.5) where omitting the parameter still runs
 * adaptive thinking, so turning it off means stating `disabled` outright. A
 * caller that wants thinking off has to branch on both:
 *
 *   requires explicit disable -> send {type:'disabled'}
 *   cannot be disabled        -> omit, and budget for thinking anyway
 *   neither (4.8 and older)   -> omit; omitting means no thinking
 *
 * The third case is why this is not simply `!modelRequiresExplicitThinkingDisable`.
 *
 * @[MODEL LAUNCH]: add models whose thinking is always on.
 */
export function modelThinkingCannotBeDisabled(model: string): boolean {
  const canonical = getCanonicalName(model)
  if (
    canonical.includes('sonnet-4-6') ||
    canonical.includes('opus-4-6')
  ) {
    return false
  }
  const override = get3PModelCapabilityOverride(
    model,
    'rejects_disabled_thinking',
  )
  if (override !== undefined) return override
  if (activeProviderRejectsDisabledThinking(model)) return true
  return (
    canonical.includes('fable-5') ||
    canonical.includes('mythos') ||
    canonical.includes('claude-opus-5-5') ||
    canonical.includes('claude-opus-5-6') ||
    canonical.includes('claude-sonnet-5-6') ||
    canonical.includes('claude-sonnet-5-5')
  )
}

// The API rejects effort above `high` when thinking is explicitly disabled
// (upstream gh-79798). This is a property of the disabled-thinking request
// shape, not of any one model: upstream's clamp is guarded only on "thinking
// resolved to {type:'disabled'} AND effort ranks above high", with no model
// check, and it logs the downgrade rather than applying it silently.
//
// An earlier version of this scoped the rule to Opus 5, which left Sonnet 5 —
// the other model that needs an explicit {type:'disabled'} (see
// modelRequiresExplicitThinkingDisable) — sending effort:'xhigh' alongside
// disabled thinking and taking the 400. The check stays per-request because
// effort and thinking are validated independently on every call.
const EFFORT_LEVELS_REJECTING_DISABLED_THINKING = new Set(['xhigh', 'max'])

export function effortRejectedWithDisabledThinking(
  effort: string | undefined,
): boolean {
  return !!effort && EFFORT_LEVELS_REJECTING_DISABLED_THINKING.has(effort)
}

/** The highest effort level that is accepted alongside disabled thinking. */
export const MAX_EFFORT_WITH_DISABLED_THINKING = 'high' as const

export function shouldEnableThinkingByDefault(): boolean {
  if (process.env.MAX_THINKING_TOKENS) {
    return parseInt(process.env.MAX_THINKING_TOKENS, 10) > 0
  }

  const { settings } = getSettingsWithErrors()
  if (settings.alwaysThinkingEnabled === false) {
    return false
  }

  // IMPORTANT: Do not change default thinking enabled value without notifying
  // the model launch DRI and research. This can greatly affect model quality and
  // bashing.

  // Enable thinking by default unless explicitly disabled.
  return true
}
