import type { ServerWebSocket, Subprocess } from "bun"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { SESSION_ID, configHome, appendTimelineEvent, appendTurnResult, appendTurnDiff, canonicalCwd, countUserTurns, fileContainsText, findTurnDiff, findTurnUserMessage, historyPage, loadHistory, readTurnDiffs, setTurnDiffReverted, sideChatParent, sideChatReadOnly, sideChatUsed, transcriptPath } from "./sessions"
import { projectAdditionalDirectories } from "./projects"
import {
  activeProviderId,
  clearDeletedPersonalProvider,
  ensurePersonalWorkspace,
  globalProviderId,
  isPersonalCwd,
  personalCliSettings,
  personalDir,
  personalMcpConfigPath,
  personalMemoryDir,
  personalProvider,
  personalChatSources,
  personalSessionModelFor,
  savePersonalChatSources,
  recentPersonalUpdates,
  recordPersonalActivity,
  settlePersonalBriefingChoice,
  setPersonalProvider,
  setPersonalSessionModel,
  type PersonalActivity,
} from "./personal"
import { CHECK_IN_NOTE, formatRecentBriefings, RUN_CONTEXT_TAGS } from "./personalAgent"
import { allowBrowserSite, allowNetworkHost, readNetworkHosts, personalMcpRevision, personalMcpRevisionForDigest, personalToolAction, readPersonalMcpMap, readBrowserSites, readToolAccess, readWebAccess, setToolAccess } from "./personalConnectors"
import { isCommandHost, isPublicUrl, isReadableSite, isSearchPage, mayCarryPrivateData, normalizeHost, siteOf, sitesNamedIn, takesUploads } from "./publicUrl"
import {
  applyTurnDiff,
  captureTree,
  collectDiff,
  createChangeCollector,
  diffForView,
  diffTrees,
  disposeSnapshot,
  fileSize,
  mergeTurnDiffs,
  trackToolResult,
  type ChangeCollector,
  type TreeSnapshot,
} from "./turnDiff"
import type { AgentMessage, Envelope, Outgoing, QueuedMessage, TurnDiffActionResult, UserContent } from "../src/agent/protocol"

// Modes the composer can start a session in; bypassPermissions is excluded because it is only entered from the menu.
export const SPAWN_PERMISSION_MODES = new Set(["default", "acceptEdits", "plan", "auto"])

// Last known mode per task (per runtime until the task has a session id), so a CLI respawned for it resumes in that mode.
const runModes = new Map<string, string>()

// Side chats started since the bridge did, with the session each was opened from.
const sideChatParents = new Map<string, string>()
// The effort level a new side chat starts at, when that is not its parent's.
const sideChatEfforts = new Map<string, string>()
export const setSideChatEffort = (sessionId: string, effort: string) => { sideChatEfforts.set(sessionId, effort) }
const MODE_RANK: Record<string, number> = { default: 1, acceptEdits: 2, auto: 3, bypassPermissions: 4 }
const MODE_LABEL: Record<string, string> = { default: "Ask permissions", acceptEdits: "Accept edits" }
const allowsMore = (mode: string | undefined, than: string | undefined) => (MODE_RANK[mode ?? ""] ?? 0) > (MODE_RANK[than ?? ""] ?? 0)

export interface SocketData {
  cwd: string
  resume?: string
  runtimeId: string
  mode?: string
  // GUI default output style, applied at spawn through the CLI's --settings flag.
  outputStyle?: string
  run?: AgentRun
  // History of a task another process holds, for paging while it is followed.
  following?: import("./sessions").HistoryItem[]
}
// What a pending control request waits on; the desktop notifies per kind.
type WaitKind = "permission" | "question" | "elicitation" | "other"
function waitKind(request: { subtype: string; tool_name?: string }): WaitKind {
  if (request.subtype === "elicitation") return "elicitation"
  if (request.subtype === "can_use_tool") return request.tool_name === "AskUserQuestion" ? "question" : "permission"
  return "other"
}
// One line saying what the request asks of the user, for thread lists.
function waitText(request: { subtype: string; tool_name?: string; input?: any; message?: unknown }): string | undefined {
  const kind = waitKind(request)
  const question = kind === "question" ? request.input?.questions?.[0]?.question : kind === "elicitation" ? request.message : undefined
  if (typeof question === "string" && question.trim()) return question.trim().replace(/\s+/g, " ").slice(0, 160)
  if (kind === "permission" && request.tool_name) return `Approve ${request.tool_name}`
}
interface AgentRun {
  id: string
  cwd: string
  cliRoot?: string
  model?: string
  personalProviderId?: string
  // Preserve the binding at selection time even before the CLI has emitted its session_id.
  pendingPersonalModel?: { providerId: string; model: string }
  scheduledProgressAt?: number
  // The set_provider/provider_delete request in flight, whose success updates the Personal provider/model or drops a coding model override.
  providerSwitch?: { requestId: string; personalProviderId?: string; personalModel?: string; deletedProviderId?: string }
  outputStyle?: string
  runtimeSignature?: string
  personalMcpRevision?: string
  extraToolServers?: Map<string, SessionToolServer>
  extraToolServersSessionId?: string
  additionalDirectories: string[]
  mode?: string
  // The effort level chosen in this session; unset while it follows the settings.
  effort?: string
  // What plan mode returns to; the session's own limit while it plans.
  modeBeforePlan?: string
  // The session this side chat was opened from.
  sideChatOf?: string
  sessionId?: string
  pendingTimeline?: { sessionId: string; turn: number; offset: number; message: AgentMessage }[]
  lastTranscriptUuid?: string
  proc: Subprocess<"pipe", "pipe", "pipe">
  clients: Set<ServerWebSocket<SocketData>>
  journal: Envelope[]
  initEnvelope?: Envelope
  needsJournalFold?: boolean
  journalFoldPending?: Promise<void>
  history?: import("./sessions").HistoryItem[]
  durableMessageIds?: Set<string>
  // `modelWritten`: the user picked it, but the model wrote it, so its sites are not the user's.
  queue: (QueuedMessage & { synthetic?: boolean; modelWritten?: boolean })[]
  startingMessageId?: string
  busy: boolean
  queuePaused?: boolean
  turnSucceeded?: boolean
  turnCounter: number
  turn?: {
    index: number
    transcriptOffset: number
    startedAt: number
    interrupted?: boolean
    before: TreeSnapshot | null
    // Tool-result fallback for projects outside git.
    changes: ChangeCollector
    liveTimer?: ReturnType<typeof setTimeout>
    liveAt?: number
    finalizing?: Promise<void>
  }
  // Granted by "Allow all web reads in this chat" for as long as this run lives.
  webReadAll?: boolean
  // URLs the user wrote or a search/feed returned; a Personal web read of one of them needs no approval,
  // because its address was not composed by the model and so cannot carry private context out.
  webSourceUrls?: Set<string>
  webSourceToolIds?: Set<string>
  // Sites the user named in this chat, which commands may connect to. Kept without `www.`.
  userSites?: Set<string>
  // The links and sites the user gave, saved with the chat once its id is known.
  userSources?: Set<string>
  // Where an address from the user or a search redirected. The model wrote no part of these; a redirect from an address it
  // wrote may repeat what it put there.
  redirectUrls?: Set<string>
  webFetchUrls?: Map<string, string>
  // Sites in a scheduled task's own prompt, which ask the user instead of being refused.
  scheduledPromptSites?: Set<string>
  // This CLI's commands write only in the Personal folder, as a scheduled run's do.
  scheduledSandbox?: boolean
  // The user's answers about sites commands connect to in this turn.
  hostAnswers?: { turn?: number; byHost: Map<string, Promise<void>> }
  // What this turn already logged, so a page's many connections or reads make one Activity entry.
  loggedThisTurn?: { turn?: number; keys: Set<string> }
  // The conversation holds private content (mail, files, command output), so an address the model writes may carry it out.
  privateContext?: boolean
  // Default-allowed web reads and command connections still being checked, so a cancelled one neither proceeds nor shows a card.
  webChecks?: Set<{ mcpRequestId?: string; cancelled?: boolean }>
  waiting: Map<string, { kind: WaitKind; text?: string }>
  // Cards for messages held from other sessions, with their titles. Unlike `waiting`, they hold up nothing else.
  heldMessages?: Map<string, string>
  approvals?: Map<string, HostApproval>
  // Personal runs log their connector changes to the activity list.
  personal?: boolean
  scheduledRun?: (status: ScheduledRunEvent) => void
  automaticCheckIn?: true
  untrustedTrigger?: boolean
  scheduledWebReadAll?: boolean
  scheduledAllowedSites?: Set<string>
  onAllowScheduledSite?: (origin: string) => void
  scheduledError?: string
  scheduledCancelled?: boolean
  scheduledBackgroundPending?: boolean
  killTimer?: ReturnType<typeof setTimeout>
  activeTasks: Set<string>
  /** Active tasks that outlive the turn's tool call, by id; the others end with the turn. */
  backgroundTasks?: Set<string>
  /** Tool calls of the turn whose task is still active. */
  taskToolUses?: Map<string, string>
  title?: string
  // A new task names itself after its first real prompt; resumed ones keep their title.
  titlePending?: boolean
  titleRequest?: string
  initialization?: Extract<AgentMessage, { type: "control_response" }>
  requireInitialization?: boolean
  initializationRequest?: string
  initializeWaiters: Map<ServerWebSocket<SocketData>, string>
  historyReady: Promise<void>
  exited: boolean
  // The task's history is still loading; whoever started this CLI attaches or sends right after.
  loadingHistory?: boolean
  restarting?: boolean
  sessionAction?: { requestId: string; rewind: boolean; filesFrom?: string; release: () => void }
}
const runs = new Map<string, AgentRun>()
const workspaceOperations = new Map<string, Promise<void>>()

// CLIs nobody uses any more: their stdin is closed and they exit once their background work is saved.
const closingRuns = new Set<AgentRun>()

const PERSONAL_JOURNAL_FOLD_THRESHOLD = 160
function isRunIdle(run: AgentRun): boolean {
  return !run.clients.size && !run.busy && !run.queue.length && !run.waiting.size && !run.heldMessages?.size && !run.activeTasks?.size && !run.scheduledBackgroundPending && !run.sessionAction && !run.restarting && !run.loadingHistory && !closingRuns.has(run) && !run.exited
}

function currentInitEnvelope(run: AgentRun): Envelope | undefined {
  const envelope = run.initEnvelope
  if (!envelope || envelope.kind !== "agent" || envelope.message.type !== "system" || envelope.message.subtype !== "init") return envelope
  const message = envelope.message
  const model = run.model ?? message.model
  const permissionMode = (run.mode as typeof message.permissionMode | undefined) ?? message.permissionMode
  if (model === message.model && permissionMode === message.permissionMode) return envelope
  return { ...envelope, message: { ...message, model, permissionMode } }
}

function replacePersonalJournal(run: AgentRun, items: import("./sessions").HistoryItem[]): void {
  const init = currentInitEnvelope(run)
  run.history = items
  run.needsJournalFold = false
  run.journal = [
    ...(init ? [init] : []),
    { kind: "history", ...historyPage(items) },
    queueEnvelope(run),
  ]
}

// Progress can replace the last entry without changing the journal length.
function watchJournal(run: AgentRun) {
  const { journal } = run
  const length = journal.length
  const last = journal.at(-1)
  return () => run.journal === journal && journal.length === length && journal.at(-1) === last
}

function foldPersonalJournal(run: AgentRun): void {
  if (!run.personal || !run.sessionId || run.journalFoldPending) return
  if (run.busy || run.exited || run.restarting || run.waiting.size || run.activeTasks.size || run.sessionAction) return
  if (!run.needsJournalFold && run.journal.length <= PERSONAL_JOURNAL_FOLD_THRESHOLD) return
  const sessionId = run.sessionId
  const unchanged = watchJournal(run)
  const pending = loadHistory(run.cwd, sessionId)
    .then((items) => {
      if (!items) return
      if (run.exited || run.restarting || run.busy || run.waiting.size || run.activeTasks.size || run.sessionAction) return
      if (run.sessionId !== sessionId || !unchanged()) return
      replacePersonalJournal(run, items)
    })
    .catch(() => {})
    .finally(() => {
      if (run.journalFoldPending === pending) run.journalFoldPending = undefined
    })
  run.journalFoldPending = pending
}

/** A working side chat may still have something to pass on to its parent, whose CLI stays for it. */
function hasWorkingSideChat(run: AgentRun): boolean {
  return !!run.sessionId && [...runs.values()].some((other) => other.sideChatOf === run.sessionId && !other.exited && !isRunIdle(other))
}

function reclaimIfIdle(run: AgentRun): void {
  if (!isRunIdle(run)) return
  if (hasWorkingSideChat(run)) return
  runs.delete(run.id)
  closingRuns.add(run)
  // End of input rather than a signal: the CLI first finishes saving memories from the last turns (up to 60s).
  run.proc.stdin.end()
  run.killTimer = setTimeout(() => run.proc.kill(), 90_000)
  run.killTimer.unref()
  reclaimParent(run)
}
function reclaimParent(run: AgentRun): void {
  const parent = run.sideChatOf && liveRun(run.sideChatOf)
  if (parent) reclaimIfIdle(parent)
}

// Serialize snapshots and mutations within one workspace, never across projects.
function afterWorkspaceOperation<T>(cwd: string, operation: () => Promise<T>): Promise<T> {
  const key = canonicalCwd(cwd)
  const previous = workspaceOperations.get(key) ?? Promise.resolve()
  const result = previous.then(operation)
  const settled = result.then(() => undefined, () => undefined)
  workspaceOperations.set(key, settled)
  settled.then(() => { if (workspaceOperations.get(key) === settled) workspaceOperations.delete(key) })
  return result
}

function queueEnvelope(run: AgentRun): Envelope {
  return { kind: "queue", messages: run.queue.filter(message => message.id !== run.startingMessageId && !message.synthetic), paused: run.queuePaused }
}
// Reconnects replay the journal in full, so one huge tool result must not be kept verbatim.
// Only prose is shortened: image payloads under `data` must stay intact to remain viewable.
const MAX_REPLAY_TEXT = 100_000
function boundedForReplay(envelope: Envelope, raw: string): Envelope {
  if (envelope.kind !== "agent" || envelope.message.type !== "user" || raw.length <= MAX_REPLAY_TEXT * 2) return envelope
  return JSON.parse(raw, (key, value) =>
    key !== "data" && typeof value === "string" && value.length > MAX_REPLAY_TEXT
      ? `${value.slice(0, MAX_REPLAY_TEXT)}\n… (${value.length - MAX_REPLAY_TEXT} characters not kept after reconnecting)`
      : value) as Envelope
}
// Each progress key has at most one retained entry. Append its replacement
// at the end so replay preserves ordering relative to other events.
function removeLatest(journal: Envelope[], matches: (entry: Envelope) => boolean) {
  const index = journal.findLastIndex(matches)
  if (index !== -1) journal.splice(index, 1)
}

// Consecutive deltas of one content block replay as a single delta. An interrupted message never reaches
// message_stop, so its deltas stay in the journal for as long as the run lives.
function mergedDelta(last: Envelope, next: Envelope): Envelope | undefined {
  if (last.kind !== "agent" || next.kind !== "agent" || last.message.type !== "stream_event" || next.message.type !== "stream_event") return
  const a = last.message.event, b = next.message.event
  if (a.type !== "content_block_delta" || b.type !== "content_block_delta" || a.index !== b.index || last.message.parent_tool_use_id !== next.message.parent_tool_use_id) return
  const x = a.delta, y = b.delta
  const delta = x.type === "text_delta" && y.type === "text_delta" ? { ...y, text: x.text + y.text }
    : x.type === "thinking_delta" && y.type === "thinking_delta" ? { ...y, thinking: x.thinking + y.thinking }
      : x.type === "input_json_delta" && y.type === "input_json_delta" ? { ...y, partial_json: x.partial_json + y.partial_json }
        : undefined
  return delta && { ...next, message: { ...next.message, event: { ...b, delta } } }
}

function setRunMode(run: AgentRun, mode: string) {
  const previous = run.mode
  const limit = previous === "plan" ? run.modeBeforePlan : previous
  if (mode === "plan" && previous !== "plan") run.modeBeforePlan = previous
  run.mode = mode
  runModes.set(run.sessionId ?? run.id, mode)
  if (mode === previous || mode === "plan") return
  // A side chat shares its parent's folder, so lowering the parent lowers it too.
  if (run.sessionId && allowsMore(limit, mode)) for (const [id, parent] of sideChatParents) if (parent === run.sessionId) lowerSideChat(id, mode)
  // Approving a plan picks a mode, which must not exceed the parent's either.
  if (previous === "plan" && run.sideChatOf && run.sessionId) {
    const parent = liveRun(run.sideChatOf)
    const parentMode = parent?.mode === "plan" ? parent.modeBeforePlan : parent?.mode ?? runModes.get(run.sideChatOf)
    if (parentMode && parentMode !== "plan") lowerSideChat(run.sessionId, parentMode)
  }
}

function lowerSideChat(id: string, parentMode: string) {
  const child = liveRun(id)
  if (!allowsMore(child?.mode ?? runModes.get(id), parentMode)) return
  const mode = parentMode === "acceptEdits" ? "acceptEdits" : "default"
  if (!child) return void runModes.set(id, mode)
  write(child, { type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "set_permission_mode", mode } })
  if (child.turnCounter) emit(child, { kind: "agent", message: { type: "system", subtype: "informational", level: "notice", tag: "side_chat_mode", content: `This side chat now uses ${MODE_LABEL[mode]}, because its permission mode allowed more than the main session’s. A new side chat starts in the main session’s mode.` } })
}

export function emit(run: AgentRun, envelope: Envelope) {
  let finishedTask = false
  if (envelope.kind === "agent" && envelope.message.type === "system") {
    const message = envelope.message
    if (message.subtype === "init") run.initEnvelope = envelope
    if (message.subtype === "compact_boundary" && run.personal) run.needsJournalFold = true
    if ((message.subtype === "init" || message.subtype === "status") && message.permissionMode) setRunMode(run, message.permissionMode)
    if (message.subtype === "task_started" || message.subtype === "task_progress") {
      (run.activeTasks ??= new Set()).add(message.task_id)
      if (message.subtype === "task_started") {
        if (message.tool_use_id) (run.taskToolUses ??= new Map()).set(message.tool_use_id, message.task_id)
        else (run.backgroundTasks ??= new Set()).add(message.task_id)
      }
    }
    else if (message.subtype === "task_notification" && ["completed", "failed", "stopped"].includes(message.status ?? "")) {
      run.activeTasks?.delete(message.task_id)
      run.backgroundTasks?.delete(message.task_id)
      for (const [toolUse, task] of run.taskToolUses ?? []) if (task === message.task_id) run.taskToolUses!.delete(toolUse)
      finishedTask = true
    }
  }
  // Once its tool call has returned, a task still active runs in the background.
  if (envelope.kind === "agent" && envelope.message.type === "user" && run.taskToolUses?.size && Array.isArray(envelope.message.message?.content)) {
    for (const block of envelope.message.message.content) {
      const task = block.type === "tool_result" && run.taskToolUses.get(block.tool_use_id)
      if (!task) continue
      run.taskToolUses.delete(block.tool_use_id)
      ;(run.backgroundTasks ??= new Set()).add(task)
    }
  }
  if (envelope.kind === "turn-diff" && envelope.updateOnly) {
    for (const item of run.history ?? []) if (item.kind === "turn-diff" && item.diff.turnIndex === envelope.diff.turnIndex) item.diff = envelope.diff
  }
  const { journal } = run
  if (envelope.kind === "agent") {
    const message = envelope.message
    if (message.type === "tool_progress") removeLatest(journal, entry => entry.kind === "agent" && entry.message.type === "tool_progress" && entry.message.tool_use_id === message.tool_use_id)
    if (message.type === "system" && (message.subtype === "hook_progress" || message.subtype === "hook_response")) removeLatest(journal, entry => entry.kind === "agent" && entry.message.type === "system" && entry.message.subtype === "hook_progress" && entry.message.hook_id === message.hook_id)
    if (message.type === "system" && message.subtype === "task_progress") removeLatest(journal, entry => entry.kind === "agent" && entry.message.type === "system" && entry.message.subtype === "task_progress" && entry.message.task_id === message.task_id)
  } else if (envelope.kind === "log") {
    let count = 0
    removeLatest(journal, entry => entry.kind === "log" && ++count === 50)
  } else if (envelope.kind === "queue") {
    removeLatest(journal, entry => entry.kind === "queue")
  } else if (envelope.kind === "turn-diff-live" || envelope.kind === "turn-diff") {
    removeLatest(journal, entry => entry.kind === "turn-diff-live")
  }
  if (envelope.kind === "agent" && envelope.message.type === "stream_event" && envelope.message.event.type === "message_stop") {
    const parent = envelope.message.parent_tool_use_id
    let start = run.journal.length - 1
    while (start >= 0) {
      const entry = run.journal[start]!
      if (entry.kind === "agent" && entry.message.type === "stream_event" && entry.message.parent_tool_use_id === parent && entry.message.event.type === "message_start") break
      start--
    }
    if (start >= 0) {
      const message = (run.journal[start] as Extract<Envelope, { kind: "agent" }>).message as Extract<AgentMessage, { type: "stream_event" }>
      const id = message.event.type === "message_start" ? message.event.message.id : undefined
      const tail = run.journal.slice(start)
      const starts = tail.filter(entry => entry.kind === "agent" && entry.message.type === "stream_event" && entry.message.parent_tool_use_id === parent && entry.message.event.type === "content_block_start").length
      const confirmed = tail.flatMap(entry => entry.kind === "agent" && entry.message.type === "assistant" && entry.message.parent_tool_use_id === parent && entry.message.message.id === id ? entry.message.message.content : []).length
      // Only discard deltas after this model message is complete and canonical blocks exist.
      if (starts > 0 && confirmed >= starts && !(run.personal && tail.some(entry => entry.kind === "user"))) {
        let write = start
        for (const entry of tail) {
          if (entry.kind === "agent" && entry.message.type === "stream_event" && entry.message.parent_tool_use_id === parent) continue
          journal[write++] = entry
        }
        journal.length = write
      }
    }
  }
  const raw = JSON.stringify(envelope)
  if (envelope.kind !== "turn-diff-action") {
    const last = run.journal.at(-1)
    const merged = last && mergedDelta(last, envelope)
    if (merged) run.journal[run.journal.length - 1] = merged
    else run.journal.push(boundedForReplay(envelope, raw))
  }
  for (const client of run.clients) client.send(raw)
  if (finishedTask) reclaimIfIdle(run)
}
function answerHostApprovals(run: AgentRun, mcpRequestId?: string): void {
  for (const check of run.webChecks ?? []) if (!mcpRequestId || check.mcpRequestId === mcpRequestId) check.cancelled = true
  for (const entry of [...(run.approvals?.values() ?? [])]) {
    if (!mcpRequestId || entry.mcpRequestId === mcpRequestId) entry.answer(false, false, "cancelled")
  }
}

// `ended` marks a card nobody answered: the turn stopped first ("cancelled") or the wait ran out ("expired").
type HostApproval = {
  answer: (allow: boolean, remember?: boolean, ended?: "cancelled" | "expired", updatedPermissions?: unknown[], cascaded?: boolean) => void
  mcpRequestId?: string
  readOnly?: boolean
  webReadOrigin?: string
}
// `readOnly` actions stay available in Plan mode; `remember` offers "Always allow" and resolves with the choice;
// `preapproved` passes the same gate without asking.
// `askInBackground`: a scheduled run asks even when preapproved, because nobody asked for the change there.
// `rememberLabel` names what "Always allow" covers when it is narrower than the action.
// `webReadOrigin`: gates a Personal web read (WebFetch, feed, browser open) with same-origin batching,
// per-chat web-read grant, and per-schedule site persistence. `webReadUrl` passes without asking when it came from the user or a search.
// `log` records a read in the Activity list, without what was asked for.
export type ApproveOptions = { readOnly?: boolean; log?: boolean; remember?: boolean; rememberLabel?: string; preapproved?: boolean; askInBackground?: boolean; webReadOrigin?: string; webReadUrl?: string }
export type ApproveAction = (title: string, input: Record<string, unknown>, options?: ApproveOptions) => Promise<{ remember: boolean }>

// These tools return real addresses in structured fields; only those fields count, because their text also
// carries the model's own query and summaries. WebFetch is left out: its result is written to the model's prompt.
const WEB_SOURCE_TOOLS = new Set(["WebSearch", "mcp__personal_feeds__fetch_feed", "mcp__personal_feeds__search_hn", "mcp__personal_feeds__search_news"])

function normalizeWebUrl(raw: string): string | undefined {
  const url = URL.parse(raw.replace(/[.,;:!?]+$/, ""))
  if (url?.protocol !== "http:" && url?.protocol !== "https:") return undefined
  url.hash = ""
  return url.href
}

function urlsIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s"'<>\\)\]]+/g)].flatMap((match) => normalizeWebUrl(match[0]) ?? [])
}

const WEB_SOURCE_KEYS = new Set(["url", "hnUrl", "feedUrl"])

function addStructuredWebSources(run: AgentRun, value: unknown, key?: string) {
  if (typeof value === "string") {
    const url = key && WEB_SOURCE_KEYS.has(key) ? normalizeWebUrl(value) : undefined
    if (url) (run.webSourceUrls ??= new Set()).add(url)
  } else if (Array.isArray(value)) {
    for (const item of value) addStructuredWebSources(run, item)
  } else if (value && typeof value === "object") {
    for (const [childKey, child] of Object.entries(value)) addStructuredWebSources(run, child, childKey)
  }
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text) } catch { return undefined }
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((block) => block?.type === "text" && typeof block.text === "string" ? block.text : "").join("\n")
}

function addUserSources(run: AgentRun, text: string) {
  const urls = urlsIn(text), sites = sitesNamedIn(text)
  if (!urls.length && !sites.length) return
  addSources(run, urls, sites)
  for (const source of [...urls, ...sites]) (run.userSources ??= new Set()).add(source)
  saveUserSources(run)
}

function saveUserSources(run: AgentRun) {
  if (!run.sessionId || !run.userSources) return
  try {
    savePersonalChatSources(run.sessionId, [...new Set([...personalChatSources(run.sessionId), ...run.userSources])])
  } catch (error) { console.error(`Could not save the sites named in a chat: ${String(error)}`) }
}

function addSources(run: AgentRun, urls: string[], sites: string[]) {
  for (const url of urls) (run.webSourceUrls ??= new Set()).add(url)
  for (const site of sites) (run.userSites ??= new Set()).add(site)
}

function restoreUserSources(run: AgentRun, sessionId: string) {
  const isUrl = (item: string) => /^https?:/.test(item), saved = personalChatSources(sessionId)
  addSources(run, saved.filter(isUrl), saved.filter((item) => !isUrl(item)))
}

// Tools whose results bring in nothing private. Reading a browser page is not one: the user may be signed in there. Any other tool, including ones added later, marks the conversation private.
const PUBLIC_TOOLS = new Set([
  ...WEB_SOURCE_TOOLS, "WebFetch", "ToolSearch", "TodoWrite", "AskUserQuestion", "Write", "Edit",
  "mcp__personal_browser__browser_open", "mcp__personal_agent__send_to_user",
  ...["create", "update", "delete"].map((name) => `mcp__noa_schedule__${name}_scheduled_task`),
])

function readsPrivateContent(message: AgentMessage): boolean {
  if (message.type !== "assistant" || !Array.isArray(message.message.content)) return false
  return (message.message.content as any[]).some((block) => {
    if (block?.type !== "tool_use" || PUBLIC_TOOLS.has(block.name)) return false
    // Nearly every Personal chat reads its memory notes, and their index is in the prompt already.
    const path = block.name === "Read" ? block.input?.file_path : undefined
    return typeof path !== "string" || !resolve(personalDir(), path).startsWith(personalMemoryDir() + sep)
  })
}

function trackWebSources(run: AgentRun, message: AgentMessage) {
  if (run.personal && readsPrivateContent(message)) run.privateContext = true
  if (!run.personal || (message.type !== "assistant" && message.type !== "user") || !Array.isArray(message.message.content)) return
  for (const block of message.message.content as any[]) {
    if (block.type === "tool_use" && WEB_SOURCE_TOOLS.has(block.name)) (run.webSourceToolIds ??= new Set()).add(block.id)
    else if (block.type === "tool_use" && block.name === "WebFetch") (run.webFetchUrls ??= new Map()).set(block.id, normalizeWebUrl(String(block.input?.url ?? "")) ?? "")
    else if (block.type === "tool_result" && run.webFetchUrls?.has(block.tool_use_id)) {
      const from = run.webFetchUrls.get(block.tool_use_id)!
      run.webFetchUrls.delete(block.tool_use_id)
      // Only a redirect answer has a 3xx code, and the tool, not the page, writes its text.
      const output = (block.tool_use_result ?? (message as { tool_use_result?: unknown }).tool_use_result) as { code?: number; result?: string } | undefined
      const target = output?.code && output.code >= 300 && output.code < 400 ? normalizeWebUrl(/^Redirect URL: (\S+)$/m.exec(output.result ?? "")?.[1] ?? "") : undefined
      if (target && (run.webSourceUrls?.has(from) || run.redirectUrls?.has(from))) (run.redirectUrls ??= new Set()).add(target)
    }
    else if (block.type === "tool_result" && run.webSourceToolIds?.delete(block.tool_use_id)) {
      // WebSearch's structured output, or the JSON a feed tool returns as text.
      addStructuredWebSources(run, block.tool_use_result ?? (message as { tool_use_result?: unknown }).tool_use_result)
      addStructuredWebSources(run, parseJson(contentText(block.content)))
    }
  }
}

const CANCELLED = "The turn stopped before the user answered."
const NOT_APPROVED = "The user declined this on Noa's approval card. It is not a macOS permission problem. Do not retry it or look for another way; go on without it, or tell the user what it was needed for."
const WEB_REFUSED = "This address was not opened: it is not a public page, or it is one you wrote yourself that could carry the user's private information. Do not try variations of it. Find the page with search_news (or WebSearch, if you have it) and open a link from the results; for a page that is not news, fetch_feed also reads https://www.bing.com/search?format=rss&q=<words> and its results open. If only this address will do, tell the user in your reply; they can send you the address."

function webPreapproved(run: AgentRun, options: ApproveOptions): boolean {
  const origin = options.webReadOrigin!
  return readBrowserSites().includes(origin) ||
    Boolean(run.scheduledAllowedSites?.has(origin)) ||
    // Allowing every page in a chat does not cover carrying out what the chat read later.
    ((run.webReadAll === true || Boolean(run.scheduledRun && run.scheduledWebReadAll)) && !(run.privateContext && options.webReadUrl && mayCarryPrivateData(options.webReadUrl))) ||
    Boolean(options.webReadUrl && run.webSourceUrls?.has(normalizeWebUrl(options.webReadUrl) ?? ""))
}

// Whether a page may be read without the user when web pages are set to Always allow.
async function mayReadPage(run: AgentRun, options: ApproveOptions): Promise<boolean> {
  if (webPreapproved(run, options)) return true
  const url = options.webReadUrl!
  if (isSearchPage(url)) return true
  if (run.redirectUrls?.has(normalizeWebUrl(url) ?? "")) return isPublicUrl(url)
  if (mayCarryPrivateData(url) || !await isPublicUrl(url)) return false
  if (!run.privateContext) return true
  // Anyone can get a site into search results, so a result vouches for its own address, not for the rest of the site.
  const host = siteOf(URL.parse(url)?.hostname ?? "")
  return isReadableSite(host) || Boolean(run.userSites?.has(host))
}

function recordActivity(run: AgentRun, title: string, outcome: PersonalActivity["outcome"], input?: Record<string, unknown>, oncePerTurn = false) {
  if (!run.personal) return
  if (oncePerTurn) {
    if (!run.loggedThisTurn || run.loggedThisTurn.turn !== run.turn?.index) run.loggedThisTurn = { turn: run.turn?.index, keys: new Set() }
    const key = JSON.stringify([title, outcome, input])
    if (run.loggedThisTurn.keys.has(key)) return
    run.loggedThisTurn.keys.add(key)
  }
  recordPersonalActivity({ sessionId: run.sessionId, title, input, outcome })
}

// A command's connection. Allowed means common download sites and sites the user named or saved; others are refused
// without a card, since a command can send anything it read. A site the task's own prompt names, or a common one that
// takes uploads, asks once.
async function approveConnection(run: AgentRun, rawHost: string, requestId: string): Promise<void> {
  const host = normalizeHost(rawHost), access = readToolAccess().network, title = "Let a command connect to the internet?"
  if (access === "deny") throw new Error("The user turned this off in Profile → Connectors → Agent actions.")
  if (run.exited || run.turn?.interrupted) throw new Error("This turn has ended.")
  const saved = readNetworkHosts().some((item) => siteOf(item) === siteOf(host))
  if (saved || (access === "allow" && !takesUploads(host) && (isCommandHost(host) || run.userSites?.has(siteOf(host))))) return recordActivity(run, title, "auto", { host }, true)
  if (access === "allow" && !takesUploads(host) && !(run.scheduledRun && run.scheduledPromptSites?.has(siteOf(host)))) {
    recordActivity(run, title, "blocked", { host }, true)
    throw new Error(`Noa does not let commands connect to ${host}. Retrying, mirrors and direct connections are blocked too. Use search_news, fetch_feed or WebFetch to read the web instead.`)
  }
  // One command can open many connections to a host, so an answer holds for the rest of the turn.
  if (!run.hostAnswers || run.hostAnswers.turn !== run.turn?.index) run.hostAnswers = { turn: run.turn?.index, byHost: new Map() }
  const { byHost } = run.hostAnswers
  const check = { mcpRequestId: requestId, cancelled: false }
  const checks = run.webChecks ??= new Set()
  checks.add(check)
  try {
    // Waiting on another connection's card that was withdrawn is not a refusal of this one, which then asks itself.
    for (let shared = byHost.get(host); shared; shared = byHost.get(host)) {
      try { return await shared } catch (error) {
        if ((error as Error).message !== CANCELLED || check.cancelled || run.exited || run.turn?.interrupted) throw error
      }
    }
    const answer = approveHostAction(run, title, { host }, requestId, { remember: true, rememberLabel: `Always allow ${host}` })
      .then(({ remember }) => { if (remember) allowNetworkHost(host) })
      // A request withdrawn or left unanswered is not an answer.
      .catch((error) => { if ((error as Error).message !== NOT_APPROVED) byHost.delete(host); throw error })
    byHost.set(host, answer)
    await answer
  } finally { checks.delete(check) }
}

async function approveHostAction(run: AgentRun, title: string, input: Record<string, unknown>, mcpRequestId?: string, options: ApproveOptions = {}): Promise<{ remember: boolean }> {
  if (options.webReadOrigin) {
    const access = readWebAccess()
    if (access === "deny") throw new Error("The user turned web pages off in Profile → Connectors → Agent actions. Don't look for another way to do it; tell the user.")
    if (access === "allow" && options.webReadUrl) {
      const check = { mcpRequestId, cancelled: false }
      const checks = run.webChecks ??= new Set()
      checks.add(check)
      try {
        await run.historyReady
        const readable = await mayReadPage(run, options)
        if (check.cancelled || run.exited || run.turn?.interrupted) throw new Error("This turn has ended.")
        if (readable) return { remember: false }
        // The task's own prompt names this site, so the user can allow it once for the task.
        if (run.scheduledRun && run.scheduledPromptSites?.has(siteOf(URL.parse(options.webReadUrl)?.hostname ?? ""))) return askHostAction(run, title, input, mcpRequestId, options)
        recordActivity(run, title, "blocked", { site: options.webReadOrigin }, true)
        throw new Error(WEB_REFUSED)
      } finally { checks.delete(check) }
    }
  }
  return askHostAction(run, title, input, mcpRequestId, options)
}

function askHostAction(run: AgentRun, title: string, input: Record<string, unknown>, mcpRequestId: string | undefined, options: ApproveOptions): Promise<{ remember: boolean }> {
  if (run.exited || run.turn?.interrupted) return Promise.reject(new Error("This turn has ended."))
  if (run.mode === "plan" && !options.readOnly) return Promise.reject(new Error("This action is unavailable in Plan mode."))
  const webOrigin = options.webReadOrigin
  if (webOrigin) {
    if (webPreapproved(run, options)) return Promise.resolve({ remember: false })
  }
  const record = (outcome: PersonalActivity["outcome"]) => {
    if (!options.readOnly) recordActivity(run, title, outcome, input)
    else if (options.log) recordActivity(run, title, outcome, undefined, outcome === "auto")
  }
  if (options.preapproved && !(options.askInBackground && run.scheduledRun)) {
    record("auto")
    return Promise.resolve({ remember: false })
  }
  const isScheduledWeb = Boolean(webOrigin && run.scheduledRun && run.onAllowScheduledSite)
  const webHost = webOrigin ? (URL.parse(webOrigin)?.host ?? webOrigin) : undefined
  const permissionSuggestions = webOrigin
    ? [
        { type: "personalWebTurn", destination: "session", label: isScheduledWeb ? "Allow all web reads for this run" : "Allow all web reads in this chat" },
        { type: "personalAlwaysAllow", destination: "personalSettings", label: `Always allow ${webHost}` },
      ]
    : options.remember
      ? [{ type: "personalAlwaysAllow", destination: "personalSettings", ...(options.rememberLabel && { label: options.rememberLabel }) }]
      : undefined
  const allowLabel = isScheduledWeb ? "Allow for this scheduled task" : undefined
  const id = crypto.randomUUID()
  const approvals = run.approvals ??= new Map<string, HostApproval>()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => approvals.get(id)?.answer(false, false, "expired"), 15 * 60_000)
    timer.unref?.()
    approvals.set(id, {
      mcpRequestId,
      readOnly: options.readOnly,
      webReadOrigin: webOrigin,
      answer: (allow, remember = false, ended, updatedPermissions, cascaded = false) => {
        clearTimeout(timer)
        approvals.delete(id)
        setRunWaiting(run, id, undefined)
        run.journal = run.journal.filter((entry) => !(entry.kind === "agent" && entry.message.type === "control_request" && entry.message.request_id === id))
        emit(run, { kind: "agent", message: { type: "control_cancel_request", request_id: id } })
        record(allow ? "approved" : ended ?? "denied")
        if (allow) {
          if (webOrigin && !cascaded) {
            const hasList = Array.isArray(updatedPermissions) && updatedPermissions.length > 0
            const grantWebTurn = hasList && updatedPermissions.some((p) => (p as { type?: string })?.type === "personalWebTurn")
            const grantAlwaysSite = hasList
              ? updatedPermissions.some((p) => (p as { type?: string })?.type === "personalAlwaysAllow")
              : remember
            if (grantWebTurn) {
              run.webReadAll = true
              if (run.scheduledRun) run.scheduledWebReadAll = true
            }
            if (grantAlwaysSite) {
              allowBrowserSite(webOrigin)
            } else if (!grantWebTurn && isScheduledWeb) {
              run.scheduledAllowedSites ??= new Set()
              run.scheduledAllowedSites.add(webOrigin)
              run.onAllowScheduledSite?.(webOrigin)
            }
            for (const [otherId, other] of [...approvals.entries()]) {
              if (!approvals.has(otherId) || !other.webReadOrigin) continue
              if (grantWebTurn || other.webReadOrigin === webOrigin) {
                other.answer(true, false, undefined, undefined, true)
              }
            }
          }
          resolve({ remember })
        }
        else reject(new Error(ended === "cancelled" ? CANCELLED : ended === "expired" ? "The user did not answer within 15 minutes." : NOT_APPROVED))
      },
    })
    setRunWaiting(run, id, { kind: "permission", text: title })
    emit(run, { kind: "agent", message: { type: "control_request", request_id: id, request: {
      subtype: "can_use_tool", tool_name: "Personal Agent", tool_use_id: id, title,
      input,
      ...(allowLabel && { allow_label: allowLabel }),
      ...(permissionSuggestions && { permission_suggestions: permissionSuggestions }),
    } } })
    runHooks.waiting?.(runInfo(run))
  })
}

const SCHEDULED_PROGRESS_SYSTEM_SUBTYPES = new Set(["task_started", "task_progress", "task_notification", "hook_progress", "hook_response"])

export type ScheduledRunEvent = { state: "running" | "waiting" | "succeeded" | "failed" | "cancelled" | "interrupted"; error?: string }

function setRunWaiting(run: AgentRun, id: string, wait: { kind: WaitKind; text?: string } | undefined) {
  if (wait) run.waiting.set(id, wait)
  else run.waiting.delete(id)
  if (run.scheduledRun) run.scheduledProgressAt = Date.now()
  run.scheduledRun?.({ state: run.waiting.size ? "waiting" : "running" })
}

function finishScheduledRun(run: AgentRun, event: ScheduledRunEvent) {
  const report = run.scheduledRun
  run.scheduledRun = undefined
  report?.(event)
}

function write(run: AgentRun, message: unknown): boolean {
  try {
    run.proc.stdin.write(`${JSON.stringify(message)}\n`)
    run.proc.stdin.flush()
    return true
  } catch (error) {
    emit(run, { kind: "log", text: `Could not send to agent: ${error instanceof Error ? error.message : String(error)}` })
    return false
  }
}
async function lines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void | Promise<void>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let start = 0
    let at: number
    while ((at = buffer.indexOf("\n", start)) !== -1) {
      await onLine(buffer.slice(start, at))
      start = at + 1
    }
    if (start > 0) buffer = buffer.slice(start)
  }
  if (buffer) await onLine(buffer)
}
function flushTimeline(run: AgentRun) {
  run.pendingTimeline = (run.pendingTimeline ?? []).filter(record => {
    try {
      const afterUuid = findTurnUserMessage(run.cwd, record.sessionId, record.offset, true)
      if (!afterUuid) return true
      appendTimelineEvent(run.cwd, record.sessionId, { turn: record.turn, afterUuid, message: record.message })
    }
    catch (error) { emit(run, { kind: "log", text: `Could not save activity: ${String(error)}` }) }
    return false
  })
}

async function startNext(run: AgentRun) {
  await afterWorkspaceOperation(run.cwd, () => startNextSerialized(run))
}

async function refreshStaleRun(run: AgentRun): Promise<void> {
  if (!run.sessionId || !run.cliRoot || run.restarting || run.exited) return
  run.restarting = true
  for (const id of [...(run.heldMessages?.keys() ?? [])]) {
    removeCard(run, id)
    emitKept(run, { type: "system", subtype: "informational", level: "warning", tag: "peer_message", content: "A message waiting for your approval was not delivered, because this chat restarted." })
  }
  const clients = [...run.clients].filter((ws) => ws.readyState === 1)
  run.clients.clear()
  const pendingQueue = run.queue
  run.queue = []
  const title = run.title
  run.proc.kill()
  await run.proc.exited
  const hasTranscript = existsSync(transcriptPath(run.cwd, run.sessionId))
  const fresh = spawnRun(
    {
      cwd: run.cwd,
      runtimeId: run.id,
      model: run.model,
      outputStyle: run.outputStyle,
      ...(hasTranscript ? { resume: run.sessionId } : { sessionId: run.sessionId }),
    },
    run.cliRoot,
    { ...run, queue: pendingQueue },
  )
  fresh.title = title
  for (const client of clients) {
    if (client.readyState === 1) {
      client.data.run = fresh
      fresh.clients.add(client)
    }
  }
  await fresh.historyReady
  if (fresh.exited) return
  fresh.queuePaused = false
  if (!fresh.requireInitialization || fresh.initialization) {
    void startNext(fresh)
  }
}

function prependPersonalContext(content: QueuedMessage["content"], context: string): QueuedMessage["content"] {
  if (typeof content === "string") return `${context}\n\n${content}`
  return [{ type: "text", text: context }, ...content]
}

async function startNextSerialized(run: AgentRun) {
  if (run.requireInitialization && !run.initialization) return
  if (run.busy || run.scheduledBackgroundPending || run.waiting.size || run.exited || run.restarting || !run.queue.length) return
  // If connectors or session tools changed while this CLI was idle, transparently respawn with --resume
  // before sending the next message so existing chats pick up new tools immediately.
  if (
    run.sessionId &&
    run.cliRoot &&
    run.runtimeSignature !== undefined &&
    !run.scheduledRun &&
    !run.turn &&
    !run.activeTasks.size &&
    !run.sessionAction &&
    // Only this process has a held message, so it stays until the card is answered, unless the side chat may no longer change files.
    (!run.heldMessages?.size || (sideChatReadOnly(run.cwd, run.sessionId) && !JSON.parse(run.runtimeSignature).readOnly)) &&
    // A finished scheduled run the user continues becomes an ordinary chat, whose commands may write outside Personal.
    (run.scheduledSandbox || runtimeSignatureChanged(run, run.sessionId))
  ) {
    await refreshStaleRun(run)
    return
  }
  const next = run.queue[0]!
  run.busy = true
  run.startingMessageId = next.id
  emit(run, queueEnvelope(run))
  run.turnSucceeded = undefined
  const index = ++run.turnCounter
  // Snapshot before the user message is written, so the turn's diff starts here (Coding only).
  const transcriptOffset = run.sessionId ? await fileSize(transcriptPath(run.cwd, run.sessionId)) : 0
  const before = run.personal ? null : await captureTree(run.cwd).catch(() => null)
  if (run.exited) {
    await disposeSnapshot(before)
    run.busy = false
    run.startingMessageId = undefined
    emit(run, queueEnvelope(run))
    return
  }
  run.queue = run.queue.filter(message => message.id !== next.id)
  run.startingMessageId = undefined
  flushTimeline(run)
  run.pendingTimeline = []
  run.lastTranscriptUuid = undefined
  run.turn = { index, transcriptOffset, startedAt: Date.now(), before, changes: createChangeCollector() }
  // A scheduled prompt may have been written by the model, so only messages the user sent count as sources.
  if (run.personal && !next.synthetic && !next.modelWritten && !run.scheduledRun) addUserSources(run, contentText(next.content))
  let cliContent = next.content
  if (run.personal && !run.scheduledRun && !next.synthetic && index === 1 && !(run.history && run.history.length > 0)) {
    const recent = recentPersonalUpdates()
    if (recent.length > 0) {
      cliContent = prependPersonalContext(next.content, formatRecentBriefings(recent))
    }
  }
  // Briefings and earlier replies can quote mail and files.
  if (run.personal && RUN_CONTEXT_TAGS.some((tag) => contentText(cliContent).includes(tag))) run.privateContext = true
  if (!write(run, { type: "user", message: { role: "user", content: cliContent }, parent_tool_use_id: null, uuid: next.id, ...(next.synthetic && { isSynthetic: true }) })) {
    run.queue.unshift(next)
    run.busy = false
    run.turnCounter--
    run.turn = undefined
    await disposeSnapshot(before)
    emit(run, queueEnvelope(run))
    return
  }
  run.scheduledRun?.({ state: "running" })
  emit(run, queueEnvelope(run))
  emit(run, { kind: "user", id: next.id, content: next.content, at: run.personal ? Date.now() : next.at ?? Date.now(), ...(next.synthetic && { synthetic: true }) })
  if (!next.synthetic) requestSessionTitle(run, next.content)
}

// The CLI persists the title as the transcript's ai-title, so the sidebar and the
// terminal resume picker show the same name.
function requestSessionTitle(run: AgentRun, content: QueuedMessage["content"]) {
  if (!run.titlePending) return
  const text = typeof content === "string" ? content : content.filter((b) => b.type === "text").map((b) => b.text).join("\n")
  if (!text.trim() || text.trimStart().startsWith("/")) return
  run.titlePending = false
  run.titleRequest = crypto.randomUUID()
  write(run, { type: "control_request", request_id: run.titleRequest, request: { subtype: "generate_session_title", description: text, persist: true } })
}

function trackTurnResult(run: AgentRun, message: AgentMessage) {
  const turn = run.turn
  if (run.personal || !turn || message.type !== "user") return
  const hasToolResult = Array.isArray(message.message.content)
    && message.message.content.some((block) => block.type === "tool_result")
  if (!hasToolResult) return
  let fileChanged = false
  const track = (result: unknown) => {
    if (trackToolResult(turn.changes, result)) fileChanged = true
  }
  if (message.tool_use_result) track(message.tool_use_result)
  if (Array.isArray(message.message.content))
    for (const block of message.message.content)
      if (block.type === "tool_result" && block.tool_use_result) track(block.tool_use_result)
  // The live diff comes from patch batches, not from a git snapshot.
  if (fileChanged) scheduleLiveDiff(run)
}

function scheduleLiveDiff(run: AgentRun) {
  const turn = run.turn
  if (!turn || turn.finalizing || turn.liveTimer) return
  // The first file change appears immediately, then at most twice a second.
  const wait = turn.liveAt ? Math.max(0, 500 - (Date.now() - turn.liveAt)) : 0
  turn.liveTimer = setTimeout(() => {
    turn.liveTimer = undefined
    void computeLiveDiff(run)
  }, wait)
}

export async function computeLiveDiff(run: AgentRun) {
  const turn = run.turn
  if (!turn || turn.finalizing) return
  turn.liveAt = Date.now()
  // Tool-result patches are the live source; the completed card diffs
  // the same files between worktree snapshots.
  const diff = await collectDiff(run.cwd, turn.changes).catch(() => undefined)
  if (diff !== undefined && run.turn === turn && !turn.finalizing)
    emit(run, { kind: "turn-diff-live", diff: { ...(diff ?? { files: [], additions: 0, deletions: 0 }), turnIndex: turn.index } })
}

async function turnDiffAction(run: AgentRun, turnIndex: number, action: "undo" | "reapply") {
  const fail = (result: TurnDiffActionResult) =>
    emit(run, { kind: "turn-diff-action", turnIndex, action, result })
  await afterWorkspaceOperation(run.cwd, async () => {
    const cwdKey = canonicalCwd(run.cwd)
    if ([...runs.values()].some((active) => canonicalCwd(active.cwd) === cwdKey && !active.exited && (active.busy || active.sessionAction || active.waiting.size || active.activeTasks.size)))
      return fail({ ok: false, errorCode: "apply-failed", error: "Wait for running tasks in this workspace to finish before changing a workspace snapshot.", appliedPaths: [], skippedPaths: [], conflictedPaths: [] })
    if (!run.sessionId)
      return fail({ ok: false, errorCode: "no-patch", appliedPaths: [], skippedPaths: [], conflictedPaths: [] })
    const record = findTurnDiff(run.cwd, run.sessionId, turnIndex)
    if (!record)
      return fail({ ok: false, errorCode: "no-patch", appliedPaths: [], skippedPaths: [], conflictedPaths: [] })
    if (record.diff.undoable === false)
      return fail({ ok: false, errorCode: "apply-failed", error: "Undo is unavailable for this turn’s current file state.", appliedPaths: [], skippedPaths: [], conflictedPaths: [] })
    const result = await applyTurnDiff(
      run.cwd,
      record.patch ?? record.diff.patch,
      action === "undo",
      record.diff.files.map((file) => file.path),
    )
    if (result.ok) {
      const updated = setTurnDiffReverted(run.cwd, run.sessionId, turnIndex, action === "undo")
      if (updated) emit(run, { kind: "turn-diff", diff: updated.diff, updateOnly: true })
    }
    emit(run, { kind: "turn-diff-action", turnIndex, action, result })
  })
}

export function finalizeTurnDiff(run: AgentRun): Promise<void> {
  const turn = run.turn
  if (!turn) return Promise.resolve()
  if (turn.finalizing) return turn.finalizing
  if (turn.liveTimer) clearTimeout(turn.liveTimer)
  if (run.personal) {
    run.turn = undefined
    return Promise.resolve()
  }
  turn.finalizing = afterWorkspaceOperation(run.cwd, async () => {
    try {
      // Only files this turn's edit tools touched: other sessions and agents
      // may be changing the same worktree concurrently.
      const touchedAbs = [...turn.changes.files.keys()]
      const paths = touchedAbs.map((path) => relative(run.cwd, path))
      const after = paths.length ? await captureTree(run.cwd, touchedAbs).catch(() => null) : null
      try {
        // Keep the full patch for Undo; only the client view is capped.
        const scoped = turn.before && after
          ? paths.length ? await diffTrees(run.cwd, turn.before, after, Number.POSITIVE_INFINITY, paths).catch(() => undefined) : null
          : turn.before && paths.length === 0 ? null : undefined
        let diff = scoped ?? null
        const fallback = run.additionalDirectories.length
          ? await collectDiff(run.cwd, turn.changes).catch(() => null)
          : null
        if (fallback) diff = mergeTurnDiffs(diff, fallback)
        // Outside git, rebuild the turn from the tool results the CLI returned.
        let collected = false
        if (!diff) {
          const result = await collectDiff(run.cwd, turn.changes).catch(() => undefined)
          if (result !== undefined) { diff = result; collected = true }
        }
        if (!diff || diff.files.length === 0) {
          if ((scoped === null && !fallback) || (!turn.before && collected))
            emit(run, { kind: "turn-diff-live", diff: { files: [], additions: 0, deletions: 0, turnIndex: turn.index } })
          return
        }
        const view = diffForView(diff)
        const shown = { ...view.diff, turnIndex: turn.index }
        const userMessageId = run.sessionId
          ? findTurnUserMessage(run.cwd, run.sessionId, turn.transcriptOffset)
          : undefined
        if (run.sessionId) {
          try {
            appendTurnDiff(run.cwd, run.sessionId, {
              index: turn.index,
              userMessageId,
              diff: shown,
              patch: view.fullPatch,
            })
          } catch {
            // A read-only config dir should not take down the turn.
          }
        }
        emit(run, { kind: "turn-diff", diff: shown })
      } finally {
        await disposeSnapshot(turn.before)
        await disposeSnapshot(after)
      }
    } finally {
      run.turn = undefined
    }
  })
  return turn.finalizing
}
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}
// A CLI outside this server (a terminal REPL, another GUI) registered as writing this task.
// Mirrors the CLI's own resume refusal, so the GUI follows instead of starting a second writer.
export function externalHolder(sessionId: string): { pid: number; status?: string } | undefined {
  const dir = join(configHome(), "sessions")
  let files: string[]
  try { files = readdirSync(dir) } catch { return undefined }
  const own = new Set([...runs.values()].map(run => run.proc.pid))
  for (const file of files) {
    if (!/^\d+\.json$/.test(file)) continue
    const pid = Number(file.slice(0, -5))
    if (own.has(pid) || !processAlive(pid)) continue
    try {
      const entry = JSON.parse(readFileSync(join(dir, file), "utf8"))
      if (entry.sessionId !== sessionId || entry.kind !== "interactive" || entry.ppid === process.pid || !sameProcess(pid, entry.processStartedAt)) continue
      return { pid, status: entry.status }
    } catch {}
  }
  const pid = claimHolder(sessionId)
  return pid && !own.has(pid) ? { pid } : undefined
}
// A CLI claims a task before resuming it and names it in its PID file only afterwards.
function claimHolder(sessionId: string): number | undefined {
  try {
    const entry = JSON.parse(readFileSync(join(configHome(), "sessions", `${sessionId}.claim`), "utf8"))
    if (typeof entry.pid !== "number" || entry.ppid === process.pid || !processAlive(entry.pid) || !sameProcess(entry.pid, entry.processStartedAt)) return undefined
    return entry.pid
  } catch {
    return undefined
  }
}
// A crashed holder leaves its file behind; a recycled PID is not the writer.
function sameProcess(pid: number, startedAt: unknown): boolean {
  if (typeof startedAt !== "string") return true
  const birth = Bun.spawnSync(["ps", "-p", String(pid), "-o", "lstart="], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).stdout.toString().trim()
  return !birth || birth === startedAt
}
function holderStatus(pid: number, sessionId: string): { held: boolean; status?: string } {
  if (!processAlive(pid)) return { held: false }
  const dir = join(configHome(), "sessions")
  try {
    const entry = JSON.parse(readFileSync(join(dir, `${pid}.json`), "utf8"))
    if (entry.sessionId === sessionId) return { held: true, status: entry.status }
  } catch {
    // The PID file goes before shutdown finishes; the process still writes until it exits.
    return { held: true }
  }
  return { held: claimHolder(sessionId) === pid }
}
const MAX_FOLLOW_DELAY_MS = 5_000
// Shows the holder's transcript as it grows; once the holder lets go, the client reconnects and resumes normally.
function followExternal(ws: ServerWebSocket<SocketData>, sessionId: string, holder: { pid: number; status?: string }) {
  const path = transcriptPath(ws.data.cwd, sessionId)
  let size = -1
  let status = holder.status
  let refreshing = false
  let nextLoadAt = 0
  ws.send(JSON.stringify({ kind: "external", pid: holder.pid, status }))
  const tick = async () => {
    if (ws.readyState !== 1) return clearInterval(timer)
    if (refreshing) return
    refreshing = true
    try {
      const current = holderStatus(holder.pid, sessionId)
      if (!current.held) {
        clearInterval(timer)
        ws.close(4000, "Released by the other Noa process")
        return
      }
      if (current.status && current.status !== status) {
        status = current.status
        ws.send(JSON.stringify({ kind: "external", pid: holder.pid, status }))
        // A turn that just ended wrote its reply; show it with the new status.
        nextLoadAt = 0
      }
      let next = size
      try { next = statSync(path).size } catch {}
      if (next !== size && performance.now() >= nextLoadAt) {
        const started = performance.now()
        // Holds if the load fails, which is then tried again.
        nextLoadAt = started + MAX_FOLLOW_DELAY_MS
        const items = await loadHistory(ws.data.cwd, sessionId)
        size = next
        // Each load reads the whole transcript, so a large one is followed less often instead of keeping the bridge busy.
        const loaded = performance.now()
        nextLoadAt = loaded + Math.min((loaded - started) * 4, MAX_FOLLOW_DELAY_MS)
        if (items) ws.data.following = items
        if (items && ws.readyState === 1) ws.send(JSON.stringify({ kind: "history", ...historyPage(items) }))
      }
    } catch (error) {
      if (ws.readyState === 1) ws.send(JSON.stringify({ kind: "log", text: `Could not follow the task: ${String(error)}` }))
    } finally {
      refreshing = false
    }
  }
  const timer = setInterval(tick, 500)
  // Show the transcript right away instead of an empty view until the first poll.
  void tick()
}
interface SpawnOptions {
  cwd: string
  resume?: string
  // A new task started under a known id, so its starter can address it before the CLI reports one.
  sessionId?: string
  runtimeId: string
  mode?: string
  model?: string
  outputStyle?: string
  // Started with no window, so no client sends initialize; the bridge does, and later clients share the answer.
  headless?: boolean
  scheduledRun?: (event: ScheduledRunEvent) => void
  automaticCheckIn?: true
  untrustedTrigger?: boolean
  title?: string
  scheduledAllowedSites?: string[]
  scheduledPrompt?: string
  onAllowScheduledSite?: (origin: string) => void
}
export interface SessionToolServer {
  server: string
  appendSystemPrompt?: string
  mcp: (message: { id?: string | number; method: string; params?: any }, approve: ApproveAction, automaticCheckIn?: boolean) => Promise<unknown>
}
type SessionToolProvider = (cwd: string, sessionId: string) => SessionToolServer | undefined
const sessionToolProviders: SessionToolProvider[] = []
export function registerSessionToolProvider(provider: SessionToolProvider): void {
  sessionToolProviders.push(provider)
}
// Set by the project coordinator: what a coordinator's CLI is started with, the session tools it serves,
// and the events of the tasks it watches.
export const runHooks: {
  coordinator?: (cwd: string, sessionId: string) => { appendSystemPrompt: string; server: string } | undefined
  // Session tools for a task that is not a coordinator, such as a chat that sets up a scheduled task.
  tools?: (sessionId: string) => { appendSystemPrompt: string; server: string; mcp: (message: { id?: string | number; method: string; params?: any }) => Promise<unknown> } | undefined
  mcp?: (cwd: string, sessionId: string, message: { id?: string | number; method: string; params?: any }) => Promise<unknown>
  settled?: (run: RunInfo) => void
  waiting?: (run: RunInfo) => void
  seen?: (sessionId: string) => void
} = {}
function resolveExtraToolServers(cwd: string, sessionId: string): SessionToolServer[] {
  return sessionToolProviders.flatMap((provider) => {
    const server = provider(cwd, sessionId)
    return server ? [server] : []
  })
}
function runtimeMcpConfigContent(cwd: string): string {
  if (!isPersonalCwd(cwd)) return ""
  const path = personalMcpConfigPath()
  try { return path ? readFileSync(path, "utf8") : "" } catch { return "" }
}

function computeRuntimeSignature(cwd: string, sessionId: string, mcpConfigContent = runtimeMcpConfigContent(cwd)): string {
  const coordinator = runHooks.coordinator?.(cwd, sessionId)
  const primaryTools = coordinator ?? runHooks.tools?.(sessionId)
  const extraTools = resolveExtraToolServers(cwd, sessionId)
  const mcpServerNames = [...new Set([
    ...(primaryTools ? [primaryTools.server] : []),
    ...extraTools.map((item) => item.server),
  ])]
  const initPrompts = [
    ...(primaryTools?.appendSystemPrompt ? [primaryTools.appendSystemPrompt] : []),
    ...extraTools.flatMap((item) => (item.appendSystemPrompt ? [item.appendSystemPrompt] : [])),
  ]
  return JSON.stringify({ mcpServerNames, initPrompts, mcpConfigContent, readOnly: sideChatReadOnly(cwd, sessionId) })
}
function runtimeSignatureChanged(run: AgentRun, sessionId: string): boolean {
  const content = runtimeMcpConfigContent(run.cwd)
  return computeRuntimeSignature(run.cwd, sessionId, content) !== run.runtimeSignature ||
    (run.personalMcpRevision !== undefined && run.personalMcpRevision !== personalMcpRevision(content))
}
export interface RunInfo { cwd: string; sessionId?: string; failed: boolean; waitingKinds: WaitKind[] }
const runInfo = (run: AgentRun): RunInfo => ({ cwd: run.cwd, sessionId: run.sessionId, failed: run.turnSucceeded === false, waitingKinds: [...new Set([...run.waiting.values()].map((wait) => wait.kind))] })
// Whether new mail or the automatic check-in started this chat, which its transcript still tells after a restart.
function startedFromOutside(cwd: string, sessionId: string): boolean {
  try {
    const text = readFileSync(transcriptPath(cwd, sessionId), "utf8")
    return text.includes("<trigger-mail nonce=") || text.includes(CHECK_IN_NOTE)
  } catch { return false }
}

// Starts a CLI for a task; `previous` is the exited run it replaces, whose mode and queue carry over.
function spawnRun(opts: SpawnOptions, root: string, previous?: AgentRun): AgentRun {
  const args = [
    process.execPath,
    join(root, "run-noa.js"),
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-prompt-tool",
    "stdio",
  ]
  const personalWorkspace = isPersonalCwd(opts.cwd) ? canonicalCwd(ensurePersonalWorkspace()) : undefined
  const additionalDirectories = personalWorkspace ? [] : projectAdditionalDirectories(root, opts.cwd)
  if (additionalDirectories.length) args.push("--add-dir", ...additionalDirectories)
  if (opts.resume) args.push("--resume", opts.resume)
  else if (opts.sessionId) args.push("--session-id", opts.sessionId)
  const targetSessionId = opts.resume ?? opts.sessionId ?? ""
  const coordinator = runHooks.coordinator?.(opts.cwd, targetSessionId)
  const primaryTools = coordinator ?? runHooks.tools?.(targetSessionId)
  const extraTools = resolveExtraToolServers(opts.cwd, targetSessionId)
  const mcpServerNames = [...new Set([
    ...(primaryTools ? [primaryTools.server] : []),
    ...extraTools.map((item) => item.server),
  ])]
  for (const serverName of mcpServerNames) args.push("--allowedTools", `mcp__${serverName}`)
  // A respawn keeps the mode the session was in; only start-safe modes are restored, never bypass.
  // Personal chats have no modes: their own folder is editable and every other action asks through Personal approvals.
  // A side chat starts in its parent's mode, model, effort and output style.
  const sideChatOf = opts.resume ? sideChatParent(opts.cwd, opts.resume) : undefined
  const parent = sideChatOf ? liveRun(sideChatOf) : undefined
  if (sideChatOf) sideChatParents.set(opts.resume!, sideChatOf)
  const ownMode = previous?.mode ?? runModes.get(opts.resume ?? opts.runtimeId)
  const lastMode = ownMode ?? (sideChatOf && (parent?.mode ?? runModes.get(sideChatOf)))
  // Untrusted-input scheduled runs (e.g., incoming mail) and read-only automatic check-ins use `default`
  // so workspace edits (SOUL.md / USER.md / memory/*) still require approval instead of auto-accepting.
  const startMode = personalWorkspace
    ? (opts.untrustedTrigger || opts.automaticCheckIn || previous?.mode === "default" || (opts.resume && startedFromOutside(opts.cwd, opts.resume)) ? "default" : "acceptEdits")
    : lastMode && SPAWN_PERMISSION_MODES.has(lastMode) ? lastMode : opts.mode
  if (startMode) args.push("--permission-mode", startMode)
  // A Personal chat starts on its per-session override if set, otherwise the Personal default model.
  const boundProvider = personalWorkspace ? activeProviderId() : undefined
  const model = opts.model ?? (boundProvider ? personalSessionModelFor(boundProvider, targetSessionId) ?? (sideChatOf && personalSessionModelFor(boundProvider, sideChatOf)) : parent?.model)
  if (model) args.push("--model", model)
  const effort = sideChatOf && !personalWorkspace ? (previous ? previous.effort : sideChatEfforts.get(opts.resume!) ?? parent?.effort) : undefined
  if (effort) args.push("--effort", effort)
  const outputStyle = parent ? parent.outputStyle : opts.outputStyle
  const restrictPersonalMemory = Boolean(personalWorkspace && startMode === "default")
  const settings = { ...(!personalWorkspace && outputStyle && { outputStyle }), ...(personalWorkspace && personalCliSettings({ scheduled: !!opts.scheduledRun, restrictMemory: restrictPersonalMemory })) }
  if (Object.keys(settings).length) args.push("--settings", JSON.stringify(settings))
  if (personalWorkspace) {
    // Personal schedules live in the GUI store via noa_schedule, never in the CLI's session-local timers.
    // Coding workflow tools stay out too: a subagent would start from a coding prompt without the Personal rules.
    // Refuses direct Mac app scripting; on macOS the sandbox also keeps any other interpreter from reaching other apps.
    args.push("--disallowedTools", "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "Agent", "ListAgents", "SendMessage", "Skill", "EnterPlanMode", "ExitPlanMode", "EnterWorktree", "ExitWorktree", "NotebookEdit", "Monitor", "TodoWrite", "TaskCreate", "TaskGet", "TaskUpdate", "TaskList", "TaskStop", "LSP", "ReportFindings", "Bash(osascript:*)")
    const mcpConfig = personalMcpConfigPath()
    if (mcpConfig) args.push("--mcp-config", mcpConfig)
  }
  const pinnedProvider = personalWorkspace ? personalProvider() : undefined
  const retainedQueue = previous?.queue ?? []
  const mcpConfigContent = runtimeMcpConfigContent(opts.cwd)
  const proc = Bun.spawn(args, {
    cwd: opts.cwd,
    env: {
      // The bridge token would let the agent's commands drive the bridge, Personal connector settings included.
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("NOA_GUI_"))),
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
      CLAUDE_CODE_EAGER_FLUSH: "1",
      // Scheduled tasks in the desktop app are owned by gui/server/schedule.ts; disable the CLI's own cron loop.
      CLAUDE_CODE_DISABLE_CRON: "1",
      // A change of `runtimeSignature` replaces this process once the side chat may change files again.
      NOA_CLAUDE_READ_ONLY_SIDE_CHAT: sideChatOf && sideChatReadOnly(opts.cwd, opts.resume!),
      // Per-turn file-history checkpoints back the non-git diff fallback (Coding only).
      ...(!personalWorkspace && { CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "1" }),
      // Turn-end memory extraction and background dreams, as in interactive sessions.
      // Disabled on untrusted-trigger / read-only check-in runs so outside text cannot poison memory/*.
      ...(!restrictPersonalMemory && { NOA_CLAUDE_HOST_MEMORY_EXTRACT: "1" }),
      // The chat renders ShowWidget visuals, which the TUI cannot.
      NOA_CLAUDE_SHOW_WIDGET: "1",
      // The coding chat shows notices meant for the person, such as the
      // auto-compact window; Personal replies drop them, so it does not ask.
      ...(!personalWorkspace && { NOA_CLAUDE_HOST_NOTICES: "1" }),
      // Personal chats keep their own model state and must not inherit Coding's userSettings.model.
      // Enable 1h prompt cache TTL only for interactive Personal chats (not 1-shot scheduled runs),
      // and respect any explicit NOA_CLAUDE_PROMPT_CACHE_1H override from the environment.
      ...(personalWorkspace && {
        NOA_CLAUDE_PERSONAL: "1",
        ...(!opts.scheduledRun && process.env.NOA_CLAUDE_PROMPT_CACHE_1H === undefined && {
          NOA_CLAUDE_PROMPT_CACHE_1H: "1",
        }),
      }),
      // A provider picked in a Personal chat applies to Personal CLIs only.
      ...(pinnedProvider && { NOA_CLAUDE_PROVIDER_PROFILE: pinnedProvider }),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  const run: AgentRun = {
    id: opts.runtimeId,
    cwd: opts.cwd,
    cliRoot: root,
    model,
    effort,
    outputStyle,
    sideChatOf,
    runtimeSignature: computeRuntimeSignature(opts.cwd, targetSessionId, mcpConfigContent),
    extraToolServers: new Map(extraTools.map((item) => [item.server, item])),
    extraToolServersSessionId: targetSessionId,
    additionalDirectories,
    mode: startMode,
    sessionId: opts.resume ?? opts.sessionId,
    proc,
    clients: new Set(),
    // A queue kept across a CLI exit waits for Resume instead of sitting unpaused with nothing to start it.
    journal: retainedQueue.length ? [{ kind: "queue", messages: retainedQueue, paused: true }] : [],
    queue: retainedQueue,
    ...(previous?.durableMessageIds && { durableMessageIds: new Set(retainedQueue.filter(item => previous.durableMessageIds?.has(item.id)).map(item => item.id)) }),
    queuePaused: retainedQueue.length > 0,
    busy: false,
    turnCounter: 0,
    waiting: new Map(),
    scheduledRun: opts.scheduledRun,
    scheduledSandbox: !!personalWorkspace && !!opts.scheduledRun,
    ...(opts.scheduledPrompt && !opts.untrustedTrigger && !opts.automaticCheckIn && { scheduledPromptSites: new Set(sitesNamedIn(opts.scheduledPrompt, Infinity)) }),
    automaticCheckIn: opts.automaticCheckIn,
    untrustedTrigger: opts.untrustedTrigger,
    ...(opts.title && { title: opts.title }),
    ...(opts.scheduledAllowedSites?.length && { scheduledAllowedSites: new Set(opts.scheduledAllowedSites) }),
    onAllowScheduledSite: opts.onAllowScheduledSite,
    requireInitialization: !!personalWorkspace,
    ...(personalWorkspace && { personal: true, personalProviderId: boundProvider }),
    // A side chat also holds its parent's conversation, which its own history does not show.
    ...((opts.untrustedTrigger || opts.automaticCheckIn || (personalWorkspace && (sideChatOf || previous?.privateContext))) && { privateContext: true }),
    activeTasks: new Set(),
    initializeWaiters: new Map(),
    historyReady: Promise.resolve(),
    exited: false,
    titlePending: sideChatOf ? !sideChatUsed(opts.cwd, opts.resume!) : !opts.resume && !coordinator,
  }
  if (personalWorkspace) for (const id of [opts.resume, sideChatOf]) if (id) restoreUserSources(run, id)
  // Proactively initialize every spawned CLI so its startup handshake overlaps with
  // transcript history loading and WebSocket attachment; clients share the cached answer.
  const initPrompts = [
    ...(primaryTools?.appendSystemPrompt ? [primaryTools.appendSystemPrompt] : []),
    ...extraTools.flatMap((item) => (item.appendSystemPrompt ? [item.appendSystemPrompt] : [])),
  ]
  run.initializationRequest = crypto.randomUUID()
  write(run, {
    type: "control_request",
    request_id: run.initializationRequest,
    request: {
      subtype: "initialize",
      ...(personalWorkspace && { personalWorkspace }),
      ...(mcpServerNames.length > 0 && { sdkMcpServers: mcpServerNames }),
      ...(initPrompts.length > 0 && { appendSystemPrompt: initPrompts.join("\n\n") }),
    },
  })
  // Bypass cannot be a start mode; the parent's own switch to it already asked the user.
  if (sideChatOf && !personalWorkspace && !ownMode && lastMode === "bypassPermissions") write(run, { type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "set_permission_mode", mode: lastMode } })
  if (opts.resume) {
    const current = run
    const resumeId = opts.resume
    current.loadingHistory = true
    current.historyReady = loadHistory(run.cwd, resumeId)
      .then(async (items) => {
        if (!items) throw new Error("Task history not found")
        current.history = items
        // Search results and redirects in the history are still sources.
        if (personalWorkspace) for (const item of items) if (item.kind === "agent") trackWebSources(current, item.message)
        // The history omits what Noa added to a prompt, so look for those blocks in the transcript.
        if (personalWorkspace && (items.some((item) => item.kind === "agent" && readsPrivateContent(item.message))
          || (await Promise.all(RUN_CONTEXT_TAGS.map((tag) => fileContainsText(transcriptPath(current.cwd, resumeId), tag)))).includes(true))) current.privateContext = true
        // A resumed session continues past both its loaded prompts and its last stored diff,
        // so skipped-diff turns do not shift later indexes. The loaded history starts at the
        // latest compaction, so this can be lower than countUserTurns; indexes stay unique.
        let userTurns = 0
        for (const item of items) if (item.kind === "user") userTurns++
        const diffMax = personalWorkspace ? 0 : readTurnDiffs(run.cwd, resumeId).reduce((max, record) => Math.max(max, record.index), 0)
        current.turnCounter = Math.max(current.turnCounter, diffMax, userTurns)
        current.journal.unshift({ kind: "history", ...historyPage(items) })
      })
      .catch((error) => {
        emit(current, { kind: "log", text: `Cannot restore task: ${String(error)}` })
        current.proc.kill()
      })
      .finally(() => { current.loadingHistory = false })
  }
  runs.set(run.id, run)
  const current = run
  // Hold the next queued turn until the finished turn's diff is written, so
  // its after-tree and the next turn's before-tree cannot race.
  let cliTurns = 0
  const turnSettled = async () => {
    const seen = cliTurns
    await finalizeTurnDiff(current)
    // The CLI began a turn of its own meanwhile; that turn's result or idle settles instead.
    if (seen !== cliTurns) return
    current.busy = false
    if (current.scheduledRun && !current.activeTasks.size && !current.scheduledBackgroundPending) {
      if (current.scheduledCancelled) finishScheduledRun(current, { state: "cancelled" })
      else if (current.scheduledError || current.turnSucceeded === false) finishScheduledRun(current, { state: "failed", error: current.scheduledError })
      else if (current.turnSucceeded === true) finishScheduledRun(current, { state: "succeeded" })
    }
    runHooks.settled?.(runInfo(current))
    // A failed turn holds the queue visibly, so the client shows Resume instead of a silent stall.
    if (current.turnSucceeded === false && current.queue.length && !current.queuePaused) {
      current.queuePaused = true
      emit(current, queueEnvelope(current))
    }
    if (current.turnSucceeded && !current.queuePaused) void startNext(current)
    foldPersonalJournal(current)
    reclaimIfIdle(current)
  }
  lines(proc.stdout, async (line) => {
    if (!line.trim()) return
    let message: AgentMessage
    try {
      message = JSON.parse(line)
    } catch {
      emit(current, { kind: "log", text: line })
      return
    }
    if (current.scheduledRun && (
      message.type === "assistant" || message.type === "user" || message.type === "stream_event" ||
      message.type === "tool_progress" || message.type === "result" ||
      (message.type === "system" && SCHEDULED_PROGRESS_SYSTEM_SUBTYPES.has(message.subtype))
    )) {
      current.scheduledProgressAt = Date.now()
    }
    // The title lands in the transcript; no client asked for this response.
    if (message.type === "control_response" && message.response.request_id === current.titleRequest) {
      current.titleRequest = undefined
      return
    }
    if (message.type === "control_response") {
      const response = message.response.response as Record<string, unknown> | undefined
      if (current.personal && message.response.subtype === "success" && response) {
        const digest = response.personalMcpConfigDigest
        delete response.personalMcpConfigDigest
        if (typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest)) {
          current.personalMcpRevision = personalMcpRevisionForDigest(digest)
        }
        if (Array.isArray(response.mcpServers)) {
          response.mcpConfigRevision = current.personalMcpRevision
          // Personal UI only needs availability and a count. Keep SDK config and errors on the CLI side.
          response.mcpServers = response.mcpServers.map((server) => ({
            name: server.name,
            status: server.status,
            ...(Array.isArray(server.tools) && { toolCount: server.tools.length }),
          }))
        }
      }
      if (current.sessionAction?.requestId === message.response.request_id) {
        try {
        if (message.response.subtype === "success" && current.sessionAction.rewind && current.sessionId) {
          if (current.sessionAction.filesFrom) {
            const records = readTurnDiffs(current.cwd, current.sessionId)
            const target = records.find(record => record.userMessageId === current.sessionAction?.filesFrom)
            if (target) for (const record of records) if (record.index >= target.index) appendTurnDiff(current.cwd, current.sessionId, { ...record, diff: { ...record.diff, undoable: false, restoredByRewind: true } })
          }
          const items = await loadHistory(current.cwd, current.sessionId) ?? []
          current.history = items
          current.journal = [{ kind: "history", ...historyPage(items) }, queueEnvelope(current)]
          current.turnCounter = countUserTurns(current.cwd, current.sessionId)
          current.lastTranscriptUuid = undefined
          for (const client of current.clients) for (const envelope of current.journal) client.send(JSON.stringify(envelope))
        }
        } catch (error) {
          message = { type: "control_response", response: { subtype: "error", request_id: message.response.request_id, error: `Conversation changed, but its view could not refresh. Reconnect before continuing. ${String(error)}` } }
        } finally {
          current.sessionAction.release()
        }
        current.sessionAction = undefined
      }
      const refreshedCommands = (message.response.response as { commands?: unknown } | undefined)?.commands
      if (message.response.subtype === "success" && Array.isArray(refreshedCommands) && current.initialization) {
        const original = current.initialization.response.response as Record<string, unknown>
        current.initialization = { ...current.initialization, response: { ...current.initialization.response, response: { ...original, commands: refreshedCommands } } }
      }
      if (message.response.request_id === current.providerSwitch?.requestId) {
        const pending = current.providerSwitch
        current.providerSwitch = undefined
        if (message.response.subtype === "success") {
          if (pending.deletedProviderId) {
            // Another Personal CLI may already have selected a different default.
            clearDeletedPersonalProvider(pending.deletedProviderId)
            if (current.personalProviderId === pending.deletedProviderId) {
              current.personalProviderId = globalProviderId()
              current.model = personalSessionModelFor(current.personalProviderId, current.sessionId)
              write(current, { type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "apply_flag_settings", settings: { model: current.model ?? null } } })
            }
          } else if (pending.personalProviderId !== undefined) {
            // Persist only after the Personal CLI accepted the switch; future respawns start on this provider.
            current.personalProviderId = pending.personalProviderId
            setPersonalProvider(pending.personalProviderId)
            current.model = pending.personalModel
          } else {
            current.model = undefined
          }
        }
      }
      const switched = message.response.response as { models?: unknown; providers?: unknown; account?: unknown } | undefined
      if (message.response.subtype === "success" && Array.isArray(switched?.providers) && Array.isArray(switched?.models) && current.initialization) {
        // A provider switch changes the model list and account the cached initialize response reports.
        const original = current.initialization.response.response as Record<string, unknown>
        current.initialization = { ...current.initialization, response: { ...current.initialization.response, response: { ...original, models: switched.models, providers: switched.providers, account: switched.account ?? original.account } } }
      }
      if (message.response.request_id === current.initializationRequest) {
        if (message.response.subtype === "success") current.initialization = message
        for (const [client, requestId] of current.initializeWaiters)
          client.send(
            JSON.stringify({
              kind: "agent",
              message: { ...message, response: { ...message.response, request_id: requestId } },
            }),
          )
        current.initializeWaiters.clear()
        current.initializationRequest = undefined
        if (current.requireInitialization) {
          if (!current.initialization) {
            current.scheduledError = message.response.error ?? "Could not initialize Personal Agent."
            emit(current, { kind: "log", text: current.scheduledError })
            current.proc.kill()
            return
          }
          if (!current.queuePaused) void startNext(current)
        }
      } else for (const client of current.clients) client.send(JSON.stringify({ kind: "agent", message }))
      reclaimIfIdle(current)
      return
    }
    if ((message.type === "assistant" || message.type === "user" || message.type === "result") && !message.parent_tool_use_id) flushTimeline(current)
    if ((message.type === "assistant" || message.type === "user") && !message.parent_tool_use_id) current.lastTranscriptUuid = (message as { uuid?: string }).uuid ?? current.lastTranscriptUuid
    if (message.type === "system" && ["hook_started", "hook_response", "task_started", "task_notification"].includes(message.subtype)) {
      const sessionId = current.sessionId ?? (message as { session_id?: string }).session_id
      if (sessionId && SESSION_ID.test(sessionId)) {
        try {
          const turn = current.turn?.index ?? current.turnCounter
          const offset = current.turn?.transcriptOffset ?? 0
          const afterUuid = current.lastTranscriptUuid ?? (current.turn ? findTurnUserMessage(current.cwd, sessionId, offset, true) : undefined)
          if (!afterUuid && turn > 0) (current.pendingTimeline ??= []).push({ sessionId, turn, offset, message })
          else appendTimelineEvent(current.cwd, sessionId, { turn, afterUuid, message })
        }
        catch (error) { emit(current, { kind: "log", text: `Could not save activity: ${String(error)}` }) }
      }
    }
    if (message.type === "control_request" && message.request.subtype === "mcp_message") {
      const request = message.request as unknown as { server_name: string; message: { id?: string | number; method: string; params?: any } }
      const reply = (mcp_response: unknown) => write(current, { type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { mcp_response } } })
      const tools = current.sessionId ? runHooks.tools?.(current.sessionId) : undefined
      if (tools && request.server_name === tools.server) return void tools.mcp(request.message).then(reply, (error) => reply({ jsonrpc: "2.0", id: request.message.id ?? 0, error: { code: -32603, message: String(error) } }))
      const resolvedSid = current.sessionId ?? ""
      if (!current.extraToolServers || current.extraToolServersSessionId !== resolvedSid) {
        current.extraToolServers = new Map(resolveExtraToolServers(current.cwd, resolvedSid).map((item) => [item.server, item]))
        current.extraToolServersSessionId = resolvedSid
      }
      const extra = current.extraToolServers.get(request.server_name)
      if (extra) return void extra.mcp(request.message, (title, input, options) => approveHostAction(current, title, input, message.request_id, options), Boolean(current.automaticCheckIn && current.scheduledRun)).then(reply, (error) => reply({ jsonrpc: "2.0", id: request.message.id ?? 0, error: { code: -32603, message: String(error) } }))
      if (!runHooks.mcp || !current.sessionId) return void reply({ jsonrpc: "2.0", id: request.message.id ?? 0, error: { code: -32601, message: "No session tools for this task" } })
      runHooks.mcp(current.cwd, current.sessionId, request.message).then(reply, (error) => reply({ jsonrpc: "2.0", id: request.message.id ?? 0, error: { code: -32603, message: String(error) } }))
      return
    }
    // Personal runs answer the CLI's own permission requests with Personal approvals, so one card, one "Always allow" list
    // and the Activity log cover every action.
    const toolRequest = message.type === "control_request" && message.request.subtype === "can_use_tool" ? message.request as { tool_name: string; input: Record<string, unknown>; safety_check?: boolean; tool_allows?: boolean } : undefined
    if (current.personal && message.type === "control_request" && toolRequest && toolRequest.tool_name !== "AskUserQuestion") {
      const { tool_name, input, safety_check, tool_allows } = toolRequest
      const answer = (response: unknown) => write(current, { type: "control_response", response: { subtype: "success", request_id: message.request_id, response } })
      // WebFetch passes the same web gate as browser_open so private context cannot leak via arbitrary URLs.
      if (tool_name === "WebFetch") {
        const target = URL.parse(String(input.url ?? ""))
        if (target?.protocol !== "http:" && target?.protocol !== "https:") {
          return void answer({ behavior: "deny", message: "Enter a full HTTP or HTTPS URL." })
        }
        return void approveHostAction(current, `Fetch a page on ${target.host}?`, { url: input.url }, message.request_id, { readOnly: true, webReadOrigin: target.origin, webReadUrl: target.href }).then(
          () => answer({ behavior: "allow", updatedInput: input }),
          (error) => answer({ behavior: "deny", message: (error as Error).message }),
        )
      }
      if (tool_name === "SandboxNetworkAccess") {
        return void approveConnection(current, String(input.host ?? ""), message.request_id).then(
          () => answer({ behavior: "allow", updatedInput: input }),
          (error) => answer({ behavior: "deny", message: (error as Error).message }),
        )
      }
      const { action, title } = personalToolAction(tool_name)
      const access = readToolAccess()[action]
      if (access === "deny") return void answer({ behavior: "deny", message: "The user turned this off in Profile → Connectors → Agent actions. Don't look for another way to do it; tell the user." })
      // Files the CLI guards (shell profiles, settings, Personal connector access) ask every time, whatever was saved.
      // A scheduled run still asks before allowed file changes. Its allowed commands run, since the sandbox keeps their
      // writes in the Personal folder; without a sandbox, or in a run started by new mail or a check-in, they ask unless read-only.
      // Web search only sends a query to the search provider, so it runs unless the user turned it off.
      const isSearch = tool_name === "WebSearch"
      const preapproved = (access === "allow" || isSearch) && !safety_check
      const contained = action === "commands" && process.platform === "darwin" && !current.untrustedTrigger && !current.automaticCheckIn
      return void approveHostAction(current, title, input, message.request_id, { readOnly: isSearch, remember: !preapproved && !safety_check, preapproved, askInBackground: action !== "reading" && !isSearch && !contained && !tool_allows }).then(
        ({ remember }) => { if (remember) setToolAccess(action, "allow"); answer({ behavior: "allow", updatedInput: input }) },
        (error) => answer({ behavior: "deny", message: (error as Error).message }),
      )
    }
    if (message.type === "system" && message.subtype === "init") {
      current.sessionId = message.session_id
      if (current.personal) saveUserSources(current)
      if (current.personal && current.pendingPersonalModel && current.sessionId) {
        setPersonalSessionModel(current.sessionId, current.pendingPersonalModel.model, current.pendingPersonalModel.providerId)
        current.pendingPersonalModel = undefined
      }
    }
    if (message.type === "control_request") setRunWaiting(current, message.request_id, { kind: waitKind(message.request), text: waitText(message.request) })
    if (message.type === "control_cancel_request") {
      setRunWaiting(current, message.request_id, undefined)
      answerHostApprovals(current, message.request_id)
    }
    if (current.scheduledRun && message.type === "system" && message.subtype === "task_notification" && current.activeTasks.has(message.task_id)) {
      if (message.status === "failed") current.scheduledError ??= message.summary || "A background task failed."
    }
    // The CLI answers a finished background task with a turn of its own; queued messages wait for it.
    if (message.type === "assistant" && !message.parent_tool_use_id && (!current.turn || current.turn.finalizing)) { current.busy = true; cliTurns++ }
    trackTurnResult(current, message)
    trackWebSources(current, message)
    notePeerMessage(current, message)
    if (message.type === "assistant" || message.type === "user" || message.type === "result"
      || (current.personal && message.type === "stream_event" && (message.event.type === "content_block_stop" || message.event.type === "message_stop"))) {
      emit(current, { kind: "agent", message, at: Date.now() })
    } else emit(current, { kind: "agent", message })
    if (message.type === "control_request") runHooks.waiting?.(runInfo(current))
    if (message.type === "result" && !message.parent_tool_use_id) {
      if (message.is_error && current.sessionId && current.turn && !current.turn.interrupted) {
        try {
          appendTurnResult(current.cwd, current.sessionId, { index: current.turn.index, userMessageId: findTurnUserMessage(current.cwd, current.sessionId, current.turn.transcriptOffset), durationMs: message.duration_ms, error: message.errors?.join("\n") || message.result || `Agent failed (${message.subtype})` })
        } catch (error) { emit(current, { kind: "log", text: `Could not save turn result: ${String(error)}` }) }
      }
      current.turnSucceeded = !message.is_error
      if (current.scheduledRun && message.is_error) current.scheduledError ??= message.errors?.join("\n") || message.result || "The agent reported an error."
      if (current.scheduledRun) current.scheduledBackgroundPending = current.activeTasks.size > 0
      if (!current.activeTasks.size) answerHostApprovals(current)
      void finalizeTurnDiff(current)
      // The CLI reports idle only after its background tasks end, so other consumers can settle earlier.
      if (current.activeTasks.size) void turnSettled()
    }
    if (message.type === "system" && message.subtype === "session_state_changed" && message.state === "idle") {
      current.scheduledBackgroundPending = false
      answerHostApprovals(current)
      void turnSettled()
    }
  }).catch((error) => emit(current, { kind: "log", text: String(error) }))
  lines(proc.stderr, (text) => emit(current, { kind: "log", text })).catch(() => {})
  proc.exited.then((code) => {
    if (current.killTimer) {
      clearTimeout(current.killTimer)
      current.killTimer = undefined
    }
    current.sessionAction?.release()
    current.sessionAction = undefined
    try { flushTimeline(current) } catch (error) { emit(current, { kind: "log", text: `Could not save activity: ${String(error)}` }) }
    if (current.turn && current.sessionId && current.turnSucceeded === undefined && !current.turn.interrupted) {
      try {
        appendTurnResult(current.cwd, current.sessionId, {
          index: current.turn.index,
          userMessageId: findTurnUserMessage(current.cwd, current.sessionId, current.turn.transcriptOffset),
          durationMs: Date.now() - current.turn.startedAt,
          error: `Agent exited before completing this turn (code ${code}).`,
        })
      } catch (error) { emit(current, { kind: "log", text: `Could not save turn result: ${String(error)}` }) }
    }
    const interrupted = current.busy
    current.exited = true
    closingRuns.delete(current)
    finishScheduledRun(current, current.scheduledCancelled ? { state: "cancelled" } : current.scheduledError
      ? { state: "failed", error: current.scheduledError }
      : { state: "interrupted", error: `Agent exited before the run finished (code ${code}).` })
    answerHostApprovals(current)
    current.busy = false
    void finalizeTurnDiff(current)
    if (!current.queue.length && runs.get(current.id) === current) runs.delete(current.id)
    // The CLI refused a task another process opened first: follow it, as when the task is found held at attach.
    const holder = opts.resume && code !== 0 && !current.turn ? externalHolder(opts.resume) : undefined
    if (holder && opts.resume) {
      for (const client of current.clients) {
        client.data.run = undefined
        followExternal(client, opts.resume, holder)
      }
      current.clients.clear()
    }
    emit(current, { kind: "exit", code })
    reclaimParent(current)
    // A turn cut short by the agent exiting never reaches idle; its watchers still hear it ended.
    if (interrupted) runHooks.settled?.(runInfo(current))
  })
  return run
}
export function attachAgent(ws: ServerWebSocket<SocketData>, root: string) {
  if (ws.data.resume) runHooks.seen?.(ws.data.resume)
  const targetCwd = canonicalCwd(ws.data.cwd)
  let run = runs.get(ws.data.runtimeId)
  if (!run && ws.data.resume) {
    const matches = [...runs.values()].filter(r => r.sessionId === ws.data.resume && canonicalCwd(r.cwd) === targetCwd)
    run = matches.find(
      (r) =>
        !r.exited &&
        // A replacement can start while the previous CLI only finalizes; the
        // workspace operation queue orders its snapshot after the old one.
        // Any other live CLI is joined: a second one would write the same transcript.
        (!r.turn?.finalizing || r.restarting || r.clients.size > 0 || r.queue.length > 0 || r.waiting.size > 0 || !!r.heldMessages?.size || r.activeTasks.size > 0 || r.scheduledBackgroundPending || hasWorkingSideChat(r)),
    ) ?? matches.find(r => r.exited && r.queue.length > 0)
  }
  if (run?.restarting) {
    ws.close(1012, "Noa is restarting. Reconnect to continue.")
    return
  }
  if (run && canonicalCwd(run.cwd) !== targetCwd) {
    ws.close(1008, "Workspace mismatch")
    return
  }
  if (!run || run.exited) {
    const holder = ws.data.resume ? externalHolder(ws.data.resume) : undefined
    if (holder && ws.data.resume) {
      followExternal(ws, ws.data.resume, holder)
      return
    }
    // A project's coordinator is named before its first message, so it starts under that id.
    const isPreNamed = Boolean(ws.data.resume && runHooks.coordinator?.(ws.data.cwd, ws.data.resume))
    const fresh = isPreNamed && !existsSync(transcriptPath(ws.data.cwd, ws.data.resume!))
    const opts = { ...ws.data, runtimeId: run?.id ?? ws.data.runtimeId }
    run = spawnRun(fresh ? { ...opts, resume: undefined, sessionId: ws.data.resume } : opts, root, run)
  }
  ws.data.run = run
  const current = run
  current.historyReady.then(() => {
    if (ws.readyState !== 1) {
      reclaimIfIdle(current)
      return
    }
    current.clients.add(ws)
    ws.send(JSON.stringify({ kind: "attached", runtimeId: current.id, mode: current.mode }))
    for (const envelope of current.journal) {
      ws.send(JSON.stringify(envelope))
    }
  })
}
function sendEarlierHistory(ws: ServerWebSocket<SocketData>, items: AgentRun["history"], before: number) {
  // A stale cursor must still clear the client's loading state.
  const page = items && Number.isInteger(before) && before > 0 && before <= items.length
    ? historyPage(items, before) : { items: [], before: 0 }
  ws.send(JSON.stringify({ kind: "history", prepend: true, ...page }))
}

export async function agentMessage(ws: ServerWebSocket<SocketData>, raw: string | Buffer) {
  const run = ws.data.run
  if (!run && ws.data.following && typeof raw === "string") {
    let message: Outgoing | undefined
    try { message = JSON.parse(raw) } catch {}
    if (message?.type === "history_before") sendEarlierHistory(ws, ws.data.following, message.before)
    return
  }
  if (!run || run.exited || run.restarting || typeof raw !== "string") return
  let message: Outgoing
  try {
    message = JSON.parse(raw)
  } catch {
    return
  }
  // Initialize does not depend on disk history; answering it immediately lets the UI become ready in parallel.
  if (!(message.type === "control_request" && message.request.subtype === "initialize")) {
    await run.historyReady
    if (run.exited) return
  }
  if (message.type === "history_before") {
    sendEarlierHistory(ws, run.history, message.before)
    return
  }
  if (message.type === "history_latest") {
    if (!run.personal || !run.sessionId || run.waiting.size || run.activeTasks.size || run.sessionAction) return
    // The client sees a turn finish at its result, a moment before the CLI reports idle and turnSettled finishes.
    for (let waited = 0; waited < 5000 && run.busy && run.turnSucceeded !== undefined && !run.exited && !run.restarting; waited += 50) await Bun.sleep(50)
    if (ws.readyState !== 1 || run.exited || run.restarting || run.busy || run.waiting.size || run.activeTasks.size || run.sessionAction) return
    if (run.journalFoldPending) await run.journalFoldPending
    if (ws.readyState !== 1 || run.exited || run.restarting || run.busy || run.waiting.size || run.activeTasks.size || run.sessionAction) return
    const sessionId = run.sessionId
    const unchanged = watchJournal(run)
    const items = await loadHistory(run.cwd, sessionId).catch(() => null)
    if (!items || ws.readyState !== 1 || run.exited || run.restarting || run.busy || run.waiting.size || run.activeTasks.size || run.sessionAction) return
    if (run.sessionId !== sessionId) return
    if (unchanged()) {
      replacePersonalJournal(run, items)
    } else {
      run.history = items
    }
    ws.send(JSON.stringify({ kind: "history", ...historyPage(items) }))
    return
  }
  if (message.type === "control_request" && message.request.subtype === "session_action") {
    // A dry run only reads checkpoints. Rewinding just the conversation touches only this session;
    // anything that writes files must also wait for other sessions working in the same folder.
    const request = message.request
    const cwdKey = canonicalCwd(run.cwd)
    // The client shows a turn as finished at its result, a moment before the CLI reports idle and the
    // turn's diff is saved. Wait that out instead of refusing an action taken in between.
    if (!request.dry_run) for (let waited = 0; waited < 5000 && run.busy && run.turnSucceeded !== undefined && !run.exited; waited += 50) await Bun.sleep(50)
    const writesFiles = request.action === "fork" || (request.mode !== undefined && request.mode !== "conversation")
    const blocked = request.dry_run
      ? !!run.sessionAction
      : !!run.sessionAction || run.busy || !!run.turn || run.queue.length > 0 || run.waiting.size > 0 || run.activeTasks.size > 0 ||
        (writesFiles && ([...runs.values()].some(active => active !== run && canonicalCwd(active.cwd) === cwdKey && !active.exited && (active.busy || active.sessionAction || active.activeTasks.size)) || workspaceOperations.has(cwdKey)))
    if (blocked) {
      const error = run.sessionAction ? "Another change to this conversation is still in progress."
        : run.busy || run.turn || run.queue.length || run.waiting.size || run.activeTasks.size ? "Stop running tasks and clear queued messages before changing this conversation."
          : "Another task in this folder is still working. Wait for it to finish before restoring files."
      ws.send(JSON.stringify({ kind: "agent", message: { type: "control_response", response: { subtype: "error", request_id: message.request_id, error } } }))
      return
    }
    let release!: () => void
    const operation = new Promise<void>(resolve => { release = () => { clearTimeout(timer); resolve() } })
    // A CLI that never answers would hold the workspace lock until exit; restart it instead. Restoring
    // files in a large folder can take minutes.
    const timer = setTimeout(() => { if (run.sessionAction?.release === release) run.proc.kill() }, writesFiles ? 180000 : 60000)
    // Only a file-writing action takes the folder lock; a preview or a conversation-only rewind must not
    // replace the lock another session's operation holds.
    if (writesFiles && !request.dry_run) {
      workspaceOperations.set(cwdKey, operation)
      operation.then(() => { if (workspaceOperations.get(cwdKey) === operation) workspaceOperations.delete(cwdKey) })
    }
    run.sessionAction = { release, requestId: message.request_id, rewind: (message.request.action === "rewind" || message.request.action === "undo_rewind") && !message.request.dry_run, filesFrom: !message.request.dry_run && message.request.mode && message.request.mode !== "conversation" ? message.request.user_message_id : undefined }
    if (!write(run, message)) {
      run.sessionAction.release()
      run.sessionAction = undefined
      ws.send(JSON.stringify({ kind: "agent", message: { type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "Noa could not receive the request. Reconnect to continue." } } }))
    }
    return
  }
  if (run.personal && message.type === "control_request" && message.request.subtype === "mcp_reconnect") {
    const changed = run.personalMcpRevision !== personalMcpRevision(runtimeMcpConfigContent(run.cwd))
    const busy = run.busy || run.turn || run.queue.length || run.waiting.size || run.activeTasks.size || run.sessionAction || run.restarting || run.scheduledRun
    const error = changed ? "Connector settings will apply on the next message."
      : busy ? "Wait until this chat is idle before reconnecting."
      : !Object.hasOwn(readPersonalMcpMap(), message.request.serverName) ? "Connector is no longer configured." : undefined
    if (error) {
      ws.send(JSON.stringify({ kind: "agent", message: { type: "control_response", response: { subtype: "error", request_id: message.request_id, error } } }))
      return
    }
  }
  if (message.type === "turn_diff_action") {
    void turnDiffAction(run, message.turnIndex, message.action)
    return
  }
  if (message.type === "user") {
    const content = message.message.content
    if (!run.title)
      run.title =
        (typeof content === "string"
          ? content
          : content
              .filter((b) => b.type === "text")
              .map((b) => b.text)
              .join(" ")
        ).slice(0, 80) || "Image task"
    const queued = enqueue(run, content, message.delivery === "steer")
    if (message.delivery === "steer" && run.busy && run.turn && !run.turn.finalizing) steerQueued(run, queued.id)
    if (message.uuid) ws.send(JSON.stringify({ kind: "send-result", id: message.uuid, accepted: true }))
  } else if (message.type === "queue_remove") {
    if (run.durableMessageIds?.has(message.id) && run.queue.some(item => item.id === message.id)) {
      // Do not cancel once the message has been handed to the CLI.
      if (run.startingMessageId === message.id) return
      try { settlePersonalBriefingChoice(message.id, "cancelled") } catch (error) {
        console.error(`Could not cancel a queued Briefing choice: ${String(error)}`)
        return
      }
    }
    run.queue = run.queue.filter((m) => m.id !== message.id)
    emit(run, queueEnvelope(run))
  } else if (message.type === "queue_move") {
    const from = run.queue.findIndex((item) => item.id === message.id)
    if (from !== -1) {
      const [item] = run.queue.splice(from, 1)
      const startingIndex = run.queue.findIndex(item => item.id === run.startingMessageId)
      let toIndex = Math.max(0, Math.min(message.toIndex, run.queue.length - (startingIndex === -1 ? 0 : 1)))
      if (startingIndex !== -1 && startingIndex <= toIndex) toIndex++
      if (item) run.queue.splice(toIndex, 0, item)
      emit(run, queueEnvelope(run))
    }
  } else if (message.type === "queue_update") {
    const item = run.queue.find((candidate) => candidate.id === message.id)
    const accepted = !!item && item.id !== run.startingMessageId
    if (accepted) {
      item.content = message.content
      emit(run, queueEnvelope(run))
    }
    if (message.requestId) ws.send(JSON.stringify({ kind: "send-result", id: message.requestId, accepted }))
  } else if (message.type === "queue_steer") {
    steerQueued(run, message.id)
  } else if (message.type === "queue_pause") {
    run.queuePaused = message.paused
    emit(run, queueEnvelope(run))
  } else if (message.type === "queue_run") {
    run.queuePaused = false
    void startNext(run)
  } else if (message.type === "control_request" && message.request.subtype === "initialize") {
    if (run.initialization)
      ws.send(
        JSON.stringify({
          kind: "agent",
          message: {
            ...run.initialization,
            response: { ...run.initialization.response, request_id: message.request_id },
          },
        }),
      )
    else {
      run.initializeWaiters.set(ws, message.request_id)
      if (!run.initializationRequest) {
        run.initializationRequest = message.request_id
        write(run, message)
      }
    }
  } else if (run.personal && message.type === "control_request" && message.request.subtype === "set_permission_mode") {
    ws.send(JSON.stringify({ kind: "agent", message: { type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "Personal chats have no permission modes. Choose what runs without asking in Connectors." } } }))
  } else {
    if (message.type === "control_request" && message.request.subtype === "set_model" && typeof (message.request as { model?: unknown }).model === "string") {
      const model = (message.request as { model: string }).model
      if (run.personal) {
        // Every Personal chat keeps its own per-session, per-provider model override so switching models never invalidates other chats' caches.
        if (run.sessionId) {
          setPersonalSessionModel(run.sessionId, model, run.personalProviderId!)
        } else {
          run.pendingPersonalModel = { model, providerId: run.personalProviderId! }
        }
        run.model = model === "default" ? undefined : model
        write(run, { type: "control_request", request_id: message.request_id, request: { subtype: "apply_flag_settings", settings: { model: run.model ?? null } } })
        return
      }
      run.model = model
    }
    if (message.type === "control_request" && message.request.subtype === "apply_flag_settings") {
      const settings = (message.request as { settings?: Record<string, unknown> }).settings
      if (!run.personal && settings && typeof settings.outputStyle === "string") {
        run.outputStyle = settings.outputStyle === "default" ? undefined : settings.outputStyle
        // Its side chats answer in the same style.
        for (const child of runs.values()) if (run.sessionId && child.sideChatOf === run.sessionId && !child.exited) {
          child.outputStyle = run.outputStyle
          write(child, { type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "apply_flag_settings", settings: { outputStyle: settings.outputStyle } } })
        }
      }
      if (settings && "effortLevel" in settings) run.effort = typeof settings.effortLevel === "string" ? settings.effortLevel : undefined
    }
    if (message.type === "control_request" && message.request.subtype === "set_provider") {
      if (run.personal) {
        const providerId = message.request.providerId
        const nextModel = personalSessionModelFor(providerId, run.sessionId)
        run.providerSwitch = { requestId: message.request_id, personalProviderId: providerId, personalModel: nextModel }
        // Switch in-process inside the Personal CLI (no respawn): pin this process only and apply its saved model.
        write(run, {
          ...message,
          request: { ...message.request, personal: true, model: nextModel ?? null },
        })
        return
      }
      run.providerSwitch = { requestId: message.request_id }
    }
    if (message.type === "control_request" && message.request.subtype === "provider_delete" && run.personal) {
      run.providerSwitch = { requestId: message.request_id, deletedProviderId: message.request.providerId }
    }
    if (message.type === "control_request" && message.request.subtype === "interrupt") {
      run.queuePaused = true
      if (run.turn) run.turn.interrupted = true
      run.scheduledCancelled = true
      answerHostApprovals(run)
      emit(run, { kind: "interrupt" })
      if (run.scheduledRun && !run.busy && !run.turn && !run.activeTasks.size) {
        for (const item of run.queue) run.durableMessageIds?.delete(item.id)
        run.queue = []
        emit(run, queueEnvelope(run))
        finishScheduledRun(run, { state: "cancelled" })
      }
    }
    if (message.type === "control_response" && message.response.request_id?.startsWith(HELD_MESSAGE)) {
      const response = message.response.response as { behavior?: unknown } | undefined
      answerHeldMessage(run, message.response.request_id, message.response.subtype === "success" && response?.behavior === "allow")
      return
    }
    if (message.type === "control_response") {
      const approval = run.approvals?.get(message.response.request_id)
      if (approval) {
        const response = message.response.response as { behavior?: unknown; updatedPermissions?: unknown[] } | undefined
        approval.answer(
          message.response.subtype === "success" && response?.behavior === "allow" && (run.mode !== "plan" || !!approval.readOnly),
          !!response?.updatedPermissions?.length,
          undefined,
          response?.updatedPermissions,
        )
        return
      }
      setRunWaiting(run, message.response.request_id, undefined)
      emit(run, { kind: "agent", message: { type: "control_cancel_request", request_id: message.response.request_id } })
    }
    write(run, message)
  }
}
function enqueue(run: AgentRun, content: QueuedMessage["content"], steer = false, synthetic = false, id: string = crypto.randomUUID(), modelWritten = false): QueuedMessage {
  if (!run.busy) run.queuePaused = false
  const queued = { id, content, at: Date.now(), ...(synthetic && { synthetic: true }), ...(modelWritten && { modelWritten: true }) }
  run.queue.push(queued)
  if (steer && run.busy && run.turn && !run.turn.finalizing) return queued
  if (run.busy || run.waiting.size) emit(run, queueEnvelope(run))
  else void startNext(run)
  return queued
}
export function scheduledProgressAt(sessionId: string): number | undefined {
  return liveRun(sessionId)?.scheduledProgressAt
}

function liveRun(sessionId: string): AgentRun | undefined {
  for (const run of runs.values()) if (run.sessionId === sessionId && !run.exited && !run.restarting) return run
  return undefined
}
// Sends a message to a task whether or not a window has it open, starting its CLI when none runs.
export async function sendToSession(target: { cwd: string; sessionId: string; isNew?: boolean; mode?: string; model?: string; title?: string; scheduledRun?: (event: ScheduledRunEvent) => void; automaticCheckIn?: true; untrustedTrigger?: boolean; scheduledAllowedSites?: string[]; onAllowScheduledSite?: (origin: string) => void; synthetic?: boolean; messageId?: string; modelWritten?: boolean; scheduledPrompt?: string; focusView?: boolean }, content: UserContent, root: string): Promise<void> {
  let run = liveRun(target.sessionId)
  if (!run) {
    if (!target.isNew && externalHolder(target.sessionId)) throw new Error("This task is open in another Noa process.")
    const mode = target.mode && SPAWN_PERMISSION_MODES.has(target.mode) ? target.mode : undefined
    const model = target.model?.trim() || undefined
    run = spawnRun({ cwd: target.cwd, runtimeId: crypto.randomUUID(), mode, model, title: target.title, headless: true, scheduledRun: target.scheduledRun, automaticCheckIn: target.automaticCheckIn, untrustedTrigger: target.untrustedTrigger, scheduledAllowedSites: target.scheduledAllowedSites, scheduledPrompt: target.scheduledPrompt, onAllowScheduledSite: target.onAllowScheduledSite, ...(target.isNew ? { sessionId: target.sessionId } : { resume: target.sessionId }) }, root)
  }
  await run.historyReady
  if (run.exited) throw new Error("The task's agent exited before it took the message.")
  if (target.focusView) write(run, { type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "apply_flag_settings", settings: { viewMode: "focus" } } })
  if (target.messageId) {
    if (run.queue.some(message => message.id === target.messageId)) return
    const accepted = run.durableMessageIds ??= new Set()
    if (accepted.has(target.messageId)) return
    accepted.add(target.messageId)
  }
  enqueue(run, content, false, target.synthetic, target.messageId, target.modelWritten)
}
export function sessionMode(sessionId: string): string | undefined {
  return liveRun(sessionId)?.mode ?? runModes.get(sessionId)
}
export function interruptSession(sessionId: string): boolean {
  const run = liveRun(sessionId)
  if (!run?.busy) return false
  run.queuePaused = true
  if (run.turn) run.turn.interrupted = true
  run.scheduledCancelled = true
  answerHostApprovals(run)
  emit(run, { kind: "interrupt" })
  return write(run, { type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } })
}
// Stops a side chat's work so its tab can close; throws when something still needs it. Returns the queued messages it never sent.
export async function stopSideChat(sessionId: string): Promise<UserContent[]> {
  const run = liveRun(sessionId)
  if (!run) return []
  const queued = run.queue.filter((item) => item.id !== run.startingMessageId)
  const unsent = queued.filter((item) => !item.synthetic).map((item) => item.content)
  run.queue = []
  emit(run, queueEnvelope(run))
  interruptSession(sessionId)
  for (const id of [...(run.heldMessages?.keys() ?? [])]) answerHeldMessage(run, id, false)
  for (let waited = 0; waited < 10_000 && (run.busy || run.waiting.size) && !run.exited; waited += 50) await Bun.sleep(50)
  if (run.exited) return unsent
  if (run.busy || run.waiting.size || run.activeTasks.size) {
    // It stays open, and what was queued in it stays queued.
    if (queued.length) {
      run.queue = [...queued, ...run.queue]
      run.queuePaused = true
      emit(run, queueEnvelope(run))
    }
    throw new Error(run.busy || run.waiting.size ? "Couldn’t stop the side chat. Try closing it again." : "Couldn’t close this side chat. It stays open while something still needs it, such as a background task.")
  }
  return unsent
}
/** Forgets that a session was a side chat, so it no longer follows its parent's permission mode. */
export function forgetSideChat(sessionId: string) {
  sideChatParents.delete(sessionId)
  sideChatEfforts.delete(sessionId)
}
// Emits a notice that is there again when the session is reopened.
function emitKept(run: AgentRun, message: AgentMessage) {
  emit(run, { kind: "agent", message })
  if (!run.sessionId) return
  try { appendTimelineEvent(run.cwd, run.sessionId, { turn: run.turn?.index ?? run.turnCounter, afterUuid: run.lastTranscriptUuid, message }) }
  catch (error) { emit(run, { kind: "log", text: `Could not save activity: ${String(error)}` }) }
}
// A message from another session reaches the agent alone, or is held until the user approves it on a card.
function notePeerMessage(run: AgentRun, raw: AgentMessage) {
  const message = raw as { type: string; subtype?: string; state?: string; cause?: string; can_deliver?: boolean; hold_id?: string; from?: string; from_name?: string; body?: string }
  if (message.type !== "system") return
  // The sender's address ends in its process id.
  const pid = Number(message.from?.match(/(\d+)\.sock$/)?.[1])
  const sideChat = [...runs.values()].find((other) => other.sideChatOf && other.sideChatOf === run.sessionId && other.proc.pid === pid)
  const sender = sideChat ? `the side chat “${sideChat.title || "Side chat"}”` : `another session, “${message.from_name || "unknown"}”`
  const notice = (level: "notice" | "warning", content: string) => emitKept(run, { type: "system", subtype: "informational", level, tag: "peer_message", content })
  if (message.subtype === "peer_message_delivered") {
    // A settings change can release a held message without an answer on its card.
    // The delivery starts a turn, so the CLI is not reclaimed here.
    if (message.hold_id && run.heldMessages?.has(`${HELD_MESSAGE}${message.hold_id}`)) removeCard(run, `${HELD_MESSAGE}${message.hold_id}`)
    notice("notice", `From ${sender}: ${message.body}`)
  }
  else if (message.subtype === "peer_message_hold" && message.hold_id) {
    const id = `${HELD_MESSAGE}${message.hold_id}`
    if (message.state === "dropped") {
      dropCard(run, id)
      notice("warning", `A message from ${sender} was not delivered.`)
    } else if (message.state === "held") {
      const description = message.cause === "mode-mismatch" || message.cause === "no-mode-asserted"
        ? "Only one of the two sessions bypasses permissions, so Noa asks before this one acts on it."
        : "The crossSessionInbound setting holds messages from other sessions."
      const title = `Deliver a message from ${sender}?`
      ;(run.heldMessages ??= new Map()).set(id, title)
      emit(run, { kind: "agent", message: { type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "SendMessage", tool_use_id: id, title, description, input: { message: message.body }, allow_label: "Deliver" } } })
    }
  }
}
// The card for a held message has this before the message's id.
const HELD_MESSAGE = "held-message:"
function answerHeldMessage(run: AgentRun, id: string, approve: boolean) {
  write(run, { type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "resolve_peer_message", hold_id: id.slice(HELD_MESSAGE.length), approve } })
  dropCard(run, id)
}
function dropCard(run: AgentRun, id: string) {
  removeCard(run, id)
  reclaimIfIdle(run)
}
function removeCard(run: AgentRun, id: string) {
  run.heldMessages?.delete(id)
  run.journal = run.journal.filter((entry) => !(entry.kind === "agent" && entry.message.type === "control_request" && entry.message.request_id === id))
  emit(run, { kind: "agent", message: { type: "control_cancel_request", request_id: id } })
}
// Writes a queued message into the running turn instead of waiting for it to finish.
function steerQueued(run: AgentRun, id: string) {
  const index = run.queue.findIndex((item) => item.id === id)
  const item = index === -1 ? undefined : run.queue[index]
  if (!item || !run.busy || !run.turn || run.turn.finalizing) return
  if (run.personal && !item.synthetic && !item.modelWritten) addUserSources(run, contentText(item.content))
  if (!write(run, { type: "user", message: { role: "user", content: item.content }, parent_tool_use_id: null, uuid: item.id, ...(item.synthetic && { isSynthetic: true }) })) {
    emit(run, queueEnvelope(run))
    return
  }
  run.queue.splice(index, 1)
  emit(run, queueEnvelope(run))
  emit(run, { kind: "user", id: item.id, content: item.content, at: run.personal ? Date.now() : item.at ?? Date.now(), ...(item.synthetic && { synthetic: true }) })
}

export function detachAgent(ws: ServerWebSocket<SocketData>) {
  const run = ws.data.run
  if (!run) return
  run.clients.delete(ws)
  run.initializeWaiters.delete(ws)
  const idle = () => !run.clients.size && !run.busy && !run.queue.length && !run.waiting.size && !run.exited
  if (idle()) {
    reclaimIfIdle(run)
    return
  }
  // The turn's diff is computed after the result while busy stays true; reap the
  // CLI once finalization has settled rather than leaving an orphaned run.
  if (!run.clients.size && run.turn?.finalizing) {
    void run.turn?.finalizing?.then(() => setTimeout(() => {
      reclaimIfIdle(run)
    }, 0))
  }
}
export function listAgentRuns() {
  return [...runs.values()]
    .filter((r) => r.busy || r.queue.length || r.waiting.size || (r.sessionId && !r.exited))
    .map((r) => {
      const coordinator = !!r.sessionId && !!runHooks.coordinator?.(r.cwd, r.sessionId)
      return {
      runtimeId: r.id,
      cwd: r.cwd,
      sessionId: r.sessionId,
      ...(r.sideChatOf && { sideChatOf: r.sideChatOf }),
      title: coordinator ? "Coordinator" : r.title,
      coordinator,
      busy: r.busy,
      waiting: r.waiting.size > 0 || !!r.heldMessages?.size,
      waitingKinds: [...new Set([...[...r.waiting.values()].map((wait) => wait.kind), ...(r.heldMessages?.size ? ["permission" as const] : [])])],
      waitingFor: [...r.waiting.values()].find((wait) => wait.text)?.text ?? r.heldMessages?.values().next().value,
      interrupted: r.turn?.interrupted === true,
      failed: r.turnSucceeded === false,
      silentScheduled: Boolean(r.personal && r.scheduledRun),
      queued: r.queue.length,
      }
    })
}
function heldRuns(cwd: string, sessionId?: string, runtimeId?: string): AgentRun[] {
  const owner = canonicalCwd(cwd)
  return [...runs.values(), ...closingRuns].filter((run) => (sessionId ? run.sessionId === sessionId : run.id === runtimeId) && !run.exited && canonicalCwd(run.cwd) === owner)
}
const isTurnActive = (run: AgentRun) => !!(run.busy || run.turn || run.queue.length || run.waiting.size)
const hasOtherWork = (run: AgentRun) => !!(run.activeTasks?.size || run.scheduledBackgroundPending || run.sessionAction || run.restarting)
/** Whether a session can be released now, or, when `stopping`, once its turn is stopped. */
export const canRelease = (cwd: string, sessionId: string, stopping = false) =>
  !heldRuns(cwd, sessionId).some((run) => isTurnActive(run) ? !stopping || !!(run.backgroundTasks?.size || run.scheduledBackgroundPending || run.sessionAction || run.restarting) : hasOtherWork(run))
// Stops the idle CLI process holding a task so its files can be deleted; false while the task is still working.
export async function releaseSessionRuns(cwd: string, sessionId?: string, runtimeId?: string): Promise<boolean> {
  const held = heldRuns(cwd, sessionId, runtimeId)
  if (held.some((run) => isTurnActive(run) || hasOtherWork(run))) return false
  for (const run of held) {
    run.restarting = true
    for (const client of run.clients) client.close(1012, "Noa restarted. Reconnect to continue.")
    run.proc.kill()
  }
  await Promise.all(held.map(run => run.proc.exited))
  for (const run of held) if (runs.get(run.id) === run) runs.delete(run.id)
  return true
}
function shutdown() {
  for (const run of [...runs.values(), ...closingRuns]) {
    if (!run.exited) run.proc.kill()
  }
}
process.on("SIGTERM", () => {
  shutdown()
  process.exit(0)
})
process.on("SIGINT", () => {
  shutdown()
  process.exit(0)
})
