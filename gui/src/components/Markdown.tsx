import { Children, Fragment, cloneElement, isValidElement, createContext, memo, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type AnimationEvent, type ReactNode } from "react"
import { type Token, type Tokens } from "marked"
import { MAX_INLINE_LINE, containsDef, parseBlocks, parseInline, parseStreaming, type MarkdownPrefix } from "./markdownGrammar"
import { rainbowNodes } from "./Ultrathink"
import { Diagram, MarkdownTable, MathText, PreviewDialog, WidgetFrame } from "./RichContent"
import { codeLanguageName, resolveHighlightLanguage } from "../lib/codeLanguages"
import { Lightbox, type LightboxItem } from "./Lightbox"
import hljs from "highlight.js/lib/common"
import { Check, Code, Copy, TextOverflow, TextWrap } from "../lib/icons"
import { localWebUrl, openBrowser } from "../lib/browserTabs"
import { splitSensitiveText, type SecretKind } from "../lib/keyMasking"

// Parse the existing Markdown grammar as a tree; render React children, never raw HTML.
export const OutputContext = createContext<{ cwd?: string; onOpenFile?: (path: string, line?: number, endLine?: number) => void; onOpenImages?: (items: LightboxItem[], index: number) => void; threadTitle?: (id: string) => string | undefined; threadTitles?: Record<string, string>; onOpenThread?: (id: string) => void }>({})
const MAX_HIGHLIGHT_SIZE = 65_536
const MAX_HIGHLIGHT_LINE = 1_024

function normalizePath(path: string): string {
  const parts: string[] = []
  for (const part of path.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `/${parts.join("/")}`
}

export function localReference(href: string, cwd?: string): { path: string; line?: number; endLine?: number } | undefined {
  if (!cwd || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) return
  const base = cwd.replace(/\/$/, "")
  const match = href.match(/^(.*?)(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?)$/)
  const target = match?.[1] ?? href
  let path: string
  try { path = decodeURIComponent(target) } catch { return }
  const absolute = path.startsWith("/")
  const resolved = normalizePath(absolute ? path : `${base}/${path}`)
  if (!resolved.startsWith(base + "/") || (absolute && path !== resolved)) return
  return { path: resolved.slice(base.length + 1), line: match ? positiveLine(match[2] ?? match[3]) : undefined, ...(match?.[4] ? { endLine: positiveLine(match[4]) } : {}) }
}

// Thread references in the project chat, written by linkThreads.
const THREAD_HREF = "noa-thread:"
const SEGMENT = /(```[\s\S]*?(?:```|$)|`[^`\n]+`|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+)/
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// Turns the threads a project chat reply names into links that open them: exact titles, and the session ids a
// model sometimes prints instead. Code blocks and existing links are left alone; a code span naming a thread is linked.
export function linkThreads(text: string, titles: Record<string, string>): string {
  const entries = Object.entries(titles).filter(([, title]) => title.trim().length >= 4)
  if (!entries.length) return text
  const byTitle = new Map(entries.map(([id, title]) => [title, id]))
  const link = (id: string) => `[${titles[id]!.replace(/[[\]]/g, "")}](${THREAD_HREF}${id})`
  // A name inside a longer word ("ping" in "mapping") is not a reference to the thread.
  const names = new RegExp(`(?<![\\w-])(?:${[...entries.map(([id]) => id), ...entries.map(([, title]) => title).sort((a, b) => b.length - a.length)].map(escapeRegExp).join("|")})(?![\\w-])`, "g")
  return text.split(SEGMENT).map((part, index) => {
    if (index % 2 === 1) {
      const code = part.match(/^`([^`]+)`$/)?.[1]
      const id = code && (titles[code] ? code : byTitle.get(code))
      return id ? link(id) : part
    }
    // An id on a line that also names its thread stays as written; alone, it reads as the title.
    return part.split("\n").map((line) => line.replace(names, (match) => titles[match] ? (line.includes(titles[match]!) ? match : link(match)) : link(byTitle.get(match)!))).join("\n")
  }).join("")
}

function OutputLink({ href, children }: { href: string; children: ReactNode }) {
  const { cwd, onOpenFile, onOpenThread } = useContext(OutputContext)
  if (href.startsWith(THREAD_HREF) && onOpenThread) return <button type="button" className="inline cursor-pointer text-[var(--accent-color)] underline underline-offset-2" onClick={() => onOpenThread(href.slice(THREAD_HREF.length))}>{children}</button>
  const local = localReference(href, cwd)
  if (local && /\.(?:mp3|wav|m4a|aac|ogg|opus|flac|mp4|m4v|mov|webm)$/i.test(local.path)) return <OutputImage href={href} alt={typeof children === "string" ? children : local.path} />
  if (local) return <button type="button" className="inline cursor-pointer text-[var(--accent-color)] underline underline-offset-2" title={href} onClick={() => onOpenFile?.(local.path, local.line, local.endLine)}>{children}</button>
  if (/^https?:\/\//i.test(href)) return <a href={href} target="_blank" rel="noreferrer" onClick={event => {
    if (cwd && window.noaDesktop?.preview && localWebUrl(href) && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); openBrowser(cwd, href) }
  }}>{children}</a>
  return <span title={href}>{children}</span>
}

function OutputImage({ href, alt }: { href: string; alt: string }) {
  const { cwd, onOpenImages } = useContext(OutputContext)
  const local = localReference(href, cwd)
  const remote = /^https?:\/\//i.test(href)
  const mediaType = /(?:\.(?:mp3|wav|m4a|aac|ogg|opus|flac)$|^data:audio\/)/i.test(local?.path ?? href) ? "audio"
    : /(?:\.(?:mp4|m4v|mov|webm)$|^data:video\/)/i.test(local?.path ?? href) ? "video" : "image"
  const dataImage = /^data:(?:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)|audio\/[\w.+-]+|video\/[\w.+-]+);base64,/i.test(href)
  const [src, setSrc] = useState<string | undefined>(dataImage ? href : undefined)
  const [error, setError] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    setError(false)
    setSrc(dataImage ? href : undefined)
    if (remote || dataImage) return
    if (!local) { setError(true); return }
    if (mediaType !== "image") { setSrc(`/api/media?${new URLSearchParams({ cwd: cwd!, path: local.path })}`); return }
    const controller = new AbortController()
    fetch(`/api/file?${new URLSearchParams({ cwd: cwd!, path: local.path })}`, { signal: controller.signal })
      .then(async response => {
        const body = await response.json()
        if (!response.ok || body.kind !== "image") throw new Error("Image unavailable")
        setSrc(body.dataUrl)
      }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [href, cwd])
  if (remote) return <span className="text-[var(--sidebar-text-muted)]">Remote image blocked: <OutputLink href={href}>{alt || "Open image"}</OutputLink></span>
  if (error) return <span className="text-[var(--sidebar-text-muted)]">{alt || mediaType} — {mediaType} unavailable</span>
  if (mediaType !== "image" && src) {
    const Player = mediaType
    return <span className="not-prose my-3 inline-flex max-w-full flex-col gap-related"><Player src={src} controls preload="metadata" aria-label={alt || mediaType} onError={() => setError(true)} className="max-h-[480px] max-w-full rounded-lg" /><a href={src + (src.startsWith("/api/media?") ? "&download=1" : "")} download className="self-start text-caption text-[var(--accent-color)]">Save copy</a></span>
  }
  return <>{src ? <button type="button" className="my-3 inline-block max-w-full cursor-zoom-in align-top" aria-label={`Open ${alt || "image"}`} onClick={() => onOpenImages ? onOpenImages([{ src, alt }], 0) : setOpen(true)}><img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setError(true)} className="max-h-[420px] max-w-full rounded-lg border border-[var(--border-default)] object-contain" /></button> : <span className="text-[var(--sidebar-text-muted)]">Loading image…</span>}{open && src && <Lightbox items={[{ src, alt }]} index={0} onIndex={() => {}} onClose={() => setOpen(false)} />}</>
}

function positiveLine(value: string | undefined): number | undefined {
  const number = typeof value === "string" ? Number.parseInt(value, 10) : NaN
  return Number.isInteger(number) && number > 0 ? number : undefined
}

function lineTarget(path: string, start: number | undefined, end: number | undefined): string {
  return path + (start ? `#L${start}${end && end >= start ? `-L${end}` : ""}` : "")
}

function FileCitation({ attributes }: { attributes: Record<string, string> }) {
  const path = attributes.path ?? ""
  if (!path) return null
  const line = positiveLine(attributes.lineRangeStart ?? attributes.line_range_start)
  const end = positiveLine(attributes.lineRangeEnd ?? attributes.line_range_end)
  return <OutputLink href={lineTarget(path, line, end)}>{attributes.label?.trim() || attributes.title?.trim() || path.split("/").pop() || "Source"}</OutputLink>
}

function ReviewComment({ attributes }: { attributes: Record<string, string> }) {
  const { title, body, file, priority } = attributes
  const start = positiveLine(attributes.start), end = positiveLine(attributes.end)
  if (!title || !body || !file) return <span>{"::code-comment"}</span>
  return <section className="not-prose my-3 rounded-xl border border-[var(--border-default)] p-inset-card" aria-label="Code review comment">
    <div className="flex items-start gap-related font-medium">{priority && <span className="text-caption">P{priority}</span>}<span>{title}</span></div>
    <Markdown text={body} />
    <div className="mt-2 text-caption"><OutputLink href={lineTarget(file, start, end)}>{file}{start ? `:${start}${end && end >= start ? `-${end}` : ""}` : ""}</OutputLink></div>
  </section>
}

function RedactedKey({ kind, value }: { kind: SecretKind; value: string }) {
  const [revealed, setRevealed] = useState(false)
  return (
    <button
      type="button"
      data-redacted-key={kind}
      aria-label={revealed ? `Hide ${kind}` : `Show ${kind}`}
      title={revealed ? "Click to hide key" : "Click to reveal key"}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setRevealed((v) => !v)
      }}
      className="mx-0.5 inline-flex max-w-full cursor-pointer items-center gap-bind rounded-md border border-[var(--border-default)] bg-[color-mix(in_srgb,var(--text-primary)_5%,transparent)] px-1 align-baseline font-mono text-[0.88em] leading-snug text-[var(--text-secondary)] transition-colors hover:bg-[color-mix(in_srgb,var(--text-primary)_9%,transparent)] hover:text-[var(--text-primary)]"
    >
      {revealed ? (
        <>
          <span className="break-all select-text text-[var(--text-primary)]">{value}</span>
          <span className="shrink-0 font-ui text-micro text-[var(--text-tertiary)]">Hide</span>
        </>
      ) : (
        <>
          <span aria-hidden="true" className="text-micro opacity-70">•••</span>
          <span className="font-ui">Redacted {kind}</span>
        </>
      )}
    </button>
  )
}

function maskTextNode(text: string, keyPrefix: string | number, inLink = false): ReactNode {
  const segments = splitSensitiveText(text)
  if (!segments) return text
  return (
    <Fragment key={keyPrefix}>
      {segments.map((seg, idx) => {
        if (seg.type !== "secret") return seg.value
        if (inLink) {
          return (
            <span
              key={`${keyPrefix}-s${idx}`}
              data-redacted-key={seg.kind}
              className="mx-0.5 inline-flex items-center gap-bind rounded-md border border-[var(--border-default)] bg-[color-mix(in_srgb,var(--text-primary)_5%,transparent)] px-1 align-baseline font-ui text-[0.88em] leading-snug text-[var(--text-secondary)]"
            >
              <span aria-hidden="true" className="text-micro opacity-70">•••</span>
              <span>Redacted {seg.kind}</span>
            </span>
          )
        }
        return <RedactedKey key={`${keyPrefix}-s${idx}`} kind={seg.kind} value={seg.value} />
      })}
    </Fragment>
  )
}

function renderInline(text: string): ReactNode[] {
  return inlineTokens(parseInline(text))
}

function inlineTokens(tokens: Token[] = [], inLink = false): ReactNode[] {
  return tokens.map((token, i) => {
    switch (token.type) {
      case "mathInline": return <MathText key={i} text={token.text} display={false} />
      case "fileCitation": return <FileCitation key={i} attributes={token.attributes} />
      case "strong": return <strong key={i}>{inlineTokens(token.tokens, inLink)}</strong>
      case "em": return <em key={i}>{inlineTokens(token.tokens, inLink)}</em>
      case "del": return <del key={i}>{inlineTokens(token.tokens, inLink)}</del>
      case "codespan": return <code key={i}>{maskTextNode(token.text, `c${i}`, inLink)}</code>
      case "br": return <br key={i} />
      case "link": return <OutputLink key={i} href={token.href}>{inlineTokens(token.tokens, true)}</OutputLink>
      case "image": return <OutputImage key={i} href={token.href} alt={token.text} />
      default: return "tokens" in token && token.tokens ? <Fragment key={i}>{inlineTokens(token.tokens, inLink)}</Fragment> : maskTextNode((token as Tokens.Text).text ?? token.raw, `t${i}`, inLink)
    }
  })
}

const STREAM_SEGMENT = /([㐀-鿿]|[^\s㐀-鿿]+|\s+)/g
const STREAM_SEGMENT_LIMIT = 240
// A word's fade starts a little after the previous word's, in proportion to the text between them.
const STREAM_DELAY_PER_CHAR_MS = 2.5
const STREAM_SEGMENT_MAX_DELAY_MS = 150
const settledStreamTokens = new Set<string>()

// Keep the settled-token set bounded; evicting an old key only costs one
// harmless re-fade if that block is ever mounted again.
function settleStreamToken(key: string) {
  settledStreamTokens.add(key)
  streamTokenStarts.delete(key)
  if (settledStreamTokens.size > 4000) {
    const oldest = settledStreamTokens.values().next().value
    if (oldest !== undefined) settledStreamTokens.delete(oldest)
  }
}

// When each word's fade begins. Settling earlier words cannot shift it, and an answer that
// remounts mid-fade (the finished turn folds into another layout) resumes rather than restarts it.
const streamTokenStarts = new Map<string, number>()

function StreamToken({ tokenKey, token }: { tokenKey: string; token: string }) {
  // Fixed for this element's lifetime; negative once the fade is already under way.
  const delay = useRef<number | null>(null)
  if (delay.current === null) delay.current = Math.round((streamTokenStarts.get(tokenKey) ?? performance.now()) - performance.now())
  return <span className="noa-stream-seg" style={{ animationDelay: `${delay.current}ms` }} onAnimationEnd={() => settleStreamToken(tokenKey)}>{token}</span>
}
const settledStreamBlocks = new Set<string>()

function settleStreamBlock(key: string) {
  settledStreamBlocks.add(key)
  if (settledStreamBlocks.size > 2000) {
    const oldest = settledStreamBlocks.values().next().value
    if (oldest !== undefined) settledStreamBlocks.delete(oldest)
  }
}

function streamBlock(key: string): { className?: string; onAnimationEnd?: (event: AnimationEvent<Element>) => void } {
  if (settledStreamBlocks.has(key)) return {}
  return {
    className: "noa-stream-block",
    onAnimationEnd: (event) => {
      // Token fade events bubble; only settle the block itself.
      if (event.target === event.currentTarget) settleStreamBlock(key)
    },
  }
}

// Wrap the newest tokens of a live markdown block so they fade in as they
// arrive; older tokens stay plain text to keep the span count bounded.
function streamTokens(text: string, key: string, counter: { node: number }): ReactNode[] {
  const tokens = text.match(STREAM_SEGMENT) ?? [text]
  const start = Math.max(0, tokens.length - STREAM_SEGMENT_LIMIT)
  const node = counter.node++
  const nodes: ReactNode[] = []
  const now = performance.now()
  // New words in one chunk fade in as a wave rather than all at once.
  let freshChars = 0
  if (start > 0) nodes.push(tokens.slice(0, start).join(""))
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token === "" || /^\s+$/.test(token)) {
      nodes.push(token)
      continue
    }
    const tokenKey = `${key}-${node}-${i}`
    const settled = settledStreamTokens.has(tokenKey)
    // Only words first rendered in this pass form the wave; words still fading from earlier
    // passes must not push new ones to the delay cap all at once.
    if (!settled && !streamTokenStarts.has(tokenKey)) {
      streamTokenStarts.set(tokenKey, now + Math.min(freshChars * STREAM_DELAY_PER_CHAR_MS, STREAM_SEGMENT_MAX_DELAY_MS))
      if (streamTokenStarts.size > 4000) streamTokenStarts.delete(streamTokenStarts.keys().next().value!)
      freshChars += token.length
    }
    nodes.push(settled ? <span key={tokenKey}>{token}</span> : <StreamToken key={tokenKey} tokenKey={tokenKey} token={token} />)
  }
  return nodes
}

function streamInline(nodes: ReactNode[], key: string, counter: { node: number }): ReactNode[] {
  return nodes.map((node) => {
    if (typeof node === "string") return streamTokens(node, key, counter)
    if (isValidElement<{ children?: ReactNode }>(node) && typeof node.type === "string" && node.props.children !== undefined) {
      return cloneElement(node, undefined, streamInline(Children.toArray(node.props.children), key, counter))
    }
    return node
  })
}

export const Markdown = memo(function Markdown({ text, tone = "default", streaming = false, streamKey, className, preserveUserText = false }: { text: string; tone?: "default" | "muted"; streaming?: boolean; streamKey?: string; className?: string; preserveUserText?: boolean }) {
  const prefix = useRef<MarkdownPrefix>({ text: "", tokens: [] })
  const blocks = useMemo(() => streaming ? parseStreaming(text, prefix.current) : parseBlocks(text), [text, streaming])
  const hasDefs = useMemo(() => containsDef(blocks), [blocks])
  const color = tone === "muted" ? "text-[var(--sidebar-text-muted,#898781)]" : "text-[var(--text-primary,#2D2D2B)]"
  return (
    <div className={`noa-output-markdown noa-selectable prose prose-neutral max-w-none ${color}${className ? ` ${className}` : ""}`}>
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} hasDefs={hasDefs} streaming={streaming} streamKey={streamKey ? `${streamKey}:b${i}` : undefined} preserveUserText={preserveUserText} />
      ))}
    </div>
  )
})

// A block whose source text is unchanged renders the same; the lexer hands back fresh
// objects each parse, so compare by source rather than identity.
const BlockView = memo(BlockViewImpl, (a, b) =>
  // A reference definition that streams in later changes how an unchanged block renders,
  // so only bypass memo when definitions exist in the document (or appeared/disappeared).
  a.hasDefs === b.hasDefs && !a.hasDefs && a.block.raw.length <= MAX_INLINE_LINE && a.block.type === b.block.type && a.block.raw === b.block.raw && a.streaming === b.streaming && a.streamKey === b.streamKey && a.preserveUserText === b.preserveUserText)
function BlockViewImpl({ block, hasDefs, streaming, streamKey, preserveUserText }: { block: Token; hasDefs?: boolean; streaming?: boolean; streamKey?: string; preserveUserText?: boolean }) {
  const children = (tokens: Token[] = []) => tokens.map((child, i) => <BlockView key={i} block={child} hasDefs={hasDefs} streaming={streaming} streamKey={streamKey ? `${streamKey}:${i}` : undefined} preserveUserText={preserveUserText} />)
  const inline = (tokens: Token[] = []) => {
    const nodes = inlineTokens(tokens)
    if (preserveUserText) return rainbowNodes(nodes)
    return streaming ? streamInline(nodes, streamKey ?? "inline", { node: 0 }) : nodes
  }
  const props = streaming && streamKey ? streamBlock(streamKey) : {}
  switch (block.type) {
    case "mathBlock": return <MathText text={block.text} display pending={streaming && !block.closed} />
    case "detailsBlock": return <details className="my-3 rounded-xl border border-[var(--border-default)] px-4 py-3" open={block.open}><summary className="cursor-pointer font-medium">{renderInline(block.summary)}</summary><Markdown text={block.text} streaming={streaming} streamKey={streamKey} preserveUserText={preserveUserText} /></details>
    case "reviewComment": return <ReviewComment attributes={block.attributes} />
    case "space": {
      const extraLines = (block.raw.match(/\n/g)?.length ?? 0) - 2
      return preserveUserText && extraLines > 0 ? <span className="block whitespace-pre-wrap">{"\n".repeat(extraLines)}</span> : null
    }
    case "code": {
      const fence = block.raw.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
      const complete = !streaming || !fence || new RegExp(`\\n {0,3}${fence[0]}{${fence.length},}[ \t]*(?:\\n)?$`).test(block.raw)
      if (block.lang?.trim().toLowerCase() === "math") return <MathText text={block.text} display pending={streaming && !complete} />
      if (block.lang?.trim().toLowerCase() === "mermaid" && complete) return <Diagram code={block.text} />
      return <CodeBlock lang={(block.lang ?? "").split(/\s/)[0]!} code={block.text} complete={complete} />
    }
    case "heading": {
      const Tag = `h${block.depth}` as "h1"
      return <Tag>{inline(block.tokens)}</Tag>
    }
    case "paragraph": return <p>{inline(block.tokens)}</p>
    case "text": return block.tokens ? inline(block.tokens) : preserveUserText ? rainbowNodes(block.text) : block.text
    case "blockquote": return <blockquote {...props}>{children(block.tokens)}</blockquote>
    case "hr": return <hr {...props} />
    case "list": {
      const items = block.items.map((item: Tokens.ListItem, i: number) => {
        // A loose item's text tokens are paragraphs; rendered inline they would run together on one line.
        const tokens = item.loose ? item.tokens.map(token => token.type === "text" ? { ...token, type: "paragraph" } as Token : token) : item.tokens
        return <li key={i} className={item.task ? "list-none" : undefined} {...(streaming && streamKey ? streamBlock(`${streamKey}:li:${i}`) : {})}>
          {item.task ? <><input type="checkbox" checked={item.checked} readOnly className="accent-[var(--accent-color)]" /><div>{children(tokens)}</div></> : children(tokens)}
        </li>
      })
      return block.ordered ? <ol start={block.start === 1 ? undefined : block.start || undefined}>{items}</ol> : <ul>{items}</ul>
    }
    case "table": return (
      <MarkdownTable>
        <table className="tabular-nums">
          <thead><tr>{block.header.map((cell: Tokens.TableCell, i: number) => (
            <th key={i} style={{ textAlign: block.align[i] ?? undefined }}>{inline(cell.tokens)}</th>
          ))}</tr></thead>
          <tbody>{block.rows.map((row: Tokens.TableCell[], i: number) => (
            <tr key={i} {...(streaming && streamKey ? streamBlock(`${streamKey}:tr:${i}`) : {})}>
              {row.map((cell, j) => <td key={j} style={{ textAlign: block.align[j] ?? undefined }}>{inline(cell.tokens)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </MarkdownTable>
    )
    case "def": {
      if (!preserveUserText) return null
      const extraLines = (block.raw.match(/\n/g)?.length ?? 0) - 2
      return <><p>{block.raw.trimEnd()}</p>{extraLines > 0 && <span className="block whitespace-pre-wrap">{"\n".repeat(extraLines)}</span>}</>
    }
    default: return <span>{block.raw}</span>
  }
}

// Code wrapping is one app-wide preference: toggling it in any block updates every block and survives restarts.
const CODE_WRAP_KEY = "noa-agent.codeWrap"
const codeWrapListeners = new Set<() => void>()
let codeWrap = (() => { try { return localStorage.getItem(CODE_WRAP_KEY) === "true" } catch { return false } })()
function subscribeCodeWrap(listener: () => void) { codeWrapListeners.add(listener); return () => { codeWrapListeners.delete(listener) } }
function setCodeWrap(value: boolean) {
  codeWrap = value
  try { localStorage.setItem(CODE_WRAP_KEY, String(value)) } catch { /* Storage unavailable. */ }
  codeWrapListeners.forEach(listener => listener())
}

const HIGHLIGHT_CACHE_MAX = 400
const highlightCache = new Map<string, string>()

function hasOverlongCodeLine(code: string, maxLen: number): boolean {
  let start = 0
  const len = code.length
  while (start < len) {
    const nl = code.indexOf("\n", start)
    const end = nl === -1 ? len : nl
    if (end - start > maxLen) return true
    if (nl === -1) break
    start = nl + 1
  }
  return false
}

function highlightCodeCached(code: string, lang: string, complete: boolean): string {
  const name = resolveHighlightLanguage(lang)
  if (complete && name && hljs.getLanguage(name) && code.length <= MAX_HIGHLIGHT_SIZE && !hasOverlongCodeLine(code, MAX_HIGHLIGHT_LINE)) {
    const key = `${name}\0${code}`
    const cached = highlightCache.get(key)
    if (cached !== undefined) {
      highlightCache.delete(key)
      highlightCache.set(key, cached)
      return cached
    }
    const html = hljs.highlight(code, { language: name, ignoreIllegals: true }).value
    if (highlightCache.size >= HIGHLIGHT_CACHE_MAX) {
      const oldest = highlightCache.keys().next().value
      if (oldest !== undefined) highlightCache.delete(oldest)
    }
    highlightCache.set(key, html)
    return html
  }
  return code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

export const CodeBlock = memo(function CodeBlock({ lang, code, complete = true, title }: { lang: string; code: string; complete?: boolean; title?: string }) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const wrap = useSyncExternalStore(subscribeCodeWrap, () => codeWrap, () => false)
  const [preview, setPreview] = useState(false)
  const heading = title ?? codeLanguageName(lang)
  const highlighted = useMemo(() => highlightCodeCached(code, lang, complete), [code, lang, complete])
  // A fresh object each render makes React re-parse the block and drop any selection inside it.
  const html = useMemo(() => ({ __html: highlighted }), [highlighted])

  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopyError(false)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch { setCopyError(true) }
  }

  return (
    <div className="noa-code-block group/code not-prose relative my-3 min-w-0 overflow-hidden rounded-[20px] border-0">
      <div data-copy-exclude className="noa-code-block-header flex min-h-9 items-center gap-related ps-3 pe-2 font-ui text-chat-sm font-medium text-[var(--text-primary)]">
        <Code size="sm" className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{heading}</span>
        <button type="button" aria-label={wrap ? "Disable word wrap" : "Enable word wrap"} aria-pressed={wrap} title={wrap ? "Disable word wrap" : "Enable word wrap"} onClick={() => setCodeWrap(!wrap)} className="noa-code-block-wrap flex size-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)] active:bg-[var(--fill-active)]">
          {wrap ? <TextWrap size="sm" /> : <TextOverflow size="sm" />}
        </button>
        {complete && ["html", "svg"].includes(lang.toLowerCase()) && <button type="button" onClick={() => setPreview(true)} className="noa-code-block-preview flex h-8 shrink-0 items-center rounded-lg px-3 text-caption text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)] active:bg-[var(--fill-active)]">Preview</button>}
        {complete && code.trim().length > 0 && <button type="button" onClick={copy} aria-label={copied ? "Copied" : "Copy code"} title={copyError ? "Copy failed. Try again." : copied ? "Copied" : "Copy code"} className="noa-code-block-copy flex size-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]">
          {copied ? <Check size="sm" /> : <Copy size="sm" />}
        </button>}
      </div>
      {copyError && <span role="status" className="px-3 text-caption text-[#C24444]">Could not copy. Try again.</span>}
      <pre className="noa-selectable m-0 overflow-auto px-3 pt-0 pb-3 font-mono font-normal text-[length:var(--code-font-size)] leading-[max(1.5em,20px)]" style={{ whiteSpace: wrap ? "pre-wrap" : "pre", overflowWrap: wrap ? "anywhere" : undefined }}><code className="hljs" style={{ fontSize: "inherit", fontFamily: "inherit", fontWeight: "inherit", background: "transparent", padding: 0 }} dangerouslySetInnerHTML={html} /></pre>
      {preview && <PreviewDialog title="Code preview" onClose={() => setPreview(false)}><WidgetFrame code={code} done fill title="Code preview" /></PreviewDialog>}
    </div>
  )
})
