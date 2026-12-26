import { diffWordsWithSpace } from "diff"
import { createContext, useContext, useMemo, useState, type ReactNode } from "react"
import { compileVisual, isNativeVisual, type ElementSpec } from "../../../src/tools/ShowWidgetTool/visualProgram"

type Edits = Record<string, number>

const TONE = {
  neutral: "border-[var(--border-default)] bg-[var(--fill-hover)]",
  accent: "border-[color-mix(in_srgb,var(--accent-color)_45%,transparent)] bg-[color-mix(in_srgb,var(--accent-color)_10%,transparent)]",
  success: "border-green-600/40 bg-green-600/10",
  warning: "border-amber-500/40 bg-amber-500/10",
  danger: "border-red-600/40 bg-red-600/10",
  muted: "border-dashed border-[var(--border-default)] text-[var(--text-secondary)]",
}
const BAR = { neutral: "bg-[var(--text-secondary)]", accent: "bg-[var(--accent-color)]", success: "bg-green-600", warning: "bg-amber-500", danger: "bg-red-600", muted: "bg-[var(--text-tertiary,var(--text-secondary))]" }
export const VisualSession = createContext<Map<string, Edits> | null>(null)
export function createVisualSession() {
  return new Map<string, Edits>()
}

const pill = "min-h-8 cursor-pointer rounded-full border border-[var(--border-default)] text-body text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] disabled:cursor-default disabled:opacity-40 aria-pressed:border-transparent aria-pressed:bg-[var(--text-primary)] aria-pressed:text-[var(--bg-primary)]"

function Comparison({ item, mode, select }: { item: Extract<ElementSpec, { type: "Diff" }>; mode: number; select: (value: number) => void }) {
  const parts = useMemo(() => diffWordsWithSpace(item.before, item.after, { maxEditLength: 512 }), [item])
  const versions = ["Diff", "Original", "Revised"]
  return <div className="space-y-related">
    <div role="group" aria-label="Document view" className="flex flex-wrap gap-bind text-chat-sm font-medium">
      {versions.map((name, index) => <button key={name} type="button" aria-pressed={mode === index} onClick={() => select(index)}
        className="cursor-pointer rounded-full px-3 py-1 hover:bg-[var(--fill-hover)] aria-pressed:bg-[var(--fill-active)]">{name}</button>)}
    </div>
    <div className="whitespace-pre-wrap">{mode === 1 ? item.before : mode === 2 ? item.after :
      parts ? parts.map((part, i) => part.added ? <ins key={i} className="rounded-sm bg-green-600/15 no-underline [del+&]:ms-1">{part.value}</ins> : part.removed ? <del key={i}>{part.value}</del> : part.value)
        : <><del>{item.before}</del><br /><ins className="rounded-sm bg-green-600/15 no-underline">{item.after}</ins></>}</div>
    {mode === 0 && item.before !== item.after && <div className="flex items-center gap-stack text-caption text-[var(--text-secondary)]"><del>Removed</del><span className="flex items-center gap-bind"><span className="size-3 rounded-sm bg-green-600/20" />Added</span></div>}
  </div>
}

// Calculate with the displayed decimals, avoiding cancellation on a large baseline.
function decimal(value: number) {
  const [mantissa, exponent = "0"] = String(value).split("e")
  const [whole, fraction = ""] = mantissa!.split(".")
  return { digits: BigInt(whole! + fraction), places: fraction.length - Number(exponent) }
}

function displayDecimal(digits: bigint, places: number) {
  return places === 0 ? String(digits) : String(Number(`${digits}e${-places}`))
}

function difference(value: number, base: number) {
  const a = decimal(value), b = decimal(base)
  const places = Math.max(0, a.places, b.places)
  const scaled = (n: ReturnType<typeof decimal>) => n.digits * 10n ** BigInt(places - n.places)
  return displayDecimal(scaled(a) - scaled(b), places)
}

function Trend({ item, index, select }: { item: Extract<ElementSpec, { type: "Trend" }>; index: number; select: (value: number) => void }) {
  const { values, labels, label, unit } = item
  const high = Math.max(...values), low = Math.min(...values), span = high - low
  const dense = values.length > 8
  const point = (i: number) => ({ x: 100 * i / (values.length - 1), y: span ? 100 * (1 - (values[i]! - low) / span) : 50 })
  const middle = low + span / 2
  const ticks = !span ? [low] : middle > low && middle < high ? [high, middle, low] : [high, low]
  const tickY = (i: number) => ticks.length === 1 ? 50 : i * 100 / (ticks.length - 1)
  const rounded = ticks.map(n => Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15))))
  const tickLabels = new Set(rounded).size === ticks.length ? rounded : ticks.map(String)
  const delta = difference(values[index]!, values[0]!)
  const first = Math.max(0, Math.min(index - 3, values.length - 8))
  return <div role="group" aria-label={label} className="space-y-stack">
    <div className="font-semibold">{label}</div>
    <div className="grid grid-cols-[auto_1fr] gap-x-related pt-2 pe-2 text-caption">
      <div className="relative grid max-w-16 text-end text-[var(--text-secondary)]">
        {tickLabels.map((tick, i) => <span key={i} className="relative col-start-1 row-start-1 h-fit -translate-y-1/2" style={{ top: `${tickY(i)}%` }}>{tick}</span>)}
      </div>
      <div className="relative h-56">
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className="size-full overflow-visible">
        {ticks.map((_, i) => <line key={i} x2="100" y1={tickY(i)} y2={tickY(i)} stroke="currentColor" strokeOpacity="0.12" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />)}
        <polyline fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" points={values.map((_, i) => `${point(i).x},${point(i).y}`).join(" ")} />
      </svg>
      {dense ? <>
        <span className="absolute size-2 -translate-1/2 rounded-full bg-current ring-1 ring-offset-2 ring-offset-[var(--bg-primary)]" style={{ left: `${point(index).x}%`, top: `${point(index).y}%` }} />
        <input type="range" min={0} max={values.length - 1} value={index} aria-label={`Explore ${label}`} aria-valuetext={`${labels[index]}: ${values[index]} ${unit}`}
          onChange={e => select(e.target.valueAsNumber)}
          className="absolute inset-0 size-full cursor-ew-resize touch-pan-y appearance-none bg-transparent focus-visible:outline-2 [&::-webkit-slider-thumb]:size-px [&::-webkit-slider-thumb]:appearance-none" />
      </> : values.map((value, i) => <button key={i} type="button" aria-label={`${labels[i]}: ${value} ${unit}`} aria-pressed={i === index} onClick={() => select(i)}
        style={{ left: `${point(i).x}%`, top: `${point(i).y}%` }}
        className="group absolute grid size-6 -translate-1/2 cursor-pointer place-items-center"><span className="size-2 rounded-full border border-[var(--bg-primary)] bg-current group-hover:ring-1 group-aria-pressed:ring-1 group-aria-pressed:ring-offset-2 group-aria-pressed:ring-offset-[var(--bg-primary)]" /></button>)}
      </div>
      <div className="col-start-2 mt-3 flex justify-between gap-stack text-[var(--text-secondary)]"><span>{labels[0]}</span><span>{labels.at(-1)}</span></div>
    </div>
    <div className="flex flex-wrap items-start justify-between gap-related">
      <div><div className="text-caption text-[var(--text-secondary)]">Selected</div><output className="text-heading font-semibold">{labels[index]} · {values[index]} {unit}</output></div>
      <div className="text-end"><div className="text-caption text-[var(--text-secondary)]">Versus {labels[0]}</div><span className="font-medium">{Number(delta) > 0 ? "+" : ""}{delta} {unit}</span></div>
    </div>
    <div className="flex flex-wrap gap-bind" role="group" aria-label="Select data point">
      {values.slice(first, first + 8).map((_, offset) => {
        const i = first + offset
        return <button key={i} type="button" className={`${pill} min-w-7 flex-1`} aria-pressed={i === index} aria-label={`Point ${i + 1}: ${labels[i]}`} onClick={() => select(i)}>{i + 1}</button>
      })}
    </div>
  </div>
}

export function useVisual(callId: string, code: string, done: boolean) {
  const program = useMemo(() => isNativeVisual(code) ? compileVisual(code, done) : undefined, [code, done])
  const session = useContext(VisualSession)
  const [snapshot, setSnapshot] = useState<{ session: typeof session; edits: Edits }>(() => ({ session, edits: session?.get(callId) ?? {} }))
  // Virtual rows unmount offscreen. Keep only user edits, scoped to this transcript.
  if (snapshot.session !== session) setSnapshot({ session, edits: session?.get(callId) ?? {} })
  const { edits } = snapshot
  if (!program) return code.trim() && "<UI>".startsWith(code.trim()) && !done ? <div aria-busy="true" /> : null
  const sliders = new Map<string, number>()
  // Components without an id are keyed by position; only stateful ones need ids.
  const render = (item: ElementSpec, path: string, layout: "row" | "column" | "grid"): ReactNode => {
      const key = item.id ? `${item.type}:${item.id}` : `${item.type}@${path}`
      const children = "children" in item ? item.children : []
      const nested = (next: "row" | "column" | "grid") => children.map((child, i) => render(child, `${path}.${i}`, next))
      const select = (value: number) => {
        const next = { ...edits, [key]: value }
        session?.set(callId, next)
        setSnapshot({ session, edits: next })
      }
      switch (item.type) {
        case "Row": return <div key={key} className="flex flex-wrap items-center gap-related">{nested("row")}</div>
        case "Column": return <div key={key} className="flex flex-col gap-related">{nested("column")}</div>
        case "Card": return <section key={key} className={`${layout === "row" ? "min-w-[min(100%,8rem)]" : "min-w-0"} flex-1 space-y-related self-stretch rounded-xl border border-[var(--border-default)] p-inset-compact`}>
          {item.title && <h4 className="text-body font-semibold">{item.title}</h4>}{nested("column")}</section>
        case "Grid": {
          const labelCol = item.children.length > 0 && item.children.every((child, i) => i % item.columns !== 0 || child.type === "Text")
          const gridTemplateColumns = labelCol ? `minmax(0, auto) repeat(${item.columns - 1}, minmax(0, 1fr))` : `repeat(${item.columns}, minmax(0, 1fr))`
          return <div key={key} className="grid gap-x-stack gap-y-related text-body" style={{ gridTemplateColumns }}>{nested("grid")}</div>
        }
        case "Node": return <div key={key} className={`w-fit rounded-lg border px-3 py-2 ${TONE[item.tone ?? "neutral"]}`}>
          <div className="text-body font-medium">{item.label}</div>{item.sub && <div className="text-caption text-[var(--text-secondary)]">{item.sub}</div>}</div>
        case "Arrow": return layout !== "column"
          ? <div key={key} className="flex min-w-12 flex-col items-center text-caption text-[var(--text-secondary)]">{item.label && <span>{item.label}</span>}<span aria-hidden="true" className="text-heading leading-none">⟶</span></div>
          : <div key={key} className="flex items-center gap-related ps-4 text-caption text-[var(--text-secondary)]"><span aria-hidden="true" className="text-heading leading-none">↓</span>{item.label && <span>{item.label}</span>}</div>
        case "Sequence": {
          const column = (actor: string) => item.actors.indexOf(actor)
          const messages = item.children.flatMap(child => child.type === "Message" ? [child] : [])
          return <div key={key} className="grid min-w-0 flex-1 gap-y-bind text-body" style={{ gridTemplateColumns: `repeat(${item.actors.length * 2}, minmax(0, 1fr))` }}>
            {item.actors.map((actor, index) => <div key={`a${index}`} className="mx-1 truncate rounded-lg border border-[var(--border-default)] bg-[var(--fill-hover)] px-2 py-1 text-center font-medium" style={{ gridColumn: `${index * 2 + 1} / span 2`, gridRow: 1 }}>{actor}</div>)}
            {item.actors.map((_, index) => <div key={`l${index}`} aria-hidden="true" className="mx-auto w-px bg-[var(--border-default)]" style={{ gridColumn: `${index * 2 + 1} / span 2`, gridRow: `2 / ${messages.length + 2}` }} />)}
            {messages.map((message, index) => {
              const from = column(message.from), to = column(message.to)
              return <div key={`m${index}`} className="flex flex-col items-center px-1 text-caption" style={{ gridColumn: `${Math.min(from, to) * 2 + 2} / ${Math.max(from, to) * 2 + 2}`, gridRow: index + 2 }}>
                {message.label && <span className="max-w-full text-center break-words">{message.label}</span>}
                <span className="sr-only">{`${message.from} → ${message.to}`}</span><span aria-hidden="true" className="flex w-full items-center text-[var(--text-secondary)]">{to < from && <span aria-hidden="true">◀</span>}<span className="h-px flex-1 bg-current" />{to > from && <span aria-hidden="true">▶</span>}</span></div>
            })}</div>
        }
        case "Commits": {
          const commits = item.children.flatMap(child => child.type === "Commit" ? [child] : [])
          return <div key={key} className="grid min-w-0 flex-1 gap-y-related text-body" style={{ gridTemplateColumns: `repeat(${item.actors.length}, minmax(0, 1fr))` }}>
            {item.actors.map((branch, index) => <div key={`b${index}`} className="truncate px-1 text-center text-caption font-medium text-[var(--text-secondary)]" style={{ gridColumn: index + 1, gridRow: 1 }}>{branch}</div>)}
            {item.actors.map((_, index) => <div key={`l${index}`} aria-hidden="true" className="mx-auto w-0.5 rounded bg-[var(--border-default)]" style={{ gridColumn: index + 1, gridRow: `2 / ${commits.length + 2}` }} />)}
            {commits.map((commit, index) => <div key={`c${index}`} className="z-[1] mx-auto max-w-full rounded-full bg-[var(--bg-primary)]" style={{ gridColumn: item.actors.indexOf(commit.branch) + 1, gridRow: index + 2 }}>
              <div className={`rounded-full border px-2 py-1 text-center ${TONE[commit.tone ?? "neutral"]}`}>
                <span className="font-medium">{commit.label}</span>{commit.sub && <span className="ms-1 text-caption text-[var(--text-secondary)]">{commit.sub}</span>}
              </div>
            </div>)}</div>
        }
        case "Commit":
        case "Message": return null
        case "Bar": return <div key={key} className={`${layout === "row" ? "min-w-[min(100%,8rem)]" : "min-w-0"} flex-1 text-body`}>
          <div className="flex justify-between gap-related"><span>{item.label}</span><span className="tabular-nums text-[var(--text-secondary)]">{item.value}{item.max === 100 ? "%" : ` / ${item.max}`}</span></div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--border-default)]"><div className={`h-full rounded-full ${BAR[item.tone ?? "accent"]}`} style={{ width: `${(item.value / item.max) * 100}%` }} /></div></div>
        case "Text": return <div key={key} className={item.tone === "strong" ? "font-semibold" : item.tone === "muted" ? "text-[var(--text-secondary)]" : undefined}>{item.value}</div>
        case "Slider": {
          const value = Math.max(item.min, Math.min(item.max, edits[key] ?? item.value))
          sliders.set(item.id, value)
          return <div key={key}><div className="flex flex-wrap items-center justify-between gap-related font-semibold"><span>{item.label}</span>
            <div className="flex items-center gap-related">
              <button type="button" className={`${pill} min-w-8 px-3`} aria-label={`Decrease ${item.label}`} disabled={value === item.min} onClick={() => select(value - 1)}>−</button>
              <output className="min-w-9 text-center text-heading-sm">{value}</output>
              <button type="button" className={`${pill} min-w-8 px-3`} aria-label={`Increase ${item.label}`} disabled={value === item.max} onClick={() => select(value + 1)}>+</button>
            </div>
          </div>
            <input type="range" aria-label={item.label} min={item.min} max={item.max} value={value} onChange={e => select(e.target.valueAsNumber)} className="mt-2 block h-6 w-full cursor-pointer touch-pan-y appearance-none rounded-full bg-[color-mix(in_srgb,currentColor_6%,transparent)] px-0.5 [&::-webkit-slider-thumb]:size-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-black/10 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm" /></div>
        }
        case "Metric": {
          const { digits, places } = decimal(item.factor)
          const value = displayDecimal(digits * BigInt(item.from ? sliders.get(item.from)! : 1), places)
          return <div key={key} className="flex flex-wrap items-baseline justify-between gap-related border-t border-[var(--border-default)] pt-2 font-semibold"><span>{item.label}</span><output className="text-heading">{value} {item.unit}</output></div>
        }
        case "Diff": return <Comparison key={key} item={item} mode={edits[key] ?? 0} select={select} />
        case "Trend": return <Trend key={key} item={item} index={Math.min(edits[key] ?? Infinity, item.values.length - 1)} select={select} />
      }
  }
  return <div className="space-y-stack [overflow-wrap:anywhere] tabular-nums">
    {program.items.map((item, i) => render(item, String(i), "column"))}
    {program.invalid && <div role="status" className="text-body text-[var(--text-secondary)]">Some content could not be displayed.</div>}
  </div>
}
