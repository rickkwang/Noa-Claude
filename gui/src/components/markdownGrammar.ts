import { Lexer, Marked, type Token } from "marked"

export const MAX_INLINE_LINE = 16_384

function attributes(source: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const match of source.matchAll(/([\w-]+)=("(?:\\.|[^"\\])*"|[^\s}]+)/g)) {
    try { result[match[1]!] = match[2]!.startsWith('"') ? JSON.parse(match[2]!) : match[2]! } catch { /* Incomplete streaming attribute. */ }
  }
  return result
}

function displayMath(source: string) {
  const first = source.split("\n", 1)[0]!
  const open = /^ {0,3}(\\\[|\${2,})(.*)$/.exec(first)
  if (!open || open[2]!.includes(open[1] === "\\[" ? "]" : "$")) return
  const close = open[1] === "\\[" ? "\\]" : open[1]!
  let end = source.length, rawEnd = source.length, closed = false
  for (const line of source.matchAll(/\n([^\n]*)/g)) {
    const delimiter = /^ {0,3}(\\\]|\${2,})[ \t]*$/.exec(line[1]!)?.[1]
    if (delimiter && (close === "\\]" ? delimiter === close : delimiter.startsWith("$") && delimiter.length >= close.length)) {
      end = line.index!; rawEnd = end + line[0].length; closed = true; break
    }
  }
  const indent = first.length - first.trimStart().length
  const body = source.slice(first.length + 1, end)
  return { type: "mathBlock", raw: source.slice(0, rawEnd), text: indent ? body.replace(new RegExp(`^ {0,${indent}}`, "gm"), "") : body, closed }
}

function displayStart(source: string): number | undefined {
  for (const line of source.matchAll(/^ {0,3}(\\\[|\${2,})(.*)$/gm)) {
    if (!line[2]!.includes(line[1] === "\\[" ? "]" : "$")) return line.index
  }
}

function detailsBlock(source: string) {
  const open = /^ {0,3}<details(?:\s+open(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?)?\s*>/i.exec(source)
  if (!open) return
  const summary = /^\s*<summary>([\s\S]*?)<\/summary>/i.exec(source.slice(open[0].length))
  if (!summary) return
  const bodyStart = open[0].length + summary[0].length
  let depth = 1, fence: string | undefined, offset = bodyStart, end = source.length, rawEnd = source.length
  for (const line of source.slice(bodyStart).split(/(?<=\n)/)) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?(?:\n)?$/.exec(line)?.[1]
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = undefined
    }
    else if (delimiter) fence = delimiter
    else if (!/^(?: {4}|\t)/.test(line)) {
      const safeLine = line.replace(/(`+)[\s\S]*?\1/g, match => " ".repeat(match.length))
      for (const tag of safeLine.matchAll(/<\/?details\b[^>]*>/gi)) {
        depth += /^<\//.test(tag[0]) ? -1 : 1
        if (depth === 0) { end = offset + tag.index!; rawEnd = end + tag[0].length; break }
      }
    }
    if (depth === 0) break
    offset += line.length
  }
  return { type: "detailsBlock", raw: source.slice(0, rawEnd), text: source.slice(bodyStart, end).trim(), summary: summary[1]!, open: /\sopen\b/i.test(open[0]) }
}

// marked asks every block extension where it could next interrupt the current paragraph. A paragraph ends at the
// first blank line, so looking further only makes long documents quadratic.
const withinParagraph = (start: (source: string) => number | undefined) => (source: string) => {
  const end = source.indexOf("\n\n")
  return start(end < 0 ? source : source.slice(0, end + 1))
}

const markdown = new Marked({ gfm: true, breaks: true, tokenizer: {
  lheading(source) {
    const candidate = this.rules.block.lheading.exec(source)
    if (!candidate || displayStart(candidate[0]) !== undefined) return
    return false
  },
}, extensions: [
  {
    name: "mathBlock", level: "block",
    start: withinParagraph(displayStart),
    tokenizer(source) { return displayMath(source) },
  },
  {
    name: "mathInline", level: "inline",
    start: source => source.search(/\\(?:\(|\[)|\${2,}/),
    tokenizer(source, tokens) {
      const previous = tokens.at(-1)
      if (source.startsWith("$") && previous?.raw.endsWith("$") && previous.type !== "escape") return
      const open = /^(?:\\\(|\\\[|\${2,})/.exec(source)?.[0]
      if (!open) return
      const close = open === "\\(" ? "\\)" : open === "\\[" ? "\\]" : open
      const end = open.startsWith("$") ? [...source.matchAll(/\$+/g)].find(match => match.index! > 0 && match[0].length === open.length)?.index : source.indexOf(close, open.length)
      if (end !== undefined && end >= 0) return { type: "mathInline", raw: source.slice(0, end + close.length), text: source.slice(open.length, end).trim() }
    },
  },
  {
    name: "detailsBlock", level: "block", start: withinParagraph(source => source.search(/(?:^|\n) {0,3}<details\b/i)),
    tokenizer(source) { return detailsBlock(source) },
  },
  {
    name: "reviewComment", level: "block",
    start: withinParagraph(source => source.indexOf("::code-comment{")),
    tokenizer(source) {
      const match = /^::code-comment\{((?:"(?:\\.|[^"\\])*"|[^"}\n])*)\}[ \t]*(?:\n|$)/.exec(source)
      if (match) return { type: "reviewComment", raw: match[0], attributes: attributes(match[1]!) }
    },
  },
  {
    name: "fileCitation", level: "inline",
    start: source => source.indexOf(":codex-file-citation{"),
    tokenizer(source) {
      const match = /^:codex-file-citation\{((?:"(?:\\.|[^"\\])*"|[^"}\n])*)\}/.exec(source)
      if (match) return { type: "fileCitation", raw: match[0], attributes: attributes(match[1]!) }
    },
  },
] })

function hasLongLine(text: string, maxLen: number, from = 0): boolean {
  let start = from
  const len = text.length
  while (start < len) {
    const nl = text.indexOf("\n", start)
    const end = nl === -1 ? len : nl
    if (end - start > maxLen) return true
    if (nl === -1) break
    start = nl + 1
  }
  return false
}

function createLexer(): Lexer {
  const lexer = new Lexer(markdown.defaults)
  const inlineTokens = lexer.inlineTokens.bind(lexer)
  lexer.inlineTokens = (text, tokens = []) => {
    if (hasLongLine(text, MAX_INLINE_LINE)) {
      tokens.push({ type: "text", raw: text, text })
      return tokens
    }
    return inlineTokens(text, tokens)
  }
  return lexer
}

export const parseBlocks = (text: string) => createLexer().lex(text)
export const parseInline = (text: string) => createLexer().inlineTokens(text)

// Blockquotes and list items keep their reference definitions in nested tokens.
export function containsDef(tokens: Token[]): boolean {
  return tokens.some(token => token.type === "def"
    || ("tokens" in token && Array.isArray(token.tokens) && containsDef(token.tokens))
    || ("items" in token && Array.isArray(token.items) && containsDef(token.items)))
}

export interface MarkdownPrefix { text: string; tokens: Token[]; hasUnsafe?: boolean; checkedLen?: number }

const REF_DEF_LINE = /^ {0,3}\[[^\]\n]+\]:/m
const SAFE_FOLLOWERS = new Set(["heading", "hr", "table", "code", "paragraph", "mathBlock", "detailsBlock"])

// Retain the final two tokens: a paragraph can still become a table or setext heading.
// Freeze completed prefix tokens even in messages with lists, code, math, or brackets,
// invalidating only if a reference-link definition appears later or the tail is still open.
export function parseStreaming(text: string, cache: MarkdownPrefix): Token[] {
  const matchesPrefix = cache.text.length > 0 && text.startsWith(cache.text)
  if (!matchesPrefix) {
    cache.text = ""
    cache.tokens = []
    cache.hasUnsafe = false
    cache.checkedLen = 0
  }
  // Only scan the newly appended slice (from the start of the last partial line) for \r, overlong lines, or ref defs.
  const prevChecked = cache.checkedLen ?? 0
  const scanFrom = prevChecked > 0 ? Math.max(0, text.lastIndexOf("\n", prevChecked - 1) + 1) : 0
  if (!cache.hasUnsafe && text.length > prevChecked) {
    const newSlice = scanFrom === 0 ? text : text.slice(scanFrom)
    if (newSlice.includes("\r") || hasLongLine(text, MAX_INLINE_LINE, scanFrom) || REF_DEF_LINE.test(newSlice)) {
      cache.hasUnsafe = true
    }
    cache.checkedLen = text.length
  }
  if (cache.hasUnsafe) {
    cache.text = ""
    cache.tokens = []
    return parseBlocks(text)
  }
  const tail = cache.text.length === 0 ? text : text.slice(cache.text.length)
  const tokens = parseBlocks(tail)
  // Catch multiline or escaped reference definitions that the fast single-line regex skips.
  if (containsDef(tokens)) {
    cache.text = ""
    cache.tokens = []
    cache.hasUnsafe = true
    return parseBlocks(text)
  }
  const combined = [...cache.tokens, ...tokens]
  // Find the furthest safe cut point at least 2 tokens before the end where the next token cannot extend the previous one.
  let freezeCount = tokens.length - 2
  while (freezeCount > 0) {
    const prev = tokens[freezeCount - 1]!
    const next = tokens[freezeCount]!
    const prevOpen = prev.type === "list" || prev.type === "blockquote" || prev.type === "space" || prev.type === "html"
    if (!prevOpen || SAFE_FOLLOWERS.has(next.type)) break
    freezeCount--
  }
  // Never freeze across an unclosed fenced/math/details block at the tail.
  if (freezeCount > 0) {
    const stable = tokens.slice(0, freezeCount)
    const raw = stable.map(token => token.raw).join("")
    if (tail.startsWith(raw) && !/<details\b(?![\s\S]*<\/details>)/i.test(raw)) {
      cache.text += raw
      cache.tokens.push(...stable)
    }
  }
  return combined
}
