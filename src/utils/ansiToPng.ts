// @ts-nocheck
/**
 * Render ANSI-escaped terminal text directly to a PNG image.
 *
 * Replaces the previous ansiToSvg → @resvg/resvg-wasm pipeline. The SVG was
 * just a lossy intermediate format for what is fundamentally a grid of
 * (char, fg-color, bold) cells on a flat background. This module skips SVG
 * entirely: it blits a bundled 24×48 bitmap font directly into an RGBA
 * Uint8Array, then encodes the result as a PNG using node:zlib.
 *
 * Why not resvg-wasm: 2.36MB of embedded WASM, a 2.1MB runtime font load
 * from a hardcoded system path (returning [] → blank screenshots when the
 * font isn't found), and ~224ms per render. This path is ~5–15ms, zero
 * external deps, identical output on mac/linux/windows.
 *
 * Font: Fira Code Regular rasterized at 24×48 with 8-bit anti-aliased alpha
 * (SIL OFL 1.1 — see scripts/LICENSE-FiraCode). Covers printable ASCII plus
 * the unicode chars used by /stats output.
 */

import { deflateSync, inflateSync } from 'zlib'
import { stringWidth } from '../ink/stringWidth.js'
import {
  type AnsiColor,
  DEFAULT_BG,
  type ParsedLine,
  parseAnsi,
} from './ansiToSvg.js'

// Glyph cell size — rasterized at output resolution so the default scale=1
// is crisp (no nearest-neighbor upscaling artifacts).
const GLYPH_W = 24
const GLYPH_H = 48
const GLYPH_BYTES = GLYPH_W * GLYPH_H

// Packed font rasterized from Fira Code Regular (SIL OFL 1.1).
// Copyright (c) 2014-2021 The Fira Code Project Authors.
// License: scripts/LICENSE-FiraCode
// Format: [count:u16le][codepoint:u32le, alpha:GLYPH_W*GLYPH_H bytes]...
const FONT_ZLIB_B64 =
  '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'

// Dotted-box fallback for codepoints outside the bundled set.
const FALLBACK_GLYPH = makeFallbackGlyph()

function makeFallbackGlyph(): Uint8Array {
  const g = new Uint8Array(GLYPH_BYTES)
  for (let y = 2; y < GLYPH_H - 4; y++) {
    for (let x = 1; x < GLYPH_W - 1; x++) {
      const onBorder =
        y === 2 || y === GLYPH_H - 5 || x === 1 || x === GLYPH_W - 2
      if (onBorder && (x + y) % 2 === 0) g[y * GLYPH_W + x] = 255
    }
  }
  return g
}

let cachedFont: Map<number, Uint8Array> | null = null

function getFont(): Map<number, Uint8Array> {
  if (cachedFont) return cachedFont
  const buf = inflateSync(Buffer.from(FONT_ZLIB_B64, 'base64'))
  const count = buf.readUInt16LE(0)
  const map = new Map<number, Uint8Array>()
  let off = 2
  for (let i = 0; i < count; i++) {
    const cp = buf.readUInt32LE(off)
    off += 4
    map.set(cp, buf.subarray(off, off + GLYPH_BYTES))
    off += GLYPH_BYTES
  }
  cachedFont = map
  return map
}

export type AnsiToPngOptions = {
  /** Integer zoom factor (nearest-neighbor). Default 1 — the font is already rasterized at output resolution. */
  scale?: number
  /** Horizontal padding in 1× pixels. Default 48. */
  paddingX?: number
  /** Vertical padding in 1× pixels. Default 48. */
  paddingY?: number
  /** Corner radius in 1× pixels. Default 16. */
  borderRadius?: number
  /** Background color. Default: dark gray (same as ansiToSvg). */
  background?: AnsiColor
}

/**
 * Render ANSI-escaped text directly to a PNG buffer.
 * Returns a Buffer containing a valid PNG (RGBA, 8-bit).
 */
export function ansiToPng(
  ansiText: string,
  options: AnsiToPngOptions = {},
): Buffer {
  const {
    scale = 1,
    paddingX = 48,
    paddingY = 48,
    borderRadius = 16,
    background = DEFAULT_BG,
  } = options

  const lines = parseAnsi(ansiText)
  // Trim trailing blank lines (same behavior as ansiToSvg).
  while (
    lines.length > 0 &&
    lines[lines.length - 1]!.every(span => span.text.trim() === '')
  ) {
    lines.pop()
  }
  if (lines.length === 0) {
    lines.push([{ text: '', color: background, bold: false }])
  }

  const cols = Math.max(1, ...lines.map(lineWidthCells))
  const rows = lines.length

  const width = (cols * GLYPH_W + paddingX * 2) * scale
  const height = (rows * GLYPH_H + paddingY * 2) * scale

  // RGBA buffer, pre-filled with the background color.
  const px = new Uint8Array(width * height * 4)
  fillBackground(px, background)
  if (borderRadius > 0) {
    roundCorners(px, width, height, borderRadius * scale)
  }

  // Blit glyphs.
  const font = getFont()
  const padX = paddingX * scale
  const padY = paddingY * scale
  for (let row = 0; row < rows; row++) {
    let col = 0
    for (const span of lines[row]!) {
      for (const ch of span.text) {
        const cp = ch.codePointAt(0)!
        const cellW = stringWidth(ch)
        if (cellW === 0) continue // zero-width (combining marks, etc.)
        const x = padX + col * GLYPH_W * scale
        const y = padY + row * GLYPH_H * scale
        const shade = SHADE_ALPHA[cp]
        if (shade !== undefined) {
          blitShade(px, width, x, y, span.color, background, shade, scale)
        } else {
          const glyph = font.get(cp) ?? FALLBACK_GLYPH
          blitGlyph(px, width, x, y, glyph, span.color, span.bold, scale)
        }
        col += cellW
      }
    }
  }

  return encodePng(px, width, height)
}

/** Terminal column width of a parsed line. */
function lineWidthCells(line: ParsedLine): number {
  let w = 0
  for (const span of line) w += stringWidth(span.text)
  return w
}

function fillBackground(px: Uint8Array, bg: AnsiColor): void {
  for (let i = 0; i < px.length; i += 4) {
    px[i] = bg.r
    px[i + 1] = bg.g
    px[i + 2] = bg.b
    px[i + 3] = 255
  }
}

// Modern terminals render shade chars (░▒▓█) as solid blocks with opacity,
// not the classic VGA dither pattern. Alpha-blend toward background for the
// same look.
const SHADE_ALPHA: Record<number, number> = {
  0x2591: 0.25, // ░
  0x2592: 0.5, // ▒
  0x2593: 0.75, // ▓
  0x2588: 1.0, // █
}

function blitShade(
  px: Uint8Array,
  width: number,
  x: number,
  y: number,
  fg: AnsiColor,
  bg: AnsiColor,
  alpha: number,
  scale: number,
): void {
  const r = Math.round(fg.r * alpha + bg.r * (1 - alpha))
  const g = Math.round(fg.g * alpha + bg.g * (1 - alpha))
  const b = Math.round(fg.b * alpha + bg.b * (1 - alpha))
  const cellW = GLYPH_W * scale
  const cellH = GLYPH_H * scale
  for (let dy = 0; dy < cellH; dy++) {
    const rowBase = ((y + dy) * width + x) * 4
    for (let dx = 0; dx < cellW; dx++) {
      const i = rowBase + dx * 4
      px[i] = r
      px[i + 1] = g
      px[i + 2] = b
    }
  }
}

/**
 * Blit one glyph into the RGBA buffer at (x,y), scaled by `scale`
 * (nearest-neighbor). Alpha-composites over the existing background. Bold is
 * synthesized by boosting alpha toward opaque — a cheap approximation that
 * reads as heavier weight without needing a second font.
 */
function blitGlyph(
  px: Uint8Array,
  width: number,
  x: number,
  y: number,
  glyph: Uint8Array,
  color: AnsiColor,
  bold: boolean,
  scale: number,
): void {
  for (let gy = 0; gy < GLYPH_H; gy++) {
    for (let gx = 0; gx < GLYPH_W; gx++) {
      let a = glyph[gy * GLYPH_W + gx]!
      if (a === 0) continue
      if (bold) a = Math.min(255, a * 1.4)
      const inv = 255 - a
      for (let sy = 0; sy < scale; sy++) {
        const rowBase = ((y + gy * scale + sy) * width + x + gx * scale) * 4
        for (let sx = 0; sx < scale; sx++) {
          const i = rowBase + sx * 4
          px[i] = (color.r * a + px[i]! * inv) >> 8
          px[i + 1] = (color.g * a + px[i + 1]! * inv) >> 8
          px[i + 2] = (color.b * a + px[i + 2]! * inv) >> 8
        }
      }
    }
  }
}

/**
 * Zero out the alpha channel in the four corner regions outside a
 * quarter-circle of radius `r`. Produces rounded-rect corners.
 */
function roundCorners(
  px: Uint8Array,
  width: number,
  height: number,
  r: number,
): void {
  const r2 = r * r
  for (let dy = 0; dy < r; dy++) {
    for (let dx = 0; dx < r; dx++) {
      const ox = r - dx - 0.5
      const oy = r - dy - 0.5
      if (ox * ox + oy * oy <= r2) continue
      // Top-left, top-right, bottom-left, bottom-right.
      px[(dy * width + dx) * 4 + 3] = 0
      px[(dy * width + (width - 1 - dx)) * 4 + 3] = 0
      px[((height - 1 - dy) * width + dx) * 4 + 3] = 0
      px[((height - 1 - dy) * width + (width - 1 - dx)) * 4 + 3] = 0
    }
  }
}

// --- PNG encoding -----------------------------------------------------------

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CRC_TABLE = makeCrcTable()

function makeCrcTable(): Uint32Array {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    t[n] = c >>> 0
  }
  return t
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.alloc(4 + data.length)
  body.write(type, 0, 'ascii')
  body.set(data, 4)
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), 8 + data.length)
  return out
}

/**
 * Encode an RGBA pixel buffer as PNG. Minimal encoder: 8-bit depth,
 * color type 6 (RGBA), filter 0 (none) on every scanline, single IDAT.
 */
function encodePng(px: Uint8Array, width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  ihdr[10] = 0 // compression: deflate
  ihdr[11] = 0 // filter method
  ihdr[12] = 0 // interlace: none

  // IDAT: each scanline prefixed with filter byte 0.
  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1)
    raw[dst] = 0
    raw.set(px.subarray(y * stride, (y + 1) * stride), dst + 1)
  }
  const idat = deflateSync(raw)

  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0)),
  ])
}
