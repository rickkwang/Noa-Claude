import { afterEach, describe, expect, test } from 'bun:test'
import axios from 'axios'
import { discoverOpenAICompatibleCatalog, discoverProviderModelCatalog, discoverProviderModelNames } from '../../utils/model/openaiModelDiscovery.js'

const originalGet = axios.get

afterEach(() => {
  axios.get = originalGet
})

describe('discoverProviderModelNames', () => {
  test('fetches OpenAI-compatible models from the base /models endpoint', async () => {
    const requests: Array<{ url: string; headers: Record<string, string> }> = []
    axios.get = (async (url: string, config?: { headers?: Record<string, string> }) => {
      requests.push({ url, headers: config?.headers ?? {} })
      return {
        data: {
          data: [{ id: 'gpt-4.1' }, { id: 'gpt-4.1' }, { id: 'gpt-4o' }],
        },
      }
    }) as typeof axios.get

    await expect(
      discoverProviderModelNames({
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
      }),
    ).resolves.toEqual(['gpt-4.1', 'gpt-4o'])
    expect(requests[0]).toEqual({
      url: 'https://api.openai.com/v1/models',
      headers: { Authorization: 'Bearer sk-test' },
    })
  })

  test('Azure setup and bootstrap never offer base models as deployments', async () => {
    const env = { ...process.env }
    let requests = 0
    axios.get = (async () => {
      requests++
      return { data: { data: [{ id: 'gpt-4o' }] } }
    }) as typeof axios.get
    try {
      const endpoint = 'https://example.openai.azure.com/openai/v1/'
      const auth = { type: 'azure-openai' as const, apiKey: 'azure-fixture' }
      await expect(discoverProviderModelNames({ ...auth, baseUrl: endpoint })).resolves.toEqual([])
      await expect(discoverProviderModelNames({ ...auth,
        baseUrl: 'https://example.openai.azure.com/openai/deployments/legacy',
      })).resolves.toEqual([])
      process.env.CLAUDE_CODE_USE_OPENAI = '1'
      process.env.OPENAI_BASE_URL = endpoint
      delete process.env.CLAUDE_CODE_USE_BEDROCK
      delete process.env.CLAUDE_CODE_USE_VERTEX
      delete process.env.CLAUDE_CODE_USE_FOUNDRY
      await expect(discoverOpenAICompatibleCatalog()).resolves.toEqual({ options: [] })
      expect(requests).toBe(0)
    } finally {
      process.env = env
    }
  })

  test('fetching a model catalogue for an unconfigured endpoint never uses the active API key', async () => {
    const previous = process.env.OPENAI_API_KEY
    const seen: Array<Record<string, string>> = []
    process.env.OPENAI_API_KEY = 'active-provider-fixture'
    axios.get = (async (_url: string, config?: { headers?: Record<string, string> }) => {
      seen.push(config?.headers ?? {})
      return { data: { data: [{ id: 'fixture-model' }] } }
    }) as typeof axios.get
    try {
      await expect(discoverProviderModelNames({
        type: 'openai', baseUrl: 'https://new-endpoint.example.test/v1',
      })).resolves.toEqual(['fixture-model'])
      expect(seen).toEqual([{}])
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = previous
    }
  })

  test('uses Gemini API key header for Gemini OpenAI-compatible discovery', async () => {
    const requests: Array<{ url: string; headers: Record<string, string> }> = []
    axios.get = (async (url: string, config?: { headers?: Record<string, string> }) => {
      requests.push({ url, headers: config?.headers ?? {} })
      return { data: { data: [{ id: 'gemini-2.5-pro' }] } }
    }) as typeof axios.get

    await expect(
      discoverProviderModelNames({
        type: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: 'AIza-test',
      }),
    ).resolves.toEqual(['gemini-2.5-pro'])
    expect(requests[0]?.headers).toEqual({ 'x-goog-api-key': 'AIza-test' })
  })

  test('discovers Moonshot China models through the OpenAI-compatible endpoint', async () => {
    const requests: Array<{ url: string; headers: Record<string, string> }> = []
    axios.get = (async (url: string, config?: { headers?: Record<string, string> }) => {
      requests.push({ url, headers: config?.headers ?? {} })
      return { data: { data: [{ id: 'kimi-k2.6' }] } }
    }) as typeof axios.get

    await expect(
      discoverProviderModelNames({
        type: 'moonshot',
        baseUrl: 'https://api.moonshot.cn/v1',
        apiKey: 'sk-moonshot-test',
      }),
    ).resolves.toEqual(['kimi-k2.6'])
    expect(requests[0]).toEqual({
      url: 'https://api.moonshot.cn/v1/models',
      headers: { Authorization: 'Bearer sk-moonshot-test' },
    })
  })

  test('uses Bearer auth for Anthropic-compatible Kimi and MiniMax discovery', async () => {
    const requests: Array<{ url: string; headers: Record<string, string> }> = []
    axios.get = (async (url: string, config?: { headers?: Record<string, string> }) => {
      requests.push({ url, headers: config?.headers ?? {} })
      return {
        data: {
          data: [
            {
              id: url.includes('minimaxi') ? 'MiniMax-M2.5' : 'kimi-for- coding',
            },
          ],
        },
      }
    }) as typeof axios.get

    await expect(
      discoverProviderModelNames({
        type: 'kimi',
        baseUrl: 'https://api.kimi.com/coding',
        apiKey: 'moonshot-test',
      }),
    ).resolves.toEqual(['kimi-for-coding'])
    expect(requests[0]).toEqual({
      url: 'https://api.kimi.com/coding/v1/models',
      headers: {
        Authorization: 'Bearer moonshot-test',
        'anthropic-version': '2026-10-21',
      },
    })

    await expect(
      discoverProviderModelNames({
        type: 'minimax',
        baseUrl: 'https://api.minimaxi.com/anthropic',
        apiKey: 'minimax-test',
      }),
    ).resolves.toEqual(['MiniMax-M2.5'])
    expect(requests[1]).toEqual({
      url: 'https://api.minimaxi.com/anthropic/v1/models',
      headers: {
        Authorization: 'Bearer minimax-test',
        'anthropic-version': '2026-10-21',
      },
    })
  })

  test('falls back to the stable Kimi Code model id when discovery is unavailable', async () => {
    axios.get = (async () => {
      throw new Error('not found')
    }) as typeof axios.get

    await expect(
      discoverProviderModelNames({
        type: 'kimi',
        baseUrl: 'https://api.kimi.com/coding',
        apiKey: 'moonshot-test',
      }),
    ).resolves.toEqual(['kimi-for-coding'])
  })

  test('falls back to Ollama tags when OpenAI model discovery is unavailable', async () => {
    const urls: string[] = []
    axios.get = (async (url: string) => {
      urls.push(url)
      if (url.endsWith('/models')) {
        throw new Error('not found')
      }
      return {
        data: {
          models: [{ name: 'llama3' }, { name: 'qwen2.5-coder' }],
        },
      }
    }) as typeof axios.get

    await expect(
      discoverProviderModelNames({
        type: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
      }),
    ).resolves.toEqual(['llama3', 'qwen2.5-coder'])
    expect(urls).toEqual(['http://localhost:11434/api/tags'])
  })
})

test('official Kimi catalogue uses the authenticated model context, without guessing absent limits', async () => {
  let calls = 0
  axios.get = (async (url: string, config?: { headers?: Record<string, string>; maxRedirects?: number }) => {
    expect(url).toBe('https://api.kimi.ai/coding/v1/models')
    expect(config?.headers?.Authorization).toBe('Bearer kimi-fixture')
    expect(config?.maxRedirects).toBe(0)
    const context = [262_144, 1_048_576, 'invalid'][calls++]
    return { data: { data: [
      { id: 'k3.1-pro', limit: { context } },
      { id: 'k3.2-flash', limit: { context } },
      { id: 'kimi-for-coding', limit: { context: 1_048_576 } },
    ] } }
  }) as typeof axios.get
  const request = { type: 'kimi' as const, baseUrl: 'https://api.kimi.ai/coding/', apiKey: 'kimi-fixture' }
  expect((await discoverProviderModelCatalog(request)).detectedContextWindows).toEqual({ 'k3.1-pro': 262_144, 'k3.2-flash': 262_144 })
  expect((await discoverProviderModelCatalog(request)).detectedContextWindows).toEqual({ 'k3.1-pro': 1_048_576, 'k3.2-flash': 1_048_576 })
  expect((await discoverProviderModelCatalog(request)).detectedContextWindows).toEqual({})
})
