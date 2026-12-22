import { getImageProcessor, readExifOrientation } from '../tools/FileReadTool/imageProcessor.js'
import { readImageDimensionsFromHeader } from './imageResizer.js'

export type PixelSize = { width: number; height: number }

type CacheEntry = {
  size: PixelSize | undefined
  /** Rendered base64 PNGs, keyed by pixel box. */
  pngs: Map<string, string>
}

const MAX_CACHED_IMAGES = 64
// The thumbnail and the enlarged size; a resize or font zoom makes new ones.
const MAX_CACHED_SIZES = 2
// Decoding takes four bytes per pixel, whatever the file size.
const MAX_PIXELS = 4096 * 4096
// Keyed by the base64 source itself: the transcript already holds that string.
const cache = new Map<string, CacheEntry>()
let queue: Promise<unknown> = Promise.resolve()

function getEntry(data: string): CacheEntry {
  let entry = cache.get(data)
  if (entry) {
    cache.delete(data)
  } else {
    entry = { size: readSize(data), pngs: new Map() }
    if (cache.size >= MAX_CACHED_IMAGES) {
      cache.delete(cache.keys().next().value!)
    }
  }
  cache.set(data, entry)
  return entry
}

function readSize(data: string): PixelSize | undefined {
  // The header is nearly always in the first 64 KB; a JPEG with a large
  // embedded profile needs the whole file.
  const headChars = 87_384
  const head = Buffer.from(data.slice(0, headChars), 'base64')
  const size =
    readImageDimensionsFromHeader(head) ??
    (data.length > headChars
      ? readImageDimensionsFromHeader(Buffer.from(data, 'base64'))
      : undefined)
  if (!size || size.width <= 0 || size.height <= 0) return undefined
  // Orientations 5-8 lie on their side.
  return readExifOrientation(head) >= 5
    ? { width: size.height, height: size.width }
    : size
}

export function getImageSize(data: string): PixelSize | undefined {
  return getEntry(data).size
}

export function getCachedThumbnail(data: string, box: PixelSize): string | undefined {
  const { pngs } = getEntry(data)
  const key = `${box.width}x${box.height}`
  const png = pngs.get(key)
  if (png !== undefined) {
    pngs.delete(key)
    pngs.set(key, png)
  }
  return png
}

/**
 * Scale an image down to fit `box` (never up) and return it as base64 PNG, or
 * null when `isWanted` says nobody waits for it by the time its turn comes.
 */
export function renderThumbnail(
  data: string,
  box: PixelSize,
  isWanted: () => boolean,
): Promise<string | null> {
  // One at a time: a long transcript mounts many images at once.
  const result = queue.then(async () => {
    if (!isWanted()) return null
    const cached = getCachedThumbnail(data, box)
    if (cached !== undefined) return cached
    const size = getImageSize(data)
    if (size && size.width * size.height > MAX_PIXELS) {
      throw new Error(`${size.width}x${size.height} is too large to decode`)
    }
    const processor = await getImageProcessor()
    const source = Buffer.from(data, 'base64')
    const image = processor(source)
    // Only where readSize saw the orientation too, so the shapes agree.
    const upright = readExifOrientation(source) > 1 ? image.autoOrient() : image
    const png = await upright
      .resize(box.width, box.height, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer()
    const encoded = png.toString('base64')
    const { pngs } = getEntry(data)
    if (pngs.size >= MAX_CACHED_SIZES) pngs.delete(pngs.keys().next().value!)
    pngs.set(`${box.width}x${box.height}`, encoded)
    return encoded
  })
  queue = result.catch(() => {})
  return result
}

/** Cell box for an image: fits the limits, keeps the aspect ratio, enlarges at most 2x. */
export function fitImageToCells(
  image: PixelSize,
  cell: PixelSize,
  maxCols: number,
  maxRows: number,
): { cols: number; rows: number } {
  const scale = Math.min(
    2,
    (maxCols * cell.width) / image.width,
    (maxRows * cell.height) / image.height,
  )
  const cells = (pixels: number, perCell: number, max: number) =>
    Math.min(max, Math.max(1, Math.round((pixels * scale) / perCell)))
  return {
    cols: cells(image.width, cell.width, maxCols),
    rows: cells(image.height, cell.height, maxRows),
  }
}
