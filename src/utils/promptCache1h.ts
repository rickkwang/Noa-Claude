// @ts-nocheck
import { isEnvTruthy } from './envUtils.js'
import { getPromptCache1hPolicy } from './promptCache1hEnv.js'
import {
  getDefaultOpusModel,
  getMainLoopModel,
  getDefaultSonnetModel,
  getSmallFastModel,
  isSameModel,
} from './model/model.js'

export function getPromptCachingEnabled(model?: string): boolean {
  // Global disable takes precedence
  if (isEnvTruthy(process.env.DISABLE_PROMPT_CACHING)) return false

  if (
    isEnvTruthy(process.env.DISABLE_PROMPT_CACHING_HAIKU) &&
    isSameModel(model ?? getMainLoopModel(), getSmallFastModel())
  ) {
    return false
  }
  if (
    isEnvTruthy(process.env.DISABLE_PROMPT_CACHING_SONNET) &&
    isSameModel(model ?? getMainLoopModel(), getDefaultSonnetModel())
  ) {
    return false
  }
  if (
    isEnvTruthy(process.env.DISABLE_PROMPT_CACHING_OPUS) &&
    isSameModel(model ?? getMainLoopModel(), getDefaultOpusModel())
  ) {
    return false
  }
  return true
}

export function getPromptCache1hDiagnostic(
  querySource?: string,
  model?: string,
) {
  if (!getPromptCachingEnabled(model)) {
    return {
      enabled: false,
      reason: 'prompt_caching_disabled',
    }
  }

  return getPromptCache1hPolicy(querySource)
}
