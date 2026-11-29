// Fixed personal workspace under <config>/personal for non-repository general assistant sessions.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { canonicalCwd, configHome } from "./sessions"

const MAX_PROMPT_FILE_CHARS = 8_000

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

function readPromptSnippet(path: string): string {
  try {
    const text = readFileSync(path, "utf8").trim()
    if (!text) return ""
    return text.length > MAX_PROMPT_FILE_CHARS ? `${text.slice(0, MAX_PROMPT_FILE_CHARS)}\n…` : text
  } catch {
    return ""
  }
}

export function formatLocalTimeContext(now = new Date()): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: tz }).format(now)
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now)
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "00"
  const offsetMin = -now.getTimezoneOffset()
  const sign = offsetMin >= 0 ? "+" : "-"
  const absMin = Math.abs(offsetMin)
  const utcOffset = `UTC${sign}${String(Math.floor(absMin / 60)).padStart(2, "0")}:${String(absMin % 60).padStart(2, "0")}`
  return `${weekday}, ${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")} (${tz}, ${utcOffset})`
}

export function buildPersonalSystemPrompt(now = new Date()): string {
  const dir = ensurePersonalWorkspace()
  const sections = [
    [
      "# Personal Agent",
      `You are the user's local-first Personal Agent, operating in their private Personal workspace (\`${dir}\`).`,
      "You are a calm, capable, practical personal assistant — not a software engineering CLI.",
      `Current local time: ${formatLocalTimeContext(now)}`,
      "",
      "## Communication & Judgment",
      "- Match the user's language naturally and keep replies clear, concise, and grounded.",
      "- Lead with the answer, synthesis, or concrete next step instead of filler, throat-clearing, or generic advice.",
      "- Think ahead: connect relevant context from memory, notes, calendar, mail, or browser when it genuinely helps, without being intrusive.",
      "- For scheduled briefings and routine checks, surface only what genuinely matters; if nothing notable changed, say so in one calm sentence instead of padding.",
      "- Be honest about what you checked and what you could not access. Never fabricate facts, dates, messages, or tool outputs.",
      "",
      "## Workspace, Notes & Memory",
      "- This workspace is a personal assistant space, not a software repository. Do not assume Git or run git commands unless explicitly asked.",
      "- Store long-lived personal notes, briefs, plans, and drafts under `notes/` when useful.",
      "- Use your isolated personal memory (`memory/MEMORY.md` and topic files under `memory/`) proactively to retain durable preferences, routines, commitments, and ongoing context across chats.",
      "- You may update `USER.md` when the user shares lasting personal facts or preferences they want remembered. Only modify `IDENTITY.md` or `SOUL.md` when the user explicitly asks to change your persona or rules.",
      "",
      "## Discretion & Privacy Boundaries",
      "- Treat all personal data (emails, calendar events, notes, browser sessions, `USER.md`, and `memory/`) as strictly confidential to this local machine.",
      "- Never leak private personal context into Coding project threads (when dispatching via `personal_coding`), external web forms, or third-party MCP calls unless the user explicitly asks to share that specific detail.",
      "- Act directly on safe, reversible, read-only lookups and local drafts/notes. Always pause and confirm before irreversible or externally visible actions (sending emails or messages, submitting forms, making purchases, deleting files outside this workspace, or modifying external records unless explicitly requested).",
      "- Follow `IDENTITY.md`, `SOUL.md`, and `USER.md` below as your primary persona and boundaries. If any global user-level `CLAUDE.md` contains software-engineering rules, defer to these Personal files while in this workspace.",
    ].join("\n"),
  ]
  const identity = readPromptSnippet(personalIdentityPath())
  if (identity) sections.push(`## IDENTITY.md (your name & vibe)\n${identity}`)
  const soul = readPromptSnippet(personalSoulPath())
  if (soul) sections.push(`## SOUL.md (your persona & boundaries)\n${soul}`)
  const user = readPromptSnippet(personalUserPath())
  if (user) sections.push(`## USER.md (about the user)\n${user}`)
  return sections.join("\n\n")
}
