import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react"
import { createPortal } from "react-dom"
import { collectEdition, composeEdition, LETTER_FRAME_MS, LETTER_SEQUENCES, peakHourLabel, prefersStillMotion, QUICK_SPEED, type LetterEdition } from "../lib/holidayLetter"
import { coffeePicture, stampPicture, STAMPS } from "../lib/letterArt"
import { LETTER_PIXELS } from "../lib/letterFrames"
import { fetchStats, type StatsSummary } from "../api"
import { X } from "../lib/icons"
import { PIXEL_SCALE } from "../lib/clawdDrag"
import "../styles/mascot-letter.css"

// Where the envelope sits in Clawd's hands on the pixel grid.
const HELD = { x: 11, y: -14, width: 12, height: 8 }

// The sprite is centred on the mascot's button and stands on its bottom edge.
export function heldEnvelopeRect(button: DOMRect): DOMRect {
  const left = button.left + (button.width - 24 * PIXEL_SCALE) / 2
  return new DOMRect(left + HELD.x * PIXEL_SCALE, button.bottom + (HELD.y - 16) * PIXEL_SCALE, HELD.width * PIXEL_SCALE, HELD.height * PIXEL_SCALE)
}

export function LetterSprite({ sequence, onDone, speed = 1, loop = false }: { sequence: keyof typeof LETTER_SEQUENCES; onDone?: () => void; speed?: number; loop?: boolean }) {
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(sequence)
  const done = useRef(onDone)
  done.current = onDone
  if (playing !== sequence) {
    setPlaying(sequence)
    setStep(0)
  }
  const frames = LETTER_SEQUENCES[sequence]
  useEffect(() => {
    if (playing !== sequence) return
    const last = step >= frames.length - 1
    // Unless looping, the last frame is held and the end is reported once. Nothing moves while the window is not focused.
    let timer: ReturnType<typeof setTimeout>
    const advance = () => {
      if (!document.hasFocus()) timer = setTimeout(advance, LETTER_FRAME_MS)
      else if (!last) setStep(step + 1)
      else if (loop) setStep(0)
      else done.current?.()
    }
    timer = setTimeout(advance, LETTER_FRAME_MS / speed)
    return () => clearTimeout(timer)
  }, [step, sequence, playing, frames, speed, loop])
  const pixels = LETTER_PIXELS[frames[Math.min(step, frames.length - 1)]!]!
  return (
    <svg aria-hidden="true" viewBox="0 0 24 16" width={24 * PIXEL_SCALE} height={16 * PIXEL_SCALE} shapeRendering="crispEdges" className="block overflow-visible">
      {Object.entries(pixels).flatMap(([fill, rects]) => rects.split(" ").map((rect) => {
        const [x, y, width, height] = rect.split(",").map(Number)
        return <rect key={`${fill}:${rect}`} x={x} y={y} width={width} height={height} fill={fill} />
      }))}
    </svg>
  )
}

// Soft shading that follows a shape: stacked strokes whose widths and opacities approximate a blur.
const BLUR_STEPS = [1.53, .89, .49, .16, -.16, -.49, -.89, -1.53]
type Shade = { spread: number; blur: number; alpha: number }

function Shape({ d, className, shades = [] }: { d: string; className?: string; shades?: Shade[] }) {
  return (
    <svg viewBox="0 0 528 384" preserveAspectRatio="none" className={`noa-letter-shape ${className ?? ""}`}>
      {shades.flatMap(({ spread, blur, alpha }) => BLUR_STEPS.map((offset, index) => (
        <path key={`${spread}:${blur}:${offset}`} d={d} className="noa-letter-shade" strokeWidth={2 * Math.max(0, spread + blur * offset)} strokeOpacity={alpha / (BLUR_STEPS.length - index * alpha)} />
      )))}
      <path d={d} />
    </svg>
  )
}

const FLAP = "M4 0H524C526.667 0 528 2 528 6L300 216C276 236 252 236 228 216L0 6C0 2 1.333 0 4 0Z"
const BOTTOM_FOLD = "M0 384V376C5.333 372 10.667 367 16 361L224 158C236 147.333 248.667 142 262 142H266C279.333 142 292 147.333 304 158L512 361C517.333 367 522.667 372 528 376V384Z"

function Envelope({ to, stamp }: { to: string; stamp?: string }) {
  const [now] = useState(() => new Date())
  return (
    <div aria-hidden="true" className="contents">
      <div className="noa-letter-envelope noa-letter-outer" />
      <div className="noa-letter-envelope noa-letter-inside">
        <Shape d="M0 0H528V4L312 173H216L0 4Z" />
        <Shape d="M14 0H514V15L312 173H216L14 15Z" className="noa-letter-lining" />
      </div>
      <div className="noa-letter-envelope noa-letter-pocket">
        <Shape d="M9 7L216 166L224 158C247 137 281 137 304 158L312 166L519 7" className="noa-letter-seams" shades={[{ spread: 2, blur: 1, alpha: .1 }, { spread: 3, blur: 6, alpha: .1 }]} />
        <Shape d="M0 4C0 1.333 1 .667 3 2L216 166L264 214L0 384ZM528 4C528 1.333 527 .667 525 2L312 166L264 214L528 384Z" className="noa-letter-sides" />
        <Shape d="M0 4C0 1.333 1 .667 3 2L216 166M528 4C528 1.333 527 .667 525 2L312 166" className="noa-letter-seams" />
        <div className="noa-letter-folds">
          <Shape d={BOTTOM_FOLD} className="noa-letter-bottom-fold" shades={[{ spread: 1, blur: 2.5, alpha: .12 }]} />
        </div>
      </div>
      <div className="noa-letter-envelope noa-letter-cast">
        <Shape d="M54 27H474L286 201C272 213 256 213 242 201Z" shades={[{ spread: 21, blur: 11.3, alpha: 1 }]} />
      </div>
      <div className="noa-letter-envelope noa-letter-flap">
        <div>
          <div><Shape d={FLAP} shades={[{ spread: .6, blur: 1, alpha: .2 }]} /></div>
          <div className="noa-letter-flap-inside">
            <Shape d={FLAP} shades={[{ spread: .5, blur: .6, alpha: .25 }, { spread: 0, blur: 6, alpha: .08 }]} />
            <div className="noa-letter-liner" />
          </div>
        </div>
      </div>
      <div className="noa-letter-envelope noa-letter-address">
        <div className="noa-letter-stamp" style={stamp ? { "--stamp-picture": stamp } as CSSProperties : undefined} />
        <svg viewBox="0 0 172 86" className="noa-letter-postmark">
          <text x={44} y={31.5} fontSize={9.5} letterSpacing={2.4}>{now.toLocaleDateString("en-US", { month: "short" })}</text>
          <text x={43} y={55.5} fontSize={25}>{now.toLocaleDateString("en-US", { day: "numeric" })}</text>
        </svg>
        <p dir="auto" style={{ "--letters": to.length } as CSSProperties}>{to}</p>
      </div>
    </div>
  )
}

// Numbers on the keepsake are drawn on a 3x5 pixel grid to match the artwork.
const DIGITS: Record<string, string> = {
  "0": "111101101101111", "1": "010110010010111", "2": "111001111100111", "3": "111001111001111", "4": "101101111001001",
  "5": "111100111001111", "6": "111100111101111", "7": "111001001001001", "8": "111101111101111", "9": "111101111001111",
  "-": "000000111000000",
}

function PixelNumber({ value }: { value: string }) {
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${value.length * 4 - 1} 5`} shapeRendering="crispEdges" className="noa-letter-number">
      {[...value].flatMap((digit, column) => [...(DIGITS[digit] ?? "")].map((on, index) => on === "1"
        ? <rect key={`${column}:${index}`} x={column * 4 + (index % 3)} y={Math.floor(index / 3)} width={1} height={1} />
        : null))}
    </svg>
  )
}

// Lets the card lean a little toward the pointer, easing rather than snapping.
function useLean(ref: RefObject<HTMLDivElement | null>, active: boolean) {
  useEffect(() => {
    const card = ref.current
    if (!card || !active) return
    const target = { x: 0, y: 0 }
    const at = { x: 0, y: 0 }
    const clamp = (value: number) => Math.min(1, Math.max(-1, value))
    let frame = 0
    let last = 0
    const step = (time: number) => {
      const ease = 1 - Math.exp((last - time) / 250)
      last = time
      at.x += (target.x - at.x) * ease
      at.y += (target.y - at.y) * ease
      card.style.transform = `perspective(1600px) rotateY(${at.x * 5}deg) rotateX(${at.y * -6}deg)`
      frame = Math.hypot(target.x - at.x, target.y - at.y) < .01 ? 0 : requestAnimationFrame(step)
    }
    const onMove = (event: PointerEvent) => {
      const box = card.getBoundingClientRect()
      target.x = clamp((event.clientX - box.x - box.width / 2) / 185)
      target.y = clamp((event.clientY - box.y - box.height / 2) / 135)
      if (frame) return
      last = performance.now()
      frame = requestAnimationFrame(step)
    }
    window.addEventListener("pointermove", onMove)
    return () => {
      window.removeEventListener("pointermove", onMove)
      cancelAnimationFrame(frame)
    }
  }, [ref, active])
}

const TITLES = [{ days: 365, name: "老伙计" }, { days: 100, name: "老朋友" }, { days: 30, name: "熟人" }, { days: 0, name: "新朋友" }]

function cardRows(stats?: StatsSummary) {
  return {
    front: [["相处天数", stats ? String(stats.activeDays) : "-"], ["最长连续", stats ? String(stats.longestStreak) : "-"]] as const,
    back: [["任务数", stats?.totalSessions ?? "-"], ["总 token", stats?.totalTokens ?? "-"], ["最常用模型", stats?.favoriteModel ?? "-"], ["最活跃时段", peakHourLabel(stats?.peakActivityHour)]] as const,
  }
}

// Draws the front of the card into a picture the user can keep.
async function saveCard(picture: string, stats: StatsSummary | undefined, today: string) {
  const image = new Image()
  image.src = picture
  await image.decode()
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d")!
  canvas.width = 1038
  canvas.height = 420
  context.scale(3, 3)
  context.drawImage(image, 0, 0, 346, 140)
  const style = getComputedStyle(document.querySelector(".noa-letter-stage") ?? document.documentElement)
  context.fillStyle = style.getPropertyValue("--ink") || "#141413"
  context.font = "500 17px serif"
  context.fillText("我们相处这段时间", 14, 30)
  context.fillText("的纪念", 14, 51)
  context.textAlign = "center"
  cardRows(stats).front.forEach(([label, value], index) => {
    const x = 240 + index * 68
    context.font = "9px sans-serif"
    context.fillText(label, x, 23)
    context.font = "700 22px monospace"
    context.fillText(value, x, 47)
  })
  context.textAlign = "right"
  context.font = "9px sans-serif"
  context.fillText(`${stats ? `${stats.allTimeMessages} 条消息 · ` : ""}${today}`, 332, 127)
  const link = document.createElement("a")
  link.download = "noa-keepsake.png"
  link.href = canvas.toDataURL("image/png")
  link.click()
}

// A souvenir tucked behind the letter: what this computer remembers of the time spent together.
function Keepsake({ leans, stats, edition }: { leans: boolean; stats?: StatsSummary; edition: LetterEdition }) {
  const ref = useRef<HTMLDivElement>(null)
  const [flipped, setFlipped] = useState(false)
  const [today] = useState(() => new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" }))
  useLean(ref, leans)
  const rows = cardRows(stats)
  const rank = TITLES.findIndex((title) => (stats?.activeDays ?? 0) >= title.days)
  const next = TITLES[rank - 1]
  return (
    <div ref={ref} className="noa-letter-tilt">
      <div className="noa-letter-card" data-flipped={flipped} onClick={() => setFlipped((value) => !value)}>
        <div className="noa-letter-ticket" inert={flipped}>
          <p className="noa-letter-label">我们相处这段时间<br />的纪念</p>
          <div className="noa-letter-counts">
            {rows.front.map(([label, value]) => (
              <div key={label} className="noa-letter-count" role="img" aria-label={`${label}: ${value}`}>
                <p>{label}</p>
                <PixelNumber value={value} />
              </div>
            ))}
          </div>
          <div className="noa-letter-foot">
            <button type="button" onClick={(event) => {
              event.stopPropagation()
              const picture = getComputedStyle(ref.current!.querySelector(".noa-letter-ticket")!).backgroundImage.slice(5, -2)
              void saveCard(picture, stats, today)
            }}>存成图片</button>
            <button type="button" aria-label="翻到背面">翻面 ↻</button>
            <p>{stats ? `${stats.allTimeMessages} 条消息 · ` : ""}{today}</p>
          </div>
        </div>
        <div className="noa-letter-ticket noa-letter-back" inert={!flipped}>
          <dl>
            {rows.back.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          <p>邮票 {edition.owned.length}/{STAMPS.length} · 这次是「{STAMPS.find((stamp) => stamp.id === edition.stamp)?.name}」</p>
          <p>{edition.isNewStamp ? "新邮票入册！" : "这张已经有了。"}称号：{TITLES[rank]!.name}{next ? `，相处 ${next.days} 天升为${next.name}` : ""}</p>
        </div>
      </div>
    </div>
  )
}

export interface LetterOrigin {
  // The envelope it grows out of and shrinks back into.
  envelope: DOMRect
  // What the letter centres over, when there is room.
  card: DOMRect
}

const SHRINK_MS = 600
const FADE_MS = 200

function LetterBody({ edition, stats, takeOver, onClosing, onClosed }: {
  edition: LetterEdition
  stats?: StatsSummary
  takeOver: () => LetterOrigin | null
  onClosing?: () => void
  onClosed: (read: boolean) => void
}) {
  const [still] = useState(prefersStillMotion)
  const [skipped, setSkipped] = useState(false)
  const opened = skipped || still
  const { title, to, paragraphs } = edition
  const [dark] = useState(() => document.documentElement.dataset.theme === "dark")
  const theme = dark ? "night" : "day"
  const art = (part: string) => edition.season === "coffee" && part !== "ticket" ? coffeePicture(part as "top" | "liner", dark)
    : `url("/mascots/clawd/letter/${part}${edition.season === "summer" ? "-summer" : ""}-${theme}.svg")`
  const [sprung, setSprung] = useState(false)
  const giftUp = sprung || still
  const [ending, setEnding] = useState<"fade" | "shrink">()
  const popupRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const takeOverRef = useRef(takeOver)
  takeOverRef.current = takeOver
  const closedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const textId = useId()

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage || stage.dataset.placed) return
    const origin = takeOverRef.current()
    const box = stage.querySelector(".noa-letter-envelope")?.getBoundingClientRect()
    if (origin) {
      stage.style.setProperty("--card-x", `${origin.card.x + origin.card.width / 2}px`)
      if (box) {
        const { x, y, width, height } = origin.envelope
        stage.style.setProperty("--from-x", `${x + width / 2 - box.x - box.width / 2}px`)
        stage.style.setProperty("--from-y", `${y + height / 2 - box.y - box.height / 2}px`)
        stage.style.setProperty("--from-scale", `${width / box.width} ${height / box.height}`)
      }
    }
    stage.dataset.placed = "true"
    if (edition.quick) popupRef.current?.parentElement?.getAnimations({ subtree: true }).forEach((animation) => { animation.playbackRate = QUICK_SPEED })
  }, [])

  useEffect(() => { if (opened) collectEdition(edition) }, [opened, edition])

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    popupRef.current?.focus()
    return () => {
      clearTimeout(closedTimer.current)
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  const close = useCallback(() => {
    if (ending) return
    const shrink = opened && !still
    setEnding(shrink ? "shrink" : "fade")
    onClosing?.()
    closedTimer.current = setTimeout(() => onClosed(opened), shrink ? SHRINK_MS : FADE_MS)
  }, [ending, opened, still, onClosing, onClosed])

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopImmediatePropagation()
      close()
    }
    window.addEventListener("keydown", onEscape, true)
    return () => window.removeEventListener("keydown", onEscape, true)
  }, [close])

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if ((event.key === "Enter" || event.key === " ") && !opened && event.target === popupRef.current) {
      event.preventDefault()
      setSkipped(true)
    } else if (event.key === "Tab") {
      // Focus goes round the letter's own controls and never leaves it.
      event.preventDefault()
      setSkipped(true)
      const controls = [...popupRef.current!.querySelectorAll<HTMLButtonElement>("button")].filter((button) => !button.closest("[inert]"))
      const at = controls.indexOf(document.activeElement as HTMLButtonElement)
      const next = at < 0 ? closeRef.current : controls[(at + (event.shiftKey ? controls.length - 1 : 1)) % controls.length]
      next?.focus()
    }
  }

  return createPortal(
    <div className="noa-letter-overlay font-ui" data-ending={ending}>
      <div className="noa-letter-backdrop" />
      <div
        ref={popupRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby={textId}
        tabIndex={-1}
        className="noa-letter-popup"
        data-opened={opened}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          if (closeRef.current?.contains(event.target as Node)) return
          if (opened && event.target === popupRef.current) close()
          else setSkipped(true)
        }}
      >
        <div className="noa-letter-flight" data-still={still} data-opened={opened} data-gift={giftUp ? "up" : "hidden"}>
          <div ref={stageRef} className="noa-letter-stage" data-opened={opened} style={{ "--top-picture": art("top"), "--liner-picture": art("liner"), "--ticket-picture": art("ticket") } as CSSProperties}>
            <div
              className="noa-letter-sheet"
              onAnimationEnd={(event) => { if (event.animationName === "noa-letter-rise") setSkipped(true) }}
            >
              <div className="noa-letter-shadow" />
              <div className="noa-letter-gift" inert={!giftUp} onAnimationStart={(event) => { if (event.animationName === "noa-letter-spring") setSprung(true) }}>
                <Keepsake leans={skipped && !still} stats={stats} edition={edition} />
              </div>
              <div id={textId} className="noa-letter-page">
                <div dir="auto" className="noa-letter-words">
                  {paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
                </div>
              </div>
              <button ref={closeRef} type="button" aria-label="Close" className="noa-letter-close" onClick={close}>
                <X size="xs" />
              </button>
            </div>
            {!opened && <Envelope to={to} stamp={stampPicture(edition.stamp, dark)} />}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// The records shape the letter, so it is put together once they arrive (or fail to) and never changes after.
export function LetterDialog({ name, milestone, ...rest }: {
  name?: string
  milestone?: number
  takeOver: () => LetterOrigin | null
  onClosing?: () => void
  onClosed: (read: boolean) => void
}) {
  const [ready, setReady] = useState<{ edition: LetterEdition; stats?: StatsSummary }>()
  useEffect(() => {
    let live = true
    const settle = (stats?: StatsSummary) => { if (live) { live = false; setReady({ stats, edition: composeEdition({ name, stats, milestone }) }) } }
    fetchStats("all").then(settle, () => settle())
    const timer = setTimeout(settle, 1500)
    return () => { live = false; clearTimeout(timer) }
  }, [name, milestone])
  return ready ? <LetterBody {...ready} {...rest} /> : null
}
