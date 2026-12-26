import { useSyncExternalStore } from "react"
import { drawSheets, shelter, thinning, type Box } from "./snowBlizzard"
import { bell, clamp, ease, gridChance as chance } from "./snowNoise"
import { readStorage, writeStorage } from "./storage"

export const isWinter = (now: Date) => now.getMonth() === 11 || now.getMonth() <= 1

const OFF_KEY = "noa-agent.snowOff"
const listeners = new Set<() => void>()
let off = readStorage(OFF_KEY) === "true"

export function setSnowOff(next: boolean): void {
  off = next
  writeStorage(OFF_KEY, String(next))
  for (const listener of listeners) listener()
}

export function useSnowOff(): boolean {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, () => off)
}

// Everything is drawn as small dots on one grid. The grid hangs on the composer card, one row resting on its top edge,
// so when a panel or the window moves the card the snow around it moves along instead of being rearranged.
const CELL = 8.5
const DOT = [0, 0.09 * CELL, 0.16 * CELL]
const COLOR = { light: "#9c9a92", dark: "#6b6a64" }
// Motion is timed in frames of 1/30 s and painted twelve times a second.
const TICK_MS = 1000 / 12
const FRAMES_PER_TICK = 2.5
const FLAKES_PER_CELL = 0.0218
// Storms show up to this many times as many.
const FLAKE_RESERVE = 3
const NEAR_PER_CELL = 0.002
const MARGIN = 12
const MEASURE_EVERY = 6
// The canvas grows in these steps and never shrinks, so resizing neither stretches nor reallocates it.
const GROW_PX = 256

// Drifts: nothing for ten minutes, then ever more slowly towards full depth.
const DRIFT_COL_PX = 4
const DRIFT_STARTS_S = 600
const DRIFT_GROWS_S = 1080
// Share of the page width, share of its height, and how far the hump reaches to either side.
const HUMPS = [
  { at: 0.04, height: 0.183, left: 0.22, right: 0.135 },
  { at: 0.335, height: 0.073, left: 0.13, right: 0.075 },
  { at: 0.425, height: 0.044, left: 0.06, right: 0.05 },
  { at: 0.795, height: 0.151, left: 0.115, right: 0.2 },
  { at: 0.972, height: 0.225, left: 0.14, right: 0.16 },
]
const LOWEST = 0.044
const HIGHEST = 0.27
// How dug snow gives way: the pointer clears a bowl, its walls slide until they are this gently curved.
const BOWL_PX = 26
const WALL_CURVE = 0.024 * DRIFT_COL_PX ** 2 / 2
const SLIDES = 9

const IDLE_UNFOCUSED_MS = 3 * 60_000
const IDLE_FOCUSED_MS = 2 * 60 * 60_000
const FADE_FRAMES = 45

// Left alone for five minutes in a focused window, it blows up into a blizzard, at most one a minute.
const STORM_AFTER_MS = 5 * 60_000
const STORM_EVERY_MS = 60_000
const STORM_FRAMES = 537
const STORM_CALMS_FRAMES = 120

export interface Storm { frame: number; strength: number; grown: number; whiteout: number; thinned: number; sinking: number; tails: number }

// What stands on the card. Each tick it gets the frames passed and any storm, and returns the page positions of flakes
// on their way to it.
export type SnowCatcher = (frames: number, storm: Storm | undefined) => { x: number; y: number }[]
let catcher: { catching: SnowCatcher; onStop: () => void } | undefined
// `onStop` runs whenever the snow stops, so nothing is left standing in the middle of a move.
export function catchSnow(catching: SnowCatcher, onStop: () => void): () => void {
  const next = { catching, onStop }
  catcher = next
  return () => { if (catcher === next) catcher = undefined }
}

interface Flake { x: number; y: number; phase: number; far: number; fall: number; size: number; pull: number; reach: number; hidden: boolean }
interface Landed { x: number; fallen: number; vx: number; size: number; rested: number; chance: number }
interface Grain { x: number; y: number; vx: number; vy: number; drag: number; size: number; left: number }
interface Puff { x: number; y: number; vx: number; vy: number; strength: number }

// Snows on `canvas` until the returned function is called. The canvas sits top left in a clipping parent that covers
// the page. `card` catches flakes; nothing is drawn over `clear`. With `still` only full drifts are drawn.
export function startSnowfall(canvas: HTMLCanvasElement, { host, card, clear, still }: { host: HTMLElement; card: string; clear: string; still: boolean }): () => void {
  const context = canvas.getContext("2d")
  const page = canvas.parentElement
  if (!context || !page) return () => {}

  let width = 0
  let height = 0
  let scale = 0
  let shown = page.getBoundingClientRect()
  let cardElement: Element | undefined
  // The grid's origin on the page, and boxes in cells from there.
  let originX = 0
  let originY = 0
  let box: Box | undefined
  let kept: Box[] = []
  // Flakes live in this area, which covers the page and only grows.
  const area: Box = { left: 0, right: 0, top: 0, bottom: 0 }
  let flakes: Flake[] = []
  let near: Flake[] = []
  let landed: Landed[] = []
  let grains: Grain[] = []
  // Depth each dug column is falling to, and how fast.
  let cutTo: number[] = []
  let sinking: number[] = []
  let unthrown = 0
  let hand = { x: 0, vx: 0, vy: 0 }
  let puffs: Puff[] = []
  let incoming: { x: number; y: number }[] = []
  // Share of the full drift reached in each column of the page, and what storms have piled on top.
  let level: number[] = []
  let pile = 0
  let deepest = 1
  let room = 0
  let frame = 0
  let blown = 0
  let sunk = 0
  let beat = 0
  let ticks = 0
  let lastTick = performance.now()
  let amount = 0
  let elapsed = 0
  let storm: { frame: number; calm: number; at: number } | undefined
  let blizzard: Storm | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastInput = performance.now()
  let pointer: { x: number; y: number; at: number } | undefined
  let puffFrom: { x: number; y: number; at: number } | undefined

  const newFlake = (isNear: boolean): Flake => {
    const far = isNear ? 1.5 + Math.random() / 2 : 0.55 + Math.random() * 0.9
    return {
      x: area.left + Math.random() * (area.right - area.left), y: area.top + Math.random() * (area.bottom - area.top),
      phase: Math.random() * 6.3, far, fall: isNear ? 1.5 : 0.6 + far / 2, size: isNear || Math.random() < 0.15 ? 2 : 1,
      pull: 0.04 + 0.5 * Math.random() ** 1.5, reach: 2 + Math.random() * 22, hidden: false,
    }
  }

  const fullDepth = (x: number) => {
    const at = x / Math.max(1, shown.width)
    let sum = 1
    for (const { at: peak, height: tall, left, right } of HUMPS) sum += Math.exp(tall * bell((at - peak) / (at < peak ? left : right)) / 0.0153)
    // A soft maximum, so humps meet in rounded dips.
    const hump = 0.0153 * Math.log(sum)
    return Math.min(1, room / (shown.height * HIGHEST)) * (LOWEST + hump) * shown.height
  }
  const baseAt = (x: number) => (level[clamp(Math.floor(x / DRIFT_COL_PX), 0, level.length - 1)] ?? 0) * fullDepth(x)
  // Storm snow lies thickest where the drift already is, and levels off below the composer.
  const depthAt = (x: number) => {
    const base = baseAt(x)
    if (!pile || base >= room) return base
    const raised = base + pile * room * (Math.min(1, base / (3 * CELL)) + base / deepest) / 2 * (0.85 + 0.15 * Math.sin(x / CELL * 0.21 + 1.3))
    const bends = Math.max(base, 0.8 * room)
    return raised <= bends ? raised : room - (room - bends) * Math.exp((bends - raised) / (room - bends))
  }

  const measure = () => {
    shown = page.getBoundingClientRect()
    const nextWidth = Math.max(width, Math.ceil(shown.width / GROW_PX) * GROW_PX)
    const nextHeight = Math.max(height, Math.ceil(shown.height / GROW_PX) * GROW_PX)
    const nextScale = Math.min(2, window.devicePixelRatio || 1)
    if (nextWidth !== width || nextHeight !== height || nextScale !== scale) {
      width = nextWidth
      height = nextHeight
      scale = nextScale
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
    }
    const nextCard = host.querySelector(card) ?? undefined
    if (nextCard !== cardElement) {
      if (cardElement) resized.unobserve(cardElement)
      cardElement = nextCard
      if (cardElement) resized.observe(cardElement)
    }
    const cardRect = cardElement?.getBoundingClientRect()
    if (!cardRect?.width) {
      box = undefined
      return
    }
    originX = cardRect.left - shown.left
    originY = cardRect.top - shown.top - 0.35 * CELL
    const toCells = (rect: DOMRect): Box => ({
      left: (rect.left - shown.left - originX) / CELL, right: (rect.right - shown.left - originX) / CELL,
      top: (rect.top - shown.top - originY) / CELL, bottom: (rect.bottom - shown.top - originY) / CELL,
    })
    box = toCells(cardRect)
    const keptRects = Array.from(document.querySelectorAll(clear), (element) => element.getBoundingClientRect()).filter((rect) => rect.width)
    kept = keptRects.map(toCells)
    const lowest = Math.max(cardRect.bottom, ...keptRects.filter((rect) => rect.top > cardRect.bottom).map((rect) => rect.bottom))
    room = Math.max(0, Math.min(shown.height * 0.7 - 32, shown.bottom - lowest - 12))

    // As wide as the window, so an opening panel uncovers snow that is already falling.
    const middle = box.right / 2
    const half = Math.max(shown.width, window.innerWidth) / 2 / CELL + MARGIN
    area.left = Math.min(area.left, middle - half)
    area.right = Math.max(area.right, middle + half)
    area.top = Math.min(area.top, -originY / CELL - 3)
    area.bottom = Math.max(area.bottom, (shown.height - originY) / CELL + 3)
    const cells = (area.right - area.left) * (area.bottom - area.top)
    while (flakes.length < cells * FLAKES_PER_CELL * FLAKE_RESERVE) flakes.push(newFlake(false))
    while (near.length < cells * NEAR_PER_CELL * 3) near.push(newFlake(true))
    while (level.length * DRIFT_COL_PX < shown.width) level.push(still ? 0.7 : level.at(-1) ?? 0)
  }

  // Every ten seconds a breath of wind; every other one comes in two gusts.
  const breeze = () => {
    const turn = Math.floor(frame / 300)
    const long = (turn % 2 ? 72 : 95) * (turn % 4 < 2 ? 1 : 0.79)
    const at = (frame - (turn + 0.5 * chance(turn, 96)) * 300) / long
    if (at < 0 || at >= 1) return 0
    const swell = (share: number) => Math.sin(Math.PI * share) ** 2
    return (0.85 + 0.3 * chance(turn, 97)) * (turn % 2 ? (at < 0.4 ? 0.65 * swell(at / 0.4) : swell((at - 0.4) / 0.6)) : swell(at))
  }

  // Below the card the air closes in from both sides, so the space under it fills up.
  const inward = (x: number, y: number, pull: number) => {
    if (!box || (blizzard?.strength ?? 0) > 0.4) return 0
    const outside = Math.max(box.left - x, x - box.right, 0)
    return pull * bell(outside / 26) * ease(0, 5, y - box.bottom) * clamp((box.right / 2 - x) / 14, -1, 1)
  }

  const moveFlakes = () => {
    if (!box) return
    beat++
    const strength = blizzard?.strength ?? 0
    const fall = 0.11 + 0.2 * strength
    const wind = blizzard ? 0.01 - 1.05 * strength ** 1.3 - 0.2 * blizzard.whiteout : 0.01 - 0.16 * breeze()
    blown -= wind * FRAMES_PER_TICK
    sunk = blizzard?.sinking ? sunk + fall * blizzard.sinking * FRAMES_PER_TICK : 0
    const falling = visibleFlakes()
    for (const [index, flake] of [...flakes, ...near].entries()) {
      const before = flake.y
      const wasOver = flake.x > box.left && flake.x < box.right
      const air = airAt(flake.x, flake.y)
      flake.y += fall * flake.fall * FRAMES_PER_TICK + air.y
      flake.x += wind * flake.fall * FRAMES_PER_TICK + air.x + inward(flake.x, flake.y, flake.pull)
        + 0.022 * flake.far * Math.cos(0.02 * flake.far * frame + flake.phase) * FRAMES_PER_TICK
      const isOver = flake.x > box.left && flake.x < box.right
      const beside = flake.y > box.top && flake.y <= box.bottom
      if (flake.hidden) {
        // Once caught it stays out of sight until it is well clear of the card.
        const away = Math.max(box.left - flake.x, flake.x - box.right, strength > 0.4 ? flake.y - box.bottom - 8 : 0)
        flake.hidden = (isOver && beside) || away <= flake.reach
      } else if (strength > 0.4) {
        flake.hidden = (isOver && beside) || shelter(box, beat, flake.x, flake.y) > 0.5
        if (isOver && before <= box.top && beside && index < falling) land(flake)
      } else if (isOver && beside) {
        if (before <= box.top) {
          flake.hidden = true
          if (index < falling) land(flake)
        } else if (wasOver) flake.hidden = true
        // It drifts along the card's side, not into it.
        else flake.x = flake.x < box.right / 2 ? box.left : box.right
      }
      const wide = area.right - area.left
      if (flake.x < area.left) flake.x += wide
      else if (flake.x >= area.right) flake.x -= wide
      if (flake.y >= area.bottom) {
        flake.y -= area.bottom - area.top
        flake.hidden = false
        // Undoes the crowding under the card.
        flake.x = area.left + Math.random() * wide
      } else if (flake.y < area.top) flake.y = area.top
    }
  }

  const visibleFlakes = () => {
    const strength = blizzard?.strength ?? 0
    const thinned = blizzard?.thinned ?? 0
    const share = (1 + 1.5 * strength ** 0.6 * (1 - 0.55 * ease(0.35, 0.9, strength))) * (1 + 1.6 * thinned * (1 - thinned))
    return Math.min(flakes.length, flakes.length / FLAKE_RESERVE * share * amount * (1 - (blizzard?.whiteout ?? 0)))
  }
  const visibleNear = () => near.length / 3 * (1 + 2 * ease(0.1, 0.6, blizzard?.strength ?? 0)) * amount * (1 - (blizzard?.whiteout ?? 0))

  const land = (flake: Flake) => {
    const roll = Math.random()
    const side = flake.x < box!.right / 2 ? -1 : 1
    landed.push({ x: flake.x, fallen: 0, vx: Math.random() < 0.35 ? side * 0.35 * (0.6 + 0.4 * roll) : 0, size: flake.size, rested: 0, chance: roll })
  }

  const isStorming = () => (blizzard?.strength ?? 0) > 0.4
  const restsFor = (flake: Landed) => isStorming() ? 3 : 7 + 12 * flake.chance

  // On the card some flakes roll and may drop off its side; the rest shrink and are gone.
  const moveLanded = () => {
    if (!box) return
    const { left, right } = box
    landed = landed.filter((flake) => {
      flake.x += flake.vx
      if (flake.fallen || flake.x < left || flake.x > right) {
        flake.fallen += 0.35
        flake.vx += ((isStorming() ? -1 - flake.chance : 0) - flake.vx) * 0.18
        flake.x += inward(flake.x, flake.fallen, 0.04 + 0.5 * flake.chance ** 1.5)
      } else if (Math.abs(flake.vx) < 0.06) {
        flake.vx = 0
        flake.rested++
      } else flake.vx *= 0.975
      return flake.rested < restsFor(flake) && flake.fallen < area.bottom
    })
  }

  const airAt = (x: number, y: number) => {
    let vx = 0
    let vy = 0
    for (const puff of puffs) {
      const dx = x * CELL - puff.x
      const dy = y * CELL - puff.y
      if (Math.abs(dx) > 315 || Math.abs(dy) > 315) continue
      const force = puff.strength * Math.exp(-(dx * dx + dy * dy) / (2 * 105 ** 2))
      // It curls to either side of the stroke.
      const curl = (puff.vx * dy - puff.vy * dx) / 105 ** 2
      vx += force * (puff.vx - curl * dy)
      vy += force * (puff.vy + curl * dx)
    }
    const slowed = 0.4 / Math.hypot(1, Math.hypot(vx, vy) / 340) * 0.08 / CELL * FRAMES_PER_TICK
    return { x: vx * slowed, y: vy * slowed }
  }

  const moveDrift = (seconds: number) => {
    elapsed += seconds
    if (elapsed > DRIFT_STARTS_S) {
      const share = 1 - Math.exp(-seconds / DRIFT_GROWS_S)
      for (let col = 0; col < level.length; col++) level[col]! += (1 - level[col]!) * share
    }
    const force = (blizzard?.strength ?? 0) / 0.88
    if (force > 0.2 && pile < 0.58) pile += 0.07 * force * seconds * (1 - pile)
    deepest = Math.max(pile ? deepest : 1, ...level.map((_, col) => baseAt(columnMiddle(col))))
    for (let step = 0; step < 3; step++) moveDug(seconds / 3)
  }

  const moveDug = (seconds: number) => {
    caveIn(seconds)
    grains = grains.filter((grain) => {
      grain.vx += (34 * Math.sin(grain.y / 37 + elapsed * 1.7) - grain.vx) * grain.drag * seconds
      grain.vy += ((26 * Math.sin(grain.x / 43 - elapsed) - grain.vy) * grain.drag + 430) * seconds
      grain.x += grain.vx * seconds
      grain.y += grain.vy * seconds
      grain.left -= seconds
      return grain.left > 0
    })
  }

  const columnMiddle = (col: number) => (col + 0.5) * DRIFT_COL_PX

  // Marks a bowl under the pointer's path for the drift to fall to.
  const dig = (from: number, to: number, y: number) => {
    const low = Math.min(from, to)
    const high = Math.max(from, to)
    const above = shown.height - y
    if (above < -14) return
    const reached = level.some((_, col) => {
      const x = columnMiddle(col)
      return x > low - 14 && x < high + 14 && depthAt(x) > Math.max(0.5, above - 12)
    })
    if (!reached) return
    for (let col = 0; col < level.length; col++) {
      const x = columnMiddle(col)
      const floor = Math.max(0, above - BOWL_PX) + 1.5 * (Math.hypot(Math.max(low - 10 - x, x - high - 10, 0), 9) - 9)
      if (floor < depthAt(x)) cutTo[col] = Math.min(cutTo[col] ?? Infinity, floor)
    }
  }

  const caveIn = (seconds: number) => {
    let first = Infinity
    let last = -1
    for (const [col, floor] of cutTo.entries()) {
      if (floor === undefined || floor === Infinity) continue
      first = Math.min(first, col)
      last = col
      const x = columnMiddle(col)
      const depth = depthAt(x)
      const over = depth - floor
      sinking[col] = (sinking[col] ?? 0) + 4200 * seconds
      const drop = Math.min(over, (170 + sinking[col]!) * seconds)
      if (drop > 0) {
        throwUp(drop * DRIFT_COL_PX, x, shown.height - depth, over * 0.7)
        level[col]! *= (depth - drop) / depth
      }
      if (drop >= over) {
        cutTo[col] = Infinity
        sinking[col] = 0
      }
    }
    if (last < 0) return
    const base = level.map((share, col) => share * fullDepth(columnMiddle(col)))
    const from = Math.max(1, first - 13)
    const to = Math.min(level.length - 2, last + 13)
    for (let slide = 0; slide < SLIDES; slide++) {
      for (let col = from; col <= to; col++) base[col] = Math.min(base[col]!, (base[col - 1]! + base[col + 1]!) / 2 + WALL_CURVE)
    }
    for (let col = from; col <= to; col++) level[col] = base[col]! / Math.max(1e-6, fullDepth(columnMiddle(col)))
  }

  // Dug snow sprays up a little, carried along by the hand.
  const throwUp = (dug: number, x: number, top: number, tall: number) => {
    const speed = Math.hypot(hand.vx, hand.vy)
    unthrown += dug * 0.14
    while (unthrown > 0 && grains.length < 2000) {
      const clump = Math.floor(1 + Math.random() ** 3 * 12)
      unthrown -= clump * 5
      if (clump < 2) continue
      const share = 0.2 + Math.random() * 0.6
      grains.push({
        x, y: top + Math.random() * tall, size: clump < 3 ? 1 : 2, drag: clump < 3 ? 4 + Math.random() * 4 : 2.2 + Math.random() / 2,
        vx: 0.32 * (hand.vx * share + (x - hand.x) * 1.1 + (Math.random() - 0.5) * 70),
        vy: 0.32 * (Math.min(0, hand.vy) * share - (50 + speed * 0.36) * (0.25 + Math.random() * 0.75)),
        left: 0.32 + Math.random() * 0.4 + Math.random() * 0.11,
      })
    }
    unthrown = Math.min(unthrown, 0)
  }

  const moveStorm = (now: number, resting: boolean) => {
    const calling = !resting && now - lastInput > STORM_AFTER_MS
    if (storm && storm.frame < STORM_FRAMES && storm.calm < 1) {
      storm.frame += FRAMES_PER_TICK
      storm.calm = Math.min(1, storm.calm + (calling ? 0 : FRAMES_PER_TICK / STORM_CALMS_FRAMES))
      const { frame: at, calm } = storm
      blizzard = {
        frame: at,
        strength: (1 - calm) * 0.88 * (0.4 * ease(0, 60, at) + 0.6 * ease(24, 160, at)) * ease(STORM_FRAMES, 372, at),
        whiteout: (1 - calm) * ease(140, 190, at) * ease(300, 250, at),
        tails: (1 - calm) * ease(0, 74.4, at) * ease(220, 120, at),
        grown: ease(24, 132, at),
        thinned: Math.max(calm, thinning(at)),
        sinking: Math.max(ease(0, 0.4, calm), ease(372, 422, at)),
      }
      return
    }
    blizzard = undefined
    if (calling && (!storm || now - storm.at > STORM_EVERY_MS)) storm = { frame: 0, calm: 0, at: now }
  }

  const draw = () => {
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.clearRect(0, 0, width, height)
    if (!box) return
    const left = Math.floor(-originX / CELL)
    const top = Math.floor(-originY / CELL)
    const cols = Math.ceil((shown.width - originX) / CELL - left) + 1
    const rows = Math.ceil((shown.height - originY) / CELL - top)
    const cells = new Uint8Array(cols * rows)
    // `x` and `y` in cells from the card. What is drawn first keeps its place.
    const dot = (x: number, y: number, size: number) => {
      const col = Math.round(x) - left
      const row = Math.round(y) - top
      if (col >= 0 && col < cols && row >= 0 && row < rows) cells[row * cols + col] ||= size
    }

    for (const { x, y } of incoming) dot((x - shown.left - originX) / CELL, (y - shown.top - originY) / CELL, 2)
    for (let i = 0; i < visibleNear(); i++) if (!near[i]!.hidden) dot(near[i]!.x, near[i]!.y, 2)
    const seen = flakes.slice(0, Math.ceil(visibleFlakes())).filter((flake) => !flake.hidden)
    if (blizzard) drawBlizzard(blizzard, seen, dot, { left, top, cols, rows, middle: Math.round(box.right / 2) })
    for (const flake of seen) dot(flake.x, flake.y, flake.size)
    for (const flake of landed) dot(flake.x, Math.round(flake.fallen), flake.rested > restsFor(flake) / 2 ? 1 : flake.size)

    // The drift covers what falls behind it; its surface is large dots, deeper on slopes facing away from the middle, over small ones.
    const floor = (shown.height - originY) / CELL
    const depths = Array.from({ length: cols }, (_, col) => depthAt(clamp((col + left) * CELL + originX, 0, shown.width)) / CELL)
    for (let col = 0; col < cols; col++) {
      const surface = floor - depths[col]!
      const side = Math.sign(col - cols / 2)
      for (let row = Math.max(0, Math.ceil(surface) - top); row < rows; row++) {
        const below = row + top - surface
        const at = col - side * below * 0.35
        const slope = side * (depths[clamp(Math.round(at + 4), 0, cols - 1)]! - depths[clamp(Math.round(at - 4), 0, cols - 1)]!) / 8
        const soft = (2.5 + 0.55 * depths[col]! * ease(-0.1, 0.45, slope)) * (0.12 + 0.88 * chance(col + left, Math.round(floor) - row - top) ** 1.6)
        cells[row * cols + col] = below < 1.3 + soft ? 2 : 1
      }
    }
    for (const grain of grains) dot((grain.x - originX) / CELL, (grain.y - originY) / CELL, grain.size)

    const wipe = ({ left: from, right: to, top: high, bottom: low }: Box) => {
      for (let row = Math.max(0, Math.ceil(high - 0.3) - top); row < Math.min(rows, low + 0.3 - top); row++) {
        cells.fill(0, row * cols + clamp(Math.ceil(from - 0.3) - left, 0, cols), row * cols + clamp(Math.ceil(to + 0.3) - left, 0, cols))
      }
    }
    wipe({ ...box, top: box.top + 0.3 })
    for (const each of kept) wipe(each)

    context.fillStyle = document.documentElement.getAttribute("data-theme") === "dark" ? COLOR.dark : COLOR.light
    let dots = 0
    context.beginPath()
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i]) continue
      // One path with thousands of dots is slow to fill.
      if (++dots % 100 === 0) {
        context.fill()
        context.beginPath()
      }
      const x = ((i % cols) + left) * CELL + originX
      const y = (Math.floor(i / cols) + top) * CELL + originY
      context.moveTo(x + DOT[cells[i]!]!, y)
      context.arc(x, y, DOT[cells[i]!]!, 0, Math.PI * 2)
    }
    context.fill()
  }

  const drawBlizzard = (storm: Storm, seen: Flake[], dot: (x: number, y: number, size: number) => void, page: { left: number; top: number; cols: number; rows: number; middle: number }) => {
    if (!box) return
    const { left, top, cols, rows } = page
    const { tails, grown } = storm
    const glow = new Float32Array(cols * rows)
    const fall = 0.11 + 0.2 * storm.strength
    const wind = -0.01 + 1.05 * storm.strength ** 1.3 + 0.2 * storm.whiteout
    const reach = 1 + 5 * grown
    for (const [index, flake] of (tails ? seen : []).entries()) {
      // Tails point back along the way the flake came.
      const angle = Math.atan2(fall, Math.max(0, wind))
      const cos = Math.cos(angle)
      const sin = Math.sin(angle)
      const long = tails * (1 + 3 * chance(index, 541))
      const x = Math.round(flake.x)
      const y = Math.round(flake.y)
      for (let step = 1; step < long + 1; step++) if (long + 1 - step >= 0.55) dot(x + step * cos, y - Math.round(step * sin), 1)
      if (grown === 1 || index % 2) continue
      // Every other flake seeds the first patches of the sheets.
      for (let across = -Math.round(reach); across <= reach; across++) {
        for (let along = -Math.round(reach); along <= 2.4 * reach; along++) {
          const col = x + along - left
          const row = Math.round(y + across - along * sin / Math.max(cos, 0.6)) - top
          if (col < 0 || col >= cols || row < 0 || row >= rows) continue
          const at = row * cols + col
          glow[at] = Math.max(glow[at]!, bell(1.3 * Math.hypot(along / (along > 0 ? 2.4 : 1), across * 1.5) / reach))
        }
      }
    }
    if (grown > 0 && storm.thinned < 1) drawSheets({ ...storm, blown, sunk, beat }, box, page, glow, (col, row, size) => dot(col + left, row + top, size))

    // At its height snow bursts in over the edge it blows from.
    const burst = ease(0.45, 0.95, storm.strength / 0.88)
    for (let i = 0; i < rows * 0.5 * burst; i++) {
      const row = chance(i, 703) * rows
      const side = chance(i, 705) < 0.5 ? -1 : 1
      const at = ((storm.frame * (0.8 + 0.6 * chance(i, 706)) / 14 + chance(i, 704)) % 1) * 12
      for (let step = 0; step < 3 && step * 0.6 <= at; step++) {
        const past = at - step * 0.6 - 6
        const solid = burst * (1 - step / 3) * Math.min(1, (6 - past) / 3)
        if (solid >= 0.55) dot(Math.round(cols - 1 - past * (past < 0 ? -1.6 : 0.5)) + left, Math.round(row + side * Math.max(0, past) * 1.8) + top, 1)
      }
    }
  }

  const tick = () => {
    timer = undefined
    const now = performance.now()
    const resting = now - lastInput > (document.hasFocus() ? IDLE_FOCUSED_MS : IDLE_UNFOCUSED_MS)
    if (ticks++ % MEASURE_EVERY === 0) measure()
    // A late tick makes up for the ones it missed, so the pace holds on a busy machine.
    const missed = clamp(Math.floor(now / TICK_MS) - Math.floor(lastTick / TICK_MS), 1, 3)
    lastTick = now
    for (let step = 0; step < missed; step++) {
      amount = clamp(amount + (resting ? -1 : 1) * FRAMES_PER_TICK / FADE_FRAMES, 0, 1)
      frame += FRAMES_PER_TICK
      for (const puff of puffs) puff.strength *= Math.exp(-TICK_MS / 1050)
      puffs = puffs.filter((puff) => puff.strength > 0.03)
      moveStorm(now, resting)
      moveFlakes()
      moveLanded()
      moveDrift(TICK_MS / 1000)
    }
    incoming = catcher?.catching(FRAMES_PER_TICK * missed, blizzard) ?? []
    draw()
    if (!amount) catcher?.onStop()
    if (amount > 0 && !document.hidden) timer = setTimeout(tick, Math.max(TICK_MS / 4, TICK_MS - (performance.now() - now)))
  }

  const wake = () => {
    lastInput = performance.now()
    if (!timer && !document.hidden) timer = setTimeout(tick, TICK_MS)
  }

  const onPointer = (event: PointerEvent) => {
    wake()
    const at = event.timeStamp
    const x = event.clientX - shown.left
    const y = event.clientY - shown.top
    const last = pointer
    pointer = { x, y, at }
    if (x < 0 || y < 0 || x > shown.width || y > shown.height) {
      pointer = undefined
      return
    }
    const passed = last ? Math.max(4, at - last.at) : Infinity
    const speed = (before: number, by: number) => passed > 200 ? 0 : before + (clamp(by / passed * 1000, -1500, 1500) - before) * (1 - Math.exp(-passed / 30))
    hand = { x, vx: last ? speed(hand.vx, x - last.x) : 0, vy: last ? speed(hand.vy, y - last.y) : 0 }
    dig(last?.x ?? x, x, y)
    if (puffFrom && at - puffFrom.at <= 250) {
      const dx = x - puffFrom.x
      const dy = y - puffFrom.y
      const far = Math.hypot(dx, dy)
      if (far < 14) return
      const force = Math.min(1.25, 0.45 + 0.6 * far / (at - puffFrom.at + 1)) * Math.min(1, 90 / far)
      puffs = [...puffs, { x: x - originX, y: y - originY, vx: dx * force, vy: dy * force, strength: 1 }].slice(-160)
    }
    puffFrom = { x, y, at }
  }

  // Runs before the browser paints a new size, so the snow is right in every frame of a resize.
  const redraw = () => { measure(); draw() }
  const resized = new ResizeObserver(redraw)
  measure()
  resized.observe(page)
  if (still) {
    draw()
    const restyled = new MutationObserver(redraw)
    restyled.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
    return () => { resized.disconnect(); restyled.disconnect() }
  }
  const stop = new AbortController()
  const options = { capture: true, passive: true, signal: stop.signal }
  window.addEventListener("pointermove", onPointer, options)
  for (const name of ["pointerdown", "keydown", "wheel", "focus"]) window.addEventListener(name, wake, options)
  document.addEventListener("visibilitychange", wake, options)
  tick()
  return () => {
    stop.abort()
    resized.disconnect()
    clearTimeout(timer)
    catcher?.onStop()
  }
}
