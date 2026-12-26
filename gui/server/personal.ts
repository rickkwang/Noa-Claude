// Fixed personal workspace under <config>/personal for non-repository general assistant sessions.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { appendJsonLine, writeFileAtomic } from "./safeWrite"
import { acquireSettingsLock } from "../../src/utils/settings/settingsLock"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { canonicalCwd, configHome, fileContainsText, SESSION_ID, transcriptPath } from "./sessions"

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
- Default to short, natural replies in a single bubble: summarize news and lookups tightly in one compact paragraph or a few one-line takeaways, and save multi-paragraph detail for when the user asks. Put \`---\` on its own line only between distinct conversational beats, never to split items in a roundup. Skip headings in chat; use brief bold anchors only when they help scan dense info.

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
  // Links and sites the user gave in each chat, so they still count after the app restarts.
  chatSources?: Record<string, string[]>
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

function writePersonalState(state: PersonalState): void {
  writeFileAtomic(personalStatePath(), JSON.stringify(state, null, 2) + "\n", 0o600)
}

export function personalChatSources(sessionId: string): string[] {
  const sources = readPersonalState().chatSources?.[sessionId]
  return Array.isArray(sources) ? sources.filter((item) => typeof item === "string") : []
}
export function savePersonalChatSources(sessionId: string, sources: string[]): void {
  const state = readPersonalState()
  const { [sessionId]: previous, ...others } = state.chatSources ?? {}
  if (!sources.length && !previous) return
  // The chat used last goes to the end, and only the latest chats are kept.
  writePersonalState({ ...state, chatSources: Object.fromEntries([...Object.entries(others), ...(sources.length ? [[sessionId, sources.slice(-100)] as const] : [])].slice(-100)) })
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

export function clearDeletedPersonalProvider(id: string): void {
  const state = readPersonalState()
  if (state.provider !== id) return
  delete state.provider
  writePersonalState(state)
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
export function activeProviderId(): string {
  const pinned = personalProvider()
  return pinned ? (pinned === ANTHROPIC_ACCOUNT_ID ? "anthropic" : pinned) : globalProviderId()
}

export function globalProviderId(): string {
  const active = providerProfiles().find((profile) => profile?.active === true)
  return typeof active?.id === "string" ? active.id : "anthropic"
}

const SESSION_MODEL_KEEP = 200

function sessionModelKey(sessionId: string, providerId: string): string {
  const key = providerId === ANTHROPIC_ACCOUNT_ID ? "anthropic" : providerId
  return `${key}:${sessionId}`
}

// Per-session, per-provider model override so switching models in any Personal chat does not invalidate other chats' caches
// or leak a model name across providers.
export function personalSessionModelFor(providerId: string, sessionId?: string): string | undefined {
  const state = readPersonalState()
  if (sessionId) {
    const override = state.sessionModels?.[sessionModelKey(sessionId, providerId)]
    if (typeof override === "string" && override.trim()) return override
  }
  const key = providerId === ANTHROPIC_ACCOUNT_ID ? "anthropic" : providerId
  return state.models?.[key]
}

export function setPersonalSessionModel(sessionId: string, model: string, providerId: string): void {
  if (!sessionId) return
  ensurePersonalWorkspace()
  const state = readPersonalState()
  const key = sessionModelKey(sessionId, providerId)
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
  writeFileAtomic(settingsPath, JSON.stringify({ ...current, autoMemoryDirectory: memDir }, null, 2))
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

// Credentials in the home folder. Nothing a Personal chat does needs their contents, so neither its file tools nor its
// commands can read or change them, whatever the user allowed.
const CREDENTIAL_STORES = [
  ".ssh", ".aws", ".azure", ".gnupg", ".kube", ".docker", ".password-store", ".netrc", ".npmrc", ".yarnrc", ".yarnrc.yml", ".pypirc",
  ".git-credentials", ".vault-token", ".config/gh", ".config/hub", ".config/gcloud", ".config/git/credentials", ".config/containers/auth.json",
  ".config/pip/pip.conf", ".pip/pip.conf", ".config/pypoetry/auth.toml", ".cargo/credentials", ".cargo/credentials.toml", ".gem/credentials",
  // Shell profiles often export API keys. Commands start from a snapshot that Noa takes outside the sandbox.
  ".zshenv", ".zshrc", ".zprofile", ".zlogin", ".profile", ".bash_profile", ".bash_login", ".bashrc", ".config/fish", ".config/zsh",
  ".terraform.d/credentials.tfrc.json", ".codex/auth.json", ".claude/.credentials.json", ".claude.json",
]
const MAC_CREDENTIAL_STORES = [
  "Keychains", "Cookies", "Safari", "Containers/com.apple.Safari", "Application Support/Google", "Application Support/Chromium",
  "Application Support/Microsoft Edge", "Application Support/BraveSoftware", "Application Support/Arc", "Application Support/Firefox",
  "Application Support/Vivaldi", "Application Support/com.operasoftware.Opera", "Application Support/com.operasoftware.OperaGX", "Application Support/zen",
  "Application Support/LibreWolf", "Application Support/Waterfox", "Application Support/Orion", "Application Support/Dia", "Application Support/Comet", "HTTPStorages",
  "Application Support/Noa Agent",
]
const NOA_CREDENTIALS = [".credentials.json", "chatgpt-auth.json", "provider-profiles.json", ".config.json", ".claude.json", "settings.json", "settings.local.json", "backups"]
// Files that run code or instruct an agent later, outside this chat's limits. They stay readable.
// The sandbox guards some of these by itself, but only in the working folder.
const STARTUP_FILES = [
  ".zlogout", ".bash_logout", ".gitconfig", ".config/git", ".claude", ".codex", ".agents", "Library/LaunchAgents",
]
const NOA_INSTRUCTIONS = ["CLAUDE.md", ".mcp.json", "mcp.json", "skills", "plugins", "agents", "commands", "hooks", "rules", "output-styles", "workflows", "routines", "session-env", "gui-projects.json", "gui-coordinators.json", "shell-snapshots"]

// The sandbox matches real locations, so a linked file is covered under both names.
function withRealPaths(paths: string[]): string[] {
  return [...new Set(paths.flatMap((path) => {
    try { return [path, realpathSync(path)] } catch { return [path] }
  }))]
}

// CLI settings for a Personal chat. Every command and page fetch goes through Personal approvals, even ones the CLI would
// run unasked. On macOS commands run in the sandbox with no way out of it: they may write anywhere in the home folder
// as before, but not read or change the protected paths, script other apps, or reach the bridge on this machine.
// Nobody watches a scheduled run, so its commands write only in the Personal folder, and what defines the agent's own
// character and its view of the user changes only through a card: text from a page must not steer every later chat.
export function personalCliSettings({ scheduled = false, restrictMemory = false } = {}): Record<string, unknown> {
  // The workspace is not a repository, so the commit and pull request instructions would be dead weight.
  const includeGitInstructions = false
  const home = homedir()
  // Permission rules require `//` for filesystem-root absolute paths (single `/` is settings-relative).
  // `join(home, ...)` already starts with `/`, so prepending `/` produces `//Users/...`.
  const personalProtectedPaths = [
    `/${join(personalDir(), "connectors.json")}`,
    `/${personalStatePath()}`,
    `/${join(personalDir(), "mcp.json")}`,
    `/${join(personalDir(), "activity.jsonl")}`,
    `/${join(personalDir(), "updates.jsonl")}`,
    `/${join(personalDir(), "outbox.json")}`,
    `/${briefingChoicesPath()}`,
    `/${join(configHome(), "gui-schedules.json")}`,
  ]
  const paths = process.platform === "darwin"
    ? [...CONNECTOR_STORES.map((store) => `/${join(home, "Library", store)}/**`), ...personalProtectedPaths]
    : personalProtectedPaths
  const credentials = withRealPaths([
    ...CREDENTIAL_STORES.map((store) => join(home, store)),
    ...(process.platform === "darwin" ? MAC_CREDENTIAL_STORES.map((store) => join(home, "Library", store)) : []),
    ...NOA_CREDENTIALS.map((name) => join(configHome(), name)),
  ])
  const startup = withRealPaths([...STARTUP_FILES.map((name) => join(home, name)), ...NOA_INSTRUCTIONS.map((name) => join(configHome(), name))])
  const character = scheduled ? withRealPaths([personalIdentityPath(), personalSoulPath(), personalUserPath()]) : []
  const restrictedMemory = restrictMemory ? withRealPaths([personalMemoryDir()]) : []
  // Commands do not reach the bridge or anything else served on this machine.
  const loopback = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].map((host) => `WebFetch(domain:${host})`)
  return {
    includeGitInstructions,
    disableAllHooks: true,
    ...(restrictMemory && { autoMemoryExtractEnabled: false, autoDreamEnabled: false }),
    permissions: { ask: [
      "Bash",
      "WebFetch",
      ...character.map((path) => `Edit(/${path})`),
      ...restrictedMemory.map((path) => `Edit(/${path}/**)`),
    ], deny: [
      ...[...paths, ...credentials.map((path) => `/${path}`)].flatMap((path) => [`Read(${path})`, `Edit(${path})`]),
      ...startup.map((path) => `Edit(/${path})`),
      ...loopback,
    ] },
    ...(process.platform === "darwin" && {
      sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { disabled: false, allowWrite: scheduled ? [] : [home], denyWrite: [...character, ...restrictedMemory] } },
    }),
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
  outcome: "auto" | "approved" | "denied" | "cancelled" | "expired" | "sent" | "blocked"
}

const ACTIVITY_KEEP = 500
const ACTIVITY_TRIM_INTERVAL = 50
let activityWritesSinceTrim = 0
const DETAIL_KEYS = ["event", "name", "title", "command", "file_path", "to", "subject", "url", "site", "host", "username", "project", "thread", "destination", "list", "path", "action"]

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
    appendJsonLine(file, record, 0o600)
    if (++activityWritesSinceTrim >= ACTIVITY_TRIM_INTERVAL) {
      activityWritesSinceTrim = 0
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean)
      if (lines.length > ACTIVITY_KEEP * 2) writeFileAtomic(file, `${lines.slice(-ACTIVITY_KEEP).join("\n")}\n`, 0o600)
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

export function personalBriefingIsResolved(
  update: PersonalUpdate,
  latest: ReadonlyMap<string, string>,
  waiting: ReadonlySet<string>,
  answers: Readonly<Record<string, string>>,
): boolean {
  if (answers[update.id] !== undefined) return true
  if (update.waiting) return !waiting.has(update.sessionId) || latest.get(update.sessionId) !== update.id
  return !!update.choices?.length && !personalBriefingSourceExists(update.sessionId)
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
    appendJsonLine(file, entry, 0o600)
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
        writeFileAtomic(file, kept.map((update) => JSON.stringify(update)).join("\n") + "\n", 0o600)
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

type BriefingChoice = { sessionId: string; messageId: string; choice: string; status: "pending" | "done" | "cancelled"; ownerPid?: number }
const briefingChoicesPath = () => join(personalDir(), "briefing-choices.json")

function readBriefingChoices(): Record<string, BriefingChoice> {
  try {
    const records = JSON.parse(readFileSync(briefingChoicesPath(), "utf8"))
    if (!records || typeof records !== "object" || Array.isArray(records)) throw new Error("Invalid Briefing choice store.")
    return records
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw error
  }
}

function withBriefingChoices<T>(change: (records: Record<string, BriefingChoice>) => T): T {
  mkdirSync(personalDir(), { recursive: true })
  const release = acquireSettingsLock(briefingChoicesPath())
  try {
    const records = readBriefingChoices()
    const previous = JSON.stringify(records)
    const result = change(records)
    const next = JSON.stringify(records)
    if (next !== previous) writeFileAtomic(briefingChoicesPath(), next, 0o600)
    return result
  } finally {
    release()
  }
}

export function personalBriefingAnswers(): Record<string, string> {
  const answers = readPersonalState().briefingAnswers
  const previous = answers && typeof answers === "object" && !Array.isArray(answers) ? answers : {}
  try {
    return {
      ...previous,
      ...Object.fromEntries(
        Object.entries(readBriefingChoices())
          .filter(([, receipt]) => receipt.status !== "cancelled")
          .map(([id, receipt]) => [id, receipt.choice]),
      ),
    }
  } catch (error) {
    console.error(`Could not read Briefing choices: ${String(error)}`)
    return previous
  }
}

export function savePersonalBriefingAnswer(update: Pick<PersonalUpdate, "id" | "sessionId">, choice: string): boolean {
  return withBriefingChoices(records => {
    const existing = Object.hasOwn(records, update.id) ? records[update.id] : undefined
    if (existing && existing.status !== "cancelled") return existing.choice === choice
    if (readPersonalState().briefingAnswers?.[update.id] !== undefined) return false
    const retained = new Set(listPersonalUpdates().map(entry => entry.id))
    for (const [id, receipt] of Object.entries(records)) if (receipt.status !== "pending" && !retained.has(id)) delete records[id]
    Object.defineProperty(records, update.id, { enumerable: true, configurable: true, writable: true,
      value: { sessionId: update.sessionId, messageId: crypto.randomUUID(), choice, status: "pending" } satisfies BriefingChoice })
    return true
  })
}

function pendingPersonalBriefingChoices(): BriefingChoice[] {
  return Object.values(readBriefingChoices()).filter(receipt => receipt.status === "pending")
}

function claimPersonalBriefingChoice(messageId: string): boolean {
  return withBriefingChoices(records => {
    const receipt = Object.values(records).find(value => value.messageId === messageId)
    if (receipt?.status !== "pending") return false
    if (receipt.ownerPid && receipt.ownerPid !== process.pid) {
      try {
        process.kill(receipt.ownerPid, 0)
        return false
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false
      }
    }
    receipt.ownerPid = process.pid
    return true
  })
}

function releasePersonalBriefingChoice(messageId: string): void {
  withBriefingChoices(records => {
    const receipt = Object.values(records).find(value => value.messageId === messageId)
    if (receipt?.status === "pending" && receipt.ownerPid === process.pid) delete receipt.ownerPid
  })
}

export function settlePersonalBriefingChoice(messageId: string, status: "done" | "cancelled"): void {
  withBriefingChoices(records => {
    const receipt = Object.values(records).find(value => value.messageId === messageId)
    if (receipt?.status === "pending") {
      receipt.status = status
      delete receipt.ownerPid
    }
  })
}

// Replays the same user-message ID after a bridge restart until it is present in the
// transcript. The CLI deduplicates this UUID too; this is not a tool-side-effect receipt.
let dispatchingBriefingChoices = false
export async function dispatchPendingPersonalBriefingChoices(send: (receipt: Readonly<BriefingChoice>) => Promise<void>): Promise<void> {
  if (dispatchingBriefingChoices) return
  dispatchingBriefingChoices = true
  try {
    for (const receipt of pendingPersonalBriefingChoices()) {
      if (!personalBriefingSourceExists(receipt.sessionId)) {
        settlePersonalBriefingChoice(receipt.messageId, "cancelled")
        continue
      }
      let claimed = false
      try {
        const needle = `"uuid":${JSON.stringify(receipt.messageId)}`
        if (await fileContainsText(transcriptPath(personalDir(), receipt.sessionId), needle)) settlePersonalBriefingChoice(receipt.messageId, "done")
        else if (claimPersonalBriefingChoice(receipt.messageId)) {
          claimed = true
          await send(receipt)
        }
      } catch (error) {
        if (claimed) {
          try { releasePersonalBriefingChoice(receipt.messageId) } catch {}
        }
        console.error(`Could not deliver a pending Briefing choice: ${String(error)}`)
      }
    }
  } catch (error) {
    console.error(`Could not read pending Briefing choices: ${String(error)}`)
  } finally {
    dispatchingBriefingChoices = false
  }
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
