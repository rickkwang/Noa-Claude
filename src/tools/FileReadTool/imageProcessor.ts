// @ts-nocheck
import type { Buffer } from 'buffer'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { logForDebugging } from '../../utils/debug.js'
import { execFileNoThrowWithCwd } from '../../utils/execFileNoThrow.js'

export type SharpInstance = {
  /** Turn the pixels upright by the EXIF orientation. Applies before resize. */
  autoOrient(): SharpInstance
  metadata(): Promise<{ width: number; height: number; format: string }>
  resize(
    width: number,
    height: number,
    options?: { fit?: string; withoutEnlargement?: boolean },
  ): SharpInstance
  jpeg(options?: { quality?: number }): SharpInstance
  png(options?: {
    compressionLevel?: number
    palette?: boolean
    colors?: number
  }): SharpInstance
  webp(options?: { quality?: number }): SharpInstance
  toBuffer(): Promise<Buffer>
}

export type SharpFunction = (input: Buffer) => SharpInstance

let imageProcessorModule: { default: SharpFunction } | null = null

export async function getImageProcessor(): Promise<SharpFunction> {
  if (imageProcessorModule) {
    return imageProcessorModule.default
  }

  // Single structural cast: our SharpFunction is a subset of sharp's actual type surface.
  try {
    const imported = (await import(
      'sharp'
    )) as unknown as MaybeDefault<SharpFunction>
    const sharp = unwrapDefault(imported)
    if (typeof sharp === 'function') {
      imageProcessorModule = { default: sharp }
      return sharp
    }
  } catch (error) {
    if (process.platform !== 'darwin') throw error
  }

  // A compiled binary can't load sharp's external native addon. On macOS the
  // system `sips` tool covers the resize/re-encode subset we use, so large
  // images still get downsampled instead of rejected.
  if (process.platform === 'darwin') {
    logForDebugging('sharp not available, using sips image processor')
    imageProcessorModule = { default: createSipsProcessor() }
    return imageProcessorModule.default
  }
  throw new Error('Native image processor module not available')
}

// Dynamic import shape varies by module interop mode — ESM yields { default: fn }, CJS yields fn directly.
type MaybeDefault<T> = T | { default: T }

function unwrapDefault<T extends (...args: never[]) => unknown>(
  mod: MaybeDefault<T>,
): T {
  return typeof mod === 'function' ? mod : mod.default
}

const SIPS_TIMEOUT_MS = 60_000
// Formats sips can write. Anything else (webp) is re-encoded as PNG; callers
// label output by magic bytes, not by the format they asked for.
const SIPS_WRITABLE_FORMATS = new Set(['png', 'jpeg', 'gif'])

type SipsMetadata = { width: number; height: number; format: string }

async function withSipsInput<T>(
  input: Buffer,
  fn: (dir: string, inPath: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'noa-sips-'))
  try {
    const inPath = join(dir, 'input')
    await writeFile(inPath, input)
    return await fn(dir, inPath)
  } finally {
    void rm(dir, { recursive: true, force: true })
  }
}

async function runSips(args: string[]): Promise<string> {
  const result = await execFileNoThrowWithCwd('sips', args, {
    timeout: SIPS_TIMEOUT_MS,
    preserveOutputOnError: true,
  })
  if (result.code !== 0) {
    throw new Error(`sips failed: ${result.stderr || result.error || result.code}`)
  }
  return result.stdout
}

async function readSipsMetadata(inPath: string): Promise<SipsMetadata> {
  // sips exits 0 on unreadable input ("not a valid file - skipping"), so a
  // missing field is the failure signal.
  const stdout = await runSips([
    '-g',
    'pixelWidth',
    '-g',
    'pixelHeight',
    '-g',
    'format',
    inPath,
  ])
  const width = Number(stdout.match(/pixelWidth:\s*(\d+)/)?.[1])
  const height = Number(stdout.match(/pixelHeight:\s*(\d+)/)?.[1])
  const format = stdout.match(/format:\s*(\S+)/)?.[1]
  if (!width || !height || !format) {
    throw new Error('sips: unsupported image format')
  }
  return { width, height, format }
}

/** EXIF orientation (1-8) of a JPEG; 1 when absent, unreadable or another format. */
export function readExifOrientation(buffer: Buffer): number {
  if (buffer.length < 4 || buffer.readUInt16BE(0) !== 0xffd8) return 1
  let offset = 2
  while (offset + 4 <= buffer.length && buffer[offset] === 0xff) {
    const marker = buffer[offset + 1]
    const length = buffer.readUInt16BE(offset + 2)
    // SOS: pixel data follows, so there is no more metadata.
    if (marker === 0xda || length < 2) return 1
    if (
      marker === 0xe1 &&
      buffer.toString('latin1', offset + 4, offset + 10) === 'Exif\0\0'
    ) {
      return readTiffOrientation(buffer.subarray(offset + 10, offset + 2 + length))
    }
    offset += 2 + length
  }
  return 1
}

function readTiffOrientation(tiff: Buffer): number {
  const littleEndian = tiff.toString('latin1', 0, 2) === 'II'
  const u16 = (at: number) =>
    at + 2 > tiff.length ? 0 : littleEndian ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at)
  if (tiff.length < 8) return 1
  const ifd = littleEndian ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)
  for (let i = 0; i < u16(ifd); i++) {
    const entry = ifd + 2 + i * 12
    if (u16(entry) !== 0x0112) continue
    const orientation = u16(entry + 8)
    return orientation >= 1 && orientation <= 8 ? orientation : 1
  }
  return 1
}

// sips ignores the orientation tag. Each step is its own run, in this order.
const SIPS_ORIENT_STEPS: Record<number, string[][]> = {
  2: [['-f', 'horizontal']],
  3: [['-r', '180']],
  4: [['-f', 'vertical']],
  5: [['-f', 'horizontal'], ['-r', '270']],
  6: [['-r', '90']],
  7: [['-f', 'horizontal'], ['-r', '90']],
  8: [['-r', '270']],
}

async function orientWithSips(input: Buffer, dir: string, inPath: string): Promise<string> {
  let path = inPath
  for (const [i, step] of (SIPS_ORIENT_STEPS[readExifOrientation(input)] ?? []).entries()) {
    const outPath = join(dir, `oriented-${i}.png`)
    await runSips([...step, '-s', 'format', 'png', path, '--out', outPath])
    path = outPath
  }
  return path
}

export function createSipsProcessor(): SharpFunction {
  return (input: Buffer) => {
    let resizeTo: { width: number; height: number; withoutEnlargement?: boolean } | null =
      null
    let output: { format: string; quality?: number } | null = null
    let orient = false

    const instance: SharpInstance = {
      autoOrient() {
        orient = true
        return instance
      },
      metadata: () => withSipsInput(input, (_dir, inPath) => readSipsMetadata(inPath)),
      resize(width, height, options) {
        resizeTo = { width, height, withoutEnlargement: options?.withoutEnlargement }
        return instance
      },
      jpeg(options) {
        output = { format: 'jpeg', quality: options?.quality }
        return instance
      },
      png() {
        output = { format: 'png' }
        return instance
      },
      webp() {
        output = { format: 'webp' }
        return instance
      },
      toBuffer: () =>
        withSipsInput(input, async (dir, sourcePath) => {
          const inPath = orient ? await orientWithSips(input, dir, sourcePath) : sourcePath
          const meta = await readSipsMetadata(inPath)
          const args: string[] = []
          if (resizeTo) {
            // Every caller uses fit: 'inside' — scale to fit within the box.
            let scale = Math.min(resizeTo.width / meta.width, resizeTo.height / meta.height)
            if (resizeTo.withoutEnlargement) scale = Math.min(scale, 1)
            const width = Math.max(1, Math.round(meta.width * scale))
            const height = Math.max(1, Math.round(meta.height * scale))
            if (width !== meta.width || height !== meta.height) {
              args.push('-z', String(height), String(width))
            }
          }
          const requested = output?.format ?? meta.format
          const format = SIPS_WRITABLE_FORMATS.has(requested) ? requested : 'png'
          args.push('-s', 'format', format)
          if (format === 'jpeg' && output?.quality !== undefined) {
            args.push('-s', 'formatOptions', String(output.quality))
          }
          const outPath = join(dir, `output.${format}`)
          await runSips([...args, inPath, '--out', outPath])
          try {
            return await readFile(outPath)
          } catch {
            throw new Error('sips: image conversion produced no output')
          }
        }),
    }
    return instance
  }
}
