import { useLayoutEffect, useRef } from "react"
import { PIXEL_SCALE } from "../lib/clawdDrag"

// Longer composer scenes, stored as distinct drawings plus the order they play in at 12 per second.
export type ClawdSceneName = "skate" | "snowman" | "cloud"
interface Scene { art: string[]; frames: number[] }

const loaded = new Map<ClawdSceneName, Scene>()
const loading = new Map<ClawdSceneName, Promise<Scene>>()

export function loadClawdScene(name: ClawdSceneName): Promise<Scene> {
  let scene = loading.get(name)
  if (!scene) {
    scene = fetch(`/mascots/clawd/scenes/${name}.json`).then((response) => response.json() as Promise<Scene>)
    loading.set(name, scene)
    scene.then((data) => loaded.set(name, data), () => loading.delete(name))
  }
  return scene
}

// One cell is 50 units, and his body stands where the sprite's does.
const SCALE = PIXEL_SCALE / 50
const BODY_CENTRE = 1336

// The drawings face right; on the composer they are mirrored. Without `playing` it holds the last one.
export function ClawdScene({ name, playing, onDone }: { name: ClawdSceneName; playing: boolean; onDone: () => void }) {
  const ref = useRef<SVGSVGElement>(null)
  const done = useRef(onDone)
  done.current = onDone

  // Drawn before paint once loaded, so changing scenes never shows an empty or stale frame.
  useLayoutEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | undefined
    const start = ({ art, frames }: Scene) => {
      const svg = ref.current
      if (cancelled || !svg) return
      let index = playing ? 0 : frames.length - 1
      svg.innerHTML = art[frames[index]!]!
      if (!playing) return
      timer = setInterval(() => {
        // It waits while the window is not focused.
        if (!document.hasFocus()) return
        if (++index < frames.length) svg.innerHTML = art[frames[index]!]!
        else {
          clearInterval(timer)
          done.current()
        }
      }, 1000 / 12)
    }
    const ready = loaded.get(name)
    if (ready) start(ready)
    else void loadClawdScene(name).then(start, () => done.current())
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [name, playing])

  return <svg ref={ref} viewBox="0 0 2750 1850" width={2750 * SCALE} height={1850 * SCALE} shapeRendering="crispEdges" aria-hidden="true" className="pointer-events-none absolute bottom-0 max-w-none -scale-x-100" style={{ left: `calc(50% - ${(2750 - BODY_CENTRE) * SCALE}px)` }} />
}
