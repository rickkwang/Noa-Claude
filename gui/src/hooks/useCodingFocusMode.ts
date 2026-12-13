import { useEffect, useState } from "react"
import type { ControlRequest } from "../agent/protocol"

type Request = (request: ControlRequest, options?: { timeoutMs?: number }) => Promise<unknown>
type Sync = { runtime: string; focused: boolean; status: "pending" | "confirmed" | "failed" }
const retryDelays = [150, 350]

// Apply on each new ready connection. A reattached CLI can still have its previous mode.
export function useCodingFocusMode(ready: boolean, focused: boolean, runtime: string, request: Request) {
  const [sync, setSync] = useState<Sync>()
  useEffect(() => {
    if (!ready) {
      setSync(undefined)
      return
    }
    let closed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const update = (status: Sync["status"]) => {
      if (!closed) setSync({ runtime, focused, status })
    }
    update("pending")
    const viewMode = focused ? "focus" : "default"
    const apply = (attempt: number) => {
      void request({ subtype: "apply_flag_settings", settings: { viewMode } }, { timeoutMs: 5000 }).then(() => {
        update("confirmed")
      }, () => {
        if (closed) return
        const delay = retryDelays[attempt]
        if (delay === undefined) update("failed")
        else retry = setTimeout(() => apply(attempt + 1), delay)
      })
    }
    apply(0)
    return () => {
      closed = true
      clearTimeout(retry)
    }
  }, [ready, focused, runtime, request])

  const status = !ready ? "idle" : sync?.runtime === runtime && sync.focused === focused ? sync.status : "pending"
  return { failed: status === "failed", pending: status === "pending", canSend: status === "confirmed" }
}
