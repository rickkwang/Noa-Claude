import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { createElement as h, createRef } from 'react'
import { jumpBy } from '../src/components/ScrollKeybindingHandler.js'
import { AlternateScreen } from '../src/ink/components/AlternateScreen.js'
import Box from '../src/ink/components/Box.js'
import ScrollBox, { type ScrollBoxHandle } from '../src/ink/components/ScrollBox.js'
import Text from '../src/ink/components/Text.js'
import { useAnimationFrame } from '../src/ink/hooks/use-animation-frame.js'
import { useDeclaredCursor } from '../src/ink/hooks/use-declared-cursor.js'
import instances from '../src/ink/instances.js'
import { useTerminalViewport } from '../src/ink/hooks/use-terminal-viewport.js'
import { SYNC_OUTPUT_SUPPORTED } from '../src/ink/terminal.js'
import { renderToScreen, scanPositions } from '../src/ink/render-to-screen.js'
import { renderSync } from '../src/ink/root.js'

import Output from '../src/ink/output.js'
import { CharPool, HyperlinkPool, StylePool, createScreen } from '../src/ink/screen.js'
import { createSelectionState, getSelectedText, startSelection, updateSelection } from '../src/ink/selection.js'

const stylePool = new StylePool()
const screen = createScreen(12, 4, stylePool, new CharPool(), new HyperlinkPool())
const paint = new Output({ width: 12, height: 4, screen, stylePool })
paint.write(0, 0, 'XXXXXXXXXXXX\nYYYYYYYYYYYY\nZZZZZZZZZZZZ\nWWWWWWWWWWWW', [false, true, false, false])
paint.clip({ x1: 4, x2: 5, y1: 0, y2: 2 })
paint.write(0, 0, 'abc\ndef', [false, true])
paint.unclip()
paint.clip({ x1: 3, x2: 6, y1: 2, y2: 3 })
paint.write(2, 2, 'ab\tc')
paint.unclip()
paint.clip({ x1: 3, x2: 9, y1: 3, y2: 4 })
paint.write(2, 3, 'a\tb')
paint.unclip()
const selection = createSelectionState()
startSelection(selection, 0, 0)
updateSelection(selection, 11, 3)
assert.equal(getSelectedText(selection, paint.get()), 'XXXXXXXXXXXXYYYYYYYYYYYY\nZZZb  ZZZZZZ\nWWW     bWWW')

// Text that fits its row only if its margin is ignored wraps, and the next line stays below it.
const margined = renderToScreen(h(Box, { flexDirection: 'column' },
  h(Box, null, h(Box, { marginLeft: 2, flexShrink: 0 }, h(Text, null, `${'a'.repeat(34)} tail`))),
  h(Text, null, 'below')), 40).screen
assert.deepEqual(scanPositions(margined, 'tail'), [{ row: 1, col: 2, len: 4 }])
assert.deepEqual(scanPositions(margined, 'below'), [{ row: 2, col: 0, len: 5 }])

const stdout = Object.assign(new PassThrough(), { columns: 80, rows: 20, isTTY: true }) as unknown as NodeJS.WriteStream
let output = ''
stdout.on('data', chunk => { output += chunk })
function Input({ value }: { value: string }) {
  const caret = useDeclaredCursor({ line: 1, column: value.length, active: true })
  return h(Box, { ref: caret, height: 4, flexShrink: 0 }, h(Text, null, '\n' + value))
}
const ref = createRef<ScrollBoxHandle>()
let ticks = 0
function Animation() {
  const [viewport, time] = useAnimationFrame(32)
  ticks = time
  return h(Box, { ref: viewport }, h(Text, null, String(time)))
}
function view(height: number) {
  return h(AlternateScreen, null,
    h(ScrollBox, { ref, stickyScroll: true, flexGrow: 1, flexDirection: 'column' },
      h(Box, { height, flexShrink: 0 }), h(Animation)),
    h(Box, { height: 4, flexShrink: 0 }))
}
const app = renderSync(view(5), { stdout, stdin: new PassThrough() as unknown as NodeJS.ReadStream, patchConsole: false })
async function animated() {
  await Bun.sleep(150)
  const start = ticks
  await Bun.sleep(350)
  return ticks > start
}
try {
  instances.get(stdout)!.setAltScreenActive(true)
  let previousRows = 0
  for (const [rows, value] of [[30, 'abcd'], [31, 'abcde'], [32, 'abcdef'], [32, 'abcdefg']] as const) {
    output = ''
    app.rerender(h(AlternateScreen, null,
      h(ScrollBox, { ref, stickyScroll: true, flexGrow: 1, flexDirection: 'column' },
        Array.from({ length: rows }, (_, i) => h(Text, { key: i }, String(i)))),
      h(Input, { value })))
    await Bun.sleep(150)
    if (rows === previousRows + 1) {
      assert.equal(output.includes('\x1b[1S'), SYNC_OUTPUT_SUPPORTED)
      assert.equal(ref.current!.getScrollTop(), rows - 16)
    }
    previousRows = rows
    const position = output.match(/\x1b\[\d+;\d+H/g)?.at(-1)
    console.log(rows, value, JSON.stringify(position))
    assert.equal(position, `\x1b[18;${value.length + 1}H`)
  }
  app.rerender(view(5))
  assert.ok(await animated())
  const s = ref.current!
  app.rerender(view(60))
  const growth = await animated()
  assert.equal(s.getScrollTop(), 45)
  s.scrollTo(44)
  const clipped = await animated()
  s.scrollTo(0)
  assert.equal(await animated(), false)
  s.scrollToBottom()
  const returned = await animated()
  s.scrollTo(40)
  await Bun.sleep(150)
  app.rerender(view(30))
  await Bun.sleep(150)
  assert.equal(s.getScrollHeight() - s.getViewportHeight(), 15)
  jumpBy(s, -8)
  await Bun.sleep(150)
  const result = { growth, clipped, returned, pageUp: s.getScrollTop(), sticky: s.isSticky() }
  console.log(result)
  assert.deepEqual(result, { growth: true, clipped: false, returned: true, pageUp: 7, sticky: false })

  // holdOnShrink: 20 rows tall, content above, `below` rows beside the box.
  const held = async (content: number, holdOnShrink: boolean, below = 4) => {
    app.rerender(h(AlternateScreen, null,
      h(ScrollBox, { key: 'hold', ref, stickyScroll: true, holdOnShrink, flexGrow: 1, flexDirection: 'column' },
        h(Box, { height: content, flexShrink: 0 })),
      h(Box, { height: below, flexShrink: 0 })))
    await Bun.sleep(60)
    return ref.current!.getScrollTop()
  }
  const holds = {
    start: await held(40, false),
    shrinkHeld: await held(36, true),
    growthFillsHeldRows: await held(39, true),
    keptWhenTurnedOff: await held(39, false),
    growthPastHeldRows: await held(42, false),
    rowsMovedBelowBox: await held(39, true, 7),
    movedBack: await held(42, true),
    capped: [await held(35, true), await held(32, true)],
    releasedByLaterShrink: await held(31, false),
    grownAgain: await held(40, true),
    largeDropNotHeld: await held(10, true),
  }
  console.log(holds)
  assert.deepEqual(holds, {
    start: 24, shrinkHeld: 24, growthFillsHeldRows: 24, keptWhenTurnedOff: 24, growthPastHeldRows: 26,
    rowsMovedBelowBox: 26, movedBack: 26,
    capped: [26, 24], releasedByLaterShrink: 15, grownAgain: 24, largeDropNotHeld: 0,
  })

  const visibility: boolean[] = []
  function Oscillator() {
    const [node, { isVisible }] = useTerminalViewport()
    visibility.push(isVisible)
    return h(Box, { ref: node, marginTop: isVisible ? 21 : 0, height: 1 })
  }
  app.rerender(h(AlternateScreen, null,
    h(ScrollBox, { key: 'oscillator', ref, stickyScroll: false, flexGrow: 1, flexDirection: 'column' },
      h(Oscillator), h(Box, { height: 40 }))))
  await Bun.sleep(400)
  assert.deepEqual(visibility, [true, false, true, false, true])
  ref.current!.scrollTo(30)
  await Bun.sleep(150)
  assert.equal(ref.current!.getScrollTop(), 30)
  assert.equal(visibility.at(-1), false)
} finally {
  app.unmount()
}
