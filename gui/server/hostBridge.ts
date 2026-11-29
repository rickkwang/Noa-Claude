// Local RPC bridge from the Bun server to the Electron desktop shell over /ws/host-bridge.
import type { ServerWebSocket } from "bun"

export interface HostBridgeSocketData {
  kind: "host-bridge"
}

type PendingCall = {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
}

// Keep bridge state on globalThis so `bun --hot` reloads do not drop an open Electron socket.
type HostBridgeState = {
  activeSocket: ServerWebSocket<HostBridgeSocketData> | null
  pending: Map<string, PendingCall>
}
const state: HostBridgeState = ((globalThis as { __noaHostBridge?: HostBridgeState }).__noaHostBridge ??= {
  activeSocket: null,
  pending: new Map<string, PendingCall>(),
})

export function attachHostBridge(ws: ServerWebSocket<HostBridgeSocketData>): void {
  if (state.activeSocket && state.activeSocket !== ws) {
    try { state.activeSocket.close(1000, "Replaced by newer host bridge") } catch { /* ignore */ }
  }
  state.activeSocket = ws
}

export function detachHostBridge(ws: ServerWebSocket<HostBridgeSocketData>): void {
  if (state.activeSocket !== ws) return
  state.activeSocket = null
  for (const [id, entry] of state.pending) {
    clearTimeout(entry.timer)
    entry.reject(new Error("Desktop host bridge disconnected."))
    state.pending.delete(id)
  }
}

export function hostBridgeMessage(_ws: ServerWebSocket<HostBridgeSocketData>, raw: string | Buffer): void {
  let msg: { id?: string; result?: unknown; error?: string }
  try {
    msg = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"))
  } catch {
    return
  }
  if (!msg.id) return
  const entry = state.pending.get(msg.id)
  if (!entry) return
  state.pending.delete(msg.id)
  clearTimeout(entry.timer)
  if (typeof msg.error === "string") entry.reject(new Error(msg.error))
  else entry.resolve(msg.result)
}

export function isHostBridgeConnected(): boolean {
  return state.activeSocket !== null
}

export function callHostBridge<T = unknown>(method: string, params: Record<string, unknown>, timeoutMs = 20_000): Promise<T> {
  if (!state.activeSocket) return Promise.reject(new Error("The Noa desktop browser host is not connected."))
  const id = crypto.randomUUID()
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id)
      reject(new Error(`Desktop host request "${method}" timed out.`))
    }, timeoutMs)
    state.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
    try {
      state.activeSocket!.send(JSON.stringify({ id, method, params }))
    } catch (error) {
      clearTimeout(timer)
      state.pending.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
