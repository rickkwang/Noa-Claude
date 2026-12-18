// @ts-nocheck
import type { Command } from '../../commands.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import {
  buildDoctorPromptAuditPrompt,
  DOCTOR_PROMPT,
} from './doctorPrompt.js'

// `/doctor` (alias `/checkup`) is an agentic health check: it drives the model
// through a fixed set of read-only checks (installation health, unused
// skills/MCP servers/plugins, bloated or duplicated memory files, slow hooks,
// context-heavy extensions, version, permission-mode + allowlist tuning,
// safety guardrails) and then proposes fixes gated behind confirmation.
// `/doctor prompt-audit [<path>]` runs a focused audit of loaded prompt/memory
// configuration only.
const doctor: Command = {
  type: 'prompt',
  name: 'doctor',
  aliases: ['checkup'],
  description:
    'Health-check your Noa Claude setup and fix issues: installation, unused extensions, duplicated or bloated memory files, slow hooks, version, permissions, safety guardrails',
  isEnabled: () => !isEnvTruthy(process.env.DISABLE_DOCTOR_COMMAND),
  // User-invocable only — this runs a wide read-only scan and proposes edits,
  // so it should be triggered deliberately, never auto-dispatched by the model.
  disableModelInvocation: true,
  userInvocable: true,
  contentLength: DOCTOR_PROMPT.length,
  progressMessage: 'running checkup',
  source: 'builtin',
  argumentHint: '[prompt-audit [<path>] | optional extra instructions]',
  async getPromptForCommand(args: string) {
    const trimmed = args?.trim() ?? ''
    if (
      trimmed === 'prompt-audit' ||
      trimmed.startsWith('prompt-audit ') ||
      trimmed.startsWith('prompt-audit\t')
    ) {
      const targetPath = trimmed.slice('prompt-audit'.length).trim() || undefined
      return [{ type: 'text', text: buildDoctorPromptAuditPrompt(targetPath) }]
    }
    let text = DOCTOR_PROMPT
    if (trimmed) {
      text += `\n\n## Additional instructions from the user\n\n${trimmed}`
    }
    return [{ type: 'text', text }]
  },
}

export default doctor
