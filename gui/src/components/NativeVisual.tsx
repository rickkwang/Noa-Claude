import { diffWordsWithSpace } from "diff"
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react"
import { compileVisual, isNativeVisual, type ElementSpec, type Program } from "../../../src/tools/ShowWidgetTool/visualProgram"

type Edits = Record<string, number>
export const VisualSession = createContext<Map<string, Edits> | null>(null)
export function createVisualSession() {
  return new Map<string, Edits>()
}

const pill = "min-h-8 min-w-8 cursor-pointer rounded-full border border-[var(--border-default)] text-sm text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] disabled:cursor-default disabled:opacity-40 aria-pressed:border-transparent aria-pressed:bg-[var(--text-primary)] aria-pressed:text-[var(--bg-primary)]"

function Comparison({ item, mode, select }: { item: Extract<ElementSpec, { type: "Diff" }>; mode: number; select: (value: number) => void }) {
  const parts = useMemo(() => diffWordsWithSpace(item.before, item.after, { maxEditLength: 512 }), [item])
  const versions = ["Diff", "Original", "Revised"]
  return <div className="space-y-2">
    <div role="group" aria-label="Document view" className="flex flex-wrap gap-0.5 text-[13px] font-medium">
      {versions.map((name, index) => <button key={name} type="button" aria-pressed={mode === index} onClick={() => select(index)}
        className="cursor-pointer rounded-full px-3 py-1 hover:bg-[var(--fill-hover)] aria-pressed:bg-[var(--fill-active)]">{name}</button>)}
    </div>
    <div className="whitespace-pre-wrap">{mode === 1 ? item.before : mode === 2 ? item.after :
      parts ? parts.map((part, i) => part.added ? <ins key={i} className="rounded-sm bg-green-600/15 no-underline [del+&]:ms-1">{part.value}</ins> : part.removed ? <del key={i}>{part.value}</del> : part.value)
        : <><del>{item.before}</del><br /><ins className="rounded-sm bg-green-600/15 no-underline">{item.after}</ins></>}</div>
    {mode === 0 && item.before !== item.after && <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]"><del>Removed</del><span className="flex items-center gap-1"><span className="size-3 rounded-sm bg-green-600/20" />Added</span></div>}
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
  return <div role="group" aria-label={label} className="space-y-3">
    <div className="font-semibold">{label}</div>
    <div className="grid grid-cols-[auto_1fr] gap-x-3 pt-2 pe-2 text-xs">
      <div className="relative grid max-w-16 text-end text-[var(--text-secondary)]">
        {tickLabels.map((tick, i) => <span key={i} className="relative col-start-1 row-start-1 h-fit -translate-y-1/2" style={{ top: `${tickY(i)}%` }}>{tick}</span>)}
      </div>
      <div className="relative h-28">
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
      <div className="col-start-2 mt-3 flex justify-between gap-3 text-[var(--text-secondary)]"><span>{labels[0]}</span><span>{labels.at(-1)}</span></div>
    </div>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><div className="text-xs text-[var(--text-secondary)]">Selected</div><output className="text-base font-semibold">{labels[index]} · {values[index]} {unit}</output></div>
      <div className="text-end"><div className="text-xs text-[var(--text-secondary)]">Versus {labels[0]}</div><span className="font-medium">{Number(delta) > 0 ? "+" : ""}{delta} {unit}</span></div>
    </div>
    <div className="flex flex-wrap gap-0.5" role="group" aria-label="Select data point">
      {values.slice(first, first + 8).map((_, offset) => {
        const i = first + offset
        return <button key={i} type="button" className={`${pill} flex-1`} aria-pressed={i === index} aria-label={`Point ${i + 1}: ${labels[i]}`} onClick={() => select(i)}>{i + 1}</button>
      })}
    </div>
  </div>
}

export function useVisual(callId: string, code: string, done: boolean) {
  const previous = useRef<Program | undefined>(undefined)
  const program = useMemo(() => isNativeVisual(code) ? compileVisual(code, done, previous.current) : undefined, [code, done])
  useLayoutEffect(() => { previous.current = program }, [program])
  const session = useContext(VisualSession)
  const [snapshot, setSnapshot] = useState<{ session: typeof session; edits: Edits }>(() => ({ session, edits: session?.get(callId) ?? {} }))
  // Virtual rows unmount offscreen. Keep only user edits, scoped to this transcript.
  if (snapshot.session !== session) setSnapshot({ session, edits: session?.get(callId) ?? {} })
  const { edits } = snapshot
  if (!program) return code.trim() && "<UI>".startsWith(code.trim()) && !done ? <div aria-busy="true" /> : null
  const sliders = new Map<string, number>()
  return <div className="space-y-4 [overflow-wrap:anywhere] tabular-nums">
    {program.items.map(item => {
      const key = `${item.type}:${item.id}`
      const select = (value: number) => {
        const next = { ...edits, [key]: value }
        session?.set(callId, next)
        setSnapshot({ session, edits: next })
      }
      switch (item.type) {
        case "Text": return <div key={key}>{item.value}</div>
        case "Slider": {
          const value = Math.max(item.min, Math.min(item.max, edits[key] ?? item.value))
          sliders.set(item.id, value)
          return <div key={key}><div className="flex flex-wrap items-center justify-between gap-2 font-semibold"><span>{item.label}</span>
            <div className="flex items-center gap-2">
              <button type="button" className={`${pill} px-3`} aria-label={`Decrease ${item.label}`} disabled={value === item.min} onClick={() => select(value - 1)}>−</button>
              <output className="min-w-9 text-center text-lg">{value}</output>
              <button type="button" className={`${pill} px-3`} aria-label={`Increase ${item.label}`} disabled={value === item.max} onClick={() => select(value + 1)}>+</button>
            </div>
          </div>
            <input type="range" aria-label={item.label} min={item.min} max={item.max} value={value} onChange={e => select(e.target.valueAsNumber)} className="mt-2 block h-6 w-full cursor-pointer touch-pan-y appearance-none rounded-full bg-[color-mix(in_srgb,currentColor_6%,transparent)] px-0.5 [&::-webkit-slider-thumb]:size-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-black/10 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm" /></div>
        }
        case "Metric": {
          const { digits, places } = decimal(item.factor)
          const value = displayDecimal(digits * BigInt(item.from ? sliders.get(item.from)! : 1), places)
          return <div key={key} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-[var(--border-default)] pt-2 font-semibold"><span>{item.label}</span><output className="text-base">{value} {item.unit}</output></div>
        }
        case "Diff": return <Comparison key={key} item={item} mode={edits[key] ?? 0} select={select} />
        case "Trend": return <Trend key={key} item={item} index={Math.min(edits[key] ?? Infinity, item.values.length - 1)} select={select} />
      }
    })}
    {program.invalid && <div role="status" className="text-sm text-[var(--text-secondary)]">Some content could not be displayed.</div>}
  </div>
}
