#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
execFileSync('bun', ['run', 'build:dev'], { cwd: root, stdio: 'inherit' })
const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const workingTreeDirty = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).trim() !== ''
const dir = join(tmpdir(), `noa-tool-expansion-${process.pid}`)
const cwd = join(dir, 'workspace')
const config = join(dir, 'config')
mkdirSync(cwd, { recursive: true })
mkdirSync(config)
mkdirSync(join(dir, 'home'))

const socket = `noa-tool-expansion-${process.pid}`
const sleep = ms => new Promise(r => setTimeout(r, ms))
const tmux = (...args) => execFileSync('tmux', ['-L', socket, ...args], { encoding: 'utf8' })
const screen = () => tmux('capture-pane', '-p', '-t', 'ui')
const keys = (...args) => tmux('send-keys', '-t', 'ui', ...args)
const save = (name, value) => writeFileSync(join(dir, `${name}.txt`), value)
const assert = (value, message) => { if (!value) throw Error(message) }

let requests = 0
const requestLog = []
let secondFinalStarted = false
let releaseSecondFinal = () => {}
const secondFinalGate = new Promise(resolve => { releaseSecondFinal = resolve })
const server = createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  let body = {}
  try { body = JSON.parse(text) } catch {}
  if (req.url.includes('count_tokens')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"input_tokens":100}')
    return
  }
  const messages = body.messages ?? []
  let lastPrompt = messages.length - 1
  while (lastPrompt >= 0 && !(messages[lastPrompt].role === 'user' && (typeof messages[lastPrompt].content === 'string' || messages[lastPrompt].content.some(c => c.type === 'text' && !c.text.startsWith('<'))))) lastPrompt--
  const prompt = typeof messages[lastPrompt]?.content === 'string'
    ? messages[lastPrompt].content
    : messages[lastPrompt]?.content.filter(c => c.type === 'text').map(c => c.text).join(' ') ?? ''
  const isTarget = prompt.includes('expand-target') && (body.tools ?? []).some(t => t.name === 'Bash')
  const isSecondTarget = prompt.includes('expand-target-two')
  const answered = messages.slice(lastPrompt + 1).filter(m => m.role === 'assistant').length
  requestLog.push({ prompt: prompt.slice(-200), isTarget, isSecondTarget, answered })
  writeFileSync(join(dir, 'requests.json'), JSON.stringify(requestLog, null, 2))
  requests++
  let content
  let stop = 'end_turn'
  if (prompt.includes('expand-fill')) {
    content = [{ type: 'text', text: `${prompt.match(/expand-fill-\d+/)?.[0]}_DONE\n${Array.from({ length: 4 }, (_, i) => `FILLER_DETAIL_${i}`).join('\n')}` }]
  } else if (isTarget && answered === 0) {
    content = [{ type: 'tool_use', id: isSecondTarget ? 'toolu_expand_e2e_two' : 'toolu_expand_e2e', name: 'Bash', input: { command: `python3 -c 'for i in range(800): print(f"TOOL_OUTPUT_LINE_{i:04d} abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")'`, description: 'Generate long expandable output' } }]
    stop = 'tool_use'
  } else if (isTarget) {
    if (isSecondTarget) {
      secondFinalStarted = true
      await secondFinalGate
    }
    content = [{ type: 'text', text: isSecondTarget ? 'EXPAND_E2E_DONE_TWO' : 'EXPAND_E2E_DONE' }]
  } else {
    content = [{ type: 'text', text: 'ok' }]
  }
  const message = { id: `msg_${requests}`, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 30 } }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  emit('message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 0 } } })
  content.forEach((block, index) => {
    emit('content_block_start', { type: 'content_block_start', index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } })
    emit('content_block_delta', { type: 'content_block_delta', index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
    emit('content_block_stop', { type: 'content_block_stop', index })
  })
  emit('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 30 } })
  emit('message_stop', { type: 'message_stop' })
  res.end()
})
await new Promise(r => server.listen(0, '127.0.0.1', r))

const apiKey = 'sk-' + 'noa-tool-expansion-e2e'
const globalConfig = JSON.stringify({
  theme: 'dark-ansi',
  hasCompletedOnboarding: true,
  lastOnboardingVersion: '99.0.0',
  customApiKeyResponses: { approved: [apiKey.slice(-20)], rejected: [] },
  projects: { [realpathSync(cwd)]: { hasTrustDialogAccepted: true, allowedTools: [], mcpContextUris: [] } },
})
writeFileSync(join(config, '.config.json'), globalConfig)
writeFileSync(join(config, '.claude.json'), globalConfig)
writeFileSync(join(config, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }))
const env = {
  PATH: process.env.PATH,
  HOME: join(dir, 'home'),
  TERM: 'xterm-256color',
  CLAUDE_CONFIG_DIR: config,
  CLAUDE_CODE_PRODUCT_DIR: config,
  ANTHROPIC_API_KEY: apiKey,
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  NOA_CLAUDE_NO_FLICKER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  NOA_CLAUDE_NO_THINKING: '1',
  CLAUDE_CODE_COMMIT_LOG: join(dir, 'commits.log'),
  CLAUDE_CODE_FRAME_TIMING_LOG: join(dir, 'frames.jsonl'),
}
const quote = value => `'${value.replaceAll("'", "'\\''")}'`
let exit = 0
try {
  const command = 'env -i ' + Object.entries(env).map(([key, value]) => `${key}=${quote(value)}`).join(' ') + ` bun ${quote(join(root, 'dist/main-dev.js'))} --model claude-haiku-5-5`
  tmux('new-session', '-d', '-s', 'ui', '-x', '120', '-y', '45', '-c', cwd, command)
  const wait = async (name, predicate, timeout = 20000) => {
    const until = Date.now() + timeout
    while (Date.now() < until) {
      const value = screen()
      if (predicate(value)) {
        save(name, value)
        return value
      }
      await sleep(25)
    }
    save(`${name}-timeout`, screen())
    throw Error(`Timeout ${name}\n${screen()}`)
  }
  const submit = async value => {
    keys('-l', value)
    await sleep(30)
    keys('Enter')
  }
  const click = async row => {
    keys('-l', `\x1b[<0;20;${row}M`)
    keys('-l', `\x1b[<0;20;${row}m`)
  }

  await wait('startup', value => value.includes('? for shortcuts') || value.includes('shift+tab'))
  for (let i = 0; i < 35; i++) {
    await submit(`expand-fill-${i} please`)
    await wait(`fill-${i}`, value => value.includes(`expand-fill-${i}_DONE`))
  }
  await submit('expand-target please')
  const done = await wait('done', value => value.includes('EXPAND_E2E_DONE'))
  const targetRow = done.split('\n').findIndex(line => line.includes('Ran 1 bash command')) + 1
  assert(targetRow > 0, `Collapsed tool group not found\n${done}`)
  await click(targetRow)
  await wait('expanded', value => value.includes('TOOL_OUTPUT_LINE_'))
  await sleep(1000)
  const expanded = screen()
  const collapseRow = expanded.split('\n').findIndex(line => line.includes('TOOL_OUTPUT_LINE_')) + 1
  assert(collapseRow > 0, `Expanded tool output not found\n${expanded}`)
  await click(collapseRow)

  const samples = []
  let firstCollapsed
  const started = performance.now()
  for (let i = 0; i < 50; i++) {
    const at = Math.round(performance.now() - started)
    const value = screen()
    const collapsed = value.includes('Ran 1 bash command') && !value.includes('TOOL_OUTPUT_LINE_')
    const sample = { at, collapsed, nonblank: value.split('\n').filter(line => line.trim()).length }
    samples.push(sample)
    save(`collapse-${String(i).padStart(2, '0')}-${at}ms`, value)
    if (collapsed && !firstCollapsed) firstCollapsed = sample
    await sleep(4)
  }
  assert(firstCollapsed, 'No collapsed frame observed')
  const blankFrames = samples.filter(sample => sample.nonblank < 20)
  assert(!blankFrames.length, `Blank collapsed frames: ${JSON.stringify(blankFrames)}`)

  tmux('kill-session', '-t', 'ui')
  secondFinalStarted = false
  tmux('new-session', '-d', '-s', 'ui', '-x', '120', '-y', '45', '-c', cwd, command)
  await wait('second-startup', value => value.includes('? for shortcuts') || value.includes('shift+tab'))
  await submit('expand-target-two please')
  await wait('second-tool-ready', value => secondFinalStarted && value.includes('Running 1 bash command'))
  const secondTool = screen()
  const secondToolRow = secondTool.split('\n').findLastIndex(line => line.includes('1 bash command')) + 1
  assert(secondToolRow > 0, `Second collapsed tool group not found\n${secondTool}`)
  await click(secondToolRow)
  await wait('second-expanded', value => value.includes('TOOL_OUTPUT_LINE_'))
  for (let i = 0; i < 3; i++) {
    keys('-l', `\x1b[<64;20;20M`)
    await sleep(50)
  }
  await wait('scrolled-away', value => value.includes('Jump to bottom'))
  releaseSecondFinal()
  await wait('new-message-pill', value => value.includes('1 new message ↓'))
  const secondExpanded = screen()
  const secondCollapseRow = secondExpanded.split('\n').findIndex(line => line.includes('TOOL_OUTPUT_LINE_')) + 1
  assert(secondCollapseRow > 0, `Second expanded tool output not found\n${secondExpanded}`)
  await click(secondCollapseRow)
  await wait('second-collapsed-bottom', value => value.includes('EXPAND_E2E_DONE_TWO') && !value.includes('TOOL_OUTPUT_LINE_') && !value.includes('new message ↓'))

  console.log(JSON.stringify({ result: 'pass', command: 'bun scripts/e2e-tool-expansion.mjs', revision, workingTreeDirty, inputs: { fillerTurns: 35, toolOutputLines: 800, terminal: '120x45' }, firstCollapsed, blankFrames, pillAtBottom: false, dir }, null, 2))
} catch (error) {
  exit = 1
  console.error(error.stack)
  console.error(JSON.stringify({ result: 'fail', command: 'bun scripts/e2e-tool-expansion.mjs', revision, workingTreeDirty, inputs: { fillerTurns: 35, toolOutputLines: 800, terminal: '120x45' }, dir }, null, 2))
} finally {
  try { tmux('kill-server') } catch {}
  server.close()
}
process.exit(exit)
