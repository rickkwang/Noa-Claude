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

let activeSocket: ServerWebSocket<HostBridgeSocketData> | null = null
const pending = new Map<string, PendingCall>()

export function attachHostBridge(ws: ServerWebSocket<HostBridgeSocketData>): void {
  if (activeSocket && activeSocket !== ws) {
    try { activeSocket.close(1000, "Replaced by newer host bridge") } catch { /* ignore */ }
  }
  activeSocket = ws
}

export function detachHostBridge(ws: ServerWebSocket<HostBridgeSocketData>): void {
  if (activeSocket !== ws) return
  activeSocket = null
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer)
    entry.reject(new Error("Desktop host bridge disconnected."))
    pending.delete(id)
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
  const entry = pending.get(msg.id)
  if (!entry) return
  pending.delete(msg.id)
  clearTimeout(entry.timer)
  if (typeof msg.error === "string") entry.reject(new Error(msg.error))
  else entry.resolve(msg.result)
}

export function isHostBridgeConnected(): boolean {
  return activeSocket !== null
}

export function callHostBridge<T = unknown>(method: string, params: Record<string, unknown>, timeoutMs = 20_000): Promise<T> {
  if (!activeSocket) return Promise.reject(new Error("The Noa desktop browser host is not connected."))
  const id = crypto.randomUUID()
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`Desktop host request "${method}" timed out.`))
    }, timeoutMs)
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
    try {
      activeSocket!.send(JSON.stringify({ id, method, params }))
    } catch (error) {
      clearTimeout(timer)
      pending.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
