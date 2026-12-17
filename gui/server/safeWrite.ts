// Crash-safe writes for the bridge's own state files and for user files it edits.
import { appendFileSync, chmodSync, closeSync, fsyncSync, openSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { jsonlAppendPrefix } from "../../src/utils/jsonlTail"

/**
 * Replaces a file in one step: a crash or a full disk leaves the old content or the new, never a truncated file.
 * A symlink stays a link. Without `mode` an existing file keeps its permissions and a new one gets the umask default.
 */
export function writeFileAtomic(path: string, content: string, mode?: number): void {
  let target = path
  try { target = realpathSync(path) } catch { /* Not created yet. */ }
  replace(target, content, mode ?? statSync(target, { throwIfNoEntry: false })?.mode)
}

/** Like writeFileAtomic for a document the user owns: on macOS it also keeps the creation date and Finder tags. */
export function replaceUserFile(path: string, content: string): void {
  const target = realpathSync(path)
  const { mode, birthtime } = statSync(target)
  replace(target, content, mode, process.platform !== "darwin" ? undefined : (temporary) => {
    // Bun's copy drops extended attributes; cp -p carries them over.
    const copy = Bun.spawnSync(["/bin/cp", "-p", target, temporary], { stdout: "ignore", stderr: "pipe" })
    if (!copy.success) throw new Error(`Could not prepare ${target}: ${copy.stderr.toString().trim()}`)
    chmodSync(temporary, 0o600)
    // An earlier modification time moves the creation date back with it; the write that follows updates the former.
    utimesSync(temporary, birthtime, birthtime)
  })
}

function replace(target: string, content: string, mode: number | undefined, prepare?: (temporary: string) => void): void {
  const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    prepare?.(temporary)
    const fd = openSync(temporary, prepare ? "w" : "wx", mode ?? 0o666)
    try {
      writeFileSync(fd, content)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    if (mode !== undefined) chmodSync(temporary, mode & 0o7777)
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/** Appends one JSONL record, first ending a record that a crash left unterminated. */
export function appendJsonLine(path: string, record: unknown, mode?: number): void {
  appendFileSync(path, `${jsonlAppendPrefix(path)}${JSON.stringify(record)}\n`, { mode })
}
