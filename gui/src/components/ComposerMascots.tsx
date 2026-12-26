import { memo, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react"
import type { AppSettings } from "../types"
import type { Greeting } from "../lib/mascotGreeting"
import { dragClawd, PIXEL_SCALE } from "../lib/clawdDrag"
import { brushSnowOff, SnowCap } from "./Snowfall"
import { isWinter } from "../lib/snowfall"
import { ClawdScene, loadClawdScene, type ClawdSceneName } from "./ClawdScene"
import { hasSeenLetter, isHoliday, LETTER_SEQUENCES, markDelivered, pendingDelivery, prefersStillMotion, QUICK_SPEED, type Delivery } from "../lib/holidayLetter"
import { fetchStats } from "../api"
import { heldEnvelopeRect, LetterDialog, LetterSprite } from "./MascotLetter"

export type MascotChoice = AppSettings["composer"]["mascot"]

interface MascotFrame {
  duration: number
  cells: [number, number][]
  branches?: { weight: number; to: number }[]
  exitBranch?: number
}
// An animation with loopFrom repeats from that frame while play() was asked to loop; after
// stopLooping() it plays to the end and holds its last frame instead of returning to RestPose.
interface MascotAnimation { frames: MascotFrame[]; loopFrom?: number }
interface MascotCharacter {
  id: string
  spritesheet: { path: string; cellWidth: number; cellHeight: number }
  click?: { open?: string[] }
  animations: Record<string, MascotAnimation>
}

interface MascotSpec {
  id: Exclude<MascotChoice, "none">
  label: string
  scale: number
  cellWidth: number
  visWidth: number
  visHeight: number
  visCenterX: number
  bottomPad: number
  rightOffset: number
}

const MASCOTS: MascotSpec[] = [
  { id: "clawd", label: "Clawd", scale: PIXEL_SCALE / 3.5, cellWidth: 151, visWidth: 86, visHeight: 57, visCenterX: 87, bottomPad: 0, rightOffset: 8 },
  { id: "clippy", label: "Clippy", scale: 0.48, cellWidth: 95, visWidth: 94, visHeight: 86, visCenterX: 46.5, bottomPad: 4, rightOffset: 10 },
  { id: "rocky", label: "Rocky", scale: 0.48, cellWidth: 91, visWidth: 57, visHeight: 78, visCenterX: 56.0, bottomPad: 0, rightOffset: 11 },
]

const characterCache = new Map<string, Promise<MascotCharacter>>()
function loadCharacter(id: string): Promise<MascotCharacter> {
  let cached = characterCache.get(id)
  if (!cached) {
    cached = fetch(`/mascots/${id}/character.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load mascot ${id}`)
        return res.json() as Promise<MascotCharacter>
      })
      .catch((err) => {
        characterCache.delete(id)
        throw err
      })
    characterCache.set(id, cached)
  }
  return cached
}

interface ActiveRun { anim: MascotAnimation; index: number; exiting: boolean; looping: boolean }

class MascotPlayer {
  private frameTimer: ReturnType<typeof setTimeout> | null = null
  private exitTimer: ReturnType<typeof setTimeout> | null = null
  private current: ActiveRun | null = null
  private lastPos = ""
  private destroyed = false

  constructor(private el: HTMLElement, private c: MascotCharacter, sheetUrl: string) {
    el.style.width = `${c.spritesheet.cellWidth}px`
    el.style.height = `${c.spritesheet.cellHeight}px`
    el.style.backgroundImage = `url("${sheetUrl}")`
    el.style.backgroundRepeat = "no-repeat"
  }

  showRestPose(): void {
    const cell = !this.destroyed ? this.c.animations.RestPose?.frames[0]?.cells[0] : undefined
    if (cell) this.draw(cell)
  }

  has(name: string): boolean {
    return Boolean(this.c.animations[name])
  }

  play(name: string, loop = false): void {
    if (this.destroyed) return
    const anim = this.c.animations[name]
    if (!anim) return
    this.clearTimers()
    const totalMs = anim.frames.reduce((sum, f) => sum + f.duration, 0)
    const looping = loop && anim.loopFrom !== undefined
    const run: ActiveRun = { anim, index: 0, exiting: false, looping }
    this.current = run
    if (!looping) {
      this.exitTimer = setTimeout(() => {
        if (this.current === run) run.exiting = true
      }, Math.max(4500, totalMs))
    }
    this.show(0)
  }

  get isPlaying(): boolean {
    return this.current !== null
  }

  stopLooping(): void {
    if (this.current) this.current.looping = false
  }

  reset(): void {
    this.finish()
  }

  destroy(): void {
    this.destroyed = true
    this.current = null
    this.clearTimers()
  }

  private clearTimers(): void {
    if (this.frameTimer) { clearTimeout(this.frameTimer); this.frameTimer = null }
    if (this.exitTimer) { clearTimeout(this.exitTimer); this.exitTimer = null }
  }

  private show(index: number): void {
    const cur = this.current
    const frame = cur && !this.destroyed ? cur.anim.frames[index] : undefined
    if (!cur || !frame) { this.finish(); return }
    cur.index = index
    const cell = frame.cells[0]
    if (cell) this.draw(cell)
    this.frameTimer = setTimeout(() => this.advance(), frame.duration)
  }

  private advance(): void {
    const cur = this.current
    const frame = cur && !this.destroyed ? cur.anim.frames[cur.index] : undefined
    if (!cur || !frame) { this.finish(); return }
    let next = cur.exiting ? (cur.index === cur.anim.frames.length - 1 ? cur.anim.frames.length : (frame.exitBranch ?? cur.index + 1)) : cur.index + 1
    if (!cur.exiting && frame.branches) {
      let roll = Math.random() * 100
      for (const b of frame.branches) {
        if (roll <= b.weight) { next = b.to; break }
        roll -= b.weight
      }
    }
    if (next >= cur.anim.frames.length && cur.anim.loopFrom !== undefined) {
      if (cur.looping) this.show(cur.anim.loopFrom)
      else { this.clearTimers(); this.current = null }
    } else if (next >= cur.anim.frames.length) this.finish()
    else this.show(next)
  }

  private finish(): void {
    this.clearTimers()
    this.current = null
    this.showRestPose()
  }

  private draw(cell: [number, number]): void {
    const { cellWidth: w, cellHeight: h } = this.c.spritesheet
    const pos = `-${cell[0] * w}px -${cell[1] * h}px`
    if (pos === this.lastPos) return
    this.lastPos = pos
    this.el.style.backgroundPosition = pos
  }
}

// After a minute without a click or key in the window Clawd dozes off, focused or not; two minutes later the snoring
// stops on the last frame. Any click or key while asleep makes it stretch awake.
const DOZE_AFTER_MS = 60_000
const SNORE_MS = 120_000
const STRETCH_MS = 6_000

// A double-click has Clawd take out a letter, wind up and toss it open. On some days
// and task counts he turns up already holding one.
type LetterPhase = "away" | "holding" | "takingOut" | "windingUp" | "open"

function useLetter(available: boolean) {
  const [phase, setPhase] = useState<LetterPhase>("away")
  const [delivery, setDelivery] = useState<Delivery>()
  const [tossed, setTossed] = useState(false)
  const [closing, setClosing] = useState(false)
  // While he waits: whether the envelope is out yet, and whether the pointer is on him.
  const [arrived, setArrived] = useState(false)
  const [pointed, setPointed] = useState(false)
  const still = prefersStillMotion()
  // Later readings take about 6s from the double-click to a readable letter, against about 8s the first time.
  const speed = hasSeenLetter() ? QUICK_SPEED : 1

  useEffect(() => {
    if (!available) return
    let live = true
    const arrive = (stats?: Parameters<typeof pendingDelivery>[1]) => {
      const next = live ? pendingDelivery(new Date(), stats) : undefined
      if (!next) return
      setDelivery(next)
      setPhase((current) => current === "away" ? "holding" : current)
    }
    fetchStats("all").then(arrive, () => arrive())
    return () => { live = false }
  }, [available])

  const waiting = phase === "holding" && !still
  const bounces = waiting && pointed
  const sequence: keyof typeof LETTER_SEQUENCES = tossed ? "tosses" : phase === "takingOut" || (waiting && !arrived && !pointed) ? "arrives" : phase === "windingUp" || phase === "open" ? "windsUp" : bounces ? "bounces" : "holds"
  return {
    active: phase !== "away",
    // Once the letter starts closing he is back in his resting look, so nothing swaps when it reaches him.
    carrying: phase !== "away" && !closing,
    holding: phase === "holding",
    open: phase === "open",
    sequence,
    loop: bounces,
    // A repeat reading hurries only the steps after the click.
    speed: phase === "holding" ? 1 : speed,
    onPointer: setPointed,
    milestone: delivery?.milestone,
    // Once the letter has left his hands he fades out behind it, and is back as it shrinks into him.
    spriteClass: tossed ? `opacity-0 ${still ? "" : "transition-opacity delay-1000"}` : "",
    start: () => {
      if (phase !== "away" && phase !== "holding") return
      setPhase(still ? "open" : phase === "holding" ? "windingUp" : "takingOut")
    },
    onSequenceDone: () => {
      if (phase === "holding") setArrived(true)
      else setPhase((current) => current === "takingOut" ? "windingUp" : current === "windingUp" ? "open" : current)
    },
    onTakeOver: () => setTossed(true),
    onClosing: () => setClosing(true),
    // A delivery closed before it could be read is still in his hands.
    onClosed: (read: boolean) => {
      const unread = Boolean(delivery) && !read
      if (delivery && read) markDelivered(delivery)
      if (!unread) setDelivery(undefined)
      setPhase(unread ? "holding" : "away")
      setTossed(false)
      setClosing(false)
      setArrived(unread)
      setPointed(false)
    },
  }
}

// The page greets on its own at most once every half hour.
const AUTO_GREET_INTERVAL_MS = 30 * 60_000
let lastAutoGreetAt = -Infinity

// Over the holidays clicks play these in turn. He rests in the first two as he was left; after the others he is himself.
const HOLIDAY_SCENES: ClawdSceneName[] = ["snowman", "skate", "gift", "cloud"]

function MascotItem({ spec, greeting, userName }: { spec: MascotSpec; greeting?: Greeting; userName?: string }) {
  const stageRef = useRef<HTMLDivElement>(null)
  const playerRef = useRef<MascotPlayer | null>(null)
  const poolRef = useRef<string[]>([])
  const lastAnimRef = useRef<string | undefined>(undefined)
  const [ready, setReady] = useState(false)
  const [isAway, setIsAway] = useState(false)
  const wokeAt = useRef(-Infinity)
  const draggedAt = useRef(-Infinity)
  const cancelDragRef = useRef<(() => void) | null>(null)
  const letter = useLetter(spec.id === "clawd" && ready)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const draggable = spec.id === "clawd"
  const holiday = spec.id === "clawd" && ready && isHoliday(new Date())
  const [kept, setKept] = useState<ClawdSceneName>("snowman")
  const keptBeforeClickRef = useRef(kept)
  const [scene, setScene] = useState<ClawdSceneName>()
  const [asleep, setAsleep] = useState(false)
  const shownScene = letter.carrying || asleep ? undefined : scene ?? (holiday && (kept === "snowman" || kept === "skate") ? kept : undefined)
  // Beside the finished snowman he is the sprite itself, so he does not change by a pixel when it appears.
  const besideScene = !scene && shownScene === "snowman"
  useEffect(() => {
    if (!ready || !greeting || performance.now() - lastAutoGreetAt < AUTO_GREET_INTERVAL_MS) return
    const timer = setTimeout(() => {
      lastAutoGreetAt = performance.now()
      const player = playerRef.current
      const name = greeting.animation
      if (player && !holiday && !prefersStillMotion()) player.play(player.has(name) ? name : player.has("Waving") ? "Waving" : "Wave")
    }, 600)
    return () => clearTimeout(timer)
  }, [ready, greeting]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    cancelDragRef.current?.()
    cancelDragRef.current = null
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!stageRef.current) return
    void loadCharacter(spec.id).then((character) => {
      if (cancelled) return
      const sheetUrl = `/mascots/${spec.id}/${character.spritesheet.path}`
      const img = new Image()
      img.onload = () => {
        if (cancelled || !stageRef.current) return
        const player = new MascotPlayer(stageRef.current, character, sheetUrl)
        playerRef.current = player
        poolRef.current = (character.click?.open ?? []).filter((n) => Boolean(character.animations[n]))
        player.showRestPose()
        setReady(true)
      }
      img.src = sheetUrl
    }).catch(() => {})
    return () => {
      cancelled = true
      playerRef.current?.destroy()
      playerRef.current = null
    }
  }, [spec.id])

  useEffect(() => {
    const player = playerRef.current
    if (!ready || !player?.has("Snooze")) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let asleep = false
    let stretched: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      clearTimeout(timer)
      timer = asleep
        ? setTimeout(() => player.stopLooping(), SNORE_MS)
        : setTimeout(() => {
          if (prefersStillMotion()) return
          asleep = true
          clearTimeout(stretched)
          setScene(undefined)
          setAsleep(true)
          player.play("Snooze", true)
          arm()
        }, DOZE_AFTER_MS)
    }
    const onInput = () => {
      if (asleep) {
        asleep = false
        // The scene stays out of the way until the stretch is over.
        stretched = setTimeout(() => setAsleep(false), STRETCH_MS)
        wokeAt.current = performance.now()
        player.play("Stretching")
      }
      arm()
    }
    const opts = { capture: true, passive: true }
    window.addEventListener("pointerdown", onInput, opts)
    window.addEventListener("keydown", onInput, opts)
    arm()
    return () => {
      clearTimeout(timer)
      clearTimeout(stretched)
      window.removeEventListener("pointerdown", onInput, opts)
      window.removeEventListener("keydown", onInput, opts)
    }
  }, [ready]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (holiday && !prefersStillMotion()) setScene("snowman")
  }, [holiday])

  // Fetched ahead, so the first switch to a scene does not blink.
  useEffect(() => {
    if (spec.id !== "clawd" || !ready) return
    const names: ClawdSceneName[] = holiday ? HOLIDAY_SCENES : ["cloud"]
    for (const name of names) void loadClawdScene(name).catch(() => {})
  }, [spec.id, ready, holiday])

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!draggable || !ready || letter.active || e.button !== 0) return
    const box = e.currentTarget
    cancelDragRef.current?.()
    cancelDragRef.current = dragClawd(e.nativeEvent, {
      box,
      onLift: () => {
        draggedAt.current = performance.now()
        playerRef.current?.reset()
        setIsAway(true)
      },
      onLand: () => {
        draggedAt.current = performance.now()
        setIsAway(false)
      },
    })
  }

  const openLetter = () => {
    playerRef.current?.reset()
    setScene(undefined)
    letter.start()
  }

  const handleClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (e.detail <= 1) keptBeforeClickRef.current = kept
    const player = playerRef.current
    const pool = poolRef.current
    if (isAway || (letter.active && !letter.holding) || performance.now() - draggedAt.current < 300) return
    // The click that clears his head does nothing else.
    if (e.detail <= 1 && !letter.holding && brushSnowOff()) return
    if (letter.holding || (spec.id === "clawd" && ready && e.detail > 1)) {
      // The first click of the pair already changed the holiday scene; put it back.
      if (!letter.holding && holiday) setKept(keptBeforeClickRef.current)
      openLetter()
      return
    }
    // The pointerdown that woke Clawd already started its stretch; let it finish.
    if (performance.now() - wokeAt.current < 1000) return
    if (!player || !pool.length) return
    setAsleep(false)
    if (holiday) {
      // Held still, gift and cloud look like the sprite alone, so a click would seem to do nothing.
      const scenes = prefersStillMotion() ? HOLIDAY_SCENES.slice(0, 2) : HOLIDAY_SCENES
      const next = scenes[(scenes.indexOf(kept) + 1) % scenes.length]!
      setKept(next)
      setScene(prefersStillMotion() ? undefined : next)
      player.reset()
    } else {
      const choices = spec.id === "clawd" && !prefersStillMotion() ? [...pool, "cloud"] : pool
      const fresh = choices.length > 1 && lastAnimRef.current ? choices.filter((n) => n !== lastAnimRef.current) : choices
      const next = fresh[Math.floor(Math.random() * fresh.length)]
      if (!next) return
      lastAnimRef.current = next
      setScene(next === "cloud" ? "cloud" : undefined)
      if (next === "cloud") player.reset()
      else player.play(next)
    }
  }

  return (
    <>
    {letter.open && (
      <LetterDialog
        name={userName}
        milestone={letter.milestone}
        takeOver={() => {
          const button = buttonRef.current
          const card = button?.closest(".noa-agent-input")
          if (!button || !card) return null
          letter.onTakeOver()
          return { envelope: heldEnvelopeRect(button.getBoundingClientRect()), card: card.getBoundingClientRect() }
        }}
        onClosing={letter.onClosing}
        onClosed={letter.onClosed}
      />
    )}
    <button
      ref={buttonRef}
      type="button"
      onPointerDown={handlePointerDown}
      onMouseDown={(e) => e.preventDefault()}
      onPointerEnter={(e) => letter.onPointer(e.pointerType === "mouse")}
      onPointerLeave={() => letter.onPointer(false)}
      onClick={handleClick}
      aria-label={letter.holding ? `${spec.label} mascot — 有你的信，点击打开` : draggable ? `${spec.label} mascot — click to play animation or drag to toss` : `${spec.label} mascot — click to play animation`}
      style={{ width: Math.round(spec.visWidth * spec.scale), height: Math.round(spec.visHeight * spec.scale) }}
      className={`relative shrink-0 border-0 bg-transparent p-0 transition-opacity duration-200 focus:outline-none ${isAway ? "invisible pointer-events-none" : "pointer-events-auto"} ${draggable ? "touch-none cursor-grab" : "cursor-pointer"} ${ready ? "opacity-100" : "opacity-0"}`}
    >
      {shownScene && <ClawdScene name={shownScene} playing={Boolean(scene)} onDone={() => setScene(undefined)} />}
      <div
        ref={stageRef}
        aria-hidden="true"
        style={{
          position: "absolute",
          bottom: -(spec.bottomPad * spec.scale),
          // Clawd is offset in his cell's own pixels: a layout box off fractions snaps like the scenes do.
          ...(spec.id === "clawd"
            ? { left: "50%", marginLeft: -spec.visCenterX, transform: `scale(${spec.scale})`, transformOrigin: `${spec.visCenterX}px bottom` }
            : { left: `calc(50% + ${(spec.cellWidth / 2 - spec.visCenterX) * spec.scale}px)`, transform: `translateX(-50%) scale(${spec.scale})`, transformOrigin: "bottom center" }),
          pointerEvents: "none",
          imageRendering: "pixelated",
          visibility: letter.carrying || (shownScene && !besideScene) ? "hidden" : undefined,
        }}
      />
      {spec.id === "clawd" && ready && isWinter(new Date()) && (
        <SnowCap
          cell={PIXEL_SCALE}
          sprite={stageRef}
          isStill={() => !scene && (!shownScene || besideScene) && !isAway && !asleep && !letter.active && !playerRef.current?.isPlaying}
        />
      )}
      {letter.carrying && (
        <span className={`pointer-events-none absolute bottom-0 left-1/2 -translate-x-1/2 ${letter.spriteClass}`}>
          <LetterSprite sequence={letter.sequence} loop={letter.loop} speed={letter.speed} onDone={letter.onSequenceDone} />
        </span>
      )}
    </button>
    </>
  )
}

export const ComposerMascots = memo(function ComposerMascots({ visible, choice = "clawd", greeting, userName }: { visible: boolean; choice?: MascotChoice; greeting?: Greeting; userName?: string }) {
  if (!visible || choice === "none") return null
  const spec = MASCOTS.find((m) => m.id === choice) ?? MASCOTS[0]!
  return (
    <div aria-label="Composer mascot" style={{ right: spec.rightOffset }} className="pointer-events-none absolute bottom-full z-10 flex items-end select-none">
      <MascotItem key={spec.id} spec={spec} greeting={greeting} userName={userName} />
    </div>
  )
})
