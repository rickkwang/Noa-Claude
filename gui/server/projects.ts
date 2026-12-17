// Project folders shown in the sidebar, kept in <config>/gui-projects.json.
// The first run seeds the list from the working directories recorded in existing transcripts.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs"
import { writeFileAtomic } from "./safeWrite"
import { basename, isAbsolute, join, resolve, sep } from "node:path"
import { canonicalCwd, configHome } from "./sessions"
import { personalDir, personalProjectInfo } from "./personal"

export interface ProjectInfo {
  canonicalPath?: string
  path: string
  name: string
  sources: string[]
  missing: boolean
  kind?: "personal" | "project"
}

interface ProjectRecord {
  path: string
  name?: string
  sources?: string[]
}

function storePath(): string {
  return join(configHome(), "gui-projects.json")
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

const TEMP_DIR = /^\/(private\/)?(tmp|var\/folders)(\/|$)|\/scratchpad(\/|$)/

function readHeadText(filePath: string, maxBytes = 16_384): string {
  const fd = openSync(filePath, "r")
  try {
    const buf = Buffer.allocUnsafe(maxBytes)
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0)
    return buf.subarray(0, bytesRead).toString("utf8")
  } finally {
    closeSync(fd)
  }
}

// Each transcript directory holds the cwd of its sessions in its user entries.
function transcriptCwds(): string[] {
  const root = join(configHome(), "projects")
  if (!existsSync(root)) return []
  const found = new Set<string>()
  for (const dir of readdirSync(root)) {
    const sub = join(root, dir)
    for (const file of readdirSync(sub).filter((f) => f.endsWith(".jsonl"))) {
      let head = ""
      try { head = readHeadText(join(sub, file)) } catch { continue }
      for (const line of head.split("\n")) {
        if (!line.includes('"cwd"')) continue
        try {
          const cwd = JSON.parse(line).cwd
          // Scratch directories (tests, /tmp runs) are not projects worth seeding.
          if (typeof cwd === "string" && !TEMP_DIR.test(cwd)) {
            found.add(cwd)
            break
          }
        } catch {
          // Partial line from a live transcript; try the next one.
        }
      }
    }
  }
  return [...found]
}

function readRecord(value: unknown): ProjectRecord | null {
  if (typeof value === "string") return { path: value }
  if (typeof value !== "object" || value === null || !("path" in value) || typeof value.path !== "string") return null
  if (!isAbsolute(value.path)) return null
  const sources = "sources" in value && Array.isArray(value.sources)
    ? value.sources.filter((source): source is string => typeof source === "string" && isAbsolute(source)).map((source) => resolve(source))
    : undefined
  return {
    path: value.path,
    name: "name" in value && typeof value.name === "string" ? value.name.trim() || undefined : undefined,
    sources,
  }
}

let storeCache: { path: string; mtimeMs: number; size: number; records: ProjectRecord[] } | null = null

function readStore(defaultCwd: string): ProjectRecord[] {
  const path = storePath()
  const stat = statSync(path, { throwIfNoEntry: false })
  if (stat && storeCache && storeCache.path === path && storeCache.mtimeMs === stat.mtimeMs && storeCache.size === stat.size) {
    return storeCache.records
  }
  if (stat) {
    try {
      const projects = JSON.parse(readFileSync(path, "utf8")).projects
      if (Array.isArray(projects)) {
        const records = projects.flatMap((project) => {
          const record = readRecord(project)
          return record ? [record] : []
        })
        storeCache = { path, mtimeMs: stat.mtimeMs, size: stat.size, records }
        return records
      }
    } catch {
      // Unreadable store: fall through and reseed rather than hide every project.
    }
  }
  const seeded = [...new Set([defaultCwd, ...transcriptCwds()])].filter(isDirectory).map((path) => ({ path }))
  writeStore(seeded)
  return seeded
}

function writeStore(projects: ProjectRecord[]) {
  mkdirSync(configHome(), { recursive: true })
  const path = storePath()
  writeFileAtomic(path, JSON.stringify({ projects }, null, 2))
  const stat = statSync(path, { throwIfNoEntry: false })
  storeCache = stat ? { path, mtimeMs: stat.mtimeMs, size: stat.size, records: projects } : null
}

function sourcesFor(project: ProjectRecord): string[] {
  return [...new Set([project.path, ...(project.sources ?? [])])]
}

export function isPathInListedProject(defaultCwd: string, cwd: string): boolean {
  const personal = personalDir()
  if (cwd === personal || cwd.startsWith(personal + sep)) return true
  for (const project of readStore(defaultCwd)) {
    if (cwd === project.path || cwd.startsWith(project.path + sep)) return true
    if (project.sources) {
      for (const source of project.sources) {
        if (cwd === source || cwd.startsWith(source + sep)) return true
      }
    }
  }
  return false
}

export function listProjects(defaultCwd: string): ProjectInfo[] {
  const personal = personalProjectInfo()
  const regular = readStore(defaultCwd)
    .filter((project) => resolve(project.path) !== personal.path)
    .map((project) => ({
      path: project.path,
      canonicalPath: canonicalCwd(project.path),
      name: project.name ?? basename(project.path),
      sources: sourcesFor(project),
      missing: !isDirectory(project.path),
      kind: "project" as const,
    }))
  return [personal, ...regular]
}

// Returns an error message, or null when the project was added (or was already listed).
export function addProject(defaultCwd: string, raw: string, rawName?: string, rawSources?: string[]): string | null {
  if (!isAbsolute(raw)) return "Enter an absolute path."
  const path = resolve(raw)
  if (path === personalDir()) return null
  if (!isDirectory(path)) return "That folder does not exist."
  const sources = rawSources === undefined
    ? undefined
    : [...new Set([path, ...rawSources].map((source) => {
        if (!isAbsolute(source)) throw new Error("Use absolute paths for every source folder.")
        return resolve(source)
      }))]
  if (sources?.some((source) => !isDirectory(source))) return "Every source folder must exist."
  const name = rawName?.trim()
  if (name && name.length > 120) return "Use a project name up to 120 characters."
  const projects = readStore(defaultCwd)
  const existing = projects.find((project) => project.path === path)
  if (!existing) {
    const canonical = canonicalCwd(path)
    const alias = projects.find(project => canonicalCwd(project.path) === canonical)
    if (alias) return `This folder is already listed as ${alias.name ?? alias.path}.`
  }
  if (existing) {
    const updated = {
      ...existing,
      ...(rawName !== undefined ? { name: name || undefined } : {}),
      ...(sources ? { sources: sources.length > 1 ? sources : undefined } : {}),
    }
    if (updated.name !== existing.name || updated.sources?.join("\0") !== existing.sources?.join("\0"))
      writeStore(projects.map((project) => project.path === path ? updated : project))
  } else writeStore([...projects, { path, name: name || undefined, sources: sources && sources.length > 1 ? sources : undefined }])
  return null
}

export function removeProject(defaultCwd: string, path: string) {
  if (resolve(path) === personalDir()) return
  writeStore(readStore(defaultCwd).filter((project) => project.path !== path))
}

// Extra roots become CLI --add-dir arguments; only directories that actually
// contain the active workspace are considered.
export function projectAdditionalDirectories(defaultCwd: string, cwd: string): string[] {
  const contains = (source: string) => cwd === source || cwd.startsWith(source + sep)
  const matches = readStore(defaultCwd)
    .filter((candidate) => sourcesFor(candidate).some(contains))
  const matchedSourceLength = (project: ProjectRecord) =>
    Math.max(...sourcesFor(project).filter(contains).map((source) => source.length))
  const project = matches.sort((a, b) =>
    matchedSourceLength(b) - matchedSourceLength(a)
  )[0]
  if (!project) return []
  return sourcesFor(project).filter((source) => cwd !== source && !cwd.startsWith(source + sep))
}
