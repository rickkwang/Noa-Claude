import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  clearBetasCaches,
  modelCanReturnSchemaEnforcementFailure,
  modelEnforcesThinkingPrefixBinding,
  modelRejectsForcedToolChoice,
  modelSupportsStructuredOutputs,
} from '../../utils/betas.js'
import { getModelMaxOutputTokens } from '../../utils/context.js'
import {
  getApiDefaultEffortForModel,
  getDefaultEffortForModel,
  getSupportedEffortLevelsForModel,
} from '../../utils/effort.js'
import { getVertexRegionForModel } from '../../utils/envUtils.js'
import { getFastModeModel, isFastModeSupportedByModel } from '../../utils/fastMode.js'
import { hasNative1mContext } from '../../utils/model/native1m.js'
import {
  firstPartyNameToCanonical,
  getDefaultOpusModel,
  getMarketingNameForModel,
} from '../../utils/model/model.js'
import { getModelFallbackSuggestionForTesting } from '../../utils/model/validateModel.js'
import { getModelCosts, getOpusCostTierForModel } from '../../utils/modelCost.js'
import {
  getActionCautionSection,
  getBuiltInPromptCapabilities,
  hasOpus55PromptBundle,
  hasOpus56PromptBundle,
} from '../../constants/systemPromptCompact.js'
import { getKnowledgeCutoff } from '../../constants/systemPromptEnvHelpers.js'
import {
  modelRequiresExplicitThinkingDisable,
  modelSupportsAdaptiveThinking,
  modelThinkingCannotBeDisabled,
} from '../../utils/thinking.js'

const SAVED = { ...process.env }

beforeEach(() => {
  delete process.env.CLAUDE_CODE_USE_BEDROCK
  delete process.env.CLAUDE_CODE_USE_VERTEX
  delete process.env.CLAUDE_CODE_USE_FOUNDRY
  delete process.env.CLAUDE_CODE_USE_OPENAI
  delete process.env.ANTHROPIC_BASE_URL
  delete process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  delete process.env.CLOUD_ML_REGION
  delete process.env.VERTEX_REGION_CLAUDE_5_6_OPUS
  delete process.env.VERTEX_REGION_CLAUDE_5_5_OPUS
})

afterEach(() => {
  process.env = { ...SAVED }
  clearBetasCaches()
})

const OPUS_56 = 'claude-opus-5-6'

describe('Opus 5.6 identity', () => {
  test("canonicalizes separately from Opus 5 and Opus 5.5 (both are prefixes)", () => {
    expect(firstPartyNameToCanonical(OPUS_56)).toBe(OPUS_56)
    expect(firstPartyNameToCanonical('us.anthropic.claude-opus-5-6')).toBe(
      OPUS_56,
    )
    expect(firstPartyNameToCanonical('claude-opus-5-5')).toBe(
      'claude-opus-5-5',
    )
    expect(firstPartyNameToCanonical('claude-opus-5')).toBe('claude-opus-5')
  })

  test('is the default Opus alias and has its own marketing name', () => {
    expect(getDefaultOpusModel()).toBe(OPUS_56)
    expect(getMarketingNameForModel(OPUS_56)).toBe('Opus 5.6')
  })

  test('reports the October 2026 knowledge cutoff (upstream 2.1.354)', () => {
    expect(getKnowledgeCutoff(OPUS_56)).toBe('October 2026')
    expect(getKnowledgeCutoff('claude-opus-5-5')).toBe('June 2026')
  })
})

describe('Opus 5.6 request surface', () => {
  test('thinking cannot be disabled, and is never sent as disabled', () => {
    expect(modelThinkingCannotBeDisabled(OPUS_56)).toBe(true)
    expect(modelRequiresExplicitThinkingDisable(OPUS_56)).toBe(false)
    expect(modelSupportsAdaptiveThinking(OPUS_56)).toBe(true)
  })

  test('rejects forced tool_choice and binds thinking to the prefix', () => {
    expect(modelRejectsForcedToolChoice(OPUS_56)).toBe(true)
    expect(modelEnforcesThinkingPrefixBinding(OPUS_56)).toBe(true)
  })

  test('schema enforcement failure is possible and gates streaming tools', () => {
    expect(modelCanReturnSchemaEnforcementFailure(OPUS_56)).toBe(true)
    expect(modelCanReturnSchemaEnforcementFailure('claude-opus-5-5')).toBe(
      false,
    )
  })

  test('full effort ladder; API default is medium', () => {
    expect(getSupportedEffortLevelsForModel(OPUS_56)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(getDefaultEffortForModel(OPUS_56)).toBe('medium')
    expect(getApiDefaultEffortForModel(OPUS_56)).toBe('medium')
  })

  test('128K output, native 1M, structured outputs, no fast mode', () => {
    expect(getModelMaxOutputTokens(OPUS_56)).toEqual({
      default: 128_000,
      upperLimit: 128_000,
    })
    expect(hasNative1mContext(OPUS_56)).toBe(true)
    expect(modelSupportsStructuredOutputs(OPUS_56)).toBe(true)
    // Opus 5.6 does not support fast mode; the fast-mode route pins Opus 5.5.
    expect(isFastModeSupportedByModel(OPUS_56)).toBe(false)
    expect(isFastModeSupportedByModel('claude-opus-5-5')).toBe(true)
    expect(getFastModeModel()).toBe('claude-opus-5-5')
  })

  test('lean prompt head without Opus 5 or Fable bundles, with its own Opus 5.6 bundle', () => {
    expect(getBuiltInPromptCapabilities(OPUS_56)).toEqual({
      leanPrompt: true,
      opus5PromptBundle: false,
      fable5Mitigations: false,
      fable51PromptBundle: false,
      fable52PromptBundle: false,
      haiku55EarlyStopping: false,
    })
    expect(hasOpus56PromptBundle(OPUS_56)).toBe(true)
    expect(hasOpus56PromptBundle('claude-opus-5-5')).toBe(false)
    expect(hasOpus55PromptBundle(OPUS_56)).toBe(false)
    expect(getActionCautionSection(OPUS_56)).toStartWith(
      'Sending content to an external service publishes it;',
    )
  })
})

describe('Opus 5.6 pricing', () => {
  test('$4/$20 with $0.20 cache reads; no fast-mode tier', () => {
    const costs = getModelCosts(OPUS_56, {
      input_tokens: 0,
      output_tokens: 0,
    } as never)
    expect(costs.inputTokens).toBe(4)
    expect(costs.outputTokens).toBe(20)
    expect(costs.promptCacheWriteTokens).toBe(5)
    expect(costs.promptCacheReadTokens).toBe(0.2)
    expect(getOpusCostTierForModel(OPUS_56, true).inputTokens).toBe(4)
  })
})

describe('Opus 5.6 third-party routing', () => {
  test('falls back to Opus 5.5', () => {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    expect(getModelFallbackSuggestionForTesting(OPUS_56)).toContain(
      'claude-opus-5-5',
    )
  })

  test('Vertex region override uses the per-generation variable', () => {
    process.env.VERTEX_REGION_CLAUDE_5_6_OPUS = 'europe-west1'
    expect(getVertexRegionForModel(OPUS_56)).toBe('europe-west1')
    delete process.env.VERTEX_REGION_CLAUDE_5_6_OPUS
    delete process.env.CLOUD_ML_REGION
    expect(getVertexRegionForModel(OPUS_56)).toBe('us-east5')
    // A region chosen for Opus 5.5 carries over.
    process.env.VERTEX_REGION_CLAUDE_5_5_OPUS = 'eu'
    expect(getVertexRegionForModel(OPUS_56)).toBe('eu')
  })
})
