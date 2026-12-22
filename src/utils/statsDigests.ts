import { randomBytes } from 'crypto'
import { rename, readFile, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { logForDebugging } from './debug.js'
import { getClaudeConfigHomeDir } from './envUtils.js'
import { errorMessage } from './errors.js'

/**
 * Bump when the meaning of any digest field changes, so digests written by an
 * older formula are recomputed from the transcripts.
 */
const DIGESTS_VERSION = 1
const DIGESTS_FILENAME = 'stats-digests.json'
// Ranges reach back 30 days; older transcripts are covered by the stats cache.
const KEEP_MS = 32 * 24 * 60 * 60 * 1000
// A running session changes its transcript constantly, so saves are spaced out.
const SAVE_INTERVAL_MS = 5 * 60 * 1000

/** Usage of one API response: id ('' if absent), model, input, output, cache read, cache write. */
export type ResponseUsage = [string, string, number, number, number, number]

/**
 * What the stats need from one transcript. Holds counts, ids and model names,
 * never message content. Dates stay raw so they are bucketed in the timezone
 * of the reader.
 */
export type SessionDigest = {
  speculationMs: number
  shotCount: number | null
  /** Null when the transcript has no usable main messages. */
  session: {
    first: string
    last: string
    messageCount: number
    toolCallCount: number
    responses: ResponseUsage[]
  } | null
}

type StoredDigest = { size: number; mtimeMs: number; digest: SessionDigest }
type FileState = { size: number; mtimeMs: number }

let digests = new Map<string, StoredDigest>()
const inFlight = new Map<string, Promise<SessionDigest>>()
let loaded: { path: string; done: Promise<void> } | undefined
let unsaved = false
let savedAt = 0

function digestsPath(): string {
  return join(getClaudeConfigHomeDir(), DIGESTS_FILENAME)
}

/** Reads the digests saved by an earlier process, once per config directory. */
export function loadSessionDigests(): Promise<void> {
  const path = digestsPath()
  if (loaded?.path !== path) {
    digests = new Map()
    unsaved = false
    savedAt = 0
    loaded = { path, done: readDigests(path) }
  }
  return loaded.done
}

async function readDigests(path: string): Promise<void> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf-8')) as {
      version?: number
      files?: Record<string, StoredDigest>
    }
    if (parsed.version !== DIGESTS_VERSION || !parsed.files) return
    digests = new Map(
      Object.entries(parsed.files).filter(([, stored]) => isStored(stored)),
    )
  } catch (error) {
    logForDebugging(`No stats digests loaded: ${errorMessage(error)}`)
  }
}

/** A damaged entry is dropped, so its transcript is read again. */
function isStored(stored: StoredDigest | null): boolean {
  const session = stored?.digest?.session
  return session === null || Array.isArray(session?.responses)
}

export function cachedSessionDigest(
  file: string,
  { size, mtimeMs }: FileState,
): SessionDigest | undefined {
  const stored = digests.get(file)
  return stored?.size === size && stored.mtimeMs === mtimeMs
    ? stored.digest
    : undefined
}

/**
 * Computes and remembers a digest. `state` must be read before the transcript
 * is, so a write in between leaves a mismatch and the next call recomputes.
 * Concurrent calls for the same content share one computation.
 */
export function computeSessionDigest(
  file: string,
  { size, mtimeMs }: FileState,
  compute: () => Promise<SessionDigest>,
): Promise<SessionDigest> {
  const key = `${size}:${mtimeMs}:${file}`
  let pending = inFlight.get(key)
  if (!pending) {
    pending = compute()
      .then(digest => {
        digests.set(file, { size, mtimeMs, digest })
        unsaved = true
        return digest
      })
      .finally(() => inFlight.delete(key))
    inFlight.set(key, pending)
  }
  return pending
}

/** Forgets deleted transcripts and saves the recent digests when they are due. */
export async function saveSessionDigests(existing: string[]): Promise<void> {
  const now = Date.now()
  if (!unsaved || now - savedAt < SAVE_INTERVAL_MS) return
  unsaved = false
  savedAt = now
  const onDisk = new Set(existing)
  const files: Record<string, StoredDigest> = {}
  for (const [file, stored] of digests) {
    if (!onDisk.has(file)) digests.delete(file)
    else if (now - stored.mtimeMs < KEEP_MS) files[file] = stored
  }
  const path = digestsPath()
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(temp, JSON.stringify({ version: DIGESTS_VERSION, files }), {
      mode: 0o600,
    })
    await rename(temp, path)
  } catch (error) {
    logForDebugging(`Failed to save stats digests: ${errorMessage(error)}`)
    await unlink(temp).catch(() => {})
  }
}
