import type { Permission } from "../agent/reducer"
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPatch } from "diff"
import { toolDiffStats } from "../agent/toolActivity"
import { MiddlePath } from "./TurnDiffCard"
import CodeView from "./CodeView"
import { ChevronDown, ChevronRight, X } from "../lib/icons"
import { Markdown } from "./Markdown"

export interface QuestionDraft {
  selected: Record<string, string[]>
  custom: Record<string, string>
}

interface PermissionCardProps {
  draft?: QuestionDraft
  onDraftChange?: (draft: QuestionDraft) => void
  permission: Permission
  onAnswer: (permission: Permission, allow: boolean, remember: boolean, updatedInput?: Record<string, unknown>, updatedPermissions?: unknown[]) => void
}

export function permissionRememberLabel(suggestions: unknown[]): string {
  const label = suggestions.find((suggestion): suggestion is { label: string } =>
    typeof suggestion === "object" && suggestion !== null && "label" in suggestion && typeof suggestion.label === "string")
  if (label) return label.label
  const destinations = suggestions.flatMap((suggestion) =>
    typeof suggestion === "object" && suggestion !== null && "destination" in suggestion &&
    typeof suggestion.destination === "string" ? [suggestion.destination] : [],
  )
  return destinations.length > 0 && destinations.every((destination) => destination === "session")
    ? "Allow this conversation"
    : "Always allow"
}

// Approval controls keep the CLI permission decisions and scopes.
export function PermissionCard({ permission, onAnswer, draft, onDraftChange }: PermissionCardProps) {
  if (permission.toolName === "AskUserQuestion" && Array.isArray(permission.input.questions))
    return <QuestionCard permission={permission} onAnswer={onAnswer} draft={draft} onDraftChange={onDraftChange} />
  return <ToolPermissionCard permission={permission} onAnswer={onAnswer} />
}

function describeBrowserTarget(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.tag !== "string" || !record.tag) return undefined
  const tags: Record<string, string> = { a: "Link", button: "Button", input: "Input", textarea: "Text area", select: "Select" }
  const kind = tags[record.tag.toLowerCase()] ?? record.tag.toLowerCase()
  const label = typeof record.label === "string" ? record.label.trim() : ""
  const href = typeof record.href === "string" ? record.href.trim() : ""
  const parts = [kind]
  if (label) parts.push(`“${label}”`)
  if (href && href !== label) parts.push(`(${href})`)
  return parts.join(" ")
}

function ToolPermissionCard({ permission, onAnswer }: PermissionCardProps) {
  const canRemember = permission.suggestions.length > 0
  const isPersonalApproval = permission.toolName === "Personal Agent"
  const rememberLabel = permissionRememberLabel(permission.suggestions)
  const personalChoices = isPersonalApproval
    ? permission.suggestions.filter((suggestion): suggestion is { label: string } =>
        typeof suggestion === "object" && suggestion !== null && "label" in suggestion && typeof suggestion.label === "string")
    : []
  const hasMultipleChoices = personalChoices.length > 1
  const [submitting, setSubmitting] = useState<"allow" | "remember" | "deny">()
  const [menuOpen, setMenuOpen] = useState(false)
  const cardRef = useRef<HTMLElement>(null)
  const allowRef = useRef<HTMLButtonElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const menuPanelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!isPersonalApproval && !document.activeElement?.closest("input, textarea, select, option, [role=combobox], [contenteditable]")) allowRef.current?.focus()
  }, [permission.requestId, isPersonalApproval])
  useLayoutEffect(() => {
    if (!menuOpen) return
    const trigger = menuTriggerRef.current
    const panel = menuPanelRef.current
    if (!trigger || !panel) return
    if (typeof panel.showPopover === "function" && !panel.matches(":popover-open")) panel.showPopover()
    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const gap = 6
      panel.style.left = "auto"
      panel.style.top = "auto"
      panel.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`
      panel.style.bottom = `${Math.max(8, window.innerHeight - rect.top + gap)}px`
    }
    place()
    const close = (event?: Event) => {
      if (event?.type === "pointerdown") {
        const target = event.target as Node | null
        if (target && (panel.contains(target) || trigger.contains(target))) return
      }
      setMenuOpen(false)
    }
    window.addEventListener("resize", close)
    window.addEventListener("scroll", close, true)
    document.addEventListener("pointerdown", close)
    return () => {
      if (typeof panel.hidePopover === "function" && panel.matches(":popover-open")) panel.hidePopover()
      window.removeEventListener("resize", close)
      window.removeEventListener("scroll", close, true)
      document.removeEventListener("pointerdown", close)
    }
  }, [menuOpen])
  function answer(allow: boolean, remember: boolean, updatedPermissions?: unknown[]) {
    setMenuOpen(false)
    setSubmitting(remember ? "remember" : allow ? "allow" : "deny")
    onAnswer(permission, allow, remember, undefined, updatedPermissions)
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (submitting || event.repeat || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (event.key !== "Enter" && event.key !== "Escape") return
      if (isPersonalApproval && event.key === "Enter") return
      if (document.querySelector("[data-tool-approval]") !== cardRef.current) return
      const target = event.target instanceof Element ? event.target : null
      if (event.key === "Escape" && menuOpen) {
        event.preventDefault(); event.stopPropagation()
        setMenuOpen(false)
        menuTriggerRef.current?.focus({ preventScroll: true })
        return
      }
      if (target?.closest("input, textarea, select, option, [role=combobox], [contenteditable], [role=dialog], [role=menu]") || (document.querySelector("dialog[open]") || (event.key === "Escape" && document.querySelector("[data-approval-diff-preview]")))) return
      if (event.key === "Enter" && target?.closest("button, a, summary")) return
      event.preventDefault(); event.stopPropagation()
      answer(event.key === "Enter", false)
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [permission.requestId, submitting, onAnswer, isPersonalApproval, menuOpen])

  const description = permission.description ?? (typeof permission.input.description === "string" ? permission.input.description : undefined)
  const isBrowserTakeover = isPersonalApproval && permission.input.takeover === true
  const primaryAllowLabel = isBrowserTakeover ? "Done, continue" : permission.allowLabel ?? "Allow once"
  const properties = Object.entries(permission.input).filter(([key, value]) => !["command", "file_path", "old_string", "new_string", "plan", "questions", "takeover"].includes(key) && (key !== "description" || value !== description))
  const command = typeof permission.input.command === "string" ? permission.input.command : undefined
  const file = typeof permission.input.file_path === "string" ? permission.input.file_path : undefined
  const plan = typeof permission.input.plan === "string" ? permission.input.plan : undefined
  const edit = typeof permission.input.old_string === "string" && typeof permission.input.new_string === "string"
  return (
    <section ref={cardRef} data-tool-approval
      aria-label={`Permission request for ${permission.toolName}`}
      aria-busy={!!submitting}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !submitting) {
          event.preventDefault()
          if (menuOpen) {
            setMenuOpen(false)
            menuTriggerRef.current?.focus({ preventScroll: true })
            return
          }
          answer(false, false)
        }
      }}
      className="noa-tool-approval flex min-w-0 shrink-0 flex-col overflow-hidden font-ui text-[var(--text-primary)]"
    >
      <div className="flex min-h-0 min-w-0 shrink-0 flex-col gap-2">
        <div className="min-w-0" role="alert" aria-atomic="true">
          <h3 className="m-0 break-words text-[length:var(--font-text-md-size)] font-medium leading-5">
            {permission.title ?? `Allow ${permission.toolName}?`}
          </h3>
          {description && <p className="m-0 mt-0.5 text-[length:var(--text-chat-sm)] text-[var(--text-secondary)]">{description}</p>}
        </div>
        {(permission.decisionReason || !!properties.length) && (
          <dl className="noa-tool-approval-fields">
            {permission.decisionReason && <><dt>Reason</dt><dd>{permission.decisionReason}</dd></>}
            {properties.map(([key, value]) => {
              const targetSummary = key === "target" ? describeBrowserTarget(value) : undefined
              const shortInlineContent = key === "content" && typeof value === "string" && value.length <= 120 && !value.includes("\n")
              return (
                <div key={key} className="contents">
                  <dt>{fieldLabel(key)}</dt>
                  <dd>
                    {targetSummary ? (
                      <>
                        <span>{targetSummary}</span>
                        <details className="noa-tool-approval-disclosure">
                          <summary>Element details<ChevronRight size={12} aria-hidden="true" /></summary>
                          <pre className="noa-tool-approval-block mt-1.5 max-h-48">{formatValue(value)}</pre>
                        </details>
                      </>
                    ) : (!shortInlineContent && key === "content") || typeof value === "object" || String(value).length > 120 ? (
                      <details className="noa-tool-approval-disclosure">
                        <summary>{key === "content" ? "View proposed content" : typeof value === "object" ? "View full input" : "View value"}<ChevronRight size={12} aria-hidden="true" /></summary>
                        <pre className="noa-tool-approval-block mt-1.5 max-h-48">{formatValue(value)}</pre>
                      </details>
                    ) : formatValue(value)}
                  </dd>
                </div>
              )
            })}
          </dl>
        )}
      </div>
      {command && (
        <pre className="noa-tool-approval-block max-h-80">{command}</pre>
      )}
      {file && !edit && (
        <div className="flex items-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--surface-page)] px-2.5 py-2 text-caption">
          <span className="text-[var(--sidebar-text-muted)]">File</span>
          <span className="min-w-0 truncate text-right text-[var(--text-secondary)]" title={file}>{file}</span>
        </div>
      )}
      {permission.toolName === "ExitPlanMode" && plan ? (
        <div className="max-h-72 overflow-auto">
          <Markdown text={plan} />
        </div>
      ) : null}
      {edit && <EditApprovalPreview file={file ?? "Proposed changes"} oldText={permission.input.old_string as string} newText={permission.input.new_string as string} />}

      <div className="grid shrink-0 auto-cols-fr grid-flow-col gap-2 self-end">
        <button
          type="button"
          disabled={!!submitting}
          onClick={() => answer(false, false)}
          className={`noa-approval-button noa-press border border-[var(--border-default)] bg-transparent text-[var(--text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-40`}
        >
          {submitting === "deny" ? (isBrowserTakeover ? "Cancelling…" : "Denying…") : (isBrowserTakeover ? "Cancel" : "Deny")}
        </button>
        {/* With options, one pill paints and presses for both halves, so no seam opens between them; each half lights on its own. */}
        <div className={`flex ${canRemember ? `rounded-full bg-[var(--text-primary)] ${submitting ? "opacity-40" : "noa-press"}` : ""}`}>
          <button
            ref={allowRef}
            aria-keyshortcuts={isPersonalApproval ? undefined : "Enter"}
            title={isBrowserTakeover ? "Done, continue" : isPersonalApproval ? primaryAllowLabel : "Allow once (Enter)"}
            type="button"
            disabled={!!submitting}
            onClick={() => answer(true, false)}
            className={`noa-approval-button border border-transparent text-[var(--surface-page)] flex-1 ${canRemember ? "!rounded-e-none border-e-0 enabled:hover:bg-[color-mix(in_srgb,var(--surface-page)_20%,transparent)]" : "noa-press bg-[var(--text-primary)] hover:opacity-80 disabled:opacity-40"}`}
          >
            {submitting === "allow" ? (isBrowserTakeover ? "Continuing…" : "Allowing…") : primaryAllowLabel}
          </button>
          {canRemember && (
            <button
              ref={menuTriggerRef}
              type="button"
              aria-label="Approval options"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={!!submitting}
              onClick={() => setMenuOpen((prev) => !prev)}
              className="noa-approval-button relative flex w-7 cursor-pointer items-center justify-center !rounded-s-none border border-transparent border-s-0 !px-0 text-[var(--surface-page)] enabled:hover:bg-[color-mix(in_srgb,var(--surface-page)_20%,transparent)] before:absolute before:start-0 before:inset-y-0 before:w-px before:bg-[color-mix(in_srgb,var(--surface-page)_22%,transparent)] before:content-['']"
            >
              <ChevronDown size={14} className="opacity-50" aria-hidden="true" />
            </button>
          )}
        </div>
        {/* Outside the pill, so pointing at or pressing an item does not fade or press the pill. */}
        {canRemember && menuOpen && (
          <div
            ref={menuPanelRef}
            popover="manual"
            role="menu"
            style={{ position: "fixed", inset: "auto" }}
            className={`noa-floating-panel m-0 ${hasMultipleChoices ? "w-60" : "w-48"} rounded-[var(--menu-popover-radius)] bg-[var(--bg-card)] p-1 text-caption text-[var(--text-primary)] shadow-[var(--menu-shadow)]`}
          >
            <button
              type="button"
              role="menuitem"
              disabled={!!submitting}
              onClick={() => answer(true, false)}
              className="block w-full rounded px-2 py-1.5 text-left hover:bg-[var(--fill-hover)] disabled:opacity-40"
            >
              {primaryAllowLabel}
            </button>
            {hasMultipleChoices ? (
              personalChoices.map((choice, index) => (
                <button
                  key={`${choice.label}-${index}`}
                  type="button"
                  role="menuitem"
                  disabled={!!submitting}
                  onClick={() => answer(true, true, [choice])}
                  className="block w-full rounded px-2 py-1.5 text-left hover:bg-[var(--fill-hover)] disabled:opacity-40"
                >
                  {submitting === "remember" ? "Allowing…" : choice.label}
                </button>
              ))
            ) : (
              <button
                type="button"
                role="menuitem"
                disabled={!!submitting}
                onClick={() => answer(true, true)}
                className="block w-full rounded px-2 py-1.5 text-left hover:bg-[var(--fill-hover)] disabled:opacity-40"
              >
                {submitting === "remember" ? "Allowing…" : rememberLabel}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

function EditApprovalPreview({ file, oldText, newText }: { file: string; oldText: string; newText: string }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const id = useId()
  const stats = useMemo(() => toolDiffStats({ name: "Edit", input: { old_string: oldText, new_string: newText } }), [oldText, newText])
  const patch = useMemo(() => open ? createPatch(file, oldText, newText) : "", [open, file, oldText, newText])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    if (!open || !preview.current || !trigger.current) return
    const panel = preview.current
    const rect = trigger.current.getBoundingClientRect()
    const above = rect.top > innerHeight - rect.bottom
    const width = Math.min(Math.max(0, rect.width - 64), innerWidth - 16)
    Object.assign(panel.style, {
      width: `${width}px`, left: `${Math.max(8, Math.min(rect.left + (rect.width - width) / 2, innerWidth - width - 8))}px`,
      top: above ? "auto" : `${rect.bottom}px`, bottom: above ? `${innerHeight - rect.top}px` : "auto",
      maxHeight: `${Math.max(0, Math.min(420, (above ? rect.top : innerHeight - rect.bottom) - 8))}px`,
    })
    panel.showPopover()
    const close = (event: Event) => {
      if (event.target instanceof Node && (panel.contains(event.target) || trigger.current?.contains(event.target))) return
      window.clearTimeout(timer.current)
      setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault(); event.stopPropagation()
      window.clearTimeout(timer.current)
      trigger.current?.focus({ preventScroll: true })
      setOpen(false)
    }
    window.addEventListener("keydown", escape, true)
    window.addEventListener("resize", close)
    window.addEventListener("scroll", close, true)
    document.addEventListener("pointerdown", close)
    return () => {
      if (panel.matches(":popover-open")) panel.hidePopover()
      window.removeEventListener("keydown", escape, true)
      window.removeEventListener("resize", close)
      window.removeEventListener("scroll", close, true)
      document.removeEventListener("pointerdown", close)
    }
  }, [open])
  function close() {
    window.clearTimeout(timer.current)
    trigger.current?.focus({ preventScroll: true })
    setOpen(false)
  }
  const counts = stats && <span className="noa-turn-diff-stats"><span className="is-added">+{stats.additions}</span><span className="is-removed">-{stats.deletions}</span></span>
  return <div>
    <div className="noa-turn-diff-card">
      <button ref={trigger} type="button" className="flex w-full min-w-0 items-center gap-2 p-1.5 text-left text-body hover:bg-[var(--fill-hover)]"
        aria-label={`Preview proposed changes to ${file}`} aria-expanded={open} aria-controls={open ? id : undefined} disabled={!stats}
        onMouseEnter={() => { window.clearTimeout(timer.current); if (stats) timer.current = window.setTimeout(() => setOpen(true), 800) }}
        onMouseLeave={event => { window.clearTimeout(timer.current); if (document.activeElement !== trigger.current && !preview.current?.contains(document.activeElement) && !(event.relatedTarget instanceof Node && preview.current?.contains(event.relatedTarget))) setOpen(false) }}
        onFocus={() => { if (stats) setOpen(true) }}
        onBlur={event => { window.clearTimeout(timer.current); if (!(event.relatedTarget instanceof Node && preview.current?.contains(event.relatedTarget))) setOpen(false) }}
        onClick={() => { if (stats) setOpen(true) }}
        onKeyDown={event => { if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close() } }}>
        <span className="min-w-0 flex-1"><MiddlePath path={file} /></span>{counts}
      </button>
      {!stats && <p className="noa-turn-diff-note">Diff too large to preview</p>}
    </div>
    {open && <div ref={preview} id={id} popover="manual" role="dialog" aria-label={`Proposed changes to ${file}`} aria-description="Preview of the replacement fragment" data-approval-diff-preview
      className="noa-floating-panel m-0 flex flex-col overflow-hidden rounded-lg bg-[var(--bg-card)] p-0 text-[var(--text-primary)]" style={{ position: "fixed", inset: "auto" }}
      onMouseLeave={event => { if (document.activeElement !== trigger.current && !preview.current?.contains(document.activeElement) && !(event.relatedTarget instanceof Node && trigger.current?.contains(event.relatedTarget))) setOpen(false) }}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close() } }}>
      <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-[var(--divider-subtle)] px-3 py-2 text-body"><span className="min-w-0 flex-1"><MiddlePath path={file} /></span>{counts}<button type="button" aria-label="Close diff preview" onClick={close}><X size={14} /></button></div>
      <div className="noa-panel-body"><CodeView path={file} content={patch} diff /></div>
    </div>}
  </div>
}

// Tool input keys as words: "replace_all" → "Replace all", "dueIso" → "Due".
function fieldLabel(key: string): string {
  const words = key.replace(/Iso$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase()
  if (words === "id") return "ID"
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function formatValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No"
  // ISO-8601 date-times read as local dates; date-only values stay as written.
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(value) && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  }
  return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "—"
}

type Question = {
  question: string
  header: string
  multiSelect?: boolean
  options: { label: string; description: string }[]
}

function QuestionCard({ permission, onAnswer, draft, onDraftChange }: PermissionCardProps) {
  const questions = permission.input.questions as Question[]
  const [questionIndex, setQuestionIndex] = useState(0)
  useEffect(() => { setQuestionIndex(0) }, [permission.requestId])
  const [selected, setSelected] = useState<Record<string, string[]>>(draft?.selected ?? {})
  const [custom, setCustom] = useState<Record<string, string>>(draft?.custom ?? {})
  useEffect(() => { onDraftChange?.({ selected, custom }) }, [selected, custom, onDraftChange])
  const answers = Object.fromEntries(
    questions.map((q) => [
      q.question,
      [...(selected[q.question] ?? []), custom[q.question]?.trim()].filter(Boolean).join(", "),
    ]),
  )
  return (
    <form
      aria-label="Agent needs your input"
      onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.requestSubmit() } }}
      onSubmit={(e) => {
        e.preventDefault()
        if (!answers[questions[questionIndex]!.question]) return
        if (questionIndex < questions.length - 1) { setQuestionIndex(index => index + 1); return }
        if (Object.values(answers).some(answer => !answer)) return
        onAnswer(permission, true, false, { ...permission.input, answers })
      }}
      className="noa-approval-card flex max-h-[50vh] shrink-0 flex-col overflow-auto rounded-xl border border-[var(--border-default)]"
    >
      {questions.length > 1 && <div className="flex items-center justify-between px-5 pt-4 text-caption text-[var(--text-secondary)]">
        <span>Question {questionIndex + 1} of {questions.length}</span>
        <button type="button" aria-label="Previous question" disabled={questionIndex === 0} onClick={() => setQuestionIndex(index => index - 1)} className="disabled:opacity-40">Previous</button>
      </div>}
      {questions.slice(questionIndex, questionIndex + 1).map((q) => (
        <fieldset key={q.question} className="flex min-w-0 flex-col">
          <legend className="float-left w-full px-5 pb-2 pt-5 text-body font-medium leading-5">{q.question}</legend>
          {q.options.map((option) => (
            <label
              key={option.label}
              className="flex cursor-pointer items-start gap-3 px-5 py-2.5 text-body leading-5 hover:bg-[var(--fill-hover)]"
            >
              <input
                type={q.multiSelect ? "checkbox" : "radio"}
                name={q.question}
                className="peer sr-only"
                checked={(selected[q.question] ?? []).includes(option.label)}
                onChange={() => {
                  if (!q.multiSelect) setCustom((prev) => ({ ...prev, [q.question]: "" }))
                  setSelected((prev) => ({
                    ...prev,
                    [q.question]: q.multiSelect
                      ? (prev[q.question] ?? []).includes(option.label)
                        ? prev[q.question]!.filter((v) => v !== option.label)
                        : [...(prev[q.question] ?? []), option.label]
                      : [option.label],
                  }))
                }}
              />
              <span aria-hidden className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-[var(--border-default)] after:content-[''] peer-checked:border-[var(--accent-color)] peer-checked:bg-[var(--accent-color)] peer-checked:after:size-1.5 peer-checked:after:rounded-full peer-checked:after:bg-white peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--accent-color)]`} />
              <span>
                {option.label}
                <span className="mt-1 block text-caption leading-[18px] text-[var(--text-secondary)]">{option.description}</span>
              </span>
            </label>
          ))}
          <input
            aria-label={`Custom answer: ${q.question}`}
            placeholder="Or enter your answer…"
            value={custom[q.question] ?? ""}
            onChange={(e) => {
              setCustom((prev) => ({ ...prev, [q.question]: e.target.value }))
              if (!q.multiSelect) setSelected((prev) => ({ ...prev, [q.question]: [] }))
            }}
            className="mx-5 mt-3 h-9 rounded-lg border border-[var(--border-default)] bg-transparent px-3 text-body outline-none"
          />
        </fieldset>
      ))}
      <div className="flex justify-end gap-2 px-5 pb-5 pt-4">
        <button type="button" onClick={() => onAnswer(permission, false, false)} className="noa-press h-8 rounded-lg bg-[color-mix(in_srgb,var(--text-primary)_6%,transparent)] px-3 text-body">
          Skip
        </button>
        <button
          type="submit"
          disabled={!answers[questions[questionIndex]!.question] || questionIndex === questions.length - 1 && Object.values(answers).some(answer => !answer)}
          className="noa-press h-8 rounded-lg bg-[var(--text-primary)] px-3 text-body text-[var(--surface-page)] disabled:opacity-40"
        >
          {questionIndex < questions.length - 1 ? "Next" : "Submit"}
          <span aria-hidden className="ml-1.5 inline-flex gap-0.5 align-middle text-micro opacity-70"><kbd className="rounded border border-current/30 px-1">⌘</kbd><kbd className="rounded border border-current/30 px-1">↵</kbd></span>
        </button>
      </div>
    </form>
  )
}
