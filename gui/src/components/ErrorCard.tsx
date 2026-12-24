import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { AlertTriangle, Check, ChevronRight, Copy, Gauge } from "../lib/icons"
import { AGENT_EXITED_MID_TURN } from "../agent/reducer"

export interface ErrorCopy {
  icon: "warning" | "usage"
  headline: string
  hint: string
  // Sending the same message again can succeed.
  retry: boolean
}

// The raw failure becomes the details; the card leads with what happened and what to do next.
const KINDS: [RegExp, ErrorCopy][] = [
  [new RegExp(`^${AGENT_EXITED_MID_TURN}`), { icon: "warning", headline: "Noa stopped before finishing", hint: "Try again to restart Noa and pick up where you left off.", retry: true }],
  [/\brun \/login\b|not logged in|failed to authenticate|invalid (?:x-)?api[ _-]?key|\b401\b|unauthorized|token (?:has been )?revoked/i, { icon: "warning", headline: "Couldn’t verify your sign-in", hint: "Sign in again or check your API key in Settings, then send your message again.", retry: false }],
  [/credit balance|insufficient_quota|billing|payment required|\b402\b/i, { icon: "usage", headline: "Out of credits", hint: "Add credits or switch to another provider, then try again.", retry: true }],
  [/usage limit|rate[ _-]?limit|too many requests|\b429\b|quota/i, { icon: "usage", headline: "Usage limit reached", hint: "Try again after your limit resets, or switch to another model.", retry: true }],
  [/overloaded|\b529\b|high demand|capacity/i, { icon: "warning", headline: "API overloaded", hint: "Try again in a moment, or switch to a different model.", retry: true }],
  [/prompt is too long|context (?:window|length)|maximum context|too many tokens/i, { icon: "warning", headline: "Ran out of context on this turn", hint: "Run /compact or start a new task, then send your message again.", retry: false }],
  [/connection error|econnrefused|econnreset|enotfound|etimedout|fetch failed|socket hang up|network|timed out/i, { icon: "warning", headline: "Couldn’t reach the API", hint: "Check your connection and try again.", retry: true }],
]
const FALLBACK: ErrorCopy = { icon: "warning", headline: "Something went wrong", hint: "Something went wrong while Noa was working, so some work may be unfinished. Try again in a moment.", retry: true }

export function describeError(text: string): ErrorCopy {
  return KINDS.find(([pattern]) => pattern.test(text))?.[1] ?? FALLBACK
}

function ErrorIcon({ icon }: { icon: ErrorCopy["icon"] }) {
  const Icon = icon === "usage" ? Gauge : AlertTriangle
  return <span className="flex h-5 shrink-0 items-center text-[var(--text-danger)]"><Icon size="sm" /></span>
}

// The latest failure, still waiting on the user.
export function ErrorCard({ headline, hint, icon = "warning", details, onRetry, className = "" }: {
  headline: string
  hint?: string
  icon?: ErrorCopy["icon"]
  details?: string
  onRetry?: () => void
  className?: string
}) {
  return (
    <div role="alert" data-error-card="" className={`flex min-w-[min(480px,100%)] max-w-full flex-col rounded-xl border border-[var(--border-default)] font-ui text-[length:var(--font-text-md-size)] leading-5 ${className || "w-fit"}`}>
      <div className="flex items-start gap-related px-4 pt-4 last:pb-4">
        <ErrorIcon icon={icon} />
        <span className="min-w-0 grow break-words font-medium text-[var(--text-primary)]">{headline}</span>
      </div>
      {hint && <p className="m-0 break-words px-4 pt-1 text-[var(--text-secondary)] last:pb-4">{hint}</p>}
      {details && <ErrorDetails text={details} className="mx-4 mt-3 last:mb-4" />}
      {onRetry && (
        <div className="flex flex-wrap gap-related p-4">
          <button type="button" onClick={onRetry} className="noa-approval-button noa-press border border-[var(--border-default)] bg-transparent text-[var(--text-primary)] hover:bg-[var(--fill-hover)]">
            Retry
          </button>
        </div>
      )}
    </div>
  )
}

// A failure the conversation has moved past keeps one quiet line.
export function ErrorMarker({ headline, icon = "warning", details }: { headline: string; icon?: ErrorCopy["icon"]; details: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-error-marker="" className="flex w-full max-w-[480px] flex-col items-start gap-bind font-ui text-[length:var(--font-text-md-size)] leading-5">
      <div className="flex min-w-0 max-w-full items-center gap-related text-[var(--text-secondary)]">
        <ErrorIcon icon={icon} />
        <span className="min-w-0 break-words">{headline}</span>
        <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex shrink-0 items-center gap-bind rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          View details
          <ChevronRight size="xs" className={open ? "rotate-90" : undefined} />
        </button>
      </div>
      {open && <ErrorDetails text={details} className="self-stretch" />}
    </div>
  )
}

function ErrorDetails({ text, className }: { text: string; className: string }) {
  const body = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [clipped, setClipped] = useState(false)
  const [copied, setCopied] = useState<"done" | "failed">()
  // The column narrows and widens with the panels around it, so whether three lines hold the text can change.
  useLayoutEffect(() => {
    const element = body.current
    if (open || !element) return
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, open])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(undefined), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <div className={`relative flex flex-col items-start gap-bind rounded-xl bg-[color-mix(in_srgb,var(--text-primary)_5%,transparent)] py-2 pe-10 ps-3 text-caption leading-[18px] text-[var(--text-secondary)] ${className}`}>
      <div ref={body} className={`self-stretch whitespace-pre-wrap break-words select-text ${open ? "" : "line-clamp-3"}`}>{text}</div>
      {(clipped || open) && (
        <button type="button" onClick={() => setOpen((value) => !value)} className="rounded-md text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline">
          {open ? "Show less" : "Show all"}
        </button>
      )}
      <button
        type="button"
        aria-label={copied === "done" ? "Copied" : copied === "failed" ? "Couldn’t copy. Try again." : "Copy details"}
        title={copied === "done" ? "Copied" : copied === "failed" ? "Couldn’t copy. Try again." : "Copy details"}
        onClick={() => { void navigator.clipboard.writeText(text).then(() => setCopied("done"), () => setCopied("failed")) }}
        className="absolute end-1 top-1 flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
      >
        {copied === "done" ? <Check size="sm" /> : <Copy size="sm" />}
      </button>
    </div>
  )
}
