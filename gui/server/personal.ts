// Fixed personal workspace under <config>/personal for non-repository general assistant sessions.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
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

export function personalMainSessionId(): string {
  ensurePersonalWorkspace()
  const file = personalStatePath()
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { mainSessionId?: unknown }
      if (typeof parsed?.mainSessionId === "string" && UUID_RE.test(parsed.mainSessionId)) {
        return parsed.mainSessionId
      }
    } catch {
      // Malformed state file: regenerate a fresh main session id below.
    }
  }
  const id = crypto.randomUUID()
  writeFileSync(file, JSON.stringify({ mainSessionId: id }, null, 2) + "\n")
  return id
}

export function resetPersonalMainSession(): string {
  ensurePersonalWorkspace()
  const id = crypto.randomUUID()
  writeFileSync(personalStatePath(), JSON.stringify({ mainSessionId: id }, null, 2) + "\n")
  return id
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
  outcome: "auto" | "approved" | "denied" | "sent"
}

const ACTIVITY_KEEP = 500
const DETAIL_KEYS = ["name", "title", "command", "file_path", "to", "subject", "url", "site", "username", "project", "thread", "destination", "list", "path", "action", "content", "message", "body", "text"]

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
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean)
    if (lines.length > ACTIVITY_KEEP * 2) writeFileSync(file, `${lines.slice(-ACTIVITY_KEEP).join("\n")}\n`, { mode: 0o600 })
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
