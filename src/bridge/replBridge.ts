/**
 * REPL bridge type and handle stubs.
 * Remote Control is unavailable in Noa.
 */

export type BridgeState = {
  connected: boolean
  sessionActive: boolean
  reconnecting: boolean
  error?: string
  environmentId?: string
  bridgeSessionId?: string
  connectUrl?: string
  sessionUrl?: string
  ingressUrl?: string
}

export type ReplBridgeHandle = {
  bridgeSessionId: string
  environmentId: string
  ingressUrl?: string
  connectUrl?: string
  sessionUrl?: string
  writeSdkMessages: (messages: unknown[]) => void
  sendControlRequest?: (request: unknown) => Promise<unknown>
  sendControlResponse?: (response: unknown) => void
  setTitle?: (title: string) => void
  teardown: () => Promise<void>
}
