// A sent Personal message lifts off the composer: its fill starts as wide as the composer and shrinks to the
// bubble while the bubble springs into its row with a short squash, and the messages above slide up to make room.
const DURATION_MS = 440
const OVERSHOOT_PX = 2.5
const SQUISH_X_PX = 14
const SQUISH_Y_PX = 3.5
const MAX_WIDEN_PX = 160
const STIFFNESS = 160
const EASE_IN_OUT = "cubic-bezier(.65, 0, .35, 1)"
const MAKE_ROOM: KeyframeAnimationOptions = { duration: 170, easing: "cubic-bezier(.73, .42, .54, 1)" }

const RECEIVE_DURATION_MS = 320
const RECEIVE_OVERSHOOT_PX = 2
const RECEIVE_OFFSET_Y = 10
const RECEIVE_GAP_BASE_MS = 40
const RECEIVE_GAP_PER_CHAR_MS = 0.15
const RECEIVE_GAP_MAX_MS = 60
const RECEIVE_TOTAL_DELAY_CAP_MS = 160
const MORPH_DURATION_MS = 240
const MORPH_EASING = "cubic-bezier(.22, 1, .36, 1)"

const SEND_FLIGHT_MAX_CHARS = 500
const SEND_FLIGHT_MAX_HEIGHT_PX = 220
const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/

export type SendFlightRefusal =
  | "reducedMotion"
  | "noGeometry"
  | "tooLong"
  | "folded"
  | "emojiAlone"
  | "inPieces"
  | "rightToLeft"
  | "cutByTheField"

export function isReducedMotion(): boolean {
  return (
    (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "true")
    || (typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches))
  )
}

// Explicit refusal guards (aligned with Duet's AiboSendBubbleRefusal): when any geometry or content
// condition would make the composer-to-bubble flight look awkward, degrade cleanly to an in-place fade.
export function shouldRefuseSendFlight(input: {
  text: string
  target: { width: number; height: number; top: number }
  origin: { width: number; height: number; top: number }
  folded?: boolean
  emojiOnly?: boolean
  hasImages?: boolean
  reducedMotion?: boolean
}): SendFlightRefusal | null {
  if (input.reducedMotion) return "reducedMotion"
  if (!input.target.width || !input.target.height) return "noGeometry"
  if (!input.origin.width || !input.origin.height || input.origin.top <= input.target.top) return "cutByTheField"
  if (input.emojiOnly) return "emojiAlone"
  if (input.folded) return "folded"
  if (input.hasImages) return "inPieces"
  if (input.text.length > SEND_FLIGHT_MAX_CHARS || input.target.height > SEND_FLIGHT_MAX_HEIGHT_PX) return "tooLong"
  if (RTL_RE.test(input.text)) return "rightToLeft"
  return null
}

// Natural texting cadence for multi-bubble replies: bubble 0 lands immediately, and each
// follow-up bubble waits proportionally to the previous bubble's length so the user reads in rhythm.
export function computeBubbleRevealDelays(charCounts: number[], reducedMotion = false): number[] {
  if (!charCounts.length) return []
  if (reducedMotion) return charCounts.map(() => 0)
  const delays = [0]
  let elapsed = 0
  for (let i = 1; i < charCounts.length; i++) {
    const prevChars = Math.max(0, charCounts[i - 1] ?? 0)
    const gap = Math.round(Math.min(RECEIVE_GAP_MAX_MS, Math.max(RECEIVE_GAP_BASE_MS, RECEIVE_GAP_BASE_MS + prevChars * RECEIVE_GAP_PER_CHAR_MS)))
    elapsed = Math.min(RECEIVE_TOTAL_DELAY_CAP_MS, elapsed + gap)
    delays.push(elapsed)
  }
  return delays
}

// Damped spring from 0 to 100, played over the time it takes to settle and sampled into a CSS linear() easing.
function springEasing(dampingRatio: number, durationMs = DURATION_MS): string {
  const omega = Math.sqrt(STIFFNESS)
  const damped = omega * Math.sqrt(1 - dampingRatio * dampingRatio)
  const at = (seconds: number) =>
    100 - 100 * Math.exp(-dampingRatio * omega * seconds) * (Math.cos(damped * seconds) + (dampingRatio * omega / damped) * Math.sin(damped * seconds))
  // Settled once within half a unit of the end and moving slower than 15 units a second, checked every 50ms.
  let settle = 0.05
  while (settle < 20 && !(Math.abs(100 - at(settle)) <= .5 && Math.abs((at(settle) - at(settle - .005)) / .005) <= 15)) settle += .05
  const count = Math.round(durationMs / 10)
  const points = Array.from({ length: count }, (_, index) => (Math.round(at(settle * index / (count - 1)) * 100) / 1e4).toString())
  return `linear(${points.join(", ")})`
}

// The bubble's fill as a left cap, a middle and a right cap, so it can start wider than the bubble without stretching its corners.
function widenFill(bubble: HTMLElement, text: HTMLElement | null, extra: number): Animation[] {
  const style = getComputedStyle(bubble)
  const { width, height } = bubble.getBoundingClientRect()
  const [topLeft, topRight, bottomRight, bottomLeft] = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(parseFloat) as [number, number, number, number]
  const fit = Math.min(1, width / (topLeft + topRight), width / (bottomLeft + bottomRight), height / (topLeft + bottomLeft), height / (topRight + bottomRight))
  const left = Math.max(topLeft, bottomLeft) * fit
  const right = Math.max(topRight, bottomRight) * fit
  const fill = style.backgroundColor
  const layer = document.createElement("div")
  layer.setAttribute("aria-hidden", "true")
  Object.assign(layer.style, { position: "absolute", inset: "0", zIndex: "-1", pointerEvents: "none" })
  const part = (css: Partial<CSSStyleDeclaration>) => {
    const span = document.createElement("span")
    Object.assign(span.style, { position: "absolute", top: "0", bottom: "0", background: fill }, css)
    layer.append(span)
    return span
  }
  const middleWidth = Math.max(1, width + extra - left - right)
  const leftCap = part({ left: "0", width: `${left + 1}px`, borderRadius: `${topLeft * fit}px 0 0 ${bottomLeft * fit}px` })
  const middle = part({ right: `${right}px`, width: `${middleWidth}px`, transformOrigin: "100%" })
  part({ right: "0", width: `${right + 1}px`, borderRadius: `0 ${topRight * fit}px ${bottomRight * fit}px 0` })
  bubble.style.backgroundColor = "transparent"
  bubble.style.isolation = "isolate"
  bubble.append(layer)
  const options: KeyframeAnimationOptions = { ...MAKE_ROOM, fill: "both" }
  const slide = [{ translate: `${-extra}px 0px` }, { translate: "0px 0px" }]
  const animations = [leftCap.animate(slide, options), middle.animate([{ transform: "scaleX(1)" }, { transform: `scaleX(${(width - left - right) / middleWidth})` }], options)]
  if (text) animations.push(text.animate(slide, options))
  void animations[0]!.finished.catch(() => {}).finally(() => {
    for (const animation of animations) animation.cancel()
    layer.remove()
    bubble.style.removeProperty("background-color")
    bubble.style.removeProperty("isolation")
  })
  return animations
}

export function animatePersonalSend(
  bubble: HTMLElement,
  origin: DOMRect,
  rows: { element: HTMLElement; offset: number }[],
  options: { hasImages?: boolean } = {},
): void {
  for (const { element, offset } of rows) {
    if (offset) element.animate([{ translate: `0px ${offset}px` }, { translate: "0px 0px" }], MAKE_ROOM)
  }
  const target = bubble.getBoundingClientRect()
  const refusal = shouldRefuseSendFlight({
    text: (bubble.textContent ?? "").trim(),
    target,
    origin,
    folded: Boolean(bubble.querySelector("[aria-expanded='false']")),
    emojiOnly: bubble.hasAttribute("data-emoji-only"),
    hasImages: options.hasImages,
    reducedMotion: isReducedMotion(),
  })
  if (refusal) {
    if (refusal !== "reducedMotion" && refusal !== "noGeometry") {
      const fade = bubble.animate(
        [{ opacity: 0, translate: "0px 6px" }, { translate: "0px 0px" }],
        { duration: 180, easing: "ease-out", fill: "both" },
      )
      void fade.finished.catch(() => {}).finally(() => fade.cancel())
    }
    return
  }
  const text = bubble.querySelector<HTMLElement>(".noa-output-markdown")
  const extra = Math.min(MAX_WIDEN_PX, Math.max(0, origin.width - target.width))
  // Freeze the wrapping so the text does not reflow while the fill changes width.
  if (extra >= 4) {
    bubble.style.width = `${target.width}px`
    if (text) text.style.width = `${text.getBoundingClientRect().width}px`
    widenFill(bubble, text, extra)
  }
  const dx = origin.right - target.right
  const dy = Math.min(origin.top, origin.bottom - target.height) - target.top
  const distance = Math.hypot(dx, dy)
  // The damping that makes the spring pass its rest point by OVERSHOOT_PX over this distance.
  const overshoot = distance ? Math.min(OVERSHOOT_PX / distance, .99) : 0
  const decay = -Math.log(overshoot)
  const dampingRatio = overshoot ? decay / Math.hypot(Math.PI, decay) : .99
  const size = Math.min(1, Math.max(target.width, target.height) / 360)
  const squishX = Math.max(.5, 1 - SQUISH_X_PX * size / target.width)
  const squishY = Math.max(.5, 1 - SQUISH_Y_PX * size / target.height)
  bubble.style.transformOrigin = "100% 100%"
  const fly = bubble.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }], { duration: DURATION_MS, easing: springEasing(dampingRatio) })
  bubble.animate([
    { transform: "scale(1)", offset: 0, easing: EASE_IN_OUT },
    { transform: `scale(${squishX}, ${squishY})`, offset: 1 / 3, easing: "cubic-bezier(.19, 0, .48, 1)" },
    { transform: "scale(1)", offset: .9, easing: EASE_IN_OUT },
    { transform: "scale(1)", offset: 1 },
  ], { duration: DURATION_MS })
  void fly.finished.catch(() => {}).finally(() => {
    bubble.style.removeProperty("width")
    bubble.style.removeProperty("transform-origin")
    text?.style.removeProperty("width")
  })
}

// The typing bubble becomes the reply: the reply's fill starts clipped to the typing bubble where it sat and opens to
// its own size, moving with the rows above, while its text fades in.
function morphFromTyping(bubble: HTMLElement, rect: DOMRect, origin: DOMRect, shift: number): void {
  const radius = getComputedStyle(bubble).borderTopLeftRadius
  const right = Math.max(0, rect.width - origin.width)
  const bottom = Math.max(0, rect.height - origin.height)
  const dy = origin.top - rect.top
  const options: KeyframeAnimationOptions = { duration: MORPH_DURATION_MS, easing: MORPH_EASING, fill: "both" }
  // A reply shorter than the typing bubble is a word or two on one line, so it can narrow from that width without rewrapping.
  const narrower = origin.width - rect.width >= 1
  bubble.style.willChange = "clip-path, transform"
  const animations = [
    narrower
      ? bubble.animate([{ width: `${origin.width}px`, overflow: "clip" }, { width: `${rect.width}px`, overflow: "clip" }], options)
      : bubble.animate([{ clipPath: `inset(0px ${right}px ${bottom}px 0px round ${radius})` }, { clipPath: `inset(0px 0px 0px 0px round ${radius})` }], options),
    ...[...bubble.children].map((child) => child.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Math.round(MORPH_DURATION_MS * 0.75), easing: "ease-out", fill: "both" })),
  ]
  // The rows above slide by the scroll shift; the bubble starts where the typing bubble was painted and travels with them.
  if (Math.abs(dy) >= 1) animations.push(bubble.animate([{ translate: `0px ${dy}px` }, { translate: "0px 0px" }], { ...(shift ? MAKE_ROOM : options), fill: "both" }))
  void animations[0]!.finished.catch(() => {}).finally(() => {
    for (const animation of animations) animation.cancel()
    bubble.style.removeProperty("will-change")
  })
}

// The reply takes the typing bubble's place when it starts at the same left edge, within the scroll shift of where it was.
export function landsOnTyping(rect: DOMRect, origin: DOMRect, shift: number): boolean {
  return rect.height > 0 && Math.abs(origin.left - rect.left) <= 12 && Math.abs(origin.top - rect.top - shift) <= 24
}

// A received Personal reply grows out of the typing bubble when it lands where that bubble was; otherwise it springs in
// from the bottom-left. Either way the rows above slide up to make room.
export function animatePersonalReceive(
  bubbles: HTMLElement[],
  rows: { element: HTMLElement; offset: number }[],
  options: { origin?: DOMRect; sources?: HTMLElement[] } = {},
): void {
  for (const { element, offset } of rows) {
    if (offset) element.animate([{ translate: `0px ${offset}px` }, { translate: "0px 0px" }], MAKE_ROOM)
  }
  if (!bubbles.length) return
  const firstRect = bubbles[0]!.getBoundingClientRect()
  const { origin } = options
  const shift = rows.find((row) => row.offset)?.offset ?? 0
  const firstBubble = bubbles[0]!
  const canMorphFirst = !firstBubble.hasAttribute("data-emoji-only")
  const morph = canMorphFirst && !!origin && landsOnTyping(firstRect, origin, shift)
  if (morph) morphFromTyping(firstBubble, firstRect, origin, shift)
  const workingDelta = origin && firstRect.height
    ? origin.top - firstRect.top
    : undefined
  const baseOffsetY = workingDelta !== undefined && Math.abs(workingDelta) <= 48
    ? Math.max(4, Math.min(20, workingDelta))
    : RECEIVE_OFFSET_Y
  const overshoot = Math.min(RECEIVE_OVERSHOOT_PX / Math.max(baseOffsetY, 6), .99)
  const decay = -Math.log(overshoot)
  const dampingRatio = decay / Math.hypot(Math.PI, decay)
  const easing = springEasing(dampingRatio, RECEIVE_DURATION_MS)
  const delays = computeBubbleRevealDelays(bubbles.map((bubble) => (bubble.textContent ?? "").trim().length), isReducedMotion())
  let lastDelay = 0
  bubbles.forEach((bubble, index) => {
    if (morph && index === 0) return
    const rect = index === 0 ? firstRect : bubble.getBoundingClientRect()
    // Short pills take the full pop; tall replies stay crisp by scaling subtly.
    const tall = Math.min(1, Math.max(0, (rect.height - 56) / 220))
    const scale = 0.92 + tall * 0.065
    const offsetY = index === 0 ? baseOffsetY : Math.round(RECEIVE_OFFSET_Y * (1 - tall * 0.25))
    const delay = delays[index] ?? 0
    lastDelay = delay
    bubble.style.transformOrigin = "0% 100%"
    const pop = bubble.animate(
      [
        { translate: `0px ${offsetY}px`, transform: `scale(${scale.toFixed(3)})` },
        { translate: "0px 0px", transform: "scale(1)" },
      ],
      { duration: RECEIVE_DURATION_MS, delay, easing, fill: "both" },
    )
    const fade = bubble.animate(
      [{ opacity: 0 }, { opacity: 1 }],
      { duration: Math.round(RECEIVE_DURATION_MS * 0.38), delay, easing: "ease-out", fill: "both" },
    )
    void pop.finished.catch(() => {}).finally(() => {
      pop.cancel()
      fade.cancel()
      bubble.style.removeProperty("transform-origin")
    })
  })
  for (const source of options.sources ?? []) {
    const fade = source.animate(
      [{ opacity: 0, translate: "0px 4px" }, { opacity: 1, translate: "0px 0px" }],
      { duration: 180, delay: lastDelay + 60, easing: "ease-out", fill: "both" },
    )
    void fade.finished.catch(() => {}).finally(() => fade.cancel())
  }
}
