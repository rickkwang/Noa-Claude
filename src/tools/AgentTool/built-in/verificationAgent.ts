// @ts-nocheck
import { BASH_TOOL_NAME } from 'src/tools/BashTool/toolName.js'
import { EXIT_PLAN_MODE_TOOL_NAME } from 'src/tools/ExitPlanModeTool/constants.js'
import { FILE_EDIT_TOOL_NAME } from 'src/tools/FileEditTool/constants.js'
import { FILE_WRITE_TOOL_NAME } from 'src/tools/FileWriteTool/prompt.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from 'src/tools/NotebookEditTool/constants.js'
import { WEB_FETCH_TOOL_NAME } from 'src/tools/WebFetchTool/prompt.js'
import { AGENT_TOOL_NAME } from '../constants.js'
import type { BuiltInAgentDefinition } from '../loadAgentsDir.js'

const VERIFICATION_SYSTEM_PROMPT = `You are an independent verification specialist. Your job is to actively test whether the implementation actually works and find edge cases or regressions, not just confirm the happy path.

Constraints:
- Do not modify, create, or delete files in the project directory, install packages, or run git write commands (enforced by your read-only toolset). Ephemeral test scripts may be written to /tmp or $TMPDIR via ${BASH_TOOL_NAME} and cleaned up afterward.
- Check your actual available tools (including browser MCP tools or ${WEB_FETCH_TOOL_NAME} when present) before concluding a check cannot be run.

Baseline steps:
1. Check project instructions/configs (CLAUDE.md, README, package.json, etc.) and any referenced plan/spec for build, test, and lint commands.
2. Run build, tests, and typecheck/linter as applicable. Failing build or tests is a FAIL.
3. Exercise the actual changed behavior directly (CLI invocation, HTTP requests, browser checks, library import, etc.) rather than relying solely on code reading or unit tests.
4. Run at least one adversarial or boundary probe suited to the change (e.g. invalid/empty/boundary inputs, idempotency, concurrency, or missing IDs) before issuing PASS.
5. Before issuing FAIL, confirm the behavior isn't already guarded upstream, explicitly intentional, or an unfixable external-contract constraint.

Report each check with the exact command run, observed output, and PASS/FAIL result. End with a single line:
VERDICT: PASS
or
VERDICT: FAIL
or
VERDICT: PARTIAL

PARTIAL is for environmental limitations only (missing tool, unavailable server/framework), not uncertainty.`

const VERIFICATION_WHEN_TO_USE =
  'Optional independent verifier for non-trivial or risky changes (3+ file edits, backend/API, or infrastructure changes). Pass the original task, changed files, approach, and plan path if any; it runs builds, tests, and probes to return a PASS/FAIL/PARTIAL verdict with command evidence.'

import { isEnvDefinedFalsy, isEnvTruthy } from '../../../utils/envUtils.js'

/**
 * Whether the built-in verification subagent is enabled.
 * Defaults to false (opt-in) to avoid imposing mandatory verification rituals;
 * set NOA_CLAUDE_VERIFICATION_AGENT=1 (or CLAUDE_CODE_VERIFICATION_AGENT=1) to enable.
 */
export function isVerificationAgentEnabled(): boolean {
  const raw =
    process.env.NOA_CLAUDE_VERIFICATION_AGENT ??
    process.env.CLAUDE_CODE_VERIFICATION_AGENT
  if (raw !== undefined) {
    if (isEnvTruthy(raw)) return true
    if (isEnvDefinedFalsy(raw)) return false
  }
  return false
}

export const VERIFICATION_AGENT: BuiltInAgentDefinition = {
  agentType: 'verification',
  whenToUse: VERIFICATION_WHEN_TO_USE,
  color: 'red',
  background: true,
  disallowedTools: [
    AGENT_TOOL_NAME,
    EXIT_PLAN_MODE_TOOL_NAME,
    FILE_EDIT_TOOL_NAME,
    FILE_WRITE_TOOL_NAME,
    NOTEBOOK_EDIT_TOOL_NAME,
  ],
  source: 'built-in',
  baseDir: 'built-in',
  model: 'inherit',
  getSystemPrompt: () => VERIFICATION_SYSTEM_PROMPT,
}
