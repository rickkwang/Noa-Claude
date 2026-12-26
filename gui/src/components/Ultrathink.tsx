import { Children, cloneElement, Fragment, isValidElement, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"

// The turn runs at xhigh, or at the model's next level down if it has no xhigh; a chosen max stays.
export function ultrathinkNotice(effort: string | undefined, levels: string[]): string {
  const level = effort === "max" ? effort : levels.filter((level) => level !== "max").at(-1) ?? "xhigh"
  return `Effort set to ${level} for this turn`
}

// The same rule as the CLI (`src/utils/thinking.ts`), which raises the effort when a prompt matches.
export function hasUltrathink(text: string): boolean {
  return /\bultrathink\b/i.test(text)
}

function paintWord(text: string, className: string): ReactNode {
  if (!hasUltrathink(text)) return text
  // Splitting on a captured group puts the matches at the odd places.
  return text.split(/\b(ultrathink)\b/gi).map((part, index) => index % 2 ? <span key={index} className={className}>{part}</span> : part)
}

// Colours the word in a sent message, inside emphasis and inline code too.
export function rainbowNodes(nodes: ReactNode): ReactNode {
  return Children.map(nodes, (node) => {
    if (typeof node === "string") return paintWord(node, "noa-ultrathink")
    if (isValidElement<{ children?: ReactNode }>(node) && (typeof node.type === "string" || node.type === Fragment) && node.props.children !== undefined) {
      return cloneElement(node, undefined, rainbowNodes(node.props.children))
    }
    return node
  })
}

/**
 * A textarea cannot colour single words, so while the draft has one this draws the whole text over it and the caller
 * hides the textarea's own (`-webkit-text-fill-color: transparent`). The caret and selection stay the textarea's.
 */
export function UltrathinkText({ textareaRef, value, className }: { textareaRef: RefObject<HTMLTextAreaElement | null>; value: string; className: string }) {
  const ref = useRef<HTMLDivElement>(null)
  // Text an input method is still composing, which loses its underline along with the textarea's text.
  const [composed, setComposed] = useState<{ start: number; end: number }>()

  const sync = () => {
    const textarea = textareaRef.current
    const overlay = ref.current
    if (!textarea || !overlay) return
    overlay.style.width = `${textarea.clientWidth}px`
    overlay.scrollTop = textarea.scrollTop
  }
  useLayoutEffect(sync, [value])

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    let start = 0
    const onStart = () => { start = textarea.selectionStart }
    const onUpdate = (event: CompositionEvent) => setComposed({ start, end: start + event.data.length })
    const onEnd = () => setComposed(undefined)
    const observer = new ResizeObserver(sync)
    observer.observe(textarea)
    textarea.addEventListener("scroll", sync)
    textarea.addEventListener("compositionstart", onStart)
    textarea.addEventListener("compositionupdate", onUpdate)
    textarea.addEventListener("compositionend", onEnd)
    return () => {
      observer.disconnect()
      textarea.removeEventListener("scroll", sync)
      textarea.removeEventListener("compositionstart", onStart)
      textarea.removeEventListener("compositionupdate", onUpdate)
      textarea.removeEventListener("compositionend", onEnd)
    }
  }, [textareaRef])

  const paint = (text: string) => paintWord(text, "noa-ultrathink noa-ultrathink-sweep")
  return (
    <div ref={ref} aria-hidden="true" className={`noa-composer-overlay noa-scroll-fade pointer-events-none absolute left-0 top-0 h-full overflow-hidden whitespace-pre-wrap break-words ${className}`}>
      {composed
        ? <>{paint(value.slice(0, composed.start))}<span className="underline underline-offset-2">{value.slice(composed.start, composed.end)}</span>{paint(value.slice(composed.end))}</>
        : paint(value)}
      {/* A last empty line has no height of its own here, but the textarea scrolls to it. */}
      {"\u200b"}
    </div>
  )
}
