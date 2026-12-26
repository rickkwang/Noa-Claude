import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { APIUserAbortError } from '@anthropic-ai/sdk'
import { getAttributionHeader } from '../../../constants/system.js'
import { getAnthropicClient } from '../../../services/api/client.js'
import { createOpenAIShimClient } from '../../../services/api/openaiShim.js'
import {
  createAssistantMessage, createUserMessage, normalizeMessagesForAPI,
} from '../../../utils/messages.js'
import { buildCompactSummaryMessages } from '../../../services/compact/compact.js'
import { PROVIDER_EFFORT_LEVELS_ENV_KEY } from '../../../utils/model/providerModels.js'

type CapturedRequest = {
  url: string
  body: Record<string, unknown>
  headers?: Headers
}

function captureClient(baseURL = 'https://api.example.test/v1') {
  const captured: CapturedRequest[] = []
  const fetchOverride = (async (url: string, init: RequestInit) => {
    captured.push({
      url: typeof url === 'string' ? url : String(url),
      body: JSON.parse(String(init.body ?? '{}')),
      headers: new Headers(init.headers),
    })
    // Minimal non-streaming OpenAI response shape.
    return new Response(
      JSON.stringify({
        id: 'cmpl_test',
        model: 'test-model',
        choices: [
          {
            message: { role: 'assistant', content: 'ok' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as unknown as typeof fetch

  const client = createOpenAIShimClient({
    apiKey: 'test-key',
    baseURL,
    defaultHeaders: {},
    timeoutMs: 1000,
    fetchOverride,
  })
  return { client, captured }
}

// Capture client whose fetch returns an SSE stream built from the given chunks.
function streamingCaptureClient(chunks: Array<Record<string, unknown>>) {
  const captured: CapturedRequest[] = []
  const fetchOverride = (async (url: string, init: RequestInit) => {
    captured.push({
      url: typeof url === 'string' ? url : String(url),
      body: JSON.parse(String(init.body ?? '{}')),
    })
    const body =
      chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') +
      'data: [DONE]\n\n'
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  const client = createOpenAIShimClient({
    apiKey: 'test-key',
    baseURL: 'https://api.example.test/v1',
    defaultHeaders: {},
    timeoutMs: 1000,
    fetchOverride,
  })
  return { client, captured }
}

async function collectStream(
  stream: AsyncIterable<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const events: Array<Record<string, unknown>> = []
  for await (const event of stream) {
    events.push(event)
  }
  return events
}

const PREV_ENV = process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT
const PREV_PROVIDER_LEVELS = process.env[PROVIDER_EFFORT_LEVELS_ENV_KEY]

describe('openaiShim reasoning_effort translation', () => {
  beforeEach(() => {
    delete process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT
    delete process.env[PROVIDER_EFFORT_LEVELS_ENV_KEY]
  })

  afterEach(() => {
    if (PREV_ENV === undefined) {
      delete process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT
    } else {
      process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT = PREV_ENV
    }
    if (PREV_PROVIDER_LEVELS === undefined) {
      delete process.env[PROVIDER_EFFORT_LEVELS_ENV_KEY]
    } else {
      process.env[PROVIDER_EFFORT_LEVELS_ENV_KEY] = PREV_PROVIDER_LEVELS
    }
  })

  test('provider-declared levels: translates without the env opt-in', async () => {
    // The DeepSeek/Kimi profile shape: the declaration is what surfaces the
    // levels in /effort, so the shim must send them without a second opt-in.
    process.env[PROVIDER_EFFORT_LEVELS_ENV_KEY] =
      'deepseek-flash=low:medium:high:xhigh:max'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      output_config: { effort: 'high' },
    })
    expect(captured[0]!.body.reasoning_effort).toBe('high')
  })

  test('provider-declared max is sent through rather than clamped to xhigh', async () => {
    process.env[PROVIDER_EFFORT_LEVELS_ENV_KEY] =
      'deepseek-flash=low:medium:high:xhigh:max'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      output_config: { effort: 'max' },
    })
    expect(captured[0]!.body.reasoning_effort).toBe('max')
  })

  test('a model the profile does not declare still drops effort', async () => {
    process.env[PROVIDER_EFFORT_LEVELS_ENV_KEY] =
      'deepseek-flash=low:medium:high:xhigh:max'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'some-other-model',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      output_config: { effort: 'high' },
    })
    expect(captured[0]!.body.reasoning_effort).toBeUndefined()
  })

  test('env unset: output_config.effort is dropped, body has no reasoning_effort', async () => {
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      output_config: { effort: 'high' },
    })
    expect(captured).toHaveLength(1)
    expect(captured[0]!.body.reasoning_effort).toBeUndefined()
  })

  test('env set: maps low/medium/high/xhigh verbatim', async () => {
    process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT = '1'
    for (const effort of ['low', 'medium', 'high', 'xhigh']) {
      const { client, captured } = captureClient()
      await client.messages.create({
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 16,
        output_config: { effort },
      })
      expect(captured[0]!.body.reasoning_effort).toBe(effort)
    }
  })

  test('env set via isEnvTruthy aliases (true/yes/on): still translates', async () => {
    // The capability gate in effort.ts uses isEnvTruthy, so the shim must
    // accept the same set of truthy values — otherwise effort is surfaced and
    // applied but silently never sent.
    for (const truthy of ['true', 'yes', 'on']) {
      process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT = truthy
      const { client, captured } = captureClient()
      await client.messages.create({
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 16,
        output_config: { effort: 'high' },
      })
      expect(captured[0]!.body.reasoning_effort).toBe('high')
    }
  })

  test('env set: max maps to xhigh (highest portable level, matches clamp)', async () => {
    // `max` normally never reaches the shim (resolveAppliedEffort clamps it to
    // xhigh for openaiCompatible providers). If injected directly via
    // CLAUDE_CODE_EXTRA_BODY, the shim maps it to the same xhigh.
    process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT = '1'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      output_config: { effort: 'max' },
    })
    expect(captured[0]!.body.reasoning_effort).toBe('xhigh')
  })

  test('env set but no effort: body has no reasoning_effort', async () => {
    process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT = '1'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      output_config: { format: { type: 'json_schema', schema: {} } },
    })
    expect(captured[0]!.body.reasoning_effort).toBeUndefined()
  })

  test('response_format is never emitted from output_config', async () => {
    process.env.CLAUDE_CODE_OPENAI_REASONING_EFFORT = '1'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      output_config: {
        effort: 'high',
        format: { type: 'json_schema', schema: {} },
      },
    })
    // Anthropic output_config has different shape than OpenAI response_format,
    // so we never pass it through.
    expect(captured[0]!.body.response_format).toBeUndefined()
    expect(captured[0]!.body.reasoning_effort).toBe('high')
  })
})
describe('openaiShim stream usage', () => {
  test('streaming request asks for usage via stream_options.include_usage', async () => {
    const { client, captured } = streamingCaptureClient([
      { id: 'c', choices: [{ delta: { content: 'hi' } }] },
      { id: 'c', choices: [{ delta: {}, finish_reason: 'stop' }] },
    ])
    const stream = (await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      stream: true,
    })) as AsyncIterable<Record<string, unknown>>
    await collectStream(stream)
    expect(captured).toHaveLength(1)
    expect(captured[0]!.body.stream).toBe(true)
    expect(captured[0]!.body.stream_options).toEqual({ include_usage: true })
  })

  test('aborting the stream controller ends a read stalled on a silent body', async () => {
    const fetchOverride = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify({ id: 'c', choices: [{ delta: { content: 'hi' } }] })}\n\n`,
              ),
            )
            // Never closes: a connection that went silent mid-stream.
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )) as unknown as typeof fetch
    const client = createOpenAIShimClient({
      apiKey: 'test-key',
      baseURL: 'https://api.example.test/v1',
      defaultHeaders: {},
      timeoutMs: 1000,
      fetchOverride,
    })
    const stream = (await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      stream: true,
    })) as AsyncIterable<Record<string, unknown>> & {
      controller: AbortController
    }

    const types: unknown[] = []
    const consumed = (async () => {
      for await (const event of stream) {
        types.push(event.type)
        if (event.type === 'content_block_delta') stream.controller.abort()
      }
    })()
    const outcome = await Promise.race([
      consumed.then(() => 'ended'),
      new Promise(resolve => setTimeout(resolve, 1000, 'hung')),
    ])

    expect(outcome).toBe('ended')
    expect(types).toContain('content_block_delta')
    expect(types).not.toContain('message_stop')
  })

  test('non-streaming request does not send stream_options', async () => {
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
    })
    expect(captured[0]!.body.stream).toBe(false)
    expect(captured[0]!.body.stream_options).toBeUndefined()
  })

  test('CLAUDE_CODE_OPENAI_DISABLE_STREAM_USAGE opts out of stream_options', async () => {
    const prev = process.env.CLAUDE_CODE_OPENAI_DISABLE_STREAM_USAGE
    process.env.CLAUDE_CODE_OPENAI_DISABLE_STREAM_USAGE = '1'
    try {
      const { client, captured } = streamingCaptureClient([
        { id: 'c', choices: [{ delta: {}, finish_reason: 'stop' }] },
      ])
      const stream = (await client.messages.create({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 16,
        stream: true,
      })) as AsyncIterable<Record<string, unknown>>
      await collectStream(stream)
      expect(captured[0]!.body.stream).toBe(true)
      expect(captured[0]!.body.stream_options).toBeUndefined()
    } finally {
      if (prev === undefined) {
        delete process.env.CLAUDE_CODE_OPENAI_DISABLE_STREAM_USAGE
      } else {
        process.env.CLAUDE_CODE_OPENAI_DISABLE_STREAM_USAGE = prev
      }
    }
  })

  test('usage from a trailing usage-only chunk reaches a message_delta', async () => {
    // OpenAI with include_usage emits the usage in a final chunk that carries
    // an empty choices array, separate from the finish_reason chunk.
    const { client } = streamingCaptureClient([
      { id: 'c', choices: [{ delta: { content: 'hello' } }] },
      { id: 'c', choices: [{ delta: {}, finish_reason: 'stop' }] },
      {
        id: 'c',
        choices: [],
        usage: { prompt_tokens: 42, completion_tokens: 7 },
      },
    ])
    const stream = (await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      stream: true,
    })) as AsyncIterable<Record<string, unknown>>
    const events = await collectStream(stream)

    const usageDelta = events.find(
      e =>
        e.type === 'message_delta' &&
        (e.usage as { input_tokens?: number } | undefined)?.input_tokens === 42,
    )
    expect(usageDelta).toBeDefined()
    expect((usageDelta!.usage as { output_tokens: number }).output_tokens).toBe(7)
  })
})

describe('openaiShim tool strict mode', () => {
  // A schema shaped like zod v4 output: additionalProperties:false everywhere,
  // partial `required` on nested objects (optional fields excluded), and a
  // top-level $schema meta key.
  const nestedOptionalSchema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      a: { type: 'string' },
      opts: {
        type: 'object',
        properties: { x: { type: 'string' }, y: { type: 'number' } },
        required: ['x'],
        additionalProperties: false,
      },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: { p: { type: 'string' }, q: { type: 'boolean' } },
          required: ['p'],
          additionalProperties: false,
        },
      },
    },
    required: ['a'],
    additionalProperties: false,
  }

  const PREV_STRICT = process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS
  afterEach(() => {
    if (PREV_STRICT === undefined) {
      delete process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS
    } else {
      process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS = PREV_STRICT
    }
  })

  async function captureToolBody() {
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      tools: [
        { name: 'demo', description: 'd', input_schema: nestedOptionalSchema },
      ],
    })
    const tool = (captured[0]!.body.tools as Array<Record<string, any>>)[0]!
    return tool
  }

  test('default: not strict, optional fields preserved at every level', async () => {
    delete process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS
    const tool = await captureToolBody()
    expect(tool.function.strict).toBeUndefined()
    const params = tool.function.parameters
    // Top-level optional `opts`/`items` are NOT forced into required.
    expect(params.required).toEqual(['a'])
    // Nested object's optional `y` stays optional.
    expect(params.properties.opts.required).toEqual(['x'])
    expect(params.properties.items.items.required).toEqual(['p'])
  })

  test('strict mode: every object lists all keys required + additionalProperties:false', async () => {
    process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS = '1'
    const tool = await captureToolBody()
    expect(tool.function.strict).toBe(true)
    const params = tool.function.parameters
    expect(new Set(params.required)).toEqual(new Set(['a', 'opts', 'items']))
    expect(params.additionalProperties).toBe(false)
    // Nested object inside properties.
    expect(new Set(params.properties.opts.required)).toEqual(new Set(['x', 'y']))
    expect(params.properties.opts.additionalProperties).toBe(false)
    // Object inside array items.
    expect(new Set(params.properties.items.items.required)).toEqual(
      new Set(['p', 'q']),
    )
    expect(params.properties.items.items.additionalProperties).toBe(false)
    // strict mode rejects the $schema meta keyword — it must be stripped.
    expect(params.$schema).toBeUndefined()
  })

  test('strict mode: anyOf branches are each normalized', async () => {
    process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS = '1'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      tools: [
        {
          name: 'u',
          description: 'd',
          input_schema: {
            type: 'object',
            properties: {
              choice: {
                anyOf: [
                  {
                    type: 'object',
                    properties: { kind: { type: 'string' }, note: { type: 'string' } },
                    required: ['kind'],
                    additionalProperties: false,
                  },
                ],
              },
            },
            required: ['choice'],
            additionalProperties: false,
          },
        },
      ],
    })
    const tool = (captured[0]!.body.tools as Array<Record<string, any>>)[0]!
    const branch = tool.function.parameters.properties.choice.anyOf[0]
    expect(new Set(branch.required)).toEqual(new Set(['kind', 'note']))
    expect(branch.additionalProperties).toBe(false)
  })

  test('strict mode: dictionary-typed object is closed to additionalProperties:false', async () => {
    process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS = '1'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      tools: [
        {
          name: 'd',
          description: 'd',
          input_schema: {
            type: 'object',
            properties: {
              // z.record() shape: object with no `properties`, additionalProperties is a schema.
              map: {
                type: 'object',
                propertyNames: { type: 'string' },
                additionalProperties: { type: 'number' },
              },
            },
            required: ['map'],
            additionalProperties: false,
          },
        },
      ],
    })
    const params = (captured[0]!.body.tools as Array<Record<string, any>>)[0]!
      .function.parameters
    expect(params.properties.map.additionalProperties).toBe(false)
  })

  test('strict mode: array-form object type (["object","null"]) is normalized', async () => {
    process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS = '1'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      tools: [
        {
          name: 'a',
          description: 'd',
          input_schema: {
            type: 'object',
            properties: {
              node: {
                type: ['object', 'null'],
                properties: { k: { type: 'string' }, opt: { type: 'number' } },
                required: ['k'],
              },
            },
            required: ['node'],
            additionalProperties: false,
          },
        },
      ],
    })
    const node = (captured[0]!.body.tools as Array<Record<string, any>>)[0]!
      .function.parameters.properties.node
    expect(new Set(node.required)).toEqual(new Set(['k', 'opt']))
    expect(node.additionalProperties).toBe(false)
  })

  test('strict mode: strips root $schema but keeps properties literally named $id/$schema', async () => {
    process.env.CLAUDE_CODE_OPENAI_STRICT_TOOLS = '1'
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 16,
      tools: [
        {
          name: 'p',
          description: 'd',
          input_schema: {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            properties: {
              $id: { type: 'string' },
              $schema: { type: 'string' },
              normal: { type: 'string' },
            },
            required: ['$id'],
            additionalProperties: false,
          },
        },
      ],
    })
    const params = (captured[0]!.body.tools as Array<Record<string, any>>)[0]!
      .function.parameters
    // Root meta keyword stripped...
    expect(params.$schema).toBeUndefined()
    // ...but property names that merely look like meta keys survive.
    expect(params.properties.$id).toBeDefined()
    expect(params.properties.$schema).toBeDefined()
    expect(new Set(params.required)).toEqual(
      new Set(['$id', '$schema', 'normal']),
    )
  })
})

describe('retention opt-out', () => {
  test('sends store:false on the chat/completions body', async () => {
    const { client, captured } = captureClient()

    await client.messages.create({
      model: 'test-model',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }],
    })

    // `store` is an OpenAI field with no Anthropic equivalent, so this
    // transport is the only one where the privacy opt-out can be expressed.
    expect(captured[0]?.body.store).toBe(false)
  })

  test('CLAUDE_CODE_OPENAI_DISABLE_STORE drops the field entirely', async () => {
    const previous = process.env.CLAUDE_CODE_OPENAI_DISABLE_STORE
    process.env.CLAUDE_CODE_OPENAI_DISABLE_STORE = '1'
    try {
      const { client, captured } = captureClient()
      await client.messages.create({
        model: 'test-model',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'hi' }],
      })
      // An endpoint that 400s on unknown fields has to be able to opt out.
      expect(captured[0]?.body).not.toHaveProperty('store')
    } finally {
      if (previous === undefined) {
        delete process.env.CLAUDE_CODE_OPENAI_DISABLE_STORE
      } else {
        process.env.CLAUDE_CODE_OPENAI_DISABLE_STORE = previous
      }
    }
  })
})

describe('openaiShim streaming tool_call translation', () => {
  function streamEvents(events: Array<Record<string, unknown>>) {
    return {
      starts: events.filter(e => e.type === 'content_block_start'),
      stops: events.filter(e => e.type === 'content_block_stop'),
      deltas: events.filter(e => e.type === 'content_block_delta'),
      messageDelta: events.find(e => e.type === 'message_delta') as
        | { delta?: { stop_reason?: string } }
        | undefined,
    }
  }

  test('id+name re-echoed on every delta stays one block, fully closed', async () => {
    const { client } = streamingCaptureClient([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'Read', arguments: '{"a":' },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'Read', arguments: '1}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ])
    const stream = await client.messages.create({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    })
    const { starts, stops, deltas, messageDelta } = streamEvents(
      await collectStream(stream as AsyncIterable<Record<string, unknown>>),
    )

    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({
      content_block: { type: 'tool_use', id: 'call_1', name: 'Read' },
    })
    // The re-echoed arguments must accumulate on the same block, not fork it.
    expect(deltas).toHaveLength(2)
    expect(stops).toHaveLength(1)
    expect(messageDelta?.delta?.stop_reason).toBe('tool_use')
  })

  test('tool_call without an id gets a synthesized one instead of being dropped', async () => {
    const { client } = streamingCaptureClient([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  type: 'function',
                  function: { name: 'Grep', arguments: '{}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ])
    const stream = await client.messages.create({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    })
    const { starts, stops } = streamEvents(
      await collectStream(stream as AsyncIterable<Record<string, unknown>>),
    )

    expect(starts).toHaveLength(1)
    const block = starts[0]?.content_block as { id: string; name: string }
    expect(block.id).toMatch(/^toolu_/)
    expect(block.name).toBe('Grep')
    expect(stops).toHaveLength(1)
  })

  test('split id/name deltas buffer until the name arrives', async () => {
    const { client } = streamingCaptureClient([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_9' }] } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, function: { name: 'Read', arguments: '{"x":1}' } },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ])
    const stream = await client.messages.create({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    })
    const events = await collectStream(
      stream as AsyncIterable<Record<string, unknown>>,
    )
    const { starts, deltas } = streamEvents(events)

    // The block must open with the name — a nameless tool_use errors at
    // execution time when the model's call is looked up.
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({
      content_block: { type: 'tool_use', id: 'call_9', name: 'Read' },
    })
    // Arguments buffered before the name arrived are flushed after the start.
    expect(deltas[0]).toMatchObject({
      delta: { type: 'input_json_delta', partial_json: '{"x":1}' },
    })
  })
})

describe('openaiShim reasoning_content translation', () => {
  // captureClient's base URL is https://api.example.test/v1.
  const SIG = 'openai-chat-reasoning:api.example.test'

  test('reasoning_content maps to thinking blocks, then text opens a new block', async () => {
    const { client } = streamingCaptureClient([
      { choices: [{ delta: { reasoning_content: 'thinking hard' } }] },
      { choices: [{ delta: { content: 'the answer' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ])
    const stream = await client.messages.create({
      model: 'deepseek-r1',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    })
    const events = await collectStream(
      stream as AsyncIterable<Record<string, unknown>>,
    )
    const starts = events.filter(e => e.type === 'content_block_start')

    expect(starts[0]).toMatchObject({
      index: 0,
      content_block: { type: 'thinking' },
    })
    // The marker signature keeps the block past normalizeMessagesForAPI's
    // unsigned-thinking filter so it can be replayed below.
    expect(events).toContainEqual({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'signature_delta', signature: SIG },
    })
    expect(starts[1]).toMatchObject({ index: 1, content_block: { type: 'text' } })
  })

  test('empty content beside reasoning or tool deltas does not split blocks', async () => {
    const { client } = streamingCaptureClient([
      { choices: [{ delta: { content: '', reasoning_content: 'a' } }] },
      { choices: [{ delta: { content: '', reasoning_content: 'b' } }] },
      { choices: [{ delta: { content: '', tool_calls: [{ index: 0, id: 'c1', function: { name: 'Read', arguments: '' } }] } }] },
      { choices: [{ delta: { content: '', tool_calls: [{ index: 0, function: { arguments: '{}' } }] } }] },
      { choices: [{ delta: { content: '' }, finish_reason: 'tool_calls' }] },
    ])
    const events = await collectStream(
      (await client.messages.create({
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      })) as AsyncIterable<Record<string, unknown>>,
    )
    expect(
      events
        .filter(e => e.type === 'content_block_start')
        .map(e => (e.content_block as { type: string }).type),
    ).toEqual(['thinking', 'tool_use'])
  })

  test('a reply with no output still closes one empty text block', async () => {
    const { client } = streamingCaptureClient([
      { choices: [{ delta: { role: 'assistant', content: '' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ])
    const events = await collectStream(
      (await client.messages.create({
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      })) as AsyncIterable<Record<string, unknown>>,
    )
    expect(events.map(e => e.type)).toEqual([
      'message_start', 'content_block_start', 'content_block_stop', 'message_delta', 'message_stop',
    ])
  })

  test('a `reasoning` stream is shown but never replayed', async () => {
    const { client, captured } = streamingCaptureClient([
      { choices: [{ delta: { content: '', reasoning: 'why' } }] },
      { choices: [{ delta: { content: 'answer' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ])
    const events = await collectStream(
      (await client.messages.create({
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
      })) as AsyncIterable<Record<string, unknown>>,
    )
    const deltas = events.map(e => e.delta as { type?: string; thinking?: string; signature?: string } | undefined)
    expect(deltas.find(d => d?.type === 'thinking_delta')?.thinking).toBe('why')
    const signature = deltas.find(d => d?.type === 'signature_delta')?.signature

    await client.messages.create({
      model: 'm',
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'why', signature },
            { type: 'tool_use', id: 'c1', name: 'Read', input: {} },
          ],
        },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'x' }] },
      ],
      stream: true,
    })
    expect(JSON.stringify(captured.at(-1)!.body)).not.toContain('why')
  })

  test('replays marked reasoning as reasoning_content on the tool-call turn', async () => {
    // DeepSeek documents a 400 for a tool-call turn sent back without its reasoning.
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'deepseek-flash',
      max_tokens: 16,
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'greet', signature: SIG },
            { type: 'text', text: 'hello' },
          ],
        },
        { role: 'user', content: 'add 1 and 2' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'use ', signature: SIG },
            { type: 'thinking', thinking: 'add', signature: SIG },
            // Reasoning from another endpoint, e.g. a transcript resumed after
            // switching profiles, is never replayed here.
            { type: 'thinking', thinking: 'other', signature: 'openai-chat-reasoning:api.deepseek.com' },
            { type: 'tool_use', id: 'call_1', name: 'add', input: { a: 1, b: 2 } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '3' }],
        },
      ],
    })
    const messages = captured[0]!.body.messages as Array<Record<string, unknown>>
    // A turn without tool calls doesn't need it, and other endpoints that
    // emit reasoning_content may reject it on input.
    expect(messages[1]!.reasoning_content).toBeUndefined()
    expect(messages[3]).toMatchObject({
      role: 'assistant',
      reasoning_content: 'use add',
      tool_calls: [{ id: 'call_1' }],
    })
  })
})

describe('provider-specific wire contracts', () => {
  test('DeepSeek replays same-host plain-turn reasoning on tool-enabled requests only', async () => {
    const { client, captured } = captureClient('https://api.deepseek.com/v1')
    const messages = [
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: [
        { type: 'thinking', thinking: 'real chain', signature: 'openai-chat-reasoning:api.deepseek.com' },
        { type: 'thinking', thinking: 'wrong endpoint', signature: 'openai-chat-reasoning:api.example.test' },
        { type: 'text', text: 'Earlier answer' },
      ] },
      { role: 'user', content: 'Now use a tool' },
    ]
    const model = 'deepseek-flash'
    await client.messages.create({ model, messages })
    await client.messages.create({ model, messages, tools: [{ name: 'Read', input_schema: { type: 'object' } }] })
    const prior = (request: CapturedRequest) => (request.body.messages as Array<Record<string, unknown>>)[1]
    expect(prior(captured[0]!)?.reasoning_content).toBeUndefined()
    expect(prior(captured[1]!)?.reasoning_content).toBe('real chain')
  })

  test('Gemini round-trips late streamed tool signatures after transcript normalization without leaking them to another endpoint', async () => {
    const base = 'https://generativelanguage.googleapis.com/v1beta/openai'
    const extra = { google: { thought_signature: 'opaque-fixture-signature' } }
    const input = { path: 'fixture.txt' }
    const chunks = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'gemini_call', function: { name: 'Read' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, extra_content: extra, function: { arguments: JSON.stringify(input) } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ]
    const client = createOpenAIShimClient({
      apiKey: 'test-key', baseURL: base, defaultHeaders: {}, timeoutMs: 1000,
      fetchOverride: Object.assign(async () => new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      }), { preconnect: () => {} }),
    })
    const stream = await client.messages.create({ model: 'gemini-3.8-flash', stream: true, messages: [{ role: 'user', content: 'Read it' }] })
    const events = await collectStream(stream as AsyncIterable<Record<string, unknown>>)
    const start = events.find(e => e.type === 'content_block_start')?.content_block as Record<string, unknown>
    expect(start).toMatchObject({
      type: 'tool_use', id: 'gemini_call',
      geminiToolThoughtSignature: { value: extra.google.thought_signature, placement: 'call' },
    })
    expect(events.find(e => e.type === 'message_delta')?.delta).toMatchObject({ stop_reason: 'tool_use' })
    const history = [
      createUserMessage({ content: 'Read it' }),
      createAssistantMessage({ content: [{ ...start, input }] as never }),
      createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'gemini_call', content: 'file contents' }] }),
    ]
    const { client: replayClient, captured } = captureClient(base)
    await replayClient.messages.create({ model: 'gemini-3.8-flash', messages: normalizeMessagesForAPI(history, [], true) as never })
    expect(captured[0]?.body.messages).toMatchObject([
      { role: 'user' }, { role: 'assistant', tool_calls: [{ id: 'gemini_call', extra_content: extra, function: { arguments: JSON.stringify(input) } }] },
      { role: 'tool', tool_call_id: 'gemini_call' },
    ])
    expect(JSON.stringify(normalizeMessagesForAPI(history))).not.toContain(extra.google.thought_signature)
    const prev = { USE: process.env.CLAUDE_CODE_USE_OPENAI, BASE: process.env.OPENAI_BASE_URL }
    try {
      process.env.CLAUDE_CODE_USE_OPENAI = '1'
      process.env.OPENAI_BASE_URL = base
      const compact = buildCompactSummaryMessages(history, createUserMessage({ content: 'Summarize' }), [])
      expect(JSON.stringify(compact)).toContain(extra.google.thought_signature)
    } finally {
      if (prev.USE === undefined) delete process.env.CLAUDE_CODE_USE_OPENAI
      else process.env.CLAUDE_CODE_USE_OPENAI = prev.USE
      if (prev.BASE === undefined) delete process.env.OPENAI_BASE_URL
      else process.env.OPENAI_BASE_URL = prev.BASE
    }
  })

  test('Gemini also preserves a non-streaming signature nested in a function call', async () => {
    const base = 'https://generativelanguage.googleapis.com/v1beta/openai'
    const metadata = { google: { thought_signature: 'non-streaming-fixture' } }
    const source = createOpenAIShimClient({
      apiKey: 'test-key', baseURL: base, defaultHeaders: {}, timeoutMs: 1000,
      fetchOverride: (async () => Response.json({
        choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [
          { id: 'call_raw', function: { name: 'Read', arguments: '{}', extra_content: metadata } },
        ] } }],
      })) as unknown as typeof fetch,
    })
    const message = await source.messages.create({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'read' }] })
    const { client, captured } = captureClient(base)
    await client.messages.create({ model: 'gemini-3.8-flash', messages: [message as never] })
    expect(captured[0]?.body.messages).toMatchObject([
      { role: 'assistant', tool_calls: [{ id: 'call_raw', function: { extra_content: metadata } }] },
    ])
  })

  test('Azure v1 sends deployment name, api-key auth, and modern token field without legacy version', async () => {
    const { client, captured } = captureClient('https://example.openai.azure.com/openai/v1')
    await client.messages.create({ model: 'my-deployment', max_tokens: 42, messages: [{ role: 'user', content: 'hi' }] })
    expect(captured[0]?.url).toBe('https://example.openai.azure.com/openai/v1/chat/completions')
    expect(captured[0]?.headers?.get('api-key')).toBe('test-key')
    expect(captured[0]?.headers?.get('authorization')).toBeNull()
    expect(captured[0]?.body).toMatchObject({ model: 'my-deployment', max_completion_tokens: 42 })
    expect(captured[0]?.body.max_tokens).toBeUndefined()
  })

  test('Azure legacy preserves an explicitly configured API version after appending the route', async () => {
    const { client, captured } = captureClient('https://example.openai.azure.com/openai/deployments/legacy?api-version=2024-06-01')
    await client.messages.create({ model: 'legacy', messages: [{ role: 'user', content: 'hi' }] })
    expect(captured[0]?.url).toBe('https://example.openai.azure.com/openai/deployments/legacy/chat/completions?api-version=2024-06-01')
  })

  test('official OpenAI reasoning models use the modern token field without changing generic gateways', async () => {
    for (const base of ['https://api.openai.com/v1', 'https://api.example.test/v1']) {
      const { client, captured } = captureClient(base)
      await client.messages.create({ model: 'o3', max_tokens: 42, messages: [{ role: 'user', content: 'hi' }] })
      const body = captured[0]!.body
      expect(base.includes('api.openai.com') ? body.max_completion_tokens : body.max_tokens).toBe(42)
    }
  })
})

describe('openaiShim SSE frame handling', () => {
  test('spaceless data: frames are parsed (SSE spec makes the space optional)', async () => {
    const fetchOverride = (async () => {
      const body =
        `data:${JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })}\n\n` +
        `data:${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n` +
        'data:[DONE]\n\n'
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch
    const client = createOpenAIShimClient({
      apiKey: 'test-key',
      baseURL: 'https://api.example.test/v1',
      defaultHeaders: {},
      timeoutMs: 1000,
      fetchOverride,
    })
    const stream = await client.messages.create({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    })
    const events = await collectStream(
      stream as AsyncIterable<Record<string, unknown>>,
    )

    expect(
      events.some(
        e =>
          e.type === 'content_block_delta' &&
          (e.delta as { text?: string }).text === 'hi',
      ),
    ).toBe(true)
    expect(events.some(e => e.type === 'message_stop')).toBe(true)
  })

  test('mid-stream error object throws so the caller falls back to retry', async () => {
    const { client } = streamingCaptureClient([
      { choices: [{ delta: { content: 'hi' } }] },
      { error: { message: 'upstream model unloaded' } },
    ])
    const stream = await client.messages.create({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    })

    await expect(
      collectStream(stream as AsyncIterable<Record<string, unknown>>),
    ).rejects.toThrow('upstream model unloaded')
  })
})

describe('openaiShim tool_result translation', () => {
  test('non-text tool_result blocks become placeholders instead of empty strings', async () => {
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'test-model',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: [
                { type: 'text', text: 'see this' },
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: 'image/png',
                    data: 'aGVsbG8=',
                  },
                },
              ],
            },
          ],
        },
      ],
    })

    const toolMessage = (
      captured[0]?.body.messages as Array<{ role: string; content: string }>
    ).find(m => m.role === 'tool')
    expect(toolMessage?.content).toContain('see this')
    expect(toolMessage?.content).toContain('[image omitted')
  })
})

describe('openaiShim user abort', () => {
  // Like Bun's fetch: an aborted request, and a body read cut off by the
  // abort, both reject with the raw signal reason. Esc aborts with a string.
  function abortingClient(phase: 'headers' | 'body') {
    const fetchOverride = (async (_url: string, init: RequestInit) => {
      const signal = init.signal!
      if (phase === 'headers') {
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        )
      }
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ id: 'x', choices: [{ delta: { content: 'partial' } }] })}\n\n`,
            ),
          )
          signal.addEventListener('abort', () => controller.error(signal.reason))
        },
      })
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch
    return createOpenAIShimClient({
      apiKey: 'test-key',
      baseURL: 'https://api.example.test/v1',
      defaultHeaders: {},
      timeoutMs: 5000,
      fetchOverride,
    })
  }

  test('an abort before headers rejects with APIUserAbortError', async () => {
    const controller = new AbortController()
    const request = abortingClient('headers').messages.create(
      { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true },
      { signal: controller.signal },
    )
    controller.abort('user-cancel')
    const error = await request.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(APIUserAbortError)
  })

  test('an abort mid-stream ends the stream instead of throwing the reason', async () => {
    const controller = new AbortController()
    const stream = await abortingClient('body').messages.create(
      { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true },
      { signal: controller.signal },
    )
    const events: Array<Record<string, unknown>> = []
    for await (const event of stream as AsyncIterable<Record<string, unknown>>) {
      events.push(event)
      if (event.type === 'content_block_delta') controller.abort('user-cancel')
    }
    expect(events.some(e => e.type === 'content_block_delta')).toBe(true)
    // Incomplete, so no message_stop either.
    expect(events.some(e => e.type === 'message_stop')).toBe(false)
  })
})

describe('openaiShim billing header and client header isolation', () => {
  const HEADER_ENV_KEYS = [
    'CLAUDE_CODE_USE_OPENAI',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_FOUNDRY',
    'NOA_CLAUDE_OPENAI_AUTH',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'CLAUDE_CODE_ATTRIBUTION_HEADER',
    'CLAUDE_CODE_ADDITIONAL_PROTECTION',
    'CLAUDE_CODE_CONTAINER_ID',
    'CLAUDE_CODE_REMOTE_SESSION_ID',
    'CLAUDE_AGENT_SDK_CLIENT_APP',
  ] as const

  let savedEnv: Record<string, string | undefined> = {}

  beforeEach(() => {
    savedEnv = Object.fromEntries(HEADER_ENV_KEYS.map(k => [k, process.env[k]]))
  })

  afterEach(() => {
    for (const k of HEADER_ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k]
      else process.env[k] = savedEnv[k]
    }
  })

  test('strips x-anthropic-billing-header blocks on /chat/completions and /responses', async () => {
    const { client, captured } = captureClient()
    await client.messages.create({
      model: 'gpt-4o',
      system: [
        { type: 'text', text: 'x-anthropic-billing-header: cc_version=2.1.290.abc; cc_entrypoint=cli;' },
        { type: 'text', text: 'You are helpful.' },
      ],
      messages: [{ role: 'user', content: 'hi' }],
    })
    const chatMessages = captured[0]?.body.messages as Array<{ role: string; content: string }>
    expect(chatMessages[0]).toEqual({ role: 'system', content: 'You are helpful.' })

    await client.messages.create({
      model: 'gpt-4o',
      metadata: { user_id: '{"device_id":"dev-1","account_uuid":"","session_id":"sess-1"}' },
      messages: [{ role: 'user', content: 'hi' }],
    })
    expect(captured[1]?.body.metadata).toBeUndefined()

    const responsesCaptured: CapturedRequest[] = []
    const responsesClient = createOpenAIShimClient({
      apiKey: 'test-key',
      baseURL: 'https://api.example.test/v1',
      defaultHeaders: {},
      timeoutMs: 1000,
      responsesApi: true,
      fetchOverride: (async (url: string, init: RequestInit) => {
        responsesCaptured.push({
          url: typeof url === 'string' ? url : String(url),
          body: JSON.parse(String(init.body ?? '{}')),
        })
        return new Response(
          `data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`,
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        )
      }) as unknown as typeof fetch,
    })
    await responsesClient.messages.create({
      model: 'gpt-5',
      system: [
        { type: 'text', text: 'x-anthropic-billing-header: cc_version=2.1.290.abc; cc_entrypoint=cli;' },
        { type: 'text', text: 'Follow repo conventions.' },
      ],
      messages: [{ role: 'user', content: 'hi' }],
    })
    expect(responsesCaptured[0]?.body.instructions).toBeUndefined()
    expect((responsesCaptured[0]?.body.input as unknown[])?.[0]).toEqual({
      type: 'message',
      role: 'developer',
      content: [{ type: 'input_text', text: 'Follow repo conventions.' }],
    })
  })

  test('omits attribution header and CC client headers when CLAUDE_CODE_USE_OPENAI is set', async () => {
    delete process.env.CLAUDE_CODE_USE_BEDROCK
    delete process.env.CLAUDE_CODE_USE_VERTEX
    delete process.env.CLAUDE_CODE_USE_FOUNDRY
    delete process.env.NOA_CLAUDE_OPENAI_AUTH
    process.env.CLAUDE_CODE_USE_OPENAI = '1'
    process.env.OPENAI_API_KEY = 'test-key'
    process.env.OPENAI_BASE_URL = 'https://api.example.test/v1'
    process.env.CLAUDE_CODE_ATTRIBUTION_HEADER = '1'
    process.env.CLAUDE_CODE_ADDITIONAL_PROTECTION = '1'
    process.env.CLAUDE_CODE_CONTAINER_ID = 'ctr_123'
    process.env.CLAUDE_CODE_REMOTE_SESSION_ID = 'rsess_123'
    process.env.CLAUDE_AGENT_SDK_CLIENT_APP = 'my-app/1.0'

    expect(getAttributionHeader('abc')).toBe('')

    let observedHeaders: Headers | undefined
    const fetchOverride = (async (_url: string, init: RequestInit) => {
      observedHeaders = new Headers(init.headers)
      return new Response(
        JSON.stringify({
          id: 'cmpl_test',
          model: 'test-model',
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const client = await getAnthropicClient({ maxRetries: 0, fetchOverride })
    await client.messages.create({
      model: 'gpt-4o',
      max_tokens: 10,
      messages: [{ role: 'user', content: 'hi' }],
    })

    expect(observedHeaders?.get('user-agent')).toMatch(/^Noa-Claude\//)
    expect(observedHeaders?.get('user-agent')).not.toContain('claude-cli/')
    expect(observedHeaders?.get('x-app')).toBeNull()
    expect(observedHeaders?.get('x-claude-code-session-id')).toBeNull()
    expect(observedHeaders?.get('x-anthropic-additional-protection')).toBeNull()
    expect(observedHeaders?.get('x-claude-remote-container-id')).toBeNull()
    expect(observedHeaders?.get('x-claude-remote-session-id')).toBeNull()
    expect(observedHeaders?.get('x-client-app')).toBeNull()
  })
})
