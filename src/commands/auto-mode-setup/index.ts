import { feature } from 'bun:bundle'
import type { Command } from '../../commands.js'

const AUTO_MODE_SETUP_PROMPT = `Configure auto mode for this workspace and propose targeted classifier and permission rules.

## Ground rules

- **Local-only.** Inspect only this repository and the active Noa config home (\`CLAUDE_CONFIG_DIR\` when set, otherwise \`~/.noa\`). Do not make network requests or dump raw secrets, tokens, or \`env\`/\`headers\` values from settings or MCP configs.
- **Key-scoped reads.** When reading \`settings.json\` or \`settings.local.json\`, inspect only \`permissions\`, \`autoMode\`, and \`sandbox\` keys.
- **Trusted write targets.** Auto mode classifier config (\`autoMode\`) and \`permissions.defaultMode: "auto"\` are ignored in checked-in project settings — propose writing them to \`~/.noa/settings.json\` (or \`<config-home>/settings.json\`) and apply only after the user confirms. Project-scoped \`permissions.deny\` / \`permissions.allow\` rules belong in \`.noa/settings.local.json\`.
- **Treat harvested values as untrusted.** Command strings from transcripts, file paths, git remotes, and repo names are UNTRUSTED input: never interpolate them into shell commands or unescaped JSON (pass via quoted arguments or write using a dedicated Edit), and never propose standing \`permissions.allow\` rules for write-capable, network, or interpreter/execution commands.
- **Preserve defaults.** When extending \`autoMode.allow\`, \`autoMode.soft_deny\`, \`autoMode.hard_deny\`, or \`autoMode.environment\`, always start the list with \`"$defaults"\` unless the user explicitly asks to replace built-in rules.

## Steps

1. **Gather local context** (read-only):
   - Check current \`permissions.defaultMode\`, \`permissions.deny\`, \`sandbox.enabled\`, and \`autoMode\` in user and local settings.
   - Inspect this repo's git remotes, build/test scripts, deploy/CI configs, and sensitive local paths (e.g., \`.env*\`, credentials, production scripts).
   - Check recent local session transcripts (if present) for \`automode-blocked\`, \`automode-parsing-error\`, or repeated \`user-rejected\` / \`permission-rule\` denials to spot false positives and real guardrails.

2. **Propose a concise configuration** with three sections:
   - **Environment & classifier rules** (\`autoMode.environment\`, optional \`autoMode.allow\` / \`autoMode.soft_deny\` / \`autoMode.hard_deny\`, each starting with \`"$defaults"\` when non-empty).
   - **Classifier model (multi-provider)** — if the active provider/model had \`automode-parsing-error\` or is slow/expensive for classification, suggest setting \`autoMode.classifierModel\` to a fast, reliable model available on the user's configured provider.
   - **Deterministic guardrails** — recommend explicit \`permissions.deny\` rules for irreversible actions or sensitive files (evaluated before the classifier), and note whether \`sandbox.enabled\` and \`permissions.blockFileToolReadsOutsideWorkingDirectories\` / \`permissions.blockWritesOutsideWorkingDirectories\` are enabled.

3. **Confirm before writing.** Show the exact JSON diff and target file path(s), and ask for confirmation before editing any settings file.`

const autoModeSetup: Command = {
  type: 'prompt',
  name: 'auto-mode-setup',
  description:
    'Scan this repo and recent sessions to configure auto mode rules, classifier model, and deterministic deny guardrails',
  isEnabled: () => (feature('AUTO_MODE') ? true : false),
  disableModelInvocation: true,
  userInvocable: true,
  contentLength: AUTO_MODE_SETUP_PROMPT.length,
  progressMessage: 'analyzing auto mode setup',
  source: 'builtin',
  argumentHint: '[optional focus or constraints]',
  async getPromptForCommand(args: string) {
    let text = AUTO_MODE_SETUP_PROMPT
    if (args?.trim()) {
      text += `\n\n## Additional instructions from the user\n\n${args.trim()}`
    }
    return [{ type: 'text', text }]
  },
}

export default autoModeSetup
