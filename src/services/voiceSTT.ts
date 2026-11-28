/**
 * Noa native speech-to-text (STT) service.
 *
 * Supports two provider families with zero upstream Anthropic coupling:
 * 1. OpenAI-compatible `/audio/transcriptions` HTTP API (OpenAI, Groq,
 *    Faster-Whisper, vLLM, etc.)
 * 2. Local offline Whisper CLI (`mlx_whisper`, `whisper-cli`, `whisper`,
 *    or a custom `NOA_STT_LOCAL_CMD`)
 */

import { spawn, spawnSync } from 'child_process'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { logForDebugging } from '../utils/debug.js'
import { logError } from '../utils/log.js'

const SAMPLE_RATE = 16_000
const CHANNELS = 1
const BITS_PER_SAMPLE = 16
const BYTES_PER_SECOND = SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8)
// Cap buffered audio at 5 minutes (~9.6 MB raw PCM) to bound memory usage.
const MAX_PCM_BYTES = BYTES_PER_SECOND * 300
// Ignore accidental taps shorter than 150ms.
const MIN_PCM_BYTES = Math.floor(BYTES_PER_SECOND * 0.15)
const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_OPENAI_MODEL = 'whisper-1'
const STT_TIMEOUT_MS = 60_000

export const FINALIZE_TIMEOUTS_MS = {
  safety: 5_000,
  noData: 1_500,
}

export type VoiceStreamCallbacks = {
  onTranscript: (text: string, isFinal: boolean) => void
  onError: (error: string, opts?: { fatal?: boolean }) => void
  onClose: () => void
  onReady: (connection: VoiceStreamConnection) => void
}

export type FinalizeSource =
  | 'post_closestream_endpoint'
  | 'no_data_timeout'
  | 'safety_timeout'
  | 'ws_close'
  | 'ws_already_closed'

export type VoiceStreamConnection = {
  send: (audioChunk: Buffer) => void
  finalize: () => Promise<FinalizeSource>
  close: () => void
  isConnected: () => boolean
}

export type OpenAISTTConfig = {
  provider: 'openai'
  baseUrl: string
  apiKey: string
  model: string
  label: string
}

export type LocalSTTConfig = {
  provider: 'local'
  tool: 'custom' | 'mlx_whisper' | 'whisper-cli' | 'whisper'
  command: string
  model?: string
  label: string
}

export type VoiceSTTConfig = OpenAISTTConfig | LocalSTTConfig

/**
 * Wrap raw little-endian PCM bytes in a standard 44-byte RIFF/WAVE header.
 */
export function encodePcmToWav(
  pcm: Buffer,
  sampleRate = SAMPLE_RATE,
  channels = CHANNELS,
  bitsPerSample = BITS_PER_SAMPLE,
): Buffer {
  const byteRate = sampleRate * channels * (bitsPerSample / 8)
  const blockAlign = channels * (bitsPerSample / 8)
  const header = Buffer.alloc(44)

  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16) // PCM fmt chunk size
  header.writeUInt16LE(1, 20) // PCM format tag
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(bitsPerSample, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcm.length, 40)

  return Buffer.concat([header, pcm])
}

function defaultHasBinary(cmd: string): boolean {
  const res = spawnSync(cmd, ['--help'], { stdio: 'ignore', timeout: 2000 })
  return res.error === undefined
}

function resolveOpenAIConfig(
  env: Record<string, string | undefined>,
): OpenAISTTConfig | null {
  const apiKey = env.NOA_STT_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || ''
  const customBaseUrl = env.NOA_STT_BASE_URL?.trim()
  if (!apiKey && !customBaseUrl) {
    return null
  }
  const baseUrl = (customBaseUrl || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '')
  const model = env.NOA_STT_MODEL?.trim() || DEFAULT_OPENAI_MODEL
  return {
    provider: 'openai',
    baseUrl,
    apiKey,
    model,
    label: `OpenAI-compatible STT (${model})`,
  }
}

function resolveLocalConfig(
  env: Record<string, string | undefined>,
  hasBinary: (cmd: string) => boolean,
): LocalSTTConfig | null {
  const customCmd = env.NOA_STT_LOCAL_CMD?.trim()
  if (customCmd) {
    return {
      provider: 'local',
      tool: 'custom',
      command: customCmd,
      model: env.NOA_STT_LOCAL_MODEL?.trim() || undefined,
      label: 'Local STT (custom command)',
    }
  }
  if (hasBinary('mlx_whisper')) {
    return {
      provider: 'local',
      tool: 'mlx_whisper',
      command: 'mlx_whisper',
      model: env.NOA_STT_LOCAL_MODEL?.trim() || undefined,
      label: 'Local STT (mlx_whisper)',
    }
  }
  const localModel = env.NOA_STT_LOCAL_MODEL?.trim()
  if (localModel && hasBinary('whisper-cli')) {
    return {
      provider: 'local',
      tool: 'whisper-cli',
      command: 'whisper-cli',
      model: localModel,
      label: 'Local STT (whisper-cli)',
    }
  }
  if (hasBinary('whisper')) {
    return {
      provider: 'local',
      tool: 'whisper',
      command: 'whisper',
      model: localModel || undefined,
      label: 'Local STT (whisper)',
    }
  }
  return null
}

/**
 * Resolve the active Noa STT backend from environment variables and installed
 * local Whisper CLIs.
 */
export function resolveVoiceSTTConfig(
  env: Record<string, string | undefined> = process.env,
  hasBinary: (cmd: string) => boolean = defaultHasBinary,
): VoiceSTTConfig | null {
  const explicit = env.NOA_STT_PROVIDER?.trim().toLowerCase()
  if (explicit === 'openai') {
    return resolveOpenAIConfig(env)
  }
  if (explicit === 'local') {
    return resolveLocalConfig(env, hasBinary)
  }
  // Default auto mode: OpenAI-compatible API if configured, else local Whisper CLI.
  return resolveOpenAIConfig(env) ?? resolveLocalConfig(env, hasBinary)
}

export function isVoiceSTTAvailable(): boolean {
  return resolveVoiceSTTConfig() !== null
}

export function getVoiceSTTSetupHint(): string {
  return [
    'Voice mode needs a speech-to-text backend. Configure either option:',
    '  1. OpenAI-compatible API: set NOA_STT_API_KEY (or OPENAI_API_KEY), optional NOA_STT_BASE_URL & NOA_STT_MODEL',
    '  2. Local offline Whisper: install `mlx_whisper` (Apple Silicon) or `whisper` (Python), or set NOA_STT_LOCAL_CMD',
  ].join('\n')
}

export async function transcribeWithOpenAI(
  wavBuffer: Buffer,
  config: OpenAISTTConfig,
  options?: { language?: string; keyterms?: string[] },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const endpoint = config.baseUrl.endsWith('/audio/transcriptions')
    ? config.baseUrl
    : `${config.baseUrl}/audio/transcriptions`

  const form = new FormData()
  form.append(
    'file',
    new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' }),
    'voice.wav',
  )
  form.append('model', config.model)
  form.append('response_format', 'json')
  if (options?.language) {
    form.append('language', options.language)
  }
  if (options?.keyterms && options.keyterms.length > 0) {
    form.append('prompt', options.keyterms.slice(0, 30).join(', '))
  }

  const headers: Record<string, string> = {}
  if (config.apiKey) {
    headers['Authorization'] = `Bearer ${config.apiKey}`
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), STT_TIMEOUT_MS)
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(
        `STT API error (${response.status}): ${body.slice(0, 200) || response.statusText}`,
      )
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      const data = (await response.json()) as { text?: string }
      return (data.text ?? '').trim()
    }
    return (await response.text()).trim()
  } finally {
    clearTimeout(timer)
  }
}

function runSubprocess(
  cmd: string,
  args: string[],
  timeoutMs = STT_TIMEOUT_MS,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        child.kill('SIGTERM')
        reject(new Error(`Local STT timed out after ${timeoutMs}ms`))
      }
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.once('error', err => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })
    child.once('close', code => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve({ stdout, stderr, code })
      }
    })
  })
}

async function transcribeWithLocalCLI(
  wavBuffer: Buffer,
  config: LocalSTTConfig,
  options?: { language?: string; keyterms?: string[] },
): Promise<string> {
  const workDir = await mkdtemp(join(tmpdir(), 'noa-voice-'))
  const wavPath = join(workDir, 'voice.wav')
  const txtPath = join(workDir, 'voice.txt')

  try {
    await writeFile(wavPath, wavBuffer)

    if (config.tool === 'custom') {
      const expanded = config.command.includes('{file}')
        ? config.command
            .replaceAll('{file}', wavPath)
            .replaceAll('{language}', options?.language ?? '')
        : `${config.command} "${wavPath}"`
      const shell = process.env.SHELL || '/bin/sh'
      const result = await runSubprocess(shell, ['-c', expanded])
      if (result.code !== 0) {
        throw new Error(result.stderr.trim() || `Custom STT exited with ${result.code}`)
      }
      return result.stdout.trim()
    }

    if (config.tool === 'mlx_whisper') {
      const args = [wavPath, '--output-dir', workDir, '--output-format', 'txt']
      if (config.model) args.push('--model', config.model)
      if (options?.language) args.push('--language', options.language)
      const result = await runSubprocess('mlx_whisper', args)
      if (result.code !== 0) {
        throw new Error(result.stderr.trim() || `mlx_whisper exited with ${result.code}`)
      }
      const text = await readFile(txtPath, 'utf8').catch(() => result.stdout)
      return text.trim()
    }

    if (config.tool === 'whisper-cli') {
      const args = ['-f', wavPath, '--no-timestamps']
      if (config.model) args.push('-m', config.model)
      if (options?.language) args.push('-l', options.language)
      const result = await runSubprocess('whisper-cli', args)
      if (result.code !== 0) {
        throw new Error(result.stderr.trim() || `whisper-cli exited with ${result.code}`)
      }
      return result.stdout.trim()
    }

    // OpenAI Python whisper CLI
    const args = [wavPath, '--output_dir', workDir, '--output_format', 'txt']
    if (config.model) args.push('--model', config.model)
    if (options?.language) args.push('--language', options.language)
    const result = await runSubprocess('whisper', args)
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || `whisper exited with ${result.code}`)
    }
    const text = await readFile(txtPath, 'utf8').catch(() => result.stdout)
    return text.trim()
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

export async function connectVoiceSTT(
  callbacks: VoiceStreamCallbacks,
  options?: { language?: string; keyterms?: string[] },
): Promise<VoiceStreamConnection | null> {
  const config = resolveVoiceSTTConfig()
  if (!config) {
    callbacks.onError(getVoiceSTTSetupHint(), { fatal: true })
    return null
  }

  let closed = false
  let totalBytes = 0
  const chunks: Buffer[] = []

  const connection: VoiceStreamConnection = {
    send(audioChunk: Buffer): void {
      if (closed || audioChunk.length === 0) return
      if (totalBytes + audioChunk.length > MAX_PCM_BYTES) return
      chunks.push(Buffer.from(audioChunk))
      totalBytes += audioChunk.length
    },

    async finalize(): Promise<FinalizeSource> {
      if (closed) return 'ws_already_closed'
      closed = true

      if (totalBytes < MIN_PCM_BYTES) {
        callbacks.onClose()
        return 'no_data_timeout'
      }

      try {
        const pcm = Buffer.concat(chunks, totalBytes)
        const wav = encodePcmToWav(pcm)
        logForDebugging(
          `[voice] Transcribing ${totalBytes} PCM bytes via ${config.label}`,
        )
        const transcript =
          config.provider === 'openai'
            ? await transcribeWithOpenAI(wav, config, options)
            : await transcribeWithLocalCLI(wav, config, options)

        if (transcript) {
          callbacks.onTranscript(transcript, true)
          callbacks.onClose()
          return 'post_closestream_endpoint'
        }
        callbacks.onClose()
        return 'no_data_timeout'
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logError(err instanceof Error ? err : new Error(message))
        callbacks.onError(message, { fatal: true })
        callbacks.onClose()
        return 'ws_close'
      }
    },

    close(): void {
      if (closed) return
      closed = true
      chunks.length = 0
      totalBytes = 0
      callbacks.onClose()
    },

    isConnected(): boolean {
      return !closed
    },
  }

  callbacks.onReady(connection)
  return connection
}

// Compatibility aliases for existing call sites
export const isVoiceStreamAvailable = isVoiceSTTAvailable
export const connectVoiceStream = connectVoiceSTT
