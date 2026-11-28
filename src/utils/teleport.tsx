/**
 * Cloud session teleportation stub.
 * Cloud session teleporting is unavailable in Noa.
 */

import type { SDKMessage } from '../entrypoints/agentSdkTypes.js'
import type { Message } from '../types/message.js'
import type { CodeSession } from './teleport/api.js'

export type TeleportProgressStep =
  | 'validating'
  | 'fetching_logs'
  | 'fetching_branch'
  | 'checking_out'

export type TeleportResult = {
  log: SDKMessage[]
  branch?: string
  branchError?: Error | null
}

const UNSUPPORTED_MSG = 'Cloud session teleport is not available in Noa.'

export async function teleportToRemote(
  _options?: Record<string, unknown>,
): Promise<CodeSession | null> {
  return null
}

export async function teleportToRemoteWithErrorHandling(
  _options?: Record<string, unknown>,
): Promise<CodeSession> {
  throw new Error(UNSUPPORTED_MSG)
}

export async function teleportResumeCodeSession(
  _sessionId: string,
  _onProgress?: (step: TeleportProgressStep) => void,
): Promise<TeleportResult> {
  throw new Error(UNSUPPORTED_MSG)
}

export async function checkOutTeleportedSessionBranch(
  _branch?: string,
): Promise<Error | null> {
  return null
}

export function processMessagesForTeleportResume(
  _log: SDKMessage[],
  _branchError?: Error | null,
): Message[] {
  return []
}

export async function validateGitState(): Promise<void> {}

export async function validateSessionRepository(
  _session: CodeSession,
): Promise<void> {}

export async function archiveRemoteSession(_sessionId: string): Promise<void> {}

export async function pollRemoteSessionEvents(
  _sessionId: string,
  _lastEventId?: string,
): Promise<{ events: SDKMessage[]; lastEventId?: string }> {
  return { events: [], lastEventId: _lastEventId }
}
