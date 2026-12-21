// @ts-nocheck
import { feature } from 'bun:bundle'
import memoize from 'lodash-es/memoize.js'
import { getIsNonInteractiveSession, getSdkBetas } from '../bootstrap/state.js'
import {
  BEDROCK_EXTRA_PARAMS_HEADERS,
  CLAUDE_CODE_20250219_BETA_HEADER,
  CONTEXT_1M_BETA_HEADER,
  CONTEXT_MANAGEMENT_BETA_HEADER,
  INTERLEAVED_THINKING_BETA_HEADER,
  PROMPT_CACHING_SCOPE_BETA_HEADER,
  REDACT_THINKING_BETA_HEADER,
  THINKING_DISPLAY_UPDATES_BETA_HEADER,
  THINKING_TOKEN_COUNT_BETA_HEADER,
  STRUCTURED_OUTPUTS_BETA_HEADER,
  SUMMARIZE_CONNECTOR_TEXT_BETA_HEADER,
  THINKING_BINDING_CONTROLS_BETA_HEADER,
  TOOL_SEARCH_BETA_HEADER_1P,
  TOOL_SEARCH_BETA_HEADER_3P,
  WEB_SEARCH_BETA_HEADER,
} from '../constants/betas.js'
import { modelSupportsProgressUpdates } from './thinking.js'
import { OAUTH_BETA_HEADER } from '../constants/oauth.js'
import { isClaudeAISubscriber } from './auth.js'
import { has1mContext } from './context.js'
import { isEnvDefinedFalsy, isEnvTruthy } from './envUtils.js'
import { safeParseJSON } from './json.js'
import { getCanonicalName, parseUserSpecifiedModel } from './model/model.js'
import { get3PModelCapabilityOverride } from './model/modelSupportOverrides.js'
import {
  getAPIProvider,
  isDirectFirstParty,
  isThirdPartyAnthropicCompatibleProvider,
} from './model/providers.js'
import { getInitialSettings } from './settings/settings.js'

/**
 * SDK-provided betas that are allowed for API key users.
 * Only betas in this list can be passed via SDK options.
 */
const ALLOWED_SDK_BETAS = [CONTEXT_1M_BETA_HEADER]

/**
 * Filter betas to only include those in the allowlist.
 * Returns allowed and disallowed betas separately.
 */
function partitionBetasByAllowlist(betas: string[]): {
  allowed: string[]
  disallowed: string[]
} {
  const allowed: string[] = []
  const disallowed: string[] = []
  for (const beta of betas) {
    if (ALLOWED_SDK_BETAS.includes(beta)) {
      allowed.push(beta)
    } else {
      disallowed.push(beta)
    }
  }
  return { allowed, disallowed }
}

/**
 * Filter SDK betas to only include allowed ones.
 * Warns about disallowed betas and subscriber restrictions.
 * Returns undefined if no valid betas remain or if user is a subscriber.
 */
export function filterAllowedSdkBetas(
  sdkBetas: string[] | undefined,
): string[] | undefined {
  if (!sdkBetas || sdkBetas.length === 0) {
    return undefined
  }

  if (isClaudeAISubscriber()) {
    // biome-ignore lint/suspicious/noConsole: intentional warning
    console.warn(
      'Warning: Custom betas are only available for API key users. Ignoring provided betas.',
    )
    return undefined
  }

  const { allowed, disallowed } = partitionBetasByAllowlist(sdkBetas)
  for (const beta of disallowed) {
    // biome-ignore lint/suspicious/noConsole: intentional warning
    console.warn(
      `Warning: Beta header '${beta}' is not allowed. Only the following betas are supported: ${ALLOWED_SDK_BETAS.join(', ')}`,
    )
  }
  return allowed.length > 0 ? allowed : undefined
}

// Generally, foundry supports all 1P features;
// however out of an abundance of caution, we do not enable any which are behind an experiment

export function modelSupportsISP(model: string): boolean {
  const supported3P = get3PModelCapabilityOverride(
    model,
    'interleaved_thinking',
  )
  if (supported3P !== undefined) {
    return supported3P
  }
  const canonical = getCanonicalName(model)
  // Foundry supports interleaved thinking for all models
  if (getAPIProvider() === 'foundry') {
    return true
  }
  if (isDirectFirstParty()) {
    return !canonical.includes('claude-3-')
  }
  // Custom ANTHROPIC_BASE_URL follows effort handling: default off, explicit
  // SUPPORTED_CAPABILITIES override above to opt in.
  if (isThirdPartyAnthropicCompatibleProvider()) {
    return false
  }
  return (
    canonical.includes('claude-opus-4') ||
    canonical.includes('claude-opus-5') ||
    canonical.includes('claude-sonnet-4') ||
    canonical.includes('claude-sonnet-5')
  )
}

/** Web search on Vertex is served for Claude 4.0+ models only. */
export function vertexModelSupportsWebSearch(model: string): boolean {
  const canonical = getCanonicalName(model)
  return (
    canonical.includes('claude-opus-4') ||
    canonical.includes('claude-opus-5') ||
    canonical.includes('claude-sonnet-4') ||
    canonical.includes('claude-sonnet-5') ||
    canonical.includes('claude-haiku-4') ||
    canonical.includes('claude-fable-5')
  )
}

// Context management is supported on Claude 4+ models
export function modelSupportsContextManagement(model: string): boolean {
  const supported3P = get3PModelCapabilityOverride(model, 'context_management')
  if (supported3P !== undefined) {
    return supported3P
  }
  const canonical = getCanonicalName(model)
  if (getAPIProvider() === 'foundry') {
    return true
  }
  if (isDirectFirstParty()) {
    return !canonical.includes('claude-3-')
  }
  // Custom ANTHROPIC_BASE_URL follows effort handling: default off, explicit
  // SUPPORTED_CAPABILITIES override above to opt in.
  if (isThirdPartyAnthropicCompatibleProvider()) {
    return false
  }
  return (
    canonical.includes('claude-opus-4') ||
    canonical.includes('claude-opus-5') ||
    canonical.includes('claude-sonnet-4') ||
    canonical.includes('claude-sonnet-5') ||
    canonical.includes('claude-haiku-4')
  )
}

/**
 * Fable 5.1 / Mythos 5.1 / Opus 5.5 / Sonnet 5.5 removed forced tool use: `tool_choice` of type `any`
 * or `tool` returns a 400 ("tool_choice: type \"tool\" and \"any\" are not
 * supported for this model."), on count_tokens and Batches too. `auto` and
 * `none` are unaffected.
 *
 * Callers that forced a tool purely to get structured output must fall back to
 * `auto` plus an instruction naming the tool (see permissionExplainer), or to
 * structured outputs.
 *
 * @[MODEL LAUNCH]: add models that reject forced tool use here.
 */
export function modelRejectsForcedToolChoice(model: string): boolean {
  const canonical = getCanonicalName(model)
  return (
    canonical.includes('claude-fable-5-1') ||
    canonical.includes('claude-fable-5-2') ||
    canonical.includes('claude-mythos-5-1') ||
    canonical.includes('claude-mythos-5-2') ||
    canonical.includes('claude-opus-5-5') ||
    canonical.includes('claude-opus-5-6') ||
    canonical.includes('claude-sonnet-5-6') ||
    canonical.includes('claude-sonnet-5-5')
  )
}

/**
 * Fable 5.1 / Opus 5.5 / Sonnet 5.5 / Haiku 5.5 enforce "preserved thinking": a thinking block's
 * signature records the conversation prefix that produced it (top-level
 * `system`, the `tools` set, and every earlier message), so editing an earlier
 * turn invalidates every later block. Partial compaction keeps a verbatim
 * tail after a summary, so an enforced account would take a 400 on the first
 * request after one. Size-based microcompact is skipped for these models.
 *
 * We degrade instead of failing: send the controls beta and ask the API to
 * drop the mismatched blocks (see claude.ts). Enforcement is on by default
 * only for accounts created on/after 2026-08-31, but setting the field opts
 * every request in, which is what makes the behaviour uniform.
 *
 * Mythos 5.1 is absent on purpose: it does not run the history-editing check,
 * so it gets no controls. Mythos 5.2 does run it (for every account, like
 * Fable 5.2), so it is listed.
 *
 * @[MODEL LAUNCH]: add models that bind thinking blocks to the prefix here.
 */
export function modelEnforcesThinkingPrefixBinding(model: string): boolean {
  const canonical = getCanonicalName(model)
  return (
    canonical.includes('claude-fable-5-1') ||
    canonical.includes('claude-fable-5-2') ||
    canonical.includes('claude-mythos-5-2') ||
    canonical.includes('claude-opus-5-5') ||
    canonical.includes('claude-opus-5-6') ||
    canonical.includes('claude-sonnet-5-6') ||
    canonical.includes('claude-sonnet-5-5') ||
    canonical.includes('claude-haiku-5-5')
  )
}

/** Models whose structured output can end without matching its schema. */
export function modelCanReturnSchemaEnforcementFailure(model: string): boolean {
  // Resolve aliases (`opus`, `opusplan`, …) first: the query loop passes the
  // user setting, which may still be an alias rather than a full model id.
  const canonical = getCanonicalName(parseUserSpecifiedModel(model))
  return (
    canonical === 'claude-opus-5-6' || canonical === 'claude-sonnet-5-6'
  )
}

/**
 * Whether a main-loop request to this model can end with
 * `schema_enforcement_failed`. The API only reports it for an output format or
 * a strict tool. Noa sends no strict tools (`strictToolsEnabled` in api.ts is
 * off) and the main loop sets no format, so CLAUDE_CODE_EXTRA_BODY is the only
 * source; extend this when either of those changes.
 */
export function requestCanEndWithSchemaFailure(model: string): boolean {
  const raw = process.env.CLAUDE_CODE_EXTRA_BODY
  if (!raw || !modelCanReturnSchemaEnforcementFailure(model)) return false
  const body = safeParseJSON(raw, false) as {
    output_config?: { format?: unknown }
    output_format?: unknown
    tools?: unknown
  } | null
  return Boolean(
    body?.output_config?.format ||
      body?.output_format ||
      (Array.isArray(body?.tools) && body.tools.some(t => t?.strict === true)),
  )
}

/**
 * Whether this request may send `thinking.block_binding`. The controls ship on
 * the Claude API (and Claude Platform on AWS) at launch; Bedrock and Vertex
 * reject the header until the per-model rollout reaches them, and Foundry does
 * not offer it at all — so this is narrower than
 * shouldIncludeFirstPartyOnlyBetas(), which includes Foundry.
 */
export function shouldSendThinkingBindingControls(model: string): boolean {
  return (
    modelEnforcesThinkingPrefixBinding(model) &&
    isDirectFirstParty() &&
    !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS)
  )
}

/**
 * Models whose Bedrock / Vertex deployments accept the per-tool
 * `eager_input_streaming` field, from upstream's catalog. Bedrock
 * only takes it on its newer serving stack; older deployments 400 on it.
 *
 * @[MODEL LAUNCH]: mirror the new model's catalog `eager_input_streaming`.
 */
const EAGER_INPUT_STREAMING_VERTEX = new Set([
  'claude-3-5-haiku',
  'claude-sonnet-4',
  'claude-sonnet-4-5',
  'claude-sonnet-4-6',
  'claude-sonnet-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5-6',
  'claude-opus-4-5',
  'claude-opus-4-6',
  'claude-opus-4-7',
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-opus-5-5',
  'claude-opus-5-6',
  'claude-fable-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
])
const EAGER_INPUT_STREAMING_BEDROCK = new Set([
  'claude-sonnet-4-6',
  'claude-sonnet-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5-6',
  'claude-opus-4-7',
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-opus-5-5',
  'claude-opus-5-6',
  'claude-fable-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
])

// Mirrors upstream's Bedrock own-host check (sor()/ownHost in the 2.1.309 build):
// an https URL on the AWS Bedrock runtime host for a real region is the default
// endpoint, not a proxy, so it keeps the catalog's eager_input_streaming answer.
function isDefaultBedrockRuntimeEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl)
    return (
      url.protocol === 'https:' &&
      /^(?:vpce-[a-z0-9-]+\.)?bedrock(?:-runtime)?\.[a-z]{2,4}(?:-[a-z]{2,5})?-[a-z]+-\d+\.(?:vpce\.)?amazonaws\.com$/.test(
        url.hostname.replace(/\.$/, ''),
      )
    )
  } catch {
    return false
  }
}

/**
 * Whether Bedrock / Vertex should get `eager_input_streaming` on tools for
 * this model. A custom ANTHROPIC_{BEDROCK,VERTEX}_BASE_URL may be a proxy that
 * rejects the field, so it opts out, as upstream does. First party is decided
 * separately in api.ts.
 */
export function cloudProviderSupportsEagerInputStreaming(
  model: string,
): boolean {
  const canonical = getCanonicalName(model)
  const provider = getAPIProvider()
  if (provider === 'vertex') {
    return (
      !process.env.ANTHROPIC_VERTEX_BASE_URL &&
      EAGER_INPUT_STREAMING_VERTEX.has(canonical)
    )
  }
  if (provider === 'bedrock') {
    const baseUrl = process.env.ANTHROPIC_BEDROCK_BASE_URL
    return (
      (!baseUrl || isDefaultBedrockRuntimeEndpoint(baseUrl)) &&
      EAGER_INPUT_STREAMING_BEDROCK.has(canonical)
    )
  }
  return false
}

// @[MODEL LAUNCH]: Add the new model ID to this list if it supports structured outputs.
export function modelSupportsStructuredOutputs(model: string): boolean {
  const supported3P = get3PModelCapabilityOverride(model, 'structured_outputs')
  if (supported3P !== undefined) {
    return supported3P
  }
  const canonical = getCanonicalName(model)
  const provider = getAPIProvider()
  // Structured outputs are only assumed on direct firstParty and Foundry. Custom
  // ANTHROPIC_BASE_URL follows effort handling and must opt in explicitly.
  if (!isDirectFirstParty() && provider !== 'foundry') {
    return false
  }
  return (
    canonical.includes('claude-sonnet-4-6') ||
    canonical.includes('claude-sonnet-4-5') ||
    canonical.includes('claude-sonnet-5') ||
    canonical.includes('claude-opus-4-1') ||
    canonical.includes('claude-opus-4-5') ||
    canonical.includes('claude-opus-4-6') ||
    canonical.includes('claude-opus-4-7') ||
    canonical.includes('claude-opus-4-8') ||
    canonical.includes('claude-opus-5') ||
    canonical.includes('claude-fable-5') ||
    canonical.includes('mythos') ||
    canonical.includes('claude-haiku-4-5') ||
    canonical.includes('claude-haiku-5-5')
  )
}

// @[MODEL LAUNCH]: auto mode is allow-by-default — only add a model here if it
// does NOT support auto mode (specifically PI probes).
/**
 * Mirrors upstream's model gate: a denylist of the models released before
 * Opus 4.6, so newer families are supported by default without a code change
 * on every launch. Upstream also drops non-5.5 Haiku on cloud providers and
 * custom base URLs, which this list already covers (Haiku 4.5 is on it).
 * Auto mode's separate settings and circuit-breaker gates still apply.
 */
export function modelSupportsAutoMode(model: string): boolean {
  if (feature('AUTO_MODE')) {
    const m = getCanonicalName(model)
    // Denylist: models known not to support auto mode. Everything else passes.
    if (
      m.includes('claude-3-') ||
      m === 'claude-opus-4-0' ||
      m === 'claude-opus-4-1' ||
      m === 'claude-opus-4-5' ||
      m === 'claude-sonnet-4-0' ||
      m === 'claude-sonnet-4-5' ||
      m === 'claude-haiku-4-5'
    ) {
      return false
    }
    return true
  }
  return false
}

/**
 * Get the correct tool search beta header for the current API provider.
 * - Claude API / Foundry: advanced-tool-use-2025-11-20
 * - Vertex AI / Bedrock: tool-search-tool-2025-10-19
 */
export function getToolSearchBetaHeader(): string {
  const provider = getAPIProvider()
  if (provider === 'vertex' || provider === 'bedrock') {
    return TOOL_SEARCH_BETA_HEADER_3P
  }
  return TOOL_SEARCH_BETA_HEADER_1P
}

/**
 * Check if experimental betas should be included.
 * These are betas that are only available on firstParty provider
 * and may not be supported by proxies or other providers.
 */
export function shouldIncludeFirstPartyOnlyBetas(): boolean {
  // isDirectFirstParty (not getAPIProvider alone): a custom ANTHROPIC_BASE_URL
  // also reports 'firstParty' but is a proxy/third-party endpoint that may reject
  // these experimental headers — the very case the docstring warns about.
  return (
    (isDirectFirstParty() || getAPIProvider() === 'foundry') &&
    !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS)
  )
}

/**
 * Global-scope prompt caching is firstParty only. Foundry is excluded because
 * GrowthBook never bucketed Foundry users into the rollout experiment — the
 * treatment data is firstParty-only.
 */
export function shouldUseGlobalCacheScope(): boolean {
  // Direct first-party only — a custom ANTHROPIC_BASE_URL (proxy/kimi/minimax)
  // reports 'firstParty' but isn't in the rollout and may not accept the global
  // cache scope field.
  return (
    isDirectFirstParty() &&
    !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS)
  )
}

export function modelSupportsClaudeCodeBeta(model: string): boolean {
  const supported3P = get3PModelCapabilityOverride(model, 'claude_code_beta')
  if (supported3P !== undefined) {
    return supported3P
  }
  // Same 3P posture as effort: a custom ANTHROPIC_BASE_URL may be an Anthropic
  // proxy or a non-Claude model shim, so do not send Claude Code protocol betas
  // unless the pinned model explicitly opts in via SUPPORTED_CAPABILITIES.
  return !isThirdPartyAnthropicCompatibleProvider()
}

export const getAllModelBetas = memoize((model: string): string[] => {
  const betaHeaders = []
  const canonical = getCanonicalName(model)
  const isHaiku = canonical.includes('haiku')
  const provider = getAPIProvider()
  const includeFirstPartyOnlyBetas = shouldIncludeFirstPartyOnlyBetas()

  if (!isHaiku && modelSupportsClaudeCodeBeta(model)) {
    betaHeaders.push(CLAUDE_CODE_20250219_BETA_HEADER)
  }
  if (isClaudeAISubscriber()) {
    betaHeaders.push(OAUTH_BETA_HEADER)
  }
  if (has1mContext(model)) {
    betaHeaders.push(CONTEXT_1M_BETA_HEADER)
  }
  if (
    !isEnvTruthy(process.env.DISABLE_INTERLEAVED_THINKING) &&
    modelSupportsISP(model)
  ) {
    betaHeaders.push(INTERLEAVED_THINKING_BETA_HEADER)
  }

  // Preserved thinking: lets claude.ts set prefix_mismatch_behavior so an
  // edited transcript (compaction, snipping) degrades to dropped thinking
  // blocks instead of a 400. Also turns on `input_transformations` reporting.
  if (shouldSendThinkingBindingControls(model)) {
    betaHeaders.push(THINKING_BINDING_CONTROLS_BETA_HEADER)
  }

  // Interactive sessions only show reasoning in the transcript view, so they
  // don't ask for it unless showThinkingSummaries is set. Models with progress
  // updates still return those notes; older ones return nothing readable.
  // SDK and print mode keep summaries because callers may read thinking text.
  if (
    includeFirstPartyOnlyBetas &&
    modelSupportsISP(model) &&
    !getIsNonInteractiveSession()
  ) {
    // Without this a long thinking block streams no sign of progress.
    if (isDirectFirstParty()) betaHeaders.push(THINKING_TOKEN_COUNT_BETA_HEADER)
    if (getInitialSettings().showThinkingSummaries !== true) {
      betaHeaders.push(
        isDirectFirstParty() && modelSupportsProgressUpdates(model)
          ? THINKING_DISPLAY_UPDATES_BETA_HEADER
          : REDACT_THINKING_BETA_HEADER,
      )
    }
  }

  // POC: server-side connector-text summarization (anti-distillation). The
  // API buffers assistant text between tool calls, summarizes it, and returns
  // the summary with a signature so the original can be restored on subsequent
  // turns — same mechanism as thinking blocks. Ant-only while we measure
  // TTFT/TTLT/capacity; betas already flow to tengu_api_success for splitting.
  // Backend independently requires Capability.ANTHROPIC_INTERNAL_RESEARCH.
  //
  // USE_CONNECTOR_TEXT_SUMMARIZATION is tri-state: =1 forces on (opt-in even
  // if GB is off), =0 forces off (opt-out of a GB rollout you were bucketed
  // into), unset defers to GB.

  // Add context management beta for tool clearing (ant opt-in) or thinking preservation
  const antOptedIntoToolClearing =
    false

  const contextManagementOverride = get3PModelCapabilityOverride(
    model,
    'context_management',
  )
  const thinkingPreservationEnabled = modelSupportsContextManagement(model)

  if (
    (shouldIncludeFirstPartyOnlyBetas() &&
      (antOptedIntoToolClearing || thinkingPreservationEnabled)) ||
    contextManagementOverride === true
  ) {
    betaHeaders.push(CONTEXT_MANAGEMENT_BETA_HEADER)
  }
  // Add strict tool use beta if experiment is enabled.
  // Gate on includeFirstPartyOnlyBetas: CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS
  // already strips schema.strict from tool bodies at api.ts's choke point, but
  // this header was escaping that kill switch. Proxy gateways that look like
  // firstParty but forward to Vertex reject this header with 400.
  // github.com/deshaw/anthropic-issues/issues/5
  const strictToolsEnabled =
    false
  if (
    includeFirstPartyOnlyBetas &&
    modelSupportsStructuredOutputs(model) &&
    strictToolsEnabled
  ) {
    betaHeaders.push(STRUCTURED_OUTPUTS_BETA_HEADER)
  }

  // Add web search beta for Vertex Claude 4.0+ models only
  if (provider === 'vertex' && vertexModelSupportsWebSearch(model)) {
    betaHeaders.push(WEB_SEARCH_BETA_HEADER)
  }
  // Foundry only ships models that already support Web Search
  if (provider === 'foundry') {
    betaHeaders.push(WEB_SEARCH_BETA_HEADER)
  }

  // Same gate as the scope field itself: Foundry and custom base URLs ignore
  // the header, so sending it there only adds noise.
  if (shouldUseGlobalCacheScope()) {
    betaHeaders.push(PROMPT_CACHING_SCOPE_BETA_HEADER)
  }

  // If ANTHROPIC_BETAS is set, split it by commas and add to betaHeaders.
  // This is an explicit user opt-in, so honor it regardless of model.
  if (process.env.ANTHROPIC_BETAS) {
    betaHeaders.push(
      ...process.env.ANTHROPIC_BETAS.split(',')
        .map(_ => _.trim())
        .filter(Boolean),
    )
  }
  return betaHeaders
})

export const getModelBetas = memoize((model: string): string[] => {
  const modelBetas = getAllModelBetas(model)
  if (getAPIProvider() === 'bedrock') {
    return modelBetas.filter(b => !BEDROCK_EXTRA_PARAMS_HEADERS.has(b))
  }
  return modelBetas
})

export const getBedrockExtraBodyParamsBetas = memoize(
  (model: string): string[] => {
    const modelBetas = getAllModelBetas(model)
    return modelBetas.filter(b => BEDROCK_EXTRA_PARAMS_HEADERS.has(b))
  },
)

/**
 * Merge SDK-provided betas with auto-detected model betas.
 * SDK betas are read from global state (set via setSdkBetas in main.tsx).
 * The betas are pre-filtered by filterAllowedSdkBetas which handles
 * subscriber checks and allowlist validation with warnings.
 *
 * @param options.isAgenticQuery - When true, ensures the beta headers needed
 *   for agentic queries are present. For non-Haiku models these are already
 *   included by getAllModelBetas(); for Haiku they're excluded since
 *   non-agentic calls (compaction, classifiers, token estimation) don't need them.
 */
export function getMergedBetas(
  model: string,
  options?: { isAgenticQuery?: boolean },
): string[] {
  const baseBetas = [...getModelBetas(model)]

  // Agentic queries need claude-code and cli-internal beta headers only when the
  // provider/model supports Claude Code's protocol. For non-Haiku supported
  // models these are already in baseBetas; for Haiku they're excluded by
  // getAllModelBetas() since non-agentic Haiku calls don't need them.
  if (options?.isAgenticQuery && modelSupportsClaudeCodeBeta(model)) {
    if (!baseBetas.includes(CLAUDE_CODE_20250219_BETA_HEADER)) {
      baseBetas.push(CLAUDE_CODE_20250219_BETA_HEADER)
    }
  }

  const sdkBetas = getSdkBetas()

  if (!sdkBetas || sdkBetas.length === 0) {
    return baseBetas
  }

  // Merge SDK betas without duplicates (already filtered by filterAllowedSdkBetas)
  return [...baseBetas, ...sdkBetas.filter(b => !baseBetas.includes(b))]
}

export function clearBetasCaches(): void {
  getAllModelBetas.cache?.clear?.()
  getModelBetas.cache?.clear?.()
  getBedrockExtraBodyParamsBetas.cache?.clear?.()
}
