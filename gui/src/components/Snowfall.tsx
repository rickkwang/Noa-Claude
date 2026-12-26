import { useEffect, useRef, type RefObject } from "react"
import { prefersStillMotion } from "../lib/holidayLetter"
import { COLS, isSnow, ROWS, SnowOnClawd, type Pixel } from "../lib/snowClawd"
import { catchSnow, setSnowOff, startSnowfall, useSnowOff, type SnowCatcher } from "../lib/snowfall"
import { TITLEBAR_ACTION_ICON_SIZE } from "./TopBar"
import { resolveIconSize } from "../lib/icons"

// Fills the new-task page up through the titlebar band, behind everything on it.
export function Snowfall() {
  const ref = useRef<HTMLCanvasElement>(null)
  const off = useSnowOff()
  useEffect(() => {
    const host = ref.current?.parentElement?.parentElement
    if (off || !ref.current || !host) return
    return startSnowfall(ref.current, {
      host,
      card: ".noa-agent-input",
      clear: "[data-titlebar] button, .noa-titlebar-caption, .noa-titlebar-actions button, .noa-new-task-head h1, .noa-stats-toggle, .noa-composer-column [data-footer-control], .noa-composer-column [role='alert']",
      still: prefersStillMotion(),
    })
  }, [off])
  if (off) return null
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 top-[-44px] -z-10 overflow-hidden">
      <canvas ref={ref} data-snowfall="" className="absolute left-0 top-0 max-w-none" />
    </div>
  )
}

export function SnowToggle() {
  const off = useSnowOff()
  const label = off ? "Turn snow on" : "Turn snow off"
  const size = resolveIconSize(TITLEBAR_ACTION_ICON_SIZE)
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() => setSnowOff(!off)}
      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--noa-highlight-radius)] text-[var(--icon-ink,#52514E)] transition-colors hover:bg-[var(--noa-highlight-fill)] hover:text-[var(--text-primary,#2D2D2B)]"
    >
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {[0, 60, 120].map((angle) => <path key={angle} transform={`rotate(${angle} 8 8)`} d="M8 2v12M6.4 2.9 8 4.5l1.6-1.6M6.4 13.1 8 11.5l1.6 1.6" />)}
        {off && <path d="M2.5 2.5l11 11" strokeWidth="1.4" />}
      </svg>
    </button>
  )
}

// Room above him for what falls on his head and flies off it.
const SKY = 14

let brushOff: (() => boolean) | undefined
// Has him shake off the snow he carries; false when there is none.
export const brushSnowOff = () => brushOff?.() ?? false

// Snow on Clawd's head while he stands as his resting sprite, which is `sprite`; its falling flakes are the page's.
export function SnowCap({ cell, sprite, isStill }: { cell: number; sprite: RefObject<HTMLElement | null>; isStill: () => boolean }) {
  const ref = useRef<SVGSVGElement>(null)
  const off = useSnowOff()
  // Whole pixels, or the browser would round the drawing off the sprite.
  const width = 2 * Math.ceil(COLS * cell / 2)
  const height = Math.ceil((ROWS + SKY) * cell)
  const still = useRef(isStill)
  still.current = isStill

  useEffect(() => {
    const svg = ref.current
    if (off || !svg) return
    const snow = new SnowOnClawd()
    let drawn = ""
    const show = (pixels: Pixel[], replacesSprite: boolean) => {
      const paths = new Map<string, string>()
      for (const { x, y, ink, alpha = 1 } of pixels) {
        const key = `fill="${ink}" opacity="${alpha.toFixed(2)}"`
        paths.set(key, `${paths.get(key) ?? ""}M${COLS - 1 - x} ${y}h1v1h-1z`)
      }
      const markup = Array.from(paths, ([key, d]) => `<path ${key} d="${d}"/>`).join("")
      if (markup !== drawn) svg.innerHTML = drawn = markup
      if (sprite.current) sprite.current.style.opacity = replacesSprite ? "0" : ""
    }
    const leave = () => {
      snow.leave()
      show([], false)
    }
    const catching: SnowCatcher = (frames, storm) => {
      if (!still.current()) {
        leave()
        return []
      }
      const { pixels, isResting, flying } = snow.advance(frames, storm)
      // At rest he is the sprite itself; only the snow is added.
      show(isResting ? pixels.filter(({ ink }) => isSnow(ink)) : pixels, !isResting)
      const { left, bottom, width: across } = svg.getBoundingClientRect()
      const middle = left + across / 2
      return flying.map(({ x, y }) => ({ x: middle + (COLS / 2 - x) * cell, y: bottom - (ROWS - y) * cell }))
    }
    const release = prefersStillMotion() ? undefined : catchSnow(catching, leave)
    const brush = () => still.current() && snow.brush()
    brushOff = brush
    return () => {
      release?.()
      if (brushOff === brush) brushOff = undefined
      leave()
    }
  }, [off, cell, sprite])

  if (off) return null
  return <svg ref={ref} data-snow-cap="" aria-hidden="true" width={width} height={height} viewBox={`${(COLS - width / cell) / 2} ${ROWS - height / cell} ${width / cell} ${height / cell}`} shapeRendering="crispEdges" className="pointer-events-none absolute bottom-0 left-1/2 max-w-none overflow-visible" style={{ marginLeft: -width / 2 }} />
}
