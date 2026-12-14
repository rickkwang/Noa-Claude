import Anthropic, { APIConnectionError } from '@anthropic-ai/sdk'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { getAnthropicClient } from '../../../services/api/client.js'
import { getAssistantMessageFromError } from '../../../services/api/errors.js'
import { formatAPIError } from '../../../services/api/errorUtils.js'
import { is529Error, withRetry } from '../../../services/api/withRetry.js'

// vertex-sdk and bedrock-sdk wrap credential failures in an APIConnectionError
// whose `cause` is the original error. withRetry must still see them as cloud
// auth errors, which rebuild the client (fresh credentials) before retrying;
// a plain connection error retries on the same client.

const ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
] as const
const original = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]))

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k]
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (original[k] === undefined) delete process.env[k]
    else process.env[k] = original[k]
  }
})

function wrapped(cause?: Error) {
  return new APIConnectionError({ message: 'Failed to acquire credentials.', cause })
}

/** Fails once with `error`, then succeeds; returns how many clients were built. */
async function clientsBuiltAfterOneFailure(error: unknown): Promise<number> {
  let built = 0
  let attempts = 0
  const gen = withRetry(
    async () => {
      built++
      return {} as Anthropic
    },
    async () => {
      if (attempts++ === 0) throw error
      return 'ok'
    },
    { maxRetries: 1, model: 'claude-opus-4-8', thinkingConfig: { type: 'disabled' } },
  )
  let step = await gen.next()
  while (!step.done) step = await gen.next()
  expect(step.value).toBe('ok')
  return built
}

describe('withRetry cloud credential errors wrapped by the provider SDKs', () => {
  test('plain connection error keeps the client (control)', async () => {
    process.env.CLAUDE_CODE_USE_VERTEX = '1'
    expect(await clientsBuiltAfterOneFailure(wrapped())).toBe(1)
  })

  test('Vertex: wrapped google-auth-library error rebuilds the client', async () => {
    process.env.CLAUDE_CODE_USE_VERTEX = '1'
    const cause = new Error(
      'Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication/getting-started for more information.',
    )
    expect(await clientsBuiltAfterOneFailure(wrapped(cause))).toBe(2)
  })

  test('Bedrock: wrapped CredentialsProviderError rebuilds the client', async () => {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    const cause = Object.assign(new Error('Could not load credentials from any providers'), {
      name: 'CredentialsProviderError',
    })
    expect(await clientsBuiltAfterOneFailure(wrapped(cause))).toBe(2)
  })
})

describe('formatAPIError for wrapped cloud credential errors', () => {
  test('surfaces the underlying reason', () => {
    const cause = new Error(
      'Unable to read the credential file specified by the GOOGLE_APPLICATION_CREDENTIALS environment variable.',
    )
    const error = new APIConnectionError({
      message: 'Failed to acquire Google OAuth credentials.',
      cause,
    })
    expect(formatAPIError(error)).toBe(
      'Failed to acquire Google OAuth credentials. Unable to read the credential file specified by the GOOGLE_APPLICATION_CREDENTIALS environment variable.',
    )
  })

  test('leaves the generic connection error unchanged', () => {
    const error = new APIConnectionError({ cause: new TypeError('fetch failed') })
    expect(formatAPIError(error)).toBe(
      'Unable to connect to API. Check your internet connection',
    )
  })
})

// Errors thrown by a real SDK client, so a change in the SDK's message format
// or error fields shows up here.
describe('errors as the SDK throws them', () => {
  async function errorFrom(fetch: () => Promise<Response>, stream = false): Promise<any> {
    const client = new Anthropic({ apiKey: 'test', baseURL: 'http://127.0.0.1:9', maxRetries: 0, fetch })
    try {
      const result = await client.messages.create({
        model: 'test',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
        stream,
      })
      for await (const _ of result as AsyncIterable<unknown>);
    } catch (error) {
      return error
    }
  }
  const body = (type: string, message: string, code?: string) =>
    JSON.stringify({ type: 'error', error: { type, message, code }, request_id: 'req_1' })
  const badRequest = (message: string, code?: string) =>
    errorFrom(
      async () =>
        new Response(body('invalid_request_error', message, code), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
    )

  test('an overload sent inside a 200 stream counts as a 529', async () => {
    const error = await errorFrom(
      async () =>
        new Response(`event: error\ndata: ${body('overloaded_error', 'Overloaded')}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        }),
      true,
    )
    expect(error.status).toBeUndefined()
    expect(is529Error(error)).toBe(true)
  })

  test('formatAPIError shows only the API message', async () => {
    expect(formatAPIError(await badRequest('bad field'))).toBe('400 bad field')
  })

  test.each([
    ['Your input exceeds the context window of this model.', 'context_length_exceeded', 'context'],
    ['Input is too long.', undefined, 'context'],
    ['Input is too long.', 'policy_blocked', 'other'],
  ])('a 400 "%s" with code %s is a %s failure', async (message, code, category) => {
    process.env.ANTHROPIC_API_KEY = 'test'
    const result = getAssistantMessageFromError(await badRequest(message, code), 'test', {
      messagesForAPI: [],
    })
    expect(result).toMatchObject({
      apiFailureCategory: category,
      message: { content: [{ text: category === 'context' ? 'Prompt is too long' : `API Error: 400 ${message}` }] },
    })
  })

  test('formatAPIError names the code of a failed connection', async () => {
    const error = await errorFrom(async () => {
      throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
    })
    expect(formatAPIError(error)).toBe('Unable to connect to API (ECONNREFUSED)')
  })
})

// bedrock-sdk once pulled in a second SDK copy, whose errors failed every
// instanceof check here.
test('Bedrock sends its own API version and throws errors withRetry recognizes', async () => {
  process.env.CLAUDE_CODE_USE_BEDROCK = '1'
  process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH = '1'
  const versions: unknown[] = []
  const errorFrom = async (status: number): Promise<unknown> => {
    const client = await getAnthropicClient({
      maxRetries: 0,
      fetchOverride: async (_url, init) => {
        versions.push(JSON.parse(String(init?.body)).anthropic_version)
        return new Response('{"message":"rejected"}', {
          status,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    return client.messages
      .create({ model: 'test', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] })
      .then(() => undefined, (error: unknown) => error)
  }
  expect(is529Error(await errorFrom(529))).toBe(true)
  expect(await clientsBuiltAfterOneFailure(await errorFrom(403))).toBe(2)
  expect(versions).toEqual(['bedrock-2023-05-31', 'bedrock-2023-05-31'])
})
