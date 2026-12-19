// The tool and the renderer share the same small XML subset. No expressions or
// event handlers are evaluated, and quoted attribute whitespace is preserved.
// Row, Column, Card and Grid nest other components; the rest are self-closing.
export type Tone = "accent" | "success" | "warning" | "danger" | "muted"
export type ContainerSpec =
  | { type: "Row" | "Column"; id?: string; children: ElementSpec[] }
  | { type: "Card"; id?: string; title?: string; children: ElementSpec[] }
  | { type: "Grid"; id?: string; columns: number; children: ElementSpec[] }
  | { type: "Sequence"; id?: string; actors: string[]; children: ElementSpec[] }
  | { type: "Commits"; id?: string; actors: string[]; children: ElementSpec[] }
export type ElementSpec =
  | ContainerSpec
  | { type: "Slider"; id: string; label: string; min: number; max: number; value: number }
  | { type: "Metric"; id?: string; label: string; factor: number; unit: string; from?: string }
  | { type: "Text"; id?: string; value: string; tone?: "strong" | "muted" }
  | { type: "Node"; id?: string; label: string; sub?: string; tone?: Tone }
  | { type: "Arrow"; id?: string; label?: string }
  | { type: "Commit"; id?: string; label: string; branch: string; sub?: string; tone?: Tone }
  | { type: "Message"; id?: string; from: string; to: string; label?: string }
  | { type: "Bar"; id?: string; label: string; value: number; max: number; tone?: Tone }
  | { type: "Diff"; id: string; before: string; after: string }
  | { type: "Trend"; id: string; label: string; values: number[]; labels: string[]; unit: string }

const CONTAINERS = new Set(["Row", "Column", "Card", "Grid", "Sequence", "Commits"])
const TONES = new Set(["accent", "success", "warning", "danger", "muted"])
const MAX_DEPTH = 4

function number(text: string | undefined) {
  if (!text?.trim()) return NaN
  const value = Number(text)
  return Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : NaN
}

const entities = new Map(Object.entries({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }))

function decodeAttribute(raw: string) {
  if (raw.includes("<")) return undefined
  let valid = true
  const decoded = raw.replace(/&(?:([a-z]+|#\d+|#x[\da-fA-F]+);)?/g, (_, entity?: string) => {
    if (entity?.startsWith("#")) {
      const point = entity[1] === "x" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
      if (point <= 0x10ffff) return String.fromCodePoint(point)
    }
    if (entity && entities.has(entity)) return entities.get(entity)!
    valid = false
    return ""
  })
  return valid && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(decoded) ? decoded : undefined
}

function parseElement(tag: string, prior: ElementSpec[], open = false): ElementSpec | undefined {
  const type = /^<([A-Za-z]+)/.exec(tag)?.[1]
  if (!type || CONTAINERS.has(type) !== open) return
  const props: Record<string, string> = Object.create(null)
  const attribute = /\s+([a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y
  let cursor = type.length + 1
  while (cursor < tag.length - 2) {
    attribute.lastIndex = cursor
    const match = attribute.exec(tag)
    if (!match) break
    const name = match[1]!
    const decoded = decodeAttribute(match[2] ?? match[3]!)
    if (decoded === undefined || name in props) return
    props[name] = decoded
    cursor = attribute.lastIndex
  }
  if (tag.slice(cursor).trim() !== (open ? ">" : "/>")) return
  const { id, label, unit = "", value, from, before, after, tone, sub, title } = props
  // Only components that keep user edits need an id; any id must be unique.
  const stateful = type === "Slider" || type === "Diff" || type === "Trend"
  if (id === undefined ? stateful : !/^[a-zA-Z][\w-]{0,63}$/.test(id) || prior.some(item => item.id === id)) return
  const only = (...keys: string[]) => Object.keys(props).every(key => key === "id" || keys.includes(key))
  switch (type) {
    case "Row":
    case "Column":
      if (only()) return { type, id, children: [] }
      break
    case "Card":
      if (only("title")) return { type, id, title, children: [] }
      break
    case "Grid": {
      const columns = number(props.columns)
      if (only("columns") && Number.isInteger(columns) && columns >= 2 && columns <= 6) return { type, id, columns, children: [] }
      break
    }
    case "Text":
      if (value !== undefined && only("value", "tone") && (tone === undefined || tone === "strong" || tone === "muted")) return { type, id, value, tone }
      break
    case "Node":
      if (label && only("label", "sub", "tone") && (tone === undefined || TONES.has(tone))) return { type, id, label, sub, tone: tone as Tone | undefined }
      break
    case "Arrow":
      if (only("label")) return { type, id, label }
      break
    case "Sequence": {
      const actors = (props.actors ?? "").split("|").map(actor => actor.trim())
      if (only("actors") && actors.length >= 2 && actors.length <= 6 && actors.every(Boolean) && new Set(actors).size === actors.length)
        return { type, id, actors, children: [] }
      break
    }
    case "Commits": {
      const actors = (props.branches ?? "").split("|").map(branch => branch.trim())
      if (only("branches") && actors.length >= 1 && actors.length <= 6 && actors.every(Boolean) && new Set(actors).size === actors.length)
        return { type, id, actors, children: [] }
      break
    }
    case "Commit":
      if (label && props.branch && only("label", "branch", "sub", "tone") && (tone === undefined || TONES.has(tone))) return { type, id, label, branch: props.branch, sub, tone: tone as Tone | undefined }
      break
    case "Message":
      if (from && props.to && from !== props.to && only("from", "to", "label")) return { type, id, from, to: props.to, label }
      break
    case "Bar": {
      const amount = value?.trim() ? Number(value) : NaN, max = Number(props.max ?? "100")
      if (label && only("label", "value", "max", "tone") && Number.isFinite(amount) && Number.isFinite(max) && max > 0 && amount >= 0 && amount <= max && (tone === undefined || TONES.has(tone)))
        return { type, id, label, value: amount, max, tone: tone as Tone | undefined }
      break
    }
    case "Slider": {
      const min = number(props.min), max = number(props.max), initial = number(value)
      if (label && only("label", "min", "max", "value") && [min, max, initial].every(Number.isSafeInteger) && min < max && initial >= min && initial <= max)
        return { type, id: id!, label, min, max, value: initial }
      break
    }
    case "Metric": {
      const factor = number(value)
      const slider = prior.find(item => item.id === from)
      if (from !== undefined && (slider?.type !== "Slider" || Math.abs(factor) * Math.max(Math.abs(slider.min), Math.abs(slider.max)) > Number.MAX_SAFE_INTEGER)) return
      if (label && only("label", "value", "from", "unit") && Number.isFinite(factor)) return { type, id, label, factor, unit, from }
      break
    }
    case "Diff":
      if (before !== undefined && after !== undefined && only("before", "after")) return { type, id: id!, before, after }
      break
    case "Trend": {
      const values = props.values?.split(",").map(number)
      if (!label || !only("label", "values", "labels", "unit") || !values || values.length < 2 || values.length > 100 || !values.every(Number.isFinite)) return
      const labels = props.labels?.split(",") ?? values.map((_, i) => String(i + 1))
      if (labels.length === values.length && Number.isFinite(Math.max(...values) - Math.min(...values))) return { type, id: id!, label, values, labels, unit }
    }
  }
}

export function isNativeVisual(code: string) {
  return code.trimStart().startsWith("<UI>")
}

export type Program = { prefix: string; items: ElementSpec[]; invalid: boolean; problem?: string }

const MAX_ELEMENTS = 128

// Parses the whole source on each call; 32K characters parse in well under a
// millisecond. While streaming, containers still open render as if closed, so
// partial output shows at once. `previous` is accepted for callers that pass it.
export function compileVisual(code: string, done: boolean, _previous?: Program): Program {
  const input = code.trimStart()
  const source = input.slice(0, 32768)
  const items: ElementSpec[] = []
  const all: ElementSpec[] = []
  const stack: ContainerSpec[] = []
  let problem: string | undefined
  let cursor = 4 // <UI>
  let invalid = false
  const token = /\s*(?:<\/([A-Za-z]+)\s*>|<[A-Za-z]+(?:[^<>"']|"[^"]*"|'[^']*')*?(\/?)>)/y
  while (cursor < source.length && all.length < MAX_ELEMENTS) {
    token.lastIndex = cursor
    const match = token.exec(source)
    if (!match || match[0].length > 8192) break
    cursor = token.lastIndex
    const close = match[1]
    if (close) {
      if (close === "UI") { cursor -= match[0].length; break }
      if (stack.at(-1)?.type === close) stack.pop()
      else { invalid = true; problem ??= match[0].trim() }
      continue
    }
    const open = match[2] !== "/"
    const item = open && stack.length >= MAX_DEPTH ? undefined : parseElement(match[0].trim(), all, open)
    const parent = stack.at(-1)
    const reject = () => { invalid = true; problem ??= match[0].trim() }
    if (item && (item.type === "Message") !== (parent?.type === "Sequence")) { reject(); continue }
    if (item && (item.type === "Commit") !== (parent?.type === "Commits")) { reject(); continue }
    if (item?.type === "Commit" && parent?.type === "Commits" && !parent.actors.includes(item.branch)) { reject(); continue }
    if (item?.type === "Message" && parent?.type === "Sequence" && !(parent.actors.includes(item.from) && parent.actors.includes(item.to))) { reject(); continue }
    if (!item) { reject(); continue }
    all.push(item)
    ;(stack.at(-1)?.children ?? items).push(item)
    if (open) stack.push(item as ContainerSpec)
  }
  const rest = source.slice(cursor).trim()
  return {
    prefix: source.slice(0, cursor),
    items,
    problem: problem?.slice(0, 160),
    invalid: invalid || input.length > source.length || (done && (!all.length || stack.length > 0 || rest !== "</UI>")),
  }
}
