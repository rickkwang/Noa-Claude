import { closeSync, fstatSync, openSync, readSync } from 'fs'

/**
 * What to write before the next JSONL record: a newline when a crash left the
 * last record unterminated, so the new one is not glued to it and lost.
 */
export function jsonlAppendPrefix(filePath: string): '' | '\n' {
  let fd: number | undefined
  try {
    fd = openSync(filePath, 'r')
    const { size } = fstatSync(fd)
    if (size === 0) return ''
    const last = Buffer.allocUnsafe(1)
    if (readSync(fd, last, 0, 1, size - 1) !== 1) {
      throw new Error(`Could not read the tail of ${filePath}`)
    }
    return last[0] === 0x0a ? '' : '\n'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
