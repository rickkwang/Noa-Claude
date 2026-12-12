import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type PointerEvent as ReactPointerEvent, type RefObject, type SetStateAction } from "react"
import type { Turn } from "../agent/reducer"
import type { TurnDiff } from "../agent/protocol"
import type { RightTab } from "../lib/panePrefs"

export type TurnDiffState = { diff: TurnDiff; path?: string; key: number }

// Shared between the primary pane (App.tsx) and SplitPane.tsx: tracks the latest turn diff while the Changes tab is open.
export function useTurnDiffSync({
  turns,
  liveDiff,
  rightOpen,
  rightTab,
  setTurnDiff,
  resetOnNewUser = false,
}: {
  turns: Turn[]
  liveDiff: TurnDiff | undefined
  rightOpen: boolean
  rightTab: RightTab
  setTurnDiff: Dispatch<SetStateAction<TurnDiffState | undefined>>
  resetOnNewUser?: boolean
}) {
  const { lastUserId, currentTurnDiff } = useMemo(() => {
    let lastUserIdx = -1
    let lastId: string | undefined
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i]?.role === "user") {
        lastUserIdx = i
        lastId = turns[i]!.id
        break
      }
    }
    let diff: TurnDiff | undefined
    for (let i = turns.length - 1; i > lastUserIdx; i--) {
      const turn = turns[i]
      if (turn?.role === "assistant" && turn.diff) {
        diff = turn.diff
        break
      }
    }
    return { lastUserId: lastId, currentTurnDiff: diff }
  }, [turns])

  const lastUserIdRef = useRef(lastUserId)
  useEffect(() => {
    if (!resetOnNewUser || lastUserIdRef.current === lastUserId) return
    lastUserIdRef.current = lastUserId
    setTurnDiff(undefined)
  }, [lastUserId, resetOnNewUser, setTurnDiff])

  useEffect(() => {
    if (!rightOpen || rightTab !== "changes") return
    const diff = liveDiff ?? currentTurnDiff
    if (!diff) return
    setTurnDiff((current) => {
      if (!diff.files.length) return current?.diff.turnIndex === diff.turnIndex ? undefined : current
      if (current && current.diff.turnIndex !== undefined && current.diff.turnIndex !== diff.turnIndex) return current
      const key = current && current.diff.turnIndex === diff.turnIndex ? current.key : Date.now()
      return { diff, path: current?.path, key }
    })
  }, [liveDiff, currentTurnDiff, rightOpen, rightTab, setTurnDiff])
}

// Tracks an element's offsetHeight via a single ResizeObserver.
export function useElementHeight(ref: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight))
    observer.observe(el, { box: "border-box" })
    setHeight(el.offsetHeight)
    return () => observer.disconnect()
  }, [ref])
  return height
}

// Unifies pointer-capture lifecycle for split-pane column, row, and corner resize handles.
export function startSplitResizeDrag(
  event: ReactPointerEvent<HTMLElement>,
  host: HTMLElement,
  draggingRef: MutableRefObject<boolean>,
  bodyFlag: string,
  onMove: (e: PointerEvent) => void,
  onEnd: () => void,
) {
  const handle = event.currentTarget
  handle.setPointerCapture(event.pointerId)
  draggingRef.current = true
  handle.dataset.resizing = "true"
  document.body.dataset.paneDragging = bodyFlag
  host.setAttribute("data-pane-resizing", "")
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    handle.removeEventListener("pointermove", onMove)
    handle.removeEventListener("pointerup", end)
    handle.removeEventListener("pointercancel", end)
    handle.removeEventListener("lostpointercapture", end)
    delete handle.dataset.resizing
    delete document.body.dataset.paneDragging
    draggingRef.current = false
    host.removeAttribute("data-pane-resizing")
    onEnd()
  }
  handle.addEventListener("pointermove", onMove)
  handle.addEventListener("pointerup", end)
  handle.addEventListener("pointercancel", end)
  handle.addEventListener("lostpointercapture", end)
}
