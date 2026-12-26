import assert from 'node:assert/strict'
import { createElement as h, type ComponentType, type ReactNode } from 'react'
import { Markdown, StreamingMarkdown } from '../src/components/Markdown.js'
import { renderToScreen, scanPositions } from '../src/ink/render-to-screen.js'
import { TerminalSizeContext } from '../src/ink/components/TerminalSizeContext.js'
import { charInCellAt } from '../src/ink/screen.js'
import { AppStateProvider } from '../src/state/AppState.js'
import { enableConfigs } from '../src/utils/config.js'
import { applyMarkdown } from '../src/utils/markdown.js'

import { PassThrough } from 'node:stream'
import instances from '../src/ink/instances.js'
import { renderSync } from '../src/ink/root.js'
import { startSelection, updateSelection, clearSelection } from '../src/ink/selection.js'

enableConfigs()
const stdout = Object.assign(new PassThrough(), { columns: 80, rows: 20, isTTY: true }) as unknown as NodeJS.WriteStream
stdout.resume()
const sized = (columns: number, child: ReactNode) =>
  h(TerminalSizeContext.Provider, { value: { columns, rows: 40 } }, h(AppStateProvider, null, child))
const view = (text: string, final = false) =>
  h(AppStateProvider, null, h(final ? Markdown : StreamingMarkdown, { children: text }))
const app = renderSync(view('alpha'), { stdout, stdin: new PassThrough() as unknown as NodeJS.ReadStream, patchConsole: false })
try {
  const ink = instances.get(stdout)!
  function snapshot(text: string, final = false) {
    app.rerender(view(text, final))
    ink.onRender()
    startSelection(ink.selection, 0, 0)
    updateSelection(ink.selection, 79, 4)
    const result = ink.getSelectedText().trimEnd()
    clearSelection(ink.selection)
    return result
  }
  assert.equal(snapshot('alpha\r'), 'alpha')
  assert.equal(snapshot('alpha\r\nbeta'), 'alpha\nbeta')
  const text = 'alpha\r\nbeta\rgamma'
  assert.equal(snapshot(text), 'alpha\nbeta\ngamma')
  assert.equal(snapshot(text, true), 'alpha\nbeta\ngamma')
} finally {
  app.unmount()
}
for (const component of [StreamingMarkdown, Markdown]) {
  for (const width of [80, 40, 120]) {
    const render = (text: string) =>
      renderToScreen(sized(width, h(component, { children: text })), width).screen
    const paragraphs = ['alpha', 'beta', 'gamma', 'delta', 'epsilon']
    const screen = render(paragraphs.join('\r\n\r\n'))
    for (const [i, word] of paragraphs.entries()) {
      assert.deepEqual(scanPositions(screen, word), [{ row: i * 2, col: 0, len: word.length }])
    }
    const long = render('word '.repeat(120) + '**ENDING**')
    assert.equal(scanPositions(long, 'ending').length, 1)
    assert.equal(scanPositions(long, '**ending**').length, 0)
  }
}
// Every prefix of a streamed reply is laid out as the finished message will be.
{
  const rows = (component: ComponentType<{ children: string }>, text: string) => {
    const { screen } = renderToScreen(sized(80, h(component, { children: text })), 80)
    return Array.from({ length: screen.height }, (_, y) =>
      Array.from({ length: screen.width }, (_, x) => charInCellAt(screen, x, y) ?? ' ').join('').trimEnd()).join('\n').trimEnd()
  }
  const long = (separator: string) => Array.from({ length: 120 }, (_, i) => `${i + 1}. item ${i} ${'word '.repeat(12)}`).join(separator)
  for (const text of [
    'Changes:\n- one\n- two\n\nNext:\n\n- a\n\n- b\n\nend',
    'Run:\n```sh\nls\n```\nthen text\n```\nx\n```\n\nend',
    '# Title\ntext\n## Next\n- a\n### Last\n> quote\n\n---\nafter\n\n\n\nend',
    'Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nend',
  ]) {
    for (let end = 1; end <= text.length; end++) {
      const part = text.slice(0, end)
      assert.equal(rows(StreamingMarkdown, part), rows(Markdown, part), `streamed layout of ${JSON.stringify(part)}`)
    }
  }
  for (const text of [long('\n'), long('\n\n')]) assert.equal(rows(StreamingMarkdown, text), rows(Markdown, text))
  console.log('Streamed layout matched the finished layout at every prefix')
}
// marked's anchored rules must not rescan the rest of the document for every block.
{
  const text = 'The **quick** brown fox.\n\n- one\n- two\n\n'.repeat(4000)
  const start = performance.now()
  applyMarkdown(text, 'dark')
  const ms = performance.now() - start
  assert.ok(ms < 2000, `${text.length} characters of Markdown took ${ms.toFixed(0)}ms`)
  console.log(`Formatted ${text.length} characters in ${ms.toFixed(0)}ms`)
}
console.log('Streaming and final Markdown matched at 80, 40 and 120 columns')
// A link ends where CJK text or full-width punctuation follows it; CJK in a path stays.
process.env.FORCE_HYPERLINK = '1'
{
  const targets = (text: string) => [...applyMarkdown(text, 'dark').matchAll(/\x1b]8;[^;]*;([^\x07]*)\x07/g)].map(m => m[1]).filter(Boolean)
  for (const [text, href] of [
    ['打开 http://localhost:3000这个地址看看', 'http://localhost:3000'],
    ['见 https://example.com/docs。然后', 'https://example.com/docs'],
    ['看 https://zh.wikipedia.org/wiki/中文 页面', 'https://zh.wikipedia.org/wiki/中文'],
    ['见 https://en.wikipedia.org/wiki/Foo_(bar)。', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
  ] as const) assert.deepEqual(targets(text), [href], `link target for ${text}`)
  console.log('Link targets stop before CJK text')
}
process.exit(0)
