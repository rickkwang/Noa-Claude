// Reads the agent's transcripts (<config>/projects/<sanitized cwd>/<id>.jsonl)
// so the GUI can list past sessions and rebuild their history.
import { closeSync, openSync, readSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createHash, type Hash } from "node:crypto"
import { StringDecoder } from "node:string_decoder"
import { open, type FileHandle } from "node:fs/promises"
import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type { AgentMessage, ContentBlock, ContextUsage, ImageBlock, TurnDiff } from "../src/agent/protocol"
import { isGuiCommand } from "../src/agent/commands"
import { sanitizePath } from "../../src/utils/sessionStoragePortable"
import { isPersonalCwd, savePersonalChatSources } from "./personal"
import { appendJsonLine } from "./safeWrite"

export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_SESSION_SUMMARIES = 200
// Injected wrappers such as <local-command-caveat> are not user-authored text.
const SYSTEM_WRAPPER = /^<(local-command-|command-|system-reminder|task-notification)/
const INTERRUPT_MARKER = /^\[Request interrupted by user(?:\s+for tool use)?\]$/

interface StepState {
  steps: Map<string, { subject: string; status: string }>
  pending: Map<string, any>
}

interface SessionSummaryCacheEntry extends ReadPosition {
  mtimeMs: number
  createdAt: number
  owner?: string
  first?: string
  customTitle?: string
  aiTitle?: string
  lastPrompt?: string
  title?: string
  summary?: string
  progress?: string
  stepState: StepState
  lastPromptId?: string
  lastReplyId?: string
  lastReplyAt?: number
  pr?: SessionPullRequest
  forkedFrom?: string
  sideChatOf?: string
  sideChatReadOnly?: boolean
  // The worktree it has moved to.
  worktree?: string
  // When its tab was closed; unset while it is open.
  sideChatClosedAt?: number
}

const sessionSummaryCaches = new Map<string, Map<string, SessionSummaryCacheEntry>>()

export interface SessionPullRequest {
  number: number
  url: string
  repository: string
  // From `gh pr view`; unset until the first lookup returns, or when gh cannot answer.
  state?: PullRequestState
}

type PullRequestState = "open" | "draft" | "merged" | "closed"

export interface SessionSummary {
  id: string
  title: string
  updatedAt: number
  createdAt: number
  // One line on where the task stands: the start of the latest turn's last reply.
  summary?: string
  // UUID of the latest user prompt entry, used to distinguish title-only writes from new turns.
  lastPromptId?: string
  lastReplyId?: string
  // The task-list step in progress (else the next pending one), shown while the task runs.
  progress?: string
  // Why the last turn failed, when it did.
  error?: string
  pr?: SessionPullRequest
  // The session this one was forked from.
  forkedFrom?: string
  // Side chats opened beside this session, oldest first. They are not listed as sessions of their own.
  sideChats?: SideChatSummary[]
}

export interface SideChatSummary {
  id: string
  title: string
  createdAt: number
  // Its tab was closed; it can be reopened.
  closed?: boolean
  closedAt?: number
  // It cannot change files: its parent had moved to a worktree when it was opened, and still works there.
  readOnly?: true
  // The start of its latest reply, and when that was given.
  summary?: string
  lastReplyAt?: number
  // Why its last turn failed, when it did, and when that was.
  error?: string
  errorAt?: number
}

const CANONICAL_CWD_TTL_MS = 30_000
const CANONICAL_CWD_MAX = 500
const canonicalCwdCache = new Map<string, { value: string; expiresAt: number }>()

export function canonicalCwd(cwd: string): string {
  const now = Date.now()
  const cached = canonicalCwdCache.get(cwd)
  if (cached && now < cached.expiresAt) return cached.value
  let resolved = cwd
  let existed = false
  try {
    resolved = realpathSync(cwd)
    existed = true
  } catch {
    resolved = cwd
  }
  const normalized = resolved.normalize("NFC")
  if (existed) {
    if (canonicalCwdCache.size >= CANONICAL_CWD_MAX) canonicalCwdCache.clear()
    canonicalCwdCache.set(cwd, { value: normalized, expiresAt: now + CANONICAL_CWD_TTL_MS })
  }
  return normalized
}

// The CLI launcher lets CLAUDE_CODE_PRODUCT_DIR win and exports it as CLAUDE_CONFIG_DIR. Doing the same here
// keeps the bridge, and the CLI utilities it loads, on the directory its CLI writes.
if (process.env.CLAUDE_CODE_PRODUCT_DIR) process.env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CODE_PRODUCT_DIR

export function configHome(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".noa")
}

export function projectDir(cwd: string): string {
  return join(configHome(), "projects", sanitizePath(canonicalCwd(cwd)))
}

export function transcriptPath(cwd: string, id: string): string {
  return join(projectDir(cwd), `${id}.jsonl`)
}

interface TurnDiffRecord {
  index: number
  userMessageId?: string
  diff: TurnDiff
  // Uncapped patch for Undo; `diff.patch` may be omitted for large diffs.
  patch?: string
}

function turnDiffPath(cwd: string, id: string): string {
  return join(projectDir(cwd), `${id}.turn-diffs.jsonl`)
}

export function appendTurnDiff(cwd: string, id: string, record: TurnDiffRecord): void {
  const file = turnDiffPath(cwd, id)
  mkdirSync(dirname(file), { recursive: true })
  appendJsonLine(file, record)
}

/** Latest record for a turn; a later line replaces an earlier one. */
export function findTurnDiff(cwd: string, id: string, index: number): TurnDiffRecord | undefined {
  const records = readTurnDiffs(cwd, id)
  for (let i = records.length - 1; i >= 0; i--) if (records[i]!.index === index) return records[i]
  return undefined
}

export function setTurnDiffReverted(cwd: string, id: string, index: number, reverted: boolean): TurnDiffRecord | undefined {
  const record = findTurnDiff(cwd, id, index)
  if (!record) return undefined
  const updated: TurnDiffRecord = { ...record, diff: { ...record.diff, reverted } }
  appendTurnDiff(cwd, id, updated)
  return updated
}

export function readTurnDiffs(cwd: string, id: string): TurnDiffRecord[] {
  const file = turnDiffPath(cwd, id)
  if (!existsSync(file)) return []
  const records: TurnDiffRecord[] = []
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue
    try {
      const record = JSON.parse(line) as TurnDiffRecord
      if (typeof record.index === "number" && record.diff?.files) records.push(record)
    } catch {
      // A partially written line; skip it.
    }
  }
  return records
}

/** Find the user message that opened the turn, starting at the transcript offset. */
export function findTurnUserMessage(cwd: string, id: string, offset: number, onlyAfterOffset = false): string | undefined {
  const file = transcriptPath(cwd, id)
  if (!existsSync(file)) return undefined
  const firstUser = (entries: Iterable<Entry>) => {
    for (const entry of entries) if (entry.uuid && userText(entry) !== null) return entry.uuid
    return undefined
  }
  return firstUser(scanEntries(file, offset)) ?? (onlyAfterOffset ? undefined : firstUser(scanEntries(file)))
}

interface TurnResultRecord { index: number; userMessageId?: string; durationMs: number; error: string; at?: number }
export function appendTurnResult(cwd: string, id: string, record: TurnResultRecord): void {
  const file = join(projectDir(cwd), `${id}.turn-results.jsonl`)
  mkdirSync(dirname(file), { recursive: true })
  appendJsonLine(file, { ...record, at: Date.now() })
}

interface TimelineRecord { turn: number; afterUuid?: string; message: AgentMessage }

export function appendTimelineEvent(cwd: string, id: string, record: TimelineRecord): void {
  const file = join(projectDir(cwd), `${id}.gui-events.jsonl`)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  appendJsonLine(file, record, 0o600)
}

interface Entry {
  type: string
  subtype?: string
  content?: string
  uuid?: string
  parentUuid?: string | null
  logicalParentUuid?: string | null
  timestamp?: string
  cwd?: string
  isMeta?: boolean
  isCompactSummary?: boolean
  isSidechain?: boolean
  isApiErrorMessage?: boolean
  durationMs?: number
  level?: string
  tag?: string
  compactMetadata?: { trigger?: "manual" | "auto"; preTokens?: number }
  rewindMetadata?: { filesRestored?: boolean; removedUuids?: string[] }
  rewindUndoMetadata?: { rewindUuids?: string[] }
  message?: { id?: string; content?: unknown }
  toolUseResult?: unknown
  mcpMeta?: Record<string, unknown>
  customTitle?: string
  aiTitle?: string
  forkedFrom?: { sessionId?: string }
  parentSessionId?: string
  worktreeSession?: { worktreePath?: string } | null
  readOnly?: boolean
  closedAt?: number
  lastPrompt?: string
  prNumber?: number
  prUrl?: string
  prRepository?: string
}

function* scanEntries(file: string, offset = 0): Generator<Entry> {
  const fd = openSync(file, "r")
  const buffer = Buffer.alloc(64 * 1024)
  const decoder = new StringDecoder("utf8")
  let pending = ""
  let position = offset
  try {
    let size: number
    while ((size = readSync(fd, buffer, 0, buffer.length, position)) > 0) {
      position += size
      pending += decoder.write(buffer.subarray(0, size))
      let start = 0, end: number
      while ((end = pending.indexOf("\n", start)) !== -1) {
        const line = pending.slice(start, end)
        start = end + 1
        if (line) { try { yield JSON.parse(line) } catch { /* Partial or invalid record. */ } }
      }
      pending = pending.slice(start)
    }
    pending += decoder.end()
    if (pending) { try { yield JSON.parse(pending) } catch { /* A live final line may be incomplete. */ } }
  } finally { closeSync(fd) }
}

function readEntries(file: string): Entry[] { return [...scanEntries(file)] }

// The folder a transcript was recorded in; its first lines name it, so the rest is not read.
function transcriptOwner(file: string): string | undefined {
  for (const entry of scanEntries(file)) if (typeof entry.cwd === "string") return entry.cwd
  return undefined
}

interface ReadPosition { ino: number; size: number; nextOffset: number; prefixHash?: string }

// Return a SHA-256 state seeded with the validated prefix so appended bytes can extend it in one pass.
function onlyAppended(file: string, info: { ino: number; size: number }, read: ReadPosition): Hash | undefined {
  if (info.ino !== read.ino || info.size <= read.size) return undefined
  if (read.nextOffset === 0) return createHash("sha256")
  if (!read.prefixHash) return undefined
  const fd = openSync(file, "r")
  try {
    const hash = createHash("sha256")
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, read.nextOffset))
    let position = 0
    while (position < read.nextOffset) {
      const toRead = Math.min(buffer.length, read.nextOffset - position)
      const size = readSync(fd, buffer, 0, toRead, position)
      if (size === 0) return undefined
      hash.update(buffer.subarray(0, size))
      position += size
    }
    return hash.copy().digest("hex") === read.prefixHash ? hash : undefined
  } finally { closeSync(fd) }
}

// Read complete newline-terminated JSONL entries starting at a byte offset, returning the next byte offset after the last newline.
// Any trailing non-newline JSON line is returned separately so incremental counters/state never double-apply it.
function readEntriesSince(file: string, offset = 0, hash: Hash = createHash("sha256")): { entries: Entry[]; nextOffset: number; trailing?: Entry; prefixHash: string } {
  const fd = openSync(file, "r")
  const buffer = Buffer.alloc(64 * 1024)
  let chunks: Buffer[] = []
  let position = offset
  let nextOffset = offset
  const entries: Entry[] = []
  let trailing: Entry | undefined
  const parseBuffer = (buf: Buffer): Entry | undefined => {
    if (!buf.length) return undefined
    try { return JSON.parse(buf.toString("utf8")) as Entry } catch { return undefined /* Partial or invalid record. */ }
  }
  try {
    let size: number
    while ((size = readSync(fd, buffer, 0, buffer.length, position)) > 0) {
      const slice = Buffer.from(buffer.subarray(0, size))
      let start = 0
      let nl: number
      while ((nl = slice.indexOf(0x0a, start)) !== -1) {
        const part = slice.subarray(start, nl)
        const parsed = parseBuffer(chunks.length ? Buffer.concat([...chunks, part]) : part)
        for (const chunk of chunks) hash.update(chunk)
        hash.update(part)
        hash.update("\n")
        if (parsed) entries.push(parsed)
        chunks = []
        nextOffset = position + nl + 1
        start = nl + 1
      }
      if (start < size) chunks.push(slice.subarray(start))
      position += size
    }
    if (chunks.length) trailing = parseBuffer(Buffer.concat(chunks))
  } finally { closeSync(fd) }
  return { entries, nextOffset, trailing, prefixHash: hash.digest("hex") }
}

function entryTime(entry: Entry): number | undefined {
  const time = entry.timestamp ? Date.parse(entry.timestamp) : NaN
  return Number.isFinite(time) ? time : undefined
}

function isCommandEntry(entry: Entry): boolean {
  const content = entry.message?.content
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.find((b) => b?.type === "text")?.text : undefined
  return typeof text === "string" && text.trimStart().startsWith("<command-name>")
}

function isGuiCommandEntry(entry: Entry): boolean {
  const content = entry.type === "user" ? entry.message?.content : entry.content
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.find((b) => b?.type === "text")?.text : undefined
  if (typeof text !== "string") return false
  const command = text.trimStart().match(/^<command-name>\/([^<]+)<\/command-name>/)?.[1]
    ?? (entry.type === "system" && entry.subtype === "local_command" && text.startsWith("/") ? text.slice(1).split(/\s/, 1)[0] : undefined)
  return command !== undefined && isGuiCommand(command.trim())
}

// The command a breadcrumb records, as the user typed it. Skills record <command-message> ahead of <command-name>.
function commandLine(text: string): string | undefined {
  const command = text.trimStart().match(/^(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>(\/[^<]+)<\/command-name>/)?.[1]?.trim()
  if (!command) return undefined
  const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim()
  return `${command}${args ? ` ${args}` : ""}`
}

function userText(entry: Entry): string | null {
  if (entry.type !== "user" || entry.isMeta || entry.isCompactSummary || entry.isSidechain) return null
  const content = entry.message?.content
  const raw =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((b) => b?.type === "text")
            .map((b) => b.text as string)
            .join("\n")
        : ""
  const text = raw.replace(/^<personal-updates-context nonce="([0-9a-f]+)">[\s\S]*?<\/personal-updates-context nonce="\1">\s*/, "")
  if (!text.trim()) return Array.isArray(content) && content.some((b: any) => b?.type === "image") ? "[Image]" : null
  const command = commandLine(text)
  if (command) return isGuiCommand(command.slice(1).split(/\s/, 1)[0]!) ? null : command
  if (SYSTEM_WRAPPER.test(text.trimStart())) return null
  if (INTERRUPT_MARKER.test(text.trim())) return null
  return text
}

/**
 * Number of user turns in a transcript. Turn diffs use it so a resumed session
 * keeps numbering turns the way the transcript does, instead of restarting
 * from the highest stored diff. The session list also counts every Personal
 * session on each poll, so the cache holds them all: an entry is a path and three numbers.
 */
const TURN_COUNT_CACHE_MAX = 4096
const turnCountCache = new Map<string, ReadPosition & { mtimeMs: number; count: number; trailingCount: number }>()

function countUserTurnEntries(entries: Iterable<Entry>): number {
  let count = 0
  for (const entry of entries) {
    if (entry.isSidechain) continue
    if (entry.type === "system" && entry.subtype === "local_command" && entry.content?.startsWith("/")) {
      if (!isGuiCommandEntry(entry)) count++
      continue
    }
    if (userText(entry) !== null) {
      count++
      continue
    }
    const content = entry.message?.content
    if (
      entry.type === "user" &&
      !entry.isMeta &&
      !entry.isCompactSummary &&
      Array.isArray(content) &&
      content.some((block: any) => block?.type === "image") &&
      !content.some((block: any) => block?.type === "tool_result")
    )
      count++
  }
  return count
}

export function countUserTurns(cwd: string, id: string): number {
  if (!SESSION_ID.test(id)) return 0
  const file = transcriptPath(cwd, id)
  if (!existsSync(file)) return 0
  const info = statSync(file)
  const cached = turnCountCache.get(file)
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) return cached.count + cached.trailingCount
  const prefixHashState = cached && onlyAppended(file, info, cached)
  const { entries, nextOffset, trailing, prefixHash } = readEntriesSince(file, prefixHashState ? cached.nextOffset : 0, prefixHashState)
  const count = (prefixHashState ? cached.count : 0) + countUserTurnEntries(entries)
  const trailingCount = trailing ? countUserTurnEntries([trailing]) : 0
  turnCountCache.set(file, { ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, nextOffset, prefixHash, count, trailingCount })
  if (turnCountCache.size > TURN_COUNT_CACHE_MAX) {
    const oldest = turnCountCache.keys().next().value
    if (oldest !== undefined) turnCountCache.delete(oldest)
  }
  return count + trailingCount
}

const turnErrorCache = new Map<string, { size: number; mtimeMs: number; promptId: string | undefined; result: { error?: string; errorAt?: number } }>()

interface TranscriptFile { id: string; path: string; ino: number; size: number; updatedAt: number; birthtimeMs: number }

// Reads only what was appended since `cached`, or the whole file when it was rewritten.
function summarizeTranscript(file: TranscriptFile, cached: SessionSummaryCacheEntry | undefined): SessionSummaryCacheEntry {
  const prefixHashState = cached && onlyAppended(file.path, file, cached)
  const incremental = Boolean(prefixHashState)
  const { entries, nextOffset, prefixHash } = readEntriesSince(file.path, incremental ? cached!.nextOffset : 0, prefixHashState)
  // A rewind, or undoing one, changes which of the earlier turns count.
  if (incremental && entries.some((entry) => entry.rewindMetadata || entry.rewindUndoMetadata)) return summarizeTranscript(file, undefined)
  const rewinds = activeRewinds(entries)
  const removed = new Set(rewinds.flatMap((entry) => entry.rewindMetadata!.removedUuids ?? []))
  let owner: string | undefined = incremental ? cached!.owner : undefined
  let first: string | null = incremental ? (cached!.first ?? null) : null
  let started: number | undefined = incremental ? cached!.createdAt : undefined
  let forkedFrom: string | undefined = incremental ? cached!.forkedFrom : undefined
  // A side chat's transcript opens with its marker; closing or reopening its tab adds another.
  const sideChatOf = incremental ? cached!.sideChatOf : entries[0]?.type === "side-chat" ? entries[0].parentSessionId : undefined
  const worktreeState = entries.findLast((entry) => entry.type === "worktree-state")
  const sideChatReadOnly = incremental ? cached!.sideChatReadOnly : !!sideChatOf && entries[0]!.readOnly === true
  const lastMarker = entries.findLast((entry) => entry.type === "side-chat")
  const sideChatClosedAt = lastMarker ? lastMarker.closedAt : cached?.sideChatClosedAt
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    if (owner === undefined && typeof entry.cwd === "string") owner = canonicalCwd(entry.cwd)
    // What a side chat copied from its parent is not its own conversation.
    if (sideChatOf && entry.forkedFrom) continue
    if (first === null && !isCommandEntry(entry)) first = userText(entry)
    if (started === undefined && entry.timestamp !== undefined) {
      const t = Date.parse(String(entry.timestamp))
      if (Number.isFinite(t)) started = t
    }
    if (forkedFrom === undefined && !sideChatOf && entry.forkedFrom?.sessionId) forkedFrom = entry.forkedFrom.sessionId
    if (owner !== undefined && first !== null && started !== undefined && forkedFrom !== undefined) break
  }
  let customTitle: string | undefined
  let aiTitle: string | undefined
  let lastPrompt: string | undefined
  let lastPromptId: string | undefined
  let lastReplyId: string | undefined
  let lastReplyAt: number | undefined
  let foundLastPromptId = false
  let rewound = false
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    const copied = !!sideChatOf && !!entry.forkedFrom
    if (rewinds.includes(entry)) rewound = true
    if (customTitle === undefined && entry.type === "custom-title") customTitle = entry.customTitle?.trim() || ""
    if (aiTitle === undefined && entry.type === "ai-title") aiTitle = entry.aiTitle?.trim() || ""
    if (lastPrompt === undefined && entry.type === "last-prompt") lastPrompt = entry.lastPrompt
    if (!copied && !foundLastPromptId && !lastReplyId && !rewound && entry.type === "assistant" && !entry.isSidechain && !entry.isApiErrorMessage &&
      Array.isArray(entry.message?.content) && entry.message.content.some(block => block?.type === "text" && block.text?.trim())) {
      lastReplyId = entry.uuid
      lastReplyAt = Date.parse(String(entry.timestamp)) || undefined
    }
    if (!copied && !foundLastPromptId && !removed.has(entry.uuid ?? "") && userText(entry) !== null) {
      lastPromptId = entry.uuid
      foundLastPromptId = true
    }
    if (customTitle !== undefined && aiTitle !== undefined && lastPrompt !== undefined && foundLastPromptId) break
  }
  if (incremental) {
    if (customTitle === undefined) customTitle = cached!.customTitle
    if (aiTitle === undefined) aiTitle = cached!.aiTitle
    if (lastPrompt === undefined) lastPrompt = cached!.lastPrompt
    if (!foundLastPromptId) lastPromptId = cached!.lastPromptId
  }
  const stepState: StepState = incremental ? cached!.stepState : { steps: new Map(), pending: new Map() }
  const reply = latestReply(sideChatOf ? entries.filter((entry) => !entry.forkedFrom) : entries)
  const nextSummary = reply === undefined && incremental ? cached!.summary : summaryLine(reply)
  const nextProgress = entries.length > 0 ? currentStep(entries, stepState) : (incremental ? cached!.progress : undefined)
  const nextPr = pullRequest(entries) ?? (incremental ? cached!.pr : undefined)
  return {
    ino: file.ino,
    size: file.size,
    mtimeMs: file.updatedAt,
    nextOffset,
    prefixHash,
    createdAt: started ?? file.birthtimeMs,
    owner,
    first: first ?? undefined,
    customTitle,
    aiTitle,
    lastPrompt,
    title: customTitle || aiTitle || ((sideChatOf ? undefined : lastPrompt) ?? first ?? undefined)?.replace(/\s+/g, " ").trim().slice(0, 80),
    summary: nextSummary,
    progress: nextProgress,
    stepState,
    lastPromptId,
    lastReplyId: lastReplyId ?? (incremental && !foundLastPromptId ? cached!.lastReplyId : undefined),
    lastReplyAt: lastReplyAt ?? (incremental && !foundLastPromptId ? cached!.lastReplyAt : undefined),
    pr: nextPr,
    forkedFrom,
    sideChatOf,
    worktree: worktreeState ? worktreeState.worktreeSession?.worktreePath : incremental ? cached!.worktree : undefined,
    sideChatReadOnly,
    sideChatClosedAt,
  }
}

/** The worktree a session has moved to, if any. */
export function sessionWorktree(cwd: string, id: string): string | undefined {
  const dir = projectDir(cwd), path = join(dir, `${id}.jsonl`)
  const info = statSync(path, { throwIfNoEntry: false })
  if (!info) return undefined
  const cache = sessionSummaryCaches.get(dir) ?? new Map<string, SessionSummaryCacheEntry>()
  sessionSummaryCaches.set(dir, cache)
  let cached = cache.get(path)
  if (!cached || cached.size !== info.size || cached.mtimeMs !== info.mtimeMs) {
    cached = summarizeTranscript({ id, path, ino: info.ino, size: info.size, updatedAt: info.mtimeMs, birthtimeMs: info.birthtimeMs }, cached)
    cache.set(path, cached)
  }
  return cached.worktree
}

export function listSessions(cwd: string): SessionSummary[] {
  const dir = projectDir(cwd)
  if (!existsSync(dir)) return []
  const currentOwner = canonicalCwd(cwd)
  const cache = sessionSummaryCaches.get(dir) ?? new Map<string, SessionSummaryCacheEntry>()
  sessionSummaryCaches.set(dir, cache)

  const dirNames = readdirSync(dir)
  const turnResultFiles = new Set<string>()
  const existingPaths = new Set<string>()
  const files: TranscriptFile[] = []
  for (const file of dirNames) {
    if (file.endsWith(".turn-results.jsonl")) {
      turnResultFiles.add(file)
      continue
    }
    if (!file.endsWith(".jsonl")) continue
    const id = file.slice(0, -".jsonl".length)
    if (!SESSION_ID.test(id)) continue
    const path = join(dir, file)
    existingPaths.add(path)
    const info = statSync(path, { throwIfNoEntry: false })
    if (!info) continue
    files.push({ id, path, ino: info.ino, size: info.size, updatedAt: info.mtimeMs, birthtimeMs: info.birthtimeMs })
  }
  files.sort((a, b) => b.updatedAt - a.updatedAt)

  // A parent that cannot be read must not hide the rest either.
  const parentWorktree = (id: string) => {
    try {
      return sessionWorktree(cwd, id)
    } catch {
      return cache.get(join(dir, `${id}.jsonl`))?.worktree
    }
  }
  const sessions: SessionSummary[] = []
  const sideChats = new Map<string, SideChatSummary[]>()
  for (const file of files) {
    if (sessions.length >= MAX_SESSION_SUMMARIES) break
    let cached = cache.get(file.path)
    if (!cached || cached.size !== file.size || cached.mtimeMs !== file.updatedAt) {
      // One that cannot be read must not hide the rest: keep what was last known, unless it was deleted since the scan.
      try {
        cached = summarizeTranscript(file, cached)
        cache.set(file.path, cached)
      } catch (error) {
        if (!cached || (error as NodeJS.ErrnoException).code === "ENOENT") continue
      }
    }
    if (cached.owner && cached.owner !== currentOwner) continue
    // One whose parent is gone is listed as a session, so it stays reachable.
    if (cached.sideChatOf && existingPaths.has(join(dir, `${cached.sideChatOf}.jsonl`))) {
      const siblings = sideChats.get(cached.sideChatOf) ?? []
      siblings.push({
        id: file.id,
        title: cached.title || SIDE_CHAT_TITLE,
        createdAt: cached.createdAt,
        ...(cached.sideChatReadOnly && parentWorktree(cached.sideChatOf) && { readOnly: true }),
        ...(cached.summary && { summary: cached.summary }),
        ...(cached.lastReplyAt && { lastReplyAt: cached.lastReplyAt }),
        ...(turnResultFiles.has(`${file.id}.turn-results.jsonl`) ? turnError(dir, file.id, cached.lastPromptId) : {}),
        ...(cached.sideChatClosedAt && { closed: true, closedAt: cached.sideChatClosedAt }),
      })
      sideChats.set(cached.sideChatOf, siblings)
      continue
    }
    if (!cached.title) continue
    const turnResultName = `${file.id}.turn-results.jsonl`
    sessions.push({
      id: file.id,
      title: cached.title,
      updatedAt: cached.mtimeMs,
      createdAt: cached.createdAt,
      ...(cached.summary && { summary: cached.summary }),
      ...(cached.lastPromptId && { lastPromptId: cached.lastPromptId }),
      ...(cached.lastReplyId && { lastReplyId: cached.lastReplyId }),
      ...(cached.progress && { progress: cached.progress }),
      ...(turnResultFiles.has(turnResultName) ? turnError(dir, file.id, cached.lastPromptId) : {}),
      ...(cached.pr && { pr: { ...cached.pr, state: pullRequestState(cached.pr.url) } }),
      ...(cached.forkedFrom && { forkedFrom: cached.forkedFrom }),
    })
  }
  for (const path of cache.keys()) if (!existingPaths.has(path)) cache.delete(path)
  if (sideChats.size) for (const session of sessions) {
    const own = sideChats.get(session.id)
    if (own) session.sideChats = own.sort((a, b) => a.createdAt - b.createdAt)
  }
  return sessions
}

const SIDE_CHAT_TITLE = "Side chat"
const NO_RESPONSE_REQUESTED = "No response requested."

/** The session a side chat was opened from; undefined for any other session. */
export function sideChatParent(cwd: string, id: string): string | undefined {
  return sideChatMarker(cwd, id)?.parentSessionId
}
/** The worktree because of which a side chat may not change files; see `readOnly` in its summary. */
export function sideChatReadOnly(cwd: string, id: string): string | undefined {
  const marker = sideChatMarker(cwd, id)
  return marker?.readOnly === true ? sessionWorktree(cwd, marker.parentSessionId!) : undefined
}
function sideChatMarker(cwd: string, id: string): Entry | undefined {
  const file = transcriptPath(cwd, id)
  if (!SESSION_ID.test(id) || !existsSync(file)) return undefined
  // The marker is the transcript's first line, so the rest is not read.
  for (const entry of scanEntries(file)) return entry.type === "side-chat" ? entry : undefined
  return undefined
}

/** Every side chat of a session, closed ones included. */
export function sideChatsOf(cwd: string, parent: string): string[] {
  const dir = projectDir(cwd)
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((file) => {
    const id = file.endsWith(".jsonl") ? file.slice(0, -".jsonl".length) : ""
    return SESSION_ID.test(id) && sideChatParent(cwd, id) === parent ? [id] : []
  })
}

export function setSideChatClosed(cwd: string, id: string, closed: boolean): void {
  const parentSessionId = sideChatParent(cwd, id)
  if (!parentSessionId) throw new Error("Side chat not found")
  appendJsonLine(transcriptPath(cwd, id), { type: "side-chat", sessionId: id, parentSessionId, ...(closed && { closedAt: Date.now() }) })
}

/**
 * Makes a side chat a session of its own: a fork that shows the whole conversation. `retell` changes what it was
 * told as it opened. Its process must have ended.
 */
export function detachSideChat(cwd: string, id: string, retell: (reminder: string) => string): void {
  if (!sideChatParent(cwd, id)) throw new Error("Side chat not found")
  const file = transcriptPath(cwd, id)
  const kept = readFileSync(file, "utf8").split("\n").filter((line) => !line.startsWith('{"type":"side-chat"')).map((line) => {
    if (!line.includes('"sideChatStart":true')) return line
    const entry = JSON.parse(line)
    return entry.sideChatStart === true ? JSON.stringify({ ...entry, message: { ...entry.message, content: retell(String(entry.message.content)) } }) : line
  })
  const temporary = `${file}.tmp`
  writeFileSync(temporary, kept.join("\n"), { mode: 0o600 })
  renameSync(temporary, file)
}

/** Whether anything was asked in a side chat, beyond what it copied from its parent. */
export function sideChatUsed(cwd: string, id: string): boolean {
  for (const entry of scanEntries(transcriptPath(cwd, id))) if (!entry.forkedFrom && userText(entry) !== null) return true
  return false
}

// The bridge records a failed turn against its prompt; only a failure of the latest prompt counts.
function turnError(dir: string, id: string, promptId: string | undefined): { error?: string; errorAt?: number } {
  if (!promptId) return {}
  const file = join(dir, `${id}.turn-results.jsonl`)
  const info = statSync(file, { throwIfNoEntry: false })
  if (!info) return {}
  const cached = turnErrorCache.get(file)
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs && cached.promptId === promptId) {
    return cached.result
  }
  let result: { error?: string; errorAt?: number } = {}
  let lines: string[]
  try { lines = readFileSync(file, "utf8").split("\n") } catch { return result }
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (!line) continue
    try {
      const record = JSON.parse(line) as TurnResultRecord
      if (record.error && record.userMessageId === promptId) {
        result = { error: record.error.split("\n")[0]!.slice(0, 160), ...(record.at && { errorAt: record.at }) }
        break
      }
    } catch { /* A live final line may be incomplete. */ }
  }
  turnErrorCache.set(file, { size: info.size, mtimeMs: info.mtimeMs, promptId, result })
  return result
}

// Rewinds still in effect: those not undone later.
function activeRewinds(entries: Entry[]): Entry[] {
  const undone = new Set(entries.flatMap((entry) => entry.rewindUndoMetadata?.rewindUuids ?? []))
  return entries.filter((entry) => entry.type === "system" && entry.rewindMetadata && !undone.has(entry.uuid ?? ""))
}

// The latest turn's last reply text. Null when that turn has none: it is still under way, or a rewind took it back.
// Undefined when these entries do not say, so what came before them still holds.
function latestReply(entries: Entry[]): string | null | undefined {
  const rewinds = activeRewinds(entries)
  let text: string | undefined
  for (let i = entries.length - 1; i >= 0 && !text; i--) {
    const entry = entries[i]!
    if (rewinds.includes(entry)) return null
    if (userText(entry) !== null) return null
    if (entry.type === "assistant" && !entry.isSidechain && Array.isArray(entry.message?.content)) {
      text = (entry.message.content as any[]).filter((block) => block?.type === "text").map((block) => String(block.text)).join("\n")
    }
  }
  return text || undefined
}

export function lastReply(cwd: string, id: string): string | undefined {
  const file = transcriptPath(cwd, id)
  return SESSION_ID.test(id) && existsSync(file) ? latestReply(readEntries(file)) ?? undefined : undefined
}

function summaryLine(text: string | null | undefined): string | undefined {
  // Skip headings, bold labels, tables and code; prefer a sentence over a lead-in ending in a colon.
  const lines = (text ?? "").split("\n").map((line) => line.trim()).filter((line) => line && !/^(#|\||```|\*\*[^*]+\*\*:?$)/.test(line))
    .map((line) => line.replace(/^[>*\-\s]+|^\d+\.\s+/g, "").replace(/[*_`]/g, "").trim()).filter(Boolean)
  return (lines.find((line) => !/[:：]$/.test(line)) ?? lines[0])?.slice(0, 160)
}

// Replays the main thread's task list: TaskCreate results name each task, TaskUpdate moves it, TodoWrite replaces the list.
function currentStep(entries: Entry[], state: StepState = { steps: new Map(), pending: new Map() }): string | undefined {
  let { steps } = state
  const { pending } = state
  for (const entry of entries) {
    if (entry.isSidechain || !Array.isArray(entry.message?.content)) continue
    for (const block of entry.message.content as any[]) {
      if (block?.type === "tool_use" && block.name === "TodoWrite" && Array.isArray(block.input?.todos)) {
        steps = new Map(block.input.todos.map((todo: any, index: number) => [String(index), { subject: String(todo.content ?? ""), status: String(todo.status ?? "") }]))
        state.steps = steps
      } else if (block?.type === "tool_use" && (block.name === "TaskCreate" || block.name === "TaskUpdate")) {
        pending.set(block.id, block)
      } else if (block?.type === "tool_result" && pending.has(block.tool_use_id) && !block.is_error) {
        const use = pending.get(block.tool_use_id)
        pending.delete(block.tool_use_id)
        const task = (entry.toolUseResult as any)?.task
        if (use.name === "TaskCreate" && task?.id) steps.set(String(task.id), { subject: String(use.input?.subject ?? task.subject ?? ""), status: "pending" })
        else if (use.name === "TaskUpdate") {
          const step = steps.get(String(use.input?.taskId))
          if (step && use.input?.status === "deleted") steps.delete(String(use.input.taskId))
          else if (step) Object.assign(step, use.input?.status && { status: use.input.status }, use.input?.subject && { subject: use.input.subject })
        }
      }
    }
  }
  const list = [...steps.values()]
  return (list.find((step) => step.status === "in_progress") ?? list.find((step) => step.status === "pending"))?.subject.slice(0, 160) || undefined
}

function pullRequest(entries: Entry[]): SessionPullRequest | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const link = entries[i]!
    if (link.type !== "pr-link") continue
    if (typeof link.prNumber !== "number" || !link.prUrl) return undefined
    return { number: link.prNumber, url: link.prUrl, repository: link.prRepository ?? "" }
  }
  return undefined
}

const PULL_REQUEST_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/
const PULL_REQUEST_STATE_TTL_MS = 2 * 60_000
const pullRequestStates = new Map<string, { state?: PullRequestState; checkedAt: number; pending?: boolean }>()

// Answers from the cache and refreshes it in the background, so listing tasks never waits on GitHub.
function pullRequestState(url: string): PullRequestState | undefined {
  const cached = pullRequestStates.get(url)
  if (!PULL_REQUEST_URL.test(url) || cached?.pending || cached?.state === "merged" || (cached && Date.now() - cached.checkedAt < PULL_REQUEST_STATE_TTL_MS)) return cached?.state
  pullRequestStates.set(url, { state: cached?.state, checkedAt: Date.now(), pending: true })
  execFile("gh", ["pr", "view", url, "--json", "state,isDraft"], { timeout: 15_000 }, (error, stdout) => {
    let state = cached?.state
    if (!error) {
      try {
        const value = JSON.parse(stdout) as { state?: string; isDraft?: boolean }
        state = value.state === "MERGED" ? "merged" : value.state === "CLOSED" ? "closed" : value.isDraft ? "draft" : "open"
      } catch { /* Keep the last known state. */ }
    }
    pullRequestStates.set(url, { state, checkedAt: Date.now() })
  })
  return cached?.state
}

export function renameSession(cwd: string, id: string, title: string): void {
  if (!SESSION_ID.test(id)) throw new Error("Invalid task id")
  const name = title.trim()
  if (!name || name.length > 120) throw new Error("Use a task name between 1 and 120 characters")
  const file = join(projectDir(cwd), `${id}.jsonl`)
  if (!existsSync(file)) throw new Error("Task not found")
  const owner = transcriptOwner(file)
  if (owner && canonicalCwd(owner) !== canonicalCwd(cwd)) throw new Error("Task not found")
  appendJsonLine(file, { type: "custom-title", customTitle: name, sessionId: id })
}

// Removes the transcript with the GUI's per-session sidecars and the folder holding its subagent transcripts.
export function deleteSession(cwd: string, id: string): void {
  if (!SESSION_ID.test(id)) throw new Error("Invalid task id")
  const dir = projectDir(cwd)
  const file = join(dir, `${id}.jsonl`)
  if (!existsSync(file)) throw new Error("Task not found")
  const owner = transcriptOwner(file)
  if (owner && canonicalCwd(owner) !== canonicalCwd(cwd)) throw new Error("Task not found")
  for (const suffix of [".turn-diffs.jsonl", ".turn-results.jsonl", ".gui-events.jsonl"]) rmSync(join(dir, `${id}${suffix}`), { force: true })
  rmSync(join(dir, id), { recursive: true, force: true })
  rmSync(file)
  if (isPersonalCwd(cwd)) savePersonalChatSources(id, [])
  sessionSummaryCaches.get(dir)?.delete(file)
}

async function conversationChain(file: string, includeSidechain = false, acrossCompactions = false, recordedOrder?: Map<string, number>): Promise<Entry[]> {
  // Load the CLI's recovery rules, including compact/snip and orphaned tool results.
  const modulePath = "../../src/utils/sessionStorage"
  const { loadTranscriptFile, buildConversationChain } = await import(modulePath)
  const { messages, leafUuids } = await loadTranscriptFile(file, { asRecorded: acrossCompactions }) as { messages: Map<string, Entry>; leafUuids: Set<string> }
  if (recordedOrder) {
    // Map iteration follows the file, not its parent chain. Negative ranks sort before live events.
    let index = -Number.MAX_SAFE_INTEGER
    for (const id of messages.keys()) recordedOrder.set(id, index++)
  }
  let hasUuid = false
  for (const entry of messages.values()) if (entry.uuid) { hasUuid = true; break }
  if (!hasUuid) return readEntries(file)
  let leaf: Entry | undefined
  for (const entry of messages.values()) {
    // A rewind to the first message leaves only its marker, which the loader then treats as the leaf.
    if ((!includeSidechain && entry.isSidechain) || (entry.type !== "user" && entry.type !== "assistant" && !entry.rewindMetadata)) continue
    if (leafUuids.size && !leafUuids.has(entry.uuid!)) continue
    if (!leaf || (entry.timestamp ?? "") >= (leaf.timestamp ?? "")) leaf = entry
  }
  if (!leaf) return []
  let chain: Entry[] = buildConversationChain(messages, leaf)
  // A compact boundary starts a new model chain; its logical parent ends the one it summarized.
  while (acrossCompactions && chain[0]?.type === "system" && chain[0].subtype === "compact_boundary") {
    const parent = chain[0].logicalParentUuid ? messages.get(chain[0].logicalParentUuid) : undefined
    const seen = new Set(chain.map((entry) => entry.uuid))
    const earlier = parent ? (buildConversationChain(messages, parent) as Entry[]).filter((entry) => !seen.has(entry.uuid)) : []
    if (!earlier.length) break
    chain = [...earlier, ...chain]
  }
  return chain
}

// History items use the same shapes as live stream-json messages, so the
// client feeds them through the same reducer.
export type HistoryItem =
  | { kind: "user"; id?: string; text: string; images?: ImageBlock[]; sentAt?: number; deliveryOrder?: number }
  | { kind: "turn-duration"; durationMs?: number; interrupted?: boolean; error?: string }
  | { kind: "compaction"; trigger: "manual" | "auto"; preTokens?: number }
  | { kind: "rewind"; filesRestored?: boolean; at?: number }
  | { kind: "turn-diff"; diff: TurnDiff }
  | {
      kind: "agent"
      messageId?: string
      deliveryOrder?: number
      blockDelivery?: { sentAt?: number; deliveryOrder?: number }[]
      at?: number
      message: AgentMessage
    }

export function historyPage(items: HistoryItem[], before = items.length): { items: HistoryItem[]; before: number } {
  const end = Math.max(0, Math.min(before, items.length))
  let start = end, users = 0
  while (start > 0) {
    start--
    if (items[start]?.kind === "user" && ++users >= 40) break
  }
  // Only unresolved dependencies can extend the page. Scan past its boundary
  // for their origins without pulling in unrelated turns for a missing ID.
  const calls = new Set<string>()
  const hooks = new Set<string>()
  const resolveOrigin = (item: HistoryItem) => {
    if (item.kind !== "agent") return false
    const message = item.message
    if (message.type === "system" && message.subtype === "hook_started") return hooks.delete(message.hook_id)
    let matched = false
    if (message.type === "assistant") {
      for (const block of message.message.content) if (block.type === "tool_use" && calls.delete(block.id)) matched = true
    }
    return matched
  }
  for (let i = end - 1; i >= 0; i--) {
    if (i < start) {
      if (!calls.size && !hooks.size) break
      if (!resolveOrigin(items[i]!)) continue
      // Revisit the new range to include any transitive dependencies.
      const previous = start
      start = i
      while (start > 0 && items[start]!.kind !== "user") start--
      i = previous - 1
    }
    const item = items[i]!
    if (item.kind !== "agent") continue
    resolveOrigin(item)
    const message = item.message
    if (message.type === "system" && (message.subtype === "hook_response" || message.subtype === "hook_progress")) hooks.add(message.hook_id)
    if ("parent_tool_use_id" in message && message.parent_tool_use_id) calls.add(message.parent_tool_use_id)
    if (message.type === "system" && "tool_use_id" in message && message.tool_use_id) calls.add(message.tool_use_id)
    if (message.type === "user" && Array.isArray(message.message.content)) for (const block of message.message.content) if (block.type === "tool_result") calls.add(block.tool_use_id)
  }
  return { items: items.slice(start, end), before: start }
}

async function restoreAgentHistory(items: HistoryItem[], cwd: string, session: string, tool: Extract<ContentBlock, { type: "tool_use" }>, result: Record<string, any>, failed: boolean, visited: Set<string>): Promise<void> {
  if (typeof result.agentId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(result.agentId)) return
  if (visited.has(result.agentId)) return
  visited.add(result.agentId)
  items.push({ kind: "agent", message: {
    type: "system", subtype: "task_notification", task_id: result.agentId, tool_use_id: tool.id,
    description: typeof tool.input.description === "string" ? tool.input.description : "Subagent",
    status: failed ? "failed" : result.status === "completed" ? "completed" : "unknown",
    usage: typeof result.totalDurationMs === "number" ? { duration_ms: result.totalDurationMs, total_tokens: result.totalTokens ?? 0, tool_uses: result.totalToolUseCount ?? 0 } : undefined,
  } })
  const file = join(projectDir(cwd), session, "subagents", `agent-${result.agentId}.jsonl`)
  if (!existsSync(file) || statSync(file).size > 50 * 1024 * 1024) return
  const calls = new Map<string, Extract<ContentBlock, { type: "tool_use" }>>()
  let children: Entry[]
  try { children = await conversationChain(file, true) }
  catch { return }
  for (const child of children) {
    if ((child.type !== "assistant" && child.type !== "user") || !Array.isArray(child.message?.content)) continue
    const content = child.message.content as ContentBlock[]
    items.push({ kind: "agent", message: { type: child.type, parent_tool_use_id: tool.id, message: { content }, ...(child.type === "user" ? { tool_use_result: child.toolUseResult } : {}) } })
    for (const block of content) {
      if (block.type === "tool_use") calls.set(block.id, block)
      if (block.type === "tool_result" && child.toolUseResult && typeof child.toolUseResult === "object") {
        const nested = calls.get(block.tool_use_id)
        if (nested && (nested.name === "Agent" || nested.name === "Task")) await restoreAgentHistory(items, cwd, session, nested, child.toolUseResult as Record<string, any>, block.is_error === true, visited)
      }
    }
  }
}

const HISTORY_CACHE_MAX = 32
const historyCache = new Map<string, { key: string; items: HistoryItem[]; contextUsage?: ContextUsage }>()
const historyInFlight = new Map<string, Promise<{ items: HistoryItem[]; contextUsage?: ContextUsage } | null>>()
let contextWindowHelpersPromise: Promise<{
  getWindow: (model: string, betas: string[]) => number
  resolveAutoCompact: (model: string) => { window: number; source: ContextUsage["autocompactSource"] }
}> | undefined

function loadContextWindowHelpers() {
  const contextPath = "../../src/utils/context"
  const compactPath = "../../src/services/compact/autoCompact"
  return (contextWindowHelpersPromise ??= Promise.all([
    import(contextPath).then(
      (mod) => mod.getContextWindowForModel as (model: string, betas: string[]) => number,
      () => () => 200_000,
    ),
    import(compactPath).then(
      (mod) => mod.resolveAutoCompactWindow as (model: string) => { window: number; source: ContextUsage["autocompactSource"] },
      () => undefined,
    ),
  ]).then(([getWindow, resolveAutoCompact]) => ({
    getWindow,
    resolveAutoCompact: resolveAutoCompact ?? ((model: string) => ({ window: getWindow(model, []) || 200_000, source: "auto" })),
  })))
}

async function transcriptContextUsage(entries: Entry[]): Promise<ContextUsage | undefined> {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.type === "system" && entries[i]?.subtype === "compact_boundary") break
    const msg = entries[i]?.type === "assistant" && !entries[i]?.isSidechain ? entries[i]?.message as { model?: unknown; usage?: Record<string, unknown> } | undefined : undefined
    const model = typeof msg?.model === "string" && msg.model && msg.model !== "<synthetic>" ? msg.model : undefined
    if (!model || !msg?.usage) continue
    // The advisor splits a response into several model calls and the top-level
    // usage adds them up; the last conversation call is the real context.
    const iterations = msg.usage.iterations
    const u: Record<string, unknown> = (Array.isArray(iterations)
      ? iterations.findLast((it) => typeof it?.input_tokens === "number" && it.type !== "advisor_message" && it.type !== "compaction")
      : undefined) ?? msg.usage
    const input = typeof u.input_tokens === "number" ? u.input_tokens : 0
    const output = typeof u.output_tokens === "number" ? u.output_tokens : 0
    const cacheCreate = typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0
    const cacheRead = typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0
    const totalTokens = input + cacheCreate + cacheRead + output
    if (totalTokens <= 0) continue
    const { getWindow, resolveAutoCompact } = await loadContextWindowHelpers()
    const modelMaxTokens = getWindow(model, []) || 200_000
    const resolution = resolveAutoCompact(model)
    const maxTokens = resolution.window || modelMaxTokens
    const percentage = Math.min(100, Math.round((totalTokens / maxTokens) * 1000) / 10)
    return {
      totalTokens,
      maxTokens,
      rawMaxTokens: maxTokens,
      modelMaxTokens,
      autocompactSource: resolution.source,
      percentage,
      model,
      apiUsage: { input_tokens: input, output_tokens: output, cache_creation_input_tokens: cacheCreate, cache_read_input_tokens: cacheRead },
    }
  }
  return undefined
}

export function getHistoryContextUsage(cwd: string, id: string): ContextUsage | undefined {
  if (!SESSION_ID.test(id)) return undefined
  const file = join(projectDir(cwd), `${id}.jsonl`)
  return historyCache.get(`${canonicalCwd(cwd)}\0${file}`)?.contextUsage
}

function fileStamp(path: string): string {
  try {
    const info = statSync(path)
    return `${info.size}:${info.mtimeMs}`
  } catch {
    return ""
  }
}

function subagentsStamp(dir: string): string {
  if (!existsSync(dir)) return ""
  try {
    const names = readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort()
    return names.map((name) => `${name}=${fileStamp(join(dir, name))}`).join(",")
  } catch {
    return ""
  }
}

export async function loadHistory(cwd: string, id: string): Promise<HistoryItem[] | null> {
  if (!SESSION_ID.test(id)) return null
  const dir = projectDir(cwd)
  const file = join(dir, `${id}.jsonl`)
  if (!existsSync(file)) return null
  const ownerKey = `${canonicalCwd(cwd)}\0${file}`
  const cacheKey = `${fileStamp(file)}|${fileStamp(join(dir, `${id}.turn-diffs.jsonl`))}|${fileStamp(join(dir, `${id}.turn-results.jsonl`))}|${fileStamp(join(dir, `${id}.gui-events.jsonl`))}|${subagentsStamp(join(dir, id, "subagents"))}`
  const cached = historyCache.get(ownerKey)
  if (cached && cached.key === cacheKey) {
    historyCache.delete(ownerKey)
    historyCache.set(ownerKey, cached)
    return cached.items
  }
  const inflightKey = `${ownerKey}\0${cacheKey}`
  const existing = historyInFlight.get(inflightKey)
  if (existing) return existing.then((res) => res?.items ?? null)
  const promise = loadHistoryUncached(cwd, id, file)
    .then((result) => {
      if (result) {
        if (historyCache.has(ownerKey)) historyCache.delete(ownerKey)
        historyCache.set(ownerKey, { key: cacheKey, items: result.items, contextUsage: result.contextUsage })
        while (historyCache.size > HISTORY_CACHE_MAX) {
          const oldest = historyCache.keys().next().value
          if (oldest !== undefined) historyCache.delete(oldest)
        }
      }
      return result
    })
    .finally(() => {
      historyInFlight.delete(inflightKey)
    })
  historyInFlight.set(inflightKey, promise)
  return promise.then((res) => res?.items ?? null)
}

// Chunked byte scan so large transcripts do not materialize as one multi-MB string
// just to check for a rare marker like `rewindUndoMetadata`.
export async function fileContainsText(file: string, needle: string, chunkSize = 65_536): Promise<boolean> {
  const needleBuf = Buffer.from(needle, "utf8")
  if (needleBuf.length === 0) return true
  const overlap = needleBuf.length - 1
  const step = Math.max(chunkSize, needleBuf.length)
  const buf = Buffer.allocUnsafe(overlap + step)
  let handle: FileHandle | undefined
  try {
    handle = await open(file, "r")
    let carry = 0
    while (true) {
      const { bytesRead } = await handle.read(buf, carry, step, null)
      if (bytesRead <= 0) return false
      const total = carry + bytesRead
      if (buf.subarray(0, total).includes(needleBuf)) return true
      if (overlap > 0) {
        const nextCarry = Math.min(overlap, total)
        buf.copy(buf, 0, total - nextCarry, total)
        carry = nextCarry
      }
    }
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function loadHistoryUncached(cwd: string, id: string, file: string): Promise<{ items: HistoryItem[]; contextUsage?: ContextUsage } | null> {
  // Personal chats run indefinitely, so their view spans every compaction instead of stopping at the latest one.
  const personal = isPersonalCwd(cwd)
  const recordedOrder = personal ? new Map<string, number>() : undefined
  const chain = await conversationChain(file, false, personal, recordedOrder)
  // A side chat shows its own conversation, not the one it copied from its parent.
  const sideChat = sideChatParent(cwd, id) !== undefined
  const entries = sideChat ? chain.filter((entry) => !entry.forkedFrom) : chain
  // A rewind that was later undone left no cut; only rescan the file if any rewind entry exists.
  const undoneRewinds = new Set<string>()
  if (entries.some((e) => e.type === "system" && e.rewindMetadata) && await fileContainsText(file, "rewindUndoMetadata")) {
    for (const entry of scanEntries(file)) for (const uuid of entry.rewindUndoMetadata?.rewindUuids ?? []) undoneRewinds.add(uuid)
  }
  const owner = chain.find((entry) => typeof entry.cwd === "string")?.cwd
  if (owner && canonicalCwd(owner) !== canonicalCwd(cwd)) return null

  const guiCommandIds = new Set(entries.flatMap(entry => entry.uuid && isGuiCommandEntry(entry) ? [entry.uuid] : []))
  const items: HistoryItem[] = []
  const toolUseById = new Map<string, Extract<ContentBlock, { type: "tool_use" }>>()
  const restoredAgents = new Set<string>()
  const byUser = new Map<string, TurnDiff>()
  const byIndex = new Map<number, TurnDiff>()
  const activeIds = new Set(entries.map(entry => entry.uuid))
  for (const record of readTurnDiffs(cwd, id)) {
    if (record.userMessageId && !activeIds.has(record.userMessageId)) continue
    // Old records predate turnIndex; derive it so Undo works on their cards.
    const diff = { ...record.diff, turnIndex: record.diff.turnIndex ?? record.index }
    if (record.userMessageId) byUser.set(record.userMessageId, diff)
    if (!record.userMessageId) byIndex.set(record.index, diff)
  }
  const results = new Map<string | number, TurnResultRecord>()
  const resultFile = join(projectDir(cwd), `${id}.turn-results.jsonl`)
  if (existsSync(resultFile)) for (const line of readFileSync(resultFile, "utf8").split("\n")) {
    try {
      const record = JSON.parse(line) as TurnResultRecord
      if (record.error && typeof record.durationMs === "number") results.set(record.userMessageId ?? record.index, record)
    } catch { /* A live final line may be incomplete. */ }
  }
  let turnNumber = 0
  let currentUserMessageId: string | undefined
  // The full text of the turn's API error; the result record keeps only its first line, and older turns have no record.
  let apiError: string | undefined
  const flushTurnDiff = () => {
    const resultKey = currentUserMessageId && results.has(currentUserMessageId) ? currentUserMessageId : turnNumber
    const result = results.get(resultKey)
    if (result) {
      items.push({ kind: "turn-duration", durationMs: result.durationMs, error: apiError ?? result.error })
      results.delete(resultKey)
    } else if (apiError) {
      const last = items.at(-1)
      if (last?.kind === "turn-duration") last.error = apiError
      else items.push({ kind: "turn-duration", error: apiError })
    }
    apiError = undefined
    if (currentUserMessageId === undefined && !byIndex.has(turnNumber)) return
    const diff = (currentUserMessageId ? byUser.get(currentUserMessageId) : undefined) ?? byIndex.get(turnNumber)
    if (diff) items.push({ kind: "turn-diff", diff })
    currentUserMessageId = undefined
  }
  const byAnchor = new Map<string, AgentMessage[]>()
  const byTurn = new Map<number, AgentMessage[]>()
  const eventFile = join(projectDir(cwd), `${id}.gui-events.jsonl`)
  if (existsSync(eventFile)) for (const line of readFileSync(eventFile, "utf8").split("\n")) {
    if (!line) continue
    try {
      const record = JSON.parse(line) as TimelineRecord
      const bucket = (record.afterUuid ? byAnchor.get(record.afterUuid) : byTurn.get(record.turn)) ?? []
      bucket.push(record.message)
      if (record.afterUuid) byAnchor.set(record.afterUuid, bucket)
      else byTurn.set(record.turn, bucket)
    } catch { /* A live sidecar tail may be incomplete. */ }
  }
  if (byTurn.size) {
    let rawTurn = 0
    for (const entry of scanEntries(file)) {
      if (sideChat && entry.forkedFrom) continue
      if ((entry.type === "system" && entry.subtype === "local_command" && entry.content?.startsWith("/") && !isGuiCommandEntry(entry)) || userText(entry) !== null) {
        rawTurn++
        const messages = byTurn.get(rawTurn)
        if (messages && entry.uuid) {
          byAnchor.set(entry.uuid, [...(byAnchor.get(entry.uuid) ?? []), ...messages])
          byTurn.delete(rawTurn)
        }
      }
    }
  }
  for (const message of byTurn.get(0) ?? []) items.push({ kind: "agent", message })
  byTurn.delete(0)
  let interrupted = false
  // Transcripts written without turn_duration records still end a stopped turn as stopped.
  const endInterruptedTurn = () => {
    if (interrupted && currentUserMessageId !== undefined) items.push({ kind: "turn-duration", interrupted })
    interrupted = false
  }
  let recordIndex = 0
  for (const entry of entries) {
    const userId = entry.uuid ?? `${id}:user:${recordIndex}`
    const deliveryOrder = recordedOrder ? recordedOrder.get(userId) ?? recordIndex - Number.MAX_SAFE_INTEGER : undefined
    recordIndex++
    if (entry.isSidechain) continue
    try {
    if (entry.type === "system" && entry.subtype === "compact_boundary") {
      items.push({ kind: "compaction", trigger: entry.compactMetadata?.trigger ?? "auto", preTokens: entry.compactMetadata?.preTokens })
      continue
    }
    if (entry.type === "system" && entry.rewindMetadata && !undoneRewinds.has(entry.uuid ?? "")) {
      // Rewinding to the same point again leaves its marker right after the earlier one; show the cut once.
      if (items.at(-1)?.kind === "rewind") items.pop()
      items.push({ kind: "rewind", filesRestored: entry.rewindMetadata.filesRestored === true, at: entryTime(entry) })
      continue
    }
    if (entry.type === "system" && entry.subtype === "informational" && (entry.tag === "auto_compact_window" || entry.tag === "rejected_images") && typeof entry.content === "string") {
      items.push({ kind: "agent", at: entryTime(entry), message: { type: "system", subtype: "informational", content: entry.content, level: entry.level === "warning" ? "warning" : "notice", tag: entry.tag } })
      continue
    }
    if (entry.type === "system" && entry.subtype === "turn_duration" && typeof entry.durationMs === "number") {
      items.push({ kind: "turn-duration", durationMs: entry.durationMs, interrupted })
      flushTurnDiff()
      interrupted = false
      continue
    }

    if (entry.type === "system" && entry.subtype === "local_command" && entry.content) {
      const output = entry.content.match(/^<local-command-(?:stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>$/)?.[1]
      if (output && !(entry.parentUuid && guiCommandIds.has(entry.parentUuid))) items.push({ kind: "agent", at: entryTime(entry), message: { type: "assistant", message: { content: [{ type: "text", text: output }] }, parent_tool_use_id: null } })
      else if (entry.content.startsWith("/") && !isGuiCommandEntry(entry)) {
        if (currentUserMessageId === undefined) turnNumber++
        currentUserMessageId = entry.uuid ?? currentUserMessageId
        items.push({ kind: "user", id: userId, text: entry.content, sentAt: entryTime(entry), deliveryOrder })
      }
      // The terminal records some commands as a breadcrumb here rather than as a user entry.
      else if (!output && commandLine(entry.content) && !isGuiCommandEntry(entry)) items.push({ kind: "user", id: userId, text: commandLine(entry.content)!, sentAt: entryTime(entry), deliveryOrder })
      continue
    }

    // An API failure is the turn's error, not its answer.
    if (entry.type === "assistant" && entry.isApiErrorMessage) {
      const content = Array.isArray(entry.message?.content) ? entry.message.content : []
      apiError = content.map((block: any) => block?.type === "text" ? block.text : "").join("").trim() || apiError
      continue
    }

    // The CLI puts this after a prompt that never got an answer; it is not a reply.
    if (entry.type === "assistant" && Array.isArray(entry.message?.content) && entry.message.content.length === 1 && entry.message.content[0]?.text === NO_RESPONSE_REQUESTED) continue

    if (entry.type === "assistant") {
      const blocks = (Array.isArray(entry.message?.content) ? entry.message.content : []).filter(
        (b: any) => !(b?.type === "thinking" && !b.thinking),
      )
      const messageId = entry.message?.id
      const last = items[items.length - 1]
      for (const block of blocks) {
        if (block?.type === "tool_use" && typeof block.id === "string") toolUseById.set(block.id, block)
      }
      // The transcript stores one entry per content block; merge them back into one message.
      if (last?.kind === "agent" && last.message.type === "assistant" && messageId && last.messageId === messageId) {
        const content = last.message.message.content
        const at = entryTime(entry)
        last.blockDelivery ??= content.map(() => ({ sentAt: last.at, deliveryOrder: last.deliveryOrder }))
        last.blockDelivery.push(...blocks.map(() => ({ sentAt: at, deliveryOrder })))
        content.push(...blocks)
        last.at = at ?? last.at
      } else {
        items.push({
          kind: "agent",
          messageId,
          at: entryTime(entry),
          deliveryOrder,
          message: { type: "assistant", message: { content: [...blocks] }, parent_tool_use_id: null },
        })
      }
      continue
    }

    const content = entry.message?.content
    // The CLI writes the marker as a string or, after a refused tool call, as a single text block.
    const marker = typeof content === "string" ? content : Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : undefined
    if (entry.type === "user" && typeof marker === "string" && INTERRUPT_MARKER.test(marker.trim())) {
      interrupted = true
      continue
    }

    // The terminal also records command output as a user entry; show it like the system form above.
    const commandOutput = entry.type === "user" && typeof content === "string" && !(entry.parentUuid && guiCommandIds.has(entry.parentUuid))
      ? content.match(/^<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>$/)
      : undefined
    if (commandOutput?.[2]) {
      // A finished /compact already shows as its boundary.
      const last = items.at(-1)
      if (commandOutput[1] === "stdout" && last?.kind === "user" && /^\/compact(?:\s|$)/.test(last.text)) continue
      items.push({ kind: "agent", at: entryTime(entry), message: { type: "assistant", message: { content: [{ type: "text", text: commandOutput[2] }] }, parent_tool_use_id: null } })
      continue
    }

    const text = userText(entry)
    const images = Array.isArray(content) ? content.filter((b: any) => b?.type === "image") : []
    if (text !== null || (entry.type === "user" && !entry.isMeta && !entry.isCompactSummary && images.length)) {
      endInterruptedTurn()
      if (currentUserMessageId !== undefined) flushTurnDiff()
      if (currentUserMessageId === undefined) turnNumber++
      currentUserMessageId = entry.uuid ?? currentUserMessageId
      items.push({ kind: "user", id: userId, sentAt: entryTime(entry), deliveryOrder, text: text ?? "", images: Array.isArray(content) ? images : undefined })
      continue
    }

    if (entry.type === "user" && Array.isArray(content) && content.some((b: any) => b?.type === "tool_result")) {
      const result = entry.toolUseResult as Record<string, any> | undefined
      if (result && typeof result.agentId === "string" && /^[a-zA-Z0-9_-]+$/.test(result.agentId)) {
        const toolResult = content.find((block: any) => block.type === "tool_result")
        const tool = toolResult?.tool_use_id ? toolUseById.get(toolResult.tool_use_id) : undefined
        if (tool && (tool.name === "Agent" || tool.name === "Task")) {
          await restoreAgentHistory(items, cwd, id, tool, result, toolResult.is_error === true, restoredAgents)
        }
      }
      items.push({
        kind: "agent",
        at: entryTime(entry),
        message: {
          type: "user",
          message: {
            content: content.map((block: any) =>
              block?.type === "tool_result"
                ? { ...block, tool_use_result: entry.mcpMeta ? { content: entry.toolUseResult, ...entry.mcpMeta } : entry.toolUseResult }
                : block,
            ) as ContentBlock[],
          },
          parent_tool_use_id: null,
        },
      })
    }
    } finally {
      for (const message of (entry.uuid ? byAnchor.get(entry.uuid) : undefined) ?? []) items.push({ kind: "agent", message })
      if (entry.type === "user" && userText(entry) !== null) {
        for (const message of byTurn.get(turnNumber) ?? []) items.push({ kind: "agent", message })
        byTurn.delete(turnNumber)
      }
    }
  }
  endInterruptedTurn()
  flushTurnDiff()
  // The CLI records /compact after its new boundary; show the action before its outcome.
  for (let i = 0; i < items.length - 1; i++) {
    const boundary = items[i]!, command = items[i + 1]!
    if (boundary.kind === "compaction" && boundary.trigger === "manual" && command.kind === "user" && /^\/compact(?:\s|$)/.test(command.text)) {
      items[i] = command
      items[++i] = boundary
    }
  }
  return { items, contextUsage: await transcriptContextUsage(chain) }
}
