// @ts-nocheck
import {
  addToTotalDurationState,
  getTeleportedSessionInfo,
  markFirstTeleportMessageLogged,
  setLastApiCompletionTimestamp,
  setLastMainThreadCacheState,
} from 'src/bootstrap/state.js'
import { logForDebugging } from 'src/utils/debug.js'
import { logError } from 'src/utils/log.js'
import type { NonNullableUsage } from '../../entrypoints/sdk/sdkUtilityTypes.js'
import { EMPTY_USAGE } from './emptyUsage.js'
import { extractConnectionErrorDetails } from './errorUtils.js'

export type { NonNullableUsage }
export { EMPTY_USAGE }

// Strategy used for global prompt caching
export type GlobalCacheStrategy = 'tool_based' | 'system_prompt' | 'none'

export function logAPIError({
  error,
  clientRequestId,
}: {
  error: unknown
  /** Client-generated ID sent as x-client-request-id header (survives timeouts) */
  clientRequestId?: string
}): void {
  // Log detailed connection error info to debug logs (visible via --debug)
  const connectionDetails = extractConnectionErrorDetails(error)
  if (connectionDetails) {
    const sslLabel = connectionDetails.isSSLError ? ' (SSL error)' : ''
    logForDebugging(
      `Connection error details: code=${connectionDetails.code}${sslLabel}, message=${connectionDetails.message}`,
      { level: 'error' },
    )
  }

  if (clientRequestId) {
    logForDebugging(
      `API error x-client-request-id=${clientRequestId} (give this to the API team for server-log lookup)`,
      { level: 'error' },
    )
  }

  logError(error as Error)
  const teleportInfo = getTeleportedSessionInfo()
  if (teleportInfo?.isTeleported && !teleportInfo.hasLoggedFirstMessage) {
    markFirstTeleportMessageLogged()
  }
}

export function logAPISuccessAndDuration({
  enablePromptCaching,
  start,
  startIncludingRetries,
  usage,
  querySource,
}: {
  start: number
  startIncludingRetries: number
  usage: NonNullableUsage
  enablePromptCaching: boolean
  querySource: string
}): void {
  const now = Date.now()
  addToTotalDurationState(now - startIncludingRetries, now - start)

  setLastApiCompletionTimestamp(now)
  if (querySource?.startsWith('repl_main_thread')) {
    const cachedTokens =
      (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
    setLastMainThreadCacheState(
      enablePromptCaching && cachedTokens > 0
        ? { completedAt: now, querySource, promptTokens: usage.input_tokens + cachedTokens }
        : null,
    )
  }

  const teleportInfo = getTeleportedSessionInfo()
  if (teleportInfo?.isTeleported && !teleportInfo.hasLoggedFirstMessage) {
    markFirstTeleportMessageLogged()
  }
}
