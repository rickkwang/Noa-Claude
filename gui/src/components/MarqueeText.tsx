import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { isWindowResizing, onWindowResizeSettled } from "../lib/windowResize"

// Codex-style scroll speed: 2em per second after a 0.35s hold.
const SPEED_EM_PER_SECOND = 2
const HOLD_SECONDS = 0.35

type Overflow = { distance: number; seconds: number }

// Share a single ResizeObserver across all MarqueeText rows and batch measurements into one rAF,
// deferring per-row layout reads until an active OS window resize settles.
const marqueeCallbacks = new WeakMap<Element, () => void>()
const pendingMeasures = new Set<() => void>()
let batchFrame = 0
let sharedObserver: ResizeObserver | undefined
let settleSubscribed = false

function flushMarqueeBatch() {
  batchFrame = 0
  if (isWindowResizing()) return
  const tasks = [...pendingMeasures]
  pendingMeasures.clear()
  for (const fn of tasks) fn()
}

function scheduleMarqueeMeasure(fn: () => void) {
  pendingMeasures.add(fn)
  if (isWindowResizing()) return
  if (!batchFrame) batchFrame = requestAnimationFrame(flushMarqueeBatch)
}

function getSharedMarqueeObserver(): ResizeObserver {
  if (!settleSubscribed) {
    settleSubscribed = true
    onWindowResizeSettled(() => {
      if (pendingMeasures.size && !batchFrame) batchFrame = requestAnimationFrame(flushMarqueeBatch)
    })
  }
  return (sharedObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      const cb = marqueeCallbacks.get(entry.target)
      if (cb) scheduleMarqueeMeasure(cb)
    }
  }))
}

// Single-line text that fades at the edges when it overflows and, while an ancestor `.group` is hovered,
// scrolls once to its end. The scroll itself lives in CSS (`.noa-marquee`).
export function MarqueeText({ children, className = "" }: { children: ReactNode; className?: string }) {
  const viewport = useRef<HTMLSpanElement>(null)
  const content = useRef<HTMLSpanElement>(null)
  const fontSizeRef = useRef<number | undefined>(undefined)
  const [overflow, setOverflow] = useState<Overflow | null>(null)

  useLayoutEffect(() => {
    const view = viewport.current
    const text = content.current
    if (!view || !text) return
    const measure = () => {
      const distance = text.getBoundingClientRect().width - view.getBoundingClientRect().width
      if (distance < 1) return setOverflow((prev) => (prev === null ? prev : null))
      const fontSize = (fontSizeRef.current ??= Number.parseFloat(getComputedStyle(text).fontSize) || 13)
      const seconds = distance / (fontSize * SPEED_EM_PER_SECOND)
      setOverflow((prev) => (prev && prev.distance === distance && prev.seconds === seconds ? prev : { distance, seconds }))
    }
    measure()
    const observer = getSharedMarqueeObserver()
    marqueeCallbacks.set(view, measure)
    marqueeCallbacks.set(text, measure)
    observer.observe(view)
    observer.observe(text)
    return () => {
      pendingMeasures.delete(measure)
      marqueeCallbacks.delete(view)
      marqueeCallbacks.delete(text)
      observer.unobserve(view)
      observer.unobserve(text)
    }
  }, [children])

  return (
    <span
      ref={viewport}
      className={`noa-marquee ${overflow ? "is-overflowing" : ""} ${className}`}
      style={overflow ? ({ "--marquee-distance": `${overflow.distance}px`, "--marquee-duration": `${overflow.seconds}s`, "--marquee-hold": `${HOLD_SECONDS}s` } as React.CSSProperties) : undefined}
      data-marquee-overflowing={overflow ? "" : undefined}
    >
      <span className="noa-marquee-clip">
        <span className="noa-marquee-track">
          <span ref={content} className="noa-marquee-content">{children}</span>
        </span>
      </span>
    </span>
  )
}
