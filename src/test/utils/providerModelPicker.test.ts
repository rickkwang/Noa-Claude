import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { spawnSync } from 'child_process'
import { buildProviderEnv, type ProviderProfile } from '../../utils/providerProfile.js'
import {
  PROVIDER_CONTEXT_WINDOWS_ENV_KEY,
  PROVIDER_EFFORT_LEVELS_ENV_KEY,
  PROVIDER_MAX_OUTPUT_TOKENS_ENV_KEY,
  PROVIDER_MODELS_ENV_KEY,
  getActiveProviderContextWindow,
  getActiveProviderModelNames,
  kimiCodeModelNotice,
  serializeProviderContextWindows,
  serializeProviderList,
} from '../../utils/model/providerModels.js'
import { getModelOptions } from '../../utils/model/modelOptions.js'

const SAVED = { ...process.env }

function profile(overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    id: 'provider-model-picker-test',
    name: 'Kimi Code',
    type: 'kimi',
    baseUrl: 'https://api.kimi.com/coding',
    model: 'kimi-for-coding',
    ...overrides,
  }
}

function clearProviderFlags() {
  // An Anthropic-compatible third party sets no CLAUDE_CODE_USE_* flag, so
  // getAPIProvider() reports firstParty — the case the picker used to get
  // wrong.
  delete process.env.CLAUDE_CODE_USE_BEDROCK
  delete process.env.CLAUDE_CODE_USE_VERTEX
  delete process.env.CLAUDE_CODE_USE_FOUNDRY
  delete process.env.CLAUDE_CODE_USE_OPENAI
}

function applyKimiEnv(overrides: Partial<ProviderProfile> = {}) {
  for (const [key, value] of Object.entries(
    buildProviderEnv(profile({ models: ['k3', 'k3-256k'], ...overrides })),
  )) {
    process.env[key] = value
  }
}

describe('provider profile model catalogue', () => {
  afterEach(() => {
    process.env = { ...SAVED }
  })

  test('carries the discovered list through the profile env', () => {
    const env = buildProviderEnv(
      profile({ models: ['kimi-for-coding', 'kimi-k2-turbo'] }),
    )

    expect(env[PROVIDER_MODELS_ENV_KEY]).toBe('kimi-for-coding,kimi-k2-turbo')
    // The single default still pins the tier aliases — subagent lookups depend
    // on it resolving to something the endpoint serves.
    expect(env.ANTHROPIC_MODEL).toBe('kimi-for-coding')
  })

  test('Gemini Flash advertises its real limits and supported effort levels', async () => {
    Object.assign(process.env, buildProviderEnv(profile({
      type: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-3.8-flash',
    })))
    const { getSupportedEffortLevelsForModel } = await import('../../utils/effort.js')
    const { getModelMaxOutputTokens } = await import('../../utils/context.js')
    expect(getSupportedEffortLevelsForModel('gemini-3.8-flash')).toEqual(['low', 'medium', 'high'])
    expect(getActiveProviderContextWindow('gemini-3.8-flash')).toBe(1_048_576)
    expect(getModelMaxOutputTokens('gemini-3.8-flash').upperLimit).toBe(65_536)
  })

  test('only documented always-thinking Kimi and MiniMax models are locked in both regions', async () => {
    const { modelThinkingCannotBeDisabled } = await import('../../utils/thinking.js')
    for (const baseUrl of ['https://api.minimax.io/anthropic', 'https://api.minimaxi.com/anthropic']) {
      Object.assign(process.env, buildProviderEnv(profile({ type: 'minimax', baseUrl, model: 'MiniMax-M4' })))
      expect(modelThinkingCannotBeDisabled('MiniMax-M4')).toBe(true)
      expect(modelThinkingCannotBeDisabled('MiniMax-M4[1m]')).toBe(true)
      expect(modelThinkingCannotBeDisabled('MiniMax-M4-Highspeed')).toBe(true)
      expect(modelThinkingCannotBeDisabled('MiniMax-M3.1-Flash')).toBe(true)
      expect(modelThinkingCannotBeDisabled('MiniMax-M3')).toBe(false)
    }
    for (const baseUrl of ['https://api.kimi.com/coding', 'https://api.kimi.ai/coding']) {
      Object.assign(process.env, buildProviderEnv(profile({ type: 'kimi', baseUrl, model: 'k3.1-pro' })))
      expect(modelThinkingCannotBeDisabled('k3.1-pro[1m]')).toBe(true)
      expect(modelThinkingCannotBeDisabled('k3.1-pro-highspeed')).toBe(true)
      expect(modelThinkingCannotBeDisabled('k3.2-flash')).toBe(true)
      expect(modelThinkingCannotBeDisabled('k3.2-flash[1m]')).toBe(true)
      expect(modelThinkingCannotBeDisabled('kimi-for-coding')).toBe(false)
      expect(modelThinkingCannotBeDisabled('MiniMax-M4')).toBe(false)
    }
  })

  test('Kimi notice marks only the two retiring K3 IDs without claiming a retirement date', () => {
    const notice = 'Retiring soon per Kimi Code docs. Switch to K3.1 Pro or another available model.'
    expect(kimiCodeModelNotice('https://api.kimi.com/coding', 'k3[1m]')).toBe(notice)
    expect(kimiCodeModelNotice('https://api.kimi.ai/coding/v1/', 'k3-256k')).toBe(notice)
    expect(kimiCodeModelNotice('https://api.kimi.ai/coding', 'kimi-for-coding')).toBeUndefined()
    expect(kimiCodeModelNotice('https://api.kimi.ai/coding', 'k3.2-flash')).toBeUndefined()
    expect(kimiCodeModelNotice('https://gateway.example.test/v1', 'k3')).toBeUndefined()
  })

  test('Azure picker exposes a configured deployment instead of Claude or discovered base models', () => {
    clearProviderFlags()
    delete process.env[PROVIDER_MODELS_ENV_KEY]
    Object.assign(process.env, buildProviderEnv(profile({
      type: 'azure-openai', baseUrl: 'https://example.openai.azure.com/openai/v1', model: 'team-production',
    })))
    const options = getModelOptions()
    expect(options.find(option => option.value === null)?.description).toBe('team-production · Provider default')
    expect(options.every(option => option.value === null || option.value === 'team-production')).toBe(true)
  })

  test('known OpenAI Key models receive effort defaults only on the official endpoint', () => {
    for (const baseUrl of ['https://api.openai.com/v1', 'https://third-party.example/v1']) {
      const env = buildProviderEnv(profile({ type: 'openai', baseUrl, model: 'gpt-6.3-astra' }))
      if (baseUrl.includes('api.openai.com')) {
        expect(env[PROVIDER_EFFORT_LEVELS_ENV_KEY]).toContain('gpt-6.3-astra=low:medium:high:xhigh:max')
      } else {
        expect(env[PROVIDER_EFFORT_LEVELS_ENV_KEY]).toBeUndefined()
      }
    }
  })

  test('a deepseek profile declares the ladder its models document', () => {
    const env = buildProviderEnv(
      profile({
        name: 'DeepSeek',
        type: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-flash',
        models: ['deepseek-flash', 'deepseek-v4-pro'],
      }),
    )

    expect(env[PROVIDER_EFFORT_LEVELS_ENV_KEY]).toBe(
      'deepseek-flash=low:medium:high:xhigh:max,' +
        'deepseek-v4-pro=low:medium:high:xhigh:max',
    )
  })

  test('omits the key entirely for a profile with no discovered models', () => {
    expect(buildProviderEnv(profile())[PROVIDER_MODELS_ENV_KEY]).toBeUndefined()
    expect(serializeProviderList([])).toBeUndefined()
    expect(serializeProviderList(['  ', ''])).toBeUndefined()
  })

  test('drops blanks, duplicates and unparseable ids on the way out and back', () => {
    expect(
      serializeProviderList(['a', ' a ', '', 'b,c', 'b']),
    ).toBe('a,b')

    process.env[PROVIDER_MODELS_ENV_KEY] = ' a , , b ,a'
    expect(getActiveProviderModelNames()).toEqual(['a', 'b'])
  })
})

describe('/model options for an active provider profile', () => {
  beforeEach(() => {
    clearProviderFlags()
    applyKimiEnv({ models: ['kimi-for-coding', 'kimi-k2-turbo', 'kimi-k2'] })
  })

  afterEach(() => {
    process.env = { ...SAVED }
  })

  test('offers every model the endpoint serves, not just the profile default', () => {
    const values = getModelOptions().map(option => option.value)

    expect(values).toContain('kimi-for-coding')
    expect(values).toContain('kimi-k2-turbo')
    expect(values).toContain('kimi-k2')
  })

  test('replaces the Claude tier rows that all resolve to the one pinned model', () => {
    const values = getModelOptions().map(option => option.value)

    expect(values).not.toContain('sonnet')
    expect(values).not.toContain('opus')
    expect(values).not.toContain('haiku')
    // Default stays: it is the way back to the profile's own default.
    expect(values[0]).toBeNull()
  })

  test('falls back to the built-in list when the profile has no catalogue', () => {
    delete process.env[PROVIDER_MODELS_ENV_KEY]

    const values = getModelOptions().map(option => option.value)
    expect(values.length).toBeGreaterThan(1)
    expect(values).not.toContain('kimi-k2-turbo')
  })
})

describe('model selection under an active provider profile', () => {
  test('a saved /model choice becomes the profile default for the next session', () => {
    const configDir = mkdtempSync(join(tmpdir(), 'noa-provider-model-default-'))
    try {
      writeFileSync(
        join(configDir, 'provider-profiles.json'),
        JSON.stringify([
          profile({
            active: true,
            apiKey: 'sk-kimi-test-token',
            models: ['kimi-for-coding', 'kimi-k2-turbo'],
          }),
        ]),
      )

      const script = `
        process.env.CLAUDE_CONFIG_DIR = ${JSON.stringify(configDir)}
        delete process.env.CLAUDE_CODE_SIMPLE
        delete process.env.ANTHROPIC_MODEL
        delete process.env.ANTHROPIC_API_KEY
        delete process.env.ANTHROPIC_AUTH_TOKEN

        const { readFileSync } = await import('fs')
        const profileModel = () =>
          JSON.parse(readFileSync(${JSON.stringify(join(configDir, 'provider-profiles.json'))}, 'utf8'))[0].model
        // What /model calls when a pick is saved as the default.
        const { setActiveProviderProfileModel: pick } =
          await import('./src/utils/providerProfile.ts')

        // Default and aliases the endpoint does not list leave the profile alone.
        await pick(null)
        await pick('opus')
        if (profileModel() !== 'kimi-for-coding') throw new Error('non-served pick written: ' + profileModel())

        await pick('kimi-k2-turbo')
        if (profileModel() !== 'kimi-k2-turbo') throw new Error('pick not saved: ' + profileModel())

        // Next session: the profile applies the pick as its default.
        const { applyActiveProviderProfileEnv } = await import('./src/utils/providerProfile.ts')
        await applyActiveProviderProfileEnv()
        if (process.env.ANTHROPIC_MODEL !== 'kimi-k2-turbo') {
          throw new Error('default not applied: ' + process.env.ANTHROPIC_MODEL)
        }
      `
      const result = spawnSync('bun', ['--eval', script], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      if (result.status !== 0) throw new Error(result.stderr)
      expect(result.status).toBe(0)
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })

  test('a saved /model choice outranks the profile default, a caller env var still wins', () => {
    const configDir = mkdtempSync(join(tmpdir(), 'noa-provider-model-choice-'))
    try {
      writeFileSync(
        join(configDir, 'provider-profiles.json'),
        JSON.stringify([
          profile({ active: true, apiKey: 'sk-kimi-test-token' }),
        ]),
      )

      const script = `
        process.env.CLAUDE_CONFIG_DIR = ${JSON.stringify(configDir)}
        delete process.env.CLAUDE_CODE_SIMPLE
        // spawnSync inherits the parent env; scrub anything that would decide
        // the precedence before the code under test does.
        delete process.env.ANTHROPIC_MODEL
        delete process.env.ANTHROPIC_API_KEY
        delete process.env.ANTHROPIC_AUTH_TOKEN

        const { applyActiveProviderProfileEnv } =
          await import('./src/utils/providerProfile.ts')
        await applyActiveProviderProfileEnv()
        if (process.env.ANTHROPIC_MODEL !== 'kimi-for-coding') {
          throw new Error('profile model was not applied')
        }

        const { updateSettingsForSource } =
          await import('./src/utils/settings/settings.ts')
        updateSettingsForSource('userSettings', { model: 'kimi-k2-turbo' })

        const { getUserSpecifiedModelSetting } =
          await import('./src/utils/model/model.ts')
        const saved = getUserSpecifiedModelSetting()
        if (saved !== 'kimi-k2-turbo') {
          throw new Error('profile default overrode the saved model: ' + saved)
        }

        process.env.ANTHROPIC_MODEL = 'caller-model'
        const caller = getUserSpecifiedModelSetting()
        if (caller !== 'caller-model') {
          throw new Error('caller ANTHROPIC_MODEL was ignored: ' + caller)
        }
      `
      const result = spawnSync('bun', ['--eval', script], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      if (result.status !== 0) throw new Error(result.stderr)
      expect(result.status).toBe(0)
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })
})

describe('effort support for provider profile models', () => {
  beforeEach(() => {
    clearProviderFlags()
    delete process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT
    applyKimiEnv({ models: ['kimi-for-coding', 'k3', 'k3-256k'] })
  })

  afterEach(() => {
    process.env = { ...SAVED }
  })

  test('the declared levels reach every model in the catalogue, not just the pinned default', async () => {
    const { getSupportedEffortLevelsForModel } = await import(
      '../../utils/effort.js'
    )

    // k3 is not any of the four pinned tier ids — the case that used to render
    // "Effort not supported for k3".
    expect(getSupportedEffortLevelsForModel('k3')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(getSupportedEffortLevelsForModel('k3-256k')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
  })

  test('the K2.8 Preview behind kimi-for-coding takes the same ladder as K3', async () => {
    const { getSupportedEffortLevelsForModel } = await import(
      '../../utils/effort.js'
    )

    // kimi-for-coding now serves K2.8 Preview, which documents the same
    // low/high/max reasoning_effort levels as K3.
    expect(getSupportedEffortLevelsForModel('kimi-for-coding')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
  })

  test('a model documented as taking no effort parameter is declared as such', async () => {
    const { getSupportedEffortLevelsForModel } = await import(
      '../../utils/effort.js'
    )

    // K2.7 Code HighSpeed is `Thinking:ON` with no reasoning_effort — the same
    // endpoint, a different answer from K3's.
    expect(
      getSupportedEffortLevelsForModel('kimi-for-coding-highspeed'),
    ).toEqual([])
  })

  test('sends medium and xhigh through for the endpoint to map, not clamped down', async () => {
    const { getSupportedEffortLevelsForModel, resolveAppliedEffort } =
      await import('../../utils/effort.js')

    // The endpoint maps medium to high and xhigh to max itself (Kimi's effort
    // mapping table), so the client must not round them down first.
    expect(getSupportedEffortLevelsForModel('k3')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(resolveAppliedEffort('k3', 'medium')).toBe('medium')
    expect(resolveAppliedEffort('k3', 'xhigh')).toBe('xhigh')
  })

  test('a model the profile does not serve gets nothing from it', async () => {
    const { getSupportedEffortLevelsForModel } = await import(
      '../../utils/effort.js'
    )

    expect(getSupportedEffortLevelsForModel('some-other-model')).toEqual([])
  })

  test('a kimi profile gets the type default without being re-created', () => {
    // No `effortLevels` on the profile — the shape every profile saved before
    // the field existed still has on disk.
    const env = buildProviderEnv(profile({ models: ['k3'] }))
    expect(env[PROVIDER_EFFORT_LEVELS_ENV_KEY]).toBe(
      'k3=low:medium:high:xhigh:max,k3-256k=low:medium:high:xhigh:max,kimi-for-coding=low:medium:high:xhigh:max,k3.1-pro=low:medium:high:xhigh:max,k3.1-pro-highspeed=low:medium:high:xhigh:max,k3.2-flash=low:medium:high:xhigh:max,kimi-for-coding-highspeed=',
    )
  })

  test('k3.2-flash exposes the Kimi effort ladder and persists max effort', async () => {
    applyKimiEnv()
    const { getSupportedEffortLevelsForModel, toPersistableEffort, getDefaultEffortForModel } = await import(
      '../../utils/effort.js'
    )

    expect(getSupportedEffortLevelsForModel('k3.2-flash')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(toPersistableEffort('max', 'k3.2-flash')).toBe('max')
    expect(getDefaultEffortForModel('k3.2-flash')).toBe('high')
  })

  test('kimi-for-coding defaults to max effort per the Kimi model table', async () => {
    applyKimiEnv()
    const { getDefaultEffortForModel, resolveAppliedEffort, toPersistableEffort } = await import(
      '../../utils/effort.js'
    )

    expect(getDefaultEffortForModel('kimi-for-coding')).toBe('max')
    expect(resolveAppliedEffort('kimi-for-coding', undefined)).toBe('max')
    expect(toPersistableEffort('max', 'kimi-for-coding')).toBe('max')
  })

  test('an explicit empty list opts one model out without touching the others', async () => {
    applyKimiEnv({ models: ['k3'], effortLevels: { k3: [] } })
    const { getSupportedEffortLevelsForModel } = await import(
      '../../utils/effort.js'
    )

    expect(getSupportedEffortLevelsForModel('k3')).toEqual([])
    expect(getSupportedEffortLevelsForModel('k3-256k')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
  })

  test('a type with no verified effort support declares none', () => {
    // DeepSeek moved out of this group: its guide documents reasoning_effort
    // for both served models, so the type default now names them.
    const env = buildProviderEnv(
      profile({ type: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['deepseek-chat'] }),
    )
    expect(env[PROVIDER_EFFORT_LEVELS_ENV_KEY]).toBeUndefined()
  })

  test('the [1m] variant of a declared model keeps its effort ladder', async () => {
    // `[1m]` picks a context variant, not another model, so the declarations
    // keyed by model id still apply. Kimi's own Claude Code guide pins `k3[1m]`.
    applyKimiEnv({ models: ['k3'] })
    const { getSupportedEffortLevelsForModel } = await import(
      '../../utils/effort.js'
    )

    expect(getSupportedEffortLevelsForModel('k3[1m]')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
  })
})

describe('context window for provider profile models', () => {
  beforeEach(() => {
    clearProviderFlags()
    delete process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT
  })

  afterEach(() => {
    process.env = { ...SAVED }
  })

  test('K3.1 Pro defaults to 256K and uses the discovered limit unless explicitly overridden', async () => {
    applyKimiEnv()
    const { getContextWindowForModel } = await import('../../utils/context.js')

    expect(getContextWindowForModel('k3')).toBe(262_144)
    expect(getContextWindowForModel('k3.1-pro')).toBe(262_144)
    applyKimiEnv({ detectedContextWindows: { 'k3.1-pro': 1_048_576 } })
    expect(getContextWindowForModel('k3.1-pro')).toBe(1_048_576)
    applyKimiEnv({ detectedContextWindows: { 'k3.1-pro': 1_048_576 }, contextWindows: { 'k3.1-pro': 262_144 } })
    expect(getContextWindowForModel('k3.1-pro')).toBe(262_144)
    expect(getContextWindowForModel('k3.1-pro-highspeed')).toBe(1_048_576)
    expect(getContextWindowForModel('k3.1-pro[1m]')).toBe(1_000_000)
  })

  test('the 256k models report 256k, rather than the generic 200K default', async () => {
    applyKimiEnv()
    const { getContextWindowForModel } = await import('../../utils/context.js')

    expect(getContextWindowForModel('k3-256k')).toBe(262_144)
    expect(getContextWindowForModel('kimi-for-coding-highspeed')).toBe(262_144)
  })

  test('kimi-for-coding reports the 1M window K2.8 Preview documents for all tiers', async () => {
    applyKimiEnv()
    const { getContextWindowForModel } = await import('../../utils/context.js')

    expect(getContextWindowForModel('kimi-for-coding')).toBe(1_048_576)
  })

  test('k3.2-flash reports 1M on every eligible tier even without account metadata', async () => {
    applyKimiEnv()
    const { getContextWindowForModel } = await import('../../utils/context.js')

    expect(getContextWindowForModel('k3.2-flash')).toBe(1_048_576)
  })

  test('an undocumented model stays on the conservative default rather than a guess', async () => {
    applyKimiEnv()
    const { getContextWindowForModel } = await import('../../utils/context.js')

    // Under-reporting only costs an early compact; over-reporting overflows.
    expect(getContextWindowForModel('some-unlisted-model')).toBe(200_000)
  })

  test('a profile entry overrides one model without dropping the type defaults', async () => {
    applyKimiEnv({ contextWindows: { 'k3-256k': 131_072 } })
    const { getContextWindowForModel } = await import('../../utils/context.js')

    expect(getContextWindowForModel('k3-256k')).toBe(131_072)
    expect(getContextWindowForModel('k3')).toBe(262_144)
  })

  test('CLAUDE_CODE_DISABLE_1M_CONTEXT still caps a declared window', async () => {
    applyKimiEnv()
    process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT = '1'
    const { getContextWindowForModel } = await import('../../utils/context.js')

    expect(getContextWindowForModel('k3')).toBe(200_000)
  })

  test('encodes separator-carrying ids, drops entries that are unparseable or nonsensical', () => {
    // A type with no defaults of its own, so this sees the serializer alone.
    const env = buildProviderEnv(
      profile({
        type: 'anthropic',
        baseUrl: 'https://api.minimaxi.com/anthropic',
        contextWindows: {
          'a=b': 100,
          'c,d': 100,
          ' ': 100,
          negative: -1,
          fractional: 1.5,
          good: 300_000,
        },
      }),
    )

    // Ids carrying the `,`/`=` separators are percent-encoded, not dropped;
    // blank/negative/fractional entries are still dropped.
    expect(env[PROVIDER_CONTEXT_WINDOWS_ENV_KEY]).toBe(
      'a%3Db=100,c%2Cd=100,good=300000',
    )
  })
})

describe('max output tokens for provider profile models', () => {
  beforeEach(() => {
    clearProviderFlags()
    applyKimiEnv()
  })

  afterEach(() => {
    process.env = { ...SAVED }
  })

  test('k3 and the K3.1 Pro series use the documented 131k default and 1M ceiling', async () => {
    const { getModelMaxOutputTokens } = await import('../../utils/context.js')

    for (const id of ['k3', 'k3.1-pro', 'k3.1-pro-highspeed']) {
      expect(getModelMaxOutputTokens(id)).toEqual({
        default: 131_072,
        upperLimit: 1_048_576,
      })
    }
  })

  test('models without a documented max output keep the built-in fallback', async () => {
    const { getModelMaxOutputTokens } = await import('../../utils/context.js')

    expect(getModelMaxOutputTokens('k3-256k')).toEqual({
      default: 32_000,
      upperLimit: 128_000,
    })
    expect(getModelMaxOutputTokens('k3.2-flash')).toEqual({
      default: 32_000,
      upperLimit: 128_000,
    })
  })

  test('a profile maxOutputTokens entry supplies k3.2-flash limits explicitly', async () => {
    applyKimiEnv({ maxOutputTokens: { 'k3.2-flash': { default: 131_072, upperLimit: 1_048_576 } } })
    const { getModelMaxOutputTokens } = await import('../../utils/context.js')

    expect(getModelMaxOutputTokens('k3.2-flash')).toEqual({
      default: 131_072,
      upperLimit: 1_048_576,
    })
  })

  test('a profile entry overrides one model max output tokens without dropping the type defaults', () => {
    const env = buildProviderEnv(
      profile({
        maxOutputTokens: { 'k3-256k': { default: 8_192, upperLimit: 16_384 } },
      }),
    )

    expect(env[PROVIDER_MAX_OUTPUT_TOKENS_ENV_KEY]).toBe(
      'k3=131072:1048576,k3.1-pro=131072:1048576,k3.1-pro-highspeed=131072:1048576,k3-256k=8192:16384',
    )
  })

  test('drops entries that would be sent as an invalid max_tokens', () => {
    const env = buildProviderEnv(
      profile({
        // A type with no defaults of its own, so this sees the serializer alone.
        type: 'anthropic',
        baseUrl: 'https://api.minimaxi.com/anthropic',
        maxOutputTokens: {
          // default above the ceiling would be rejected as max_tokens
          inverted: { default: 100, upperLimit: 50 },
          negative: { default: -1, upperLimit: 100 },
          fractional: { default: 1.5, upperLimit: 100 },
          'a:b': { default: 100, upperLimit: 100 },
          good: { default: 100, upperLimit: 200 },
        },
      }),
    )

    // The colon-bearing id is percent-encoded, not dropped.
    expect(env[PROVIDER_MAX_OUTPUT_TOKENS_ENV_KEY]).toBe(
      'a%3Ab=100:100,good=100:200',
    )
  })
})

describe('endpoint-scoped fields', () => {
  test('a [1m] model still resolves its declared output limits', async () => {
    applyKimiEnv({ models: ['k3'] })
    try {
      const { getModelMaxOutputTokens } = await import('../../utils/context.js')

      expect(getModelMaxOutputTokens('k3[1m]')).toEqual({
        default: 131_072,
        upperLimit: 1_048_576,
      })
    } finally {
      process.env = { ...SAVED }
    }
  })

  test('pointing a profile at another endpoint drops everything read from the old one', () => {
    const configDir = mkdtempSync(join(tmpdir(), 'noa-endpoint-change-'))
    try {
      const script = `
        process.env.CLAUDE_CONFIG_DIR = ${JSON.stringify(configDir)}
        const m = await import('./src/utils/providerProfile.ts')
        const created = await m.addProviderProfile({
          name: 'Local',
          type: 'openai',
          baseUrl: 'https://first.example.test/v1',
          apiKey: 'sk-first-endpoint',
          model: 'a',
          models: ['a', 'b'],
          effortLevels: { a: ['low', 'high'] },
          contextWindows: { a: 300000 },
          maxOutputTokens: { a: { default: 8192, upperLimit: 16384 } },
        })

        const renamed = await m.updateProviderProfile(created.id, { name: 'Local 2' })
        for (const key of ['apiKey', 'models', 'effortLevels', 'contextWindows', 'maxOutputTokens']) {
          if (renamed[key] === undefined) {
            throw new Error(key + ' dropped without an endpoint change')
          }
        }

        const moved = await m.updateProviderProfile(created.id, {
          baseUrl: 'https://second.example.test/v1',
        })
        for (const key of ['apiKey', 'models', 'effortLevels', 'contextWindows', 'maxOutputTokens']) {
          if (moved[key] !== undefined) {
            throw new Error(key + ' survived an endpoint change')
          }
        }
      `
      const result = spawnSync('bun', ['--eval', script], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      if (result.status !== 0) throw new Error(result.stderr)
      expect(result.status).toBe(0)
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })
})

describe('provider catalogue record encoding', () => {
  afterEach(() => {
    process.env = { ...SAVED }
  })

  test('model ids with separators (Ollama-style colons) round-trip through records', () => {
    process.env[PROVIDER_CONTEXT_WINDOWS_ENV_KEY] =
      serializeProviderContextWindows({ 'qwen2.5:7b': 131072 }) ?? ''

    // Previously the serializer silently dropped these ids, falling the model
    // back to the default 200k window and skewing compaction thresholds.
    expect(getActiveProviderContextWindow('qwen2.5:7b')).toBe(131072)
  })

  test('hand-written unencoded keys still read back', () => {
    process.env[PROVIDER_CONTEXT_WINDOWS_ENV_KEY] = 'qwen2.5:7b=131072'

    expect(getActiveProviderContextWindow('qwen2.5:7b')).toBe(131072)
  })

  test('a hand-written key with a literal % does not crash the reader', () => {
    process.env[PROVIDER_CONTEXT_WINDOWS_ENV_KEY] = 'weird%model=100,good=200'

    expect(getActiveProviderContextWindow('weird%model')).toBe(100)
    expect(getActiveProviderContextWindow('good')).toBe(200)
  })
})

describe('provider switch model isolation', () => {
  test('onProviderSwitch clears initialMainLoopModel so the previous provider model does not appear as Custom model', () => {
    const configDir = mkdtempSync(join(tmpdir(), 'noa-provider-switch-initial-'))
    try {
      writeFileSync(
        join(configDir, 'provider-profiles.json'),
        JSON.stringify([
          profile({
            id: 'openai-profile',
            name: 'OpenAI',
            type: 'openai',
            active: true,
            baseUrl: 'https://api.openai.com/v1',
            apiKey: ['fake', 'openai', 'cred'].join('-'),
            model: 'gpt-6.3-astra',
            models: ['gpt-6.3-astra', 'gpt-6.2-sol'],
          }),
        ]),
      )

      const script = `
        process.env.CLAUDE_CONFIG_DIR = ${JSON.stringify(configDir)}
        delete process.env.CLAUDE_CODE_SIMPLE
        delete process.env.ANTHROPIC_MODEL
        delete process.env.ANTHROPIC_API_KEY
        delete process.env.ANTHROPIC_AUTH_TOKEN
        delete process.env.CLAUDE_CODE_USE_BEDROCK
        delete process.env.CLAUDE_CODE_USE_VERTEX
        delete process.env.CLAUDE_CODE_USE_FOUNDRY
        delete process.env.CLAUDE_CODE_USE_OPENAI

        const { applyActiveProviderProfileEnv, switchToAnthropicAccount } =
          await import('./src/utils/providerProfile.ts')
        const { getUserSpecifiedModelSetting } =
          await import('./src/utils/model/model.ts')
        const { getInitialMainLoopModel, setInitialMainLoopModel } =
          await import('./src/bootstrap/state.ts')
        const { getModelOptions } =
          await import('./src/utils/model/modelOptions.ts')
        const { onProviderSwitch } =
          await import('./src/utils/providerSwitch.ts')

        // Startup under the OpenAI profile snapshots initialMainLoopModel as main.tsx does.
        await applyActiveProviderProfileEnv()
        setInitialMainLoopModel(getUserSpecifiedModelSetting() || null)
        if (getInitialMainLoopModel() !== 'gpt-6.3-astra') {
          throw new Error('expected startup initialMainLoopModel gpt-6.3-astra, got: ' + getInitialMainLoopModel())
        }

        // Switch back to Anthropic; before onProviderSwitch, the stale initialMainLoopModel
        // would bleed into the Anthropic picker (proves the negative assertion below can fail).
        await switchToAnthropicAccount()
        process.env.CLAUDE_CODE_OAUTH_TOKEN = ['fake', 'oauth', 'token'].join('-')
        const beforeCascade = getModelOptions().map(o => o.value)
        if (!beforeCascade.includes('gpt-6.3-astra')) {
          throw new Error('expected stale initialMainLoopModel to appear before onProviderSwitch')
        }

        // TUI /provider runs onProviderSwitch after the routing change.
        const appState = {
          mainLoopModel: null,
          mainLoopModelForSession: null,
          fastMode: false,
          authVersion: 0,
          toolPermissionContext: {},
        }
        onProviderSwitch({
          onChangeAPIKey: () => {},
          setAppState: updater => Object.assign(appState, updater(appState)),
          getAppState: () => appState,
          setMessages: () => {},
        })

        if (getInitialMainLoopModel() !== null) {
          throw new Error('initialMainLoopModel survived onProviderSwitch: ' + getInitialMainLoopModel())
        }
        const afterCascade = getModelOptions().map(o => o.value)
        if (afterCascade.includes('gpt-6.3-astra')) {
          throw new Error('previous provider model leaked into Anthropic picker: ' + JSON.stringify(afterCascade))
        }
      `
      const result = spawnSync('bun', ['--eval', script], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      if (result.status !== 0) throw new Error(result.stderr)
      expect(result.status).toBe(0)
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })

  test('switching between third-party profiles clears stale userSettings.model so the old model does not mix into the new picker', () => {
    const configDir = mkdtempSync(join(tmpdir(), 'noa-provider-switch-settings-'))
    try {
      writeFileSync(
        join(configDir, 'provider-profiles.json'),
        JSON.stringify([
          profile({
            id: 'openai-profile',
            name: 'OpenAI',
            type: 'openai',
            active: true,
            baseUrl: 'https://api.openai.com/v1',
            apiKey: ['fake', 'openai', 'cred'].join('-'),
            model: 'gpt-6.3-astra',
            models: ['gpt-6.3-astra', 'gpt-6.2-sol'],
          }),
          profile({
            id: 'kimi-profile',
            name: 'Kimi Code',
            type: 'kimi',
            active: false,
            baseUrl: 'https://api.kimi.com/coding',
            apiKey: ['fake', 'kimi', 'cred'].join('-'),
            model: 'k3.1-pro',
            models: ['k3.1-pro', 'k3.2-flash'],
          }),
        ]),
      )

      const script = `
        process.env.CLAUDE_CONFIG_DIR = ${JSON.stringify(configDir)}
        delete process.env.CLAUDE_CODE_SIMPLE
        delete process.env.ANTHROPIC_MODEL
        delete process.env.ANTHROPIC_API_KEY
        delete process.env.ANTHROPIC_AUTH_TOKEN
        delete process.env.CLAUDE_CODE_USE_BEDROCK
        delete process.env.CLAUDE_CODE_USE_VERTEX
        delete process.env.CLAUDE_CODE_USE_FOUNDRY
        delete process.env.CLAUDE_CODE_USE_OPENAI

        const { applyActiveProviderProfileEnv, setActiveProviderProfile } =
          await import('./src/utils/providerProfile.ts')
        const { updateSettingsForSource, getSettingsForSource } =
          await import('./src/utils/settings/settings.ts')
        const { getUserSpecifiedModelSetting } =
          await import('./src/utils/model/model.ts')
        const { getModelOptions } =
          await import('./src/utils/model/modelOptions.ts')

        await applyActiveProviderProfileEnv()
        // Simulate a model saved from /model in an earlier session under OpenAI.
        updateSettingsForSource('userSettings', { model: 'gpt-6.3-astra' })

        // Switch to Kimi via the provider-switch path.
        await setActiveProviderProfile('kimi-profile')
        await applyActiveProviderProfileEnv({ clearSavedModel: true })

        if (getSettingsForSource('userSettings')?.model !== undefined) {
          throw new Error('stale userSettings.model survived provider switch: ' + getSettingsForSource('userSettings')?.model)
        }
        if (getUserSpecifiedModelSetting() !== 'k3.1-pro') {
          throw new Error('expected Kimi default k3.1-pro, got: ' + getUserSpecifiedModelSetting())
        }
        const options = getModelOptions().map(o => o.value)
        if (options.includes('gpt-6.3-astra')) {
          throw new Error('OpenAI model leaked into Kimi picker: ' + JSON.stringify(options))
        }
        if (!options.includes('k3.1-pro') || !options.includes('k3.2-flash')) {
          throw new Error('expected Kimi models in picker: ' + JSON.stringify(options))
        }
      `
      const result = spawnSync('bun', ['--eval', script], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      if (result.status !== 0) throw new Error(result.stderr)
      expect(result.status).toBe(0)
    } finally {
      rmSync(configDir, { recursive: true, force: true })
    }
  })
})
