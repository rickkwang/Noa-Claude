import { useCallback, useEffect, useRef, useSyncExternalStore } from "react"
import { query } from "../api"

export interface WorkspaceChange {
  path: string
  oldPath?: string
  status: string
  additions: number
  deletions: number
  binary: boolean
}

export interface WorkspaceChangesSnapshot {
  isGit: boolean
  branch: string
  files: WorkspaceChange[]
  additions: number
  deletions: number
}

interface WorkspaceChangesState {
  data?: WorkspaceChangesSnapshot
  error?: string
}

interface Entry {
  snapshot: WorkspaceChangesState
  listeners: Set<() => void>
  timer?: ReturnType<typeof setInterval>
  controller?: AbortController
  pending?: Promise<boolean>
  queued?: Promise<boolean>
  lastRaw?: string
}

const POLL_MS = 3000
const EMPTY: WorkspaceChangesState = {}
const entries = new Map<string, Entry>()

function keyOf(cwd: string, scope: string) {
  return `${cwd}\0${scope}`
}

function notify(entry: Entry) {
  for (const listener of entry.listeners) listener()
}

function fetchEntry(cwd: string, scope: string, entry: Entry): Promise<boolean> {
  if (entry.pending) return entry.pending
  const controller = new AbortController()
  entry.controller = controller
  const params = new URLSearchParams({ scope })
  const sep = cwd ? "&" : "?"
  return entry.pending = fetch(`/api/changes${query(cwd)}${sep}${params}`, { signal: controller.signal })
    .then(async (response) => {
      const text = await response.text()
      if (controller.signal.aborted) return false
      if (response.ok && entry.lastRaw === text && !entry.snapshot.error) return true
      let body: WorkspaceChangesSnapshot & { error?: string }
      try { body = JSON.parse(text) }
      catch { throw new Error(response.ok ? "Invalid workspace changes" : `HTTP ${response.status}`) }
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`)
      if (!Array.isArray(body?.files)) throw new Error("Invalid workspace changes")
      entry.lastRaw = text
      entry.snapshot = { data: body }
      notify(entry)
      return true
    })
    .catch((e: Error) => {
      if (controller.signal.aborted || entry.snapshot.error === e.message) return false
      entry.lastRaw = undefined
      entry.snapshot = { data: entry.snapshot.data, error: e.message }
      notify(entry)
      return false
    })
    .finally(() => {
      entry.pending = undefined
      entry.controller = undefined
    })
}

function getOrCreate(cwd: string, scope: string): Entry {
  const k = keyOf(cwd, scope)
  let entry = entries.get(k)
  if (!entry) {
    entry = { snapshot: EMPTY, listeners: new Set() }
    entries.set(k, entry)
  }
  return entry
}

export async function refreshWorkspaceChanges(cwd: string, scope = "all") {
  const entry = entries.get(keyOf(cwd, scope))
  if (!entry?.listeners.size) return false
  // Coalesce subscribers in the same render, but wait out any pre-write poll.
  return entry.queued ??= (entry.pending ?? Promise.resolve()).then(() => {
    entry.queued = undefined
    return entry.listeners.size > 0 && fetchEntry(cwd, scope, entry)
  })
}

// Shared, ref-counted `/api/changes` subscriber so OverviewPanel and WorkspaceFiles never duplicate 3s polls.
export function useWorkspaceChanges(cwd: string, scope: string, active: boolean, refreshKey = 0): WorkspaceChangesState {
  const lastRefreshKey = useRef(refreshKey)
  useEffect(() => {
    if (lastRefreshKey.current === refreshKey) return
    lastRefreshKey.current = refreshKey
    if (active) refreshWorkspaceChanges(cwd, scope)
  }, [cwd, scope, active, refreshKey])

  const subscribe = useCallback((listener: () => void) => {
    if (!active) return () => {}
    const k = keyOf(cwd, scope)
    const entry = getOrCreate(cwd, scope)
    const first = entry.listeners.size === 0
    entry.listeners.add(listener)
    if (first) {
      fetchEntry(cwd, scope, entry)
      entry.timer = setInterval(() => {
        if (document.visibilityState === "visible") fetchEntry(cwd, scope, entry)
      }, POLL_MS)
    }
    return () => {
      entry.listeners.delete(listener)
      if (entry.listeners.size === 0) {
        clearInterval(entry.timer)
        entry.timer = undefined
        entry.controller?.abort()
        entry.controller = undefined
        entries.delete(k)
      }
    }
  }, [cwd, scope, active])

  const getSnapshot = useCallback(
    () => (active ? entries.get(keyOf(cwd, scope))?.snapshot ?? EMPTY : EMPTY),
    [cwd, scope, active],
  )

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY)
}
