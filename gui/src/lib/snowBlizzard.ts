import { bell, clamp, ease, gridChance, noise1, Noise2 } from "./snowNoise"

// A blizzard as sheets of dots: they grow out of the flakes, close to a near whiteout, tear open and sink away.
// Everything is in cells of the snow's grid; `card` is what stands in the wind, which blows to the left.
export interface Sheets { frame: number; grown: number; whiteout: number; thinned: number; blown: number; sunk: number; beat: number }
export interface Box { left: number; right: number; top: number; bottom: number }
interface Page { left: number; top: number; cols: number; rows: number; middle: number }

// Where in the noise it plays; moving these gives a different storm.
const START = { frame: 8900, blown: 1209, grain: 2207, row: 444 }
const SCALE = 2.8
const OPEN = 0.25
const SPREAD = 0.445
const BODY = 0.68

const billow = new Noise2(91)
const broad = new Noise2(92)
const fine = new Noise2(93)
const tuft = new Noise2(81)
const thread = new Noise2(82)
const patch = new Noise2(631)
const edge = new Noise2(7)

// How far a point lies in the card's lee.
export function shelter(card: Box, beat: number, x: number, y: number): number {
  if (x > card.right || y < card.top) return 0
  const ragged = (edge.at((x + beat * 2) / 9, y / 4) - 0.5) * 3
  const inside = Math.min(y - (card.top + (card.left - x) * 0.3), card.bottom + (card.right - x) * 0.3 - y)
  const cover = ease(-4, 2, inside + ragged)
  return cover && cover * bell(Math.hypot(Math.max(0, card.left - x) / 2, Math.max(0, y - card.bottom)) / 13)
}

// `glow` is how close each cell is to a flake while the sheets still grow from them.
export function drawSheets({ frame, grown, whiteout, thinned, blown, sunk, beat }: Sheets, card: Box, page: Page, glow: Float32Array, dot: (col: number, row: number, size: number) => void): void {
  const { cols, rows } = page
  const time = START.frame + frame
  const tick = Math.round(time / 2.5)
  const near = Math.round(START.blown + blown)
  const nearer = Math.round((START.blown + blown) * 1.5)
  const clear = 0.12 ** 1.25 * 1.1 * (1 - whiteout) - 0.05 * whiteout
  const gap = clear + 0.6 * ease(0.3, 0, grown) + thinned ** 1.7 * (0.8 - clear)
  const lean = 0.13 * Math.sin(Math.PI * thinned)
  const streakFrom = 1.02 - 0.5 * OPEN + 1.2 * (clear + thinned) + 2 * (1 - grown)
  const isStreak = (x: number, y: number, held: number) => streakFrom + held < 1 && gridChance(y + 900, 632) < 0.2 && noise1((x + nearer) / 11 + y * 5.3, 633) > streakFrom + held
  const wide = SCALE * Math.max(0.6, cols / 128)
  const half = cols >> 1
  const sinks = Array.from({ length: cols }, (_, col) => Math.floor(sunk * (0.7 + 0.6 * gridChance(col, 771)) + gridChance(col, 772)))

  for (let row = 0; row < rows; row++) {
    const bend = bell((row + page.top - card.top) / 26)
    for (let col = 0; col < cols; col++) {
      const x = col - half
      const cardX = x + page.middle
      const fallen = row - Math.round(rows * 0.75) - sinks[col]!
      const grainRow = fallen + START.row
      const lee = shelter(card, beat, cardX, row + page.top)
      // The rows of the sheets sway, tilt with the wind and part around the card.
      const y = fallen + 1.7 * 9 * wide * (billow.at((x + blown * 0.8) / (30 * wide), fallen / (26 * wide)) - 0.5)
        + x * 0.3 + 0.3 * (card.right - clamp(cardX, card.left, card.right)) * bend
        + 2.8 * Math.sin(x * 0.09 + fallen * 0.063 + time * 0.022)
      const along = x + near
      const cloud = broad.at((x + blown * 1.3) / (26 * wide), y / (9 * wide)) * 0.72 + fine.at(along / (9 * wide), y / (3.5 * wide)) * 0.28
      const wave = Math.sin((x + blown * 2.2) / (0.2 * cols) + y / 30 + cloud * 2.5)
      const mass = (0.588 * (2 * ease(0.28, 0.72, cloud) - 1) + 0.36 * wave + 1.7 * (0.03 + 0.2 * whiteout)) * grown * (1 - thinned)
      const line = Math.round(y)
      const held = 2 * lee + Math.max(0, -mass)
      if (isStreak(x, line, held)) {
        dot(col, row, 2)
        continue
      }
      // A streak keeps the lines beside it empty.
      if (isStreak(x, line - 1, held) || isStreak(x, line + 1, held)) continue
      const density = 0.05 - gap - 1.2 * lee + (mass < 0 ? 0.6 : 1) * mass * (1 - lee)
        - (1 - grown) * (1.5 - 1.1 * glow[row * cols + col]!) + lean * ((x * 128 / cols + 53) / 53.5 - 0.8)
      if (density + BODY + SPREAD / 2 < OPEN) continue
      const weave = ease(0.3525, 0.735, tuft.at(along / (34 * SCALE), y / (3.8 * SCALE)) * 0.62 + thread.at(along / 13, y / 1.2) * 0.38)
      const spot = x + START.grain + grainRow * 131
      const grain = gridChance(spot, tick, 85) < 0.09 ? gridChance(spot, tick, 83) : gridChance(along + grainRow * 7, grainRow)
      const value = density + BODY * weave + (grain - 0.5) * SPREAD
      if (value < OPEN) continue
      const heavy = value - Math.max(0, mass) * (0.55 * (1 - grain) + 0.8 * (1 - weave)) - 0.6
      dot(col, row, heavy >= 0 && heavy >= 0.125 * ease(0.42, 0.62, patch.at(along / 80, y / 7)) ? 2 : 1)
    }
  }
}

// The storm thins in eight overlapping waves rather than evenly.
export function thinning(frame: number): number {
  let share = 0
  for (let wave = 0; wave < 8; wave++) {
    const at = clamp((frame - 5.5 * wave - 372) / 25, 0, 4)
    share += (Math.floor(at) + ease(0.05, 0.65, at % 1)) / 32
  }
  return (share + clamp((frame - 372) / 145.2, 0, 1)) / 2
}
