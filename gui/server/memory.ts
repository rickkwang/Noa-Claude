// The files the agent profile edits: the user's global instructions, the project's memory index and the files beside it.
import { createHash, randomUUID } from "node:crypto"
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path"
import { sanitizePath } from "../../src/utils/sessionStoragePortable"
import { canonicalCwd, configHome } from "./sessions"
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

function save(path: string, content: string, revision: string) {
  const current = read(path)
  if (current.revision !== revision) throw new Error("The file changed on disk. Your draft was kept; discard it to see the new version.")
  if (!Buffer.from(current.bytes.toString("utf8")).equals(current.bytes)) throw new Error("Only UTF-8 text files can be saved here.")
  if (Buffer.byteLength(content) > MAX_BYTES) throw new Error("The content is too large to save here.")
  if (!current.info) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    return
  }
  // Written beside the real file and renamed over it, so a symlinked file stays a link.
  const target = realpathSync(path)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, content, { flag: "wx" })
    chmodSync(temporary, current.info.mode)
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/**
 * `/api/memory`: GET reads the two standing files, or with `file` one the memory index links to.
 * POST saves one file if it has not changed since it was read.
 */
export async function memoryRequest(request: Request, cwd: string): Promise<Response> {
  try {
    const files = await paths(cwd)
    const folder = dirname(files.memory)
    if (request.method === "POST") {
      const { key, name, content, revision } = await request.json()
      if (!Object.hasOwn(files, key) || (name !== undefined && (key !== "memory" || typeof name !== "string")) || typeof content !== "string" || typeof revision !== "string")
        throw new Error("Invalid save request")
      const path = name === undefined ? files[key]! : topic(folder, name)
      save(path, content, revision)
      return Response.json(view(key, path, name))
    }
    const name = new URL(request.url).searchParams.get("file")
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
