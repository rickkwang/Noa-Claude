/**
 * Terminal images over the kitty graphics protocol, using Unicode placeholders.
 *
 * The PNG is sent once as a virtual placement (U=1), and the screen buffer holds
 * ordinary cells: U+10EEEE plus two diacritics (row, column), with the image id
 * as the foreground color. Images therefore scroll, clip and repaint like text,
 * and the cell diff needs no special case.
 */

export const PLACEHOLDER = '\u{10EEEE}'

const CHUNK_SIZE = 4096
const PROBE_ID = 31
// Any put for an image that does not exist. kitty redraws placeholder cells
// only after a graphics command, so each frame ends with one there.
const KITTY_REFRESH = '\x1b_Ga=p,U=1,q=2,i=4294967295\x1b\\'

// Row/column diacritics in protocol order (hex code points and ranges).
const DIACRITICS = expandRanges(
  '305 30d-30e 310 312 33d-33f 346 34a-34c 350-352 357 35b 363-36f ' +
  '483-487 592-595 597-599 59c-5a1 5a8-5a9 5ab-5ac 5af 5c4 610-617 ' +
  '657-65b 65d-65e 6d6-6dc 6df-6e2 6e4 6e7-6e8 6eb-6ec 730 732-733 ' +
  '735-736 73a 73d 73f-741 743 745 747 749-74a 7eb-7f1 7f3 816-819 ' +
  '81b-823 825-827 829-82d 951 953-954 f82-f83 f86-f87 135d-135f 17dd ' +
  '193a 1a17 1a75-1a7c 1b6b 1b6d-1b73 1cd0-1cd2 1cda-1cdb 1ce0 1dc0-1dc1 ' +
  '1dc3-1dc9 1dcb-1dcc 1dd1-1de6 1dfe 20d0-20d1 20d4-20d7 20db-20dc 20e1 ' +
  '20e7 20e9 20f0 2cef-2cf1 2de0-2dff a66f a67c-a67d a6f0-a6f1 a8e0-a8f1 ' +
  'aab0 aab2-aab3 aab7-aab8 aabe-aabf aac1 fe20-fe26 10a0f 10a38 ' +
  '1d185-1d189 1d1aa-1d1ad 1d242-1d244',
)

/** Largest cell box a placeholder can address in either direction. */
export const MAX_IMAGE_CELLS = DIACRITICS.length

export type TerminalImageSupport = {
  cellWidth: number
  cellHeight: number
}

type TransmittedImage = { png: string; cols: number; rows: number }

let support: TerminalImageSupport | null = null
let isKitty = false
const supportListeners = new Set<() => void>()

let nextId = 1 + Math.floor(Math.random() * 0xefffff)
const images = new Map<number, TransmittedImage>()
const pendingSend = new Set<number>()
const pendingDelete = new Set<number>()
let requestFrame: (() => void) | null = null

function expandRanges(ranges: string): string[] {
  return ranges.split(' ').flatMap(range => {
    const [first, last = first] = range.split('-').map(hex => parseInt(hex, 16))
    return Array.from({ length: last! - first! + 1 }, (_, i) =>
      String.fromCodePoint(first! + i),
    )
  })
}

/**
 * Whether the terminal that answered XTVERSION draws Unicode placeholders.
 * Other terminals speak the graphics protocol without them, so a graphics
 * reply alone is not enough. tmux and screen answer with their own name.
 */
export function drawsImagePlaceholders(terminalName: string): boolean {
  if (/^ghostty\b/i.test(terminalName)) return true
  const kitty = /^kitty\((\d+)\.(\d+)/.exec(terminalName)
  return kitty !== null && (Number(kitty[1]) > 0 || Number(kitty[2]) >= 28)
}

export const GRAPHICS_QUERY = `\x1b_Gi=${PROBE_ID},s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\`
export const GRAPHICS_QUERY_ID = PROBE_ID

export function setTerminalImageSupport(
  next: TerminalImageSupport | null,
  terminalName: string,
): void {
  isKitty = terminalName.startsWith('kitty')
  if (
    next?.cellWidth === support?.cellWidth &&
    next?.cellHeight === support?.cellHeight
  ) {
    return
  }
  support = next
  for (const listener of supportListeners) listener()
}

export function getTerminalImageSupport(): TerminalImageSupport | null {
  return support
}

export function subscribeTerminalImageSupport(listener: () => void): () => void {
  supportListeners.add(listener)
  return () => {
    supportListeners.delete(listener)
  }
}

/** The alt-screen renderer registers here so an image change gets a frame. */
export function setTerminalImageHost(schedule: (() => void) | null): void {
  requestFrame = schedule
}

export function allocateImageId(): number {
  // 24 bits: the id travels as a truecolor foreground.
  nextId = nextId >= 0xffffff ? 1 : nextId + 1
  return nextId
}

/** Queue an image (or its new size) for the next frame. `png` is base64. */
export function putTerminalImage(
  id: number,
  png: string,
  cols: number,
  rows: number,
): void {
  images.set(id, { png, cols, rows })
  pendingSend.add(id)
  pendingDelete.delete(id)
  requestFrame?.()
}

export function removeTerminalImage(id: number): void {
  if (!images.delete(id)) return
  pendingSend.delete(id)
  pendingDelete.add(id)
  requestFrame?.()
}

/** Clearing the screen can drop image data, so send every live image again. */
export function resendTerminalImages(): void {
  for (const id of images.keys()) pendingSend.add(id)
}

/** Drain the queued commands. They must precede the frame's cell writes. */
export function takeTerminalImageCommands(): string {
  let out = ''
  for (const id of pendingDelete) out += `\x1b_Ga=d,d=I,i=${id},q=2\x1b\\`
  for (const id of pendingSend) out += transmit(id, images.get(id)!)
  pendingDelete.clear()
  pendingSend.clear()
  return out
}

export function terminalImageFrameSuffix(): string {
  return isKitty && images.size > 0 ? KITTY_REFRESH : ''
}

function transmit(id: number, { png, cols, rows }: TransmittedImage): string {
  const box = `c=${cols},r=${rows},p=1`
  const head = `a=T,U=1,q=2,f=100,i=${id},${box}`
  if (png.length <= CHUNK_SIZE) return `\x1b_G${head};${png}\x1b\\`
  let out = ''
  for (let offset = 0; offset < png.length; offset += CHUNK_SIZE) {
    const more = offset + CHUNK_SIZE < png.length ? 1 : 0
    const control = offset === 0 ? `${head},m=${more}` : `m=${more},q=2`
    out += `\x1b_G${control};${png.slice(offset, offset + CHUNK_SIZE)}\x1b\\`
  }
  // Repeat the placement: a chunked transmit can lose its virtual placement.
  return `${out}\x1b_Ga=p,U=1,q=2,i=${id},${box}\x1b\\`
}

/** One ANSI line per row. Every cell names its position, so any can be redrawn alone. */
export function imagePlaceholderLines(
  id: number,
  cols: number,
  rows: number,
): string[] {
  const color = `\x1b[38;2;${(id >> 16) & 255};${(id >> 8) & 255};${id & 255}m`
  return Array.from({ length: rows }, (_, row) => {
    let line = color
    for (let col = 0; col < cols; col++) {
      line += PLACEHOLDER + DIACRITICS[row]! + DIACRITICS[col]!
    }
    return `${line}\x1b[39m`
  })
}
