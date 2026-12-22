import { chmod, readFile, writeFile, mkdir } from 'fs/promises'
import { readFileSync, writeFileSync, rmSync, existsSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { getGlobalConfig, saveGlobalConfig } from './config.js'
import { normalizeApiKeyForConfig } from './authPortable.js'
import { withAuthTransitionLock } from './authTransitionLock.js'
import { logForDebugging } from './debug.js'
import { logError } from './log.js'
import {
  commitProviderApiKeys,
  finishProviderApiKeys,
  providerKeychainSupported,
  readProviderApiKeys,
  rollbackProviderApiKeys,
  sameApiKeys,
  type ProviderApiKeys,
  type ProviderKeyCommit,
} from './providerKeychain.js'
import { getClaudeConfigHomeDir, isBareMode } from './envUtils.js'
import { isModelAlias } from './model/aliases.js'
import {
  DEEPSEEK_EFFORT_LEVELS,
  PROVIDER_CATALOGUE_ENV_KEYS,
  PROVIDER_CONTEXT_WINDOWS_ENV_KEY,
  PROVIDER_EFFORT_LEVELS_ENV_KEY,
  PROVIDER_MAX_OUTPUT_TOKENS_ENV_KEY,
  PROVIDER_MODELS_ENV_KEY,
  PROVIDER_REJECTS_DISABLED_THINKING_MODELS_ENV_KEY,
  PROVIDER_THINKING_MODELS_ENV_KEY,
  serializeProviderContextWindows,
  serializeProviderEffortLevels,
  serializeProviderList,
  serializeProviderMaxOutputTokens,
  isKimiCodeEndpoint,
  type MaxOutputTokens,
} from './model/providerModels.js'
import * as lockfile from './lockfile.js'
import { updateSettingsForSource, getSettingsForSource } from './settings/settings.js'

export type ProviderType =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'github'
  | 'mistral'
  | 'ollama'
  | 'codex'
  | 'deepseek'
  | 'kimi'
  | 'moonshot'
  | 'minimax'
  | 'glm'
  | 'together'
  | 'groq'
  | 'azure-openai'
  | 'openrouter'
  | 'lmstudio'
  | 'mimo'
  | 'chatgpt'

export interface ProviderProfile {
  id: string
  name: string
  type: ProviderType
  active?: boolean
  baseUrl?: string
  apiKey?: string
  model?: string
  // Everything the endpoint's own model list returned at setup time. `model` is
  // just the one picked as the default; without this the picker has nothing but
  // that single id to offer (see buildProviderEnv).
  models?: string[]
  // Real context window per model id, e.g. { "k3": 1048576 }. Merged over
  // PROVIDER_TYPE_CONTEXT_WINDOWS so adding one model doesn't mean restating
  // the rest. Anything not listed keeps the built-in resolution.
  contextWindows?: Record<string, number>
  // Account-specific limits from the authenticated Kimi Code model catalogue.
  detectedContextWindows?: Record<string, number>
  // Exact effort levels the endpoint accepts per model id, e.g.
  // { "k3": ['low', 'high', 'max'] }. Merged over PROVIDER_TYPE_EFFORT_LEVELS;
  // an explicit [] declares none, which is how a user turns off a default
  // their endpoint rejects.
  effortLevels?: Record<string, string[]>
  thinkingModels?: string[]
  rejectsDisabledThinkingModels?: string[]
  // Output-token limits per model id. Merged over
  // PROVIDER_TYPE_MAX_OUTPUT_TOKENS, like contextWindows.
  maxOutputTokens?: Record<string, MaxOutputTokens>
  // Model id for each Claude tier alias and for subagents, e.g.
  // { "opus": "deepseek-v4-pro" }. Merged over the endpoint's documented
  // defaults (ENDPOINT_TIER_MODELS), so a gateway in front of a known
  // endpoint, or a user who wants a different split, declares it here.
  tierModels?: TierModels
}

export type TierModels = Partial<
  Record<'opus' | 'sonnet' | 'haiku' | 'subagent', string>
>

/**
 * The exact effort levels a provider type's endpoint accepts, per model.
 *
 * Only for models whose behaviour is documented — declaring a level that isn't
 * there means the endpoint rejects every request carrying it. Keyed by type
 * rather than written into the setup presets so profiles saved before a type
 * was added here pick it up without being re-created.
 */
export const PROVIDER_TYPE_EFFORT_LEVELS: Partial<
  Record<ProviderType, Record<string, string[]>>
> = {
  // Per Kimi's model table (docs kimi-code/models.html): the K3 family, the
  // K2.8 Preview behind `kimi-for-coding`, and K3.1 Pro take the full ladder.
  // K3.2 Flash natively accepts low/high/max (default high) and the endpoint
  // maps medium to high and xhigh to max itself, so both are sent through
  // unchanged rather than clamped down.
  //
  // `kimi-for-coding-highspeed` is still K2.7 Code HighSpeed — `Thinking:ON`
  // with no reasoning_effort at all — so it is listed empty rather than
  // omitted, declaring "none" outright instead of falling through to a
  // resolution that knows only Claude ids.
  kimi: {
    k3: ['low', 'medium', 'high', 'xhigh', 'max'],
    'k3-256k': ['low', 'medium', 'high', 'xhigh', 'max'],
    'kimi-for-coding': ['low', 'medium', 'high', 'xhigh', 'max'],
    'k3.1-pro': ['low', 'medium', 'high', 'xhigh', 'max'],
    'k3.1-pro-highspeed': ['low', 'medium', 'high', 'xhigh', 'max'],
    'k3.2-flash': ['low', 'medium', 'high', 'xhigh', 'max'],
    'kimi-for-coding-highspeed': [],
  },
  // Per DeepSeek's Thinking Mode guide, both served models take the documented
  // ladder (see DEEPSEEK_EFFORT_LEVELS). Thinking is on by default with effort
  // high, so nothing else needs sending.
  deepseek: {
    'deepseek-flash': [...DEEPSEEK_EFFORT_LEVELS],
    'deepseek-v4-pro': [...DEEPSEEK_EFFORT_LEVELS],
  },
  gemini: { 'gemini-3.8-flash': ['low', 'medium', 'high'] },
  // MiniMax Anthropic-compatible API: these models share the full effort ladder.
  minimax: Object.fromEntries(
    ['MiniMax-M4', 'MiniMax-M4-Highspeed', 'MiniMax-M3.1-Flash'].map(
      model => [model, ['low', 'medium', 'high', 'xhigh', 'max']],
    ),
  ),
}

const OPENAI_API_EFFORT_LEVELS = {
  'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6.2-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6.2-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
}

/**
 * Context windows a provider type's endpoint is documented to serve, per model.
 *
 * Only documented values belong here. Over-reporting is the dangerous
 * direction: auto-compact aims at the declared window, so a window larger than
 * the endpoint's real one means the session overflows instead of compacting.
 * Under-reporting only costs an early compact, which is why anything unlisted
 * is left at the conservative built-in default rather than guessed at.
 */
export const PROVIDER_TYPE_CONTEXT_WINDOWS: Partial<
  Record<ProviderType, Record<string, number>>
> = {
  // Standard K3 / Pro is 256K without verified account metadata. Highspeed is
  // only available on plans that unlock 1M. K3.2 Flash serves 1M on every plan
  // that includes it (new Plus+, legacy Andante+).
  kimi: {
    k3: 262_144,
    'k3-256k': 262_144,
    'k3.1-pro': 262_144,
    'k3.1-pro-highspeed': 1_048_576,
    'k3.2-flash': 1_048_576,
    'kimi-for-coding': 1_048_576,
    'kimi-for-coding-highspeed': 262_144,
  },
  gemini: { 'gemini-3.8-flash': 1_048_576 },
  // Per DeepSeek's Models & Pricing table (1M for both) and its Codex guide,
  // which configures context_window 1048576.
  deepseek: {
    'deepseek-flash': 1_048_576,
    'deepseek-v4-pro': 1_048_576,
  },
  // Per Kimi's model table and K2.6 guide: 256K.
  moonshot: { 'kimi-k2.6': 256_000 },
  // Per Z.AI's GLM-5.1 page: 200K. Its Coding Plan guide sets Context Window
  // Size 1000000 for glm-5.3 and glm-5.3-flash.
  glm: {
    'glm-5.1': 200_000,
    'glm-5.3': 1_000_000,
    'glm-5.3-flash': 1_000_000,
  },
  // Per MiniMax's Anthropic-compatible API reference: 1,000,000 tokens for M4.
  minimax: {
    'MiniMax-M4': 1_000_000,
  },
}

/**
 * Output-token limits a provider type's endpoint documents, per model.
 *
 * `default` is sent as max_tokens on every request, so it has to be a value the
 * endpoint accepts; `upperLimit` only bounds CLAUDE_CODE_MAX_OUTPUT_TOKENS and
 * the legacy thinking budget, which claude.ts clamps to max_tokens - 1 anyway.
 */
export const PROVIDER_TYPE_MAX_OUTPUT_TOKENS: Partial<
  Record<ProviderType, Record<string, MaxOutputTokens>>
> = {
  // Kimi's API chat reference documents max_completion_tokens default 131072
  // and ceiling 1048576 for the K3 series: k3 / kimi-k3, kimi-k3.1-pro and
  // kimi-k3.1-pro-highspeed. k3.2-flash has no published max_tokens figure and
  // is left to user profile overrides.
  kimi: {
    k3: { default: 131_072, upperLimit: 1_048_576 },
    'k3.1-pro': { default: 131_072, upperLimit: 1_048_576 },
    'k3.1-pro-highspeed': { default: 131_072, upperLimit: 1_048_576 },
  },
  gemini: { 'gemini-3.8-flash': { default: 32_000, upperLimit: 65_536 } },
  // DeepSeek's Chat Completions reference: max_tokens from 1 to 384K (393216),
  // 64K by default in thinking mode, which is on by default.
  deepseek: {
    'deepseek-flash': { default: 65_536, upperLimit: 393_216 },
    'deepseek-v4-pro': { default: 65_536, upperLimit: 393_216 },
  },
  // Z.AI's GLM-5.3 page: 128K max output; its examples send max_tokens 65536.
  glm: { 'glm-5.3': { default: 65_536, upperLimit: 128_000 } },
  // MiniMax's Anthropic-compatible API reference documents max_tokens for M4:
  // 131072 recommended, 262144 maximum (a larger value is rejected).
  minimax: { 'MiniMax-M4': { default: 131_072, upperLimit: 262_144 } },
}

// Resolved per call, not at module load: CLAUDE_CONFIG_DIR is set by the
// launcher and can be reassigned before this module is first used.
function providerProfilesPath(): string {
  return join(getClaudeConfigHomeDir(), 'provider-profiles.json')
}
// API keys are printable ASCII. Rejecting only whitespace, controls and CJK
// let other scripts through while blocking pasted prose in one language.
const INVALID_CREDENTIAL_CHARS = /[^\x21-\x7e]/

async function readProviderProfilesFile(): Promise<ProviderProfile[]> {
  try {
    const content = await readFile(providerProfilesPath(), 'utf-8')
    return JSON.parse(content)
  } catch {
    return []
  }
}

// Throws on keychain failure so a save cannot write back a profile whose key
// was merely unreadable, which would delete it.
async function hydrateProviderApiKeys(profiles: ProviderProfile[]): Promise<{
  profiles: ProviderProfile[]
  storedKeys: ProviderApiKeys
}> {
  if (!providerKeychainSupported) return { profiles, storedKeys: {} }
  const storedKeys = await readProviderApiKeys()
  return {
    profiles: profiles.map(profile => {
      const apiKey = profile.apiKey ?? storedKeys[profile.id]
      return apiKey ? { ...profile, apiKey } : profile
    }),
    storedKeys,
  }
}

export async function loadProviderProfiles(): Promise<ProviderProfile[]> {
  const stored = await readProviderProfilesFile()
  let profiles: ProviderProfile[]
  try {
    profiles = (await hydrateProviderApiKeys(stored)).profiles
  } catch (error) {
    // Profiles still load, but without keys: requests would fail as unauthenticated, so record why.
    logError(error)
    return stored
  }
  // Earlier versions left plaintext keys in the file. Migrate under the lock
  // from fresh contents: saving this load's snapshot could resurrect a profile
  // deleted by another process since it was read.
  if (providerKeychainSupported && stored.some(p => p.apiKey)) {
    await mutateProviderProfiles(current => ({
      next: current,
      result: undefined,
    })).catch(error => logError(error))
  }
  return profiles
}

async function ensureProviderProfilesFile(): Promise<void> {
  await mkdir(getClaudeConfigHomeDir(), { recursive: true })
  try {
    await writeFile(providerProfilesPath(), '[]', {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    })
  } catch (error) {
    if ((error as { code?: string }).code !== 'EEXIST') throw error
    // Profiles hold third-party API keys. Files created before the mode above
    // was set are world-readable; narrow them on the next mutation.
    await chmod(providerProfilesPath(), 0o600).catch(() => {})
  }
}

async function mutateProviderProfiles<T>(
  mutate: (
    profiles: ProviderProfile[],
  ) => { next?: ProviderProfile[]; result: T },
): Promise<T> {
  await ensureProviderProfilesFile()
  const release = await lockfile.lock(providerProfilesPath(), {
    realpath: false,
    retries: { retries: 20, minTimeout: 5, maxTimeout: 50 },
  })
  try {
    const { profiles, storedKeys } = await hydrateProviderApiKeys(
      await readProviderProfilesFile(),
    )
    const { next, result } = mutate(profiles)
    if (next) {
      await writeProviderProfilesUnlocked(next, storedKeys)
    }
    return result
  } finally {
    await release()
  }
}

async function writeProviderProfilesUnlocked(
  profiles: ProviderProfile[],
  storedKeys: ProviderApiKeys,
): Promise<void> {
  let persisted = profiles
  let commit: ProviderKeyCommit | undefined
  if (providerKeychainSupported) {
    const keys: ProviderApiKeys = {}
    for (const profile of profiles) {
      if (profile.apiKey) keys[profile.id] = profile.apiKey
    }
    // Removed profiles and cleared keys drop out of the map here.
    if (!sameApiKeys(keys, storedKeys)) {
      commit = await commitProviderApiKeys(keys)
    }
    persisted = profiles.map(({ apiKey: _apiKey, ...rest }) => rest)
  }
  try {
    await writeFile(
      providerProfilesPath(),
      JSON.stringify(persisted, null, 2),
      'utf8',
    )
  } catch (error) {
    // The keychain must not move ahead of the file: undo the commit so a
    // failed save leaves both where they were.
    if (commit) {
      try {
        await rollbackProviderApiKeys(commit)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'provider profile save and keychain rollback both failed',
        )
      }
    }
    throw error
  }
  if (commit) {
    await finishProviderApiKeys(commit).catch(error => logError(error))
  }
}

export async function withDeactivatedProviderProfiles<T>(
  operation: (deactivated: ProviderProfile | null) => Promise<T>,
  rollback?: (deactivated: ProviderProfile | null) => Promise<void>,
): Promise<T> {
  await ensureProviderProfilesFile()
  const release = await lockfile.lock(providerProfilesPath(), {
    realpath: false,
    retries: { retries: 20, minTimeout: 5, maxTimeout: 50 },
  })
  try {
    // Hydrate directly: loadProviderProfiles() takes this same lock to migrate.
    const { profiles, storedKeys } = await hydrateProviderApiKeys(
      await readProviderProfilesFile(),
    )
    const active = getActiveProviderProfile(profiles)
    try {
      if (active) {
        await writeProviderProfilesUnlocked(
          profiles.map(profile => ({ ...profile, active: false })),
          storedKeys,
        )
      }
      return await operation(active)
    } catch (error) {
      try {
        if (active) await writeProviderProfilesUnlocked(profiles, storedKeys)
        await rollback?.(active)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'OAuth provider transition and rollback both failed',
        )
      }
      throw error
    }
  } finally {
    await release()
  }
}

export async function addProviderProfile(
  profile: Omit<ProviderProfile, 'id'>,
): Promise<ProviderProfile> {
  const newProfile: ProviderProfile = {
    ...normalizeProviderProfileCredential(profile),
    id: randomUUID(),
  }
  return mutateProviderProfiles(profiles => ({
    next: [...profiles, newProfile],
    result: newProfile,
  }))
}

const ENDPOINT_SCOPED_KEYS = [
  'apiKey',
  'models',
  'effortLevels',
  'thinkingModels',
  'rejectsDisabledThinkingModels',
  'contextWindows',
  'detectedContextWindows',
  'maxOutputTokens',
  'tierModels',
] as const satisfies readonly (keyof ProviderProfile)[]

export async function updateProviderProfile(
  id: string,
  updates: Partial<Omit<ProviderProfile, 'id'>>,
  discoverySource?: Pick<ProviderProfile, 'type' | 'baseUrl' | 'apiKey'>,
): Promise<ProviderProfile | null> {
  return mutateProviderProfiles(profiles => {
    const index = profiles.findIndex(p => p.id === id)
    const existing = profiles[index]
    if (index === -1 || !existing) return { result: null }
    if (discoverySource && (
      discoverySource.type !== existing.type ||
      getNormalizedBaseUrl(discoverySource) !== getNormalizedBaseUrl(existing) ||
      discoverySource.apiKey !== existing.apiKey
    )) return { result: null }

    // A key absent from `updates` and a key explicitly set to undefined must
    // both mean "leave it alone"; spreading undefined erased stored apiKeys.
    const provided = Object.fromEntries(
      Object.entries(updates).filter(([, value]) => value !== undefined),
    )
    const endpointChanged =
      (updates.type !== undefined && updates.type !== existing.type) ||
      (updates.baseUrl !== undefined &&
        getNormalizedBaseUrl({ ...existing, baseUrl: updates.baseUrl }) !==
          getNormalizedBaseUrl(existing))
    const merged = { ...existing, ...provided }
    if (updates.apiKey !== undefined && updates.apiKey.trim() !== existing.apiKey &&
        updates.detectedContextWindows === undefined) delete merged.detectedContextWindows
    if (endpointChanged) {
      // These all describe the endpoint that supplied them — its credential,
      // the models it served and what it accepts for them. Pointing the profile
      // elsewhere invalidates every one, so drop any the caller didn't respecify
      // rather than let them describe an endpoint they were never read from.
      for (const key of ENDPOINT_SCOPED_KEYS) {
        if (updates[key] === undefined) delete merged[key]
      }
    }
    const updated = normalizeProviderProfileCredential(merged)
    const next = [...profiles]
    next[index] = updated
    return { next, result: updated }
  })
}

export async function removeProviderProfile(id: string): Promise<boolean> {
  return mutateProviderProfiles(profiles => {
    const target = profiles.find(p => p.id === id)
    if (!target) return { result: false }
    if (target.active) {
      throw new Error('Switch to another provider before removing the active one')
    }
    return { next: profiles.filter(p => p.id !== id), result: true }
  })
}

/**
 * Makes a model saved as the default in /model the active profile's default
 * too, so from the next session it is what the Default row shows and the tier
 * aliases resolve to — as the saved pick becomes the account default
 * upstream. Default (null), aliases and ids the profile does not list as
 * served leave it alone.
 */
export async function setActiveProviderProfileModel(
  model: string | null,
): Promise<void> {
  if (model === null || isBareMode()) return
  await mutateProviderProfiles(profiles => {
    const index = profiles.findIndex(profile => profile.active)
    const active = profiles[index]
    if (!active || active.model === model || !active.models?.includes(model)) {
      return { result: undefined }
    }
    const next = [...profiles]
    next[index] = { ...active, model }
    return { next, result: undefined }
  })
}

export const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  github: 'GitHub Models',
  mistral: 'Mistral',
  ollama: 'Ollama',
  codex: 'OpenAI Codex',
  deepseek: 'DeepSeek',
  kimi: 'Kimi',
  moonshot: 'Moonshot',
  minimax: 'MiniMax',
  glm: 'Z.AI GLM',
  together: 'Together AI',
  groq: 'Groq',
  'azure-openai': 'Azure OpenAI',
  openrouter: 'OpenRouter',
  lmstudio: 'LM Studio',
  mimo: 'Xiaomi MiMo',
  chatgpt: 'ChatGPT subscription',
}

function setEnvKey(target: Record<string, string>, key: string, value?: string): void {
  if (!value) return
  target[key] = value
}

export function normalizeProviderProfileCredential<
  T extends Pick<ProviderProfile, 'name' | 'apiKey'>,
>(profile: T): T {
  const apiKey = profile.apiKey?.trim()
  if (!apiKey) {
    const { apiKey: _apiKey, ...rest } = profile
    return rest as T
  }

  if (INVALID_CREDENTIAL_CHARS.test(apiKey)) {
    throw new Error(
      `Provider profile "${profile.name}" has an invalid API key. Paste only the credential token, not notes or instructions.`,
    )
  }

  return { ...profile, apiKey }
}

export function getActiveProviderProfile(
  profiles: ProviderProfile[],
): ProviderProfile | null {
  return profiles.find(profile => profile.active) ?? null
}

export function buildProviderEnv(profile: ProviderProfile): Record<string, string> {
  const env: Record<string, string> = {}
  const normalizedProfile = normalizeProviderProfileCredential(profile)
  const normalizedBaseUrl = getNormalizedBaseUrl(profile)

  switch (normalizedProfile.type) {
    case 'anthropic':
      setEnvKey(env, 'ANTHROPIC_BASE_URL', normalizedBaseUrl)
      setEnvKey(env, 'ANTHROPIC_API_KEY', normalizedProfile.apiKey)
      setEnvKey(env, 'ANTHROPIC_MODEL', normalizedProfile.model)
      break
    case 'minimax':
    case 'kimi':
      // These providers use Bearer auth (Authorization header), not x-api-key.
      // Only set ANTHROPIC_AUTH_TOKEN to avoid the "both token and API key set"
      // conflict warning from the SDK.
      setEnvKey(env, 'ANTHROPIC_BASE_URL', normalizedBaseUrl)
      setEnvKey(env, 'ANTHROPIC_AUTH_TOKEN', normalizedProfile.apiKey)
      setEnvKey(env, 'ANTHROPIC_MODEL', normalizedProfile.model)
      // The Claude tier aliases have to be pinned to a served model or those
      // lookups fall back to a claude-* id the endpoint does not serve.
      // Subagents are left to inherit the session model, as /model sets it.
      setEnvKey(env, 'ANTHROPIC_DEFAULT_OPUS_MODEL', normalizedProfile.model)
      setEnvKey(env, 'ANTHROPIC_DEFAULT_SONNET_MODEL', normalizedProfile.model)
      setEnvKey(env, 'ANTHROPIC_DEFAULT_HAIKU_MODEL', normalizedProfile.model)
      setEnvKey(env, 'ANTHROPIC_DEFAULT_FABLE_MODEL', normalizedProfile.model)
      break
    case 'openai':
    case 'gemini':
    case 'github':
    case 'mistral':
    case 'ollama':
    case 'codex':
    case 'deepseek':
    case 'moonshot':
    case 'glm':
    case 'together':
    case 'groq':
    case 'azure-openai':
    case 'openrouter':
    case 'lmstudio':
    case 'mimo':
    case 'chatgpt':
      env.CLAUDE_CODE_USE_OPENAI = '1'
      // OAuth from /login instead of an API key (src/services/api/chatgptAuth.ts).
      if (normalizedProfile.type === 'chatgpt') env.NOA_CLAUDE_OPENAI_AUTH = 'chatgpt'
      setEnvKey(env, 'OPENAI_BASE_URL', normalizedBaseUrl)
      setEnvKey(env, 'OPENAI_API_KEY', normalizedProfile.apiKey)
      // Keep the runtime model in sync with the selected provider too.
      setEnvKey(env, 'ANTHROPIC_MODEL', normalizedProfile.model)
      setEnvKey(env, 'OPENAI_MODEL', normalizedProfile.model)
      // Same reason as the kimi/minimax pins above: without these, tier-alias
      // lookups fall back to claude-* ids the endpoint does not serve, and
      // every small-model call (permission precheck, titles, summaries) fails
      // closed. Subagents inherit the session model.
      setEnvKey(env, 'ANTHROPIC_DEFAULT_OPUS_MODEL', normalizedProfile.model)
      setEnvKey(env, 'ANTHROPIC_DEFAULT_SONNET_MODEL', normalizedProfile.model)
      setEnvKey(env, 'ANTHROPIC_DEFAULT_HAIKU_MODEL', normalizedProfile.model)
      setEnvKey(env, 'ANTHROPIC_DEFAULT_FABLE_MODEL', normalizedProfile.model)
      break
  }

  // An explicit tier pin wins over whatever the protocol branch pinned above.
  const tierModels = {
    ...getEndpointTierModels(normalizedBaseUrl, normalizedProfile.model),
    ...declaredTierOverrides(normalizedProfile.tierModels),
  }
  setEnvKey(env, 'ANTHROPIC_DEFAULT_OPUS_MODEL', tierModels.opus)
  setEnvKey(env, 'ANTHROPIC_DEFAULT_SONNET_MODEL', tierModels.sonnet)
  setEnvKey(env, 'ANTHROPIC_DEFAULT_HAIKU_MODEL', tierModels.haiku)
  // Fable is the tier above Opus; endpoints pin no model for it separately.
  setEnvKey(env, 'ANTHROPIC_DEFAULT_FABLE_MODEL', tierModels.opus)
  setEnvKey(env, 'CLAUDE_CODE_SUBAGENT_MODEL', tierModels.subagent)

  // Independent of protocol: every profile type declares what its endpoint
  // serves the same way. The three records merge type defaults with the
  // profile's own entries — keyed by model, so overriding one entry doesn't
  // drop the others.
  setEnvKey(
    env,
    PROVIDER_MODELS_ENV_KEY,
    serializeProviderList(normalizedProfile.models),
  )
  setEnvKey(
    env,
    PROVIDER_EFFORT_LEVELS_ENV_KEY,
    serializeProviderEffortLevels({
      ...PROVIDER_TYPE_EFFORT_LEVELS[normalizedProfile.type],
      ...(normalizedProfile.type === 'openai' &&
          (!normalizedBaseUrl || /^https:\/\/api\.openai\.com(?:\/v1)?$/i.test(normalizedBaseUrl))
        ? OPENAI_API_EFFORT_LEVELS : {}),
      ...normalizedProfile.effortLevels,
    }),
  )
  setEnvKey(
    env,
    PROVIDER_THINKING_MODELS_ENV_KEY,
    serializeProviderList(normalizedProfile.thinkingModels),
  )
  setEnvKey(
    env,
    PROVIDER_REJECTS_DISABLED_THINKING_MODELS_ENV_KEY,
    serializeProviderList([
      ...(normalizedProfile.type === 'minimax' ? ['MiniMax-M4', 'MiniMax-M4-Highspeed', 'MiniMax-M3.1-Flash'] : []),
      ...(normalizedProfile.type === 'kimi' ? ['k3.1-pro', 'k3.1-pro-highspeed', 'k3.2-flash'] : []),
      ...(normalizedProfile.rejectsDisabledThinkingModels ?? []),
    ]),
  )
  setEnvKey(
    env,
    PROVIDER_CONTEXT_WINDOWS_ENV_KEY,
    serializeProviderContextWindows({
      ...PROVIDER_TYPE_CONTEXT_WINDOWS[normalizedProfile.type],
      ...normalizedProfile.detectedContextWindows,
      ...normalizedProfile.contextWindows,
    }),
  )
  setEnvKey(
    env,
    PROVIDER_MAX_OUTPUT_TOKENS_ENV_KEY,
    serializeProviderMaxOutputTokens({
      ...PROVIDER_TYPE_MAX_OUTPUT_TOKENS[normalizedProfile.type],
      ...normalizedProfile.maxOutputTokens,
    }),
  )

  return env
}

/**
 * Tier pins an endpoint documents, keyed by hostname.
 *
 * Keyed by host rather than ProviderType: DeepSeek is reachable both as the
 * generic `anthropic` type and as the OpenAI-compatible `deepseek` preset, and
 * the pins hold for both. `main` stands for the profile's chosen model.
 */
const ENDPOINT_TIER_MODELS: Record<
  string,
  Record<keyof TierModels, string>
> = {
  // DeepSeek maps unknown claude-* ids server-side — Opus to deepseek-v4-pro at
  // Pro rates, the rest to deepseek-flash — so an unpinned Opus alias silently
  // changes model and bill. Its Claude Code guide pins the main tiers to the
  // chosen model and Haiku/subagent to deepseek-flash.
  'api.deepseek.com': {
    opus: 'main',
    sonnet: 'main',
    haiku: 'deepseek-flash',
    subagent: 'deepseek-flash',
  },
}

function getEndpointTierModels(
  baseUrl: string | undefined,
  model: string | undefined,
): TierModels {
  if (!baseUrl) return {}
  let host: string
  try {
    host = new URL(baseUrl).hostname.replace(/\.$/, '')
  } catch {
    return {}
  }
  const pins = ENDPOINT_TIER_MODELS[host]
  if (!pins) return {}
  const out: TierModels = {}
  for (const [tier, value] of Object.entries(pins) as [keyof TierModels, string][]) {
    const resolved = (value === 'main' ? model : value)?.trim()
    if (resolved) out[tier] = resolved
  }
  return out
}

/**
 * Keep only the pins a profile actually declares.
 *
 * An empty or whitespace-only value is how a hand-edited profile says "no
 * opinion". Letting it through would clear the pin the endpoint table just
 * supplied and drop that tier back to a claude-* id the endpoint maps on its
 * own — the silent billing change this feature exists to prevent.
 */
function declaredTierOverrides(tierModels: TierModels | undefined): TierModels {
  if (!tierModels) return {}
  const out: TierModels = {}
  for (const [tier, value] of Object.entries(tierModels)) {
    // The file is hand-edited and never schema-checked; a non-string is no pin.
    const trimmed = typeof value === 'string' ? value.trim() : undefined
    if (trimmed) out[tier as keyof TierModels] = trimmed
  }
  return out
}

function getNormalizedBaseUrl(profile: Pick<ProviderProfile, 'baseUrl'>): string | undefined {
  const baseUrl = profile.baseUrl?.trim()
  if (!baseUrl) {
    return undefined
  }

  return baseUrl.replace(/\/+$/, '')
}

export async function setActiveProviderProfile(
  id: string,
): Promise<ProviderProfile | null> {
  return mutateProviderProfiles(profiles => {
    const selected = profiles.find(profile => profile.id === id)
    if (!selected) return { result: null }

    const activeProfile = normalizeProviderProfileCredential({
      ...selected,
      active: true,
    })
    return {
      next: profiles.map(profile =>
        profile.id === id ? activeProfile : { ...profile, active: false },
      ),
      result: activeProfile,
    }
  })
}

/**
 * Stop loading the active profile on the next launch without tearing the
 * current process out from under an in-flight request. The launcher baseline
 * was overwritten when the profile was applied, so it cannot be reconstructed
 * reliably in-process; keep this session stable and clear only persisted state.
 */
export async function deactivateProviderProfilesForNextLaunch(): Promise<boolean> {
  let changed = false
  await withDeactivatedProviderProfiles(async active => {
    if (!active) return
    changed = true
    const persistenceError = persistProviderEnvToUserSettings(
      {},
      undefined,
      PROVIDER_ENV_KEYS,
    )
    if (persistenceError) throw persistenceError
  })
  return changed
}

// Env keys a provider profile application may own. Used for process-env
// cleanup and as the legacy fallback list when no ownership marker exists.
const PROVIDER_ENV_KEYS = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_OPENAI',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'OPENAI_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'NOA_CLAUDE_OPENAI_AUTH',
  'AWS_BEARER_TOKEN_BEDROCK',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  ...PROVIDER_CATALOGUE_ENV_KEYS,
] as const

// A host can pin one process to a provider, a profile id or the Anthropic account, without moving the
// active profile that every other session starts on. Nothing about a pinned provider is persisted.
export const PINNED_PROVIDER_ENV_KEY = 'NOA_CLAUDE_PROVIDER_PROFILE'
export const ANTHROPIC_ACCOUNT_PROVIDER_ID = '__anthropic__'

export function getPinnedProviderId(): string | undefined {
  return process.env[PINNED_PROVIDER_ENV_KEY] || undefined
}

export async function applyActiveProviderProfileEnv(
  options: {
    clearProviderStateWhenInactive?: boolean
    clearProcessEnvWhenInactive?: boolean
    modelToClearWhenInactive?: string
    clearSavedModel?: boolean
  } = {},
): Promise<ProviderProfile | null> {
  // --bare is intentionally hermetic: normal application leaves caller env and
  // saved profiles untouched. Explicit OAuth cleanup is the exception: it
  // clears stale disk routing while preserving the current process environment.
  const bare = isBareMode()
  if (bare && !options.clearProviderStateWhenInactive) return null

  const profiles = await loadProviderProfiles()
  const pinned = getPinnedProviderId()
  let stalePinned = false
  if (pinned && !options.clearProviderStateWhenInactive) {
    const profile = profiles.find(p => p.id === pinned) ?? null
    if (profile || pinned === ANTHROPIC_ACCOUNT_PROVIDER_ID) {
      for (const key of PROVIDER_ENV_KEYS) delete process.env[key]
      if (profile) Object.assign(process.env, buildProviderEnv(profile))
      return profile
    }
    stalePinned = true
  }
  const active = getActiveProviderProfile(profiles)
  if (active && options.clearProviderStateWhenInactive) {
    throw new Error(
      `Provider profile "${active.name}" became active during OAuth cleanup`,
    )
  }
  const providerEnvKeys = PROVIDER_ENV_KEYS

  if (!active) {
    if (options.clearProviderStateWhenInactive) {
      // Successful Anthropic credential installation replaces a selected
      // third-party provider. Its inherited routing/model values must not keep
      // winning after the profile has been deactivated. This remains opt-in so a
      // clean CI invocation can retain caller-owned credentials.
      if (!bare) {
        for (const key of providerEnvKeys) {
          delete process.env[key]
        }
      }
      const persistenceError = persistProviderEnvToUserSettings(
        {},
        options.modelToClearWhenInactive,
        providerEnvKeys,
      )
      if (persistenceError) throw persistenceError
      return null
    }
    if (options.clearProcessEnvWhenInactive || stalePinned) {
      // Unpinning a process-local provider (e.g. after it is deleted) must drop
      // its endpoint, token, and model from process.env without mutating userSettings.
      for (const key of providerEnvKeys) {
        delete process.env[key]
      }
      return null
    }

    // Restore only profile-owned values; handwritten settings and caller env survive.
    const persistedEnv = getSettingsForSource('userSettings')?.env ?? {}
    const ownedEnv = readProviderEnvOwnership()
    for (const key of providerEnvKeys) {
      if (
        key in ownedEnv &&
        persistedEnv[key] !== undefined &&
        process.env[key] === persistedEnv[key]
      ) {
        if (ownedEnv[key] === null) delete process.env[key]
        else process.env[key] = ownedEnv[key]!
      }
    }
    logProviderSettingsPersistenceFailure(persistProviderEnvToUserSettings({}))
    return null
  }

  for (const key of providerEnvKeys) {
    delete process.env[key]
  }

  const env = buildProviderEnv(active)
  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value
  }
  const modelToClear = options.clearSavedModel
    ? getSettingsForSource('userSettings')?.model
    : undefined
  logProviderSettingsPersistenceFailure(
    persistProviderEnvToUserSettings(env, modelToClear),
  )
  persistProviderApiKeyApprovalToGlobalConfig(env)
  return active
}

// Discover at explicit setup/refresh, not during CLI startup.
export async function refreshKimiProviderContext(profile: ProviderProfile): Promise<ProviderProfile> {
  if (profile.type !== 'kimi' || !profile.baseUrl || !profile.apiKey ||
      !isKimiCodeEndpoint(profile.baseUrl)) return profile
  const { discoverProviderModelCatalog } = await import('./model/openaiModelDiscovery.js')
  const { names, detectedContextWindows } = await discoverProviderModelCatalog({
    type: profile.type, baseUrl: profile.baseUrl, apiKey: profile.apiKey,
  })
  if (!detectedContextWindows) return profile
  return await updateProviderProfile(profile.id, { models: names, detectedContextWindows }, profile) ?? profile
}

/**
 * Re-read the active profile's model catalogue from its endpoint and persist
 * it, so /model offers the whole list instead of the one id chosen at setup.
 *
 * Call this only from user-initiated activation. It is a network round trip:
 * startup paths — `--print` above all, which must not be held open by an
 * in-flight request — apply whatever the profile already stored.
 */
export async function refreshActiveProviderModels(): Promise<void> {
  const active = getActiveProviderProfile(await loadProviderProfiles())
  if (!active?.baseUrl) return

  // Imported lazily: the fast-path entrypoints reach this module for routing
  // and shouldn't pull the discovery client (and axios) into their startup.
  const { discoverProviderModelCatalog } = await import(
    './model/openaiModelDiscovery.js'
  )
  const { names: models, detectedContextWindows } = await discoverProviderModelCatalog({
    type: active.type,
    baseUrl: active.baseUrl,
    apiKey: active.apiKey,
  })
  // An endpoint that answers with nothing tells us nothing — keep the list we
  // already had rather than erasing it.
  if (models.length === 0 || (active.type === 'kimi' && isKimiCodeEndpoint(active.baseUrl) && !detectedContextWindows)) return

  // Nothing new: skip the profile write and the settings rewrite below.
  const stored = active.models ?? []
  if (
    models.length === stored.length &&
    models.every(model => stored.includes(model)) &&
    (detectedContextWindows === undefined || JSON.stringify(detectedContextWindows) === JSON.stringify(active.detectedContextWindows))
  ) {
    return
  }

  // Writing by id is safe whoever is active now: it updates this profile's own
  // record.
  if (!await updateProviderProfile(active.id, { models, detectedContextWindows }, active)) return

  // Re-reading rather than applying `active` closes the window opened by the
  // request above: the user may have switched profiles while it was in flight,
  // and this profile's base URL, credentials and model would otherwise be
  // written over the one now routing the session.
  await applyActiveProviderProfileEnv()
}

// The OAuth transition paths throw on a failed write because they need the
// switch to be all-or-nothing. Routine application must not take the CLI down
// over a malformed settings.json, but a silent drop here means the profile
// quietly stops surviving managed-env refreshes — log instead of swallowing.
function logProviderSettingsPersistenceFailure(error: Error | null): void {
  if (error) {
    logForDebugging(
      `Failed to persist provider env to user settings: ${error.message}`,
      { level: 'error' },
    )
  }
}

/**
 * Point this session — and the next launch — back at the Anthropic account,
 * deactivating whatever provider profile was routing it.
 *
 * All-or-nothing: on failure the profile, its env and the persisted model are
 * put back, because a half-applied transition leaves the session pointed at an
 * endpoint whose credential has already been cleared.
 *
 * The caller must hold the auth transition lock — this runs inside the one
 * installOAuthTokens holds, so taking it here would deadlock on the
 * non-reentrant lockfile. Use switchToAnthropicAccount() from anywhere else.
 */
export async function activateAnthropicRouting(): Promise<ProviderProfile | null> {
  const persistedModel = getSettingsForSource('userSettings')?.model
  let deactivatedProfile: ProviderProfile | null = null
  await withDeactivatedProviderProfiles(
    async deactivated => {
      deactivatedProfile = deactivated
      const normalizedPersistedModel = persistedModel?.replace(/\[1m\]$/i, '')
      const modelBelongsToThirdParty =
        deactivated !== null &&
        persistedModel !== undefined &&
        !isModelAlias(persistedModel) &&
        !normalizedPersistedModel?.startsWith('claude-')
      await applyActiveProviderProfileEnv({
        clearProviderStateWhenInactive: true,
        modelToClearWhenInactive: modelBelongsToThirdParty
          ? persistedModel
          : undefined,
      })
      // Without this the launcher re-applies the product-default base URL and
      // model on the next launch (launcher-config.js), so a switch that looked
      // like it worked would silently route to the product default again.
      saveGlobalConfig(current => ({
        ...current,
        launcherProvider: 'anthropic',
      }))
      if (getGlobalConfig().launcherProvider !== 'anthropic') {
        throw new Error('Failed to persist Anthropic launcher routing')
      }
    },
    async deactivated => {
      if (deactivated) {
        await restoreActiveProviderProfileAfterFailedTransition()
      }
      if (
        persistedModel !== undefined &&
        getSettingsForSource('userSettings')?.model === undefined
      ) {
        const { error } = updateSettingsForSource('userSettings', {
          model: persistedModel,
        })
        if (error) throw error
      }
    },
  )
  return deactivatedProfile
}

/**
 * activateAnthropicRouting() for callers that don't already hold the auth
 * transition lock — i.e. everyone but installOAuthTokens.
 */
export async function switchToAnthropicAccount(): Promise<ProviderProfile | null> {
  return withAuthTransitionLock(activateAnthropicRouting)
}

export async function restoreActiveProviderProfileAfterFailedTransition(): Promise<void> {
  const active = getActiveProviderProfile(await loadProviderProfiles())
  if (!active) return
  if (!isBareMode()) {
    await applyActiveProviderProfileEnv()
    return
  }
  const persistenceError = persistProviderEnvToUserSettings(
    buildProviderEnv(active),
  )
  if (persistenceError) throw persistenceError
}

// Ownership marker for env keys a profile application wrote into user
// settings. For each key it records the value settings.json held BEFORE the
// profile first overwrote it (null = the key didn't exist). Clearing restores
// that value instead of deleting, so handwritten env.* entries (e.g. a
// corporate proxy's ANTHROPIC_BASE_URL) survive an activate → deactivate
// cycle. Tradeoff: edits made to a profile-owned key while the profile is
// active are replaced by the pre-activation value on deactivate.
type ProviderEnvOwnership = Record<string, string | null>

function providerEnvOwnershipPath(): string {
  return join(getClaudeConfigHomeDir(), 'provider-env-ownership.json')
}

function readProviderEnvOwnership(): ProviderEnvOwnership {
  try {
    const parsed = JSON.parse(readFileSync(providerEnvOwnershipPath(), 'utf8'))
    if (Array.isArray(parsed)) {
      // Legacy marker (key names only) — previous values unrecoverable.
      return Object.fromEntries(
        parsed
          .filter((k): k is string => typeof k === 'string')
          .map(k => [k, null]),
      )
    }
    if (parsed && typeof parsed === 'object') return parsed
    return {}
  } catch {
    return {}
  }
}

function writeProviderEnvOwnership(marker: ProviderEnvOwnership): void {
  try {
    if (Object.keys(marker).length === 0) {
      rmSync(providerEnvOwnershipPath(), { force: true })
    } else {
      writeFileSync(providerEnvOwnershipPath(), JSON.stringify(marker), {
        mode: 0o600,
      })
    }
  } catch (error) {
    logForDebugging(`Failed to persist provider env ownership: ${error}`, {
      level: 'warn',
    })
  }
}

function persistProviderEnvToUserSettings(
  env: Record<string, string>,
  modelToClear?: string,
  // Explicit cleanups (OAuth replacement, profile deactivation) pass the full
  // known provider-key list as a legacy fallback: installs from before the
  // ownership marker existed have no marker, and their stale routing must
  // still be cleared. The silent startup path omits it, so handwritten env.*
  // entries are never touched there.
  legacyClearKeys?: readonly string[],
): Error | null {
  const marker = readProviderEnvOwnership()
  const restored: Record<string, string | undefined> =
    legacyClearKeys && !existsSync(providerEnvOwnershipPath())
      ? Object.fromEntries(legacyClearKeys.map(key => [key, undefined]))
      : Object.fromEntries(
          Object.entries(marker).map(([key, prev]) => [key, prev ?? undefined]),
        )
  const nextEnv: Record<string, string | undefined> = { ...restored, ...env }

  // Capture pre-overwrite values for newly owned keys BEFORE the settings
  // write; keys already in the marker keep their original previous value
  // (a second profile's value must not become the "handwritten" one).
  const priorEnv = getSettingsForSource('userSettings')?.env ?? {}
  const nextMarker: ProviderEnvOwnership = {}
  for (const key of Object.keys(env)) {
    nextMarker[key] =
      key in marker ? marker[key]! : ((priorEnv as Record<string, string>)[key] ?? null)
  }

  // Keep provider activation stable across managed env refreshes by writing
  // the active provider env into user settings.
  const error = updateSettingsForSource('userSettings', current => ({
    env: nextEnv as any,
    ...(modelToClear !== undefined && current.model === modelToClear
      ? { model: undefined }
      : {}),
  })).error
  if (!error) writeProviderEnvOwnership(nextMarker)
  return error
}

function persistProviderApiKeyApprovalToGlobalConfig(env: Record<string, string>): void {
  const apiKey = env.ANTHROPIC_API_KEY ?? env.ANTHROPIC_AUTH_TOKEN
  if (!apiKey) return

  const normalizedApiKey = normalizeApiKeyForConfig(apiKey)
  try {
    saveGlobalConfig(current => {
      const approved = current.customApiKeyResponses?.approved ?? []
      const rejected = current.customApiKeyResponses?.rejected ?? []
      if (approved.includes(normalizedApiKey) && !rejected.includes(normalizedApiKey)) {
        return current
      }

      return {
        ...current,
        customApiKeyResponses: {
          ...current.customApiKeyResponses,
          approved: [
            ...approved.filter(key => key !== normalizedApiKey),
            normalizedApiKey,
          ],
          rejected: rejected.filter(key => key !== normalizedApiKey),
        },
      }
    })
  } catch {
    // If global config is not writable yet, keep the active provider env
    // in process.env and let the next config refresh persist approval.
  }
}
