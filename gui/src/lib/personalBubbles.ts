export type PersonalBubblePresetId =
  | "peach"
  | "clay"
  | "sky"
  | "mineral"
  | "sage"
  | "lavender"
  | "fig"
  | "cloud"
  | "pencil"
  | "ocean"
  | "graphite"

export interface PersonalBubblePalette {
  fill: string
  text: string
}

export interface PersonalBubblePreset {
  id: PersonalBubblePresetId
  label: string
  light: PersonalBubblePalette
  dark: PersonalBubblePalette
}

export const DEFAULT_PERSONAL_BUBBLE_PRESET: PersonalBubblePresetId = "peach"

export const PERSONAL_BUBBLE_PRESETS: readonly PersonalBubblePreset[] = [
  {
    id: "peach",
    label: "Peach",
    light: { fill: "#feceba", text: "#2c1810" },
    dark: { fill: "#59382b", text: "#fcece5" },
  },
  {
    id: "clay",
    label: "Clay",
    light: { fill: "#ebd5c8", text: "#331e14" },
    dark: { fill: "#52372c", text: "#f7ebe4" },
  },
  {
    id: "sky",
    label: "Mist",
    light: { fill: "#d6e6ff", text: "#1c2940" },
    dark: { fill: "#283b59", text: "#e6effc" },
  },
  {
    id: "mineral",
    label: "Mineral",
    light: { fill: "#d5e0e6", text: "#1c2b33" },
    dark: { fill: "#2a3942", text: "#e6eff3" },
  },
  {
    id: "sage",
    label: "Sage",
    light: { fill: "#d6ebd9", text: "#1d2e20" },
    dark: { fill: "#294231", text: "#e5f2e7" },
  },
  {
    id: "lavender",
    label: "Lavender",
    light: { fill: "#e5ddfb", text: "#27203b" },
    dark: { fill: "#3d3258", text: "#eee9fb" },
  },
  {
    id: "fig",
    label: "Fig",
    light: { fill: "#e8d8e6", text: "#301c2d" },
    dark: { fill: "#4a2e46", text: "#f5eaf3" },
  },
  {
    id: "cloud",
    label: "Cloud",
    light: { fill: "#ecece8", text: "#252523" },
    dark: { fill: "#383836", text: "#f2f2ee" },
  },
  {
    id: "pencil",
    label: "Pencil",
    light: { fill: "#dfded8", text: "#232320" },
    dark: { fill: "#464540", text: "#f0efe9" },
  },
  {
    id: "ocean",
    label: "Ocean",
    light: { fill: "#3566f0", text: "#ffffff" },
    dark: { fill: "#2f5bd8", text: "#ffffff" },
  },
  {
    id: "graphite",
    label: "Graphite",
    light: { fill: "#2b2b29", text: "#f7f7f5" },
    dark: { fill: "#3d3d3a", text: "#f4f4f2" },
  },
] as const

export function findPersonalBubblePreset(id?: string): PersonalBubblePreset {
  return PERSONAL_BUBBLE_PRESETS.find((preset) => preset.id === id) ?? PERSONAL_BUBBLE_PRESETS[0]!
}

const graphemeSegmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
  : null

const EMOJI_GRAPHEME_RE = /^(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]{2}|[#*0-9]\uFE0F?\u20E3)(?:\uFE0F|\u200D|\p{Emoji_Modifier}|\p{Extended_Pictographic}|[\u{E0020}-\u{E007F}])*$/u

const EMOJI_CACHE_LIMIT = 128
const emojiOnlyCache = new Map<string, boolean>()

// True when a message consists solely of 1–3 standalone emoji (no prose, punctuation, or markdown).
export function isEmojiOnlyMessage(text: string): boolean {
  const cached = emojiOnlyCache.get(text)
  if (cached !== undefined) return cached
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 48) return false
  // Fast reject pure ASCII prose without invoking Intl.Segmenter (keycap emoji always include U+20E3 > 0x7f).
  let hasNonAscii = false
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) > 0x7f) { hasNonAscii = true; break }
  }
  if (!hasNonAscii) return false
  const compact = trimmed.replace(/\s+/g, "")
  if (!compact) return false
  const graphemes = graphemeSegmenter
    ? [...graphemeSegmenter.segment(compact)].map((s) => s.segment)
    : [...compact]
  const result = graphemes.length >= 1 && graphemes.length <= 3 && graphemes.every((g) => EMOJI_GRAPHEME_RE.test(g))
  if (emojiOnlyCache.size >= EMOJI_CACHE_LIMIT) {
    const oldest = emojiOnlyCache.keys().next().value
    if (oldest !== undefined) emojiOnlyCache.delete(oldest)
  }
  emojiOnlyCache.set(text, result)
  return result
}

const THEMATIC_BREAK_LINE_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const LINK_DEF_LINE_RE = /^ {0,3}\[[^\]]+\]:[ \t]*(?:<[^>\n]*>|[^\s<>]+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/
const HEADING_LINE_RE = /^ {0,3}#{1,6}[ \t]+\S/
const BOLD_TITLE_LINE_RE = /^\*{2}[^*\n]+\*{2}$|^__[^_\n]+__$/
const SENTENCE_END_RE = /[。！？!?.…）)」』"'\])]$/
const MAX_PERSONAL_BUBBLES = 4

function isThematicBreakChunk(chunk: string): boolean {
  const lines = chunk.split("\n")
  return lines.length > 0 && lines.every((line) => THEMATIC_BREAK_LINE_RE.test(line))
}

function isLinkDefinitionChunk(chunk: string): boolean {
  const lines = chunk.split("\n")
  return lines.length > 0 && lines.every((line) => LINK_DEF_LINE_RE.test(line))
}

function visibleCharCount(text: string): number {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^ {0,3}#{1,6}[ \t]+/gm, "")
    .replace(/[*_~`>\s]/g, "")
    .length
}

function isForwardLeadIn(chunk: string): boolean {
  const trimmed = chunk.trim()
  if (!trimmed || trimmed.includes("\n")) return false
  if (HEADING_LINE_RE.test(trimmed)) return true
  if (BOLD_TITLE_LINE_RE.test(trimmed) && visibleCharCount(trimmed) <= 40) return true
  if (/[:：]$/.test(trimmed) && trimmed.length <= 80) return true
  return false
}

const PARAGRAPH_CACHE_LIMIT = 128
const paragraphCache = new Map<string, string[]>()

// Splits a Personal reply into separate bubbles only on explicit thematic breaks (`---`),
// keeping ordinary blank-line paragraphs, headings, lists, and code blocks together inside
// a single bubble. Guards against orphan headings, colon lead-ins, and tiny middle fragments.
export function splitPersonalParagraphs(text: string): string[] {
  const cached = paragraphCache.get(text)
  if (cached) return cached
  const result = splitPersonalParagraphsUncached(text)
  if (paragraphCache.size >= PARAGRAPH_CACHE_LIMIT) {
    const oldest = paragraphCache.keys().next().value
    if (oldest !== undefined) paragraphCache.delete(oldest)
  }
  paragraphCache.set(text, result)
  return result
}

function splitPersonalParagraphsUncached(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n").trim()
  if (!normalized) return []

  const lines = normalized.split("\n")
  const chunks: string[] = []
  let current: string[] = []
  let fenceChar: "`" | "~" | null = null
  let fenceLen = 0

  const flush = () => {
    const joined = current.join("\n").trim()
    if (joined) chunks.push(joined)
    current = []
  }

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      const rest = fenceMatch[2]!
      if (!fenceChar) {
        fenceChar = marker[0] as "`" | "~"
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && rest.trim() === "") {
        fenceChar = null
        fenceLen = 0
      }
      current.push(line)
      continue
    }
    if (!fenceChar && line.trim() === "") {
      flush()
      continue
    }
    // A thematic break at the start of a new chunk (after a blank line or start of text)
    // is a bubble boundary even if the next line follows immediately without a blank line;
    // Setext headings (`Title\n---`) have `current.length > 0` and stay intact.
    if (!fenceChar && current.length === 0 && THEMATIC_BREAK_LINE_RE.test(line)) {
      chunks.push(line.trim())
      continue
    }
    current.push(line)
  }
  flush()

  // Group chunks into bubbles delimited only by standalone thematic breaks (`---`, `***`, `___`).
  // Keep link definitions attached to the preceding bubble so reference links stay valid.
  const sections: string[] = []
  let sectionChunks: string[] = []
  const flushSection = () => {
    if (!sectionChunks.length) return
    sections.push(sectionChunks.join("\n\n"))
    sectionChunks = []
  }

  for (const chunk of chunks) {
    if (isThematicBreakChunk(chunk)) {
      flushSection()
      continue
    }
    if (isLinkDefinitionChunk(chunk)) {
      if (sectionChunks.length) {
        sectionChunks.push(chunk)
      } else if (sections.length) {
        sections[sections.length - 1] = `${sections[sections.length - 1]}\n\n${chunk}`
      }
      continue
    }
    sectionChunks.push(chunk)
  }
  flushSection()

  if (sections.length <= 1) return sections

  // Attach standalone headings, bold titles, or short colon lead-ins forward into the next bubble.
  const attached: string[] = []
  for (let i = 0; i < sections.length; i++) {
    const curr = sections[i]!
    if (i < sections.length - 1 && isForwardLeadIn(curr)) {
      sections[i + 1] = `${curr}\n\n${sections[i + 1]}`
      continue
    }
    attached.push(curr)
  }

  // Absorb tiny non-emoji middle fragments sandwiched between longer bubbles so a reply never
  // emits a stray 2-character bubble between two long paragraphs.
  let idx = 1
  while (idx < attached.length - 1) {
    const curr = attached[idx]!
    const prev = attached[idx - 1]!
    const next = attached[idx + 1]!
    const currLen = visibleCharCount(curr)
    if (
      !curr.includes("\n")
      && !isEmojiOnlyMessage(curr)
      && currLen <= 6
      && Math.max(visibleCharCount(prev), visibleCharCount(next)) >= 20
    ) {
      if (!SENTENCE_END_RE.test(curr.trim()) || /[:：]$/.test(curr.trim())) {
        attached[idx + 1] = `${curr}\n\n${next}`
      } else {
        attached[idx - 1] = `${prev}\n\n${curr}`
      }
      attached.splice(idx, 1)
      continue
    }
    idx++
  }

  // Cap at 4 bubbles by merging the shortest adjacent pair instead of dumping everything into the tail.
  while (attached.length > MAX_PERSONAL_BUBBLES) {
    let bestIndex = 0
    let bestScore = Number.POSITIVE_INFINITY
    for (let i = 0; i < attached.length - 1; i++) {
      const score = visibleCharCount(attached[i]!) + visibleCharCount(attached[i + 1]!)
      if (score < bestScore) {
        bestScore = score
        bestIndex = i
      }
    }
    attached.splice(bestIndex, 2, `${attached[bestIndex]}\n\n---\n\n${attached[bestIndex + 1]}`)
  }

  return attached
}

// Adaptive pause between consecutive Personal assistant bubbles so fast replies feel conversational
// without dragging out multi-paragraph answers.
const PERSONAL_BUBBLE_STAGGER_MIN_MS = 440
const PERSONAL_BUBBLE_STAGGER_MAX_MS = 820

export function personalBubbleStaggerMs(previousBubbleText: string): number {
  const trimmed = previousBubbleText.trim()
  const len = trimmed.length
  if (!len) return PERSONAL_BUBBLE_STAGGER_MIN_MS
  const first = trimmed.charCodeAt(0)
  if (
    first === 0x7c /* | */
    || (first === 0x60 /* ` */ && trimmed.startsWith("```"))
    || (first === 0x7e /* ~ */ && trimmed.startsWith("~~~"))
    || (len <= 48 && isEmojiOnlyMessage(trimmed))
  ) {
    return 480
  }
  const raw = Math.round(360 + len * 6.5)
  return raw < PERSONAL_BUBBLE_STAGGER_MIN_MS
    ? PERSONAL_BUBBLE_STAGGER_MIN_MS
    : raw > PERSONAL_BUBBLE_STAGGER_MAX_MS
      ? PERSONAL_BUBBLE_STAGGER_MAX_MS
      : raw
}

// Extracts a leading Markdown blockquote (e.g. from Composer Quote) into a dedicated quoteLine slot.
export function splitLeadingQuote(text: string): { quote?: string; body: string } {
  const trimmed = text.trim()
  if (!trimmed.startsWith(">")) return { body: text }
  const lines = trimmed.split("\n")
  const quoteLines: string[] = []
  let i = 0
  while (i < lines.length && lines[i]!.startsWith(">")) {
    quoteLines.push(lines[i]!.replace(/^>\s?/, ""))
    i++
  }
  while (i < lines.length && lines[i]!.trim() === "") i++
  const rest = lines.slice(i).join("\n").trim()
  const quote = quoteLines.join(" ").trim()
  if (!quote || !rest) return { body: text }
  return { quote, body: rest }
}
