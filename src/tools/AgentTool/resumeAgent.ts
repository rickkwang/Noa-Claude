// @ts-nocheck
import { promises as fsp } from 'fs'
import { getOriginalCwd, getSdkAgentProgressSummariesEnabled } from '../../bootstrap/state.js'
import { getSystemPrompt } from '../../constants/prompts.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import type { ToolUseContext } from '../../Tool.js'
import {
  assertCanStartAgent,
  finishAgentRun,
  getAgentRunToken,
  killAsyncAgent,
  registerAsyncAgent,
} from '../../tasks/LocalAgentTask/LocalAgentTask.js'
import { assembleToolPool } from '../../tools.js'
import type { Message } from '../../types/message.js'
import { asAgentId } from '../../types/ids.js'
import { runWithAgentContext } from '../../utils/agentContext.js'
import { getCwd, getCwdOverride, runWithCwdOverride } from '../../utils/cwd.js'
import { createAgentWorktree, hasWorktreeChanges, removeAgentWorktree, restoreWorktreeSession } from '../../utils/worktree.js'
import { pathInWorkingPath } from '../../utils/permissions/filesystem.js'
import { logForDebugging } from '../../utils/debug.js'
import {
  buildContinuationHistory,
  createUserMessage,
} from '../../utils/messages.js'
import { getAgentModel } from '../../utils/model/agent.js'
import type { ModelAlias } from '../../utils/model/aliases.js'
import type { EffortValue } from '../../utils/effort.js'
import { loadAllPlugins } from '../../utils/plugins/pluginLoader.js'
import { getAgentDefinitionsWithOverrides } from './loadAgentsDir.js'
import { getQuerySourceForAgent } from '../../utils/promptCategory.js'
import { AbortError } from '../../utils/errors.js'
import { assertBudgetAllowsAgentStart } from '../../utils/task/sessionBudget.js'
import {
  flushSessionStorage,
  getAgentTranscript,
  readAgentMetadata,
  recordRemovedAgentWorktree,
  isAgentStoppedByUser,
  markAgentStoppedByUser,
} from '../../utils/sessionStorage.js'
import { buildEffectiveSystemPrompt } from '../../utils/systemPrompt.js'
import type { SystemPrompt } from '../../utils/systemPromptType.js'
import { getTaskOutputPath } from '../../utils/task/diskOutput.js'
import { getParentSessionId } from '../../utils/teammate.js'
import { reconstructForSubagentResume } from '../../utils/toolResultStorage.js'
import { runAsyncAgentLifecycle } from './agentToolUtils.js'
import { GENERAL_PURPOSE_AGENT } from './built-in/generalPurposeAgent.js'
import {
  assignAgentPersonalityName,
  restoreAgentPersonalityName,
  shouldUseAgentPersonalityName,
} from './constants.js'
import { FORK_AGENT, isForkSubagentEnabled } from './forkSubagent.js'
import type { AgentDefinition } from './loadAgentsDir.js'
import { isBuiltInAgent } from './loadAgentsDir.js'
import { runAgent } from './runAgent.js'

/**
 * Resolve the worktree path recorded for a subagent at creation time.
 * Returns undefined when no worktreePath was recorded. Throws when the
 * path was recorded but is missing / not a directory — silently falling
 * back to parent cwd lets the resumed agent write files in the wrong tree.
 *
 * Exported for testing.
 */
export async function resolveResumedWorktreePath(
  worktreePath: string | undefined,
): Promise<string | undefined> {
  if (!worktreePath) return undefined
  let isDir: boolean
  try {
    const stat = await fsp.stat(worktreePath)
    isDir = stat.isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) {
    logForDebugging(
      `Resumed worktree ${worktreePath} no longer exists; refusing to resume in wrong cwd`,
    )
    throw new Error(
      `Cannot resume subagent: worktree "${worktreePath}" no longer exists. ` +
        `Delete the agent metadata to abandon this resume, or re-create the worktree.`,
    )
  }
  return worktreePath
}

export type ResumeAgentResult = {
  agentId: string
  description: string
  outputFile: string
}
const wakingAgents = new Map<string, AbortController>()

/** True while a resume for this agent is starting up and its task is not yet registered. */
export function isAgentWaking(agentId: string): boolean {
  return wakingAgents.has(agentId)
}

export function stopWakingAgent(agentId: string, stoppedByUser = false): boolean {
  const controller = wakingAgents.get(agentId)
  if (!controller) return false
  controller.abort()
  if (stoppedByUser) markAgentStoppedByUser(asAgentId(agentId))
  return true
}

export async function resumeAgentBackground(
  args: Parameters<typeof resumeAgentBackgroundInner>[0],
): Promise<ResumeAgentResult> {
  if (isAgentWaking(args.agentId)) throw new Error(`Agent "${args.agentId}" is already being resumed.`)
  const controller = new AbortController()
  wakingAgents.set(args.agentId, controller)
  try {
    return await resumeAgentBackgroundInner(args, controller.signal)
  } finally {
    wakingAgents.delete(args.agentId)
  }
}

async function resumeAgentBackgroundInner({
  agentId,
  prompt,
  promptMessage,
  toolUseContext,
  canUseTool,
}: {
  agentId: string
  prompt: string
  promptMessage?: Message
  toolUseContext: ToolUseContext
  canUseTool: CanUseToolFn
}, wakeSignal: AbortSignal): Promise<ResumeAgentResult> {
  if (isAgentStoppedByUser(asAgentId(agentId))) {
    throw new Error(`Agent "${agentId}" was stopped by the user. Treat its work as cancelled; only start a new agent if the user explicitly asks.`)
  }
  const startTime = Date.now()
  const appState = toolUseContext.getAppState()
  assertCanStartAgent(appState.tasks)
  // In-process teammates get a no-op setAppState; setAppStateForTasks
  // reaches the root store so task registration/progress/kill stay visible.
  const rootSetAppState =
    toolUseContext.setAppStateForTasks ?? toolUseContext.setAppState
  const permissionMode = appState.toolPermissionContext.mode

  await flushSessionStorage()
  const [transcript, meta] = await Promise.all([
    getAgentTranscript(asAgentId(agentId)),
    readAgentMetadata(asAgentId(agentId)),
  ])
  if (!transcript) {
    throw new Error(`No transcript found for agent ID: ${agentId}`)
  }
  // getAgentTranscript returns the whole chain, including history the agent
  // already compacted away. buildPostCompactMessages emits the boundary marker
  // ahead of the summary and kept messages, so slicing at the last boundary
  // reproduces the working set the agent actually had. Without the slice, a
  // resumed agent replays its entire pre-compact transcript on top of the
  // summary that replaced it.
  const resumedMessages = buildContinuationHistory(transcript.messages)
  const resumedReplacementState = reconstructForSubagentResume(
    toolUseContext.contentReplacementState,
    resumedMessages,
    transcript.contentReplacements,
  )
  // Skip filterDeniedAgents re-gating — original spawn already passed permission checks
  let selectedAgent: AgentDefinition
  let isResumedFork = false
  let configuredAgent = toolUseContext.options.agentDefinitions.activeAgents.find(
    a => a.agentType === meta?.agentType,
  )
  if (
    !configuredAgent &&
    meta?.agentType &&
    meta.agentType !== FORK_AGENT.agentType &&
    meta.agentType !== GENERAL_PURPOSE_AGENT.agentType
  ) {
    // Wait for plugins to finish loading on background/restarted resume before falling back.
    await loadAllPlugins().catch(() => {})
    const refreshedDefs = await getAgentDefinitionsWithOverrides(getOriginalCwd()).catch(() => null)
    configuredAgent = refreshedDefs?.activeAgents.find(a => a.agentType === meta.agentType)
  }
  if (configuredAgent) {
    selectedAgent = configuredAgent
  } else if (meta?.agentType === FORK_AGENT.agentType) {
    selectedAgent = FORK_AGENT
    isResumedFork = true
  } else {
    selectedAgent = GENERAL_PURPOSE_AGENT
  }

  const uiDescription = meta?.description ?? '(resumed)'

  let forkParentSystemPrompt: SystemPrompt | undefined
  if (isResumedFork) {
    if (toolUseContext.renderedSystemPrompt) {
      forkParentSystemPrompt = toolUseContext.renderedSystemPrompt
    } else {
      const mainThreadAgentDefinition = appState.agent
        ? appState.agentDefinitions.activeAgents.find(
            a => a.agentType === appState.agent,
          )
        : undefined
      const additionalWorkingDirectories = Array.from(
        appState.toolPermissionContext.additionalWorkingDirectories.keys(),
      )
      const defaultSystemPrompt = await getSystemPrompt(
        toolUseContext.options.tools,
        toolUseContext.options.mainLoopModel,
        additionalWorkingDirectories,
        toolUseContext.options.mcpClients,
      )
      forkParentSystemPrompt = buildEffectiveSystemPrompt({
        mainThreadAgentDefinition,
        toolUseContext,
        customSystemPrompt: toolUseContext.options.customSystemPrompt,
        defaultSystemPrompt,
        appendSystemPrompt: toolUseContext.options.appendSystemPrompt,
      })
    }
    if (!forkParentSystemPrompt) {
      throw new Error(
        'Cannot resume fork agent: unable to reconstruct parent system prompt',
      )
    }
  }

  const startupModel =
    !isResumedFork && meta?.model ? (meta.model as ModelAlias) : undefined

  // Resolve model for analytics metadata (runAgent resolves its own internally)
  const resolvedAgentModel = getAgentModel(
    selectedAgent.model,
    toolUseContext.options.mainLoopModel,
    startupModel,
    permissionMode,
  )

  const workerPermissionContext = {
    ...appState.toolPermissionContext,
    mode: (selectedAgent.permissionMode === 'bypassPermissions' && !appState.toolPermissionContext.isBypassPermissionsModeAvailable) ||
      (selectedAgent.permissionMode === 'auto' && !appState.toolPermissionContext.isAutoModeAvailable)
      ? appState.toolPermissionContext.mode
      : selectedAgent.permissionMode ?? 'acceptEdits',
  }
  const workerTools = isResumedFork
    ? toolUseContext.options.tools
    : assembleToolPool(
        workerPermissionContext,
        appState.mcp.tools,
        toolUseContext.options.mainLoopModel,
      )

  // Transcript/system-prompt reconstruction can await; recheck immediately
  // before allocating personality or a running background task. A resumer
  // stopped meanwhile has had its owned agents killed already.
  if (wakeSignal.aborted) throw new AbortError(`Agent "${agentId}" was stopped while resuming.`)
  if (toolUseContext.abortController.signal.aborted) throw new AbortError()
  assertBudgetAllowsAgentStart(toolUseContext.options.maxBudgetUsd)
  assertCanStartAgent(toolUseContext.getAppState().tasks)
  if (isAgentStoppedByUser(asAgentId(agentId))) {
    throw new Error(`Agent "${agentId}" was stopped by the user. Treat its work as cancelled; only start a new agent if the user explicitly asks.`)
  }

  // Recreate the display-only personality mapping when resuming in a fresh
  // process, restoring the persisted name when available. Gate on
  // isBuiltInAgent so a user-defined agent shadowing "Explore"/"Plan" keeps
  // its own label (mirrors the dispatch-time gate in AgentTool).
  const personalityName = isBuiltInAgent(selectedAgent) && shouldUseAgentPersonalityName(selectedAgent.agentType)
    ? meta?.personalityName
      ? restoreAgentPersonalityName(agentId, meta.personalityName)
      : assignAgentPersonalityName(agentId)
    : undefined

  // Skip name-registry write — original entry persists from the initial spawn
  const agentBackgroundTask = registerAsyncAgent({
    agentId,
    description: uiDescription,
    personalityName,
    prompt,
    selectedAgent,
    getAppState: toolUseContext.getAppState,
    setAppState: rootSetAppState,
    toolUseId: toolUseContext.toolUseId,
    // The resumer is who asked for this run, so it receives the result.
    ownerAgentId: toolUseContext.agentId,
  })

  // registerAsyncAgent is the ownership gate. Before it returns, a previous run
  // of this id may still be unwinding, and the worktreePath `meta` was read from
  // can name a directory that run is about to delete. Re-read behind the gate:
  // the exiting run clears worktreePath before it releases the id.
  //
  // If meta recorded a worktreePath, the agent expects to run there. Silent
  // fallback to parent cwd lets file writes land in the wrong tree — worse than
  // failing the resume. Fail loudly with an actionable message; the user can
  // delete the agent metadata file to abandon the resume.
  let resumedWorktreePath: string | undefined
  let isolationRoot: string | undefined
  let settledMeta = meta
  let recreatedWorktree: Awaited<ReturnType<typeof createAgentWorktree>> | undefined
  try {
    settledMeta = await readAgentMetadata(asAgentId(agentId))
    const gitRoot = settledMeta?.removedWorktreeGitRoot
    if (settledMeta && gitRoot && !settledMeta.cwd) {
      // The last run changed nothing, so its worktree was removed. Same slug,
      // so the path matches the one in the agent's transcript.
      recreatedWorktree = await runWithCwdOverride(gitRoot, () =>
        createAgentWorktree(`agent-${agentId.slice(0, 8)}`),
      )
      const { worktreePath } = recreatedWorktree
      settledMeta = { ...settledMeta, worktreePath, cwd: worktreePath, cwdIsolated: true, isolationRoot: worktreePath }
    }
    resumedWorktreePath = await resolveResumedWorktreePath(
      settledMeta?.cwd ?? settledMeta?.worktreePath,
    )
    isolationRoot = settledMeta?.isolationRoot ?? settledMeta?.worktreePath ??
      (settledMeta?.cwdIsolated && !settledMeta.worktreeSession ? resumedWorktreePath : undefined)
    if (isolationRoot && resumedWorktreePath &&
        !pathInWorkingPath(await fsp.realpath(resumedWorktreePath), await fsp.realpath(isolationRoot))) {
      throw new Error(`Cannot resume agent outside its assigned isolation root ${isolationRoot}`)
    }
    if (resumedWorktreePath && (settledMeta?.worktreePath || settledMeta?.worktreeSession)) {
      // Bump mtime so stale-worktree cleanup doesn't delete a just-resumed worktree (#22355)
      const now = new Date()
      await fsp.utimes(resumedWorktreePath, now, now)
    }
  } catch (error) {
    // The id is registered but no run will consume it; release it here or it
    // stays unresumable for the session.
    killAsyncAgent(agentId, rootSetAppState)
    finishAgentRun(agentId, getAgentRunToken(agentId))
    throw error
  }

  const metadata = {
    prompt,
    resolvedAgentModel,
    isBuiltInAgent: isBuiltInAgent(selectedAgent),
    startTime,
    agentType: selectedAgent.agentType,
    isAsync: true,
    personalityName,
    promptFallback: false,
  }

  const runAgentParams: Parameters<typeof runAgent>[0] = {
    agentDefinition: selectedAgent,
    promptMessages: [
      ...resumedMessages,
      promptMessage ?? createUserMessage({ content: prompt }),
    ],
    toolUseContext,
    canUseTool,
    isAsync: true,
    querySource: getQuerySourceForAgent(
      selectedAgent.agentType,
      isBuiltInAgent(selectedAgent),
    ),
    model: startupModel,
    // Fork resume: pass parent's system prompt (cache-identical prefix).
    // Non-fork: undefined → runAgent recomputes under wrapWithCwd so
    // getCwd() sees resumedWorktreePath.
    override:
      isResumedFork || meta?.effort !== undefined
        ? {
            ...(isResumedFork && { systemPrompt: forkParentSystemPrompt }),
            ...(meta?.effort !== undefined && { effort: meta.effort as EffortValue }),
          }
        : undefined,
    availableTools: workerTools,
    // Transcript already contains the parent context slice from the
    // original fork. Re-supplying it would cause duplicate tool_use IDs.
    forkContextMessages: undefined,
    ...(isResumedFork && { useExactTools: true }),
    // Re-persist so metadata survives runAgent's writeAgentMetadata overwrite
    worktreePath: settledMeta?.worktreePath,
    description: meta?.description,
    personalityName,
    contentReplacementState: resumedReplacementState,
    onPromptFallback: () => {
      metadata.promptFallback = true
    },
  }

  const asyncAgentContext = {
    agentId,
    parentSessionId: getParentSessionId(),
    agentType: 'subagent' as const,
    // Preserve the original depth, regardless of who resumes this agent.
    // Missing/invalid legacy metadata must not reset the agent to depth 1.
    depth: Number.isSafeInteger(settledMeta?.depth) && settledMeta.depth! > 0
      ? settledMeta.depth
      : undefined,
  }

  const resumedCwd = resumedWorktreePath ?? getCwd()
  const wrapWithCwd = <T>(fn: () => T): T =>
    runWithCwdOverride(resumedCwd, () => {
      const override = getCwdOverride()!
      override.isolationRoot = isolationRoot
      restoreWorktreeSession(settledMeta?.worktreeSession ?? null)
      return fn()
    }, settledMeta?.cwdIsolated ?? Boolean(settledMeta?.worktreePath))

  void runWithAgentContext(asyncAgentContext, () =>
    wrapWithCwd(() =>
      runAsyncAgentLifecycle({
        taskId: agentBackgroundTask.agentId,
        abortController: agentBackgroundTask.abortController!,
        makeStream: onCacheSafeParams => {
          if (agentBackgroundTask.abortController!.signal.aborted) throw new AbortError()
          return runAgent({
            ...runAgentParams,
            override: {
              ...runAgentParams.override,
              agentId: asAgentId(agentBackgroundTask.agentId),
              abortController: agentBackgroundTask.abortController!,
            },
            onCacheSafeParams,
          })
        },
        metadata,
        description: uiDescription,
        toolUseContext,
        rootSetAppState,
        agentIdForCleanup: agentId,
        enableSummarization:
          isForkSubagentEnabled() ||
          getSdkAgentProgressSummariesEnabled(),
        getWorktreeResult: async () => {
          if (!resumedWorktreePath) return {}
          const { worktreePath, worktreeBranch, headCommit, gitRoot } = recreatedWorktree ?? {}
          if (worktreePath && headCommit) {
            const latest = await readAgentMetadata(asAgentId(agentId))
            if (latest?.cwd === worktreePath && !(await hasWorktreeChanges(worktreePath, headCommit, worktreeBranch))) {
              await removeAgentWorktree(worktreePath, worktreeBranch, gitRoot)
              await recordRemovedAgentWorktree(asAgentId(agentId), latest, worktreePath, gitRoot)
              return {}
            }
          }
          return { worktreePath: resumedWorktreePath }
        },
      }),
    ),
  )

  return {
    agentId,
    description: uiDescription,
    outputFile: getTaskOutputPath(agentId),
  }
}
