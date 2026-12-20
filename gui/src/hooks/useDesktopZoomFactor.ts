import { useEffect, useState } from "react"

// Page zoom is owned by electron/main.cjs. The renderer needs the factor because the traffic-light clearance stays
// fixed on screen (noa.css divides it by the factor) while everything else in the titlebar scales with it.
export function useDesktopZoomFactor() {
  const [percent, setPercent] = useState(100)
  useEffect(() => {
    const bridge = window.noaDesktop?.appearance?.zoom
    if (!bridge) return
    let active = true
    let received = false
    const unsubscribe = bridge.subscribe((value) => {
      received = true
      setPercent(value)
    })
    void bridge.getState().then(
      (state) => {
        if (active && !received) setPercent(state.percent)
      },
      () => {},
    )
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  return percent / 100
}
