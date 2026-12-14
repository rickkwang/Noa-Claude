import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { PersonalUpdate } from "../api"
import { briefingText, partitionBriefings, type BriefingGroup } from "../lib/briefings"
import { ChevronDown, ChevronRight, MoreHorizontal } from "../lib/icons"
import { Markdown } from "./Markdown"
import { PopupMenu, anchorBelow } from "./PopupMenu"

interface BriefingsPageProps {
  updates: PersonalUpdate[]
  toolbarHost?: HTMLElement | null
  onUpdate: (action: "read" | "shelve" | "shelve-read" | "restore", ids: string[]) => Promise<string[]>
  readingWidth?: number
  avatar?: ReactNode
  onOpenThread: (sessionId: string) => void
  onFollowUp: (update: PersonalUpdate) => void
  onChoose: (update: PersonalUpdate, choice: string) => Promise<void>
  onNewChat: () => void
}

const HISTORY_BATCH = 6
const textAction = "cursor-pointer rounded-md py-1 text-caption text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"

function formatTime(at: number, now: number) {
  const date = new Date(at)
  const today = new Date(now)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date)
  if (date.toDateString() === today.toDateString()) return clock
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday ${clock}`
  const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", ...(date.getFullYear() !== today.getFullYear() && { year: "numeric" }) }).format(date)
  return `${day}, ${clock}`
}

const glyphImages = import.meta.glob<string>("../assets/briefing-glyphs/*.png", { eager: true, query: "?url", import: "default" })

function NotificationGlyph({ kind }: { kind: "stack" | "routine" | "coding" | "personal" }) {
  return <span aria-hidden="true" className="noa-briefing-glyph" data-kind={kind} style={{
    "--briefing-glyph-line-image": `url("${glyphImages[`../assets/briefing-glyphs/${kind}-line.png`]}")`,
    "--briefing-glyph-wash-image": `url("${glyphImages[`../assets/briefing-glyphs/${kind}-wash.png`]}")`,
  } as CSSProperties} />
}

export function BriefingsPage({ updates, toolbarHost, onUpdate, readingWidth, avatar, onOpenThread, onFollowUp, onChoose, onNewChat }: BriefingsPageProps) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const [olderCount, setOlderCount] = useState(0)
  const [openGroup, setOpenGroup] = useState<string>()
  const [openNotice, setOpenNotice] = useState<string>()
  const [clearMenu, setClearMenu] = useState<HTMLButtonElement>()
  const [choosing, setChoosing] = useState<string>()
  const [changing, setChanging] = useState(false)
  const [undo, setUndo] = useState<string[]>([])
  const [error, setError] = useState<string>()
  const [choiceErrors, setChoiceErrors] = useState<Record<string, string>>({})
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrolled, setScrolled] = useState(false)
  const { pending, recentGroups, older, olderGroups } = partitionBriefings(updates, now)
  const quiet = pending.length === 0 && recentGroups.length === 0
  const visibleOlder = olderGroups.slice(0, olderCount)
  const readRecent = recentGroups.flatMap((group) => group.items.filter((item) => item.read).map((item) => item.id))
  const visible = [...recentGroups, ...visibleOlder].flatMap((group) => group.key === openGroup ? group.items : group.items.slice(0, 1))
  const clearControl = readRecent.length > 0 && (
    <button type="button" title="Briefings actions" aria-label="Briefings actions" aria-haspopup="menu" aria-expanded={!!clearMenu} disabled={changing} className="noa-briefing-toolbar-action" onClick={(event) => setClearMenu(event.currentTarget)}>
      <MoreHorizontal size={15} />
    </button>
  )
  const unreadVisible = [...pending, ...visible]
    .filter((item) => !item.read && !item.resolved && !item.shelved).map((item) => item.id).join(" ")

  useEffect(() => {
    const root = scrollRef.current
    if (!root || !unreadVisible || typeof IntersectionObserver === "undefined") return
    const unread = new Set(unreadVisible.split(" "))
    const visible = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.personalUpdateId!
        if (entry.isIntersecting) visible.add(id)
        else visible.delete(id)
      }
      if (timer !== undefined) clearTimeout(timer)
      if (visible.size) timer = setTimeout(() => {
        if (document.visibilityState !== "visible") return
        const ids = [...visible].slice(0, 200)
        void onUpdate("read", ids).catch(() => {})
      }, 350)
    }, { root })
    root.querySelectorAll<HTMLElement>("[data-personal-update-id]").forEach((node) => {
      if (unread.has(node.dataset.personalUpdateId!)) observer.observe(node)
    })
    return () => {
      observer.disconnect()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [onUpdate, unreadVisible])

  async function organize(action: "shelve" | "shelve-read" | "restore", ids: string[]) {
    if (changing || !ids.length) return
    setChanging(true)
    setError(undefined)
    try {
      const changed = await onUpdate(action, ids)
      setUndo(action === "restore" ? [] : changed)
      if (action !== "restore" && changed.length) setOlderCount(0)
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not update Briefings.")
    } finally {
      setChanging(false)
    }
  }

  function choose(update: PersonalUpdate, choice: string) {
    if (choosing) return
    setChoosing(update.id)
    setChoiceErrors(({ [update.id]: _, ...rest }) => rest)
    onChoose(update, choice)
      .catch((error: unknown) => setChoiceErrors((errors) => ({ ...errors, [update.id]: error instanceof Error ? error.message : String(error) })))
      .finally(() => setChoosing(undefined))
  }

  function toggleGroup(key: string) {
    setOpenGroup((current) => current === key ? undefined : key)
    setOpenNotice(undefined)
  }

  function cardHeader(update: PersonalUpdate, open: boolean, onToggle?: () => void, options?: { count?: number; nested?: boolean; sharedTitle?: boolean; detail?: ReactNode }) {
    const { title, message, isRun } = briefingText(update)
    const kind = options?.count ? "stack" : update.scheduleId ? "routine" : isRun ? "coding" : "personal"
    const unread = !update.read && !update.resolved && !update.shelved
    const End = onToggle ? "button" : "span"
    const timestamp = formatTime(update.at, now)
    return (
      <div data-unread={unread ? "" : undefined} className="noa-briefing-card-header">
        <div className="noa-briefing-card-copy">
          {!options?.nested && <NotificationGlyph kind={kind} />}
          {!options?.sharedTitle && (
            <span className="noa-briefing-card-title">
              {unread && <span className="sr-only">Unread</span>}
              <span className="min-w-0 truncate">{title}</span>
            </span>
          )}
          {open ? options?.detail : <span className="noa-briefing-card-summary">{options?.sharedTitle && unread && <span className="sr-only">Unread</span>}{message.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/([*_`]+)(.*?)\1/g, "$2").replace(/^\s*#{1,6}\s+/gm, "").replace(/\s+/g, " ").trim()}</span>}
        </div>
        <End className="noa-briefing-card-end" {...(onToggle && {
          type: "button" as const,
          "aria-expanded": open,
          "aria-label": `${open ? "Collapse" : "Expand"} ${options?.sharedTitle ? "run details for " : ""}${title}, ${timestamp}${options?.count && !open ? `, ${options.count} more` : ""}`,
          onClick: onToggle,
        })}>
          {options?.count && !open ? <span aria-hidden="true" className="noa-briefing-more">+{options.count}</span> : null}
          <time dateTime={new Date(update.at).toISOString()} title={new Date(update.at).toLocaleString()}>{timestamp}</time>
          <span aria-hidden="true" className="noa-briefing-disclosure">{onToggle && (open ? <ChevronDown size={13} /> : <ChevronRight size={13} />)}</span>
        </End>
      </div>
    )
  }

  function choices(update: PersonalUpdate) {
    if (!update.choices?.length && !update.waiting) return null
    return (
      <div className="noa-briefing-actions">
        {update.choices?.map((choice, index) => (
          <button key={choice} type="button" disabled={!!choosing} onClick={() => choose(update, choice)} className="noa-briefing-choice">
            {choice}{index === update.recommended && <span className="ml-1.5 text-caption text-[var(--text-tertiary)]">Recommended</span>}
          </button>
        ))}
        {update.waiting && <button type="button" className="noa-briefing-choice" onClick={() => onOpenThread(update.sessionId)}>Review in chat</button>}
        {choiceErrors[update.id] && <div role="alert" className="w-full text-caption text-[var(--text-danger)]">{choiceErrors[update.id]}</div>}
      </div>
    )
  }

  function renderNotice(update: PersonalUpdate, needsInput = false, parentTitle?: string) {
    const { title, message, isRun } = briefingText(update)
    const open = needsInput || openNotice === update.id
    const compact = needsInput && !update.waiting && update.recommended === undefined
      && update.choices?.length === 2 && update.choices.every((choice) => choice.length <= 16)
      && message.length <= 72 && !/[\n\x60[<>]/.test(message)
    const details = (
      <div className={`noa-briefing-card-body noa-selectable ${needsInput ? "" : "noa-briefing-inline-detail"}`}>
        <Markdown text={message} />
        {update.answer !== undefined && <div className="text-caption text-[var(--text-tertiary)]">You chose: {update.answer}</div>}
      </div>
    )
    return (
      <article key={update.id} aria-label={title} data-personal-update-id={update.id} data-shelved={update.shelved ? "" : undefined} className={`noa-briefing-card ${parentTitle ? "noa-briefing-nested" : ""}`}>
        {cardHeader(update, open, needsInput ? undefined : () => setOpenNotice(open ? undefined : update.id), { nested: !!parentTitle, sharedTitle: title === parentTitle, detail: !needsInput && open ? details : undefined })}
        {compact ? (
          <div data-briefing-compact="" className="noa-briefing-compact">{details}{choices(update)}</div>
        ) : (
          <>
            {needsInput && details}
            {open && !needsInput && (
              <div className="noa-briefing-actions noa-briefing-detail-actions">
                <button type="button" onClick={() => onOpenThread(update.sessionId)}>{isRun ? "View run" : "Open source chat"}</button>
                <button type="button" onClick={() => onFollowUp(update)}>Follow up</button>
                <button type="button" disabled={changing} className="noa-briefing-align-end ml-auto" onClick={() => void organize(update.shelved ? "restore" : "shelve", [update.id])}>{update.shelved ? "Restore" : "Clear"}</button>
              </div>
            )}
            {needsInput && choices(update)}
          </>
        )}
      </article>
    )
  }

  function renderGroup(group: BriefingGroup) {
    const [head, ...rest] = group.items
    if (!head) return null
    if (!rest.length) return renderNotice(head)
    const open = openGroup === group.key
    return (
      <div key={group.key} data-briefing-group="" className={open ? "noa-briefing-group" : "noa-briefing-stack"}>
        <article data-personal-update-id={open ? undefined : head.id} data-shelved={head.shelved ? "" : undefined} className="noa-briefing-card">
          {cardHeader(head, open, () => toggleGroup(group.key), { count: rest.length })}
        </article>
        {open && (
          <div className="noa-briefing-group-content">
            {group.items.map((item) => renderNotice(item, false, briefingText(head).title))}
            <button type="button" disabled={changing} className={`noa-briefing-group-action self-end ${textAction}`} onClick={() => void organize(head.shelved ? "restore" : "shelve", group.items.map((item) => item.id))}>{head.shelved ? "Restore group" : "Clear group"}</button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div data-personal-briefings-page="" data-personal-chat="" aria-label="Briefings" className="flex h-full flex-col font-ui">
      <div className="h-11 shrink-0" />
      <div data-scrolled={scrolled ? "" : undefined} data-briefing-quiet={quiet ? "" : undefined} className="noa-briefing-frame relative flex min-h-0 flex-1 flex-col">
        {avatar}
        <div ref={scrollRef} onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 12)} className="noa-briefing-scroll flex-1 overflow-y-auto px-6 pb-6 [scrollbar-gutter:stable_both-edges]">
          <div className="noa-briefing-panel" style={readingWidth ? { maxWidth: Math.min(620, readingWidth) } : undefined}>
            {toolbarHost ? createPortal(clearControl, toolbarHost) : clearControl && <div className="noa-briefing-fallback-toolbar">{clearControl}</div>}
            {!!pending.length && (
              <section aria-label="Needs your attention" className="noa-briefing-list">
                <h2 className="noa-briefing-section-label">
                  <svg aria-hidden="true" className="noa-briefing-capybara" viewBox="0 0 24 24" fill="none">
                    <path d="M3 16.2c0-3.5 2.9-5.8 6.8-5.8h1.3l.7-2a2 2 0 0 1 3.2-.8l1 .8h1.9a3.6 3.6 0 0 1 3.6 3.6v2.2a2.2 2.2 0 0 1-2.2 2.2h-2.1l-.3 2.3h-2.4l-.4-1.7H8.2l-.5 1.7H5.2A2.2 2.2 0 0 1 3 16.5z" fill="currentColor" fillOpacity=".2" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
                    <circle cx="16.9" cy="11.1" r=".85" fill="currentColor" />
                    <path d="M19.8 12.8h1.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                  </svg>
                  <span>Needs your attention</span>
                </h2>
                {pending.map((item) => renderNotice(item, true))}
              </section>
            )}
            {quiet && (
              <div className="noa-briefing-empty">
                <p role="status" className="m-0 font-medium text-[var(--text-primary)]">
                  {older.length ? "You’re caught up." : "No notifications yet."}
                </p>
                {!older.length && <button type="button" onClick={onNewChat} className="noa-briefing-history-toggle">New chat</button>}
              </div>
            )}
            {!!recentGroups.length && <div data-briefings-recent="" className="noa-briefing-list">{recentGroups.map(renderGroup)}</div>}
            {(olderGroups.length > 0 || undo.length > 0 || error) && (
              <div className="noa-briefing-list noa-briefing-history">
                <div data-briefings-controls="" className="noa-briefing-controls flex flex-wrap items-center gap-x-4">
                  {!!olderGroups.length && (
                    <button type="button" aria-expanded={olderCount > 0} aria-controls="briefing-older" aria-label={quiet ? `Earlier notifications (${older.length})` : undefined} className="noa-briefing-history-toggle" onClick={() => setOlderCount(olderCount ? 0 : HISTORY_BATCH)}>
                      <span className="noa-briefing-history-label">Earlier{quiet && <span className="ms-1.5 tabular-nums opacity-70">{older.length}</span>}</span>
                      <ChevronDown size={12} aria-hidden="true" />
                    </button>
                  )}
                  {!!undo.length && <span role="status" className="text-caption text-[var(--text-tertiary)]">Cleared <button type="button" disabled={changing} className={`ml-1 ${textAction} underline underline-offset-2`} onClick={() => void organize("restore", undo)}>Undo</button></span>}
                </div>
                {error && <p role="alert" className="m-0 px-1 text-caption text-[var(--text-danger)]">{error}</p>}
                <div id="briefing-older" hidden={!olderCount} className={olderCount ? "noa-briefing-list noa-briefing-older" : undefined}>
                  {visibleOlder.map(renderGroup)}
                  {olderCount > 0 && olderCount < olderGroups.length && <button type="button" className={`self-start px-1 ${textAction}`} onClick={() => setOlderCount(olderCount + HISTORY_BATCH)}>Show more</button>}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {clearMenu && <PopupMenu label="Briefings actions" anchor={anchorBelow(clearMenu)} trigger={clearMenu} onClose={() => setClearMenu(undefined)} restoreFocusOnEscape entries={[
        { label: "Clear read", disabled: changing || !readRecent.length, onSelect: () => void organize("shelve-read", readRecent) },
      ]} />}
    </div>
  )
}
