// What the terminal and desktop app receive and show around thinking, run
// against the real source pipeline with scripted responses and no network.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const artifacts = mkdtempSync(join(tmpdir(), 'noa-thinking-display-'))
for (const name of Object.keys(process.env)) if (/^(NOA_|CLAUDE_|ANTHROPIC_|OPENAI_|USER_TYPE$|.*GROWTHBOOK.*)/.test(name)) delete process.env[name]
assert.notEqual(process.env.NODE_ENV, 'test', 'Use NODE_ENV=development for real transport')
const config = join(artifacts, 'config')
mkdirSync(config, { recursive: true })
writeFileSync(join(config, 'settings.json'), '{}')
// An interactive session only uses an environment key the user has approved.
for (const name of ['.claude.json', '.config.json']) writeFileSync(join(config, name), JSON.stringify({ customApiKeyResponses: { approved: ['isolated-dummy'], rejected: [] } }))
process.env.CLAUDE_CONFIG_DIR = config
process.env.CLAUDE_CODE_PRODUCT_DIR = config
process.env.ANTHROPIC_API_KEY = 'isolated-dummy'
;(globalThis as any).MACRO = { VERSION: '1.17.0', DISPLAY_VERSION: '1.17.0', BUILD_TIME: '' }
process.chdir(artifacts)

const UPDATES = 'thinking-display-updates-2026-08-18'
const COUNT = 'thinking-token-count-2026-05-13'
const REDACT = 'redact-thinking-2026-02-12'
const requests: { beta: string[]; body: any }[] = []
let redactedBlock = false
const fixtureFetch = (async (input: any, init: any) => {
  const request = new Request(input, init)
  const body = await request.json() as any
  requests.push({ beta: (request.headers.get('anthropic-beta') ?? '').split(',').map(value => value.trim()), body })
  const estimate = { type: 'thinking_delta', thinking: '', estimated_tokens: 150 }
  const blocks: [any, any[]][] = [
    redactedBlock
      ? [{ type: 'redacted_thinking', data: 'b3BhcXVl' }, [estimate, estimate]]
      : [{ type: 'thinking', thinking: '', signature: '' }, [estimate, estimate, { type: 'thinking_delta', thinking: 'late summary' }, { type: 'signature_delta', signature: 'c2ln' }]],
    [{ type: 'text', text: '' }, [{ type: 'text_delta', text: 'DONE' }]],
  ]
  const events: any[] = [{ type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }]
  blocks.forEach(([content_block, deltas], index) => {
    events.push({ type: 'content_block_start', index, content_block })
    for (const delta of deltas) events.push({ type: 'content_block_delta', index, delta })
    events.push({ type: 'content_block_stop', index })
  })
  events.push({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' })
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}) as typeof fetch
Object.assign(fixtureFetch, { preconnect: () => {} })
globalThis.fetch = fixtureFetch

const { enableConfigs } = await import('../src/utils/config.js')
enableConfigs()
const { setIsInteractive } = await import('../src/bootstrap/state.js')
const { queryModelWithStreaming } = await import('../src/services/api/claude.js')
const { createUserMessage, createAssistantMessage, handleMessageFromStream, deserialize } = { ...await import('../src/utils/messages.js'), deserialize: (await import('../src/utils/conversationRecovery.js')).deserializeMessages }
const { asSystemPrompt } = await import('../src/utils/systemPromptType.js')
const { getEmptyToolPermissionContext } = await import('../src/Tool.js')
const { clearBetasCaches } = await import('../src/utils/betas.js')
const { resetSettingsCache } = await import('../src/utils/settings/settingsCache.js')
const { groupActivityBlocks } = await import('../gui/src/agent/toolActivity.js')

async function send(model: string, options: { interactive?: boolean; summaries?: boolean; baseUrl?: string } = {}) {
  writeFileSync(join(config, 'settings.json'), JSON.stringify(options.summaries ? { showThinkingSummaries: true } : {}))
  resetSettingsCache()
  clearBetasCaches()
  setIsInteractive(options.interactive ?? true)
  process.env.ANTHROPIC_BASE_URL = options.baseUrl ?? 'https://api.anthropic.com'
  let length = 0
  const lengthState = {}
  const outputs: any[] = []
  for await (const event of queryModelWithStreaming({
    messages: [createUserMessage({ content: 'respond DONE' })],
    systemPrompt: asSystemPrompt([]),
    thinkingConfig: { type: 'adaptive' },
    tools: [],
    signal: new AbortController().signal,
    options: { model, getToolPermissionContext: async () => getEmptyToolPermissionContext(), isNonInteractiveSession: !(options.interactive ?? true), querySource: 'repl_main_thread', agents: [], hasAppendSystemPrompt: false, mcpTools: [], fetchOverride: fixtureFetch, maxOutputTokensOverride: 1024 },
  })) {
    outputs.push(event)
    handleMessageFromStream(event as any, () => {}, text => { length += text.length }, () => {}, () => {}, undefined, undefined, undefined, lengthState)
  }
  assert.ok(requests.length, `no request: ${JSON.stringify(outputs).slice(0, 300)}`)
  const { beta, body } = requests.at(-1)!
  const has = (name: string) => beta.includes(name)
  return { seen: { display: body.thinking?.display, updates: has(UPDATES), count: has(COUNT), redact: has(REDACT) }, length, outputs }
}

const failures: string[] = []
async function check(name: string, run: () => unknown) {
  try { await run(); console.log('pass', name) } catch (error: any) { failures.push(name); console.log('FAIL', name, '—', String(error?.message).split('\n').slice(0, 8).join(' ')) }
}
const expect = (name: string, args: Parameters<typeof send>, seen: object) => check(name, async () => assert.deepEqual((await send(...args)).seen, seen))

for (const model of ['claude-sonnet-5-6', 'claude-opus-5-6[1m]', 'claude-sonnet-5-5']) await expect(`terminal ${model} asks for progress notes`, [model], { display: 'updates', updates: true, count: true, redact: false })
await expect('terminal with summaries on', ['claude-sonnet-5-6', { summaries: true }], { display: 'summarized', updates: false, count: true, redact: false })
for (const model of ['claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8']) await expect(`terminal ${model} asks for progress notes`, [model], { display: 'updates', updates: true, count: true, redact: false })
await check('older models keep redacted thinking', async () => {
  const { seen } = await send('claude-sonnet-4-6')
  assert.deepEqual({ ...seen, display: seen.display ?? null }, { display: null, updates: false, count: true, redact: true })
})
await expect('SDK and print mode keep summaries', ['claude-sonnet-5-6', { interactive: false }], { display: 'summarized', updates: false, count: false, redact: false })
await expect('custom gateway gets no new headers', ['claude-sonnet-5-6', { baseUrl: 'http://127.0.0.1:3425' }], { display: 'summarized', updates: false, count: false, redact: false })

const { setSessionThinkingDisplay } = await import('../src/utils/thinking.js')
const chosen = async (value: 'summarized' | 'updates' | null, options: { baseUrl?: string } = {}) => {
  setSessionThinkingDisplay(value)
  const { seen } = await send('claude-sonnet-5-6', { interactive: false, ...options })
  setSessionThinkingDisplay(undefined)
  return [seen.display, seen.updates]
}
await check('a client can switch an SDK session to progress notes and back', async () => {
  assert.deepEqual(await chosen('updates'), ['updates', true])
  assert.deepEqual(await chosen('summarized'), ['summarized', true])
  assert.deepEqual(await chosen(null), ['summarized', true])
  assert.deepEqual(await chosen('updates', { baseUrl: 'http://127.0.0.1:3425' }), ['summarized', false])
})
await check('Foundry gets no token counts', async () => {
  process.env.CLAUDE_CODE_USE_FOUNDRY = '1'
  const { getAllModelBetas } = await import('../src/utils/betas.js')
  setIsInteractive(true)
  clearBetasCaches()
  assert.ok(!getAllModelBetas('claude-sonnet-5-6').includes(COUNT))
  delete process.env.CLAUDE_CODE_USE_FOUNDRY
  clearBetasCaches()
})
await check('which models accept progress updates', async () => {
  const { modelSupportsProgressUpdates } = await import('../src/utils/thinking.js')
  for (const id of ['fable-5', 'mythos-5', 'opus-5', 'opus-5-6', 'sonnet-5', 'sonnet-5-6', 'haiku-5-5', 'opus-4-7', 'opus-4-8']) assert.equal(modelSupportsProgressUpdates(`claude-${id}`), true, id)
  for (const id of ['mythos-preview', 'opus-4-6', 'sonnet-4-6', 'haiku-4-5']) assert.equal(modelSupportsProgressUpdates(`claude-${id}`), false, id)
})
await check('interleaved streams count separately', () => {
  const stream = (event: any) => ({ type: 'stream_event', event }) as any
  const start = stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } })
  const delta = (thinking: string, estimated_tokens?: number) => stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking, estimated_tokens } })
  const reader = () => {
    const state = {}
    const counted = { length: 0 }
    return { counted, read: (event: any) => handleMessageFromStream(event, () => {}, text => { counted.length += text.length }, () => {}, () => {}, undefined, undefined, undefined, state) }
  }
  const first = reader()
  const second = reader()
  first.read(start)
  first.read(delta('', 10))
  second.read(start)
  first.read(delta('summary already counted'))
  second.read(delta('plain'))
  assert.equal(first.counted.length, 40)
  assert.equal(second.counted.length, 5)
})
await check('token estimates move the counter once', async () => {
  const { length } = await send('claude-sonnet-5-6')
  assert.equal(length, 2 * 150 * 4 + 'DONE'.length)
})
await check('estimates on a redacted block', async () => {
  redactedBlock = true
  const { outputs, length } = await send('claude-sonnet-5-6')
  redactedBlock = false
  assert.ok(outputs.some(event => event.type === 'assistant' && event.message.content[0]?.type === 'redacted_thinking'))
  assert.equal(length, 2 * 150 * 4 + 'DONE'.length)
})

const history = () => {
  const reply = createAssistantMessage({ content: [{ type: 'thinking', thinking: '', signature: 'c2ln' }, { type: 'text', text: 'ok' }] as any })
  reply.message.model = 'claude-sonnet-5-6'
  return [createUserMessage({ content: 'hi' }), reply, createUserMessage({ content: 'again' })]
}
const resumedThinking = (baseUrl: string) => {
  process.env.ANTHROPIC_BASE_URL = baseUrl
  return deserialize(history()).flatMap((message: any) => message.type === 'assistant' ? message.message.content : []).filter((block: any) => block.type === 'thinking').length
}
const { setMainLoopModelOverride } = await import('../src/bootstrap/state.js')
const resumeAs = (model: string, baseUrl: string) => {
  setMainLoopModelOverride(model)
  return resumedThinking(baseUrl)
}
await check('resume on the Anthropic API keeps thinking', () => assert.equal(resumeAs('claude-sonnet-5-6', 'https://api.anthropic.com'), 1))
await check('resume through a gateway keeps thinking', () => assert.equal(resumeAs('claude-sonnet-5-6', 'http://127.0.0.1:3425'), 1))
await check('resume on a non-Claude model drops thinking', () => assert.equal(resumeAs('kimi/k3.1-pro', 'http://127.0.0.1:3425'), 0))
setMainLoopModelOverride(undefined)

await check('showThinkingSummaries outranks a client asking for progress notes', async () => {
  setSessionThinkingDisplay('updates')
  const { seen } = await send('claude-sonnet-5-6', { interactive: false, summaries: true })
  setSessionThinkingDisplay(undefined)
  assert.equal(seen.display, 'summarized')
})
await check('a thought line does not move into the next turn', async () => {
  const { collapseReadSearchGroups } = await import('../src/utils/collapseReadSearch.js')
  const { FileReadTool } = await import('../src/tools/FileReadTool/FileReadTool.js')
  const reply = (uuid: string, block: any, extra = {}) => ({ type: 'assistant', uuid, timestamp: '', message: { id: uuid, content: [block] }, ...extra })
  const prompt = (uuid: string) => ({ type: 'user', uuid, timestamp: '', message: { role: 'user', content: [{ type: 'text', text: 'go' }] } })
  const note = reply('note', { type: 'thinking', thinking: 'note' }, { thoughtMs: 9000 })
  const read = reply('read', { type: 'tool_use', id: 'tool', name: 'Read', input: { file_path: '/fixture' } })
  const thought = (messages: any[]) => collapseReadSearchGroups(messages as any, [FileReadTool] as any).map((message: any) => message.thoughtMs ?? 0)
  assert.deepEqual(thought([note, read]), [0, 9000])
  assert.deepEqual(thought([note, prompt('next'), read]), [9000, 0, 0])
})
await check('desktop hides only finished empty thinking', () => {
  const thinking = (text: string, done: boolean) => ({ kind: 'thinking' as const, text, done })
  const kinds = (block: any) => groupActivityBlocks([block]).map(unit => unit.kind)
  assert.deepEqual(kinds(thinking('', true)), [])
  assert.deepEqual(kinds(thinking('', false)), ['thinking'])
  assert.deepEqual(kinds(thinking('note', true)), ['thinking'])
})

writeFileSync(join(artifacts, 'requests.json'), JSON.stringify(requests, null, 1))
const exitCode = failures.length ? 1 : 0
const revision = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD'], { cwd: import.meta.dir }).stdout.toString().trim()
writeFileSync(join(artifacts, 'run.json'), JSON.stringify({ command: 'bun run e2e:thinking-display', revision, inputs: 'scripted responses in this file', failures, exit: exitCode }, null, 1))
console.log(`artifacts: ${artifacts}`)
console.log(failures.length ? `${failures.length} failed` : 'all passed')
process.exit(exitCode)
