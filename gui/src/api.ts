// HTTP endpoints served by the bridge (server/main.ts).
import type { ImageBlock, UserContent } from "./agent/protocol"

async function apiFetch<T>(url: string, init?: RequestInit, fallbackError?: string): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const msg = typeof (body as { error?: unknown })?.error === "string" ? (body as { error: string }).error : undefined
    throw new Error(msg ?? (fallbackError ? `${fallbackError} (HTTP ${response.status})` : `HTTP ${response.status}`))
  }
  if (response.status === 204) return undefined as T
  const text = await response.text()
  if (!text) return undefined as T
  return JSON.parse(text) as T
}

function jsonInit(body: unknown, method: "POST" | "PATCH" = "POST"): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
}

export function query(cwd: string | undefined): string {
  return cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""
}

export interface SessionSummary {
  id: string
  title: string
  updatedAt: number
  createdAt: number
  status?: "running" | "waiting" | "queued"
  // What a waiting session asks of the user.
  waitingFor?: string
  // One line on where the task stands, and the pull request the task opened.
  summary?: string
  lastPromptId?: string
  lastReplyId?: string
  progress?: string
  error?: string
  pr?: { number: number; url: string; repository: string; state?: "open" | "draft" | "merged" | "closed" }
  // Set when the session runs in one of the project's worktrees instead of the project folder.
  cwd?: string
  // The project's coordinator chat, which runs the other sessions as threads.
  coordinator?: boolean
  // True for unattended Personal scheduled-run sessions with no user replies yet (surfaced in Briefings, hidden from Chats).
  scheduled?: boolean
  // When the coordinator brings this thread back up (epoch ms).
  remindAt?: number
  // When the thread was marked resolved; unset once it runs again.
  resolvedAt?: number
  // The session this one was forked from.
  forkedFrom?: string
  // Side chats opened beside this session, oldest first; they are not listed as sessions of their own.
  sideChats?: SideChatSummary[]
}

export interface SideChatSummary {
  id: string
  title: string
  createdAt: number
  // Its tab was closed; it can be reopened.
  closed?: boolean
  closedAt?: number
  // It cannot change files: its parent had moved to a worktree when it was opened, and still works there.
  readOnly?: true
  // The start of its latest reply, and when that was given.
  summary?: string
  lastReplyAt?: number
  // Why its last turn failed, when it did, and when that was.
  error?: string
  errorAt?: number
  status?: "running" | "waiting" | "queued"
  // What it is asking the user.
  waitingFor?: string
}

export interface ProjectInfo {
  canonicalPath?: string
  path: string
  name: string
  sources: string[]
  missing: boolean
  kind?: "personal" | "project"
}

// Legacy project lists can contain several display paths for one transcript directory.
export function projectSessions(projects: ProjectInfo[], sessions: Record<string, SessionSummary[]>, matches?: (project: ProjectInfo, session: SessionSummary) => boolean) {
  const seen = new Set<string>()
  return projects.flatMap(project => (sessions[project.path] ?? []).flatMap(session => {
    if (matches && !matches(project, session)) return []
    const key = `${project.canonicalPath ?? project.path}\0${session.id}`
    if (seen.has(key)) return []
    seen.add(key)
    return [{ project, session }]
  }))
}

export function fetchSessions(cwd: string | undefined, signal?: AbortSignal): Promise<SessionSummary[]> {
  return apiFetch<SessionSummary[]>(`/api/sessions${query(cwd)}`, { signal }, "Could not list tasks")
}

export interface AvatarState {
  museAvailable: boolean
  version: number | null
  clips: number
  /** Every animation also has a version for dark themes. */
  dark: boolean
  /** The still has one too; Muse hands it over only while it shows its dark appearance. */
  darkStill: boolean
}

/** Fired on the window after the avatar is imported or removed. */
export const AVATAR_CHANGED = "noa:avatar-changed"

export async function avatarRequest(method?: "POST" | "DELETE"): Promise<AvatarState> {
  const body = await apiFetch<AvatarState>("/api/avatar", { method })
  if (method) window.dispatchEvent(new Event(AVATAR_CHANGED))
  return body
}

export interface MemoryTopicSummary {
  name: string
  modifiedAt: number
}

export interface MemoryFile {
  key: "instructions" | "memory" | "identity" | "soul" | "user"
  /** Set for a file the memory index links to: its path inside the memory folder. */
  name?: string
  path: string
  /** Where the file really is, when `path` is a symlink. */
  target?: string
  content: string
  /** Empty for a file that does not exist yet. */
  revision: string
  modifiedAt: number | null
  /** Individual topic memory notes inside the memory folder (returned on `memory`). */
  topics?: MemoryTopicSummary[]
}

export const fetchMemory = (cwd: string) => apiFetch<MemoryFile[]>(`/api/memory${query(cwd)}`)
export const fetchMemoryTopic = (cwd: string, name: string) => apiFetch<MemoryFile>(`/api/memory${query(cwd)}&file=${encodeURIComponent(name)}`)
export const saveMemory = (cwd: string, { key, name }: MemoryFile, edit: { content: string; revision: string }) =>
  apiFetch<MemoryFile>(`/api/memory${query(cwd)}`, jsonInit({ key, name, ...edit }))
export const searchMemory = (cwd: string, q: string) => apiFetch<{ name?: string; matches: string[] }[]>(`/api/memory${query(cwd)}&q=${encodeURIComponent(q)}`)
export const forgetMemory = async (cwd: string, name: string): Promise<void> => {
  await apiFetch(`/api/memory${query(cwd)}&file=${encodeURIComponent(name)}`, { method: "DELETE" })
}
export const resetMemory = async (cwd: string): Promise<void> => {
  await apiFetch(`/api/memory${query(cwd)}`, jsonInit({ action: "reset" }))
}

export async function fetchProjects(): Promise<ProjectInfo[]> {
  try {
    return await apiFetch<ProjectInfo[]>("/api/projects")
  } catch {
    return []
  }
}

// Resolves to the updated project list, or throws with the bridge's message.
export const addProject = (paths: string[], name?: string) =>
  apiFetch<ProjectInfo[]>("/api/projects", jsonInit({ path: paths[0], sources: paths, name }))

export const removeProject = (path: string) =>
  apiFetch<ProjectInfo[]>(`/api/projects?path=${encodeURIComponent(path)}`, { method: "DELETE" })

export const revealProject = async (path: string): Promise<void> => {
  await apiFetch("/api/projects/reveal", jsonInit({ path }))
}

interface MarketplaceInfo {
  name: string
  source: string
  repo?: string
  url?: string
  path?: string
  installLocation?: string
}

interface MarketplacePlugin {
  pluginId: string
  name: string
  description?: string
  marketplaceName: string
  installCount?: number
  source?: string | { source?: string; url?: string; repo?: string; path?: string }
}

interface InstalledPlugin {
  id: string
  version: string
  scope: string
  enabled: boolean
  mcpServers?: Record<string, unknown>
  description?: string
  homepage?: string
}

function cachedResource<T>(load: () => Promise<T>) {
  let value: T | undefined
  let inFlight: Promise<T> | undefined
  let version = 0
  const fetch = () => {
    if (!inFlight) {
      const current = version
      const request = load()
        .then((next) => {
          if (current === version) value = next
          return next
        })
        .finally(() => {
          if (inFlight === request) inFlight = undefined
        })
      inFlight = request
    }
    return inFlight
  }
  return {
    get: () => value,
    fetch,
    prefetch: () => { void fetch().catch(() => {}) },
    set: (next: T) => { version += 1; inFlight = undefined; value = next; return next },
    invalidate: () => { version += 1; inFlight = undefined },
  }
}

export interface PluginCatalog {
  marketplaces: MarketplaceInfo[]
  installed: InstalledPlugin[]
  available: MarketplacePlugin[]
}

const pluginsResource = cachedResource(() => apiFetch<PluginCatalog>("/api/plugins", undefined, "Could not load plugins"))
export const getCachedPlugins = pluginsResource.get
export const fetchPlugins = pluginsResource.fetch
export const prefetchPlugins = pluginsResource.prefetch

export type PluginAction = "marketplace-add" | "marketplace-remove" | "marketplace-update" | "install" | "uninstall" | "enable" | "disable"

// Throws with the CLI's message when the command fails.
export const runPluginAction = async (action: PluginAction, target?: string, sparse?: string, scope?: string): Promise<void> => {
  await apiFetch("/api/plugins", jsonInit({ action, target, sparse, scope }))
  pluginsResource.invalidate()
}

export interface SkillsState {
  modes: Record<string, string>
  // Skills in the user's own skills folder: the only ones the bridge can read, reveal and remove. Listed
  // here too because a skill that is switched off is dropped from the CLI's command list.
  userSkills: { name: string; description: string }[]
}

const skillsResource = cachedResource(() => apiFetch<SkillsState>("/api/skills", undefined, "Could not load skills"))
export const getCachedSkillsState = skillsResource.get
export const fetchSkillsState = skillsResource.fetch
export const prefetchSkillsState = skillsResource.prefetch

// Resolves with the response body, or throws with the bridge's message.
export const runSkillAction = (action: "mode" | "read" | "reveal" | "uninstall", name: string, mode?: "on" | "off") =>
  apiFetch<{ content?: string }>("/api/skills", jsonInit({ action, name, mode })).then((result) => {
    if (action !== "read" && action !== "reveal") skillsResource.invalidate()
    return result
  })

// The project's coordinator chat, named on first use.
export async function openCoordinator(cwd: string): Promise<string> {
  const body = await apiFetch<{ sessionId?: string }>(`/api/coordinator${query(cwd)}`, { method: "POST" }, "Could not open the coordinator")
  if (!body.sessionId) throw new Error("Could not open the coordinator")
  return body.sessionId
}

export const setThreadReminder = async (cwd: string, sessionId: string, at: number | null): Promise<void> => {
  await apiFetch(`/api/coordinator/reminder${query(cwd)}`, jsonInit({ sessionId, at }), "Could not set the reminder")
}

export const setThreadResolved = async (cwd: string, sessionId: string, resolved: boolean): Promise<void> => {
  await apiFetch(`/api/coordinator/resolve${query(cwd)}`, jsonInit({ sessionId, resolved }), "Could not update the thread")
}

// Sends the user's message to the project chat from another view; returns the coordinator's session id.
export async function messageCoordinator(cwd: string, text: string): Promise<string> {
  const body = await apiFetch<{ sessionId?: string }>(`/api/coordinator/message${query(cwd)}`, jsonInit({ text }), "Could not message the coordinator")
  if (!body.sessionId) throw new Error("Could not message the coordinator")
  return body.sessionId
}

export const deleteSession = async (cwd: string, id: string, keepSideChats = false): Promise<void> => {
  await apiFetch(`/api/sessions/${encodeURIComponent(id)}${query(cwd)}${keepSideChats ? "&sideChats=keep" : ""}`, { method: "DELETE" }, "Could not delete task")
}

export const renameSession = (cwd: string, id: string, title: string) =>
  apiFetch<SessionSummary[]>(`/api/sessions/${encodeURIComponent(id)}${query(cwd)}`, jsonInit({ title }, "PATCH"), "Could not rename task")

const SIDE_CHAT_START_TIMEOUT_MS = 20_000
// Asking again with the same id finds the side chat an earlier request started.
export const createSideChat = async (cwd: string, parent: string, chat: { id: string; text?: string; images?: ImageBlock[]; focusView?: boolean; effort?: string }) => {
  const signal = AbortSignal.timeout(SIDE_CHAT_START_TIMEOUT_MS)
  try {
    return await apiFetch<{ id: string }>(`/api/side-chats${query(cwd)}`, { ...jsonInit({ parent, ...chat }), signal }, "Couldn’t start the side chat")
  } catch (error) {
    if (signal.aborted) throw new Error("The side chat is taking too long to start.")
    throw error
  }
}
export const moveSideChatOut = (cwd: string, id: string) =>
  apiFetch<{ ok: true }>(`/api/side-chats${query(cwd)}`, jsonInit({ id, detach: true }), "Couldn’t move the side chat")
// `keep` holds on to one that was never used, for what is typed in it.
export const setSideChatClosed = (cwd: string, id: string, closed: boolean, keep?: boolean) =>
  apiFetch<{ deleted: boolean; unsent: UserContent[] }>(`/api/side-chats${query(cwd)}`, jsonInit({ id, closed, keep }), closed ? "Couldn’t close the side chat" : "Couldn’t reopen the side chat")

export type StatsRange = "7d" | "30d" | "all"

export interface StatsSummary {
  range: StatsRange
  days: { date: string; messages: number }[]
  heatmapDays: { date: string; messages: number }[]
  allTimeMessages: string
  totalSessions: string
  sessionCount: number
  totalTokens: string
  favoriteModel: string | null
  currentStreak: number
  longestStreak: number
  activeDays: number
  rangeDays: number
  longestSessionMs: number | null
  totalMessages: string
  peakActivityHour: number | null
  usage: ModelUsage
  models: { name: string; tokens: number; usage: ModelUsage }[]
  chartDays: { date: string; tokensByModel: Record<string, number> }[]
}

export interface ModelUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export const fetchStats = (range: StatsRange) => apiFetch<StatsSummary>(`/api/stats?range=${range}`, undefined, "Could not load stats")

export type ScheduleFrequency =
  | { kind: "manual" }
  | { kind: "hourly" }
  | { kind: "daily" | "weekdays"; time: string }
  | { kind: "weekly"; time: string; weekday: number }
  | { kind: "cron"; cron: string }
  | { kind: "once"; at: string }
  | { kind: "mail"; match: string }

export interface ScheduleRun {
  id: string
  sessionId?: string
  cwd?: string
  trigger: "manual" | "schedule" | "event"
  startedAt: number
  finishedAt?: number
  state: "starting" | "running" | "waiting" | "succeeded" | "failed" | "cancelled" | "interrupted" | "skipped"
  error?: string
  // A finished Personal run can leave an update queued, save it to Briefings, or stay quiet.
  outcome?: "queued" | "notified" | "quiet"
  note?: string
}

export interface ScheduledTask {
  revision: string
  mailWatchBlocked?: true
  id: string
  name: string
  prompt: string
  cwd: string
  frequency: ScheduleFrequency
  mode: string
  model?: string
  enabled: boolean
  createdAt: number
  lastRunAt?: number
  lastSessionId?: string
  lastError?: string
  unreadRuns?: number
  autoPaused?: boolean
  runs?: ScheduleRun[]
  // Human reading of the frequency, and when the task fires next (epoch ms; unset for manual or off).
  summary: string
  nextRunAt?: number
}

export type ScheduleRequest =
  | { action: "create" | "update"; id?: string; expectedRevision?: string; name: string; prompt: string; cwd: string; frequency: ScheduleFrequency; mode: string; model?: string; runIfPast?: boolean }
  | { action: "update"; id: string; expectedRevision: string; enabled: boolean; runIfPast?: boolean }
  | { action: "delete" | "duplicate"; id: string; expectedRevision: string }
  // Turns the built-in Proactive check-in on or off, creating it the first time.
  | { action: "proactive"; enabled: boolean }
  | { action: "memoryGc"; enabled: boolean }

export interface PersonalActivity {
  at: number
  sessionId?: string
  title: string
  detail?: string
  outcome: "auto" | "approved" | "denied" | "cancelled" | "expired" | "sent" | "blocked"
}

const personalActivityResource = cachedResource(() => apiFetch<PersonalActivity[]>("/api/personal/activity", undefined, "Could not load activity"))
export const getCachedPersonalActivity = personalActivityResource.get
export const fetchPersonalActivity = personalActivityResource.fetch
export const PROACTIVE_TASK_ID = "personal-proactive-check-in"
export const MEMORY_GC_TASK_ID = "personal-weekly-memory-gc"
const schedulesResource = cachedResource(() => apiFetch<ScheduledTask[]>("/api/schedule", undefined, "Could not load scheduled tasks"))
export const getCachedSchedules = schedulesResource.get
export const fetchSchedules = schedulesResource.fetch
export const prefetchSchedules = schedulesResource.prefetch

// Resolves to the updated list, or throws with the bridge's message.
export const scheduleAction = (request: ScheduleRequest) =>
  apiFetch<ScheduledTask[]>("/api/schedule", jsonInit(request)).then(schedulesResource.set)

// Starts a task: a run of a scheduled task now, or a chat in which Claude sets one up from the request.
// Resolves to the new task's folder and id.
export const startScheduleTask = (request: { action: "run"; id: string } | { action: "compose"; cwd: string; request: string }) =>
  apiFetch<{ cwd: string; sessionId: string }>("/api/schedule", jsonInit(request))

export type ConnectorAccess = "allow" | "ask" | "off"

export interface MacConnectorConfig {
  calendar: { read: ConnectorAccess; write: ConnectorAccess; allowedActions: string[] }
  reminders: { read: ConnectorAccess; write: ConnectorAccess; allowedActions: string[] }
  notes: { read: ConnectorAccess; write: ConnectorAccess; allowedActions: string[] }
  mail: { read: ConnectorAccess; draft: ConnectorAccess; allowedActions: string[] }
  messages: { read: ConnectorAccess; send: "ask" | "off"; allowedActions: string[] }
  contacts: { read: ConnectorAccess; allowedActions: string[] }
  obsidian: { read: ConnectorAccess; write: ConnectorAccess; vaultPath: string; allowedActions: string[] }
}

export interface PersonalMcpServerSummary {
  name: string
  type: "http" | "sse" | "stdio"
  host?: string
}

export interface PersonalConnectorsState {
  platform: string
  mac: MacConnectorConfig
  mcpServers: PersonalMcpServerSummary[]
  mcpRevision?: string
  browserSites: string[]
  interactSites: string[]
  networkHosts: string[]
  webRead: "allow" | "ask" | "deny"
  scheduleActions: string[]
  toolAccess: Record<string, "allow" | "deny">
}

export type PersonalConnectorsRequest =
  | { action: "set-mac"; connector: "calendar" | "reminders" | "notes"; patch: Partial<{ read: ConnectorAccess; write: ConnectorAccess }> }
  | { action: "set-mac"; connector: "mail"; patch: Partial<{ read: ConnectorAccess; draft: ConnectorAccess }> }
  | { action: "set-mac"; connector: "messages"; patch: Partial<{ read: ConnectorAccess; send: "ask" | "off" }> }
  | { action: "set-mac"; connector: "contacts"; patch: Partial<{ read: ConnectorAccess }> }
  | { action: "set-mac"; connector: "obsidian"; patch: Partial<{ read: ConnectorAccess; write: ConnectorAccess; vaultPath: string }> }
  | { action: "upsert-mcp"; name: string; config: { type: "http" | "sse" | "stdio"; url?: string; headers?: Record<string, string>; command?: string; args?: string[]; env?: Record<string, string> } }
  | { action: "remove-mcp"; name: string }
  | { action: "remove-site" | "remove-interact-site" | "remove-network-host"; site: string }
  | { action: "set-web-read"; access: "allow" | "ask" | "deny" }
  | { action: "remove-schedule-action"; name: string }
  | { action: "set-tool-action"; name: string; access: "allow" | "ask" | "deny" }

export interface PersonalUpdate {
  id: string
  sessionId: string
  scheduleId?: string
  title: string
  message: string
  at: number
  // Set on a run's "waiting for you" notice; resolved once the run stops waiting.
  waiting?: boolean
  result?: "reported" | "completed" | "failed"
  resolved?: boolean
  read?: boolean
  shelved?: boolean
  // Options the user can pick with one click, the one the agent recommends, and the one the user picked.
  choices?: string[]
  recommended?: number
  answer?: string
}

export interface PersonalUpdatesState {
  updates: PersonalUpdate[]
  lastSeenAt: number
  unreadCount: number
}

export interface QuietHoursState {
  enabled: boolean
  start: string
  end: string
  active: boolean
  endsAt?: number
}

const personalConnectorsResource = cachedResource(() => apiFetch<PersonalConnectorsState>("/api/personal/connectors", undefined, "Could not load connectors"))
export const getCachedPersonalConnectors = personalConnectorsResource.get
export const fetchPersonalConnectors = personalConnectorsResource.fetch
export const prefetchPersonalConnectors = personalConnectorsResource.prefetch
export const updatePersonalConnectors = (request: PersonalConnectorsRequest) =>
  apiFetch<PersonalConnectorsState>("/api/personal/connectors", jsonInit(request)).then(personalConnectorsResource.set)
export const fetchPersonalUpdates = (limit = 500) => apiFetch<PersonalUpdatesState>(`/api/personal/updates?limit=${limit}`, undefined, "Could not load updates")
export const changePersonalBriefings = (action: "read" | "shelve" | "shelve-read" | "restore", ids: string[]) =>
  apiFetch<PersonalUpdatesState & { changedIds: string[] }>("/api/personal/updates", jsonInit({ action, ids }), "Could not update Briefings")
export const answerPersonalUpdate = (id: string, choice: string) => apiFetch<PersonalUpdatesState>("/api/personal/updates", jsonInit({ action: "answer", id, choice }), "Could not send your choice")
const quietHoursResource = cachedResource(() => apiFetch<QuietHoursState>("/api/personal/quiet-hours", undefined, "Could not load quiet hours"))
export const fetchQuietHours = quietHoursResource.fetch
export const prefetchQuietHours = quietHoursResource.prefetch
export const updateQuietHours = (patch: Partial<Pick<QuietHoursState, "enabled" | "start" | "end">>) =>
  apiFetch<QuietHoursState>("/api/personal/quiet-hours", jsonInit(patch)).then(quietHoursResource.set)
