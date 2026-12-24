import { useEffect, useRef, useState, type CSSProperties } from "react"
import { AVATAR_CHANGED, avatarRequest, type AvatarState } from "../api"

export type AvatarClip = "idle" | "working" | "making_something" | "still"

const CLIPS = ["idle", "working", "making_something"] as const
// The second line of the name pill; an idle agent shows the name alone.
const STATUS: Record<AvatarClip, string> = { idle: "", working: "Working", making_something: "Making", still: "Needs approval" }
// A clip stays up at least this long, so quick status flips don't flicker.
const DWELL_MS = 1000

/**
 * The user's imported animated avatar. With `onOpen` it floats over the top of the pane with a name pill and
 * opens the profile; without, it sits beside the name at the top of the profile. Renders nothing until an avatar is imported.
 */
export function AgentAvatar({ clip, name, inset = 0, reduceMotion, visible, onOpen }: { clip: AvatarClip; name?: string; inset?: number; reduceMotion: boolean; visible: boolean; onOpen?: () => void }) {
  const [shown, setShown] = useState(clip)
  const [avatar, setAvatar] = useState<AvatarState>()
  const [darkTheme, setDarkTheme] = useState(() => document.documentElement.dataset.theme === "dark")
  const version = avatar?.version ?? null
  const dark = darkTheme && !!avatar?.dark
  const since = useRef(0)
  // The last status stays in place while its line collapses.
  const status = useRef("")
  if (STATUS[clip]) status.current = STATUS[clip]
  const videos = useRef<Partial<Record<AvatarClip, HTMLVideoElement | null>>>({})
  const target = reduceMotion || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "still" : clip

  useEffect(() => {
    const load = () => void avatarRequest().then(setAvatar).catch(() => {})
    load()
    window.addEventListener(AVATAR_CHANGED, load)
    return () => window.removeEventListener(AVATAR_CHANGED, load)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => setDarkTheme(root.dataset.theme === "dark"))
    setDarkTheme(root.dataset.theme === "dark")
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] })
    return () => observer.disconnect()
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
    if (visible) void videos.current[shown]?.play().catch(() => {})
    // The outgoing clip fades out on its last frame: while two videos play at once, Chromium drops the window
    // to 30fps as if for a video call, and every other animation on screen stutters.
    for (const name of CLIPS) if (!visible || name !== shown) videos.current[name]?.pause()
  }, [shown, version, dark, visible])

  if (version === null) return null
  const Frame = onOpen ? "button" : "div"
  const statusColor = status.current === STATUS.still ? "text-[#0088ff]" : "text-[var(--text-secondary)]"
  const source = (video: string) => `/api/avatar/${video}${dark ? "_dark" : ""}.mp4?v=${version}`
  return (
    <div key={`${version}-${dark}`} data-agent-avatar={shown} className={onOpen
      // The floating one leaves quickly as the profile opens, and comes back once the column is on its way out.
      ? `pointer-events-none absolute -top-9 flex -translate-x-1/2 flex-col items-center ${visible ? "transition-opacity delay-200 duration-300" : "invisible opacity-0 transition-[opacity,visibility] duration-150"}`
      : "min-w-0 flex-1"} style={onOpen && { left: `calc(50% - ${inset / 2}px - var(--noa-avatar-center-offset, 0px))` }}>
      <Frame {...(onOpen && { type: "button" as const, onClick: onOpen, "aria-label": name || "Agent", title: name || "Agent", style: { WebkitAppRegion: "no-drag" } as CSSProperties })} className={onOpen ? "pointer-events-auto flex cursor-pointer flex-col items-center" : "flex items-center gap-related"}>
      <div className={`relative isolate z-10 size-14 shrink-0 overflow-hidden rounded-full ${dark ? "bg-[var(--bg-primary)]" : "bg-white"} ${onOpen ? "shadow-[0_0_6px_0_rgba(0,0,0,0.03),0_6px_30px_0_rgba(0,0,0,0.07)]" : ""}`}>
        {/* The layers composite as one group, so lightening turns only the dark clips' black ground into the page color. */}
        <div className={`absolute inset-0 isolate ${dark ? "bg-black mix-blend-lighten" : ""}`}>
          {/* Without a dark still, the first frame of the dark idle clip stands in. */}
          {dark && !avatar?.darkStill ? <video src={source("idle")} muted playsInline preload="auto" className="absolute inset-0 size-full object-cover" />
            : <img src={`/api/avatar/still${dark ? "_dark" : ""}.webp?v=${version}`} alt="" className="absolute inset-0 size-full object-cover" />}
          {CLIPS.map((video) => (
            // The incoming clip fades in over the outgoing one, which stays opaque underneath until the fade ends.
            <video
              key={video}
              ref={(node) => { videos.current[video] = node }}
              src={source(video)}
              muted
              loop
              playsInline
              preload="auto"
              className={`absolute inset-0 size-full object-cover transition-opacity ${shown === video ? "z-10 opacity-100 duration-500" : shown === "still" ? "opacity-0 duration-500" : "opacity-0 delay-500 duration-0"}`}
            />
          ))}
        </div>
        <span className="absolute inset-0 z-20 rounded-full shadow-[inset_0_0.5px_1px_1px_rgba(0,0,0,0.075)]" />
      </div>
      {onOpen ? name && (
        // On dark themes the card color is too close to the page, so the pill takes a lighter fill.
        <div className={`-mt-1 flex w-max max-w-80 flex-col items-center overflow-hidden rounded-[15px] ${darkTheme ? "bg-[color-mix(in_srgb,var(--bg-primary)_88%,var(--text-primary))]" : "bg-[var(--bg-card)]"} px-3 py-1 font-ui shadow-[0_2px_8px_0_#11111214,0_2px_16px_0_#1111120a] transition-[opacity,translate] duration-200 starting:translate-y-1.5 starting:opacity-0`}>
          <span className="max-w-full truncate text-chat-sm font-medium leading-[18px] text-[var(--text-primary)]">{name}</span>
          <span className={`block overflow-hidden whitespace-nowrap text-micro leading-[13px] transition-[width,height,opacity] duration-200 [interpolate-size:allow-keywords] ${STATUS[clip] ? "h-[13px] w-auto opacity-100" : "h-0 w-0 opacity-0"} ${statusColor}`}>{status.current}</span>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-0">
          <span className="truncate text-body font-medium text-[var(--text-primary)]">{name}</span>
          <span className={`text-caption leading-4 ${STATUS[clip] ? statusColor : "text-[var(--sidebar-text-muted)]"}`}>{STATUS[clip] || "Idle"}</span>
        </div>
      )}
      </Frame>
    </div>
  )
}
