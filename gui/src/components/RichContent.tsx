import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { useVisual } from "./NativeVisual"
import katex from "katex"
import "katex/dist/katex.min.css"
import { ArrowUpRight, Check, ChevronDown, Copy, Expand, X } from "../lib/icons"

export async function copyContent(element: HTMLElement | null, fallback: string) {
  if (!element) return navigator.clipboard.writeText(fallback)
  const clone = element.cloneNode(true) as HTMLElement
  clone.querySelectorAll("[data-copy-exclude], iframe, [aria-hidden=true]").forEach(node => node.remove())
  clone.querySelectorAll("button").forEach(button => button.replaceWith(...button.childNodes))
  clone.querySelectorAll("audio, video").forEach(node => node.replaceWith(document.createTextNode(node.getAttribute("aria-label") ?? "Media")))
  const html = clone.innerHTML
  clone.style.position = "fixed"
  clone.style.left = "-100000px"
  clone.style.width = `${element.getBoundingClientRect().width}px`
  clone.setAttribute("aria-hidden", "true")
  document.body.append(clone)
  const text = clone.innerText.trim() || fallback
  clone.remove()
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    await navigator.clipboard.write([new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([html], { type: "text/html" }),
    })])
  } else await navigator.clipboard.writeText(text)
}

export function PreviewDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={event => { event.preventDefault(); onClose() }} onClick={event => { if (event.target === event.currentTarget) onClose() }} className="noa-content-preview m-auto h-[min(85vh,900px)] w-[min(90vw,1200px)] max-w-none rounded-2xl border border-[var(--border-default)] bg-[var(--bg-card)] p-0 text-[var(--text-primary)] backdrop:bg-black/40">
    <div className="flex h-12 items-center justify-between border-b border-[var(--divider-subtle)] px-4"><span>{title}</span><button type="button" aria-label="Close preview" onClick={onClose} className="-me-2 flex size-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)] active:bg-[var(--fill-active)]"><X size="md" /></button></div>
    <div className="h-[calc(100%_-_3rem)] overflow-auto p-5">{children}</div>
  </dialog>
}

const KATEX_CACHE_MAX = 400
const katexCache = new Map<string, string>()

function renderKatexCached(text: string, display: boolean, pending: boolean): string {
  const key = `${display ? "1" : "0"}${pending ? "1" : "0"}\0${text}`
  const cached = katexCache.get(key)
  if (cached !== undefined) {
    katexCache.delete(key)
    katexCache.set(key, cached)
    return cached
  }
  let html: string
  try { html = katex.renderToString(text, { displayMode: display, throwOnError: pending, trust: false, maxExpand: 1000, maxSize: 20 }) }
  catch { html = "" }
  if (katexCache.size >= KATEX_CACHE_MAX) {
    const oldest = katexCache.keys().next().value
    if (oldest !== undefined) katexCache.delete(oldest)
  }
  katexCache.set(key, html)
  return html
}

export const MathText = memo(function MathText({ text, display, pending = false }: { text: string; display: boolean; pending?: boolean }) {
  const html = useMemo(() => renderKatexCached(text, display, pending), [text, display, pending])
  const markup = useMemo(() => ({ __html: html }), [html])
  const Tag = display ? "div" : "span"
  return <Tag className={display ? "my-4 overflow-x-auto" : undefined} dangerouslySetInnerHTML={markup} />
})

const darkThemeListeners = new Set<() => void>()
let darkThemeObserver: MutationObserver | undefined

function subscribeDarkTheme(listener: () => void) {
  darkThemeListeners.add(listener)
  if (!darkThemeObserver && typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    darkThemeObserver = new MutationObserver(() => {
      for (const fn of darkThemeListeners) fn()
    })
    darkThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
  }
  return () => {
    darkThemeListeners.delete(listener)
    if (darkThemeListeners.size === 0 && darkThemeObserver) {
      darkThemeObserver.disconnect()
      darkThemeObserver = undefined
    }
  }
}

function getDarkThemeSnapshot() {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "dark"
}

function useDarkTheme() {
  return useSyncExternalStore(subscribeDarkTheme, getDarkThemeSnapshot, () => false)
}

export function Diagram({ code }: { code: string }) {
  const id = useId().replace(/:/g, "")
  const dark = useDarkTheme()
  const [svg, setSvg] = useState("")
  const svgMarkup = useMemo(() => ({ __html: svg }), [svg])
  const [error, setError] = useState<string>()
  const [source, setSource] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  useEffect(() => {
    let cancelled = false
    setSvg("")
    setError(undefined)
    import("mermaid").then(async ({ default: mermaid }) => {
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: dark ? "dark" : "neutral" })
      const result = await mermaid.render(`noa-diagram-${id}`, code)
      if (!cancelled) setSvg(result.svg)
    }).catch(error => { if (!cancelled) setError(String(error.message ?? error)) })
    return () => { cancelled = true }
  }, [code, id, dark])
  return <div className="not-prose my-4 overflow-hidden rounded-xl border border-[var(--border-default)]">
    <div data-copy-exclude className="flex flex-wrap items-center gap-stack border-b border-[var(--divider-subtle)] px-4 py-2 text-caption"><span className="flex-1">Mermaid</span><button type="button" onClick={async () => { try { await navigator.clipboard.writeText(code); setCopyError(false); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { setCopyError(true) } }}>{copied ? "Copied" : "Copy source"}</button><button type="button" disabled={!svg} onClick={() => { const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })); const link = document.createElement("a"); link.href = url; link.download = "diagram.svg"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000) }}>Save SVG</button><button type="button" onClick={() => setSource(value => !value)}>{source ? "Diagram" : "Source"}</button><button type="button" disabled={!svg} onClick={() => setExpanded(true)}>Expand diagram</button></div>
    {copyError && <p role="status" className="px-4 text-caption">Could not copy diagram source.</p>}
    {source || error ? <><pre className="noa-selectable overflow-auto p-4 text-[length:var(--code-font-size)]">{code}</pre>{error && <p role="status" className="px-4 pb-3 text-caption text-[var(--text-secondary)]">Diagram unavailable: {error}</p>}</> : svg ? <div className="noa-diagram overflow-auto p-4" dangerouslySetInnerHTML={svgMarkup} /> : <p role="status" className="p-4 text-caption">Rendering diagram…</p>}
    {expanded && <PreviewDialog title="Diagram preview" onClose={() => setExpanded(false)}><div className="noa-diagram" dangerouslySetInnerHTML={svgMarkup} /></PreviewDialog>}
  </div>
}

// Data-series colors, light then dark; the frame adds them as --series-1 to --series-8.
const WIDGET_SERIES = {
  light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#0ca30c", "#9085e9", "#e66767"],
}

// Last measured height of each finished visual at a frame width (bounded LRU), so a remounted frame starts at its size.
const MAX_WIDGET_HEIGHTS = 200
const widgetHeights = new Map<string, number>()
function rememberWidgetHeight(key: string, height: number) {
  widgetHeights.delete(key)
  widgetHeights.set(key, height)
  if (widgetHeights.size > MAX_WIDGET_HEIGHTS) {
    const oldest = widgetHeights.keys().next().value
    if (oldest !== undefined) widgetHeights.delete(oldest)
  }
}

// Sandboxed HTML/SVG that follows the app theme and grows with its content; while `done` is false it re-renders
// each longer prefix without running scripts. The frame loads a file, not srcdoc: srcdoc inherits the app's CSP,
// which blocks inline scripts.
// With `fill` the frame takes its container's height and scrolls, for whole pages previewed in a dialog.
export function WidgetFrame({ code, done, title, fill = false }: { code: string; done: boolean; title: string; fill?: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [loaded, setLoaded] = useState(false)
  const [height, setHeight] = useState(0)
  // Read before paint: the cached height depends on the width the frame lays out at.
  useLayoutEffect(() => {
    const cached = widgetHeights.get(`${ref.current?.offsetWidth}:${code}`)
    if (cached !== undefined) setHeight(cached)
  }, [])
  const dark = useDarkTheme()
  const latestRef = useRef({ code, done, fill })
  latestRef.current = { code, done, fill }
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== ref.current?.contentWindow) return
      // The frame cannot open windows itself; a link opens only while the user's click is still active, so a script
      // cannot open pages on its own.
      const url = event.data?.noaWidgetOpen
      if (typeof url === "string" && /^https?:\/\//i.test(url) && navigator.userActivation?.isActive) window.open(url, "_blank", "noopener,noreferrer")
      // Replayed on the frame so the transcript sees the user's wheel, as it would outside the frame.
      if (Number.isFinite(event.data?.noaWidgetWheel)) ref.current?.dispatchEvent(new WheelEvent("wheel", { deltaY: event.data.noaWidgetWheel, bubbles: true }))
      if (typeof event.data?.noaWidgetHeight !== "number") return
      setHeight(event.data.noaWidgetHeight)
      const { code: latestCode, done: latestDone, fill: latestFill } = latestRef.current
      if (latestDone && !latestFill) rememberWidgetHeight(`${ref.current.offsetWidth}:${latestCode}`, event.data.noaWidgetHeight)
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [])
  useEffect(() => {
    if (!loaded) return
    const style = getComputedStyle(document.body)
    const token = (name: string) => style.getPropertyValue(name).trim()
    const vars: Record<string, string> = {
      "--text-primary": token("--text-primary"),
      "--text-secondary": token("--text-secondary"),
      "--text-muted": token("--text-tertiary"),
      "--text-accent": token("--accent-color"),
      "--surface-1": token("--bg-secondary"),
      "--surface-2": token("--bg-card"),
      "--bg-neutral": token("--fill-hover"),
      "--border": token("--border-default"),
      "--border-strong": token("--border-strong"),
      "--font-sans": style.fontFamily,
      // Chat text size, which the user can scale.
      "--font-size": token("--text-body"),
    }
    WIDGET_SERIES[dark ? "dark" : "light"].forEach((color, i) => { vars[`--series-${i + 1}`] = color })
    ref.current?.contentWindow?.postMessage({ vars, scheme: getComputedStyle(document.documentElement).colorScheme }, "*")
  }, [loaded, dark])
  useEffect(() => {
    if (loaded) ref.current?.contentWindow?.postMessage({ code, done }, "*")
  }, [loaded, code, done])
  return <iframe ref={ref} title={title} sandbox="allow-scripts" src={fill ? "/widget.html?fill" : "/widget.html"} onLoad={() => setLoaded(true)} style={fill ? undefined : { height }} className={`block w-full border-0 ${fill ? "h-full" : done ? "" : "transition-[height] duration-200 ease-out motion-reduce:transition-none"}`} />
}

const WIDGET_BUTTON = "flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--sidebar-text-muted)] transition-colors hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)] active:bg-[var(--fill-active)]"

// A visual the agent drew with ShowWidget; it streams in as the call's arguments arrive.
export function Widget({ callId, title, code, done }: { callId: string; title: string; code: string; done: boolean }) {
  const [source, setSource] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const name = title || "Visual"
  const visual = useVisual(callId, code, done)
  return <div data-widget="" className="group/widget @container not-prose my-2 w-full">
    <div className="overflow-hidden rounded-2xl border border-[var(--border-default)]">
      <div data-copy-exclude className="flex items-center justify-between gap-2 px-3 pt-2.5 @[360px]:px-4">
        <span title={title} className={`min-w-0 truncate text-caption text-[var(--sidebar-text-muted)] ${done ? "" : "noa-shimmer"}`}>{done ? name : "Making a visual"}</span>
        {done && <div className="-me-1 flex shrink-0 items-center gap-0.5">
          <button type="button" aria-label="Expand visual" title="Expand visual" onClick={() => setExpanded(true)} className={WIDGET_BUTTON}><Expand size="sm" /></button>
          <button type="button" aria-label="Source" title="Source" aria-expanded={source} onClick={() => setSource(value => !value)} className={WIDGET_BUTTON}><ChevronDown size="sm" className={`transition-transform ${source ? "rotate-180" : ""}`} /></button>
        </div>}
      </div>
      <div className="px-3 pb-3 pt-2 @[360px]:px-4 @[360px]:pb-4">
        {visual ?? <WidgetFrame code={code} done={done} title={name} />}
        {source && <pre className="noa-selectable mt-3 max-h-80 overflow-auto rounded-lg bg-[var(--bg-secondary)] p-3 text-[length:var(--code-font-size)]">{code}</pre>}
      </div>
    </div>
    {expanded && <PreviewDialog title={name} onClose={() => setExpanded(false)}>{visual ?? <WidgetFrame code={code} done title={name} />}</PreviewDialog>}
  </div>
}

export function MarkdownTable({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  // Expand only when the table scrolls sideways; a table that fits needs no preview.
  useEffect(() => {
    const scroller = ref.current
    if (!scroller) return
    const measure = () => setOverflowing(scroller.scrollWidth > scroller.clientWidth + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild)
    return () => observer.disconnect()
  }, [])
  return <div className="noa-markdown-table group relative">
    <div data-copy-exclude className="absolute end-0 top-0 z-10 flex gap-related rounded-md bg-[var(--surface-page)] px-1 py-1 text-caption text-[var(--text-secondary)] opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
      <button type="button" aria-label="Copy table" onClick={async () => {
        try {
          const table = ref.current?.querySelector("table")
          const text = table ? Array.from(table.rows, row => Array.from(row.cells, cell => cell.textContent ?? "").join("\t")).join("\n") : ""
          if (table && typeof ClipboardItem !== "undefined" && navigator.clipboard.write) await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([table.outerHTML], { type: "text/html" }) })])
          else await navigator.clipboard.writeText(text)
          setError(false); setCopied(true); setTimeout(() => setCopied(false), 2000)
        } catch { setError(true) }
      }}>{copied ? <Check size="sm" /> : <Copy size="sm" />}</button>
      {overflowing && <button type="button" aria-label="Expand table" title="Expand table" onClick={() => setExpanded(true)} className="flex size-6 items-center justify-center rounded-md hover:text-[var(--text-primary)]"><ArrowUpRight size="sm" /></button>}
    </div>
    {error && <span role="status" className="text-caption">Could not copy table.</span>}
    <div ref={ref} className="overflow-x-auto" role="region" aria-label="Table" tabIndex={0} onKeyDown={event => {
      if ((event.key !== "ArrowLeft" && event.key !== "ArrowRight") || event.metaKey || event.ctrlKey || event.shiftKey) return
      event.preventDefault()
      event.currentTarget.scrollBy({ left: (event.key === "ArrowLeft" ? -1 : 1) * (event.altKey ? event.currentTarget.clientWidth : 40) })
    }}>{children}</div>
    {expanded && <PreviewDialog title="Table preview" onClose={() => setExpanded(false)}><div className="noa-output-markdown overflow-auto">{children}</div></PreviewDialog>}
  </div>
}
