export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
export const smooth = (t: number) => t * t * (3 - 2 * t)
// Eases from 0 at `from` to 1 at `to`, which may be the smaller one.
export const ease = (from: number, to: number, value: number) => smooth(clamp((value - from) / (to - from), 0, 1))
export const bell = (value: number) => Math.exp(-value * value)

// The usual integer hash for value noise: a fixed random number per grid point and salt.
export function gridChance(x: number, y: number, salt = 0): number {
  let h = (x * 374761393 + y * 668265263 + salt * 0x7fffffff) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32
}

export function noise1(x: number, row: number, salt = 0): number {
  const col = Math.floor(x)
  const near = gridChance(col, row, salt)
  return near + (gridChance(col + 1, row, salt) - near) * smooth(x - col)
}

// Remembers the grid square it last read, as neighbouring dots mostly share one.
export class Noise2 {
  private corners = [0, 0, 0, 0]
  private col = NaN
  private row = NaN
  constructor(private salt: number) {}

  at(x: number, y: number): number {
    const col = Math.floor(x)
    const row = Math.floor(y)
    if (col !== this.col || row !== this.row) {
      this.col = col
      this.row = row
      for (let i = 0; i < 4; i++) this.corners[i] = gridChance(col + (i & 1), row + (i >> 1), this.salt)
    }
    const [a, b, c, d] = this.corners as [number, number, number, number]
    const across = smooth(x - col)
    const upper = a + (b - a) * across
    return upper + (c + (d - c) * across - upper) * smooth(y - row)
  }
}
