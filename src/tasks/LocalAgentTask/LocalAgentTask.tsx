// @ts-nocheck
import { randomUUID } from 'node:crypto';
import { getSdkAgentProgressSummariesEnabled } from '../../bootstrap/state.js';
import { OUTPUT_FILE_TAG, STATUS_TAG, SUMMARY_TAG, TASK_ID_TAG, TASK_NOTIFICATION_TAG, TOOL_USE_ID_TAG, WORKTREE_BRANCH_TAG, WORKTREE_PATH_TAG, WORKTREE_TAG } from '../../constants/xml.js';
import { abortSpeculation } from '../../services/PromptSuggestion/speculation.js';
import type { AppState } from '../../state/AppState.js';
import type { SetAppState, Task, TaskStateBase } from '../../Task.js';
import { createTaskStateBase } from '../../Task.js';
import type { Tools } from '../../Tool.js';
import { findToolByName } from '../../Tool.js';
import type { AgentToolResult } from '../../tools/AgentTool/agentToolUtils.js';
import type { AgentDefinition } from '../../tools/AgentTool/loadAgentsDir.js';
import { SYNTHETIC_OUTPUT_TOOL_NAME } from '../../tools/SyntheticOutputTool/SyntheticOutputTool.js';
import { asAgentId } from '../../types/ids.js';
import type { Message } from '../../types/message.js';
import type { QueuedCommand } from '../../types/textInputTypes.js';
import { createAbortController, createChildAbortController } from '../../utils/abortController.js';
import { registerCleanup } from '../../utils/cleanupRegistry.js';
import { getCwd } from '../../utils/cwd.js';
import { getToolSearchOrReadInfo } from '../../utils/collapseReadSearch.js';
import { enqueuePendingNotification, getCommandQueueSnapshot, readdressAgentNotifications, removeByFilter } from '../../utils/messageQueueManager.js';
import { sleep } from '../../utils/sleep.js';
import { escapeXml } from '../../utils/xml.js';
import { getAgentTranscriptPath, markAgentStoppedByUser } from '../../utils/sessionStorage.js';
import { evictTaskOutput, getTaskOutputPath, initTaskOutputAsSymlink } from '../../utils/task/diskOutput.js';
import { PANEL_GRACE_MS, registerTask, updateTaskState } from '../../utils/task/framework.js';
import { getMaxConcurrentAgents } from '../../utils/task/sessionBudget.js';
import { emitTaskProgress } from '../../utils/task/sdkProgress.js';
import { getContextUsage, getTokenUsage } from '../../utils/tokens.js';
import type { TaskState } from '../types.js';
export type PendingAgentMessage = {
  text: string;
  uuid: string;
  origin: { kind: 'human' | 'coordinator'; agentId?: string };
};
export type PendingAgentMessageOptions = {
  uuid?: string;
  origin?: PendingAgentMessage['origin'];
};
export type ToolActivity = {
  toolName: string;
  input: Record<string, unknown>;
  /** Pre-computed activity description from the tool, e.g. "Reading src/foo.ts" */
  activityDescription?: string;
  /** Pre-computed: true if this is a search operation (Grep, Glob, etc.) */
  isSearch?: boolean;
  /** Pre-computed: true if this is a read operation (Read, cat, etc.) */
  isRead?: boolean;
};
export type AgentProgress = {
  toolUseCount: number;
  tokenCount: number;
  lastActivity?: ToolActivity;
  recentActivities?: ToolActivity[];
  summary?: string;
};
const MAX_RECENT_ACTIVITIES = 5;
export type ProgressTracker = {
  toolUseCount: number;
  // Track input and output separately to avoid double-counting.
  // input_tokens in Claude API is cumulative per turn (includes all previous context),
  // so we keep the latest value. output_tokens is per-turn, so we sum those.
  latestInputTokens: number;
  cumulativeOutputTokens: number;
  recentActivities: ToolActivity[];
};
export function createProgressTracker(): ProgressTracker {
  return {
    toolUseCount: 0,
    latestInputTokens: 0,
    cumulativeOutputTokens: 0,
    recentActivities: []
  };
}
export function getTokenCountFromTracker(tracker: ProgressTracker): number {
  return tracker.latestInputTokens + tracker.cumulativeOutputTokens;
}

/**
 * Resolver function that returns a human-readable activity description
 * for a given tool name and input. Used to pre-compute descriptions
 * from Tool.getActivityDescription() at recording time.
 */
export type ActivityDescriptionResolver = (toolName: string, input: Record<string, unknown>) => string | undefined;
export function updateProgressFromMessage(tracker: ProgressTracker, message: Message, resolveActivityDescription?: ActivityDescriptionResolver, tools?: Tools): void {
  if (message.type !== 'assistant') {
    return;
  }
  // Keep latest input (it's cumulative in the API), sum outputs. A message
  // without a measurement leaves the last one standing.
  const usage = getTokenUsage(message);
  if (usage) {
    const context = getContextUsage(usage);
    tracker.latestInputTokens = context.input_tokens + (context.cache_creation_input_tokens ?? 0) + (context.cache_read_input_tokens ?? 0);
    tracker.cumulativeOutputTokens += usage.output_tokens;
  }
  for (const content of message.message.content) {
    if (content.type === 'tool_use') {
      tracker.toolUseCount++;
      // Omit StructuredOutput from preview - it's an internal tool
      if (content.name !== SYNTHETIC_OUTPUT_TOOL_NAME) {
        const input = content.input as Record<string, unknown>;
        const classification = tools ? getToolSearchOrReadInfo(content.name, input, tools) : undefined;
        tracker.recentActivities.push({
          toolName: content.name,
          input,
          activityDescription: resolveActivityDescription?.(content.name, input),
          isSearch: classification?.isSearch,
          isRead: classification?.isRead
        });
      }
    }
  }
  while (tracker.recentActivities.length > MAX_RECENT_ACTIVITIES) {
    tracker.recentActivities.shift();
  }
}
export function getProgressUpdate(tracker: ProgressTracker): AgentProgress {
  return {
    toolUseCount: tracker.toolUseCount,
    tokenCount: getTokenCountFromTracker(tracker),
    lastActivity: tracker.recentActivities.length > 0 ? tracker.recentActivities[tracker.recentActivities.length - 1] : undefined,
    recentActivities: [...tracker.recentActivities]
  };
}

/**
 * Creates an ActivityDescriptionResolver from a tools list.
 * Looks up the tool by name and calls getActivityDescription if available.
 */
export function createActivityDescriptionResolver(tools: Tools): ActivityDescriptionResolver {
  return (toolName, input) => {
    const tool = findToolByName(tools, toolName);
    return tool?.getActivityDescription?.(input) ?? undefined;
  };
}
export type LocalAgentTaskState = TaskStateBase & {
  type: 'local_agent';
  agentId: string;
  personalityName?: string;
  prompt: string;
  selectedAgent?: AgentDefinition;
  agentType: string;
  model?: string;
  abortController?: AbortController;
  unregisterCleanup?: () => void;
  error?: string;
  result?: AgentToolResult;
  progress?: AgentProgress;
  retrieved: boolean;
  messages?: Message[];
  // Track what we last reported for computing deltas
  lastReportedToolCount: number;
  lastReportedTokenCount: number;
  // Whether the task has been backgrounded (false = foreground running, true = backgrounded)
  isBackgrounded: boolean;
  canBackground?: boolean;
  // Agent whose Agent tool call spawned this one; undefined = main thread.
  // Routes the completion notification and scopes cascade stops.
  ownerAgentId?: string;
  cwd?: string;
  // Messages queued via SendMessage, drained at tool boundaries and before stopping
  pendingMessages: (PendingAgentMessage | string)[];
  // The query is closing; scoped cleanup may still hold the run's ID.
  isFinishing?: boolean;
  // UI is holding this task: blocks eviction, enables stream-append, triggers
  // disk bootstrap. Set by enterTeammateView. Separate from viewingAgentTaskId
  // (which is "what am I LOOKING at") — retain is "what am I HOLDING."
  retain: boolean;
  // Bootstrap has read the sidechain JSONL and UUID-merged into messages.
  // One-shot per retain cycle; stream appends from there.
  diskLoaded: boolean;
  // Panel visibility deadline. undefined = no deadline (running or retained);
  // timestamp = hide + GC-eligible after this time. Set at terminal transition
  // and on unselect; cleared on retain.
  evictAfter?: number;
  // Killed from the tasks dialog, Esc or an SDK stop — SendMessage must not
  // quietly resume work the user cancelled.
  stoppedByUser?: boolean;
};
export function isLocalAgentTask(task: unknown): task is LocalAgentTaskState {
  return typeof task === 'object' && task !== null && 'type' in task && task.type === 'local_agent';
}

/**
 * A local_agent task that the CoordinatorTaskPanel manages (not main-session).
 * For ants, these render in the panel instead of the background-task pill.
 * This is the ONE predicate that all pill/panel filters must agree on — if
 * the gate changes, change it here.
 */
export function isPanelAgentTask(t: unknown): t is LocalAgentTaskState {
  return isLocalAgentTask(t) && t.agentType !== 'main-session';
}

export function assertCanStartAgent(tasks: AppState['tasks'], existingAgentId?: string): void {
  const maxConcurrent = getMaxConcurrentAgents();
  if (maxConcurrent === 0) return;
  const runningAgents = Object.values(tasks).filter(t => isPanelAgentTask(t) && t.status === 'running' && t.agentId !== existingAgentId).length;
  if (runningAgents >= maxConcurrent) {
    throw new Error(`Concurrent subagent limit reached. You can run ${maxConcurrent} subagents at once. Do not retry. If the user wants more concurrent subagents, ask them to increase NOA_CLAUDE_MAX_CONCURRENT_AGENTS.`)
  }
}

export function hasAgentCapacity(tasks: AppState['tasks'], existingAgentId?: string): boolean {
  try {
    // A foreground-to-background transition keeps its existing slot.
    assertCanStartAgent(tasks, existingAgentId);
    return true;
  } catch {
    return false;
  }
}

export function queuePendingMessage(taskId: string, msg: string, setAppState: (f: (prev: AppState) => AppState) => void, options: PendingAgentMessageOptions = {}): boolean {
  const message: PendingAgentMessage = {
    text: msg,
    uuid: options.uuid ?? randomUUID(),
    origin: options.origin ?? { kind: 'coordinator' },
  };
  let accepted = false;
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (!isLocalAgentTask(task) || task.status !== 'running' || task.isFinishing || task.stoppedByUser) return task;
    accepted = true;
    return { ...task, pendingMessages: [...task.pendingMessages, message] };
  });
  return accepted;
}

/**
 * Append a message to task.messages so it appears in the viewed transcript
 * immediately. Caller constructs the Message (breaks the messages.ts cycle).
 * queuePendingMessage and resumeAgentBackground route the prompt to the
 * agent's API input but don't touch the display.
 */
export function appendMessageToLocalAgent(taskId: string, message: Message, setAppState: (f: (prev: AppState) => AppState) => void): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => ({
    ...task,
    messages: [...(task.messages ?? []), message]
  }));
}
export function drainPendingMessages(taskId: string, getAppState: () => AppState, setAppState: (f: (prev: AppState) => AppState) => void): (PendingAgentMessage | string)[] {
  const task = getAppState().tasks[taskId];
  if (!isLocalAgentTask(task) || task.pendingMessages.length === 0) {
    return [];
  }
  const drained = task.pendingMessages;
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, t => ({
    ...t,
    pendingMessages: []
  }));
  return drained;
}

/**
 * Enqueue an agent notification to the message queue.
 */
export function enqueueAgentNotification({
  taskId,
  description,
  personalityName,
  status,
  error,
  setAppState,
  finalMessage,
  usage,
  toolUseId,
  worktreePath,
  worktreeBranch,
  maxTurnsReached,
  stoppedByUser
}: {
  taskId: string;
  description: string;
  personalityName?: string;
  status: 'completed' | 'failed' | 'killed';
  error?: string;
  setAppState: SetAppState;
  finalMessage?: string;
  usage?: {
    totalTokens: number;
    toolUses: number;
    durationMs: number;
  };
  toolUseId?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  /** Set when the run ended at its turn cap; finalMessage is then partial. */
  maxTurnsReached?: number;
  /** Set when a killed run was stopped by the user rather than by Claude. */
  stoppedByUser?: boolean;
}): void {
  // Atomically check and set notified flag to prevent duplicate notifications.
  // If the task was already marked as notified (e.g., by TaskStopTool), skip
  // enqueueing to avoid sending redundant messages to the model.
  let shouldEnqueue = false;
  let ownerAgentId: string | undefined;
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.notified) {
      return task;
    }
    shouldEnqueue = true;
    ownerAgentId = task.ownerAgentId;
    return {
      ...task,
      notified: true
    };
  });
  if (!shouldEnqueue) {
    return;
  }

  // Abort any active speculation — background task state changed, so speculated
  // results may reference stale task output. The prompt suggestion text is
  // preserved; only the pre-computed response is discarded.
  abortSpeculation(setAppState);
  const subject = personalityName ?? 'Agent';
  const summary = status === 'completed' ? (maxTurnsReached !== undefined ? `${subject} "${description}" stopped at its ${maxTurnsReached}-turn limit (partial result)` : `${subject} "${description}" finished`) : status === 'failed' ? `${subject} "${description}" failed: ${error || 'Unknown error'}` : `${subject} "${description}" was stopped ${stoppedByUser ? 'by user' : 'by Claude'}`;
  // The report and description are model-written; unescaped, a `</result>`
  // in them could close the tags and pose as harness text.
  const outputPath = getTaskOutputPath(taskId);
  const toolUseIdLine = toolUseId ? `\n<${TOOL_USE_ID_TAG}>${toolUseId}</${TOOL_USE_ID_TAG}>` : '';
  const resultSection = finalMessage ? `\n<result>${escapeXml(finalMessage)}</result>` : '';
  const usageSection = usage ? `\n<usage><total_tokens>${usage.totalTokens}</total_tokens><tool_uses>${usage.toolUses}</tool_uses><duration_ms>${usage.durationMs}</duration_ms></usage>` : '';
  const worktreeSection = worktreePath ? `\n<${WORKTREE_TAG}><${WORKTREE_PATH_TAG}>${worktreePath}</${WORKTREE_PATH_TAG}>${worktreeBranch ? `<${WORKTREE_BRANCH_TAG}>${escapeXml(worktreeBranch)}</${WORKTREE_BRANCH_TAG}>` : ''}</${WORKTREE_TAG}>` : '';
  const message = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${taskId}</${TASK_ID_TAG}>${toolUseIdLine}
<${OUTPUT_FILE_TAG}>${outputPath}</${OUTPUT_FILE_TAG}>
<${STATUS_TAG}>${status}</${STATUS_TAG}>
<${SUMMARY_TAG}>${escapeXml(summary)}</${SUMMARY_TAG}>${resultSection}${usageSection}${worktreeSection}
</${TASK_NOTIFICATION_TAG}>`;
  // A live owning agent drains it at its next tool round (or while waiting on
  // its children before it stops); otherwise the main thread gets it.
  // finishAgentRun re-addresses anything the owner leaves undrained.
  const toOwner = ownerAgentId !== undefined && activeAgentRuns.has(ownerAgentId);
  enqueuePendingNotification({
    value: message,
    mode: 'task-notification',
    ...(toOwner && {
      agentId: asAgentId(ownerAgentId!),
      priority: 'next'
    })
  });
}

/**
 * LocalAgentTask - Handles background agent execution.
 */
export const LocalAgentTask: Task = {
  name: 'LocalAgentTask',
  type: 'local_agent',
  async kill(taskId, setAppState) {
    killAsyncAgent(taskId, setAppState);
  }
};

/**
 * Kill an agent task. No-op if already killed/completed.
 */
export function killAsyncAgent(taskId: string, setAppState: SetAppState, {
  stoppedByUser = false
}: {
  stoppedByUser?: boolean;
} = {}): void {
  let killed = false;
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task;
    }
    killed = true;
    task.abortController?.abort();
    task.unregisterCleanup?.();
    return {
      ...task,
      status: 'killed',
      endTime: Date.now(),
      evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: undefined,
      unregisterCleanup: undefined,
      selectedAgent: undefined,
      ...(stoppedByUser && {
        stoppedByUser: true
      })
    };
  });
  clearProgressThrottle(taskId);
  if (killed) {
    if (stoppedByUser) markAgentStoppedByUser(asAgentId(taskId));
    void evictTaskOutput(taskId);
    // Abort is cooperative. Keep the id owned until the run exits: a late
    // catch or cleanup still addresses state by id and could affect a resume.
    killOwnedAgents(taskId, setAppState, {
      stoppedByUser
    });
  }
}

/**
 * Stop the running agents a stopped agent spawned (recursively, via
 * killAsyncAgent). A stop request covers the whole subtree: results
 * re-addressed to the main thread after the owner is gone would report work
 * the caller already abandoned.
 */
export function killOwnedAgents(ownerAgentId: string, setAppState: SetAppState, options: {
  stoppedByUser?: boolean;
} = {}): void {
  const owned: string[] = [];
  for (const [id, task] of Object.entries(readTasksSnapshot(setAppState) ?? {})) {
    if (isLocalAgentTask(task) && task.status === 'running' && task.ownerAgentId === ownerAgentId) owned.push(id);
  }
  for (const id of owned) killAsyncAgent(id, setAppState, options);
}

// This store applies setState updaters synchronously, so a read-only updater
// snapshots the state where no getAppState is in scope (kill paths receive
// setAppState only).
function readTasksSnapshot(setAppState: SetAppState): AppState['tasks'] {
  let tasks: AppState['tasks'] = {};
  setAppState(prev => {
    tasks = prev.tasks;
    return prev;
  });
  return tasks;
}

// Pending until notified, not just until terminal: a completed run awaits the
// handoff classifier and worktree probe before it enqueues its notification.
// Stops that suppress the notification set `notified` themselves.
function hasPendingOwnedAgents(ownerAgentId: string, tasks: AppState['tasks']): boolean {
  return Object.values(tasks).some(t => isLocalAgentTask(t) && t.ownerAgentId === ownerAgentId && (t.status === 'running' || !t.notified));
}

const OWNED_AGENT_POLL_MS = 100;

/**
 * Called when an agent is about to stop. While agents it spawned are still
 * running, wait for their task-notifications so the agent that asked for the
 * work receives the results instead of the main thread. Returns the drained
 * notifications ([] once nothing is outstanding). Polls rather than
 * subscribes: a child stopped with its notification suppressed never enqueues,
 * so its task state must also end the wait.
 */
export async function waitForOwnedAgentNotifications(ownerAgentId: string, getAppState: () => AppState, signal: AbortSignal): Promise<QueuedCommand[]> {
  if (!activeAgentRuns.has(ownerAgentId)) return [];
  const addressed = (cmd: QueuedCommand) => cmd.mode === 'task-notification' && cmd.agentId === ownerAgentId;
  while (!signal.aborted) {
    if (getCommandQueueSnapshot().some(addressed)) return removeByFilter(addressed);
    if (!hasPendingOwnedAgents(ownerAgentId, getAppState().tasks)) return [];
    await sleep(OWNED_AGENT_POLL_MS, signal);
  }
  return [];
}

/**
 * Kill all running agent tasks.
 * Used by ESC cancellation in coordinator mode to stop all subagents.
 */
export function killAllRunningAgentTasks(tasks: Record<string, TaskState>, setAppState: SetAppState): void {
  for (const [taskId, task] of Object.entries(tasks)) {
    if (task.type === 'local_agent' && task.status === 'running') {
      killAsyncAgent(taskId, setAppState, {
        stoppedByUser: true
      });
    }
  }
}

/**
 * Mark a task as notified without enqueueing a notification.
 * Used by chat:killAgents bulk kill to suppress per-agent async notifications
 * when a single aggregate message is sent instead.
 */
export function markAgentsNotified(taskId: string, setAppState: SetAppState): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.notified) {
      return task;
    }
    return {
      ...task,
      notified: true
    };
  });
}

// Throttle for updateAgentProgress, keyed by taskId.
// setAppState notifies every store subscriber unconditionally (state/store.ts),
// so an unthrottled per-message progress tick costs a full selector sweep. With
// up to 20 background agents streaming at once that sweep runs hundreds of
// times a second for cosmetic counters.
//
// Dropping intermediate ticks is safe because getProgressUpdate returns a full
// cumulative snapshot, not a delta. The last tick of a burst is not safe to
// drop: ticks only arrive per streamed message, so a burst followed by one long
// silent tool call would leave the panel on the burst's first value until the
// agent speaks again. Hence the trailing flush.
const PROGRESS_THROTTLE_MS = 100;
const lastProgressUpdateAt = new Map<string, number>();
const pendingProgressFlush = new Map<string, ReturnType<typeof setTimeout>>();

function clearProgressThrottle(taskId: string): void {
  lastProgressUpdateAt.delete(taskId);
  const pending = pendingProgressFlush.get(taskId);
  if (pending !== undefined) {
    clearTimeout(pending);
    pendingProgressFlush.delete(taskId);
  }
}

/**
 * Update progress for an agent task.
 * Preserves the existing summary field so that background summarization
 * results are not clobbered by progress updates from assistant messages.
 */
export function updateAgentProgress(taskId: string, progress: AgentProgress, setAppState: SetAppState): void {
  const now = Date.now();
  const last = lastProgressUpdateAt.get(taskId);
  if (last !== undefined && now - last < PROGRESS_THROTTLE_MS) {
    const pending = pendingProgressFlush.get(taskId);
    if (pending !== undefined) clearTimeout(pending);
    const flush = setTimeout(() => {
      pendingProgressFlush.delete(taskId);
      updateAgentProgress(taskId, progress, setAppState);
    }, PROGRESS_THROTTLE_MS - (now - last));
    // Cosmetic counters must never hold the process open in --print mode.
    if (typeof flush === 'object') flush.unref?.();
    pendingProgressFlush.set(taskId, flush);
    return;
  }
  clearProgressThrottle(taskId);
  lastProgressUpdateAt.set(taskId, now);
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task;
    }
    const existingSummary = task.progress?.summary;
    return {
      ...task,
      progress: existingSummary ? {
        ...progress,
        summary: existingSummary
      } : progress
    };
  });
}

/**
 * Update the background summary for an agent task.
 * Called by the periodic summarization service to store a 3-5 word progress label.
 */
export function updateAgentSummary(taskId: string, summary: string, setAppState: SetAppState): void {
  let captured: {
    tokenCount: number;
    toolUseCount: number;
    startTime: number;
    toolUseId: string | undefined;
  } | null = null;
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task;
    }
    captured = {
      tokenCount: task.progress?.tokenCount ?? 0,
      toolUseCount: task.progress?.toolUseCount ?? 0,
      startTime: task.startTime,
      toolUseId: task.toolUseId
    };
    return {
      ...task,
      progress: {
        ...task.progress,
        toolUseCount: task.progress?.toolUseCount ?? 0,
        tokenCount: task.progress?.tokenCount ?? 0,
        summary
      }
    };
  });

  // Emit summary to SDK consumers (e.g. VS Code subagent panel). No-op in TUI.
  // Gate on the SDK option so coordinator-mode sessions without the flag don't
  // leak summary events to consumers who didn't opt in.
  if (captured && getSdkAgentProgressSummariesEnabled()) {
    const {
      tokenCount,
      toolUseCount,
      startTime,
      toolUseId
    } = captured;
    emitTaskProgress({
      taskId,
      toolUseId,
      description: summary,
      startTime,
      totalTokens: tokenCount,
      toolUses: toolUseCount,
      summary
    });
  }
}

/**
 * Complete an agent task with result.
 */
export function completeAgentTask(result: AgentToolResult, setAppState: SetAppState): void {
  const taskId = result.agentId;
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task;
    }
    task.unregisterCleanup?.();
    return {
      ...task,
      status: 'completed',
      result,
      endTime: Date.now(),
      evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: undefined,
      unregisterCleanup: undefined,
      selectedAgent: undefined
    };
  });
  clearProgressThrottle(taskId);
  void evictTaskOutput(taskId);
  // Note: Notification is sent by AgentTool via enqueueAgentNotification
}

/**
 * Fail an agent task with error.
 */
export function failAgentTask(taskId: string, error: string, setAppState: SetAppState): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task;
    }
    task.unregisterCleanup?.();
    return {
      ...task,
      status: 'failed',
      error,
      endTime: Date.now(),
      evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: undefined,
      unregisterCleanup: undefined,
      selectedAgent: undefined
    };
  });
  clearProgressThrottle(taskId);
  void evictTaskOutput(taskId);
  // Note: Notification is sent by AgentTool via enqueueAgentNotification
}

// Terminal results are readable before cleanup finishes. Keep run ownership
// outside AppState so eviction cannot allow a same-ID resume during cleanup.
// Tokens prevent a duplicate release from freeing a subsequent run's slot.
const activeAgentRuns = new Map<string, symbol>();

export function getAgentRunToken(agentId: string): symbol | undefined {
  return activeAgentRuns.get(agentId);
}

export function finishAgentRun(agentId: string, runToken: symbol | undefined): void {
  if (activeAgentRuns.get(agentId) !== runToken) return;
  activeAgentRuns.delete(agentId);
  // Results that reached this agent after its last drain would otherwise sit
  // in the queue forever; later ones route to main via enqueueAgentNotification.
  readdressAgentNotifications(asAgentId(agentId));
}

/**
 * Register an agent task. An optional parent controller ties its lifetime to
 * the caller; otherwise the background agent survives parent cancellation.
 */
export function registerAsyncAgent({
  agentId,
  description,
  personalityName,
  prompt,
  selectedAgent,
  getAppState,
  setAppState,
  parentAbortController,
  toolUseId,
  ownerAgentId
}: {
  agentId: string;
  description: string;
  personalityName?: string;
  prompt: string;
  selectedAgent: AgentDefinition;
  getAppState: () => AppState;
  setAppState: SetAppState;
  parentAbortController?: AbortController;
  toolUseId?: string;
  ownerAgentId?: string;
}): LocalAgentTaskState {
  if (activeAgentRuns.has(agentId)) {
    throw new Error(`Agent '${agentId}' is still active or finishing cleanup. Retry once it finishes; if its cleanup is wedged, this id stays unavailable for the rest of the session.`);
  }
  assertCanStartAgent(getAppState().tasks);
  void initTaskOutputAsSymlink(agentId, getAgentTranscriptPath(asAgentId(agentId)));

  // Create abort controller - if parent provided, create child that auto-aborts with parent
  const abortController = parentAbortController ? createChildAbortController(parentAbortController) : createAbortController();
  const taskState: LocalAgentTaskState = {
    ...createTaskStateBase(agentId, 'local_agent', description, toolUseId),
    type: 'local_agent',
    status: 'running',
    agentId,
    personalityName,
    prompt,
    selectedAgent,
    agentType: selectedAgent.agentType ?? 'general-purpose',
    abortController,
    retrieved: false,
    lastReportedToolCount: 0,
    lastReportedTokenCount: 0,
    isBackgrounded: true,
    ownerAgentId,
    cwd: getCwd(),
    pendingMessages: [],
    retain: false,
    diskLoaded: false
  };

  // Register cleanup handler
  const unregisterCleanup = registerCleanup(async () => {
    killAsyncAgent(agentId, setAppState);
  });
  taskState.unregisterCleanup = unregisterCleanup;

  registerTask(taskState, setAppState);
  activeAgentRuns.set(agentId, Symbol(agentId));
  return taskState;
}

// Map of taskId -> resolve function for background signals
// When backgroundAgentTask is called, it resolves the corresponding promise
const backgroundSignalResolvers = new Map<string, () => void>();

/**
 * Register a foreground agent task that could be backgrounded later.
 * Called when an agent has been running long enough to show the BackgroundHint.
 * @returns object with taskId and backgroundSignal promise
 */
export function registerAgentForeground({
  agentId,
  description,
  personalityName,
  prompt,
  selectedAgent,
  getAppState,
  setAppState,
  canBackground = true,
  autoBackgroundMs,
  toolUseId,
  ownerAgentId
}: {
  agentId: string;
  description: string;
  personalityName?: string;
  prompt: string;
  selectedAgent: AgentDefinition;
  getAppState: () => AppState;
  setAppState: SetAppState;
  canBackground?: boolean;
  autoBackgroundMs?: number;
  toolUseId?: string;
  ownerAgentId?: string;
}): {
  taskId: string;
  backgroundSignal: Promise<void>;
  cancelAutoBackground?: () => void;
} {
  assertCanStartAgent(getAppState().tasks);
  void initTaskOutputAsSymlink(agentId, getAgentTranscriptPath(asAgentId(agentId)));
  const abortController = createAbortController();
  const unregisterCleanup = registerCleanup(async () => {
    killAsyncAgent(agentId, setAppState);
  });
  const taskState: LocalAgentTaskState = {
    ...createTaskStateBase(agentId, 'local_agent', description, toolUseId),
    type: 'local_agent',
    status: 'running',
    agentId,
    personalityName,
    prompt,
    selectedAgent,
    agentType: selectedAgent.agentType ?? 'general-purpose',
    abortController,
    unregisterCleanup,
    retrieved: false,
    lastReportedToolCount: 0,
    lastReportedTokenCount: 0,
    isBackgrounded: false,
    canBackground,
    ownerAgentId,
    cwd: getCwd(),
    pendingMessages: [],
    retain: false,
    diskLoaded: false
  };

  let resolveBackgroundSignal: () => void;
  const backgroundSignal = new Promise<void>(resolve => {
    resolveBackgroundSignal = resolve;
  });
  backgroundSignalResolvers.set(agentId, resolveBackgroundSignal!);
  registerTask(taskState, setAppState);
  activeAgentRuns.set(agentId, Symbol(agentId));

  // Auto-background after timeout if configured
  let cancelAutoBackground: (() => void) | undefined;
  if (canBackground && autoBackgroundMs !== undefined && autoBackgroundMs > 0) {
    const timer = setTimeout((setAppState, agentId) => {
      // Mark task as backgrounded and resolve the signal
      let didBackground = false;
      setAppState(prev => {
        const prevTask = prev.tasks[agentId];
        // status: a killed agent is still unwinding in the foreground; see
        // backgroundAgentTask for why handing it off is unsafe.
        if (!isLocalAgentTask(prevTask) || prevTask.status !== 'running' || prevTask.isBackgrounded || !hasAgentCapacity(prev.tasks, agentId)) {
          return prev;
        }
        didBackground = true;
        return {
          ...prev,
          tasks: {
            ...prev.tasks,
            [agentId]: {
              ...prevTask,
              isBackgrounded: true
            }
          }
        };
      });
      if (!didBackground) return;
      const resolver = backgroundSignalResolvers.get(agentId);
      if (resolver) {
        resolver();
        backgroundSignalResolvers.delete(agentId);
      }
    }, autoBackgroundMs, setAppState, agentId);
    cancelAutoBackground = () => clearTimeout(timer);
  }
  return {
    taskId: agentId,
    backgroundSignal,
    cancelAutoBackground
  };
}

/**
 * Background a specific foreground agent task.
 * @returns true if backgrounded successfully, false otherwise
 */
export function backgroundAgentTask(taskId: string, getAppState: () => AppState, setAppState: SetAppState): boolean {
  const state = getAppState();
  const task = state.tasks[taskId];
  // Abort is cooperative, so a killed agent keeps looping in the foreground for
  // a while. Backgrounding it would resolve the signal and hand the lifecycle a
  // task whose abortController killAsyncAgent has already cleared.
  if (!isLocalAgentTask(task) || task.status !== 'running' || task.isBackgrounded || task.canBackground === false || !hasAgentCapacity(state.tasks, taskId)) {
    return false;
  }

  // Update state to mark as backgrounded
  let didBackground = false;
  setAppState(prev => {
    const prevTask = prev.tasks[taskId];
    if (!isLocalAgentTask(prevTask) || prevTask.status !== 'running') {
      return prev;
    }
    didBackground = true;
    return {
      ...prev,
      tasks: {
        ...prev.tasks,
        [taskId]: {
          ...prevTask,
          isBackgrounded: true
        }
      }
    };
  });
  if (!didBackground) return false;

  // Resolve the background signal to interrupt the agent loop
  const resolver = backgroundSignalResolvers.get(taskId);
  if (resolver) {
    resolver();
    backgroundSignalResolvers.delete(taskId);
  }
  return true;
}

/**
 * Unregister a foreground agent task when the agent completes without being backgrounded.
 */
export function unregisterAgentForeground(taskId: string, setAppState: SetAppState): void {
  // Clean up the background signal resolver
  backgroundSignalResolvers.delete(taskId);
  clearProgressThrottle(taskId);
  let cleanupFn: (() => void) | undefined;
  setAppState(prev => {
    const task = prev.tasks[taskId];
    // Only remove if it's a foreground task (not backgrounded)
    if (!isLocalAgentTask(task) || task.isBackgrounded) {
      return prev;
    }

    // Capture cleanup function to call outside of updater
    cleanupFn = task.unregisterCleanup;
    const {
      [taskId]: removed,
      ...rest
    } = prev.tasks;
    return {
      ...prev,
      tasks: rest
    };
  });

  // Call cleanup outside of the state updater (avoid side effects in updater)
  cleanupFn?.();
}
