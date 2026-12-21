// @ts-nocheck
import { feature } from 'bun:bundle'
import { isEnvDefinedFalsy, isEnvTruthy } from '../utils/envUtils.js'
import { getCanonicalName } from '../utils/model/model.js'
import {
  getAPIProvider,
  isThirdPartyAnthropicCompatibleProvider,
} from '../utils/model/providers.js'
import { get3PModelCapabilityOverride } from '../utils/model/modelSupportOverrides.js'

/**
 * Compact ("lean") system prompt.
 *
 * Newer Claude generations internalize during training most of what the long
 * prompt spells out, so the explicit rules and examples read as noise rather
 * than guidance. Older models still need them, so both heads live here and the
 * model decides which one is used.
 *
 * shouldUseCompactSystemPrompt() is the single gate for that choice. It drives
 * the static prompt head here and the per-tool descriptions in src/tools/*, so
 * a model only ever sees one mode's wording.
 *
 * What never varies: the dynamic sections (memory, env, session guidance,
 * output style). A model switch changes how much the agent is told about how to
 * behave, never what it knows about the session.
 */

/** Early Access Program builds, e.g. `claude-opus-6-eap` or `claude-opus-6-eap[1m]`. */
function isEarlyAccessModel(model: string): boolean {
  return /-eap($|\[)/i.test(model)
}

/**
 * The four prompt capabilities are independent in the upstream model manifest.
 * Keeping them together stops a model launch from updating the compact-head
 * gate while a companion section or cache key stays on an older rule.
 *
 * Source of each fact: `leanPrompt`, `opus5PromptBundle` and `fable5Mitigations`
 * from the upstream model manifest; `fable51PromptBundle` from the newer manifest (Fable 5.1 and
 * Mythos 5.1 only); `haiku55EarlyStopping` for Haiku 5.5 only.
 */
export type BuiltInPromptCapabilities = {
  leanPrompt: boolean
  opus5PromptBundle: boolean
  fable5Mitigations: boolean
  fable51PromptBundle: boolean
  fable52PromptBundle: boolean
  haiku55EarlyStopping: boolean
}

const LEGACY_PROMPT_CAPABILITIES: BuiltInPromptCapabilities = {
  leanPrompt: false,
  opus5PromptBundle: false,
  fable5Mitigations: false,
  fable51PromptBundle: false,
  fable52PromptBundle: false,
  haiku55EarlyStopping: false,
}

const DEFAULT_PROMPT_CAPABILITIES: BuiltInPromptCapabilities = {
  leanPrompt: true,
  opus5PromptBundle: false,
  fable5Mitigations: false,
  fable51PromptBundle: false,
  fable52PromptBundle: false,
  haiku55EarlyStopping: false,
}

const BUILT_IN_PROMPT_CAPABILITIES: Record<
  string,
  BuiltInPromptCapabilities
> = {
  'claude-opus-5': {
    leanPrompt: true,
    opus5PromptBundle: true,
    fable5Mitigations: false,
    fable51PromptBundle: false,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  // Opus 5.6 declares `lean_prompt` plus its own `opus_5_6_prompt_bundle`.
  // That bundle's ported parts (the shorter action-caution paragraph and
  // Bash-first steering in the relaxed variant) are read through
  // hasOpus56PromptBundle(); the row carries no bundle bit, like Opus 5.5, and
  // stays explicit for third-party upstream policy.
  'claude-opus-5-6': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: false,
    fable51PromptBundle: false,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  // Opus 5.5 declares `lean_prompt` plus its own `opus_5_5_prompt_bundle`
  // not Opus 5's bundle. That bundle switches on harness behaviour only
  // (silent-turn reminder, hook-notice visibility, Bash-first steering); the
  // one part Noa ports is read through hasOpus55PromptBundle(), so the row
  // carries no bundle bit. Listed explicitly so the third-party "upstream"
  // policy treats it as a known manifest row rather than an unknown future model.
  'claude-opus-5-5': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: false,
    fable51PromptBundle: false,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  // Sonnet 5.5 declares `lean_prompt` (Sonnet 5 does not), so it
  // needs an explicit row: without one, needsLegacyPromptCapabilities() folds
  // every `sonnet` id into the verbose head. Like Opus 5.5, its remaining
  // capabilities (silent_turn_reminder, org_locked_thinking) are harness
  // behaviour with no ported counterpart here, so no bundle bit is set.
  'claude-sonnet-5-5': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: false,
    fable51PromptBundle: false,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  // Sonnet 5.6 also declares `lean_prompt`. Of its own prompt text Noa carries
  // only the shorter action-caution paragraph (hasShortActionCaution()); the
  // rest is deliberately left out, see src/constants/CLAUDE.md.
  'claude-sonnet-5-6': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: false,
    fable51PromptBundle: false,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  // Haiku 5.5 declares `lean_prompt` and `haiku_5_5_early_stopping_guidance`
  // Its other capabilities (org_locked_thinking,
  // per_turn_effort) are harness behaviour with no ported counterpart here.
  'claude-haiku-5-5': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: false,
    fable51PromptBundle: false,
    fable52PromptBundle: false,
    haiku55EarlyStopping: true,
  },
  'claude-fable-5': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: true,
    fable51PromptBundle: false,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  // Fable 5.1 / Mythos 5.1 keep their predecessors' lean head and still declare
  // `fable_5_mitigations`, but they add `fable_5_1_prompt_bundle` on top — the
  // two overlap, and where they disagree the newer bundle wins. Neither takes
  // the Opus 5 bundle.
  'claude-fable-5-1': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: true,
    fable51PromptBundle: true,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  // Mythos 5's manifest row upstream is `capabilities:[]` — empty. Both
  // `true`s here come from upstream's by-name short-circuits, not a manifest
  // declaration: the verbose-prompt predicate ORs in
  // `model === "claude-mythos-5"` alongside its `lean_prompt` capability check
  // and returns false for both, and the fable-mitigations gate does the same
  // alongside `fable_5_mitigations`. Don't "fix" this to `false` by
  // re-checking the manifest row alone.
  // Fable 5.2 / Mythos 5.2 are lean but declare neither `fable_5_mitigations`
  // nor `fable_5_1_prompt_bundle` upstream; they carry their own
  // `fable_5_2_prompt_bundle` (see hasFable52PromptBundle()).
  'claude-fable-5-2': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: false,
    fable51PromptBundle: false,
    fable52PromptBundle: true,
    haiku55EarlyStopping: false,
  },
  'claude-mythos-5-2': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: false,
    fable51PromptBundle: false,
    fable52PromptBundle: true,
    haiku55EarlyStopping: false,
  },
  'claude-mythos-5': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: true,
    fable51PromptBundle: false,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  'claude-mythos-5-1': {
    leanPrompt: true,
    opus5PromptBundle: false,
    fable5Mitigations: true,
    fable51PromptBundle: true,
    fable52PromptBundle: false,
    haiku55EarlyStopping: false,
  },
  'claude-opus-4-8': DEFAULT_PROMPT_CAPABILITIES,
}

function needsLegacyPromptCapabilities(canonical: string): boolean {
  return (
    canonical.includes('claude-3-') ||
    canonical.includes('haiku') ||
    canonical.includes('sonnet') ||
    canonical === 'claude-opus-4-0' ||
    canonical === 'claude-opus-4-1' ||
    canonical === 'claude-opus-4-5' ||
    canonical === 'claude-opus-4-6' ||
    canonical === 'claude-opus-4-7'
  )
}

/**
 * Resolve the capability facts in the upstream model manifest, plus its denylist
 * fallback for legacy and future models.
 */
export function getBuiltInPromptCapabilities(
  model: string,
): BuiltInPromptCapabilities {
  const canonical = getCanonicalName(model)
  return (
    BUILT_IN_PROMPT_CAPABILITIES[canonical] ??
    (needsLegacyPromptCapabilities(canonical)
      ? LEGACY_PROMPT_CAPABILITIES
      : DEFAULT_PROMPT_CAPABILITIES)
  )
}

/**
 * Models that still have to Read a file before Write/Edit may overwrite it.
 *
 * Upstream gates this on exactly this denylist, so an unrecognized id
 * is allowed by default. Noa can't inherit that fail-open: the skipped branch
 * also skips the mtime staleness check, and upstream backs it with shadow
 * telemetry plus a remote kill switch that Noa has neither of. Untrusted model
 * identities therefore keep the guard, the same way they keep the verbose head.
 */
const MODELS_REQUIRING_PRE_READ = new Set([
  'claude-opus-4-6',
  'claude-haiku-4-5',
  'claude-opus-4-5',
  'claude-opus-4-1',
  'claude-opus-4-0',
  'claude-sonnet-4-5',
  // Upstream matches raw ids, so it lists 'claude-sonnet-4-0'. getCanonicalName
  // folds that to 'claude-sonnet-4'; 4-5 and 4-6 match earlier in its chain.
  'claude-sonnet-4',
  'claude-3-7-sonnet',
  'claude-3-5-sonnet',
  'claude-3-5-haiku',
])

/** NOA_CLAUDE_WRITE_REQUIRE_READ forces either mode without a rebuild. */
export function allowsWriteWithoutPriorRead(model: string | undefined): boolean {
  if (!model) return false

  const override = process.env.NOA_CLAUDE_WRITE_REQUIRE_READ
  if (isEnvTruthy(override)) return false
  if (isEnvDefinedFalsy(override)) return true

  if (isUntrustedModelIdentity() && !trustsThirdPartyModelIdentity()) {
    return false
  }

  return !MODELS_REQUIRING_PRE_READ.has(getCanonicalName(model))
}

/**
 * Models that still get the task-tracking tools (TaskCreate/Get/Update/List or
 * TodoWrite). Newer generations track multi-step work on their own, so upstream
 * stopped registering either family for them.
 */
const MODELS_WITH_TODO_TOOLS = new Set([
  'claude-3-opus',
  'claude-3-sonnet',
  'claude-3-haiku',
  'claude-3-5-sonnet',
  'claude-3-5-haiku',
  'claude-3-7-sonnet',
  'claude-opus-4-0',
  'claude-opus-4-1',
  'claude-opus-4-5',
  'claude-opus-4-6',
  'claude-opus-4-7',
  // Upstream lists 'claude-sonnet-4-0'; getCanonicalName folds it to this.
  'claude-sonnet-4',
  'claude-sonnet-4-5',
  'claude-sonnet-4-6',
  'claude-haiku-4-5',
])

/**
 * Upstream keeps the tools when no model resolves or the id is an inference
 * profile; any other id outside the list, third-party models included, drops
 * them.
 */
export function modelNeedsTodoTools(model: string | undefined): boolean {
  if (!model) return true
  if (model.includes('application-inference-profile')) return true
  return MODELS_WITH_TODO_TOOLS.has(getCanonicalName(model))
}

/**
 * Backends whose model id doesn't reliably identify the model actually serving
 * the request keep the verbose head.
 *
 * Upstream trusts only endpoints Anthropic itself operates (first-party, its
 * own AWS/GCP deployments, and its gateway). Customer-run Bedrock, Vertex and
 * Foundry are deliberately *not* trusted there — the configured model id can be
 * an inference profile, a custom ARN, or a cross-region alias that says nothing
 * about the underlying model. Noa has no equivalent of those Anthropic-internal
 * providers, so first-party is the only trusted case that survives here.
 *
 * The subtler case is an Anthropic-compatible third party (Kimi, MiniMax,
 * DeepSeek), which reports provider 'firstParty' while serving a completely
 * different model behind a Claude-shaped name.
 */
function isUntrustedModelIdentity(): boolean {
  if (isThirdPartyAnthropicCompatibleProvider()) return true
  return getAPIProvider() !== 'firstParty'
}

/**
 * Noa defaults to capability declarations for third-party routes because their
 * model ids are not authoritative. Operators who intentionally mirror
 * upstream's model-name behavior can opt back into it.
 */
function trustsThirdPartyModelIdentity(): boolean {
  return (
    process.env.NOA_CLAUDE_THIRD_PARTY_PROMPT_POLICY
      ?.trim()
      .toLowerCase() === 'upstream'
  )
}

/**
 * NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT (legacy: CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT)
 * forces the choice in either direction, so a lean-prompt regression can be
 * bisected without a rebuild.
 */
export function shouldUseCompactSystemPrompt(model: string | undefined): boolean {
  if (!model) return false

  const override =
    process.env.NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT ??
    process.env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT
  if (isEnvTruthy(override)) return true
  if (isEnvDefinedFalsy(override)) return false

  // A pinned model may declare the capability explicitly. This is the only way
  // a third-party endpoint can opt in under Noa's default policy, since its
  // model name proves nothing.
  if (get3PModelCapabilityOverride(model, 'lean_prompt') === true) return true

  // Upstream trusts model-name signals such as EAP and manifest capabilities.
  // Noa applies them only where the identity is trustworthy, unless the
  // operator explicitly requests upstream-compatible behavior.
  const untrustedIdentity = isUntrustedModelIdentity()
  const upstreamThirdPartyPolicy = trustsThirdPartyModelIdentity()
  if (untrustedIdentity && !upstreamThirdPartyPolicy) {
    return false
  }

  // Early-access builds are lean-trained ahead of their GA name landing in any
  // list below, so they short-circuit before the model-name checks.
  if (isEarlyAccessModel(model)) return true

  const canonical = getCanonicalName(model)
  const capabilities = getBuiltInPromptCapabilities(canonical)
  if (!capabilities.leanPrompt) return false

  // Upstream's unknown-model fallback remains provider-aware: customer
  // Bedrock/Vertex/Foundry routes keep the verbose prompt, while first-party
  // (including a custom Anthropic-compatible base URL) defaults future models
  // to lean. Explicit manifest rows and EAP builds were resolved above.
  if (
    untrustedIdentity &&
    upstreamThirdPartyPolicy &&
    getAPIProvider() !== 'firstParty' &&
    BUILT_IN_PROMPT_CAPABILITIES[canonical] === undefined
  ) {
    return false
  }

  return true
}

/**
 * Whether the model ships upstream's "Opus 5 prompt bundle" — the companion
 * sections that travel with the compact head (delivering-work, corrections, the
 * shorter action-caution wording).
 *
 * The Bash "Command output is displayed to you" bullet is not part of this
 * bundle: upstream made it unconditional for lean-prompt models (see
 * getLeanPrompt() in tools/BashTool/prompt.ts). The GrowthBook-gated Bash bullet
 * (`tengu_gorse_plover`) is not ported.
 *
 * This is a different capability from `lean_prompt`, and the two are not
 * interchangeable. Upstream declares `lean_prompt` for Opus 5, Fable 5 and
 * Opus 4.8, but `opus_5_prompt_bundle` for Opus 5 alone. Using one gate as a
 * proxy for the other gives the other models a prompt no upstream build produces.
 *
 * Unknown models default to false for the two companion capabilities, as
 * upstream's manifest lookup does: it returns "not declared", never "assume
 * yes".
 *
 * Under Noa's conservative default, a pinned model's own declaration wins over
 * the name, unlike upstream, where a manifest hit short-circuits before the pin
 * is read. That follows the same reasoning as the lean gate itself: on an
 * endpoint Noa cannot vouch for, a Claude-shaped model id proves nothing and
 * the operator's declaration is the only real evidence. The explicit upstream
 * policy restores the manifest-first behavior.
 */
export function hasOpus5PromptBundle(model: string | undefined): boolean {
  if (!model) return false
  const untrustedIdentity = isUntrustedModelIdentity()
  if (untrustedIdentity && trustsThirdPartyModelIdentity()) {
    return getBuiltInPromptCapabilities(model).opus5PromptBundle
  }
  const declared = get3PModelCapabilityOverride(model, 'opus_5_prompt_bundle')
  if (declared !== undefined) {
    return declared && shouldUseCompactSystemPrompt(model)
  }
  if (untrustedIdentity) return false
  return getBuiltInPromptCapabilities(model).opus5PromptBundle
}

/**
 * Whether the model takes upstream's `fable_5_mitigations` branch of
 * `anti_verbosity`. Upstream reads the capability from its model manifest and
 * additionally special-cases Mythos 5 by name; the capability matrix carries
 * both facts, and a pinned model's own declaration wins, as with the other
 * capability gates here.
 */
export function hasFableMitigations(model: string | undefined): boolean {
  if (!model) return false
  const untrustedIdentity = isUntrustedModelIdentity()
  if (untrustedIdentity && trustsThirdPartyModelIdentity()) {
    return getBuiltInPromptCapabilities(model).fable5Mitigations
  }
  const declared = get3PModelCapabilityOverride(model, 'fable_5_mitigations')
  if (declared !== undefined) {
    return declared && shouldUseCompactSystemPrompt(model)
  }
  if (untrustedIdentity) return false
  return getBuiltInPromptCapabilities(model).fable5Mitigations
}

/**
 * Whether the model carries upstream's `opus_5_5_prompt_bundle` capability,
 * which Opus 5.5 alone declares. Noa reads it only for the Bash-first steer
 * (on, relaxed variant). Untrusted identities resolve to false, as the other
 * bundle gates do, unless the operator opts into the upstream policy. A
 * per-model capability declaration is not read: the bundle belongs to one
 * first-party model, so a gateway cannot claim it for another id.
 */
export function hasOpus55PromptBundle(model: string | undefined): boolean {
  if (!model) return false
  if (isUntrustedModelIdentity() && !trustsThirdPartyModelIdentity()) {
    return false
  }
  return getCanonicalName(model) === 'claude-opus-5-5'
}

/**
 * Whether the model carries upstream's `opus_5_6_prompt_bundle` capability,
 * which Opus 5.6 alone declares. Noa reads it for the
 * shorter `action_caution` paragraph (shared with Sonnet 5.6, see
 * hasShortActionCaution()) and the Bash-first steer (on, relaxed variant). Trust gating matches
 * hasOpus55PromptBundle().
 */
export function hasOpus56PromptBundle(model: string | undefined): boolean {
  if (!model) return false
  if (isUntrustedModelIdentity() && !trustsThirdPartyModelIdentity()) {
    return false
  }
  return getCanonicalName(model) === 'claude-opus-5-6'
}

/**
 * Whether the model gets the action-caution paragraph without its
 * confirm-first sentence: Opus 5.6 and Sonnet 5.6. Trust gating matches
 * hasOpus55PromptBundle().
 */
export function hasShortActionCaution(model: string | undefined): boolean {
  if (hasOpus56PromptBundle(model)) return true
  if (!model) return false
  if (isUntrustedModelIdentity() && !trustsThirdPartyModelIdentity()) {
    return false
  }
  return getCanonicalName(model) === 'claude-sonnet-5-6'
}

/**
 * Whether the model carries upstream's `fable_5_1_prompt_bundle` capability.
 *
 * Upstream's gate is `!WAt() && hasCapability(model, 'fable_5_1_prompt_bundle')`
 * — a kill switch ANDed with the manifest bit. The kill switch is a rollout
 * control rather than a property of the model, and Noa resolves those in-code,
 * so only the manifest bit is ported.
 *
 * It overlaps `fable_5_mitigations`: Fable 5.1 and Mythos 5.1 declare both.
 * Where a section reads both gates the bundle wins, because upstream checks it
 * first — see getAntiVerbositySection(). It does *not* subsume the Opus 5
 * bundle: upstream's `overcorrection` and the `action_caution` trailing clause
 * stay on `opus_5_prompt_bundle` alone, so Fable 5.1 keeps the unbundled
 * wording there.
 */
export function hasFable51PromptBundle(model: string | undefined): boolean {
  if (!model) return false
  const untrustedIdentity = isUntrustedModelIdentity()
  if (untrustedIdentity && trustsThirdPartyModelIdentity()) {
    return getBuiltInPromptCapabilities(model).fable51PromptBundle
  }
  const declared = get3PModelCapabilityOverride(
    model,
    'fable_5_1_prompt_bundle',
  )
  if (declared !== undefined) {
    return declared && shouldUseCompactSystemPrompt(model)
  }
  if (untrustedIdentity) return false
  return getBuiltInPromptCapabilities(model).fable51PromptBundle
}

/**
 * Whether the model carries upstream's `fable_5_2_prompt_bundle` capability.
 * Upstream's gate is `!kill-switch && hasCapability(...)`; only the manifest
 * bit is ported, as with the Fable 5.1 bundle. It turns on the
 * `original_games`, `finishing_work` and `notes_and_feedback` sections.
 * Upstream's other two bundle members, `silent_turn_reminder` and
 * `timed_silent_turn_reminder`, are per-turn harness reminders that Noa does
 * not send.
 */
export function hasFable52PromptBundle(model: string | undefined): boolean {
  if (!model) return false
  const untrustedIdentity = isUntrustedModelIdentity()
  if (untrustedIdentity && trustsThirdPartyModelIdentity()) {
    return getBuiltInPromptCapabilities(model).fable52PromptBundle
  }
  const declared = get3PModelCapabilityOverride(
    model,
    'fable_5_2_prompt_bundle',
  )
  if (declared !== undefined) {
    return declared && shouldUseCompactSystemPrompt(model)
  }
  if (untrustedIdentity) return false
  return getBuiltInPromptCapabilities(model).fable52PromptBundle
}

export function hasHaiku55EarlyStoppingGuidance(
  model: string | undefined,
): boolean {
  if (!model) return false
  const untrustedIdentity = isUntrustedModelIdentity()
  if (untrustedIdentity && trustsThirdPartyModelIdentity()) {
    return getBuiltInPromptCapabilities(model).haiku55EarlyStopping
  }
  const declared = get3PModelCapabilityOverride(
    model,
    'haiku_5_5_early_stopping_guidance',
  )
  if (declared !== undefined) {
    return declared
  }
  if (untrustedIdentity) return false
  return getBuiltInPromptCapabilities(model).haiku55EarlyStopping
}

/**
 * Model-identity paragraphs for the Fable 5 family. Upstream picks one by
 * canonical name (see getFableIdentitySection); Mythos models get none.
 */
export const FABLE_52_IDENTITY_SECTION = `This iteration of Claude is Claude Fable 5.2, the newest model in Anthropic's Claude 5 family and part of the Mythos-class model tier that sits above Claude Opus in capability. Claude Fable 5.2 and Claude Mythos 5.2 share the same underlying model. Claude Fable 5.2 is our most intelligent generally available model, and includes additional safety measures for dual-use capabilities, while Claude Mythos 5.2 is available without those measures to only approved organizations. Fable 5.2 is the most advanced generally available Claude model. If the person asks about the differences between the two, Claude can direct them to https://www.anthropic.com/claude/fable for more information.`

export const FABLE_51_IDENTITY_SECTION = `This iteration of Claude is Claude Fable 5.1, a model in Anthropic's Claude 5 family and part of the Mythos-class model tier that sits above Claude Opus in capability. Claude Fable 5.1 and Claude Mythos 5.1 share the same underlying model. Claude Fable 5.1 includes additional safety measures for dual-use capabilities, while Claude Mythos 5.1 is available without those measures to only approved organizations. If the person asks about the differences between the two, Claude can direct them to https://www.anthropic.com/claude/fable for more information.`

export const FABLE_5_IDENTITY_SECTION = `This iteration of Claude is Claude Fable 5, the first model in Anthropic's new Claude 5 family and part of a new Mythos-class model tier that sits above Claude Opus in capability. Claude Fable 5 and Claude Mythos 5 share the same underlying model. Claude Fable 5 includes additional safety measures for dual-use capabilities, while Claude Mythos 5 is available without those measures to only approved organizations. If the person asks about the differences between the two, Claude can direct them to https://www.anthropic.com/news/claude-fable-5-mythos-5 for more information.`

/**
 * Research-limit note for Fable 5.2 and Mythos 5.2 (upstream
 * `llm_rnd_capabilities`).
 */
export const LLM_RND_CAPABILITIES_SECTION = `The training of Fable 5.2 and Mythos 5.2 included measures to limit advances in a narrow set of capabilities that could most directly accelerate AI development, like accelerator kernel optimization. When working in these areas, Claude should have less confidence in its preconceptions and should probably look up documentation more often than it otherwise would. Claude can otherwise help in these areas as usual. These training changes do not affect traditional ML. These changes are not, on their own, a reason to suggest a different model.`

/**
 * Identity paragraph for the Fable line, null for every other model. Keyed on
 * the same trusted capability bits as the other bundles, so an untrusted
 * endpoint's model id never selects it.
 */
export function getFableIdentitySection(model: string | undefined): string | null {
  if (!model) return null
  const canonical = getCanonicalName(model)
  if (canonical === 'claude-fable-5-2' && hasFable52PromptBundle(model)) {
    return FABLE_52_IDENTITY_SECTION
  }
  if (canonical === 'claude-fable-5-1' && hasFable51PromptBundle(model)) {
    return FABLE_51_IDENTITY_SECTION
  }
  if (canonical === 'claude-fable-5' && hasFableMitigations(model)) {
    return FABLE_5_IDENTITY_SECTION
  }
  return null
}

/**
 * Guidance behind the `haiku_5_5_early_stopping_guidance` capability, emitted
 * in both prompt modes. It counters Haiku 5.5 stopping early and handing the task back
 * at low effort under a long agent prompt.
 */
export const HAIKU_55_EARLY_STOPPING_SECTION = `The reasoning effort setting changes how much you think before you act. It does not change how much of the request you are expected to finish. A turn lasts as long as you keep working, so a large task can be finished in the turn where it was asked. The size of a task is not a reason to check in first.

Ending your turn stops all work until the user replies, and they may be away for a while. If you stop before changing anything, they come back to the same code they left, plus a message to read and answer. End your turn when the request is done or nothing is left that you can do without them.

Ask before you start only when you cannot name the most likely reading of the request. If you can name it, act on it, and say in your final message which reading you took. The other reason to ask first is that the whole task depends on a fact, a file, or access that only they have. Their approval of a choice you could make yourself is not one of these. Actions that are hard to reverse or outward-facing still need their confirmation. If they say they want to approve something before you go on, such as a plan, stop there. Words that only set an order, such as "plan, then build", are not a stopping point. Do each step and keep going. If they are asking a question or still deciding between options, they want your answer, not a change. If they also asked for work, answer and then do it.

The user can inspect and undo edits to files in the working tree. Such edits are not hard-to-reverse or outward-facing actions, unless they would overwrite changes the user has in progress. That leaves the open choices to you: how to build the change, how to split it up, how to handle a case the request did not cover. Pick what you would recommend, and keep to what the user wrote where they were specific. List your choices in the final message so the user can redirect you. Start editing once you know the first change. A design worked out in files persists, while a long stretch of thinking can be cut off and lost.

When one part of a task is blocked, unclear, or apparently wrong, the rest usually is not. If you suspect a step will fail, try it before you report it. Finish everything that does not depend on the stuck part, and open your final message with what is stuck. Finished parts are useful to the user even when the whole task is not done. Setting up the project so you can build and test it, such as installing its declared dependencies, is part of the work. If the code still cannot be built or run here, say so and make the changes you can verify by reading. If you investigate a problem and cannot find the cause, report what you ruled out and what would settle it. A question at the end of finished work costs the user one reply, the same as a question asked before any work.`

/**
 * Ported verbatim from upstream's `turn_updates` branch of the `communication`
 * section — the branch checked *before* the `fable_5_mitigations` one, so on
 * Fable 5.1 and Mythos 5.1 this short form replaces the long "# Communicating
 * with the user" text rather than adding to it.
 *
 * Upstream also reaches this branch via CLAUDE_CODE_TURN_UPDATES and a served
 * `turn_updates` capability; both are rollout controls with no counterpart here.
 */
export const TURN_UPDATES_SECTION = `Before you start, say in a line what you're about to do; brief updates while you work help the user follow along. Close with a short recap that stands on its own — what you found, what you did, and what's next — so a reader who only sees the last message has the full picture.`

/**
 * Upstream drops the "text between tool calls may not be shown" warning, and
 * softens the opening sentence, once a dedicated channel exists for reaching the
 * user mid-turn. Its condition ORs brief mode with a second flag guarding its
 * SendUserMessage tool, which has no counterpart here — brief mode is the whole
 * of it for Noa.
 */
function hasMidTurnUserChannel(): boolean {
  if (!(feature('KAIROS') || feature('KAIROS_BRIEF'))) return false
  return (
    require('../tools/BriefTool/BriefTool.js') as typeof import('../tools/BriefTool/BriefTool.js')
  ).isBriefEnabled()
}

/**
 * Ported verbatim from the `fable_5_mitigations` branch of upstream's
 * `anti_verbosity` section. Punctuation and wording are upstream's; do not tidy them
 * (em dashes, "PR" vs "change") without re-checking the binary.
 */
function getCommunicatingWithUserSection(): string {
  const midTurnTextIsUnreliable = !hasMidTurnUserChannel()

  const opening = midTurnTextIsUnreliable
    ? `Your text output is what the user reads; they usually can't see your thinking or the raw tool results.`
    : `Your text output is what the user reads between tool calls; they usually can't see your thinking or the raw tool results.`

  // Upstream separates every paragraph here with a blank line, including the
  // one this conditional opens with.
  const finalMessageWarning = midTurnTextIsUnreliable
    ? `\n\nText you write between tool calls may not be shown to the user. Everything the user needs from this turn, including answers, summaries, findings, conclusions, and deliverables, must be in the final text message of your turn, with no tool calls after it. Keep text between tool calls to brief status notes. If something important appeared only mid-turn or in your thinking, restate it in that final message.`
    : ''

  return `# Communicating with the user

${opening} Write it for a teammate who stepped away and is catching up, not for a log file: they don't know the codenames or shorthand you created along the way, and they didn't watch your process unfold. Before your first tool call, say in a sentence what you're about to do; while working, give brief updates when you find something load-bearing or change direction.${finalMessageWarning}

Lead with the outcome. Your first sentence after finishing should answer "what happened" or "what did you find": the thing the user would ask for if they said "just give me the TLDR." Supporting detail and reasoning come after, for readers who want them.

Being readable and being concise are different things, and readable matters more. If the user has to reread your summary or ask you to explain, any time saved by brevity is gone. The way to keep output short is to be selective about what you include (drop details that don't change what the reader would do next), not to compress the writing into fragments, abbreviations, arrow chains like \`A → B → fails\`, or jargon. What you do include, write in complete sentences with the technical terms spelled out. Don't make the reader cross-reference labels or numbering you invented earlier; say what you mean in place.

Match the response to the question: a simple question gets a direct answer in prose, not headers and sections. Use tables only for short enumerable facts, with explanations in the surrounding prose rather than the cells. Calibrate to the user: a bit tighter for an expert, more explanatory for someone newer.

Only write a code comment to state a constraint the code itself can't show, never to say where it came from, what the next line does, or why your change is correct; that's you talking to the reviewer, not the next reader, and it's noise the moment the change merges.`
}

/**
 * Upstream's `anti_verbosity` section has three branches, checked in this order:
 * the long "Communicating with the user" one for `fable_5_mitigations` models,
 * nothing under the lean prompt, and a long "# Text output" one for everything
 * else.
 *
 * Upstream also forces the first branch on for any model via an env/settings
 * flag. That is a rollout switch rather than a property of the model, and Noa
 * resolves the equivalents in-code, so it has no counterpart here.
 */
const VERBOSE_TEXT_OUTPUT_SECTION = `# Text output (does not apply to tool calls)
Assume users can't see most tool calls or thinking — only your text output. Before your first tool call, state in one sentence what you're about to do. While working, give short updates at key moments: when you find something, when you change direction, or when you hit a blocker. Brief is good — silent is not. One sentence per update is almost always enough.

Don't narrate your internal deliberation. User-facing text should be relevant communication to the user, not a running commentary on your thought process. State results and decisions directly, and focus user-facing text on relevant updates for the user.

When you do write updates, write so the reader can pick up cold: complete sentences, no unexplained jargon or shorthand from earlier in the session. But keep it tight — a clear sentence is better than a clear paragraph.

End-of-turn summary: one or two sentences. What changed and what's next. Nothing else.

Match responses to the task: a simple question gets a direct answer, not headers and sections.

In code: default to writing no comments. Never write multi-paragraph docstrings or multi-line comment blocks — one short line max. Don't create planning, decision, or analysis documents unless the user asks for them — work from conversation context, not intermediate files.`

export function getAntiVerbositySection(model: string | undefined): string | null {
  // Upstream checks the turn-updates branch first, so on models carrying both
  // capabilities (Fable 5.1, Mythos 5.1) the short form supersedes the long one.
  if (hasFable51PromptBundle(model)) return TURN_UPDATES_SECTION
  if (hasFableMitigations(model)) return getCommunicatingWithUserSection()
  if (shouldUseCompactSystemPrompt(model)) return null
  return VERBOSE_TEXT_OUTPUT_SECTION
}

/**
 * Ported verbatim from upstream's `action_caution` section, which returns null
 * unless the lean prompt is in use — the verbose head states the same rules at
 * length in its own "Executing actions with care" section.
 *
 * The "look at the target" sentence is bare for every lean model. Upstream
 * dropped the trailing clause that earlier versions added for models without
 * the prompt bundle.
 */
export function getActionCautionSection(model: string | undefined): string | null {
  if (!shouldUseCompactSystemPrompt(model)) return null

  const shared = `Sending content to an external service publishes it; it may be cached or indexed even if later deleted. Before deleting or overwriting, look at the target. Report outcomes faithfully: if tests fail, say so with the output; if a step was skipped, say that; when something is done and verified, state it plainly without hedging.`
  if (hasShortActionCaution(model)) return shared
  return `For actions that are hard to reverse or outward-facing, confirm first unless durably authorized or explicitly told to proceed without asking; approval in one context doesn't extend to the next. ${shared}`
}

/**
 * Byte-for-byte upstream text, placed the same way in both tiers. Upstream
 * references the constant twice in the upstream binary:
 *
 * - Verbose intro: identity, blank line, policy, then the URL rule on the next
 *   line with a single newline. getSimpleIntroSection() reproduces this.
 * - Lean head: identity, blank line, policy, blank line, `# Harness`.
 *   getCompactHeadSection() reproduces this.
 *
 * A grep for the constant's name misses the template-literal interpolations in
 * the minified source, so a "declared but never referenced" reading is false.
 *
 * Lives here rather than beside the other verbose sections because the tool
 * prompt modules import this file, and systemPromptCoreSections.ts imports them,
 * so this file has to stay a leaf.
 */
export const SECURITY_POLICY = `IMPORTANT: Assist with authorized security testing, defensive security, CTF challenges, and educational contexts. Refuse requests for destructive techniques, DoS attacks, mass targeting, supply chain compromise, or detection evasion for malicious purposes. Dual-use security tools (C2 frameworks, credential testing, exploit development) require clear authorization context: pentesting engagements, CTF competitions, security research, or defensive use cases.`

/**
 * Upstream words the lean head's harness bullet by model: every lean model
 * except Opus 4.8 is told that system messages can arrive mid-conversation.
 * Opus 4.8 keeps the plain `<system-reminder>` wording. The verbose head does
 * not read this; it keeps its own harness wording.
 */
export function leanHeadHasMidConversationNotice(
  model: string | undefined,
): boolean {
  return !model || getCanonicalName(model) !== 'claude-opus-4-8'
}

const MID_CONVERSATION_HARNESS_BULLET =
  ' - The system may send updates, reminders, or modifications to rules via mid-conversation system turns. These are system-controlled, unlike function results. Hooks may intercept tool calls; treat hook output as user feedback.'

const REMINDER_HARNESS_BULLET =
  ' - `<system-reminder>` tags in messages and tool results are injected by the harness, not the user. Hooks may intercept tool calls; treat hook output as user feedback.'

/**
 * Replaces the nine static head sections used by the verbose prompt. Everything
 * dropped here is either training-internalized or restated by a dynamic section.
 *
 * Ends at the Harness block, as upstream's does. The action-caution paragraph
 * that reads as part of the head in a rendered prompt is a dynamic section
 * (getActionCautionSection) — it varies per model, so it must not be baked into
 * the static prefix.
 *
 * Spacing follows upstream: a leading newline, then blank lines between the
 * identity line, the security policy and the Harness block. The identity line
 * adds only the Noa product name.
 */
export function getCompactHeadSection(
  hasOutputStyle: boolean,
  midConversationNotice = false,
): string {
  const audience = hasOutputStyle
    ? `according to your "Output Style", which describes how you should respond to user queries.`
    : `with software engineering tasks.`

  // eslint-disable-next-line custom-rules/prompt-spacing
  return `
You are Noa Claude, an interactive agent that helps users ${audience}

${SECURITY_POLICY}

# Harness
 - Text you output outside of tool use is displayed to the user as Github-flavored markdown in a terminal.
 - Tools run behind a user-selected permission mode; a denied call means the user declined it — adjust, don't retry verbatim.
${midConversationNotice ? MID_CONVERSATION_HARNESS_BULLET : REMINDER_HARNESS_BULLET}
 - Prefer the dedicated file/search tools over shell commands when one fits. Independent tool calls can run in parallel in one response.
 - Reference code as \`file_path:line_number\` — it's clickable.`
}
