// HTTP endpoints served by the bridge (server/main.ts).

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
  progress?: string
  error?: string
  pr?: { number: number; url: string; repository: string; state?: "open" | "draft" | "merged" | "closed" }
  // Set when the session runs in one of the project's worktrees instead of the project folder.
  cwd?: string
  // The project's coordinator chat, which runs the other sessions as threads.
  coordinator?: boolean
  // The Personal workspace's canonical main chat.
  main?: boolean
  // When the coordinator brings this thread back up (epoch ms).
  remindAt?: number
  // When the thread was marked resolved; unset once it runs again.
  resolvedAt?: number
  // The session this one was forked from.
  forkedFrom?: string
}

export interface ProjectInfo {
  path: string
  name: string
  sources: string[]
  missing: boolean
  kind?: "personal" | "project"
}

export async function fetchSessions(cwd: string | undefined, signal?: AbortSignal): Promise<SessionSummary[]> {
  const response = await fetch(`/api/sessions${query(cwd)}`, { signal })
  if (!response.ok) throw new Error(`Could not list tasks (HTTP ${response.status})`)
  return (await response.json()) as SessionSummary[]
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
  const response = await fetch("/api/avatar", { method })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  if (method) window.dispatchEvent(new Event(AVATAR_CHANGED))
  return body as AvatarState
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

async function memoryResponse<T>(response: Response): Promise<T> {
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body as T
}

export async function fetchMemory(cwd: string): Promise<MemoryFile[]> {
  return memoryResponse(await fetch(`/api/memory${query(cwd)}`))
}

export async function fetchMemoryTopic(cwd: string, name: string): Promise<MemoryFile> {
  return memoryResponse(await fetch(`/api/memory${query(cwd)}&file=${encodeURIComponent(name)}`))
}

export async function saveMemory(cwd: string, { key, name }: MemoryFile, edit: { content: string; revision: string }): Promise<MemoryFile> {
  return memoryResponse(await fetch(`/api/memory${query(cwd)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, name, ...edit }) }))
}

export async function searchMemory(cwd: string, q: string): Promise<{ name?: string; matches: string[] }[]> {
  return memoryResponse(await fetch(`/api/memory${query(cwd)}&q=${encodeURIComponent(q)}`))
}

export async function forgetMemory(cwd: string, name: string): Promise<void> {
  await memoryResponse(await fetch(`/api/memory${query(cwd)}&file=${encodeURIComponent(name)}`, { method: "DELETE" }))
}

export async function resetMemory(cwd: string): Promise<void> {
  await memoryResponse(await fetch(`/api/memory${query(cwd)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reset" }) }))
}

export async function fetchProjects(): Promise<ProjectInfo[]> {
  const response = await fetch("/api/projects")
  return response.ok ? ((await response.json()) as ProjectInfo[]) : []
}

// Resolves to the updated project list, or throws with the bridge's message.
export async function addProject(paths: string[], name?: string): Promise<ProjectInfo[]> {
  const response = await fetch("/api/projects", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: paths[0], sources: paths, name }),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body as ProjectInfo[]
}

export async function removeProject(path: string): Promise<ProjectInfo[]> {
  const response = await fetch(`/api/projects?path=${encodeURIComponent(path)}`, { method: "DELETE" })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body as ProjectInfo[]
}

export async function revealProject(path: string): Promise<void> {
  const response = await fetch("/api/projects/reveal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
  })
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`)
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

export interface PluginCatalog {
  marketplaces: MarketplaceInfo[]
  installed: InstalledPlugin[]
  available: MarketplacePlugin[]
}

export async function fetchPlugins(): Promise<PluginCatalog> {
  const response = await fetch("/api/plugins")
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error ?? `Could not load plugins (HTTP ${response.status})`)
  }
  return (await response.json()) as PluginCatalog
}

export type PluginAction = "marketplace-add" | "marketplace-remove" | "marketplace-update" | "install" | "uninstall" | "enable" | "disable"

// Throws with the CLI's message when the command fails.
export async function runPluginAction(action: PluginAction, target?: string, sparse?: string, scope?: string): Promise<void> {
  const response = await fetch("/api/plugins", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, target, sparse, scope }),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
}

export interface SkillsState {
  modes: Record<string, string>
  // Skills in the user's own skills folder: the only ones the bridge can read, reveal and remove. Listed
  // here too because a skill that is switched off is dropped from the CLI's command list.
  userSkills: { name: string; description: string }[]
}

export async function fetchSkillsState(): Promise<SkillsState> {
  const response = await fetch("/api/skills")
  if (!response.ok) throw new Error(`Could not load skills (HTTP ${response.status})`)
  return (await response.json()) as SkillsState
}

// Resolves with the response body, or throws with the bridge's message.
export async function runSkillAction(action: "mode" | "read" | "reveal" | "uninstall", name: string, mode?: "on" | "off"): Promise<{ content?: string }> {
  const response = await fetch("/api/skills", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, name, mode }),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body
}

export function query(cwd: string | undefined): string {
  return cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""
}

// The project's coordinator chat, named on first use.
export async function openCoordinator(cwd: string): Promise<string> {
  const response = await fetch(`/api/coordinator${query(cwd)}`, { method: "POST" })
  const body = (await response.json()) as { sessionId?: string; error?: string }
  if (!response.ok || !body.sessionId) throw new Error(body.error ?? "Could not open the coordinator")
  return body.sessionId
}

export async function setThreadReminder(cwd: string, sessionId: string, at: number | null): Promise<void> {
  const response = await fetch(`/api/coordinator/reminder${query(cwd)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId, at }) })
  if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error ?? "Could not set the reminder")
}

export async function setThreadResolved(cwd: string, sessionId: string, resolved: boolean): Promise<void> {
  const response = await fetch(`/api/coordinator/resolve${query(cwd)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId, resolved }) })
  if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error ?? "Could not update the thread")
}

// Sends the user's message to the project chat from another view; returns the coordinator's session id.
export async function messageCoordinator(cwd: string, text: string): Promise<string> {
  const response = await fetch(`/api/coordinator/message${query(cwd)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) })
  const body = (await response.json()) as { sessionId?: string; error?: string }
  if (!response.ok || !body.sessionId) throw new Error(body.error ?? "Could not message the coordinator")
  return body.sessionId
}

export async function deleteSession(cwd: string, id: string): Promise<void> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(id)}${query(cwd)}`, { method: "DELETE" })
  if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error ?? "Could not delete task")
}

export async function renameSession(cwd: string, id: string, title: string): Promise<SessionSummary[]> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(id)}${query(cwd)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title }),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? "Could not rename task")
  return body as SessionSummary[]
}

export type StatsRange = "7d" | "30d" | "all"

export interface StatsSummary {
  range: StatsRange
  days: { date: string; messages: number }[]
  heatmapDays: { date: string; messages: number }[]
  allTimeMessages: string
  totalSessions: string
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

export async function fetchStats(range: StatsRange): Promise<StatsSummary> {
  const response = await fetch(`/api/stats?range=${range}`)
  if (!response.ok) throw new Error(`Could not load stats (HTTP ${response.status})`)
  return (await response.json()) as StatsSummary
}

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
}

export interface ScheduledTask {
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
  | { action: "create" | "update"; id?: string; name: string; prompt: string; cwd: string; frequency: ScheduleFrequency; mode: string; model?: string }
  | { action: "update"; id: string; enabled: boolean }
  | { action: "delete" | "duplicate"; id: string }

export interface PersonalActivity {
  at: number
  sessionId?: string
  title: string
  detail?: string
  outcome: "auto" | "approved" | "denied" | "cancelled" | "expired" | "sent"
}

export async function fetchPersonalActivity(): Promise<PersonalActivity[]> {
  const response = await fetch("/api/personal/activity")
  if (!response.ok) throw new Error(`Could not load activity (HTTP ${response.status})`)
  return (await response.json()) as PersonalActivity[]
}

export async function fetchSchedules(): Promise<ScheduledTask[]> {
  const response = await fetch("/api/schedule")
  if (!response.ok) throw new Error(`Could not load scheduled tasks (HTTP ${response.status})`)
  return (await response.json()) as ScheduledTask[]
}

// Resolves to the updated list, or throws with the bridge's message.
export async function scheduleAction(request: ScheduleRequest): Promise<ScheduledTask[]> {
  const response = await fetch("/api/schedule", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body as ScheduledTask[]
}

// Starts a task: a run of a scheduled task now, or a chat in which Claude sets one up from the request.
// Resolves to the new task's folder and id.
export async function startScheduleTask(request: { action: "run"; id: string } | { action: "compose"; cwd: string; request: string }): Promise<{ cwd: string; sessionId: string }> {
  const response = await fetch("/api/schedule", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body
}

export type ConnectorAccess = "allow" | "ask" | "off"

export interface MacConnectorConfig {
  calendar: { read: ConnectorAccess; write: ConnectorAccess; allowedActions: string[] }
  reminders: { read: ConnectorAccess; write: ConnectorAccess; allowedActions: string[] }
  notes: { read: ConnectorAccess; write: ConnectorAccess; allowedActions: string[] }
  mail: { read: ConnectorAccess; draft: ConnectorAccess; allowedActions: string[] }
  messages: { read: ConnectorAccess; send: ConnectorAccess; allowedActions: string[] }
  contacts: { read: ConnectorAccess; allowedActions: string[] }
  obsidian: { read: ConnectorAccess; write: ConnectorAccess; vaultPath: string; allowedActions: string[] }
}

export interface PersonalMcpServerSummary {
  name: string
  type: "http" | "sse" | "stdio"
  url?: string
  headerKeys?: string[]
  command?: string
  args?: string[]
  envKeys?: string[]
}

export interface PersonalConnectorsState {
  platform: string
  mac: MacConnectorConfig
  mcpServers: PersonalMcpServerSummary[]
  browserSites: string[]
  scheduleActions: string[]
  toolAccess: Record<string, "allow" | "deny">
}

export type PersonalConnectorsRequest =
  | { action: "set-mac"; connector: "calendar" | "reminders" | "notes"; patch: Partial<{ read: ConnectorAccess; write: ConnectorAccess }> }
  | { action: "set-mac"; connector: "mail"; patch: Partial<{ read: ConnectorAccess; draft: ConnectorAccess }> }
  | { action: "set-mac"; connector: "messages"; patch: Partial<{ read: ConnectorAccess; send: ConnectorAccess }> }
  | { action: "set-mac"; connector: "contacts"; patch: Partial<{ read: ConnectorAccess }> }
  | { action: "set-mac"; connector: "obsidian"; patch: Partial<{ read: ConnectorAccess; write: ConnectorAccess; vaultPath: string }> }
  | { action: "upsert-mcp"; name: string; config: { type: "http" | "sse" | "stdio"; url?: string; headers?: Record<string, string>; command?: string; args?: string[]; env?: Record<string, string> } }
  | { action: "remove-mcp"; name: string }
  | { action: "remove-site"; site: string }
  | { action: "remove-schedule-action"; name: string }
  | { action: "set-tool-action"; name: string; access: "allow" | "ask" | "deny" }

export async function fetchPersonalConnectors(): Promise<PersonalConnectorsState> {
  const response = await fetch("/api/personal/connectors")
  if (!response.ok) throw new Error(`Could not load connectors (HTTP ${response.status})`)
  return (await response.json()) as PersonalConnectorsState
}

export async function updatePersonalConnectors(request: PersonalConnectorsRequest): Promise<PersonalConnectorsState> {
  const response = await fetch("/api/personal/connectors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body as PersonalConnectorsState
}

export async function fetchPersonalMainSession(): Promise<{ cwd: string; sessionId: string }> {
  const response = await fetch("/api/personal/main-session")
  if (!response.ok) throw new Error(`Could not load main chat (HTTP ${response.status})`)
  return (await response.json()) as { cwd: string; sessionId: string }
}

export async function resetPersonalMainSession(): Promise<{ cwd: string; sessionId: string }> {
  const response = await fetch("/api/personal/main-session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "reset" }),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body as { cwd: string; sessionId: string }
}
