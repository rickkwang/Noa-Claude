import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import type { ToolBlock } from "../agent/reducer"
import type { ShellStep } from "../agent/toolActivity"
import codeSearchingUrl from "../assets/activity-icons/code-searching.webp"
import codeThinkingUrl from "../assets/activity-icons/code-thinking.webp"
import computerUrl from "../assets/activity-icons/computer.webp"
import deepResearchUrl from "../assets/activity-icons/deep-research.webp"
import historyUrl from "../assets/activity-icons/history.webp"
import imageGenerationUrl from "../assets/activity-icons/image-generation.webp"
import imageScanningUrl from "../assets/activity-icons/image-scanning.webp"
import internalKnowledgeUrl from "../assets/activity-icons/internal-knowledge.webp"
import memoryUrl from "../assets/activity-icons/memory.webp"
import navigateUrl from "../assets/activity-icons/navigate.webp"
import webSearchUrl from "../assets/activity-icons/web-search.webp"

export type SpriteIconName =
  | "code-searching"
  | "code-thinking"
  | "computer"
  | "deep-research"
  | "history"
  | "image-generation"
  | "image-scanning"
  | "internal-knowledge"
  | "memory"
  | "navigate"
  | "reading"
  | "web-search"

export type AnimatedIconName = SpriteIconName | "search" | "edit-files"

const SPRITE_ASSETS: Record<SpriteIconName, string> = {
  "code-searching": codeSearchingUrl,
  "code-thinking": codeThinkingUrl,
  computer: computerUrl,
  "deep-research": deepResearchUrl,
  history: historyUrl,
  "image-generation": imageGenerationUrl,
  "image-scanning": imageScanningUrl,
  "internal-knowledge": internalKnowledgeUrl,
  memory: memoryUrl,
  navigate: navigateUrl,
  reading: memoryUrl,
  "web-search": webSearchUrl,
}

const SPRITE_CLASS: Record<SpriteIconName, string> = {
  "code-searching": "noa-anim-code-searching",
  "code-thinking": "noa-anim-code-thinking",
  computer: "noa-anim-computer",
  "deep-research": "noa-anim-deep-research",
  history: "noa-anim-history",
  "image-generation": "noa-anim-image-generation",
  "image-scanning": "noa-anim-image-scanning",
  "internal-knowledge": "noa-anim-internal-knowledge",
  memory: "noa-anim-memory",
  navigate: "noa-anim-navigate",
  reading: "noa-anim-reading",
  "web-search": "noa-anim-web-search",
}

// 10-frame 3D-spinning magnifying-glass strip ported from Codex.
const LENS_RADII = [3.91, 3.83, 3.71, 3.56, 3.37, 3.11, 2.77, 2.32, 1.65, 0.04]

const decodedCache = new Set<string>()

function isSpriteIcon(name: AnimatedIconName | null | undefined): name is SpriteIconName {
  return name != null && Object.hasOwn(SPRITE_ASSETS, name)
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  )
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    if (!mq) return
    const onChange = () => setReduced(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])
  return reduced
}

/** Maps a tool block (and optional shell file-action step) to its Codex animated icon variant. */
export function toolAnimatedIcon(block: Pick<ToolBlock, "name" | "input" | "status">, step?: ShellStep): AnimatedIconName | null {
  if (block.status === "stopped" && block.name === "Bash") return null
  if (step) {
    if (step.kind === "read") return "reading"
    if (step.kind === "search") return "search"
    return "code-searching"
  }
  const file = typeof block.input.file_path === "string" ? block.input.file_path : ""
  if (block.name === "Bash") return "code-thinking"
  if (block.name === "Grep") return "search"
  if (block.name === "Glob" || block.name === "List") return "code-searching"
  if (block.name === "WebSearch") return "web-search"
  if (block.name === "WebFetch") return "navigate"
  if (block.name === "ViewImage" || /\.(?:avif|gif|jpe?g|png|webp)$/i.test(file)) return "image-scanning"
  if (block.name === "Read" || block.name === "Skill") return "reading"
  if (block.name === "Write" || block.name === "Edit" || block.name === "MultiEdit") return "edit-files"
  if (block.name === "Agent" || block.name === "Task") return null
  if (block.name.startsWith("mcp__noa_session__")) return "history"
  const lower = block.name.toLowerCase()
  if (lower.includes("browser") || lower.includes("computer") || lower.includes("playwright") || lower.includes("cdp")) return "computer"
  if (lower.includes("memory") || lower.includes("remember")) return "memory"
  if (lower.includes("image_gen") || lower.includes("generate_image")) return "image-generation"
  if (lower.includes("research")) return "deep-research"
  if (lower.includes("search")) return "search"
  return "code-thinking"
}

/** Maps a collapsed ActivityGroup summary kind to its animated icon variant. */
export function summaryAnimatedIcon(kind?: "commands" | "edits" | "images" | "reads" | "web" | "tools"): AnimatedIconName {
  switch (kind) {
    case "edits": return "edit-files"
    case "images": return "image-scanning"
    case "commands": return "code-thinking"
    case "reads": return "reading"
    case "web": return "web-search"
    default: return "code-thinking"
  }
}

export function AnimatedToolIcon({
  icon,
  animated,
  active,
  size = 16,
  className = "",
}: {
  icon: ReactNode
  animated?: AnimatedIconName | null
  active: boolean
  size?: number
  className?: string
}) {
  const reducedMotion = useReducedMotion()
  const sprite = isSpriteIcon(animated)
  const spriteUrl = sprite ? SPRITE_ASSETS[animated] : null
  const wantsAnimation = active && animated != null && !reducedMotion

  const [readyUrl, setReadyUrl] = useState<string | null>(() =>
    spriteUrl && decodedCache.has(spriteUrl) ? spriteUrl : null,
  )
  const [finishing, setFinishing] = useState<AnimatedIconName | null>(null)
  const outlineRef = useRef<HTMLSpanElement>(null)
  const spriteRef = useRef<HTMLSpanElement>(null)

  // Preload and decode sprite sheet before swapping so there is never an empty frame.
  useEffect(() => {
    if (!wantsAnimation || !spriteUrl) return
    if (decodedCache.has(spriteUrl)) {
      setReadyUrl(spriteUrl)
      return
    }
    let alive = true
    const img = new Image()
    img.src = spriteUrl
    img.decode().then(
      () => {
        decodedCache.add(spriteUrl)
        if (alive) setReadyUrl(spriteUrl)
      },
      () => {
        // Fallback: allow mask rendering even if decode rejects.
        if (alive) setReadyUrl(spriteUrl)
      },
    )
    return () => { alive = false }
  }, [wantsAnimation, spriteUrl])

  // Track the active animation so we can settle it smoothly when `active` turns false.
  const prevActiveRef = useRef(false)
  const prevAnimRef = useRef<AnimatedIconName | null>(null)
  useLayoutEffect(() => {
    const wasActive = prevActiveRef.current
    const prevAnim = prevAnimRef.current
    prevActiveRef.current = wantsAnimation
    prevAnimRef.current = animated ?? null

    if (wantsAnimation) {
      setFinishing(null)
    } else if (wasActive && prevAnim && (prevAnim === "reading" || prevAnim === "search" || prevAnim === "edit-files") && !reducedMotion) {
      setFinishing(prevAnim)
    } else {
      setFinishing(null)
    }
  }, [wantsAnimation, animated, reducedMotion])

  // Gracefully finish the current cycle for reading / search / edit-files instead of snapping mid-frame.
  useLayoutEffect(() => {
    if (!finishing) return
    const finish = () => setFinishing(null)
    const target = finishing === "reading"
      ? spriteRef.current?.querySelector<HTMLElement>("[data-reading-frames]")
      : outlineRef.current
    const anim = target?.getAnimations?.()[0]
    const effect = anim?.effect
    const currentTime = anim?.currentTime
    if (!target || !anim || !effect || typeof currentTime !== "number" || anim.playState !== "running" || target.ownerDocument.hidden) {
      finish()
      return
    }
    if (finishing === "edit-files") {
      const settle = target.animate({ transform: "none" }, { duration: 150, easing: "ease-out", fill: "forwards" })
      settle.onfinish = finish
      target.ownerDocument.addEventListener("visibilitychange", finish)
      return () => {
        target.ownerDocument.removeEventListener("visibilitychange", finish)
        settle.onfinish = null
        settle.cancel()
      }
    }
    const { delay, duration } = effect.getTiming()
    if (typeof duration !== "number" || duration <= 0) {
      finish()
      return
    }
    const delayNum = typeof delay === "number" ? delay : 0
    const endTime = Math.ceil(currentTime / duration) * duration
    effect.updateTiming({ iterations: Math.max(1, (endTime - delayNum) / duration), fill: "forwards" })
    let pending = true
    const done = () => {
      if (!pending) return
      pending = false
      anim.pause()
      anim.currentTime = endTime
      finish()
    }
    anim.finished.then(done, done)
    const timer = window.setTimeout(done, Math.max(0, endTime - currentTime) + 50)
    return () => {
      window.clearTimeout(timer)
      if (pending) {
        pending = false
        effect.updateTiming({ iterations: Infinity, fill: "none" })
      }
    }
  }, [finishing])

  const activeSprite: SpriteIconName | null =
    (wantsAnimation && sprite && readyUrl === spriteUrl) ? animated
      : finishing === "reading" ? "reading"
        : null

  const activeOutline: "search" | "edit-files" | null =
    (wantsAnimation && !sprite && (animated === "search" || animated === "edit-files")) ? animated
      : (finishing === "search" || finishing === "edit-files") ? finishing
        : null

  const sizeStyle = { "--noa-anim-icon-size": `${size}px` } as CSSProperties

  const renderedOriginal = activeOutline ? (
    <span
      className={`noa-anim-icon ${activeOutline === "search" ? "overflow-hidden" : ""}`}
      dir="ltr"
      aria-hidden="true"
    >
      <span
        ref={outlineRef}
        className={`noa-anim-outline ${activeOutline === "search" ? "noa-anim-search" : "noa-anim-edit-files"}`}
      >
        {icon}
        {activeOutline === "search" && (
          <svg
            width={size * LENS_RADII.length}
            height={size}
            viewBox={`0 0 ${16 * LENS_RADII.length} 16`}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.05"
            strokeLinecap="round"
            className="shrink-0"
          >
            {LENS_RADII.map((r, i) => (
              <path
                key={r}
                transform={`translate(${16 * i + 7} 7) rotate(45)`}
                d={`M4 0A4 ${r} 0 1 0 -4 0A4 ${r} 0 1 0 4 0Z M4 0H8`}
              />
            ))}
          </svg>
        )}
      </span>
    </span>
  ) : icon

  return (
    <span
      data-animated-tool-icon={activeSprite ?? activeOutline ?? "static"}
      className={`noa-anim-icon-slot inline-grid shrink-0 place-items-center align-middle ${className}`}
      style={sizeStyle}
      aria-hidden="true"
    >
      <span
        className={`col-start-1 row-start-1 inline-flex items-center justify-center transition-opacity duration-150 ease-out motion-reduce:transition-none ${activeSprite ? "opacity-0" : "opacity-100"}`}
      >
        {renderedOriginal}
      </span>
      {activeSprite && (
        <span
          ref={spriteRef}
          className={`noa-anim-icon pointer-events-none col-start-1 row-start-1 ${SPRITE_CLASS[activeSprite]}`}
          aria-hidden="true"
        >
          <span className="noa-anim-viewport">
            <span className="noa-anim-rows">
              <span
                data-reading-frames={activeSprite === "reading" ? "" : undefined}
                className="noa-anim-frames noa-anim-strip"
                style={{
                  maskImage: `url("${SPRITE_ASSETS[activeSprite]}")`,
                  WebkitMaskImage: `url("${SPRITE_ASSETS[activeSprite]}")`,
                }}
              />
            </span>
          </span>
        </span>
      )}
    </span>
  )
}
