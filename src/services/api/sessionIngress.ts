/**
 * Remote session ingress stub.
 * Cloud session ingress persistence is disabled in Noa.
 */

import type { SDKMessage } from '../../entrypoints/agentSdkTypes.js'

export function clearAllSessions(): void {}

export async function appendSessionLog(
  _sessionId: string,
  _entry: unknown,
  _ingressUrl?: string,
): Promise<boolean> {
  return false
}

export async function getSessionLogs(
  _sessionId: string,
  _ingressUrl?: string,
): Promise<unknown[] | null> {
  return null
}

export async function getSessionLogsViaOAuth(
  _sessionId: string,
): Promise<SDKMessage[]> {
  return []
}

export async function getTeleportEvents(
  _sessionId: string,
  _lastEventId?: string,
): Promise<{ events: SDKMessage[]; lastEventId?: string }> {
  return { events: [], lastEventId: _lastEventId }
}
