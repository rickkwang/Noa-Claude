import { describe, expect, test } from 'bun:test'
import {
  connectVoiceSTT,
  encodePcmToWav,
  getVoiceSTTSetupHint,
  resolveVoiceSTTConfig,
  transcribeWithOpenAI,
} from '../../services/voiceSTT.js'
import { normalizeLanguageForSTT } from '../../hooks/useVoice.js'

describe('encodePcmToWav', () => {
  test('wraps raw 16kHz mono PCM with a valid 44-byte RIFF/WAVE header', () => {
    const pcm = Buffer.alloc(3200, 1)
    const wav = encodePcmToWav(pcm)

    expect(wav.length).toBe(44 + pcm.length)
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(36 + pcm.length)
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE')
    expect(wav.subarray(12, 16).toString('ascii')).toBe('fmt ')
    expect(wav.readUInt16LE(20)).toBe(1) // PCM
    expect(wav.readUInt16LE(22)).toBe(1) // mono
    expect(wav.readUInt32LE(24)).toBe(16000)
    expect(wav.readUInt32LE(28)).toBe(32000)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.subarray(36, 40).toString('ascii')).toBe('data')
    expect(wav.readUInt32LE(40)).toBe(pcm.length)
  })
})

describe('resolveVoiceSTTConfig', () => {
  const noBinaries = () => false

  test('returns null when neither API nor local CLI is available', () => {
    expect(resolveVoiceSTTConfig({}, noBinaries)).toBeNull()
    expect(getVoiceSTTSetupHint()).toContain('NOA_STT_API_KEY')
    expect(getVoiceSTTSetupHint()).toContain('mlx_whisper')
  })

  test('auto-selects OpenAI-compatible STT from NOA_STT_API_KEY or OPENAI_API_KEY', () => {
    const cfg = resolveVoiceSTTConfig(
      {
        NOA_STT_API_KEY: 'test-stt-key',
        NOA_STT_BASE_URL: 'https://stt.example.test/v1/',
        NOA_STT_MODEL: 'whisper-large-v3-turbo',
      },
      noBinaries,
    )
    expect(cfg).toEqual({
      provider: 'openai',
      baseUrl: 'https://stt.example.test/v1',
      apiKey: 'test-stt-key',
      model: 'whisper-large-v3-turbo',
      label: 'OpenAI-compatible STT (whisper-large-v3-turbo)',
    })
  })

  test('falls back to local mlx_whisper or whisper CLI in auto mode', () => {
    const mlxCfg = resolveVoiceSTTConfig({}, cmd => cmd === 'mlx_whisper')
    expect(mlxCfg?.provider).toBe('local')
    expect(mlxCfg && mlxCfg.provider === 'local' ? mlxCfg.tool : null).toBe(
      'mlx_whisper',
    )

    const whisperCfg = resolveVoiceSTTConfig({}, cmd => cmd === 'whisper')
    expect(whisperCfg?.provider).toBe('local')
    expect(
      whisperCfg && whisperCfg.provider === 'local' ? whisperCfg.tool : null,
    ).toBe('whisper')
  })

  test('respects explicit NOA_STT_PROVIDER=local even when OPENAI_API_KEY is set', () => {
    const cfg = resolveVoiceSTTConfig(
      {
        NOA_STT_PROVIDER: 'local',
        OPENAI_API_KEY: 'test-key',
        NOA_STT_LOCAL_CMD: 'my-stt {file}',
      },
      noBinaries,
    )
    expect(cfg).toEqual({
      provider: 'local',
      tool: 'custom',
      command: 'my-stt {file}',
      model: undefined,
      label: 'Local STT (custom command)',
    })
  })
})

describe('transcribeWithOpenAI', () => {
  test('posts multipart WAV audio with model, language, and keyterms prompt', async () => {
    let capturedUrl = ''
    let capturedAuth = ''
    let capturedModel = ''
    let capturedLang = ''
    let capturedPrompt = ''

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input)
      const headers = init?.headers as Record<string, string>
      capturedAuth = headers?.Authorization ?? ''
      const body = init?.body as FormData
      capturedModel = String(body.get('model') ?? '')
      capturedLang = String(body.get('language') ?? '')
      capturedPrompt = String(body.get('prompt') ?? '')
      return new Response(JSON.stringify({ text: '  hello noa  ' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const wav = encodePcmToWav(Buffer.alloc(6400))
    const text = await transcribeWithOpenAI(
      wav,
      {
        provider: 'openai',
        baseUrl: 'https://stt.example.test/v1',
        apiKey: 'demo-token',
        model: 'whisper-1',
        label: 'test',
      },
      { language: 'zh', keyterms: ['Noa', 'worktree'] },
      mockFetch,
    )

    expect(text).toBe('hello noa')
    expect(capturedUrl).toBe('https://stt.example.test/v1/audio/transcriptions')
    expect(capturedAuth).toBe('Bearer demo-token')
    expect(capturedModel).toBe('whisper-1')
    expect(capturedLang).toBe('zh')
    expect(capturedPrompt).toBe('Noa, worktree')
  })
})

describe('normalizeLanguageForSTT', () => {
  test('supports Chinese and English variants', () => {
    expect(normalizeLanguageForSTT('zh')).toEqual({ code: 'zh' })
    expect(normalizeLanguageForSTT('中文')).toEqual({ code: 'zh' })
    expect(normalizeLanguageForSTT('zh-CN')).toEqual({ code: 'zh' })
    expect(normalizeLanguageForSTT('Chinese')).toEqual({ code: 'zh' })
    expect(normalizeLanguageForSTT('en-US')).toEqual({ code: 'en' })
  })
})

describe('connectVoiceSTT', () => {
  test('returns no_data_timeout for accidental tiny taps', async () => {
    const prevKey = process.env.NOA_STT_API_KEY
    process.env.NOA_STT_API_KEY = 'test-key'
    try {
      let closed = false
      const conn = await connectVoiceSTT({
        onReady: () => {},
        onTranscript: () => {},
        onError: () => {},
        onClose: () => {
          closed = true
        },
      })
      expect(conn).not.toBeNull()
      conn!.send(Buffer.alloc(100))
      const source = await conn!.finalize()
      expect(source).toBe('no_data_timeout')
      expect(closed).toBe(true)
    } finally {
      if (prevKey === undefined) delete process.env.NOA_STT_API_KEY
      else process.env.NOA_STT_API_KEY = prevKey
    }
  })
})
