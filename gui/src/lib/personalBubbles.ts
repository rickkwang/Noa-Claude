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

// True when a message consists solely of 1–3 standalone emoji (no prose, punctuation, or markdown).
export function isEmojiOnlyMessage(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 48) return false
  const compact = trimmed.replace(/\s+/g, "")
  if (!compact) return false
  const graphemes = graphemeSegmenter
    ? [...graphemeSegmenter.segment(compact)].map((s) => s.segment)
    : [...compact]
  if (graphemes.length < 1 || graphemes.length > 3) return false
  return graphemes.every((g) => EMOJI_GRAPHEME_RE.test(g))
}

const TABLE_LINE_RE = /^\|.+\|/m

// Splits a conversational Personal reply into natural short bubbles on blank lines while keeping
// fenced code blocks, tables, and list groups intact.
export function splitPersonalParagraphs(text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (!trimmed.includes("\n\n")) return [trimmed]

  const lines = trimmed.split("\n")
  const chunks: string[] = []
  let current: string[] = []
  let inFence = false

  const flush = () => {
    const joined = current.join("\n").trim()
    if (joined) chunks.push(joined)
    current = []
  }

  for (const line of lines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      current.push(line)
      continue
    }
    if (!inFence && line.trim() === "") {
      flush()
      continue
    }
    current.push(line)
  }
  flush()

  if (chunks.length <= 1) return [trimmed]

  // Keep a short lead-in line ending with ":" or "：" attached to a following list/code/table chunk.
  const merged: string[] = []
  for (const chunk of chunks) {
    const prev = merged[merged.length - 1]
    const isStructured = /^([-*+]|\d+\.|```|~~~|\|)/.test(chunk)
    if (prev && isStructured && /[:：]$/.test(prev) && prev.length <= 80) {
      merged[merged.length - 1] = `${prev}\n\n${chunk}`
    } else if (prev && TABLE_LINE_RE.test(prev) && TABLE_LINE_RE.test(chunk)) {
      merged[merged.length - 1] = `${prev}\n${chunk}`
    } else {
      merged.push(chunk)
    }
  }

  // Cap at 4 bubbles so multi-paragraph replies stay crisp without fragmenting into a wall of pills.
  if (merged.length > 4) {
    return [...merged.slice(0, 3), merged.slice(3).join("\n\n")]
  }
  return merged
}

// Adaptive pause between consecutive Personal assistant bubbles so fast replies feel conversational
// without dragging out multi-paragraph answers.
const PERSONAL_BUBBLE_STAGGER_MIN_MS = 440
const PERSONAL_BUBBLE_STAGGER_MAX_MS = 820

export function personalBubbleStaggerMs(previousBubbleText: string): number {
  const trimmed = previousBubbleText.trim()
  if (!trimmed) return PERSONAL_BUBBLE_STAGGER_MIN_MS
  if (isEmojiOnlyMessage(trimmed) || /^(```|~~~|\|)/.test(trimmed)) return 480
  return Math.max(
    PERSONAL_BUBBLE_STAGGER_MIN_MS,
    Math.min(PERSONAL_BUBBLE_STAGGER_MAX_MS, Math.round(360 + trimmed.length * 6.5)),
  )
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
