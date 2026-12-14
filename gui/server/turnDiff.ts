// Per-turn diffs come from a disposable git index + object directory. The user's
// real index and object database are never touched: `git add` writes blobs into a
// temp object dir, and the diff reads the repo objects through an alternate.
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join, relative, resolve } from "node:path"
import { createTwoFilesPatch, diffLines } from "diff"
import type { TurnDiff, TurnDiffActionResult, TurnDiffFile } from "../src/agent/protocol"

const MAX_PATCH = 1_000_000
const MAX_FILE_LINES = 5_000
const ENV = process.env

export interface TreeSnapshot {
  tree: string
  objects: string
  repoObjects: string
  temp: string
}

async function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = ENV, accepted = [0]) {
  const proc = Bun.spawn(["git", "--no-optional-locks", "-C", cwd, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...env, GIT_LITERAL_PATHSPECS: "1" },
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (!accepted.includes(code)) throw new Error(stderr.trim() || `git ${args[0]} failed`)
  return stdout
}

/** Capture the working tree under `cwd` as a tree object, or null outside git. */
export async function captureTree(cwd: string, forcePaths?: string[]): Promise<TreeSnapshot | null> {
  const meta = await git(cwd, ["rev-parse", "--is-inside-work-tree", "--path-format=absolute", "--git-path", "objects", "--show-toplevel"]).catch(() => "")
  const metaLines = meta.trim().split("\n")
  if (metaLines.length < 3 || metaLines[0]?.trim() !== "true") return null
  const repo = metaLines[1]!.trim()
  // Snapshot the whole worktree, as patch batches can cover cwds other
  // than the one the turn started in. Paths are narrowed to `cwd` for display.
  const top = metaLines[2]!.trim()

  const [headTreeRaw, statusRaw] = await Promise.all([
    git(top, ["rev-parse", "--verify", "-q", "HEAD^{tree}"]).catch(() => ""),
    git(top, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).catch(() => null),
  ])
  const headTree = headTreeRaw.trim()

  // Collect dirty/untracked paths from status plus any explicitly forced paths inside the repo.
  const dirtyPaths = new Set<string>()
  if (statusRaw !== null) {
    const records = statusRaw.split("\0")
    for (let i = 0; i < records.length; i++) {
      const record = records[i]
      if (!record || record.length < 4) continue
      const status = record.slice(0, 2)
      const path = record.slice(3)
      if (path) dirtyPaths.add(path)
      if ((status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") && records[i + 1]) {
        dirtyPaths.add(records[++i]!)
      }
    }
  }
  if (forcePaths?.length) {
    // git reports the resolved toplevel; resolve cwd too so a symlinked cwd (/var → /private/var) still maps inside it.
    const realCwd = await realpath(cwd).catch(() => cwd)
    for (const p of forcePaths) {
      const rel = relative(top, join(realCwd, relative(cwd, resolve(cwd, p))))
      if (rel && !rel.startsWith("..") && rel !== ".") dirtyPaths.add(rel)
    }
  }

  // Fast path: clean working tree with a HEAD commit needs no temp index or blob hashing.
  if (headTree && statusRaw !== null && dirtyPaths.size === 0) {
    return { tree: headTree, objects: repo, repoObjects: repo, temp: "" }
  }

  const temp = await mkdtemp(join(tmpdir(), "noa-turn-"))
  const index = join(temp, "index")
  const objects = join(temp, "objects")
  await mkdir(objects)
  const env = {
    ...ENV,
    GIT_INDEX_FILE: index,
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: repo,
  }
  try {
    if (headTree && statusRaw !== null && dirtyPaths.size > 0 && dirtyPaths.size <= 200) {
      // Seed the temp index from HEAD so clean tracked files aren't re-hashed, then
      // explicitly hash/remove only dirty, untracked, and force-checked paths.
      try {
        await git(top, ["read-tree", headTree], env)
        await git(top, ["add", "-A", "--", ...dirtyPaths], env)
      } catch {
        // An ignored or since-deleted forced path fails the scoped add; hash everything instead.
        await rm(index, { force: true })
        await git(top, ["add", "-A"], env)
      }
    } else {
      // Unborn HEAD or large dirty set: start from an empty index so every snapshot
      // hashes the actual worktree contents.
      await git(top, ["add", "-A"], env)
    }
    const tree = (await git(top, ["write-tree"], env)).trim()
    if (!tree) throw new Error("git write-tree returned nothing")
    return { tree, objects, repoObjects: repo, temp }
  } catch {
    await rm(temp, { recursive: true, force: true })
    return null
  }
}

function parseNumstat(raw: string, display: (path: string) => string): TurnDiffFile[] {
  const files: TurnDiffFile[] = []
  const deleted = new Set<string>()
  const records = raw.split("\0")
  let i = 0
  // With --no-renames, each raw record has exactly one NUL-delimited path.
  while (records[i]?.startsWith(":")) {
    const header = records[i++]!
    const path = records[i++]!
    if (header.endsWith(" D")) deleted.add(path)
  }
  for (; i < records.length; i++) {
    const record = records[i]!
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(record)
    if (!match) continue
    const binary = match[1] === "-"
    const additions = binary ? 0 : Number(match[1])
    const deletions = binary ? 0 : Number(match[2])
    const patchPath = match[3]!
    const filePath = display(patchPath)
    files.push({
      path: filePath,
      patchPath: patchPath === filePath ? undefined : patchPath,
      additions,
      deletions,
      binary: binary || undefined,
      ...(deleted.has(patchPath) && { deleted: true }),
      tooLarge: !binary && additions + deletions > MAX_FILE_LINES ? true : undefined,
    })
  }
  // Keep git's patch order; undo maps patch sections back to these paths.
  return files
}

export interface ChangeCollector {
  // Absolute path -> content before the first edit this turn. null means the
  // file did not exist, which is how tool results report a create.
  files: Map<string, string | null>
}

export function createChangeCollector(): ChangeCollector {
  return { files: new Map() }
}

/**
 * Remember the pre-edit content carried by Edit/Write/MultiEdit tool results.
 * This is the non-git fallback: the CLI's full tool output includes the
 * original file and the structured patch, so no snapshots are needed.
 */
export function trackToolResult(collector: ChangeCollector, result: unknown): boolean {
  if (!result || typeof result !== "object") return false
  const output = result as { type?: unknown; filePath?: unknown; originalFile?: unknown }
  if (typeof output.filePath !== "string") return false
  if (output.type !== "create" && output.type !== "update" && output.type !== "delete") return false
  if (collector.files.has(output.filePath)) return true
  if (output.type === "create") {
    collector.files.set(output.filePath, null)
    return true
  }
  if (typeof output.originalFile !== "string") return false
  collector.files.set(output.filePath, output.originalFile)
  return true
}

function binary(text: string) {
  return text.includes("\0")
}

/** Build a display diff from the tool results collected during a turn. */
export async function collectDiff(cwd: string, collector: ChangeCollector): Promise<TurnDiff | null> {
  const files: TurnDiffFile[] = []
  const patches: string[] = []
  let additions = 0
  let deletions = 0
  const entries = [...collector.files.entries()].sort(([a], [b]) => a.localeCompare(b))
  for (const [path, original] of entries) {
    const current = await readFile(path, "utf8").catch(() => null)
    if (current === original) continue
    const display = relative(cwd, path).split("\\").join("/")
    if ((original && binary(original)) || (current && binary(current))) {
      files.push({ path: display, additions: 0, deletions: 0, binary: true, ...(current === null && { deleted: true }) })
      continue
    }
    const changes = diffLines(original ?? "", current ?? "")
    const added = changes.reduce((sum, part) => sum + (part.added ? part.count ?? 0 : 0), 0)
    const removed = changes.reduce((sum, part) => sum + (part.removed ? part.count ?? 0 : 0), 0)
    additions += added
    deletions += removed
    files.push({
      path: display,
      additions: added,
      deletions: removed,
      ...(current === null && { deleted: true }),
      tooLarge: added + removed > MAX_FILE_LINES ? true : undefined,
    })
    if (added + removed <= MAX_FILE_LINES)
      patches.push(createTwoFilesPatch(display, display, original ?? "", current ?? "", "", "", { context: 3 }))
  }
  if (files.length === 0) return null
  const patch = patches.join("")
  if (!patch) return { files, additions, deletions, truncated: true }
  if (patch.length > MAX_PATCH) return { files, additions, deletions, truncated: true }
  return { files, additions, deletions, patch }
}

export function mergeTurnDiffs(primary: TurnDiff | null, fallback: TurnDiff): TurnDiff {
  const external = fallback.files.filter((file) => file.path.startsWith("../"))
  if (external.length === 0) return primary ?? fallback
  if (!primary) return { ...fallback, undoable: false }
  const existing = new Set(primary.files.map((file) => file.path))
  const extra = external.filter((file) => !existing.has(file.path))
  if (extra.length === 0) return primary
  return {
    files: [...primary.files, ...extra],
    additions: primary.additions + extra.reduce((sum, file) => sum + file.additions, 0),
    deletions: primary.deletions + extra.reduce((sum, file) => sum + file.deletions, 0),
    patch: [primary.patch, fallback.patch].filter(Boolean).join("\n") || undefined,
    truncated: primary.truncated || fallback.truncated,
    undoable: false,
  }
}

/** Diff two captured trees, optionally limited to `paths` (relative to `cwd`). Paths are reported relative to `cwd`. */
export async function diffTrees(cwd: string, before: TreeSnapshot, after: TreeSnapshot, maxPatch = MAX_PATCH, paths?: string[]): Promise<TurnDiff | null> {
  if (before.tree === after.tree) return null
  // diff-tree paths are repo-relative; report them relative to cwd. Using
  // --show-prefix avoids symlinked temp paths breaking relative().
  const root = (await git(cwd, ["rev-parse", "--show-prefix"]).catch(() => "")).trim()
  const depth = root.split("/").filter(Boolean).length
  // A pathspec that climbs above the repository root makes diff-tree fail;
  // files outside the repository are left to the tool-result fallback.
  const inside = paths?.filter((path) => path.split("/").findIndex((part) => part !== "..") <= depth)
  if (inside?.length === 0) return null
  const pathspec = inside ? ["--", ...inside] : []
  const env = {
    ...ENV,
    GIT_OBJECT_DIRECTORY: after.objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: [before.objects, after.objects, before.repoObjects].join(delimiter),
  }
  const [numstat, patch] = await Promise.all([
    git(cwd, ["diff-tree", "--no-commit-id", "-r", "--raw", "--numstat", "-z", "--no-renames", before.tree, after.tree, ...pathspec], env),
    git(cwd, ["diff-tree", "--no-commit-id", "-r", "-p", "--binary", "--no-renames", before.tree, after.tree, ...pathspec], env),
  ])
  const display = (path: string) =>
    root && path.startsWith(root) ? path.slice(root.length) : `${"../".repeat(depth)}${path}`
  const files = parseNumstat(numstat, display)
  if (files.length === 0) return null
  const additions = files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0)
  if (patch.length > maxPatch) return { files, additions, deletions, truncated: true }
  return { files, additions, deletions, patch }
}

async function applyFile(root: string, patch: string, reverse: boolean, check = false) {
  const proc = Bun.spawn(
    ["git", "--no-optional-locks", "-C", root, "apply", "--binary", ...(check ? ["--check"] : []), ...(reverse ? ["--reverse"] : []), "--whitespace=nowarn", "-"],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  )
  proc.stdin.write(patch)
  proc.stdin.flush()
  proc.stdin.end()
  const stderr = await new Response(proc.stderr).text()
  const code = await proc.exited
  return { ok: code === 0, stderr: stderr.trim() }
}

/** Undo (reverse) or reapply a turn's patch file by file, for patch actions. */
export async function applyTurnDiff(cwd: string, patch: string | undefined, reverse: boolean, paths: string[]): Promise<TurnDiffActionResult> {
  const inside = await git(cwd, ["rev-parse", "--is-inside-work-tree"]).catch(() => "")
  if (inside.trim() !== "true")
    return { ok: false, errorCode: "not-git-repo", appliedPaths: [], skippedPaths: [], conflictedPaths: [] }
  if (!patch || !patch.trim())
    return { ok: false, errorCode: "no-patch", appliedPaths: [], skippedPaths: [], conflictedPaths: [] }
  const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim()
  // Check and apply the complete batch atomically.
  const check = await applyFile(root, patch, reverse, true)
  if (!check.ok) return {
    ok: false, errorCode: "apply-failed", error: check.stderr,
    appliedPaths: [], skippedPaths: [],
    conflictedPaths: /conflict|does not apply|patch failed/i.test(check.stderr) ? paths : [],
  }
  const result = await applyFile(root, patch, reverse)
  return {
    ok: result.ok, errorCode: result.ok ? undefined : "apply-failed", error: result.stderr || undefined,
    appliedPaths: result.ok ? paths : [], skippedPaths: result.ok ? [] : paths, conflictedPaths: [],
  }
}

/**
 * Split a full diff into the capped client view and the uncapped patch kept in
 * the sidecar for Undo; patch actions need the full unified diff.
 */
export function diffForView(diff: TurnDiff): { diff: TurnDiff; fullPatch?: string } {
  if (diff.patch && diff.patch.length > MAX_PATCH)
    return { diff: { ...diff, patch: undefined, truncated: true }, fullPatch: diff.patch }
  return { diff }
}

export async function disposeSnapshot(snapshot: TreeSnapshot | null | undefined) {
  if (snapshot?.temp) await rm(snapshot.temp, { recursive: true, force: true }).catch(() => undefined)
}

/** Size of a transcript before a turn, used to find the turn's user message later. */
export async function fileSize(path: string) {
  return stat(path).then((info) => info.size, () => 0)
}
