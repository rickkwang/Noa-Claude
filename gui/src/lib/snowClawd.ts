import type { Storm } from "./snowfall"
import { gridChance } from "./snowNoise"

// What happens to the snow on Clawd's head, in frames of 1/30 s: it lands on him four times, he glances about, looks up
// at it and shakes it off. Drawn in his own pixels, 24 across and 16 down, facing right; the composer shows him mirrored.
export const COLS = 24
export const ROWS = 16
const FUR = "#d97757"
const SHADE = "#bf694d"
const EYE = "#141413"
const SNOW = { light: "#edf5fc", mid: "#dceaf8", dark: "#bfd4ec" }
export const isSnow = (ink: string) => Object.values(SNOW).includes(ink)

const LANDINGS = [90, 255, 420, 610]
const STORM_LANDINGS = [70, 125, 175, 225, 275, 325, 380, 435, 495, 555, 150, 195, 245, 290, 340, 390]
const LANDING_COLS = [11, 9, 13, 7, 15, 10, 12, 8, 14, 6, 2, 21, 1, 22, 2, 21]
const SHAKE_AT = 725
const SHAKE_FRAMES = 2.5
const LOOP_FRAMES = 780
const STORM_PACE = 1.3
const SHAKE = [1, -2, 2, -2, 2, -1, 0]
const GLANCES: { until: number; look: number; up?: boolean }[] = [
  { until: 150, look: 0 }, { until: 230, look: 1 }, { until: 330, look: 0 }, { until: 400, look: -1 }, { until: 611, look: 0 },
  { until: 666, look: 1, up: true }, { until: 682, look: 0, up: true }, { until: 722, look: -1, up: true }, { until: 752, look: 0, up: true },
]

export interface Pixel { x: number; y: number; ink: string; alpha?: number }

// `look` is 1 for right, -1 for left; turning shades the side he turns from.
function body(look: number, up: boolean): Pixel[] {
  const pixels: Pixel[] = []
  const turned = Math.abs(look)
  const shaded = turned ? (up ? 1 : 2) : 0
  const armsAt = up ? 5 : 4
  const eyesAt = up ? 1 : 2
  const eyes = turned ? (up ? [7, 8, 17, 18] : [8, 9, 18, 19]) : [6, 7, 16, 17]
  for (let y = 0; y < ROWS; y++) {
    const isArm = y >= armsAt && y < armsAt + 4
    let from = 4
    let to = 19
    if (isArm) {
      from = 0
      to = turned ? (up ? 22 : 21) : 23
    } else if (up && y === 0) {
      from = turned && look > 0 ? 4 : 5
      to = 18
    } else if (up && look > 0 && y < armsAt) from = 3
    for (let x = from; x <= to; x++) {
      if (y >= 12 && ![4, 5, 8, 9, 14, 15, 18, 19].includes(x)) continue
      const isShade = !(up && y === 0) && (x < from + shaded || (isArm && turned && x === 20))
      const ink = (y === eyesAt || y === eyesAt + 1) && eyes.includes(x) ? EYE : isShade ? SHADE : FUR
      // Raised, his crown is the same either way, so only the rest is mirrored.
      pixels.push({ x: look < 0 && !(up && y === 0) ? COLS - 1 - x : x, y, ink })
    }
  }
  return pixels
}

export interface CapFrame { pixels: Pixel[]; isResting: boolean; flying: { x: number; y: number }[] }

export function drawCap(frame: number, landings: number[], stormy: boolean): CapFrame {
  const { look, up = false } = GLANCES.find(({ until }) => frame < until) ?? { look: 0 }
  const sway = frame < SHAKE_AT ? undefined : SHAKE[Math.floor((frame - SHAKE_AT) / SHAKE_FRAMES)]
  let pixels = body(look, up)
  if (sway !== undefined) {
    const brow = Math.min(...pixels.filter(({ ink }) => ink === EYE).map(({ y }) => y))
    // He squints while he shakes.
    pixels = pixels.map(({ x, y, ink }) => ({ x: x + (y < 5 ? sway : y < 12 ? Math.sign(sway) : 0), y, ink: ink === EYE && y === brow ? FUR : ink }))
  }
  const topOf = (col: number) => Math.min(...pixels.filter(({ x }) => x === col).map(({ y }) => y))
  const loose: Pixel[] = []
  const flying: CapFrame["flying"] = []
  const long = stormy ? 150 : 260
  landings.forEach((at, i) => {
    if (at === Infinity) return
    const home = LANDING_COLS[i]!
    const col = home + (sway ?? 0)
    const leaves = SHAKE_AT + SHAKE_FRAMES * (4 - i % 4)
    // In fair weather the first flake sets out before the loop starts over.
    const ahead = stormy ? at - frame : (at - frame + LOOP_FRAMES) % LOOP_FRAMES
    if (ahead > 0 && ahead < long) {
      const drift = !stormy ? -0.042 : i % 2 ? 0.135 : -0.06
      flying.push({ x: home + 0.5 + 3.3 * Math.sin(ahead * 0.035) + drift * ahead, y: (frame < at ? Math.min(topOf(col), 5) : 0) - 0.9 - 148 * ahead / long })
    }
    if (frame >= at && frame < leaves) {
      const heap = frame - at < 5 ? [0, 2, 2] : [1, i % 2 ? 1 : 2, 1]
      heap.forEach((tall, side) => {
        const x = col + side - 1
        const top = topOf(x)
        for (let y = top - tall; y < top; y++) pixels.push({ x, y, ink: side === 2 && tall === 1 ? SNOW.mid : SNOW.light })
      })
    } else if (frame >= leaves && frame < leaves + 20) {
      const t = (frame - leaves) / 30
      const alpha = Math.min(1, (0.67 - t) * 6)
      const start = topOf(LANDING_COLS[0]! + (sway ?? 0)) - 2
      for (let piece = 0; piece < 3; piece++) {
        const side = (i + piece) % 2 ? 1 : -1
        const x = Math.round(home + side * (24 + 22 * gridChance(i, piece, 521)) * t)
        const y = Math.round(start - (12 + 14 * gridChance(i, piece, 522)) * t + 66 * t ** 2)
        loose.push({ x, y, ink: SNOW.light, alpha })
        if (piece === 0) loose.push({ x: x + 1, y, ink: SNOW.mid, alpha }, { x, y: y + 1, ink: SNOW.mid, alpha }, { x: x + 1, y: y + 1, ink: SNOW.dark, alpha })
      }
    }
  })
  return { pixels: [...pixels, ...loose], isResting: look === 0 && !up && sway === undefined, flying }
}

export class SnowOnClawd {
  private frame = 0
  private landings = LANDINGS
  private stormy = false
  private wasStormy = false

  restart(): void {
    this.frame = 0
    this.landings = LANDINGS
    this.stormy = false
  }

  leave(): void {
    this.restart()
    this.wasStormy = false
  }

  // What lies on him stays until he shakes; no more comes.
  private stopLandings(): void {
    this.landings = this.landings.map((at) => at <= this.frame ? at : Infinity)
  }

  advance(frames: number, storm: Storm | undefined): CapFrame {
    this.frame += frames * (this.stormy ? STORM_PACE : 1)
    if (this.frame >= LOOP_FRAMES) this.restart()
    if (storm && !this.wasStormy) {
      const before = this.frame
      const landed = this.landings
      this.landings = STORM_LANDINGS.map((at, i) => before < SHAKE_AT && (landed[i] ?? Infinity) <= before ? -Infinity : at)
      this.frame = storm.frame * STORM_PACE
      this.stormy = true
    } else if (!storm && this.stormy) this.stopLandings()
    this.wasStormy = Boolean(storm)
    return drawCap(this.frame, this.landings, this.stormy)
  }

  // Has him shake off what he carries; false when there is none.
  brush(): boolean {
    if (this.frame >= SHAKE_AT || !this.landings.some((at) => at <= this.frame)) return false
    this.stopLandings()
    this.frame = SHAKE_AT
    return true
  }
}
