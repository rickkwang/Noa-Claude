// A sent Personal message lifts off the composer: its fill starts as wide as the composer and shrinks to the
// bubble while the bubble springs into its row with a short squash, and the messages above slide up to make room.
const DURATION_MS = 600
const OVERSHOOT_PX = 3
const SQUISH_X_PX = 18
const SQUISH_Y_PX = 4
const STIFFNESS = 140
const EASE_IN_OUT = "cubic-bezier(.65, 0, .35, 1)"
const MAKE_ROOM: KeyframeAnimationOptions = { duration: DURATION_MS * 190 / 600, easing: "cubic-bezier(.73, .42, .54, 1)" }

// Damped spring from 0 to 100, played over the time it takes to settle and sampled into a CSS linear() easing.
function springEasing(dampingRatio: number): string {
  const omega = Math.sqrt(STIFFNESS)
  const damped = omega * Math.sqrt(1 - dampingRatio * dampingRatio)
  const at = (seconds: number) =>
    100 - 100 * Math.exp(-dampingRatio * omega * seconds) * (Math.cos(damped * seconds) + (dampingRatio * omega / damped) * Math.sin(damped * seconds))
  // Settled once within half a unit of the end and moving slower than 15 units a second, checked every 50ms.
  let settle = 0.05
  while (settle < 20 && !(Math.abs(100 - at(settle)) <= .5 && Math.abs((at(settle) - at(settle - .005)) / .005) <= 15)) settle += .05
  const count = Math.round(DURATION_MS / 10)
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
  animations[0]!.onfinish = () => {
    for (const animation of animations) animation.cancel()
    layer.remove()
    bubble.style.removeProperty("background-color")
    bubble.style.removeProperty("isolation")
  }
  return animations
}

export function animatePersonalSend(bubble: HTMLElement, origin: DOMRect, rows: { element: HTMLElement; offset: number }[]): void {
  for (const { element, offset } of rows) {
    if (offset) element.animate([{ translate: `0px ${offset}px` }, { translate: "0px 0px" }], MAKE_ROOM)
  }
  const target = bubble.getBoundingClientRect()
  if (!target.width || !target.height) return
  const text = bubble.querySelector<HTMLElement>(".noa-output-markdown")
  // Freeze the wrapping so the text does not reflow while the fill changes width.
  bubble.style.width = `${target.width}px`
  if (text) text.style.width = `${text.getBoundingClientRect().width}px`
  widenFill(bubble, text, Math.max(0, origin.width - target.width))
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
  fly.onfinish = () => {
    bubble.style.removeProperty("width")
    bubble.style.removeProperty("transform-origin")
    text?.style.removeProperty("width")
  }
}
