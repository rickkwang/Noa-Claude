import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { createElement as h, type ReactNode } from 'react'
import sharp from 'sharp'

process.env.NOA_CLAUDE_NO_FLICKER = '1'
delete process.env.NOA_CLAUDE_IMAGE_THUMBNAILS
delete process.env.CLAUDE_CODE_IMAGE_THUMBNAILS

const { ImageThumbnails } = await import('../src/components/ImageThumbnails.js')
const { AlternateScreen } = await import('../src/ink/components/AlternateScreen.js')
const { default: Box } = await import('../src/ink/components/Box.js')
const { default: ScrollBox } = await import('../src/ink/components/ScrollBox.js')
const { default: useInput } = await import('../src/ink/hooks/use-input.js')
const { default: instances } = await import('../src/ink/instances.js')
const { renderSync } = await import('../src/ink/root.js')
const { stringWidth } = await import('../src/ink/stringWidth.js')
const { default: sliceAnsi } = await import('../src/utils/sliceAnsi.js')
const { getCachedThumbnail, renderThumbnail } = await import('../src/utils/imageThumbnail.js')
const { imagePlaceholderLines, MAX_IMAGE_CELLS } = await import('../src/ink/terminal-images.js')

const PLACEHOLDER = '\u{10EEEE}'
const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#c03020' } }).png().toBuffer().then(b => b.toString('base64'))
const wide = await image(1200, 800)
const small = await image(40, 20)

// Every placeholder cell is one column wide, whatever its diacritics.
assert.equal(MAX_IMAGE_CELLS, 297)
assert.equal(stringWidth(imagePlaceholderLines(1, MAX_IMAGE_CELLS, 1)[0]!), MAX_IMAGE_CELLS)

// Clipping a row cuts whole cells and nothing more.
const row = imagePlaceholderLines(1, 200, 1)[0]!
for (const [start, end] of [[0, 196], [100, 150], [199, 200]] as const) {
  const cut = sliceAnsi(row, start, end)
  assert.equal(cut.split(PLACEHOLDER).length - 1, end - start)
  assert.equal(stringWidth(cut), end - start)
}

type Transmission = { id: number; cols: number; rows: number; width: number; height: number }

function parse(output: string) {
  const sent: Transmission[] = []
  const deleted: number[] = []
  let head: Record<string, string> = {}
  let data = ''
  for (const [, control, payload = ''] of output.matchAll(/\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\/g)) {
    const keys = Object.fromEntries(control!.split(',').map(pair => pair.split('=')))
    if (keys.a === 'd') deleted.push(Number(keys.i))
    if (keys.a === 'T') {
      assert.equal(keys.U, '1')
      head = keys
      data = ''
    } else if (keys.a) {
      continue
    }
    assert.ok(payload.length <= 4096)
    data += payload
    if (keys.m === '1') continue
    const png = Buffer.from(data, 'base64')
    sent.push({ id: Number(head.i), cols: Number(head.c), rows: Number(head.r), width: png.readUInt32BE(16), height: png.readUInt32BE(20) })
  }
  return { sent, deleted, cells: output.split(PLACEHOLDER).length - 1, output }
}

type Layout = (images: string[]) => ReactNode
const plainLayout: Layout = images => h(ImageThumbnails, { images })

async function session(name: string | null, images: string[], layout = plainLayout) {
  let output = ''
  let lastOutput = ''
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} })
  const stdout = Object.assign(new PassThrough(), { columns: 120, rows: 60, isTTY: true })
  stdout.on('data', chunk => {
    const text = String(chunk)
    output += text
    const reply = text.replace(/[^\x1b]*(\x1b\[>0q|\x1b\[c|\x1b\[16t|\x1b_G[^\x1b]*a=q[^\x1b]*\x1b\\)?|\x1b/g, (_, query?: string) => {
      if (query === '\x1b[>0q') return name ? `\x1bP>|${name}\x1b\\` : ''
      if (query === '\x1b[c') return '\x1b[?62;22c'
      if (query === '\x1b[16t') return '\x1b[6;20;10t'
      return query ? '\x1b_Gi=31;OK\x1b\\' : ''
    })
    if (reply) setImmediate(() => stdin.write(reply))
  })
  const View = ({ images }: { images: string[] }) => {
    useInput(() => {})
    return h(AlternateScreen, null, layout(images))
  }
  const app = renderSync(h(View, { images }), {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    patchConsole: false,
  })
  const ink = instances.get(stdout as unknown as NodeJS.WriteStream)!
  ink.setAltScreenActive(true, true)
  const settle = async () => {
    await Bun.sleep(400)
    const { output: text, ...result } = parse(output)
    lastOutput = text
    output = ''
    return result
  }
  return {
    settle,
    text: () => lastOutput,
    /** What the whole screen shows now, not only what changed. */
    async redraw() {
      ink.forceRedraw()
      return settle()
    },
    click: (col: number, row: number) => ink.dispatchClick(col, row),
    show: (next: string[]) => app.rerender(h(View, { images: next })),
    resize(columns: number, rows: number) {
      Object.assign(stdout, { columns, rows })
      stdout.emit('resize')
    },
    end: () => app.unmount(),
  }
}

// Terminals without placeholder support get nothing.
for (const name of [null, 'WezTerm 20240203', 'kitty(0.27.1)', 'tmux 3.6']) {
  const plain = await session(name, [wide])
  assert.deepEqual(await plain.settle(), { sent: [], deleted: [], cells: 0 }, String(name))
  plain.end()
}

const tty = await session('ghostty 1.4.0', [wide, small])
let frame = await tty.settle()
console.log('thumbnails', JSON.stringify(frame))
const [first, second] = frame.sent
assert.deepEqual({ ...first, id: 0 }, { id: 0, cols: 24, rows: 8, width: 240, height: 160 })
assert.deepEqual({ ...second, id: 0 }, { id: 0, cols: 8, rows: 2, width: 40, height: 20 })
assert.equal(frame.cells, 24 * 8 + 8 * 2)

tty.click(10, 4)
frame = await tty.settle()
console.log('enlarged', JSON.stringify(frame))
assert.deepEqual(frame.sent.at(-1), { id: first!.id, cols: 116, rows: 39, width: 1160, height: 773 })

tty.click(10, 4)
frame = await tty.settle()
assert.deepEqual(frame.sent.at(-1), first)

// A resize clears the screen, so both images are sent again at the new size.
tty.resize(60, 24)
frame = await tty.settle()
console.log('resized', JSON.stringify(frame))
assert.deepEqual(frame.sent.findLast(i => i.id === first!.id), { ...first, cols: 17, rows: 6, width: 170, height: 113 })
assert.ok(frame.sent.some(i => i.id === second!.id))

tty.show([wide])
frame = await tty.settle()
assert.deepEqual(frame.deleted, [second!.id])

process.env.NOA_CLAUDE_IMAGE_THUMBNAILS = '0'
tty.show([wide, small])
frame = await tty.settle()
assert.deepEqual(frame, { sent: [], deleted: [first!.id], cells: 0 })
tty.end()
delete process.env.NOA_CLAUDE_IMAGE_THUMBNAILS

// A sideways photo is shown upright.
const photo = (await sharp(Buffer.from(await image(600, 300), 'base64')).withMetadata({ orientation: 6 }).jpeg().toBuffer()).toString('base64')
const upright = await session('ghostty 1.4.0', [photo])
frame = await upright.settle()
console.log('upright', JSON.stringify(frame))
assert.deepEqual({ ...frame.sent[0], id: 0 }, { id: 0, cols: 8, rows: 8, width: 80, height: 160 })
upright.end()

// An image that has a size but cannot be decoded keeps its box.
const broken = Buffer.concat([Buffer.from(wide, 'base64').subarray(0, 60), Buffer.alloc(300, 7)]).toString('base64')
const undecodable = await session('ghostty 1.4.0', [broken])
frame = await undecodable.settle()
assert.deepEqual([frame.sent, frame.cells], [[], 0])
await undecodable.redraw()
assert.match(undecodable.text(), /No.*preview/)
assert.equal(undecodable.text().split('╰').length, 2)
undecodable.end()

// A limited row draws the latest images and counts the others.
const limited = await session('ghostty 1.4.0', [wide, wide, small, small, small], images => h(ImageThumbnails, { images, limit: 3 }))
frame = await limited.settle()
assert.deepEqual(frame.sent.map(i => i.cols), [8, 8, 8])
await limited.redraw()
assert.match(limited.text(), /\+2.*images/)
limited.end()

// Enlarging an image in a list pinned to its bottom scrolls all of it into view,
// and shrinking it back does not leave the list scrolled past its end.
const list = await session('ghostty 1.4.0', [wide], images =>
  h(ScrollBox, { height: 59, flexDirection: 'column', stickyScroll: true },
    h(Box, { height: 100, flexShrink: 0 }),
    h(ImageThumbnails, { images }),
    h(Box, { height: 20, flexShrink: 0 })))
await list.settle()
assert.equal((await list.redraw()).cells, 24 * 8)
list.click(10, 33)
await list.settle()
frame = await list.redraw()
console.log('enlarged in list', JSON.stringify(frame))
assert.equal(frame.cells, 116 * 39)
list.click(10, 33)
await list.settle()
assert.equal((await list.redraw()).cells, 24 * 8)
list.end()

// Only the latest sizes of an image stay in memory.
for (const width of [50, 60, 70]) await renderThumbnail(wide, { width, height: 50 }, () => true)
assert.deepEqual([50, 60, 70].map(width => getCachedThumbnail(wide, { width, height: 50 }) !== undefined), [false, true, true])

// Images nobody waits for any more are not decoded.
assert.equal(await renderThumbnail(wide, { width: 33, height: 33 }, () => false), null)

console.log('PASS terminal images')
process.exit(0)
