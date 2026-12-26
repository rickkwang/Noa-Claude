// @ts-nocheck
// Background memory consolidation. Fires the /dream prompt as a forked
// subagent when time-gate passes AND enough sessions have accumulated.
//
// Gate order (cheapest first):
//   1. Time: hours since lastConsolidatedAt >= minHours (one stat)
//   2. Sessions: transcript count with mtime > lastConsolidatedAt >= minSessions
//   3. Lock: no other process mid-consolidation
//
// State is closure-scoped inside initAutoDream() rather than module-level
// (tests call initAutoDream() in beforeEach for a fresh closure).

import { readdir } from 'fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'path'
import type { REPLHookContext } from '../../utils/hooks/postSamplingHooks.js'
import {
  createCacheSafeParams,
  runForkedAgent,
} from '../../utils/forkedAgent.js'
import {
  createUserMessage,
  createMemorySavedMessage,
  createSystemMessage,
  getLastAssistantMessage,
} from '../../utils/messages.js'
import {
  checkRuleBasedPermissions,
  permissionRuleSourceDisplayString,
} from '../../utils/permissions/permissions.js'
import { permissionRuleValueToString } from '../../utils/permissions/permissionRuleParser.js'
import type { Message } from '../../types/message.js'
import { logForDebugging } from '../../utils/debug.js'
import type { ToolUseContext } from '../../Tool.js'
import { isAutoMemoryEnabled, getAutoMemPath } from '../../memdir/paths.js'
import {
  isAutoDreamEnabled,
  getAutoDreamModel,
  setAutoDreamRunning,
} from './config.js'
import { getInitialSettings } from '../../utils/settings/settings.js'
import { getProjectDir } from '../../utils/sessionStorage.js'
import {
  getOriginalCwd,
  getSessionId,
  isPersonalSession,
} from '../../bootstrap/state.js'
import {
  createAutoMemCanUseTool,
  findMemoryWriteBlockRule,
} from '../extractMemories/extractMemories.js'
import { ENTRYPOINT_NAME } from '../../memdir/memdir.js'
import { BASH_TOOL_NAME } from '../../tools/BashTool/toolName.js'
import { FILE_READ_TOOL_NAME } from '../../tools/FileReadTool/prompt.js'
import { GREP_TOOL_NAME } from '../../tools/GrepTool/prompt.js'
import { GLOB_TOOL_NAME } from '../../tools/GlobTool/prompt.js'
import { buildConsolidationPrompt } from './consolidationPrompt.js'
import {
  readLastConsolidatedAt,
  listSessionsTouchedSince,
  tryAcquireConsolidationLock,
  rollbackConsolidationLock,
} from './consolidationLock.js'
import {
  DreamTask,
  registerDreamTask,
  addDreamTurn,
  completeDreamTask,
  failDreamTask,
  isDreamTask,
} from '../../tasks/DreamTask/DreamTask.js'
import { FILE_EDIT_TOOL_NAME } from '../../tools/FileEditTool/constants.js'
import { FILE_WRITE_TOOL_NAME } from '../../tools/FileWriteTool/prompt.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { tryParseShellCommand } from '../../utils/bash/shellQuote.js'

// Cap on session ids embedded in the prompt. Header still shows the true
// count; this only bounds the inline bullet list to keep prompt size sane
// under heavy use.
const MAX_SESSION_IDS_IN_PROMPT = 30

// When the time gate passes but the session gate doesn't, the lock mtime doesn't
// advance, so the time gate keeps passing every turn. Throttle the session scan.
const SESSION_SCAN_INTERVAL_MS = 10 * 60 * 1000

// Dream may delete top-level topic files with `rm -f`; everything else in Bash
// stays read-only.
const DREAM_DELETABLE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/

// Built on call: a module cycle can load this file before ENTRYPOINT_NAME is set.
const dreamDeleteRule = () =>
  `\`rm -f\` of top-level \`.md\` files in the memory directory, given as absolute paths or bare file names. Run it as a command of its own: no \`cd\`, \`&&\`, globs, variables or subfolders. \`${ENTRYPOINT_NAME}\` cannot be deleted; overwrite it instead`

/** Absolute paths a permitted delete command names, or null if it is not one. */
function parseDreamDeletePaths(
  command: unknown,
  memoryRoot: string,
): string[] | null {
  // The parser turns an unset variable into an empty string, which would
  // silently change the file name, so expansions are refused up front.
  if (typeof command !== 'string' || /[\r\n$`]/.test(command)) return null
  const parsed = tryParseShellCommand(command)
  if (!parsed.success) return null
  const [cmd, ...args] = parsed.tokens
  if (cmd !== 'rm') return null
  if (args[0] === '-f') args.shift()
  if (args[0] === '--') args.shift()
  if (args.length === 0) return null
  const root = resolve(memoryRoot)
  const paths: string[] = []
  for (const arg of args) {
    // Operators, globs and comments parse to objects.
    if (typeof arg !== 'string') return null
    const path = isAbsolute(arg) ? resolve(arg) : join(root, arg)
    const name = isAbsolute(arg) ? basename(path) : arg
    if (
      dirname(path) !== root ||
      !DREAM_DELETABLE_FILE.test(name) ||
      // `memory.md` is the same file on a case-insensitive disk.
      name.toLowerCase() === ENTRYPOINT_NAME.toLowerCase()
    ) {
      return null
    }
    paths.push(path)
  }
  return paths
}

// Rewritten to absolute paths because Bash runs in the project cwd, where a
// bare `rm x.md` could hit a project file.
export function rewriteDreamDeleteCommand(
  command: unknown,
  memoryRoot: string,
): string | null {
  const paths = parseDreamDeletePaths(command, memoryRoot)
  if (paths === null) return null
  const quoted = paths.map(path => `'${path.replace(/'/g, `'\\''`)}'`)
  return `rm -f -- ${quoted.join(' ')}`
}

// SDK and headless `-p` hosts.
const DREAM_BLOCKED_ENTRYPOINTS = new Set(['sdk-ts', 'sdk-py', 'sdk-cli'])

export function dreamEntrypointBlocked(
  entrypoint: string | undefined,
): boolean {
  return entrypoint !== undefined && DREAM_BLOCKED_ENTRYPOINTS.has(entrypoint)
}

// Reads outside the working directory are blocked when the user set
// permissions.blockReadsOutsideWorkingDirectories. The dream still needs its
// memory directory and the project's transcripts, which live outside cwd.
const READ_PATH_KEY: Record<string, string> = {
  [FILE_READ_TOOL_NAME]: 'file_path',
  [GREP_TOOL_NAME]: 'path',
  [GLOB_TOOL_NAME]: 'path',
}

function isOutsideAllowedReadRoots(
  tool,
  input,
  memoryRoot: string,
  transcriptDir: string,
): boolean {
  const key = READ_PATH_KEY[tool.name]
  const target = key ? input[key] : undefined
  if (typeof target !== 'string') return false
  const abs = resolve(getOriginalCwd(), target)
  return ![getOriginalCwd(), memoryRoot, transcriptDir].some(
    root => abs === resolve(root) || abs.startsWith(resolve(root) + sep),
  )
}

export function createDreamCanUseTool(memoryRoot: string, toolUseContext) {
  const baseCanUseTool = createAutoMemCanUseTool(memoryRoot)
  return async (tool, input, ...rest) => {
    // /pause-memory (or a settings change) mid-run: stop writing. Checked per
    // call, not only at gate time, so an in-flight dream stops too.
    if (!isAutoMemoryEnabled()) {
      return {
        behavior: 'deny' as const,
        message: 'auto-memory was paused during this dream; the call is denied',
        decisionReason: { type: 'other' as const, reason: 'memory_paused' },
      }
    }
    // A PreToolUse hook asked for confirmation. Headless there is no one to
    // answer, and the memory allow-list must not override the hook.
    const forceDecision = rest[3]
    if (forceDecision !== undefined) {
      return {
        behavior: 'deny' as const,
        message:
          'a PreToolUse hook requires confirmation for this call, and the memory agent runs headless with no user to answer — the call is denied',
        decisionReason: { type: 'other' as const, reason: 'hook_ask' },
      }
    }
    // Rewrite before the rule check, so deny/ask rules see the command that
    // will actually run.
    const rewrittenCommand =
      tool.name === BASH_TOOL_NAME
        ? rewriteDreamDeleteCommand(input.command, memoryRoot)
        : null
    const effectiveInput =
      rewrittenCommand !== null
        ? { ...input, command: rewrittenCommand }
        : input
    // User deny/ask rules apply to every call; headless, an ask can only be denied.
    let ruleDecision
    try {
      ruleDecision = await checkRuleBasedPermissions(
        tool,
        effectiveInput,
        toolUseContext,
      )
    } catch (e: unknown) {
      logForDebugging(`[autoDream] rule check failed: ${(e as Error).message}`)
      return {
        behavior: 'deny' as const,
        message: 'could not evaluate permission rules; failing closed',
        decisionReason: { type: 'other' as const, reason: 'rule_check_failed' },
      }
    }
    if (ruleDecision) {
      // Allow the strictly-validated memory deletion command in Personal sessions
      // where `permissions.ask: ["Bash"]` guards interactive shell use, while
      // still honoring explicit deny rules.
      if (
        !(
          rewrittenCommand !== null &&
          isPersonalSession() &&
          ruleDecision.behavior === 'ask'
        )
      ) {
        return {
          behavior: 'deny' as const,
          message: ruleDecision.message,
          decisionReason: ruleDecision.decisionReason,
        }
      }
    }
    const blocksOutsideReads =
      toolUseContext.getAppState().toolPermissionContext
        .blockReadsOutsideWorkingDirectories === true
    if (
      blocksOutsideReads &&
      isOutsideAllowedReadRoots(
        tool,
        input,
        memoryRoot,
        getProjectDir(getOriginalCwd()),
      )
    ) {
      return {
        behavior: 'deny' as const,
        message:
          'reads outside the working directory are blocked (permissions.blockReadsOutsideWorkingDirectories)',
        decisionReason: { type: 'other' as const, reason: 'read_block' },
      }
    }
    if (rewrittenCommand !== null) {
      return { behavior: 'allow' as const, updatedInput: effectiveInput }
    }
    const decision = await baseCanUseTool(tool, input, ...rest)
    if (tool.name === BASH_TOOL_NAME && decision.behavior === 'deny') {
      return {
        ...decision,
        message: `Only read-only shell commands are permitted in this run, plus ${dreamDeleteRule()}.`,
      }
    }
    return decision
  }
}

export function selectDreamSessions(
  touchedSessionIds: readonly string[],
  currentSessionId: string,
  minSessions: number,
  personal: boolean,
): { pass: boolean; sessionIds: string[] } {
  const otherSessions = touchedSessionIds.filter(id => id !== currentSessionId)
  if (otherSessions.length >= minSessions) {
    return { pass: true, sessionIds: otherSessions }
  }
  // Personal chats are often a single long-lived main session, so excluding
  // the current session would starve GC indefinitely once minHours passes.
  if (personal && touchedSessionIds.includes(currentSessionId)) {
    return { pass: true, sessionIds: [currentSessionId, ...otherSessions] }
  }
  return { pass: false, sessionIds: otherSessions }
}

const DEFAULT_MIN_HOURS = 24
const DEFAULT_MIN_SESSIONS = 3

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined
}

function getThresholds(): { minHours: number; minSessions: number } {
  const settings = getInitialSettings()
  return {
    minHours: positiveNumber(settings.autoDreamMinHours) ?? DEFAULT_MIN_HOURS,
    minSessions:
      positiveNumber(settings.autoDreamMinSessions) ?? DEFAULT_MIN_SESSIONS,
  }
}

function isGateOpen(): boolean {
  if (
    dreamEntrypointBlocked(process.env.CLAUDE_CODE_ENTRYPOINT) &&
    !isPersonalSession() &&
    // A host that keeps the session open (the desktop app) opts in for it.
    !isEnvTruthy(process.env.NOA_CLAUDE_HOST_MEMORY_EXTRACT)
  ) {
    return false
  }
  if (!isAutoMemoryEnabled()) return false
  return isAutoDreamEnabled()
}

type AppendSystemMessageFn = NonNullable<ToolUseContext['appendSystemMessage']>

let runner:
  | ((
      context: REPLHookContext,
      appendSystemMessage?: AppendSystemMessageFn,
    ) => Promise<void>)
  | null = null

// Flags stale runner instances so they exit early. When initAutoDream()
// is called again (e.g., test setup), the old runner's async operations will
// see this flag and bail out before calling setAppState on a stale closure.
let activeRunnerState: { stale: boolean } | null = null
let drainer: (timeoutMs?: number) => Promise<void> = async () => {}
let tracker: (p: Promise<void>) => Promise<void> = p => p

/**
 * Call once at startup (from backgroundHousekeeping alongside
 * initExtractMemories), or per-test in beforeEach for a fresh closure.
 */
export function initAutoDream(): void {
  // Mark any existing runner as stale so its async operations exit early
  // instead of calling setAppState on a now-orphaned closure. Each runner
  // checks its own state object, so the new runner is not affected.
  if (activeRunnerState) activeRunnerState.stale = true
  const runnerState = { stale: false }
  activeRunnerState = runnerState
  setAutoDreamRunning(false)

  let lastSessionScanAt = 0
  let permissionNoticeShown = false
  const inFlightDreams = new Set<Promise<void>>()
  let cancelRunningDream: (() => Promise<void>) | null = null

  tracker = (p: Promise<void>) => {
    inFlightDreams.add(p)
    return p.finally(() => {
      inFlightDreams.delete(p)
    })
  }

  drainer = async (timeoutMs = 60_000) => {
    if (inFlightDreams.size === 0) return
    await Promise.race([
      Promise.all(inFlightDreams).catch(() => {}),
      // eslint-disable-next-line no-restricted-syntax -- sleep() has no .unref(); timer must not block exit
      new Promise<void>(r => setTimeout(r, timeoutMs).unref()),
    ])
    // Out of time and about to exit: release the lock, or the unfinished dream
    // would count as done and not be retried until minHours has passed again.
    await cancelRunningDream?.()
  }

  const runAutoDreamImpl: NonNullable<typeof runner> = async function runAutoDream(context, appendSystemMessage) {
    // If this runner was superseded by a newer initAutoDream call, bail out.
    // The newer runner holds the fresh closure for setAppState.
    if (runnerState.stale) return
    if (!isGateOpen()) return
    const { minHours, minSessions } = getThresholds()

    // --- Time gate ---
    let lastAt: number
    try {
      lastAt = await readLastConsolidatedAt()
    } catch (e: unknown) {
      logForDebugging(
        `[autoDream] readLastConsolidatedAt failed: ${(e as Error).message}`,
      )
      return
    }
    const hoursSince = (Date.now() - lastAt) / 3_600_000
    if (hoursSince < minHours) return

    // --- Scan throttle ---
    const sinceScanMs = Date.now() - lastSessionScanAt
    if (sinceScanMs < SESSION_SCAN_INTERVAL_MS) {
      logForDebugging(
        `[autoDream] scan throttle — time-gate passed but last scan was ${Math.round(sinceScanMs / 1000)}s ago`,
      )
      return
    }
    lastSessionScanAt = Date.now()

    // --- Session gate ---
    let sessionIds: string[]
    try {
      sessionIds = await listSessionsTouchedSince(lastAt)
    } catch (e: unknown) {
      logForDebugging(
        `[autoDream] listSessionsTouchedSince failed: ${(e as Error).message}`,
      )
      return
    }
    const currentSession = getSessionId()
    const gate = selectDreamSessions(
      sessionIds,
      currentSession,
      minSessions,
      isPersonalSession(),
    )
    if (!gate.pass) {
      logForDebugging(
        `[autoDream] skip — ${gate.sessionIds.length} sessions since last consolidation, need ${minSessions}`,
      )
      return
    }
    sessionIds = gate.sessionIds

    // --- Permission gate ---
    // A deny/ask rule on Edit/Write (whole tool, or the memory directory by
    // path) would make the dream stall or fail headless, so skip instead.
    // Checked before the lock so a skipped run never stamps lastConsolidatedAt.
    const blockRule = findMemoryWriteBlockRule(
      context.toolUseContext.getAppState().toolPermissionContext,
      getAutoMemPath(),
    )
    if (blockRule) {
      logForDebugging(
        '[autoDream] skip — a permission rule blocks memory writes',
      )
      if (appendSystemMessage && !permissionNoticeShown) {
        permissionNoticeShown = true
        appendSystemMessage(
          createSystemMessage(
            `Auto-dream skipped: the ${blockRule.ruleBehavior} rule ${permissionRuleValueToString(blockRule.ruleValue)} from ${permissionRuleSourceDisplayString(blockRule.source)} blocks writes to the memory directory. It resumes once that rule no longer applies.`,
            'warning',
          ),
        )
      }
      return
    }

    // --- Readability gate ---
    // Before the lock, so a skipped run never stamps lastConsolidatedAt.
    try {
      await readdir(getAutoMemPath())
    } catch (e: unknown) {
      logForDebugging(
        `[autoDream] skip — memory directory is not readable: ${(e as Error).message}`,
      )
      return
    }

    // --- Lock ---
    let priorMtime: number | null
    try {
      priorMtime = await tryAcquireConsolidationLock()
    } catch (e: unknown) {
      logForDebugging(`[autoDream] lock acquire failed: ${(e as Error).message}`)
      return
    }
    if (priorMtime === null) return

    logForDebugging(
      `[autoDream] firing — ${hoursSince.toFixed(1)}h since last, ${sessionIds.length} sessions to review`,
    )

    const setAppState =
      context.toolUseContext.setAppStateForTasks ??
      context.toolUseContext.setAppState
    const abortController = new AbortController()
    const taskId = registerDreamTask(setAppState, {
      sessionsReviewing: sessionIds.length,
      priorMtime,
      abortController,
    })

    setAutoDreamRunning(true)
    cancelRunningDream = () => DreamTask.kill(taskId, setAppState)
    try {
      const memoryRoot = getAutoMemPath()
      const transcriptDir = getProjectDir(getOriginalCwd())
      // Tool constraints note goes in `extra`, not the shared prompt body —
      // manual /dream runs in the main loop with normal permissions and this
      // would be misleading there.
      // sessionIds is already sorted mtime-desc by listSessionsTouchedSince,
      // so slicing the head keeps the most-recently-touched sessions.
      const shown = sessionIds.slice(0, MAX_SESSION_IDS_IN_PROMPT)
      const overflow = sessionIds.length - shown.length
      const extra = `

**Tool constraints for this run:** Bash is restricted to read-only commands (\`ls\`, \`find\`, \`grep\`, \`cat\`, \`stat\`, \`wc\`, \`head\`, \`tail\`, and similar), plus ${dreamDeleteRule()}. Anything else that writes, redirects to a file, or modifies state will be denied. Plan your exploration with this in mind — no need to probe.

Sessions since last consolidation (${sessionIds.length}):
${shown.map(id => `- ${id}`).join('\n')}${overflow > 0 ? `\n- ...and ${overflow} more` : ''}`
      const prompt = buildConsolidationPrompt(memoryRoot, transcriptDir, extra)

      const result = await runForkedAgent({
        promptMessages: [createUserMessage({ content: prompt })],
        cacheSafeParams: createCacheSafeParams(context),
        canUseTool: createDreamCanUseTool(
          memoryRoot,
          context.toolUseContext,
        ),
        querySource: 'auto_dream',
        forkLabel: 'auto_dream',
        skipTranscript: true,
        // Fire-and-forget: dream's prompt prefix is one-shot, no future
        // request reads from it. Also sidesteps the cache-miss penalty
        // when modelOverride differs from the parent's mainLoopModel
        // (model is part of the cache key, so a different model invalidates
        // the parent's lineage anyway).
        skipCacheWrite: true,
        // Opt-in model downshift. undefined → inherit parent's mainLoopModel
        // (the historical behavior). Users set settings.autoDreamModel to e.g.
        // 'haiku' on Anthropic-direct, or a provider-specific small-model id
        // on non-Anthropic backends.
        modelOverride: getAutoDreamModel(),
        overrides: { abortController },
        onMessage: makeDreamProgressWatcher(taskId, memoryRoot, setAppState),
      })

      // A kill can let the fork resolve instead of throw. DreamTask.kill
      // already set status=killed and rolled back the lock, so don't report
      // a completion the user cancelled.
      if (abortController.signal.aborted) {
        logForDebugging('[autoDream] aborted by user')
        return
      }
      // query() returns an API error as an assistant message, not a throw.
      if (getLastAssistantMessage(result.messages)?.isApiErrorMessage) {
        throw new Error('dream fork ended with an API error')
      }
      completeDreamTask(taskId, setAppState)
      // Inline completion summary in the main transcript (same surface as
      // extractMemories's "Saved N memories" message). The index is upkeep, not
      // a memory of its own, so it is left out of the count there and here.
      const dreamState = context.toolUseContext.getAppState().tasks?.[taskId]
      const memoryPaths = isDreamTask(dreamState)
        ? dreamState.filesTouched.filter(p => basename(p) !== ENTRYPOINT_NAME)
        : []
      if (appendSystemMessage && memoryPaths.length > 0) {
        appendSystemMessage({
          ...createMemorySavedMessage(memoryPaths),
          verb: 'Improved',
        })
      }
      logForDebugging(
        `[autoDream] completed — cache: read=${result.totalUsage.cache_read_input_tokens} created=${result.totalUsage.cache_creation_input_tokens}`,
      )
    } catch (e: unknown) {
      // If the user killed from the bg-tasks dialog, DreamTask.kill already
      // aborted, rolled back the lock, and set status=killed. Don't overwrite
      // or double-rollback.
      if (abortController.signal.aborted) {
        logForDebugging('[autoDream] aborted by user')
        return
      }
      logForDebugging(`[autoDream] fork failed: ${(e as Error).message}`)
      failDreamTask(taskId, setAppState)
      // Rewind mtime so time-gate passes again. Scan throttle is the backoff.
      await rollbackConsolidationLock(priorMtime)
    } finally {
      cancelRunningDream = null
      setAutoDreamRunning(false)
    }
  }

  runner = (context, appendSystemMessage) =>
    tracker(runAutoDreamImpl(context, appendSystemMessage))
}

/**
 * Watch the forked agent's messages. For each assistant turn, extracts any
 * text blocks (the agent's reasoning/summary — what the user wants to see)
 * and collapses tool_use blocks to a count. Files the agent wrote or deleted
 * are collected for the phase flip and the inline completion message, but only
 * once the tool result shows the call succeeded.
 */
function makeDreamProgressWatcher(
  taskId: string,
  memoryRoot: string,
  setAppState: import('../../Task.js').SetAppState,
): (msg: Message) => void {
  const pendingPaths = new Map<string, string[]>()
  return msg => {
    if (msg.type !== 'assistant' && msg.type !== 'user') return
    const content = msg.message.content
    if (!Array.isArray(content)) return
    let text = ''
    let toolUseCount = 0
    const touchedPaths: string[] = []
    for (const block of content) {
      if (block.type === 'text' && msg.type === 'assistant') {
        text += block.text
      } else if (block.type === 'tool_use') {
        toolUseCount++
        const paths = getChangedPaths(block, memoryRoot)
        if (paths.length > 0) pendingPaths.set(block.id, paths)
      } else if (block.type === 'tool_result') {
        if (!block.is_error) {
          touchedPaths.push(...(pendingPaths.get(block.tool_use_id) ?? []))
        }
        pendingPaths.delete(block.tool_use_id)
      }
    }
    addDreamTurn(
      taskId,
      { text: text.trim(), toolUseCount },
      touchedPaths,
      setAppState,
    )
  }
}

function getChangedPaths(block, memoryRoot: string): string[] {
  if (block.name === BASH_TOOL_NAME) {
    return parseDreamDeletePaths(block.input?.command, memoryRoot) ?? []
  }
  if (
    block.name === FILE_EDIT_TOOL_NAME ||
    block.name === FILE_WRITE_TOOL_NAME
  ) {
    const path = block.input?.file_path
    if (typeof path === 'string') return [resolve(path)]
  }
  return []
}

/**
 * Entry point from stopHooks. No-op until initAutoDream() has been called.
 * Per-turn cost when enabled: one stat.
 */
export async function executeAutoDream(
  context: REPLHookContext,
  appendSystemMessage?: AppendSystemMessageFn,
): Promise<void> {
  await runner?.(context, appendSystemMessage)
}

/**
 * Registers an already-scheduled dream chain (e.g. waiting on extractMemories)
 * synchronously so drainPendingDream() never races ahead before runDream starts.
 */
export function trackPendingDream(promise: Promise<void>): Promise<void> {
  return tracker(promise)
}

/**
 * Awaits any in-flight auto-dream consolidation with a soft timeout so headless
 * sessions do not kill an active consolidation during graceful shutdown.
 */
export async function drainPendingDream(timeoutMs?: number): Promise<void> {
  await drainer(timeoutMs)
}
