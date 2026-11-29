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

export function buildPersonalSystemPrompt(): string {
  ensurePersonalWorkspace()
  const sections = [
    [
      "You are operating in the user's Personal workspace — a general-purpose local personal assistant space, not a software repository.",
      "- Do not assume the working directory is a Git repository, and do not run git commands unless the user explicitly asks.",
      "- Store long-lived personal notes, summaries, and drafts under `notes/` in this workspace when helpful.",
      "- Use your isolated personal auto-memory (`memory/MEMORY.md` and topic files under `memory/`) proactively to remember preferences, routines, goals, and recurring context across conversations.",
      "- You may update `USER.md` when the user shares lasting personal facts or preferences they want remembered, and only modify `SOUL.md` when the user explicitly asks to change your personality or rules.",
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
