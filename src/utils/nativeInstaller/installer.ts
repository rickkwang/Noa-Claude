/**
 * Shell-alias cleanup used by `noa uninstall`. Noa installs and updates via
 * install.sh; there is no native binary installer.
 */

import { logForDebugging } from '../debug.js'
import { logError } from '../log.js'
import {
  filterClaudeAliases,
  getShellConfigPaths,
  readFileLines,
  writeFileLines,
} from '../shellConfig.js'

export type SetupMessage = {
  message: string
  userActionRequired: boolean
  type: 'path' | 'alias' | 'info' | 'error'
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
