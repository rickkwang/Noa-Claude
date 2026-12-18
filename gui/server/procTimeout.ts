// Arms a SIGTERM timeout with automatic SIGKILL escalation so hung child processes never leak promises.
export function armProcessTimeout(
  proc: { kill: (signal?: number | NodeJS.Signals) => void },
  timeoutMs: number,
  killGraceMs = 2_000,
): { timedOut: () => boolean; clear: () => void } {
  let expired = false
  let killTimer: ReturnType<typeof setTimeout> | undefined
  const timer = setTimeout(() => {
    expired = true
    try { proc.kill() } catch { /* Already exited. */ }
    killTimer = setTimeout(() => { try { proc.kill("SIGKILL") } catch { /* Already exited. */ } }, killGraceMs)
    killTimer.unref?.()
  }, timeoutMs)
  return {
    timedOut: () => expired,
    clear: () => {
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
    },
  }
}
