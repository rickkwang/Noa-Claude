import { query } from "../api"
import { initialState, reducer, type AgentTask, type Turn } from "./reducer"
import type { ContextUsage, HistoryItem } from "./protocol"

export type CachedSessionHistory = {
  turns: Turn[]
  historyBefore?: number
  tasks: AgentTask[]
  contextUsage?: ContextUsage
}

const CONTEXT_STORAGE_KEY = "noa-agent.contextUsage"
const MAX_STORED_CONTEXT = 32
const contextCache = new Map<string, ContextUsage>()
let contextLoaded = false

function loadStoredContext() {
  if (contextLoaded) return
  contextLoaded = true
  try {
    const raw = JSON.parse(localStorage.getItem(CONTEXT_STORAGE_KEY) ?? "null")
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (Array.isArray(item) && typeof item[0] === "string" && item[1] && typeof item[1].totalTokens === "number" && typeof item[1].maxTokens === "number" && typeof item[1].percentage === "number") {
          contextCache.set(item[0], item[1] as ContextUsage)
        }
      }
    }
  } catch {}
}

function persistStoredContext() {
  try {
    const compact: [string, ContextUsage][] = []
    for (const [k, u] of contextCache) {
      compact.push([k, {
        totalTokens: u.totalTokens,
        maxTokens: u.maxTokens,
        percentage: u.percentage,
        model: u.model,
        ...(u.rawMaxTokens !== undefined ? { rawMaxTokens: u.rawMaxTokens } : {}),
        ...(u.modelMaxTokens !== undefined ? { modelMaxTokens: u.modelMaxTokens } : {}),
        ...(u.autocompactSource !== undefined ? { autocompactSource: u.autocompactSource } : {}),
        ...(u.isAutoCompactEnabled !== undefined ? { isAutoCompactEnabled: u.isAutoCompactEnabled } : {}),
        ...(u.autoCompactThreshold !== undefined ? { autoCompactThreshold: u.autoCompactThreshold } : {}),
      }])
    }
    localStorage.setItem(CONTEXT_STORAGE_KEY, JSON.stringify(compact.slice(-MAX_STORED_CONTEXT)))
  } catch {}
}

export function readCachedContextUsage(cwd: string | undefined, id: string | undefined): ContextUsage | undefined {
  const key = keyOf(cwd, id)
  if (!key) return undefined
  loadStoredContext()
  const entry = contextCache.get(key)
  if (!entry) return undefined
  contextCache.delete(key)
  contextCache.set(key, entry)
  return entry
}

export function writeCachedContextUsage(cwd: string | undefined, id: string | undefined, usage: ContextUsage | undefined) {
  const key = keyOf(cwd, id)
  if (!key || !usage || !(usage.maxTokens > 0)) return
  loadStoredContext()
  if (contextCache.get(key) === usage) return
  contextCache.delete(key)
  contextCache.set(key, usage)
  while (contextCache.size > MAX_CACHED_SESSIONS) {
    const oldest = contextCache.keys().next().value
    if (oldest !== undefined) contextCache.delete(oldest)
  }
  const history = cache.get(key)
  if (history) history.contextUsage = usage
  persistStoredContext()
}

const MAX_CACHED_SESSIONS = 64
const cache = new Map<string, CachedSessionHistory>()
const inflight = new Map<string, Promise<CachedSessionHistory | undefined>>()
// Prefetches that cached nothing (failed, empty, or no turns), so a drag doesn't refetch on every pointer move.
const PREFETCH_RETRY_MS = 10_000
const emptyPrefetches = new Map<string, number>()

function keyOf(cwd: string | undefined, id: string | undefined) {
  return cwd && id ? `${cwd}\0${id}` : undefined
}

export function readCachedHistory(cwd: string | undefined, id: string | undefined): CachedSessionHistory | undefined {
  const key = keyOf(cwd, id)
  if (!key) return undefined
  const entry = cache.get(key)
  if (!entry) return undefined
  // Refresh LRU order.
  cache.delete(key)
  cache.set(key, entry)
  const usage = entry.contextUsage ?? readCachedContextUsage(cwd, id)
  return usage && usage !== entry.contextUsage ? { ...entry, contextUsage: usage } : entry
}

export function writeCachedHistory(cwd: string | undefined, id: string | undefined, entry: CachedSessionHistory) {
  const key = keyOf(cwd, id)
  if (!key || entry.turns.length === 0) return
  emptyPrefetches.delete(key)
  const usage = entry.contextUsage ?? cache.get(key)?.contextUsage ?? readCachedContextUsage(cwd, id)
  const merged: CachedSessionHistory = {
    turns: entry.turns,
    historyBefore: entry.historyBefore,
    tasks: entry.tasks,
    ...(usage ? { contextUsage: usage } : {}),
  }
  cache.delete(key)
  cache.set(key, merged)
  while (cache.size > MAX_CACHED_SESSIONS) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

// Loads and caches a session's history over HTTP, sharing any already-in-flight hover/pointerdown prefetch.
export function loadCachedHistory(cwd: string, id: string): Promise<CachedSessionHistory | undefined> {
  const key = keyOf(cwd, id)
  if (!key) return Promise.resolve(undefined)
  const hit = readCachedHistory(cwd, id)
  if (hit) return Promise.resolve(hit)
  const existing = inflight.get(key)
  if (existing) return existing
  if (Date.now() - (emptyPrefetches.get(key) ?? -Infinity) < PREFETCH_RETRY_MS) return Promise.resolve(undefined)
  const promise = fetch(`/api/session-history${query(cwd)}&id=${encodeURIComponent(id)}`)
    .then(async (res): Promise<CachedSessionHistory | undefined> => {
      if (!res.ok) return undefined
      const data = (await res.json()) as { items?: HistoryItem[]; before?: number; contextUsage?: ContextUsage }
      const prevUsage = readCachedContextUsage(cwd, id)
      if (data.contextUsage && (!prevUsage || prevUsage.totalTokens !== data.contextUsage.totalTokens)) {
        writeCachedContextUsage(cwd, id, data.contextUsage)
      }
      // A live session may have populated the cache while the response was in flight.
      const latest = cache.get(key)
      if (latest) return latest
      if (!Array.isArray(data.items) || data.items.length === 0) return undefined
      const restored = reducer(initialState, { type: "history", items: data.items, before: data.before ?? 0 })
      const usage = readCachedContextUsage(cwd, id) ?? data.contextUsage
      const entry: CachedSessionHistory = {
        turns: restored.turns,
        historyBefore: restored.historyBefore,
        tasks: restored.tasks,
        ...(usage ? { contextUsage: usage } : {}),
      }
      writeCachedHistory(cwd, id, entry)
      return entry.turns.length ? entry : undefined
    })
    .catch(() => undefined)
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key)
      if (!cache.has(key)) {
        emptyPrefetches.set(key, Date.now())
        if (emptyPrefetches.size > MAX_CACHED_SESSIONS) emptyPrefetches.delete(emptyPrefetches.keys().next().value!)
      }
    })
  inflight.set(key, promise)
  return promise
}

// Pre-warms both the server's history cache and the client's parsed turn cache while hovering, dragging, or idle.
export function prefetchSessionHistory(cwd: string, id: string): void {
  void loadCachedHistory(cwd, id)
}
