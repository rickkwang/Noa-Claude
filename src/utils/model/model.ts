// @ts-nocheck
// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
/**
 * Wrap any codename string literal in process.env.USER_TYPE === 'ant' so Bun's
 * dead code elimination removes it from external builds.
 */
import {
  getMainLoopModelOverride,
  isPersonalSession,
} from '../../bootstrap/state.js'
import {
  getSubscriptionType,
  isClaudeAISubscriber,
  isTeamPremiumSubscriber,
} from '../auth.js'
import {
  has1mContext,
  is1mContextDisabled,
  modelSupports1M,
} from '../context.js'
import { isEnvTruthy } from '../envUtils.js'
import { getBedrockPreferredRegionPrefix } from './bedrock.js'
import {
  getDiscoveredBedrockProfiles,
  getModelStrings,
  resolveOverriddenModel,
} from './modelStrings.js'
import { formatModelPricing, getOpusCostTierForModel } from '../modelCost.js'
import {
  getSettings_DEPRECATED,
  getSettingsForSource,
} from '../settings/settings.js'
import type { PermissionMode } from '../permissions/PermissionMode.js'
import { ALL_MODEL_CONFIGS, type ModelKey } from './configs.js'
import { type APIProvider, getAPIProvider, isDirectFirstParty } from './providers.js'
import { LIGHTNING_BOLT } from '../../constants/figures.js'
import { isModelAllowed } from './modelAllowlist.js'
import { type ModelAlias, isModelAlias } from './aliases.js'
import { is1mSuffixInert, stripIneffective1mSuffix } from './native1m.js'
import { getPinnedProviderId } from '../providerProfile.js'
import { capitalize } from '../stringUtils.js'

export type ModelShortName = string
export type ModelName = string
export type ModelSetting = ModelName | ModelAlias | null

export function getSmallFastModel(): ModelName {
  return process.env.ANTHROPIC_SMALL_FAST_MODEL || getDefaultHaikuModel()
}

export function isNonCustomOpusModel(model: ModelName): boolean {
  return (
    model === getModelStrings().opus40 ||
    model === getModelStrings().opus41 ||
    model === getModelStrings().opus45 ||
    model === getModelStrings().opus46 ||
    model === getModelStrings().opus47 ||
    model === getModelStrings().opus48 ||
    model === getModelStrings().opus5 ||
    model === getModelStrings().opus55 ||
    model === getModelStrings().opus56
  )
}

/**
 * Whether ANTHROPIC_MODEL is the value an active provider profile persisted,
 * rather than one the caller exported. applyActiveProviderProfileEnv writes
 * both process.env and userSettings.env from the same profile, so a match on
 * that persisted copy identifies it.
 */
function isProviderProfileEnvModel(envModel: string | undefined): boolean {
  if (!envModel) return false
  return getSettingsForSource('userSettings')?.env?.ANTHROPIC_MODEL === envModel
}

/**
 * Helper to get the model from /model (including via /config), the --model flag, environment variable,
 * or the saved settings. The returned value can be a model alias if that's what the user specified.
 * Undefined if the user didn't configure anything, in which case we fall back to
 * the default (null).
 *
 * Priority order within this function:
 * 1. Model override during session (from /model command) - highest priority
 * 2. Model override at startup (from --model flag)
 * 3. ANTHROPIC_MODEL environment variable
 * 4. Settings (from user's saved settings)
 */
export function getUserSpecifiedModelSetting(): ModelSetting | undefined {
  let specifiedModel: ModelSetting | undefined

  const modelOverride = getMainLoopModelOverride()
  if (modelOverride !== undefined && modelOverride !== null) {
    specifiedModel = modelOverride
  } else {
    const envModel = process.env.ANTHROPIC_MODEL
    if (getPinnedProviderId() || isPersonalSession()) {
      // A pinned provider or Personal chat owns its own model selection: ignore
      // userSettings.model (which belongs to Coding / the global active provider),
      // and let a session pick in flagSettings.model outrank the profile's default ANTHROPIC_MODEL.
      const flagModel = getSettingsForSource('flagSettings')?.model
      specifiedModel = flagModel || envModel || undefined
    } else {
      const settings = getSettings_DEPRECATED() || {}
      // A provider profile writes its default model into ANTHROPIC_MODEL, which
      // would then outrank the model the user actually picked in /model on every
      // subsequent launch. That value is ours, not the operator's, so let the
      // saved choice win over it — an ANTHROPIC_MODEL the caller set themselves
      // still takes precedence.
      specifiedModel = isProviderProfileEnvModel(envModel)
        ? settings.model || envModel
        : envModel || settings.model || undefined
    }
  }

  // Ignore the user-specified model if it's not in the availableModels allowlist.
  if (specifiedModel && !isModelAllowed(specifiedModel)) {
    return undefined
  }

  return specifiedModel
}

/**
 * Get the main loop model to use for the current session.
 *
 * Model Selection Priority Order:
 * 1. Model override during session (from /model command) - highest priority
 * 2. Model override at startup (from --model flag)
 * 3. ANTHROPIC_MODEL environment variable
 * 4. Settings (from user's saved settings)
 * 5. Built-in default
 *
 * @returns The resolved model name to use
 */
export function getMainLoopModel(): ModelName {
  const model = getUserSpecifiedModelSetting()
  if (model !== undefined && model !== null) {
    return parseUserSpecifiedModel(model)
  }
  return getDefaultMainLoopModel()
}

export function getBestModel(): ModelName {
  return getDefaultOpusModel()
}

/**
 * Per-provider alias defaults, mirroring the `aliases` table in upstream's
 * baked model catalog (read out of the upstream binary; opus re-checked against a later build). A family resolves to
 * its `per_provider` entry when the current provider has one, and to `default`
 * otherwise — the same lookup upstream performs.
 *
 * Opus and Sonnet 5.6 are the first-party and cloud defaults, except Foundry
 * opus, which stays on 5.5 because Opus 5.6 needs an Anthropic-hosted
 * deployment there, and Bedrock regions without a 5.6 profile
 * (BEDROCK_REGIONAL_DEFAULTS). Every cloud haiku stays on 4.5. A tier the
 * account cannot reach falls back at interactive startup
 * (`thirdPartyDefaultFallback.ts`).
 *
 * Providers absent from a row take `default`, which is upstream's behaviour for
 * any provider key it does not list — `fable` has no cloud-provider entry at
 * all, so Bedrock/Vertex/Foundry all get Fable 5.2. `openaiCompatible` is not
 * one of upstream's provider kinds and takes `default` here; those deployments
 * resolve their model from the provider profile, where a Claude id would be
 * wrong whichever generation it named.
 *
 * The values are `ModelKey`s rather than literal ids so they still flow through
 * getModelStrings() — Bedrock inference-profile discovery and user
 * `modelOverrides` continue to apply on top.
 *
 * @[MODEL LAUNCH]: update these against the upstream catalog's `aliases` table,
 * not by reasoning about which generation "should" be available.
 */
const ALIAS_DEFAULTS = {
  opus: {
    default: 'opus56',
    // Opus 5.6 on Foundry requires Anthropic-hosted deployment. Keep the
    // default compatible with Azure-hosted deployments as well.
    perProvider: { bedrock: 'opus56', vertex: 'opus56', foundry: 'opus55' },
  },
  sonnet: {
    default: 'sonnet56',
    perProvider: {
      bedrock: 'sonnet56',
      vertex: 'sonnet56',
      foundry: 'sonnet56',
    },
  },
  haiku: {
    default: 'haiku55',
    perProvider: {
      bedrock: 'haiku45',
      vertex: 'haiku45',
      foundry: 'haiku45',
    },
  },
  fable: { default: 'fable52', perProvider: {} },
} as const satisfies Record<
  string,
  { default: ModelKey; perProvider: Partial<Record<APIProvider, ModelKey>> }
>

/** Literal fallbacks for the (unreachable) case where model strings are empty. */
const ALIAS_FALLBACK_IDS: Record<ModelKey, string> = Object.fromEntries(
  (Object.keys(ALL_MODEL_CONFIGS) as ModelKey[]).map(key => [
    key,
    ALL_MODEL_CONFIGS[key].firstParty,
  ]),
) as Record<ModelKey, string>

/**
 * Bedrock defaults outside the `us` and `global` profile groups, which have no
 * 5.6 profile yet. Applied in every mode, because `--print` runs no startup
 * access check.
 */
const BEDROCK_REGIONAL_DEFAULTS: Partial<
  Record<keyof typeof ALIAS_DEFAULTS, ModelKey>
> = { opus: 'opus55', sonnet: 'sonnet45' }

/** The older Bedrock default for this region, unless 5.6 is known to be there. */
function getBedrockRegionalDefault(
  family: keyof typeof ALIAS_DEFAULTS,
  current: ModelKey,
): ModelKey | undefined {
  const older = BEDROCK_REGIONAL_DEFAULTS[family]
  if (!older) return undefined
  const prefix = getBedrockPreferredRegionPrefix()
  if (prefix === 'us' || prefix === 'global') return undefined
  const id = ALL_MODEL_CONFIGS[current].firstParty
  if (getSettings_DEPRECATED()?.modelOverrides?.[id]) return undefined
  const listed = getDiscoveredBedrockProfiles()?.some(
    p => p.startsWith(`${prefix}.`) && p.includes(id),
  )
  return listed ? undefined : older
}

/** The catalog key an unpinned alias resolves to on the current provider. */
export function getAliasDefaultKey(
  family: keyof typeof ALIAS_DEFAULTS,
): ModelKey {
  const entry = ALIAS_DEFAULTS[family]
  if (getAPIProvider() === 'bedrock') {
    const current = (entry.perProvider as { bedrock?: ModelKey }).bedrock
    const older = current && getBedrockRegionalDefault(family, current)
    if (older) return older
  }
  return (
    (entry.perProvider as Partial<Record<APIProvider, ModelKey>>)[
      getAPIProvider()
    ] ?? entry.default
  )
}

function resolveAliasDefault(family: keyof typeof ALIAS_DEFAULTS): ModelName {
  const key = getAliasDefaultKey(family)
  return getModelStrings()[key] || ALIAS_FALLBACK_IDS[key]
}

// @[MODEL LAUNCH]: Update the default Opus model in ALIAS_DEFAULTS above.
export function getDefaultOpusModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_OPUS_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  }
  return resolveAliasDefault('opus')
}

// @[MODEL LAUNCH]: Update the default Fable model in ALIAS_DEFAULTS above.
// Fable is the top tier (above Opus) and is not anyone's default; this only
// resolves the explicit `fable` alias.
export function getDefaultFableModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_FABLE_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_FABLE_MODEL
  }
  return resolveAliasDefault('fable')
}

// @[MODEL LAUNCH]: Update the default Sonnet model in ALIAS_DEFAULTS above.
export function getDefaultSonnetModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_SONNET_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  }
  return resolveAliasDefault('sonnet')
}

// @[MODEL LAUNCH]: Update the default Haiku model in ALIAS_DEFAULTS above.
export function getDefaultHaikuModel(): ModelName {
  if (process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
  }
  return resolveAliasDefault('haiku')
}

/**
 * Get the model to use for runtime, depending on the runtime context.
 * @param params Subset of the runtime context to determine the model to use.
 * @returns The model to use
 */
export function getRuntimeMainLoopModel(params: {
  permissionMode: PermissionMode
  mainLoopModel: string
  exceeds200kTokens?: boolean
}): ModelName {
  const { permissionMode, mainLoopModel, exceeds200kTokens = false } = params

  // opusplan uses Opus in plan mode without [1m] suffix.
  if (
    getUserSpecifiedModelSetting() === 'opusplan' &&
    permissionMode === 'plan' &&
    !exceeds200kTokens
  ) {
    return getDefaultOpusModel()
  }

  // sonnetplan by default
  if (getUserSpecifiedModelSetting() === 'haiku' && permissionMode === 'plan') {
    return getDefaultSonnetModel()
  }

  return mainLoopModel
}

/**
 * A deployment that pinned only a Sonnet model has told us Opus isn't
 * provisioned there, so the Opus-by-default tiers fall back to Sonnet.
 */
function isSonnetOnlyDeployment(): boolean {
  return (
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL !== undefined &&
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL === undefined
  )
}

/**
 * Subscription plans whose built-in default is Opus: Max and Team Premium
 * unconditionally; Pro, Team and Enterprise unless the deployment is
 * Sonnet-only. Free and unclassified accounts keep Sonnet.
 */
export function isOpusDefaultSubscriber(): boolean {
  const subscriptionType = getSubscriptionType()
  if (subscriptionType === 'max' || isTeamPremiumSubscriber()) {
    return true
  }
  return (
    (subscriptionType === 'pro' ||
      subscriptionType === 'team' ||
      subscriptionType === 'enterprise') &&
    !isSonnetOnlyDeployment()
  )
}

function getDefaultOpusSetting(): ModelName {
  return getDefaultOpusModel() + (isOpus1mMergeEnabled() ? '[1m]' : '')
}

/**
 * Model named by ANTHROPIC_DEFAULT_MODEL for new sessions. `default`, `inherit`,
 * `opusplan` and `haiku` are ignored, matching upstream.
 */
function getEnvDefaultModel(): string | undefined {
  const value = process.env.ANTHROPIC_DEFAULT_MODEL?.trim()
  if (!value) return undefined
  const lower = value.toLowerCase()
  if (
    lower === 'default' ||
    lower === 'inherit' ||
    lower === 'opusplan' ||
    lower === 'haiku'
  ) {
    return undefined
  }
  return value
}

/** Whether the default model was picked or configured rather than derived from the plan. */
export function hasConfiguredDefaultModel(): boolean {
  return (getEnvDefaultModel() ?? getSavedModelPick()) !== undefined
}

function getSavedModelPick(): string | undefined {
  const pick = getSettingsForSource('userSettings')?.model
  return typeof pick === 'string' && pick && isModelAllowed(pick)
    ? pick
    : undefined
}

/**
 * Get the default main loop model setting.
 *
 * ANTHROPIC_DEFAULT_MODEL, when set, takes precedence over the built-in default.
 *
 * This handles the built-in default:
 * - Subscribers: Opus for the plans in isOpusDefaultSubscriber(), else Sonnet
 * - API keys on first party: Opus
 * - Bedrock/Vertex: Opus, unless the deployment pinned only a Sonnet model
 * - Foundry and OpenAI-compatible: Sonnet
 *
 * @returns The default model setting to use
 */
export function getDefaultMainLoopModelSetting(): ModelName | ModelAlias {
  const envDefaultModel = getEnvDefaultModel()
  if (envDefaultModel) {
    return envDefaultModel
  }

  // A model saved from /model becomes the default for new sessions; picking
  // Default clears it, which restores the built-in default.
  const savedPick = getSavedModelPick()
  if (savedPick) return savedPick

  // Ants default to defaultModel from flag config, or Opus 1M if not configured

  if (isClaudeAISubscriber()) {
    if (isOpusDefaultSubscriber()) {
      return getDefaultOpusSetting()
    }
  } else if (getAPIProvider() === 'firstParty') {
    return getDefaultOpusSetting()
  }

  const provider = getAPIProvider()
  if (
    (provider === 'bedrock' || provider === 'vertex') &&
    !isSonnetOnlyDeployment()
  ) {
    return getDefaultOpusModel()
  }

  // Note that 3P may default to an older Sonnet model
  return getDefaultSonnetModel()
}

/**
 * Synchronous operation to get the default main loop model to use
 * (bypassing any user-specified values).
 */
export function getDefaultMainLoopModel(): ModelName {
  return parseUserSpecifiedModel(getDefaultMainLoopModelSetting())
}

// @[MODEL LAUNCH]: Add a canonical name mapping for the new model below.
/**
 * Pure string-match that strips date/provider suffixes from a first-party model
 * name. Input must already be a 1P-format ID (e.g. 'claude-3-7-sonnet-20250219',
 * 'us.anthropic.claude-opus-4-6-v1:0'). Does not touch settings, so safe at
 * module top-level (see MODEL_COSTS in modelCost.ts).
 */
export function firstPartyNameToCanonical(name: ModelName | undefined): ModelShortName {
  if (!name) {
    return '' as ModelShortName
  }
  name = name.toLowerCase()
  // Special cases for Claude 4+ models to differentiate versions
  // Order matters: check more specific versions first (4-5 before 4)
  // Order matters: 'claude-opus-5' is a prefix of 'claude-opus-5-5' and '-5-6'.
  if (name.includes('claude-opus-5-6')) {
    return 'claude-opus-5-6'
  }
  if (name.includes('claude-opus-5-5')) {
    return 'claude-opus-5-5'
  }
  if (name.includes('claude-opus-5')) {
    return 'claude-opus-5'
  }
  if (name.includes('claude-opus-4-8')) {
    return 'claude-opus-4-8'
  }
  if (name.includes('claude-opus-4-7')) {
    return 'claude-opus-4-7'
  }
  if (name.includes('claude-opus-4-6')) {
    return 'claude-opus-4-6'
  }
  if (name.includes('claude-opus-4-5')) {
    return 'claude-opus-4-5'
  }
  if (name.includes('claude-opus-4-1')) {
    return 'claude-opus-4-1'
  }
  if (name.includes('claude-opus-4')) {
    return 'claude-opus-4-0'
  }
  // Order matters: 'claude-fable-5' is a prefix of 'claude-fable-5-1' / '-5-2'.
  if (name.includes('claude-fable-5-2')) {
    return 'claude-fable-5-2'
  }
  if (name.includes('claude-fable-5-1')) {
    return 'claude-fable-5-1'
  }
  if (name.includes('claude-fable-5')) {
    return 'claude-fable-5'
  }
  if (name.includes('claude-mythos-5-2')) {
    return 'claude-mythos-5-2'
  }
  if (name.includes('claude-mythos-5-1')) {
    return 'claude-mythos-5-1'
  }
  if (name.includes('claude-mythos-5')) {
    return 'claude-mythos-5'
  }
  // Order matters: 'claude-sonnet-5' is a prefix of 'claude-sonnet-5-5' and '-5-6'.
  if (name.includes('claude-sonnet-5-6')) {
    return 'claude-sonnet-5-6'
  }
  if (name.includes('claude-sonnet-5-5')) {
    return 'claude-sonnet-5-5'
  }
  if (name.includes('claude-sonnet-5')) {
    return 'claude-sonnet-5'
  }
  if (name.includes('claude-sonnet-4-6')) {
    return 'claude-sonnet-4-6'
  }
  if (name.includes('claude-sonnet-4-5')) {
    return 'claude-sonnet-4-5'
  }
  if (name.includes('claude-sonnet-4')) {
    return 'claude-sonnet-4'
  }
  if (name.includes('claude-haiku-5-5')) {
    return 'claude-haiku-5-5'
  }
  if (name.includes('claude-haiku-4-5')) {
    return 'claude-haiku-4-5'
  }
  // Claude 3.x models use a different naming scheme (claude-3-{family})
  if (name.includes('claude-3-7-sonnet')) {
    return 'claude-3-7-sonnet'
  }
  if (name.includes('claude-3-5-sonnet')) {
    return 'claude-3-5-sonnet'
  }
  if (name.includes('claude-3-5-haiku')) {
    return 'claude-3-5-haiku'
  }
  if (name.includes('claude-3-opus')) {
    return 'claude-3-opus'
  }
  if (name.includes('claude-3-sonnet')) {
    return 'claude-3-sonnet'
  }
  if (name.includes('claude-3-haiku')) {
    return 'claude-3-haiku'
  }
  const match = name.match(/(claude-(\d+-\d+-)?\w+)/)
  if (match && match[1]) {
    return match[1]
  }
  // Fall back to the original name if no pattern matches
  return name
}

/**
 * Maps a full model string to a shorter canonical version that's unified across 1P and 3P providers.
 * For example, 'claude-3-5-haiku-20241022' and 'us.anthropic.claude-3-5-haiku-20241022-v1:0'
 * would both be mapped to 'claude-3-5-haiku'.
 * @param fullModelName The full model name (e.g., 'claude-3-5-haiku-20241022')
 * @returns The short name (e.g., 'claude-3-5-haiku') if found, or the original name if no mapping exists
 */
export function getCanonicalName(fullModelName: ModelName | undefined): ModelShortName {
  if (!fullModelName) {
    return '' as ModelShortName
  }
  // Resolve overridden model IDs (e.g. Bedrock ARNs) back to canonical names.
  // resolved is always a 1P-format ID, so firstPartyNameToCanonical can handle it.
  return firstPartyNameToCanonical(resolveOverriddenModel(fullModelName))
}

// @[MODEL LAUNCH]: Update the default model description strings shown to users.
export function getClaudeAiUserDefaultModelDescription(
  fastMode = false,
): string {
  // A default that was picked or configured, not derived from the plan, is
  // described by its name alone.
  const configured = getEnvDefaultModel() ?? getSavedModelPick()
  if (configured) {
    return renderModelName(parseUserSpecifiedModel(configured))
  }
  // Upstream names the family, not the version: "Opus · Best for everyday…".
  // The versioned name belongs on the family's own row, not the Default row.
  if (isOpusDefaultSubscriber()) {
    const opusModel = getDefaultOpusModel()
    const pricing = fastMode ? getOpusPricingSuffix(true, opusModel) : ''
    if (isOpus1mMergeEnabled()) {
      return `Opus with 1M context · Best for everyday, complex tasks${pricing}`
    }
    return `Opus · Best for everyday, complex tasks${pricing}`
  }
  return `Sonnet · Efficient for routine tasks`
}

export function renderDefaultModelSetting(
  setting: ModelName | ModelAlias | undefined | null,
): string {
  if (!setting) {
    return renderModelName(getDefaultMainLoopModel())
  }
  if (setting === 'opusplan') {
    return 'Opus in plan mode, else Sonnet'
  }
  return renderModelName(parseUserSpecifiedModel(setting))
}

/**
 * Price suffix for an Opus picker row. `model` selects the fast-mode tier —
 * Opus 5 charges $10/$50 in fast mode where Opus 4.6/4.7 charged $30/$150 —
 * and defaults to whichever Opus the `opus` alias currently resolves to.
 */
export function getOpusPricingSuffix(
  fastMode: boolean,
  model: ModelName = getDefaultOpusModel(),
): string {
  if (getAPIProvider() !== 'firstParty') return ''
  // Subscribers draw from plan usage, not per-Mtok API pricing; the fast-mode
  // indicator still applies since that is a mode, not a price.
  // isClaudeAISubscriber() throws without credentials — an indeterminate answer
  // falls through to the PAYG rendering rather than breaking the picker.
  try {
    if (isClaudeAISubscriber() && !fastMode) return ''
  } catch {
    // treat as non-subscriber
  }
  const pricing = formatModelPricing(getOpusCostTierForModel(model, fastMode))
  const fastModeIndicator = fastMode ? ` (${LIGHTNING_BOLT})` : ''
  return ` ·${fastModeIndicator} ${pricing}`
}

export function isOpus1mMergeEnabled(): boolean {
  if (is1mContextDisabled() || getAPIProvider() !== 'firstParty') {
    return false
  }
  // The merge folds a paid 1M upgrade into the default Opus entry. Current
  // Opus is natively 1M, so there is nothing to fold — the merged row and the
  // `opus[1m]` pin only exist while the alias resolves to an opt-in model
  // (e.g. ANTHROPIC_DEFAULT_OPUS_MODEL pinning Opus 4.6).
  if (is1mSuffixInert(getDefaultOpusModel())) {
    return false
  }
  // These auth lookups throw when no credentials are configured at all. Fail
  // closed: an account we cannot classify does not get `opus[1m]` pinned.
  try {
    // Pro is excluded upstream: the merge exists to fold a paid 1M upgrade into
    // the default Opus entry for plans that have one. Enabling it for Pro pins
    // `opus[1m]` into settings, which then renders as "Opus … (1M context)"
    // everywhere even though current Opus is natively 1M and the suffix is a no-op.
    if (getSubscriptionType() === 'pro') {
      return false
    }
    // Fail closed when a subscriber's subscription type is unknown. The VS Code
    // config-loading subprocess can have OAuth tokens with valid scopes but no
    // subscriptionType field (stale or partial refresh). Without this guard we'd
    // append opus[1m] for a user whose entitlement we can't confirm — the API
    // then rejects it with a misleading "rate limit reached" error.
    if (isClaudeAISubscriber() && getSubscriptionType() === null) {
      return false
    }
  } catch {
    return false
  }
  return true
}

export function renderModelSetting(setting: ModelName | ModelAlias): string {
  if (setting === 'opusplan') {
    return 'Opus Plan'
  }
  // Resolve aliases (e.g. 'opus' → 'claude-opus-5-5') before rendering so the
  // logo and other display surfaces show the actual version, not just "Opus".
  return renderModelName(parseUserSpecifiedModel(setting))
}

// @[MODEL LAUNCH]: Add display name cases for the new model (base + [1m] variant if applicable).
/**
 * Returns a human-readable display name for known public models, or null
 * if the model is not recognized as a public model.
 *
 * The "(1M context)" marker only exists for opt-in models — those carrying
 * upstream's `supports_1m_suffix` without being natively 1M (Sonnet/Opus 4.6
 * and older). Suffix-inert ids are normalized first, so a legacy
 * `claude-sonnet-5-6[1m]` renders as plain "Sonnet 5.6".
 */
export function getPublicModelDisplayName(model: ModelName): string | null {
  switch (stripIneffective1mSuffix(model)) {
    case getModelStrings().fable52:
      return 'Fable 5.2'
    case getModelStrings().fable51:
      return 'Fable 5.1'
    case getModelStrings().fable5:
      return 'Fable 5'
    case getModelStrings().opus56:
      return 'Opus 5.6'
    case getModelStrings().opus55:
      return 'Opus 5.5'
    case getModelStrings().opus5:
      return 'Opus 5'
    case getModelStrings().opus48:
      return 'Opus 4.8'
    case getModelStrings().opus47:
      return 'Opus 4.7'
    case getModelStrings().opus46:
      return 'Opus 4.6'
    case getModelStrings().opus46 + '[1m]':
      return 'Opus 4.6 (1M context)'
    case getModelStrings().opus45:
      return 'Opus 4.5'
    case getModelStrings().opus45 + '[1m]':
      return 'Opus 4.5 (1M context)'
    case getModelStrings().opus41:
      return 'Opus 4.1'
    case getModelStrings().opus41 + '[1m]':
      return 'Opus 4.1 (1M context)'
    case getModelStrings().opus40:
      return 'Opus 4'
    case getModelStrings().opus40 + '[1m]':
      return 'Opus 4 (1M context)'
    case getModelStrings().sonnet56:
      return 'Sonnet 5.6'
    case getModelStrings().sonnet55:
      return 'Sonnet 5.5'
    case getModelStrings().sonnet5:
      return 'Sonnet 5'
    case getModelStrings().sonnet46 + '[1m]':
      return 'Sonnet 4.6 (1M context)'
    case getModelStrings().sonnet46:
      return 'Sonnet 4.6'
    case getModelStrings().sonnet45 + '[1m]':
      return 'Sonnet 4.5 (1M context)'
    case getModelStrings().sonnet45:
      return 'Sonnet 4.5'
    case getModelStrings().sonnet40:
      return 'Sonnet 4'
    case getModelStrings().sonnet40 + '[1m]':
      return 'Sonnet 4 (1M context)'
    case getModelStrings().sonnet37:
      return 'Sonnet 3.7'
    case getModelStrings().sonnet35:
      return 'Sonnet 3.5'
    case getModelStrings().haiku55:
      return 'Haiku 5.5'
    case getModelStrings().haiku45:
      return 'Haiku 4.5'
    case getModelStrings().haiku45 + '[1m]':
      return 'Haiku 4.5 (1M context)'
    case getModelStrings().haiku35:
      return 'Haiku 3.5'
    default:
      return null
  }
}

export function renderModelName(model: ModelName): string {
  const publicName = getPublicModelDisplayName(model)
  if (publicName) {
    return publicName
  }
  return model
}

/**
 * Returns a safe author name for public display (e.g., in git commit trailers).
 * Returns "Claude {ModelName}" for publicly known models, or "Claude ({model})"
 * for unknown/internal models so the exact model name is preserved.
 *
 * @param model The full model name
 * @returns "Claude {ModelName}" for public models, or "Claude ({model})" for non-public models
 */
export function getPublicModelName(model: ModelName): string {
  const publicName = getPublicModelDisplayName(model)
  if (publicName) {
    return `Claude ${publicName}`
  }
  return `Claude (${model})`
}

/**
 * Returns a full model name for use in this session, possibly after resolving
 * a model alias.
 *
 * This function intentionally does not support version numbers to align with
 * the model switcher.
 *
 * Supports [1m] suffix on any model alias (e.g., haiku[1m], sonnet[1m]) to enable
 * 1M context window without requiring each variant to be in MODEL_ALIASES.
 *
 * @param modelInput The model alias or name provided by the user.
 */
export function parseUserSpecifiedModel(
  modelInput: ModelName | ModelAlias | undefined | null,
): ModelName {
  // Every resolution path funnels through here, so this is the single point
  // where an inert `[1m]` is normalized away (upstream's `vz` inside `Bt`):
  // `sonnet[1m]` resolves to bare `claude-sonnet-5-6`, while an opt-in target
  // like `claude-sonnet-4-6[1m]` keeps its suffix.
  return stripIneffective1mSuffix(parseUserSpecifiedModelInner(modelInput))
}

function parseUserSpecifiedModelInner(
  modelInput: ModelName | ModelAlias | undefined | null,
): ModelName {
  if (typeof modelInput !== 'string') {
    return getDefaultSonnetModel()
  }
  const modelInputTrimmed = modelInput.trim()
  if (!modelInputTrimmed) {
    return getDefaultSonnetModel()
  }
  const normalizedModel = modelInputTrimmed.toLowerCase()

  const has1mTag = has1mContext(normalizedModel)
  // Strip the suffix even when 1M is disabled, so `opus[1m]` still resolves
  // as the `opus` alias instead of being sent as a literal model id.
  const modelString = normalizedModel.replace(/\[1m]$/i, '').trim()

  if (isModelAlias(modelString)) {
    switch (modelString) {
      case 'opusplan':
        return getDefaultSonnetModel() + (has1mTag ? '[1m]' : '') // Sonnet is default, Opus in plan mode
      case 'sonnet':
        return getDefaultSonnetModel() + (has1mTag ? '[1m]' : '')
      case 'haiku':
        return getDefaultHaikuModel() + (has1mTag ? '[1m]' : '')
      case 'opus':
        return getDefaultOpusModel() + (has1mTag ? '[1m]' : '')
      case 'fable':
        return getDefaultFableModel() + (has1mTag ? '[1m]' : '')
      case 'best':
        return getBestModel()
      default:
    }
  }

  // Opus 4/4.1 are no longer available on the first-party API (same as
  // Claude.ai) — silently remap to the current Opus default. The 'opus'
  // alias already resolves to 4.6, so the only users on these explicit
  // strings pinned them in settings/env/--model/SDK before 4.5 launched.
  // 3P providers may not yet have 4.6 capacity, so pass through unchanged.
  if (
    isDirectFirstParty() &&
    isLegacyOpusFirstParty(modelString) &&
    isLegacyModelRemapEnabled()
  ) {
    return getDefaultOpusModel() + (has1mTag ? '[1m]' : '')
  }


  // Preserve original case for custom model names (e.g., Azure Foundry deployment IDs)
  // Only strip [1m] suffix if present, maintaining case of the base model
  if (has1mTag) {
    return modelInputTrimmed.replace(/\[1m\]$/i, '').trim() + '[1m]'
  }
  return modelInputTrimmed
}

/**
 * Resolves a skill's `model:` frontmatter against the current model, carrying
 * the `[1m]` suffix over when the target family is an opt-in 1M model.
 *
 * A skill author writing `model: opus` means "use opus-class reasoning" — not
 * "downgrade to 200K". If the user is on opus[1m] at 230K tokens and invokes a
 * skill with `model: opus`, passing the bare alias through drops the effective
 * context window from 1M to 200K, which trips autocompact at 23% apparent usage
 * and surfaces "Context limit reached" even though nothing overflowed.
 *
 * We only carry [1m] when the target's suffix actually does something (opt-in
 * models like Sonnet/Opus 4.6). A natively-1M target gains nothing from the
 * suffix, and a target without any 1M variant (haiku) still downgrades — the
 * autocompact that follows is correct. Skills that already specify [1m] are
 * left untouched.
 */
export function resolveSkillModelOverride(
  skillModel: string,
  currentModel: string,
): string {
  if (has1mContext(skillModel) || !has1mContext(currentModel)) {
    return skillModel
  }
  // modelSupports1M matches on canonical IDs ('claude-opus-4-6', 'claude-sonnet-4');
  // a bare 'opus' alias falls through getCanonicalName unmatched. Resolve first.
  const resolved = parseUserSpecifiedModel(skillModel)
  if (modelSupports1M(resolved) && !is1mSuffixInert(resolved)) {
    return skillModel + '[1m]'
  }
  return skillModel
}

const LEGACY_OPUS_FIRSTPARTY = [
  'claude-opus-4-20250514',
  'claude-opus-4-1-20250805',
  'claude-opus-4-0',
  'claude-opus-4-1',
]

function isLegacyOpusFirstParty(model: string): boolean {
  return LEGACY_OPUS_FIRSTPARTY.includes(model)
}

/**
 * Opt-out for the legacy Opus 4.0/4.1 → current Opus remap.
 */
export function isLegacyModelRemapEnabled(): boolean {
  return !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP)
}

export function modelDisplayString(model: ModelSetting): string {
  if (model === null) {
    if (isClaudeAISubscriber()) {
      return `Default (${getClaudeAiUserDefaultModelDescription()})`
    }
    return `Default (${getDefaultMainLoopModel()})`
  }
  const resolvedModel = parseUserSpecifiedModel(model)
  return model === resolvedModel ? resolvedModel : `${model} (${resolvedModel})`
}

// @[MODEL LAUNCH]: Add a marketing name mapping for the new model below.
export function getMarketingNameForModel(modelId: string | undefined): string | undefined {
  if (!modelId) {
    return undefined
  }
  if (getAPIProvider() === 'foundry') {
    // deployment ID is user-defined in Foundry, so it may have no relation to the actual model
    return undefined
  }

  // Marketing names never carry a context marker — upstream looks the name up
  // on the suffix-stripped id (`Im(Wn(...))`), so `opus[1m]` and `opus` name
  // the same model. The "(1M context)" phrasing lives in the display-name
  // path, gated on opt-in models only.
  const canonical = getCanonicalName(modelId.replace(/\[1m\]/gi, ''))

  if (canonical.includes('claude-fable-5-2')) {
    return 'Fable 5.2'
  }
  if (canonical.includes('claude-fable-5-1')) {
    return 'Fable 5.1'
  }
  if (canonical.includes('claude-fable-5')) {
    return 'Fable 5'
  }
  if (canonical.includes('claude-opus-5-6')) {
    return 'Opus 5.6'
  }
  if (canonical.includes('claude-opus-5-5')) {
    return 'Opus 5.5'
  }
  if (canonical.includes('claude-opus-5')) {
    return 'Opus 5'
  }
  if (canonical.includes('claude-opus-4-8')) {
    return 'Opus 4.8'
  }
  if (canonical.includes('claude-opus-4-7')) {
    return 'Opus 4.7'
  }
  if (canonical.includes('claude-opus-4-6')) {
    return 'Opus 4.6'
  }
  if (canonical.includes('claude-opus-4-5')) {
    return 'Opus 4.5'
  }
  if (canonical.includes('claude-opus-4-1')) {
    return 'Opus 4.1'
  }
  if (canonical.includes('claude-opus-4')) {
    return 'Opus 4'
  }
  if (canonical.includes('claude-sonnet-5-6')) {
    return 'Sonnet 5.6'
  }
  if (canonical.includes('claude-sonnet-5-5')) {
    return 'Sonnet 5.5'
  }
  if (canonical.includes('claude-sonnet-5')) {
    return 'Sonnet 5'
  }
  if (canonical.includes('claude-sonnet-4-6')) {
    return 'Sonnet 4.6'
  }
  if (canonical.includes('claude-sonnet-4-5')) {
    return 'Sonnet 4.5'
  }
  if (canonical.includes('claude-sonnet-4')) {
    return 'Sonnet 4'
  }
  if (canonical.includes('claude-3-7-sonnet')) {
    return 'Claude 3.7 Sonnet'
  }
  if (canonical.includes('claude-3-5-sonnet')) {
    return 'Claude 3.5 Sonnet'
  }
  if (canonical.includes('claude-haiku-5-5')) {
    return 'Haiku 5.5'
  }
  if (canonical.includes('claude-haiku-4-5')) {
    return 'Haiku 4.5'
  }
  if (canonical.includes('claude-3-5-haiku')) {
    return 'Claude 3.5 Haiku'
  }

  return undefined
}

export function normalizeModelStringForAPI(model: string): string {
  return model.replace(/\[(1|2)m\]/gi, '')
}

/**
 * Whether two model strings name the same model, across a `[1m]` suffix,
 * provider prefixes and ids, and a dated vs undated id. Dates only decide
 * when both sides carry one. A model this build doesn't know must match by
 * its whole id: getCanonicalName's generic fallback would equate any two
 * `claude-<word>-…` names.
 */
export function isSameModel(a: string, b: string): boolean {
  const known = new Set(
    Object.values(ALL_MODEL_CONFIGS).map(c => getCanonicalName(c.firstParty)),
  )
  const parse = (model: string) => {
    const id = normalizeModelStringForAPI(model).toLowerCase()
    const name = getCanonicalName(id)
    return known.has(name)
      ? { name, date: id.match(/-(\d{8})(?:\b|$)/)?.[1] }
      : { name: id, date: undefined }
  }
  const x = parse(a)
  const y = parse(b)
  return (
    x.name === y.name &&
    (x.date === undefined || y.date === undefined || x.date === y.date)
  )
}
