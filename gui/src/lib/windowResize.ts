// Imperative window-resize tracker so layout-heavy observers and CSS transitions
// can pause during live OS window drags without triggering React re-renders.
const SETTLE_MS = 140
const settleListeners = new Set<() => void>()
let resizing = false
let dockMotionActive = false
let settleTimer: ReturnType<typeof setTimeout> | undefined
let installed = false

function notifyIfSettled() {
  if (resizing || dockMotionActive) return
  for (const listener of settleListeners) listener()
}

function ensureInstalled() {
  if (installed || typeof window === "undefined") return
  installed = true
  window.addEventListener(
    "resize",
    () => {
      if (!resizing) {
        resizing = true
        if (typeof document !== "undefined") {
          document.documentElement.dataset.windowResizing = "true"
        }
      }
      if (settleTimer !== undefined) clearTimeout(settleTimer)
      settleTimer = setTimeout(() => {
        settleTimer = undefined
        resizing = false
        if (typeof document !== "undefined") {
          delete document.documentElement.dataset.windowResizing
        }
        notifyIfSettled()
      }, SETTLE_MS)
    },
    { passive: true },
  )
}

export function isWindowResizing(): boolean {
  ensureInstalled()
  return resizing || dockMotionActive
}

export function setDockMotionActive(active: boolean): void {
  if (dockMotionActive === active) return
  dockMotionActive = active
  if (!active) notifyIfSettled()
}

export function onWindowResizeSettled(listener: () => void): () => void {
  ensureInstalled()
  settleListeners.add(listener)
  return () => {
    settleListeners.delete(listener)
  }
}
