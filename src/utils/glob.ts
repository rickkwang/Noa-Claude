// @ts-nocheck
import { lstat, realpath, stat } from 'fs/promises'
import { basename, dirname, isAbsolute, join, sep } from 'path'
import type { ToolPermissionContext } from '../Tool.js'
import { isEnvTruthy } from './envUtils.js'
import {
  getFileReadIgnorePatterns,
  normalizePatternsToPath,
} from './permissions/filesystem.js'
import { getPlatform } from './platform.js'
import { getGlobExclusionsForPluginCache } from './plugins/orphanedPluginFilter.js'
import { RipgrepTimeoutError, ripGrep } from './ripgrep.js'

/**
 * Extracts the static base directory from a glob pattern.
 * The base directory is everything before the first glob special character (* ? [ {).
 * Returns the directory portion and the remaining relative pattern.
 */
export function extractGlobBaseDirectory(pattern: string): {
  baseDir: string
  relativePattern: string
} {
  // Find the first glob special character: *, ?, [, {
  const globChars = /[*?[{]/
  const match = pattern.match(globChars)

  if (!match || match.index === undefined) {
    // No glob characters - this is a literal path
    // Return the directory portion and filename as pattern
    const dir = dirname(pattern)
    const file = basename(pattern)
    return { baseDir: dir, relativePattern: file }
  }

  // Get everything before the first glob character
  const staticPrefix = pattern.slice(0, match.index)

  // Find the last path separator in the static prefix
  const lastSepIndex = Math.max(
    staticPrefix.lastIndexOf('/'),
    staticPrefix.lastIndexOf(sep),
  )

  if (lastSepIndex === -1) {
    // No path separator before the glob - pattern is relative to cwd
    return { baseDir: '', relativePattern: pattern }
  }

  let baseDir = staticPrefix.slice(0, lastSepIndex)
  const relativePattern = pattern.slice(lastSepIndex + 1)

  // Handle root directory patterns (e.g., /*.txt on Unix or C:/*.txt on Windows)
  // When lastSepIndex is 0, baseDir is empty but we need to use '/' as the root
  if (baseDir === '' && lastSepIndex === 0) {
    baseDir = '/'
  }

  // Handle Windows drive root paths (e.g., C:/*.txt)
  // 'C:' means "current directory on drive C" (relative), not root
  // We need 'C:/' or 'C:\' for the actual drive root
  if (getPlatform() === 'windows' && /^[A-Za-z]:$/.test(baseDir)) {
    baseDir = baseDir + sep
  }

  return { baseDir, relativePattern }
}

/**
 * For a relative pattern that starts with literal folders (`src/**\/*.ts`),
 * returns that folder so ripgrep walks only it instead of all of cwd, the rest
 * of the pattern anchored to it, and --max-depth when the rest has no `**`.
 * Returns null whenever the narrower search could list different files:
 * Windows paths, ignore/hidden filtering (which depends on the search root),
 * a `#` comment, `.`/`..` or blank segments, and a folder that is missing,
 * not a directory, a symlink, or spelled in a different case than on disk.
 */
async function scopeToLiteralFolder(
  pattern: string,
  cwd: string,
  noIgnore: boolean,
  hidden: boolean,
): Promise<{
  searchDir: string
  relativePattern: string
  maxDepth?: number
} | null> {
  if (getPlatform() === 'windows' || !noIgnore || !hidden) return null
  if (pattern.startsWith('#')) return null
  const segments = pattern.split('/')
  if (segments.some(s => s === '' || s === '.' || s === '..' || s !== s.trim())) {
    return null
  }
  const firstGlob = segments.findIndex(s => /[*?[\]{}!\\]/.test(s))
  const folders = segments.slice(0, firstGlob === -1 ? -1 : firstGlob)
  if (folders.length === 0) return null
  const searchDir = join(cwd, ...folders)
  const [realDir, realCwd] = await Promise.all(
    [searchDir, cwd].map(p => realpath(p).catch(() => null)),
  )
  if (!realDir || !realCwd || realDir !== join(realCwd, ...folders)) return null
  if (!(await stat(realDir)).isDirectory()) return null
  const rest = segments.slice(folders.length).join('/')
  return {
    searchDir,
    relativePattern: `/${rest}`,
    maxDepth: /\*\*|[[\]{}\\]/.test(rest)
      ? undefined
      : segments.length - folders.length,
  }
}

/**
 * A pattern written from cwd's parent (`src/utils/*.ts` searched in `.../src`)
 * repeats cwd's last folders. When those folders don't also exist inside cwd,
 * returns the pattern without them, anchored to cwd; otherwise the pattern.
 */
async function stripFoldersRepeatedFromCwd(
  pattern: string,
  cwd: string,
): Promise<string> {
  const segments = pattern.split('/')
  let literal = 0
  while (
    literal < segments.length - 1 &&
    segments[literal] !== '' &&
    !/[*?[\]{}!]/.test(segments[literal])
  ) {
    literal++
  }
  const cwdSegments = cwd.split(/[\\/]+/).filter(Boolean)
  for (let n = literal; n > 0 && n <= cwdSegments.length; n--) {
    const prefix = segments.slice(0, n)
    if (prefix.every((s, i) => s === cwdSegments[cwdSegments.length - n + i])) {
      const inside = await lstat(join(cwd, ...prefix)).catch(() => null)
      return inside?.isDirectory() ? pattern : `/${segments.slice(n).join('/')}`
    }
  }
  return pattern
}

export async function glob(
  filePattern: string,
  cwd: string,
  { limit, offset }: { limit: number; offset: number },
  abortSignal: AbortSignal,
  toolPermissionContext: ToolPermissionContext,
): Promise<{
  files: string[]
  truncated: boolean
  totalMatches: number
  timedOut: boolean
}> {
  let searchDir = cwd
  let searchPattern = filePattern
  let maxDepth: number | undefined

  // --no-ignore: don't respect .gitignore (default true, set CLAUDE_CODE_GLOB_NO_IGNORE=false to respect .gitignore)
  // --hidden: include hidden files (default true, set CLAUDE_CODE_GLOB_HIDDEN=false to exclude)
  // Note: use || instead of ?? to treat empty string as unset (defaulting to true)
  const noIgnore = isEnvTruthy(process.env.CLAUDE_CODE_GLOB_NO_IGNORE || 'true')
  const hidden = isEnvTruthy(process.env.CLAUDE_CODE_GLOB_HIDDEN || 'true')

  // Handle absolute paths by extracting the base directory and converting to relative pattern
  // ripgrep's --glob flag only works with relative patterns
  if (isAbsolute(filePattern)) {
    const { baseDir, relativePattern } = extractGlobBaseDirectory(filePattern)
    if (baseDir) {
      searchDir = baseDir
      searchPattern = relativePattern
    }
  } else {
    const scoped = await scopeToLiteralFolder(filePattern, cwd, noIgnore, hidden)
    if (scoped) {
      searchDir = scoped.searchDir
      searchPattern = scoped.relativePattern
      maxDepth = scoped.maxDepth
    } else {
      searchPattern = await stripFoldersRepeatedFromCwd(filePattern, cwd)
    }
  }

  const ignorePatterns = normalizePatternsToPath(
    getFileReadIgnorePatterns(toolPermissionContext),
    searchDir,
  )

  // Use ripgrep for better memory performance
  // --files: list files instead of searching content
  // --glob: filter by pattern
  // --sort=modified: sort by modification time (oldest first)
  const args = [
    '--files',
    '--glob',
    searchPattern,
    '--sort=modified',
    ...(noIgnore ? ['--no-ignore'] : []),
    ...(hidden ? ['--hidden'] : []),
    ...(maxDepth === undefined ? [] : ['--max-depth', String(maxDepth)]),
  ]

  // Add ignore patterns. Use --iglob (case-insensitive) so Read(deny:…) rules
  // also hide differently-cased paths on case-insensitive filesystems
  // (macOS/Windows) — otherwise !secret.txt fails to exclude Secret.txt,
  // leaking the denied path in search results.
  for (const pattern of ignorePatterns) {
    args.push('--iglob', `!${pattern}`)
  }

  // Exclude orphaned plugin version directories
  for (const exclusion of await getGlobExclusionsForPluginCache(searchDir)) {
    args.push('--glob', exclusion)
  }

  // Spawning rg in a missing folder fails with ENOENT, which reads as rg itself
  // being missing.
  if (!(await stat(searchDir).catch(() => null))?.isDirectory()) {
    throw new Error(`Directory does not exist: ${searchDir}`)
  }

  let timedOut = false
  let allPaths: string[]
  try {
    // rg runs in searchDir because it matches relative --glob patterns, the
    // search pattern and the Read deny globs alike, against its own cwd.
    allPaths = await ripGrep(
      args,
      '.',
      abortSignal,
      () => {
        timedOut = true
      },
      searchDir,
    )
  } catch (error) {
    // rg timed out before producing any path: an empty, incomplete result.
    if (!(error instanceof RipgrepTimeoutError)) throw error
    allPaths = []
    timedOut = true
  }

  // ripgrep returns relative paths, convert to absolute
  const absolutePaths = allPaths.map(p =>
    isAbsolute(p) ? p : join(searchDir, p),
  )

  const truncated = absolutePaths.length > offset + limit
  const files = absolutePaths.slice(offset, offset + limit)

  return {
    files,
    truncated,
    totalMatches: absolutePaths.length,
    timedOut,
  }
}
