// The tool and the renderer share the same small XML subset. No expressions or
// event handlers are evaluated, and quoted attribute whitespace is preserved.
export type ElementSpec =
  | { type: "Slider"; id: string; label: string; min: number; max: number; value: number }
  | { type: "Metric"; id: string; label: string; factor: number; unit: string; from?: string }
  | { type: "Text"; id: string; value: string }
  | { type: "Diff"; id: string; before: string; after: string }
  | { type: "Trend"; id: string; label: string; values: number[]; labels: string[]; unit: string }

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

function parseElement(tag: string, prior: ElementSpec[]): ElementSpec | undefined {
  const type = /^<([A-Za-z]+)/.exec(tag)?.[1]
  if (!type) return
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
  if (tag.slice(cursor).trim() !== "/>") return
  const { id, label, unit = "", value, from, before, after } = props
  if (!id || !/^[a-zA-Z][\w-]{0,63}$/.test(id) || prior.some(item => item.id === id)) return
  const only = (...keys: string[]) => Object.keys(props).every(key => key === "id" || keys.includes(key))
  switch (type) {
    case "Text":
      if (value && only("value")) return { type, id, value }
      break
    case "Slider": {
      const min = number(props.min), max = number(props.max), initial = number(value)
      if (label && only("label", "min", "max", "value") && [min, max, initial].every(Number.isSafeInteger) && min < max && initial >= min && initial <= max)
        return { type, id, label, min, max, value: initial }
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
      if (before !== undefined && after !== undefined && only("before", "after")) return { type, id, before, after }
      break
    case "Trend": {
      const values = props.values?.split(",").map(number)
      if (!label || !only("label", "values", "labels", "unit") || !values || values.length < 2 || values.length > 100 || !values.every(Number.isFinite)) return
      const labels = props.labels?.split(",") ?? values.map((_, i) => String(i + 1))
      if (labels.length === values.length && Number.isFinite(Math.max(...values) - Math.min(...values))) return { type, id, label, values, labels, unit }
    }
  }
}

export function isNativeVisual(code: string) {
  return code.trimStart().startsWith("<UI>")
}

export type Program = { prefix: string; items: ElementSpec[]; invalid: boolean }

// Keep the last committed prefix. A corrected final tool input may replace it.
export function compileVisual(code: string, done: boolean, previous?: Program): Program {
  const input = code.trimStart()
  const source = input.slice(0, 32768)
  const reuse = previous && source.startsWith(previous.prefix) ? previous : undefined
  const items = reuse ? [...reuse.items] : []
  let cursor = reuse?.prefix.length ?? 4 // <UI>
  let invalid = reuse?.invalid ?? false
  const tag = /\s*<[A-Za-z]+(?:[^<>"']|"[^"]*"|'[^']*')*?\/>/y
  while (cursor < source.length && cursor < 32768 && items.length < 64) {
    tag.lastIndex = cursor
    const match = tag.exec(source)
    if (!match || match[0].length > 8192) break
    const item = parseElement(match[0].trim(), items)
    if (item) items.push(item)
    else invalid = true
    cursor = tag.lastIndex
  }
  return { prefix: source.slice(0, cursor), items, invalid: invalid || input.length > source.length || (done && (!items.length || source.slice(cursor).trim() !== "</UI>")) }
}
