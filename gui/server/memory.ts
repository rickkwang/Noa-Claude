// The files the agent profile edits: the user's global instructions, the project's memory index and the files beside it.
import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path"
import { sanitizePath } from "../../src/utils/sessionStoragePortable"
import { acquireSettingsLock } from "../../src/utils/settings/settingsLock"
import { canonicalCwd, configHome } from "./sessions"
import { writeFileAtomic } from "./safeWrite"
import { ensurePersonalWorkspace, isPersonalCwd, personalIdentityPath, personalMemoryDir, personalSoulPath, personalUserPath } from "./personal"

const MAX_BYTES = 1_000_000
const SRC = resolve(import.meta.dir, "../../src/utils")

// A memory folder the CLI accepts: absolute (or under `~/` when `tilde`), never the home folder, its parent or the root.
function validDir(dir: string, tilde: boolean): string | undefined {
  const rest = tilde && dir.startsWith("~/") ? normalize(dir.slice(2) || ".") : undefined
  if (rest === "." || rest === "..") return
  const path = normalize(rest === undefined ? dir : join(homedir(), dir.slice(2))).replace(/\/+$/, "")
  if (isAbsolute(path) && path.length >= 3 && !path.startsWith("//") && !path.includes("\0")) return path
}

const MANAGED_DIR = process.platform === "darwin" ? "/Library/Application Support/ClaudeCode" : process.platform === "win32" ? "C:\\Program Files\\ClaudeCode" : "/etc/claude-code"

// `autoMemoryDirectory` from settings files read in order; a later file overrides an earlier one.
function settingIn(files: string[]): string | undefined {
  let dir: string | undefined
  for (const file of files) {
    try {
      const value = JSON.parse(readFileSync(file, "utf8")).autoMemoryDirectory
      if (typeof value === "string") dir = value
    } catch { /* A missing or unreadable file sets nothing. */ }
  }
  return dir
}

// The managed settings file, then its drop-ins in name order.
function managedFiles(): string[] {
  const dropIns = join(MANAGED_DIR, "managed-settings.d")
  let names: string[] = []
  try { names = readdirSync(dropIns).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort() } catch { /* No drop-ins. */ }
  return [join(MANAGED_DIR, "managed-settings.json"), ...names.map((name) => join(dropIns, name))]
}

// Where the CLI keeps a project's memory, resolved in the CLI's order: the host's override, then the first of
// managed, project-local and user settings that sets `autoMemoryDirectory` (a value the CLI rejects means the
// default), then the default folder.
async function memoryDir(cwd: string): Promise<string> {
  const override = process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE && validDir(process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE, false)
  if (override) return override
  const setting = [managedFiles(), [join(cwd, ".noa", "settings.local.json")], [join(configHome(), "settings.json")]].map(settingIn).find((dir) => dir !== undefined)
  const configured = setting !== undefined && validDir(setting, true)
  if (configured) return configured
  const project = canonicalCwd(cwd)
  // Loaded by path, as in stats.ts, so the GUI typecheck does not pull in the CLI's mostly unchecked sources.
  const { findCanonicalGitRoot } = await import(`${SRC}/git`) as { findCanonicalGitRoot: (path: string) => string | null }
  // Worktrees of one repository share its memory.
  return join(process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR || configHome(), "projects", sanitizePath(findCanonicalGitRoot(project) ?? project), "memory")
}

const paths = async (cwd: string): Promise<{ memory: string } & Record<string, string>> => {
  if (isPersonalCwd(cwd)) {
    ensurePersonalWorkspace()
    return {
      identity: personalIdentityPath(),
      soul: personalSoulPath(),
      user: personalUserPath(),
      memory: join(personalMemoryDir(), "MEMORY.md"),
    }
  }
  return {
    instructions: join(configHome(), "CLAUDE.md"),
    memory: join(await memoryDir(cwd), "MEMORY.md"),
  }
}

function listTopicEntries(dir: string): { name: string; modifiedAt: number }[] {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".md") && name !== "MEMORY.md" && !name.startsWith("."))
      .map((name) => {
        const info = statSync(join(dir, name), { throwIfNoEntry: false })
        return info?.isFile() ? { name, modifiedAt: info.mtimeMs } : null
      })
      .filter((entry): entry is { name: string; modifiedAt: number } => entry !== null)
      .sort((a, b) => b.modifiedAt - a.modifiedAt)
  } catch {
    return []
  }
}

const shorten = (path: string) => path.startsWith(homedir() + "/") ? `~${path.slice(homedir().length)}` : path

function read(path: string) {
  const info = statSync(path, { throwIfNoEntry: false })
  const bytes = info ? readFileSync(path) : Buffer.alloc(0)
  if (bytes.length > MAX_BYTES) throw new Error(`${shorten(path)} is too large to edit here.`)
  // An empty revision stands for a file that does not exist yet.
  return { info, bytes, revision: info ? createHash("sha256").update(bytes).digest("hex") : "" }
}

// A file the memory index links to: it must already exist, inside the memory folder.
function topic(dir: string, name: string): string {
  const path = resolve(dir, name)
  const inside = (file: string, folder: string) => file.startsWith(folder + sep)
  if (!name.endsWith(".md") || !inside(path, resolve(dir)) || !existsSync(path) || !inside(realpathSync(path), realpathSync(dir)))
    throw new Error(`${name} is not a file in this project’s memory.`)
  return path
}

function view(key: string, path: string, name?: string) {
  const { info, bytes, revision } = read(path)
  const linked = info && lstatSync(path).isSymbolicLink()
  return { key, name, path: shorten(path), target: linked ? shorten(realpathSync(path)) : undefined, content: bytes.toString("utf8"), revision, modifiedAt: info?.mtimeMs ?? null }
}

function withMemoryLock<T>(folder: string, operation: () => T): T {
  mkdirSync(dirname(folder), { recursive: true })
  const release = acquireSettingsLock(folder)
  try { return operation() } finally { release() }
}

function save(path: string, content: string, revision: string, lockFolder?: string) {
  const write = () => {
    const current = read(path)
    if (current.revision !== revision) throw new Error("The file changed on disk. Your draft was kept; discard it to see the new version.")
    if (!Buffer.from(current.bytes.toString("utf8")).equals(current.bytes)) throw new Error("Only UTF-8 text files can be saved here.")
    if (Buffer.byteLength(content) > MAX_BYTES) throw new Error("The content is too large to save here.")
    if (!current.info) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content, { flag: "wx" })
      return
    }
    writeFileAtomic(path, content)
  }
  return lockFolder ? withMemoryLock(lockFolder, write) : write()
}

// Lines that contain the query in the memory index and its notes, case-insensitively.
function search(folder: string, query: string) {
  const needle = query.toLowerCase()
  return ["MEMORY.md", ...listTopicEntries(folder).map((entry) => entry.name)].flatMap((name) => {
    const path = join(folder, name)
    if (!existsSync(path)) return []
    const matches = read(path).bytes.toString("utf8").split("\n").map((line) => line.trim()).filter((line) => line.toLowerCase().includes(needle))
    return matches.length ? [{ name: name === "MEMORY.md" ? undefined : name, matches: matches.slice(0, 3).map((line) => line.slice(0, 200)) }] : []
  })
}

// Deletes a note and the index lines that link to it.
function forget(folder: string, name: string) {
  withMemoryLock(folder, () => {
    if (resolve(folder, name) === resolve(folder, "MEMORY.md")) throw new Error("The memory index cannot be forgotten. Reset memory instead.")
    rmSync(topic(folder, name))
    const index = join(folder, "MEMORY.md")
    if (!existsSync(index)) return
    const current = read(index)
    const kept = current.bytes.toString("utf8").split("\n").filter((line) => !line.includes(`](${name})`)).join("\n")
    if (kept !== current.bytes.toString("utf8")) writeFileAtomic(index, kept)
  })
}

// Empties the memory folder: notes and hidden files such as .DS_Store. Anything else is refused, so a link or folder
// placed there is never followed.
function reset(folder: string) {
  withMemoryLock(folder, () => {
    const entries = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : []
    const unsafe = entries.find((entry) => !entry.isFile() || !(entry.name.endsWith(".md") || entry.name.startsWith(".")))
    if (unsafe) throw new Error(`Memory was not reset: ${unsafe.name} is not a memory note. Move or delete it first.`)
    for (const entry of entries) rmSync(join(folder, entry.name))
  })
}

/**
 * `/api/memory`: GET reads the two standing files, with `file` one the memory index links to, or with `q` searches them.
 * POST saves one file if it has not changed since it was read, or with `action: "reset"` empties Personal memory.
 * DELETE with `file` forgets one note.
 */
export async function memoryRequest(request: Request, cwd: string): Promise<Response> {
  try {
    const files = await paths(cwd)
    const folder = dirname(files.memory)
    const params = new URL(request.url).searchParams
    if (request.method === "DELETE") {
      forget(folder, params.get("file") ?? "")
      return Response.json({ ok: true })
    }
    if (request.method === "POST") {
      const body = await request.json()
      if (body.action === "reset") {
        if (!isPersonalCwd(cwd)) throw new Error("Only Personal memory can be reset here.")
        reset(folder)
        return Response.json({ ok: true })
      }
      const { key, name, content, revision } = body
      if (!Object.hasOwn(files, key) || (name !== undefined && (key !== "memory" || typeof name !== "string")) || typeof content !== "string" || typeof revision !== "string")
        throw new Error("Invalid save request")
      const path = name === undefined ? files[key]! : topic(folder, name)
      save(path, content, revision, key === "memory" ? folder : undefined)
      return Response.json(view(key, path, name))
    }
    const q = params.get("q")?.trim()
    if (q) return Response.json(search(folder, q))
    const name = params.get("file")
    if (name !== null) return Response.json(view("memory", topic(folder, name), name))
    const topics = listTopicEntries(folder)
    return Response.json(Object.entries(files).map(([key, path]) => ({
      ...view(key, path),
      ...(key === "memory" ? { topics } : {}),
    })))
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 400 })
  }
}
