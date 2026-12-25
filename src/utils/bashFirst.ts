import {
  hasFable51PromptBundle,
  hasOpus55PromptBundle,
  hasOpus56PromptBundle,
} from '../constants/systemPromptCompact.js'
import { toolMatchesName, type Tools } from '../Tool.js'
import { BASH_TOOL_NAME } from '../tools/BashTool/toolName.js'
import { FILE_EDIT_TOOL_NAME } from '../tools/FileEditTool/constants.js'
import { FILE_WRITE_TOOL_NAME } from '../tools/FileWriteTool/prompt.js'
import { isEnvTruthy } from './envUtils.js'

// Upstream forces the Bash-first steer only for models whose manifest declares
// `opus_5_5_prompt_bundle`, `opus_5_6_prompt_bundle` or
// `fable_5_1_prompt_bundle`; its Opus 5 cohort is a GrowthBook rollout that
// defaults off. Every other model, including untrusted third-party identities,
// gets no steer unless the env override asks for it.
function isBashFirstEnabled(model: string | undefined): boolean {
  const override =
    process.env.NOA_CLAUDE_BASH_FIRST ?? process.env.CLAUDE_CODE_THRIFTY_SONIC
  if (override !== undefined) return isEnvTruthy(override)
  return (
    hasOpus55PromptBundle(model) ||
    hasOpus56PromptBundle(model) ||
    hasFable51PromptBundle(model)
  )
}

/** Whether an agent with this model and tool set can get the Bash-first steer. */
export function supportsBashFirst(
  model: string | undefined,
  tools: Tools,
): boolean {
  return (
    isBashFirstEnabled(model) &&
    tools.some(tool => toolMatchesName(tool, BASH_TOOL_NAME)) &&
    tools.some(
      tool =>
        toolMatchesName(tool, FILE_EDIT_TOOL_NAME) ||
        toolMatchesName(tool, FILE_WRITE_TOOL_NAME),
    )
  )
}

/**
 * Whether the Bash-first steer applies to this request. The steer attachment
 * and the Bash description both read it, so the description never tells the
 * model to avoid the commands the steer recommends.
 */
export function isBashFirstActive(
  mode: string,
  model: string | undefined,
  tools: Tools,
): boolean {
  return (
    (mode === 'auto' || mode === 'bypassPermissions') &&
    supportsBashFirst(model, tools)
  )
}
