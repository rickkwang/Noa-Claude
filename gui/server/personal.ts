// Fixed personal workspace under <config>/personal for non-repository general assistant sessions.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { canonicalCwd, configHome } from "./sessions"

const DEFAULT_IDENTITY_MD = `# Identity

Name: Noa
Tagline: Calm, capable, always in your corner
Vibe: Direct, concise, warm, and practical
`

const DEFAULT_SOUL_MD = `# Soul

## Voice & Style
- Warm, clear, concise, and practical — like a trusted personal assistant, not a software CLI.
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// state.json: the Main chat's session id, the provider Personal chats run on, their default model per provider,
// per-session model overrides for side chats, and read/consumed cursors for the persistent Updates feed.
type PersonalState = {
  mainSessionId?: unknown
  models?: Record<string, string>
  sessionModels?: Record<string, string>
  provider?: string
  lastSeenUpdatesAt?: number
  lastConsumedUpdateAt?: number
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

export function personalMainSessionId(): string {
  ensurePersonalWorkspace()
  const state = readPersonalState()
  if (typeof state.mainSessionId === "string" && UUID_RE.test(state.mainSessionId)) return state.mainSessionId
  const id = crypto.randomUUID()
  writePersonalState({ ...state, mainSessionId: id })
  return id
}

export function resetPersonalMainSession(): string {
  ensurePersonalWorkspace()
  const id = crypto.randomUUID()
  writePersonalState({ ...readPersonalState(), mainSessionId: id })
  return id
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
// does not move the long Main chat to another model and rebuild its whole prompt cache. Kept per provider,
// because a model name only means something on the provider it was picked on.
export function personalModel(): string | undefined {
  return readPersonalState().models?.[activeProviderId()]
}

export function personalModelFor(providerId: string): string | undefined {
  const key = providerId === ANTHROPIC_ACCOUNT_ID ? "anthropic" : providerId
  return readPersonalState().models?.[key]
}

// "default" clears the choice, so Personal chats follow the global default again.
export function setPersonalModel(model: string): void {
  ensurePersonalWorkspace()
  const state = readPersonalState()
  const models = { ...state.models }
  if (model === "default") delete models[activeProviderId()]
  else models[activeProviderId()] = model
  writePersonalState({ ...state, models })
}

const SESSION_MODEL_KEEP = 200

function sessionModelKey(sessionId: string): string {
  return `${activeProviderId()}:${sessionId}`
}

// Per-session, per-provider model override so switching models in a side chat does not invalidate other Personal sessions' caches
// or leak a model name across providers.
export function personalSessionModel(sessionId?: string): string | undefined {
  if (sessionId) {
    const override = readPersonalState().sessionModels?.[sessionModelKey(sessionId)]
    if (typeof override === "string" && override.trim()) return override
  }
  return personalModel()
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
  if (process.platform !== "darwin") return { permissions: { ask: ["Bash"] } }
  const home = homedir()
  // Permission rules require `//` for filesystem-root absolute paths (single `/` is settings-relative).
  // `join(home, ...)` already starts with `/`, so prepending `/` produces `//Users/...`.
  const paths = [
    ...CONNECTOR_STORES.map((store) => `/${join(home, "Library", store)}/**`),
    `/${join(personalDir(), "connectors.json")}`,
    `/${join(personalDir(), "mcp.json")}`,
    `/${join(personalDir(), "activity.jsonl")}`,
    `/${join(personalDir(), "updates.jsonl")}`,
    `/${join(configHome(), "gui-schedules.json")}`,
  ]
  // Commands do not reach the bridge or anything else served on this machine.
  const loopback = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].map((host) => `WebFetch(domain:${host})`)
  return {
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

// Persistent Updates feed for Personal Main chat (stored independently from LLM transcripts so resetting Main never loses reports).
export interface PersonalUpdate {
  id: string
  sessionId: string
  title: string
  message: string
  at: number
}

const UPDATES_KEEP = 500
const UPDATES_TRIM_INTERVAL = 50
let updatesWritesSinceTrim = 0

function updatesPath(): string {
  return join(personalDir(), "updates.jsonl")
}

export function appendPersonalUpdate(entry: PersonalUpdate): void {
  try {
    ensurePersonalWorkspace()
    const file = updatesPath()
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    if (++updatesWritesSinceTrim >= UPDATES_TRIM_INTERVAL) {
      updatesWritesSinceTrim = 0
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean)
      if (lines.length > UPDATES_KEEP * 2) writeFileAtomic(file, `${lines.slice(-UPDATES_KEEP).join("\n")}\n`)
    }
  } catch (error) {
    console.error(`Could not record Personal update: ${String(error)}`)
  }
}

export function listPersonalUpdates(limit = 200): PersonalUpdate[] {
  let lines: string[]
  try { lines = readFileSync(updatesPath(), "utf8").split("\n").filter(Boolean) } catch { return [] }
  return lines.slice(-limit).flatMap((line) => {
    try { return [JSON.parse(line) as PersonalUpdate] } catch { return [] }
  })
}

export function personalUpdatesState(limit = 200): { updates: PersonalUpdate[]; lastSeenAt: number; unreadCount: number } {
  const updates = listPersonalUpdates(limit)
  const rawSeen = readPersonalState().lastSeenUpdatesAt
  const lastSeenAt = typeof rawSeen === "number" && Number.isFinite(rawSeen) ? rawSeen : 0
  const unreadCount = updates.filter((item) => item.at > lastSeenAt).length
  return { updates, lastSeenAt, unreadCount }
}

export function markPersonalUpdatesSeen(at = Date.now()): void {
  ensurePersonalWorkspace()
  const state = readPersonalState()
  const prev = typeof state.lastSeenUpdatesAt === "number" && Number.isFinite(state.lastSeenUpdatesAt) ? state.lastSeenUpdatesAt : 0
  if (at <= prev) return
  writePersonalState({ ...state, lastSeenUpdatesAt: at })
}

export function unconsumedPersonalUpdates(): PersonalUpdate[] {
  const rawConsumed = readPersonalState().lastConsumedUpdateAt
  const lastConsumed = typeof rawConsumed === "number" && Number.isFinite(rawConsumed) ? rawConsumed : 0
  return listPersonalUpdates(200).filter((item) => item.at > lastConsumed)
}

export function markPersonalUpdatesConsumed(at: number): void {
  ensurePersonalWorkspace()
  const state = readPersonalState()
  const prev = typeof state.lastConsumedUpdateAt === "number" && Number.isFinite(state.lastConsumedUpdateAt) ? state.lastConsumedUpdateAt : 0
  if (at <= prev) return
  writePersonalState({ ...state, lastConsumedUpdateAt: at })
}

export function recentPersonalUpdates(withinMs = 24 * 3_600_000, limit = 5): PersonalUpdate[] {
  const cutoff = Date.now() - withinMs
  return listPersonalUpdates(100).filter((item) => item.at >= cutoff).slice(-limit)
}
