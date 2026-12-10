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

export interface WorkspaceChangesState {
  data?: WorkspaceChangesSnapshot
  error?: string
  seq: number
}

interface Entry {
  snapshot: WorkspaceChangesState
  listeners: Set<() => void>
  timer?: ReturnType<typeof setInterval>
  controller?: AbortController
  inFlight: boolean
  queuedRefresh: boolean
  lastRaw?: string
}

const POLL_MS = 3000
const EMPTY: WorkspaceChangesState = { seq: 0 }
const entries = new Map<string, Entry>()

function keyOf(cwd: string, scope: string) {
  return `${cwd}\0${scope}`
}

function notify(entry: Entry) {
  for (const listener of entry.listeners) listener()
}

function fetchEntry(cwd: string, scope: string, entry: Entry, explicit = false) {
  if (entry.inFlight) {
    if (explicit) entry.queuedRefresh = true
    return
  }
  entry.inFlight = true
  entry.queuedRefresh = false
  const controller = new AbortController()
  entry.controller = controller
  const params = new URLSearchParams({ scope })
  const sep = cwd ? "&" : "?"
  fetch(`/api/changes${query(cwd)}${sep}${params}`, { signal: controller.signal })
    .then(async (response) => {
      const text = await response.text()
      let body: unknown = {}
      try { body = text ? JSON.parse(text) : {} } catch { /* Invalid JSON falls through to error check. */ }
      if (!response.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${response.status}`)
      if (controller.signal.aborted) return
      if (entry.lastRaw === text && entry.snapshot.error === undefined) return
      entry.lastRaw = text
      entry.snapshot = { data: body as WorkspaceChangesSnapshot, error: undefined, seq: entry.snapshot.seq + 1 }
      notify(entry)
    })
    .catch((e: Error) => {
      if (controller.signal.aborted) return
      if (entry.snapshot.error === e.message) return
      entry.lastRaw = undefined
      entry.snapshot = { data: entry.snapshot.data, error: e.message, seq: entry.snapshot.seq + 1 }
      notify(entry)
    })
    .finally(() => {
      entry.inFlight = false
      if (entry.controller === controller) entry.controller = undefined
      if (entry.queuedRefresh && entry.listeners.size > 0) {
        entry.queuedRefresh = false
        fetchEntry(cwd, scope, entry)
      }
    })
}

function getOrCreate(cwd: string, scope: string): Entry {
  const k = keyOf(cwd, scope)
  let entry = entries.get(k)
  if (!entry) {
    entry = { snapshot: EMPTY, listeners: new Set(), inFlight: false, queuedRefresh: false }
    entries.set(k, entry)
  }
  return entry
}

export function refreshWorkspaceChanges(cwd: string, scope = "all") {
  const entry = entries.get(keyOf(cwd, scope))
  if (entry && entry.listeners.size > 0) fetchEntry(cwd, scope, entry, true)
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
