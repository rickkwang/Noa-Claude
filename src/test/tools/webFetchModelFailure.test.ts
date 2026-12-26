import { afterAll, expect, test } from 'bun:test'

// The small model that reads fetched pages is not served, as when a gateway has it switched off.
const provider = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () =>
    Response.json(
      { type: 'error', error: { type: 'not_found_error', message: 'off' } },
      { status: 404 },
    ),
})
const saved = {
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  ANTHROPIC_SMALL_FAST_MODEL: process.env.ANTHROPIC_SMALL_FAST_MODEL,
}
afterAll(() => {
  provider.stop(true)
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

test('WebFetch fails instead of returning a model error as the page', async () => {
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${provider.port}`
  process.env.ANTHROPIC_API_KEY = 'fixture'
  process.env.ANTHROPIC_SMALL_FAST_MODEL = 'switched-off-model'
  const { applyPromptToMarkdown } = await import(
    '../../tools/WebFetchTool/utils.js'
  )
  const error = await applyPromptToMarkdown(
    'Summarize.',
    'PAGE',
    new AbortController().signal,
    true,
    false,
  ).then(
    text => new Error(`returned: ${text}`),
    e => e as Error,
  )
  expect(error.message).toMatch(/small model.*switched-off-model/s)
  expect(error.message).not.toContain('--model')
})
