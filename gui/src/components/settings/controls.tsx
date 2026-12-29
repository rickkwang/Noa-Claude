import { Children, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ChevronDown } from "../../lib/icons"
import { PopupMenu, anchorBelow, type PopupMenuAnchor } from "../PopupMenu"

export const actionButton =
  "inline-flex h-7 shrink-0 items-center justify-center gap-bind rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-body text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--settings-fill-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/35 disabled:cursor-default disabled:opacity-40"

export const iconActionButton =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--settings-fill-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/35 disabled:cursor-default disabled:opacity-40"

export const primaryButton =
  "inline-flex h-7 shrink-0 items-center justify-center gap-bind rounded-[10px] border border-transparent bg-[var(--text-primary)] px-3 text-body font-medium text-[var(--bg-card)] transition-opacity enabled:hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/45 disabled:cursor-default disabled:opacity-40"

export const dangerButton =
  "inline-flex h-7 shrink-0 items-center justify-center gap-bind rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-body text-[var(--text-danger)] transition-colors enabled:hover:border-[var(--text-danger)]/40 enabled:hover:bg-[var(--text-danger)]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-danger)]/35 disabled:cursor-default disabled:opacity-40"

export const fieldInput =
  "w-full min-w-0 rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-body text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--sidebar-text-muted)] disabled:opacity-50"

export function Section({ title, children }: { title?: string; children: ReactNode }) {
  const rows = Children.toArray(children)
  return (
    // A settings group: a 40px header row above an outlined 16px-radius card whose dividers inset 16px.
    <section data-settings-label={title} className="flex flex-col">
      {title && <h3 className="flex min-h-10 items-center pb-2 text-balance text-body font-medium">{title}</h3>}
      <div className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[color-mix(in_srgb,var(--bg-card,#FFFFFF)_30%,transparent)]">
        {rows.map((row, i) => (
          <div key={i} className="relative">
            {/* A border, not a 1px fill: at fractional zoom a fill snaps to one or two device pixels by position. */}
            {i < rows.length - 1 && <div aria-hidden="true" className="pointer-events-none absolute inset-x-4 bottom-0 border-t border-[var(--divider-subtle)]" />}
            {row}
          </div>
        ))}
      </div>
    </section>
  )
}

export const settingsRowFrame = "flex min-h-12 items-center justify-between gap-group px-4 py-3"
export const settingsRowLabel = "text-chat-sm leading-[18px] font-medium"

export function Row({ label, description, icon, children }: { label: string; description?: ReactNode; icon?: ReactNode; children?: ReactNode }) {
  return (
    <div data-settings-label={label} className={settingsRowFrame}>
      <div className="flex min-w-0 flex-1 items-center gap-related">
        {icon}
        <div className="flex min-w-0 flex-1 flex-col gap-0">
          <span className={settingsRowLabel}>{label}</span>
          {description && <span className="min-w-0 text-caption leading-4 text-pretty break-words text-[var(--sidebar-text-muted)]">{description}</span>}
        </div>
      </div>
      {children}
    </div>
  )
}

export function NumberField({
  value,
  min,
  max,
  label,
  onChange,
}: {
  value: number
  min: number
  max: number
  label?: string
  onChange: (value: number) => void
}) {
  // Local draft so intermediate typing ("1" on the way to "12") is not rejected by the controlled value.
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = () => {
    const next = Number(draft)
    if (draft.trim() === "" || !Number.isFinite(next)) return setDraft(String(value))
    const clamped = Math.min(max, Math.max(min, Math.round(next)))
    setDraft(String(clamped))
    if (clamped !== value) onChange(clamped)
  }
  return (
    <div className="flex shrink-0 items-center gap-related">
      <input
        type="number"
        value={draft}
        min={min}
        max={max}
        step={1}
        aria-label={label}
        inputMode="numeric"
        onChange={(e) => {
          setDraft(e.target.value)
          // Spinner arrows and in-range typing apply at once; out-of-range text waits for blur to clamp.
          const next = Number(e.target.value)
          if (e.target.value.trim() !== "" && Number.isInteger(next) && next >= min && next <= max) onChange(next)
        }}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="h-7 w-16 rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-2 text-body tabular-nums text-[var(--text-primary)] outline-none transition-colors"
      />
      <span className="text-caption text-[var(--sidebar-text-muted)]">px</span>
    </div>
  )
}

// Commits on blur or Enter, so a half-typed value never applies.
export function TextField({ value, placeholder, label, disabled, onChange }: { value: string; placeholder?: string; label: string; disabled?: boolean; onChange: (value: string) => void }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <input
      type="text"
      value={draft}
      placeholder={placeholder}
      aria-label={label}
      disabled={disabled}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft.trim() !== value) onChange(draft.trim()) }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className="h-7 w-48 shrink-0 rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-body text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-tertiary)] disabled:opacity-40"
    />
  )
}

export function Slider({ value, label, onChange }: { value: number; label: string; onChange: (value: number) => void }) {
  return (
    <div className="flex h-9 min-w-[12rem] shrink-0 items-center gap-related">
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        className="noa-theme-slider"
      />
      <span className="w-9 text-end text-body tabular-nums">{value}</span>
    </div>
  )
}

export type SelectOption =
  | [string, string]
  | { value: string; label: string; triggerLabel?: string; leading?: ReactNode; searchText?: string }

function normalizeOption(option: SelectOption): { value: string; label: string; triggerLabel?: string; leading?: ReactNode; searchText?: string } {
  return Array.isArray(option)
    ? { value: option[0], label: option[1] }
    : option
}

export function Select({
  value,
  options,
  onChange,
  disabled,
  label,
  searchable,
  searchPlaceholder,
  triggerLeading,
  compact = false,
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  label?: string
  searchable?: boolean
  searchPlaceholder?: string
  triggerLeading?: ReactNode
  /** Tighter horizontal padding and smaller text for dense matrices. */
  compact?: boolean
}) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ anchor: PopupMenuAnchor; minWidth: number }>()
  const normalized = options.map(normalizeOption)
  const selected = normalized.find((opt) => opt.value === value) ?? normalized[0]
  const selectedLabel = selected?.triggerLabel ?? selected?.label ?? ""

  const toggle = () => {
    if (disabled) return
    if (menu) {
      setMenu(undefined)
      return
    }
    const el = triggerRef.current
    if (!el) return
    setMenu({
      anchor: anchorBelow(el),
      minWidth: Math.max(searchable ? 220 : 140, Math.round(el.getBoundingClientRect().width)),
    })
  }

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        disabled={disabled}
        onClick={toggle}
        className={`flex h-7 max-w-52 items-center justify-between ${compact ? "gap-bind pr-2 pl-3 text-chat-sm" : "gap-related pr-2 pl-3 text-body"} rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] text-left text-[var(--text-primary)] outline-none transition-colors enabled:hover:bg-[var(--settings-fill-hover)] focus-visible:border-[var(--accent-color)] focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/25 disabled:cursor-default disabled:opacity-40`}
      >
        {triggerLeading}
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown size="sm" className="shrink-0 text-[var(--sidebar-text-muted)]" />
      </button>
      {menu && (
        <PopupMenu
          anchor={menu.anchor}
          trigger={triggerRef.current}
          label={label ?? "Select option"}
          scrollable
          searchable={searchable}
          searchPlaceholder={searchPlaceholder}
          minWidth={menu.minWidth}
          onClose={() => setMenu(undefined)}
          entries={normalized.map((opt) => ({
            key: opt.value,
            label: opt.label,
            leading: opt.leading,
            searchText: opt.searchText ?? opt.label,
            checked: opt.value === value,
            onSelect: () => onChange(opt.value),
          }))}
        />
      )}
    </div>
  )
}

// A track with one thumb that slides to the selected segment. Options with an icon render icon-only.
export function Segmented({ value, options, onChange, fullWidth = false }: { value: string; options: [string, string, ReactNode?][]; onChange: (value: string) => void; fullWidth?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const prevValueRef = useRef(value)
  const [thumb, setThumb] = useState<{ left: number; width: number; animate: boolean } | null>(null)
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const measure = (animate: boolean) => {
      const active = root.querySelector<HTMLElement>("[aria-pressed=true]")
      if (!active) return setThumb(null)
      const rootRect = root.getBoundingClientRect()
      const activeRect = active.getBoundingClientRect()
      setThumb({ left: activeRect.left - rootRect.left, width: activeRect.width, animate })
    }
    const valueChanged = prevValueRef.current !== value
    prevValueRef.current = value
    measure(valueChanged)
    // A resize during the slide (a scrollbar appearing, say) keeps the slide rather than jumping to the end.
    const observer = new ResizeObserver(() => measure(valueChanged))
    observer.observe(root)
    return () => observer.disconnect()
  }, [value, options])
  return (
    <div ref={ref} className={`noa-segmented relative ${fullWidth ? "flex w-full min-w-0" : "inline-flex shrink-0"} h-7 items-stretch rounded-[10px] bg-[color-mix(in_srgb,var(--text-primary)_6%,transparent)] p-px [contain:layout_paint]`}>
      {thumb && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute bottom-px left-0 top-px rounded-[9px] bg-[var(--bg-card,#fff)] shadow-[inset_0_0_0_1px_var(--border-default),0_1px_2px_rgb(0_0_0/0.05)] will-change-transform ${thumb.animate ? "transition-[transform,width] duration-150 ease-out" : ""}`}
          style={{ width: thumb.width, transform: `translateX(${thumb.left}px)` }}
        />
      )}
      {options.map(([v, label, icon]) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          aria-pressed={value === v}
          aria-label={icon ? label : undefined}
          title={icon || fullWidth ? label : undefined}
          className={`relative z-[1] inline-flex items-center justify-center rounded-[9px] text-chat-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/40 ${fullWidth ? "min-w-0 flex-auto px-2" : icon ? "aspect-square" : "px-3"} ${
            value === v ? "text-[var(--text-primary)]" : "text-[var(--sidebar-text-muted)] hover:text-[var(--text-primary)]"
          }`}
        >
          {icon ?? (fullWidth ? <span className="truncate">{label}</span> : label)}
        </button>
      ))}
    </div>
  )
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (checked: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      disabled={disabled}
      aria-checked={checked}
      aria-label={label}
      title={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-8 shrink-0 items-center rounded-full transition-colors duration-150 ease-[cubic-bezier(0,0,0.2,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-color)]/40 ${checked ? "bg-[var(--accent-color)]" : "bg-[var(--settings-switch-off,#D8D6CF)]"}`}
    >
      <span
        aria-hidden="true"
        className={`size-4 rounded-full bg-white shadow-sm will-change-transform transition-transform duration-150 ease-[cubic-bezier(0,0,0.2,1)] ${checked ? "translate-x-[14px]" : "translate-x-[2px]"}`}
      />
    </button>
  )
}
