import { useEffect, useState, type ReactNode } from "react"
import type { ContextUsage } from "../agent/protocol"
import type { CommandCard as CommandCardData } from "../agent/reducer"
import { Check, Copy } from "../lib/icons"
import { ContextUsageCard } from "./ContextUsageCard"
import { StatsPanel } from "./StatsPanel"

export function compactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1000) return `${+(tokens / 1000).toFixed(1)}K`
  return String(tokens)
}

// Accent while there is room, warning from 75% and danger from 90%.
export function usageColor(percentage: number) {
  return percentage >= 90 ? "var(--ring-danger)" : percentage >= 75 ? "var(--ring-warning)" : "var(--accent-color, #3b7ddd)"
}

export function contextSummary(usage: ContextUsage): string {
  const over = usage.totalTokens - usage.maxTokens
  return `${compactTokens(usage.totalTokens)} / ${compactTokens(usage.maxTokens)} (${over > 0 ? `${compactTokens(over)} over limit` : `${Math.round(usage.percentage)}%`})`
}

export function UsageBar({ percentage, label }: { percentage: number; label: string }) {
  const pct = Math.min(100, Math.max(0, percentage))
  return (
    <span role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} className="block h-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--text-primary)_12%,transparent)]">
      <span className="block h-full rounded-full transition-[width]" style={{ width: `${pct}%`, background: usageColor(pct) }} />
    </span>
  )
}

export function formatReset(epochSeconds: number, withDay: boolean): string {
  const date = new Date(epochSeconds * 1000)
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return withDay ? `${date.toLocaleDateString([], { weekday: "short" })} ${time}` : `at ${time}`
}

const PLAN_WINDOWS = [["five_hour", "5-hour limit"], ["seven_day", "Weekly limit"]] as const

export function hasPlanUsage(usage?: ContextUsage): boolean {
  return !!(usage?.rateLimits?.five_hour || usage?.rateLimits?.seven_day || usage?.rateLimitsError)
}

// One row per plan window: its name and share used, a bar, and when it resets.
export function PlanUsageRows({ usage, rowClassName = "" }: { usage?: ContextUsage; rowClassName?: string }) {
  return (
    <>
      {PLAN_WINDOWS.map(([key, label]) => {
        const window = usage?.rateLimits?.[key]
        if (!window) return null
        const pct = window.utilization * 100
        return (
          <span key={key} className={`flex flex-col gap-bind ${rowClassName}`}>
            <span className="flex items-baseline justify-between gap-stack">
              <span>{label}</span>
              <span className="text-[var(--sidebar-text-muted)]">{Math.round(pct)}% used</span>
            </span>
            <UsageBar percentage={pct} label={label} />
            <span className="text-[var(--sidebar-text-muted)]">Resets {formatReset(window.resets_at, key === "seven_day")}</span>
          </span>
        )
      })}
      {usage?.rateLimitsError && <span className={`text-[var(--sidebar-text-muted)] ${rowClassName}`}>{usage.rateLimitsError}</span>}
    </>
  )
}

function CopyText({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => undefined)}
      className="flex size-6 items-center justify-center rounded-md text-[var(--sidebar-text-muted)] transition-colors hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
    >
      {copied ? <Check size="sm" /> : <Copy size="sm" />}
    </button>
  )
}

// A bordered card with a title row; the transcript shows one for each command the app answers itself.
function Frame({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div data-command-card="" className="flex w-[520px] max-w-full flex-col gap-stack rounded-lg p-inset-card font-ui text-caption tabular-nums text-[var(--text-primary)] shadow-[0_0_0_1px_var(--border-default)]">
      <span className="flex min-h-6 items-center justify-between gap-stack">
        <span>{title}</span>
        {action}
      </span>
      {children}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex items-baseline justify-between gap-stack">
      <span className="shrink-0 text-[var(--sidebar-text-muted)]">{label}</span>
      <span className="min-w-0 truncate text-end" title={value}>{value}</span>
    </span>
  )
}

export function CommandCardView({ card }: { card: CommandCardData }) {
  if (card.kind === "status") {
    const report = card.groups.map((group) => [group.label, ...group.rows.map((row) => `${row.label}: ${row.value}`)].join("\n")).join("\n\n")
    return (
      <Frame title="Session info" action={<CopyText text={report} label="Copy session info" />}>
        <div className="flex flex-col gap-stack">
          {card.groups.map((group) => (
            <div key={group.label} className="flex flex-col gap-related">
              <span className="font-medium">{group.label}</span>
              {group.rows.map((row) => <Row key={row.label} label={row.label} value={row.value} />)}
            </div>
          ))}
        </div>
      </Frame>
    )
  }
  if (card.kind === "usage") {
    return (
      <Frame title="Plan usage limits">
        {hasPlanUsage(card.usage)
          ? <div className="flex flex-col gap-stack"><PlanUsageRows usage={card.usage} /></div>
          : <span className="text-[var(--sidebar-text-muted)]">Plan usage unavailable</span>}
      </Frame>
    )
  }
  if (card.kind === "context") {
    return (
      <Frame title="Context window" action={<span className="text-[var(--sidebar-text-muted)]">{contextSummary(card.usage)}</span>}>
        {card.usage.categories?.length
          ? <div className="-mx-2"><ContextUsageCard usage={card.usage} inPopover /></div>
          : <UsageBar percentage={card.usage.percentage} label="Context window" />}
      </Frame>
    )
  }
  return (
    <Frame title="Activity">
      <StatsPanel />
    </Frame>
  )
}
