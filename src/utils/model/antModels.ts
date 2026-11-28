/**
 * Internal model override compatibility stub.
 * Noa does not ship unreleased internal model overrides.
 */

export type AntModel = {
  model: string
  aliases?: string[]
  defaultEffort?: string
}

export type AntModelOverrideConfig = {
  antModels?: AntModel[]
  defaultModel?: string
  defaultSystemPromptSuffix?: string
  defaultEffort?: string
}

export function getAntModelOverrideConfig(): AntModelOverrideConfig | null {
  return null
}

export function getAntModels(): AntModel[] {
  return []
}

export function resolveAntModel(_model: string): AntModel | null {
  return null
}
