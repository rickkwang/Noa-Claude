/**
 * Local installer maintenance helpers.
 *
 * Noa installs and updates via install.sh / GitHub Releases rather than the
 * legacy GCS native binary installer. This module preserves only the local
 * symlink and shell-alias cleanup utilities plus no-op compatibility shims.
 */

import { lstat, readlink, unlink } from 'fs/promises'
import { join } from 'path'
import { logForDebugging } from '../debug.js'
import { isENOENT } from '../errors.js'
import { logError } from '../log.js'
import {
  filterClaudeAliases,
  getShellConfigPaths,
  readFileLines,
  writeFileLines,
} from '../shellConfig.js'
import { getUserBinDir } from '../xdg.js'

export type SetupMessage = {
  message: string
  userActionRequired: boolean
  type: 'path' | 'alias' | 'info' | 'error'
}

export async function checkInstall(
  _force?: boolean,
): Promise<SetupMessage[]> {
  return []
}

export async function installLatest(
  _channelOrVersion?: string,
  _force?: boolean,
): Promise<{
  latestVersion: string | null
  wasUpdated: boolean
  lockFailed?: boolean
  lockHolderPid?: number
}> {
  return {
    latestVersion: null,
    wasUpdated: false,
    lockFailed: false,
  }
}

export async function lockCurrentVersion(): Promise<void> {}

export async function cleanupOldVersions(): Promise<void> {}

async function isNpmSymlink(execPath: string): Promise<boolean> {
  try {
    const stats = await lstat(execPath)
    if (!stats.isSymbolicLink()) return false
    const target = await readlink(execPath)
    return target.replace(/\\/g, '/').includes('node_modules/')
  } catch {
    return false
  }
}

export async function removeInstalledSymlink(): Promise<void> {
  const executable = join(getUserBinDir(), 'noa')
  try {
    if (await isNpmSymlink(executable)) {
      logForDebugging(
        `Skipping removal of ${executable} - appears to be npm-managed`,
      )
      return
    }
    await unlink(executable)
    logForDebugging(`Removed noa symlink at ${executable}`)
  } catch (error) {
    if (isENOENT(error)) return
    logError(new Error(`Failed to remove noa symlink: ${error}`))
  }
}

export async function cleanupShellAliases(): Promise<SetupMessage[]> {
  const messages: SetupMessage[] = []
  const configMap = getShellConfigPaths()

  for (const [shellType, configFile] of Object.entries(configMap)) {
    try {
      const lines = await readFileLines(configFile)
      if (!lines) continue

      const { filtered, hadAlias } = filterClaudeAliases(lines)
      if (hadAlias) {
        await writeFileLines(configFile, filtered)
        messages.push({
          message: `Removed managed command alias from ${configFile}. Run: unalias noa && unalias claude`,
          userActionRequired: true,
          type: 'alias',
        })
        logForDebugging(
          `Cleaned up managed command alias from ${shellType} config`,
        )
      }
    } catch (error) {
      logError(error)
      messages.push({
        message: `Failed to clean up ${configFile}: ${error}`,
        userActionRequired: false,
        type: 'error',
      })
    }
  }

  return messages
}

export async function cleanupNpmInstallations(): Promise<{
  removed: number
  errors: string[]
  warnings: string[]
}> {
  return { removed: 0, errors: [], warnings: [] }
}
