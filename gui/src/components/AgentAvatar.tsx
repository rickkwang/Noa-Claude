import { useEffect, useRef, useState } from "react"
import { AVATAR_CHANGED, avatarRequest } from "../api"

export type AvatarClip = "idle" | "working" | "making_something" | "still"

const CLIPS = ["idle", "working", "making_something"] as const
// The second line of the name pill; an idle agent shows the name alone.
const STATUS: Record<AvatarClip, string> = { idle: "", working: "Working", making_something: "Making", still: "Needs approval" }
// A clip stays up at least this long, so quick status flips don't flicker.
const DWELL_MS = 1000
const FADE_MS = 500

/**
 * The user's imported animated avatar with a name pill, centered over the top of the pane.
 * Renders nothing until an avatar is imported.
 */
export function AgentAvatar({ clip, name, inset, reduceMotion }: { clip: AvatarClip; name?: string; inset: number; reduceMotion: boolean }) {
  const [shown, setShown] = useState(clip)
  const [version, setVersion] = useState<number | null>(null)
  const since = useRef(0)
  // The last status stays in place while its line collapses.
  const status = useRef("")
  if (STATUS[clip]) status.current = STATUS[clip]
  const videos = useRef<Partial<Record<AvatarClip, HTMLVideoElement | null>>>({})
  const target = reduceMotion || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "still" : clip

  useEffect(() => {
    const load = () => void avatarRequest().then((avatar) => setVersion(avatar.version)).catch(() => {})
    load()
    window.addEventListener(AVATAR_CHANGED, load)
    return () => window.removeEventListener(AVATAR_CHANGED, load)
  }, [])

  useEffect(() => {
    if (target === shown) return
    const timer = setTimeout(() => {
      since.current = Date.now()
      setShown(target)
    }, Math.max(0, DWELL_MS - (Date.now() - since.current)))
    return () => clearTimeout(timer)
  }, [target, shown])

  useEffect(() => {
    void videos.current[shown]?.play().catch(() => {})
    const timer = setTimeout(() => {
      for (const name of CLIPS) if (name !== shown) videos.current[name]?.pause()
    }, FADE_MS)
    return () => clearTimeout(timer)
  }, [shown, version])

  if (version === null) return null
  return (
    <div key={version} aria-hidden="true" data-agent-avatar={shown} className="pointer-events-none absolute -top-9 flex -translate-x-1/2 flex-col items-center" style={{ left: `calc(50% - ${inset / 2}px)` }}>
      <div className="relative isolate z-10 size-14 overflow-hidden rounded-full bg-white shadow-[0_0_6px_0_rgba(0,0,0,0.03),0_6px_30px_0_rgba(0,0,0,0.07)]">
        <img src={`/api/avatar/still.webp?v=${version}`} alt="" className="absolute inset-0 size-full object-cover" />
        {CLIPS.map((video) => (
          // The incoming clip fades in over the outgoing one, which stays opaque underneath until the fade ends.
          <video
            key={video}
            ref={(node) => { videos.current[video] = node }}
            src={`/api/avatar/${video}.mp4?v=${version}`}
            muted
            loop
            playsInline
            preload="auto"
            className={`absolute inset-0 size-full object-cover transition-opacity ${shown === video ? "z-10 opacity-100 duration-500" : shown === "still" ? "opacity-0 duration-500" : "opacity-0 delay-500 duration-0"}`}
          />
        ))}
        <span className="absolute inset-0 z-20 rounded-full shadow-[inset_0_0.5px_1px_1px_rgba(0,0,0,0.075)]" />
      </div>
      {name && (
        <div className="-mt-1 flex w-max max-w-80 flex-col items-center overflow-hidden rounded-[18px] bg-[var(--bg-card)] px-2.5 py-1.5 font-ui shadow-[0_2px_8px_0_#11111214,0_2px_16px_0_#1111120a] transition-[opacity,translate] duration-200 starting:translate-y-1.5 starting:opacity-0">
          <span className="max-w-full truncate text-[13px] font-medium leading-[18px] text-[var(--text-primary)]">{name}</span>
          <span className={`block overflow-hidden whitespace-nowrap text-[11px] leading-[13px] transition-[width,height,opacity] duration-200 [interpolate-size:allow-keywords] ${STATUS[clip] ? "h-[13px] w-auto opacity-100" : "h-0 w-0 opacity-0"} ${status.current === STATUS.still ? "text-[#0088ff]" : "text-[var(--text-secondary)]"}`}>{status.current}</span>
        </div>
      )}
    </div>
  )
}
