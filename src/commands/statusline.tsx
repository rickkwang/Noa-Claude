// @ts-nocheck
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/index.mjs';
import { join } from 'path';
import type { Command } from '../commands.js';
import { AGENT_TOOL_NAME } from '../tools/AgentTool/constants.js';
import { getClaudeConfigDisplayDir, getClaudeConfigHomeDir } from '../utils/envUtils.js';
const statusline = {
  type: 'prompt',
  get description() {
    return `Set up Noa Claude's status line UI (settings in ${getClaudeConfigDisplayDir()}/settings.json)`;
  },
  contentLength: 0,
  // Dynamic content
  aliases: [],
  name: 'statusline',
  progressMessage: 'setting up statusLine',
  get allowedTools() {
    return [
      AGENT_TOOL_NAME,
      'Read(~/**)',
      `Edit(${join(getClaudeConfigHomeDir(), 'settings.json')})`,
    ];
  },
  source: 'builtin',
  disableNonInteractive: true,
  // Setup rewrites user settings; only an explicit /statusline should start it.
  disableModelInvocation: true,
  async getPromptForCommand(args): Promise<ContentBlockParam[]> {
    const prompt = args.trim() || 'Configure my statusLine from my shell PS1 configuration';
    return [{
      type: 'text',
      text: `Create an ${AGENT_TOOL_NAME} with subagent_type "statusline-setup" and the prompt "${prompt}"`
    }];
  }
} satisfies Command;
export default statusline;
