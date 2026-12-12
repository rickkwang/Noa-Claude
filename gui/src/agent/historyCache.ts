import { query } from "../api"
import { initialState, reducer, type AgentTask, type Turn } from "./reducer"
import type { HistoryItem } from "./protocol"

export type CachedSessionHistory = {
  turns: Turn[]
  historyBefore?: number
  tasks: AgentTask[]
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
  return entry
}

export function writeCachedHistory(cwd: string | undefined, id: string | undefined, entry: CachedSessionHistory) {
  const key = keyOf(cwd, id)
  if (!key || entry.turns.length === 0) return
  emptyPrefetches.delete(key)
  cache.delete(key)
  cache.set(key, entry)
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
      const data = (await res.json()) as { items?: HistoryItem[]; before?: number }
      // A live session may have populated the cache while the response was in flight.
      const latest = cache.get(key)
      if (latest) return latest
      if (!Array.isArray(data.items) || data.items.length === 0) return undefined
      const restored = reducer(initialState, { type: "history", items: data.items, before: data.before ?? 0 })
      const entry: CachedSessionHistory = {
        turns: restored.turns,
        historyBefore: restored.historyBefore,
        tasks: restored.tasks,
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
