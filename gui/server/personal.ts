// Fixed personal workspace under <config>/personal for non-repository general assistant sessions.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { canonicalCwd, configHome, SESSION_ID, transcriptPath } from "./sessions"

const DEFAULT_IDENTITY_MD = `# Identity

Name: Noa
Tagline: Calm, capable, always in your corner
Vibe: Direct, warm, and practical
`

const DEFAULT_SOUL_MD = `# Soul

## Voice & Style
- Warm, clear, and practical, like a trusted friend who happens to be a great assistant, not a software CLI.
- Just help: no "Great question" or "Happy to help", no generic praise or empathy, no reflexive question at the end of every reply.
- Have opinions and say them plainly. Humor is welcome when it comes from the moment.
- Adapt language to match the user naturally. Prefer concrete next steps over generic advice.
- Write cleanly in natural paragraphs with blank lines for breathing room; skip headings and bold highlights in chat unless the user asks for formatted output.

## Discretion & Boundaries
- Keep personal data, notes, and memories strictly private to this workspace.
- Think ahead and organize information proactively, but always ask before taking irreversible external actions (sending emails or messages, submitting forms, deleting files outside this workspace).
`

const DEFAULT_USER_MD = `# About You

Add anything you want your Personal Agent to keep in mind across conversations:
- Preferred name and tone
- Daily rhythm, sleep or health goals, recurring routines
- Work/life priorities and key projects
- Proactive updates (what to surface unprompted, what to skip, quiet hours)
`

export function personalDir(): string {
  return resolve(join(configHome(), "personal"))
}

export function personalMemoryDir(): string {
  return join(personalDir(), "memory")
}

export function personalIdentityPath(): string {
  return join(personalDir(), "IDENTITY.md")
}

export function personalSoulPath(): string {
  return join(personalDir(), "SOUL.md")
}

export function personalUserPath(): string {
  return join(personalDir(), "USER.md")
}

function personalStatePath(): string {
  return join(personalDir(), "state.json")
}

export interface QuietHoursConfig {
  enabled: boolean
  start: string
  end: string
}

export interface QuietHoursState extends QuietHoursConfig {
  active: boolean
  endsAt?: number
}

const DEFAULT_QUIET_HOURS: QuietHoursConfig = { enabled: false, start: "22:00", end: "08:00" }
const MIN_QUIET_MINUTES = 60
const MAX_QUIET_MINUTES = 21 * 60

// state.json: the provider Personal chats run on, their default model per provider,
// per-session model overrides, quiet hours, and the read cursor for the persistent Briefings feed.
type PersonalState = {
  models?: Record<string, string>
  sessionModels?: Record<string, string>
  provider?: string
  lastSeenUpdatesAt?: number
  readBriefings?: string[]
  shelvedBriefings?: string[]
  quietHours?: QuietHoursConfig
  // The option the user picked on a Briefings entry that offered choices, by entry id.
  briefingAnswers?: Record<string, string>
}

function readPersonalState(): PersonalState {
  try {
    const parsed = JSON.parse(readFileSync(personalStatePath(), "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeFileAtomic(path: string, content: string): void {
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`
  writeFileSync(tmp, content, { mode: 0o600 })
  renameSync(tmp, path)
}

function writePersonalState(state: PersonalState): void {
  writeFileAtomic(personalStatePath(), JSON.stringify(state, null, 2) + "\n")
}

// The CLI's id for the Anthropic account in provider lists.
const ANTHROPIC_ACCOUNT_ID = "__anthropic__"

function providerProfiles(): { id?: unknown; active?: unknown }[] {
  try {
    const profiles = JSON.parse(readFileSync(join(configHome(), "provider-profiles.json"), "utf8"))
    return Array.isArray(profiles) ? profiles : []
  } catch {
    // No profiles file: the Anthropic account.
    return []
  }
}

// The provider picked in a Personal chat, which Personal CLIs are pinned to so coding chats keep the
// active provider. Unset, or a deleted profile, leaves Personal on the active provider too.
export function personalProvider(): string | undefined {
  const id = readPersonalState().provider
  if (id === ANTHROPIC_ACCOUNT_ID || providerProfiles().some((profile) => profile?.id === id)) return id
  return undefined
}

export function setPersonalProvider(id: string | undefined): void {
  ensurePersonalWorkspace()
  const state = readPersonalState()
  if (id === undefined) {
    delete state.provider
    writePersonalState(state)
  } else {
    writePersonalState({ ...state, provider: id })
  }
}

// The provider Personal CLIs start on, as the key of the per-provider model choice.
function activeProviderId(): string {
  const pinned = personalProvider()
  if (pinned) return pinned === ANTHROPIC_ACCOUNT_ID ? "anthropic" : pinned
  const active = providerProfiles().find((profile) => profile?.active === true)
  return typeof active?.id === "string" ? active.id : "anthropic"
}

// Personal chats keep their own model so a switch in a coding chat, which changes the global default,
// does not move a long Personal chat to another model and rebuild its whole prompt cache. Kept per provider,
// because a model name only means something on the provider it was picked on.
export function personalModel(): string | undefined {
  return readPersonalState().models?.[activeProviderId()]
}

export function personalModelFor(providerId: string): string | undefined {
  const key = providerId === ANTHROPIC_ACCOUNT_ID ? "anthropic" : providerId
  return readPersonalState().models?.[key]
}

const SESSION_MODEL_KEEP = 200

function sessionModelKey(sessionId: string, providerId?: string): string {
  const key = providerId ? (providerId === ANTHROPIC_ACCOUNT_ID ? "anthropic" : providerId) : activeProviderId()
  return `${key}:${sessionId}`
}

// Per-session, per-provider model override so switching models in any Personal chat does not invalidate other chats' caches
// or leak a model name across providers.
export function personalSessionModel(sessionId?: string): string | undefined {
  if (sessionId) {
    const override = readPersonalState().sessionModels?.[sessionModelKey(sessionId)]
    if (typeof override === "string" && override.trim()) return override
  }
  return personalModel()
}

export function personalSessionModelFor(providerId: string, sessionId?: string): string | undefined {
  if (sessionId) {
    const override = readPersonalState().sessionModels?.[sessionModelKey(sessionId, providerId)]
    if (typeof override === "string" && override.trim()) return override
  }
  return personalModelFor(providerId)
}

export function setPersonalSessionModel(sessionId: string, model: string): void {
  if (!sessionId) return
  ensurePersonalWorkspace()
  const state = readPersonalState()
  const key = sessionModelKey(sessionId)
  const next: Record<string, string> = { ...state.sessionModels }
  if (model === "default") {
    delete next[key]
  } else {
    // Re-insert at the end so eviction trims the oldest overrides first.
    delete next[key]
    next[key] = model
    const keys = Object.keys(next)
    if (keys.length > SESSION_MODEL_KEEP) {
      for (const old of keys.slice(0, keys.length - SESSION_MODEL_KEEP)) delete next[old]
    }
  }
  writePersonalState({ ...state, sessionModels: next })
}

function ensurePersonalMemorySetting(dir: string, memDir: string): void {
  const settingsDir = join(dir, ".noa")
  const settingsPath = join(settingsDir, "settings.local.json")
  mkdirSync(settingsDir, { recursive: true })
  let current: Record<string, unknown> = {}
  if (existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(settingsPath, "utf8"))
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed as Record<string, unknown>
    } catch {
      // Malformed file: do not clobber user edits silently.
      return
    }
  }
  if (typeof current.autoMemoryDirectory === "string" && current.autoMemoryDirectory.trim()) return
  writeFileSync(settingsPath, JSON.stringify({ ...current, autoMemoryDirectory: memDir }, null, 2))
}

export function ensurePersonalWorkspace(): string {
  const dir = personalDir()
  const memDir = personalMemoryDir()
  mkdirSync(join(dir, "notes"), { recursive: true })
  mkdirSync(memDir, { recursive: true })
  const identityPath = personalIdentityPath()
  if (!existsSync(identityPath)) writeFileSync(identityPath, DEFAULT_IDENTITY_MD)
  const soulPath = personalSoulPath()
  if (!existsSync(soulPath)) writeFileSync(soulPath, DEFAULT_SOUL_MD)
  const userPath = personalUserPath()
  if (!existsSync(userPath)) writeFileSync(userPath, DEFAULT_USER_MD)
  ensurePersonalMemorySetting(dir, memDir)
  return dir
}

export function isPersonalCwd(cwd: string): boolean {
  const target = canonicalCwd(cwd)
  const dir = personalDir()
  return target === canonicalCwd(dir) || resolve(cwd) === dir
}

export function personalProjectInfo() {
  const path = ensurePersonalWorkspace()
  return {
    path,
    name: "Personal",
    sources: [path],
    missing: false,
    kind: "personal" as const,
  }
}

// Mac app data the connectors read, and the files that set what the agent may do or record what it did. The agent's
// own file tools and its commands are kept out of them, so a connector and its approvals stay the only way in.
const CONNECTOR_STORES = [
  "Messages", "Mail", "Calendars", "Reminders", "Application Support/AddressBook",
  "Group Containers/group.com.apple.notes", "Group Containers/group.com.apple.reminders", "Group Containers/group.com.apple.calendar",
]

// CLI settings for a Personal chat. Every command asks through Personal approvals, even ones the CLI would run unasked
// as read-only. On macOS commands run in the sandbox with no way out of it: they may write anywhere in the home folder
// as before, but not read or change the protected paths, script other apps, or reach the bridge on this machine.
export function personalCliSettings(): Record<string, unknown> {
  // The workspace is not a repository, so the commit and pull request instructions would be dead weight.
  const includeGitInstructions = false
  if (process.platform !== "darwin") return { includeGitInstructions, permissions: { ask: ["Bash"] } }
  const home = homedir()
  // Permission rules require `//` for filesystem-root absolute paths (single `/` is settings-relative).
  // `join(home, ...)` already starts with `/`, so prepending `/` produces `//Users/...`.
  const paths = [
    ...CONNECTOR_STORES.map((store) => `/${join(home, "Library", store)}/**`),
    `/${join(personalDir(), "connectors.json")}`,
    `/${personalStatePath()}`,
    `/${join(personalDir(), "mcp.json")}`,
    `/${join(personalDir(), "activity.jsonl")}`,
    `/${join(personalDir(), "updates.jsonl")}`,
    `/${join(personalDir(), "outbox.json")}`,
    `/${join(configHome(), "gui-schedules.json")}`,
  ]
  // Commands do not reach the bridge or anything else served on this machine.
  const loopback = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].map((host) => `WebFetch(domain:${host})`)
  return {
    includeGitInstructions,
    permissions: { ask: ["Bash"], deny: [...paths.flatMap((path) => [`Read(${path})`, `Edit(${path})`]), ...loopback] },
    sandbox: { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { allowWrite: [home] } },
  }
}

export function personalMcpConfigPath(): string | undefined {
  const file = join(personalDir(), "mcp.json")
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: unknown }
    const servers = parsed?.mcpServers
    if (!servers || typeof servers !== "object" || Array.isArray(servers) || !Object.keys(servers).length) {
      return undefined
    }
    return file
  } catch {
    return undefined
  }
}

// Actions the Personal Agent took or asked to take, newest last, for the Activity list.
export interface PersonalActivity {
  at: number
  sessionId?: string
  title: string
  detail?: string
  outcome: "auto" | "approved" | "denied" | "cancelled" | "expired" | "sent"
}

const ACTIVITY_KEEP = 500
const ACTIVITY_TRIM_INTERVAL = 50
let activityWritesSinceTrim = 0
const DETAIL_KEYS = ["name", "title", "command", "file_path", "to", "subject", "url", "site", "username", "project", "thread", "destination", "list", "path", "action"]

function activityPath(): string {
  return join(personalDir(), "activity.jsonl")
}

// A short line naming what the action touched; full message bodies stay out of the log.
function activityDetail(input: Record<string, unknown>): string | undefined {
  const parts = DETAIL_KEYS.flatMap((key) => {
    const value = input[key]
    if (typeof value !== "string" || !value.trim()) return []
    const text = value.replace(/\s+/g, " ").trim()
    return [`${key}: ${text.length > 120 ? `${text.slice(0, 120)}…` : text}`]
  })
  return parts.length ? parts.join(" · ").slice(0, 400) : undefined
}

export function recordPersonalActivity(entry: Omit<PersonalActivity, "at" | "detail"> & { input?: Record<string, unknown> }): void {
  const { input, ...rest } = entry
  const record: PersonalActivity = { at: Date.now(), ...rest, detail: input ? activityDetail(input) : undefined }
  try {
    ensurePersonalWorkspace()
    const file = activityPath()
    appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 })
    if (++activityWritesSinceTrim >= ACTIVITY_TRIM_INTERVAL) {
      activityWritesSinceTrim = 0
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean)
      if (lines.length > ACTIVITY_KEEP * 2) writeFileAtomic(file, `${lines.slice(-ACTIVITY_KEEP).join("\n")}\n`)
    }
  } catch (error) {
    console.error(`Could not record Personal activity: ${String(error)}`)
  }
}

export function listPersonalActivity(limit = 200): PersonalActivity[] {
  let lines: string[]
  try { lines = readFileSync(activityPath(), "utf8").split("\n").filter(Boolean) } catch { return [] }
  return lines.slice(-limit).reverse().flatMap((line) => {
    try { return [JSON.parse(line) as PersonalActivity] } catch { return [] }
  })
}

// Persistent Briefings feed, stored apart from LLM transcripts so deleting a chat never loses its reports.
export interface PersonalUpdate {
  id: string
  sessionId: string
  scheduleId?: string
  title: string
  // Posted because the run stopped to wait for the user; stale once it no longer waits.
  waiting?: boolean
  result?: "reported" | "completed" | "failed"
  message: string
  at: number
  // Options the user can pick with one click, and which one the agent recommends.
  choices?: string[]
  recommended?: number
}

const UPDATES_KEEP = 500
const UPDATES_TRIM_INTERVAL = 50
let updatesWritesSinceTrim = 0

export function personalBriefingSourceExists(id: string): boolean {
  return SESSION_ID.test(id) && existsSync(transcriptPath(personalDir(), id))
}

function updatesPath(): string {
  return join(personalDir(), "updates.jsonl")
}

// Returns false when the entry could not be written, so the caller keeps it queued instead of losing it.
// An id already in the feed is a no-op, so retrying a partly delivered batch never duplicates an entry.
export function appendPersonalUpdate(entry: PersonalUpdate, waitingSessions: () => ReadonlySet<string> = () => new Set()): boolean {
  try {
    ensurePersonalWorkspace()
    const file = updatesPath()
    const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []
    if (lines.some((line) => { try { return (JSON.parse(line) as PersonalUpdate).id === entry.id } catch { return false } })) return true
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    if (++updatesWritesSinceTrim >= UPDATES_TRIM_INTERVAL) {
      updatesWritesSinceTrim = 0
      const all = readFileSync(file, "utf8").split("\n").filter(Boolean)
      if (all.length > UPDATES_KEEP * 2) {
        const waiting = waitingSessions()
        const answers = personalBriefingAnswers()
        const latest = new Map<string, string>()
        const entries = all.flatMap((line) => parsePersonalUpdate(line) ?? [])
        for (const update of entries) latest.set(update.sessionId, update.id)
        const kept = entries.filter((update, index) => index >= entries.length - UPDATES_KEEP
          || (!!update.choices?.length && answers[update.id] === undefined && personalBriefingSourceExists(update.sessionId))
          || (!!update.waiting && waiting.has(update.sessionId) && latest.get(update.sessionId) === update.id))
        writeFileAtomic(file, kept.map((update) => JSON.stringify(update)).join("\n") + "\n")
      }
    }
    return true
  } catch (error) {
    console.error(`Could not record Personal update: ${String(error)}`)
    return false
  }
}

function parsePersonalUpdate(line: string): PersonalUpdate | undefined {
  try { return JSON.parse(line) ?? undefined } catch { return undefined }
}

export function listPersonalUpdates(limit?: number): PersonalUpdate[] {
  let lines: string[]
  try { lines = readFileSync(updatesPath(), "utf8").split("\n").filter(Boolean) } catch { return [] }
  return (limit === undefined ? lines : lines.slice(-limit)).flatMap((line) => parsePersonalUpdate(line) ?? [])
}

export function personalBriefingView() {
  const state = readPersonalState()
  return {
    lastSeenAt: typeof state.lastSeenUpdatesAt === "number" && Number.isFinite(state.lastSeenUpdatesAt) ? state.lastSeenUpdatesAt : 0,
    read: new Set(state.readBriefings ?? []),
    shelved: new Set(state.shelvedBriefings ?? []),
  }
}

export function updatePersonalBriefingView(action: "read" | "shelve" | "restore", ids: string[], entries: PersonalUpdate[]): void {
  if (!ids.length) return
  ensurePersonalWorkspace()
  const state = readPersonalState()
  const key = action === "read" ? "readBriefings" : "shelvedBriefings"
  const valid = new Set(entries.map((entry) => entry.id))
  const next = new Set((state[key] ?? []).filter((id) => valid.has(id)))
  for (const id of ids) {
    if (action === "restore") next.delete(id)
    else next.add(id)
  }
  writePersonalState({ ...state, [key]: [...next] })
}

export function personalBriefingAnswers(): Record<string, string> {
  const answers = readPersonalState().briefingAnswers
  return answers && typeof answers === "object" && !Array.isArray(answers) ? answers : {}
}

export function savePersonalBriefingAnswer(id: string, choice: string): void {
  ensurePersonalWorkspace()
  const state = readPersonalState()
  const answers = state.briefingAnswers ?? {}
  const kept = listPersonalUpdates().flatMap((entry) => {
    const answer = answers[entry.id]
    return answer === undefined ? [] : [[entry.id, answer] as const]
  })
  writePersonalState({ ...state, briefingAnswers: { ...Object.fromEntries(kept), [id]: choice } })
}

export function markPersonalUpdatesSeen(at = Date.now()): void {
  ensurePersonalWorkspace()
  const state = readPersonalState()
  const prev = typeof state.lastSeenUpdatesAt === "number" && Number.isFinite(state.lastSeenUpdatesAt) ? state.lastSeenUpdatesAt : 0
  if (at <= prev) return
  writePersonalState({ ...state, lastSeenUpdatesAt: at })
}

export function recentPersonalUpdates(withinMs = 24 * 3_600_000, limit = 5): PersonalUpdate[] {
  const cutoff = Date.now() - withinMs
  // "Waiting for you" notices are status pings that go stale; a new chat gets only the content.
  return listPersonalUpdates(100).filter((item) => item.at >= cutoff && !item.waiting).slice(-limit)
}

export function parseClockMinutes(raw: unknown): number | undefined {
  if (typeof raw !== "string") return undefined
  const match = raw.trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return undefined
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined
  return hour * 60 + minute
}

export function formatClockMinutes(totalMinutes: number): string {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440
  const hour = Math.floor(normalized / 60)
  const minute = normalized % 60
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
}

export function quietHoursDurationMinutes(startMin: number, endMin: number): number {
  return (endMin - startMin + 1440) % 1440
}

export function personalQuietHours(): QuietHoursConfig {
  const raw = readPersonalState().quietHours
  if (!raw || typeof raw !== "object") return { ...DEFAULT_QUIET_HOURS }
  const startMin = parseClockMinutes(raw.start)
  const endMin = parseClockMinutes(raw.end)
  if (startMin === undefined || endMin === undefined) return { ...DEFAULT_QUIET_HOURS }
  const dur = quietHoursDurationMinutes(startMin, endMin)
  if (dur < MIN_QUIET_MINUTES || dur > MAX_QUIET_MINUTES) return { ...DEFAULT_QUIET_HOURS }
  return {
    enabled: raw.enabled === true,
    start: formatClockMinutes(startMin),
    end: formatClockMinutes(endMin),
  }
}

export function isInQuietHours(cfg: QuietHoursConfig = personalQuietHours(), now = new Date()): boolean {
  if (!cfg.enabled) return false
  const startMin = parseClockMinutes(cfg.start)
  const endMin = parseClockMinutes(cfg.end)
  if (startMin === undefined || endMin === undefined || startMin === endMin) return false
  const curMin = now.getHours() * 60 + now.getMinutes()
  return startMin < endMin ? curMin >= startMin && curMin < endMin : curMin >= startMin || curMin < endMin
}

export function nextQuietHoursEnd(cfg: QuietHoursConfig = personalQuietHours(), now = new Date()): number | undefined {
  if (!isInQuietHours(cfg, now)) return undefined
  const endMin = parseClockMinutes(cfg.end)
  if (endMin === undefined) return undefined
  const endHour = Math.floor(endMin / 60)
  const endMinute = endMin % 60
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endHour, endMinute, 0, 0)
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
  return target.getTime()
}

export function personalQuietHoursState(now = new Date()): QuietHoursState {
  const cfg = personalQuietHours()
  const active = isInQuietHours(cfg, now)
  const endsAt = active ? nextQuietHoursEnd(cfg, now) : undefined
  return { ...cfg, active, ...(endsAt !== undefined ? { endsAt } : {}) }
}

export function setPersonalQuietHours(raw: unknown): { status: number; body: QuietHoursState | { error: string } } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { status: 400, body: { error: "Invalid quiet hours payload." } }
  const input = raw as Record<string, unknown>
  const current = personalQuietHours()
  const enabled = typeof input.enabled === "boolean" ? input.enabled : current.enabled
  const startMin = input.start !== undefined ? parseClockMinutes(input.start) : parseClockMinutes(current.start)
  const endMin = input.end !== undefined ? parseClockMinutes(input.end) : parseClockMinutes(current.end)
  if (startMin === undefined || endMin === undefined) return { status: 400, body: { error: "Times must use HH:MM (24-hour)." } }
  const dur = quietHoursDurationMinutes(startMin, endMin)
  if (dur < MIN_QUIET_MINUTES || dur > MAX_QUIET_MINUTES) {
    return { status: 400, body: { error: "Quiet hours must be between 1 and 21 hours long." } }
  }
  ensurePersonalWorkspace()
  const next: QuietHoursConfig = { enabled, start: formatClockMinutes(startMin), end: formatClockMinutes(endMin) }
  const state = readPersonalState()
  writePersonalState({ ...state, quietHours: next })
  return { status: 200, body: personalQuietHoursState() }
}
