import { useCallback, useEffect, useState } from "react"

// The width is remembered per viewer; a missing value falls back to the default, and a saved one that the current
// bounds no longer allow is clamped, so raising a minimum does not reset the column to the default.
export function usePanelWidth(storageKey: string, defaultWidth: number, minimumWidth: number, maximumWidth: number) {
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey))
      if (!Number.isFinite(saved) || localStorage.getItem(storageKey) === null) return defaultWidth
      return Math.max(minimumWidth, Math.min(maximumWidth, saved))
    } catch {
      return defaultWidth
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, String(width))
    } catch {
      // Storage unavailable: the width still applies for this session.
    }
  }, [storageKey, width])

  const set = useCallback(
    (next: number) => setWidth(Math.round(Math.max(minimumWidth, Math.min(maximumWidth, next)))),
    [minimumWidth, maximumWidth],
  )

  return { width, set }
}
