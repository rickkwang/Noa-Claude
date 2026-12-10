import { useEffect, useRef, useState, type ReactNode } from "react"
import type { PersonalUpdate } from "../api"
import { Markdown } from "./Markdown"

interface BriefingsPageProps {
  updates: PersonalUpdate[]
  lastSeenAt: number
  readingWidth?: number
  // The agent's floating avatar, shown over the top of the page as in Personal chats.
  avatar?: ReactNode
  onOpenThread: (sessionId: string) => void
  onFollowUp: (update: PersonalUpdate) => void
  // Sends the picked option to the chat that posted the entry; rejects with a message to show.
  onChoose: (update: PersonalUpdate, choice: string) => Promise<void>
  onNewChat: () => void
}

function dayKey(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function formatDayHeading(at: number): string {
  const date = new Date(at)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diffDays = Math.round((today - target) / 86_400_000)
  if (diffDays === 0) return "Today"
  if (diffDays === 1) return "Yesterday"
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

function formatClock(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

const DEFAULT_VISIBLE = 30

export function BriefingsPage({
  updates,
  lastSeenAt,
  readingWidth,
  avatar,
  onOpenThread,
  onFollowUp,
  onChoose,
  onNewChat,
}: BriefingsPageProps) {
  const [showAll, setShowAll] = useState(false)
  const [choosing, setChoosing] = useState<string>()
  const [choiceErrors, setChoiceErrors] = useState<Record<string, string>>({})
  const choose = (update: PersonalUpdate, choice: string) => {
    if (choosing) return
    setChoosing(update.id)
    setChoiceErrors(({ [update.id]: _, ...rest }) => rest)
    onChoose(update, choice)
      .catch((error: unknown) => setChoiceErrors((errors) => ({ ...errors, [update.id]: error instanceof Error ? error.message : String(error) })))
      .finally(() => setChoosing(undefined))
  }
  const scrollerRef = useRef<HTMLDivElement>(null)
  // Follow new briefings only while the reader is already at the bottom, so a background refresh never yanks them away from older entries.
  const stuckRef = useRef(true)

  const visible = showAll || updates.length <= DEFAULT_VISIBLE ? updates : updates.slice(-DEFAULT_VISIBLE)
  const hiddenCount = updates.length - visible.length

  useEffect(() => {
    const scroller = scrollerRef.current
    if (scroller && stuckRef.current) scroller.scrollTop = scroller.scrollHeight
  }, [updates.length])

  return (
    <div
      data-personal-briefings-page=""
      data-personal-chat=""
      aria-label="Briefings"
      className="flex h-full flex-col font-ui"
    >
      {/* Clears the title bar, which shows the page title and its action. */}
      <div className="h-11 shrink-0" />

      <div className="relative flex min-h-0 flex-1 flex-col">
      {avatar}
      <div
        ref={scrollerRef}
        onScroll={(event) => {
          const scroller = event.currentTarget
          stuckRef.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48
        }}
        className={`flex-1 overflow-y-auto px-6 pb-6 [scrollbar-gutter:stable_both-edges] ${avatar ? "pt-16" : "pt-4"}`}
      >
        <div
          className="noa-conversation-column mx-auto flex flex-col"
          style={readingWidth ? { maxWidth: readingWidth } : undefined}
        >
          {updates.length === 0 ? (
            <div className="flex min-h-[50vh] flex-col items-center justify-center pt-10 text-center">
              <p className="m-0 text-[length:var(--font-text-md-size,15px)] font-medium text-[var(--text-primary)]">
                All quiet so far.
              </p>
              <p className="m-0 mt-1.5 max-w-sm text-body text-[var(--text-tertiary)]">
                Updates from scheduled tasks and background runs will land here as messages.
              </p>
              <button
                type="button"
                onClick={onNewChat}
                className="noa-press mt-5 cursor-pointer rounded-full border border-[var(--border-default)] bg-transparent px-4 py-1.5 text-body text-[var(--text-primary)] hover:bg-[var(--fill-hover)]"
              >
                New chat
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-4 pb-6">
              {hiddenCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  className="mx-auto cursor-pointer rounded-full px-3 py-1 text-caption text-[var(--text-tertiary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
                >
                  Show {hiddenCount} earlier {hiddenCount === 1 ? "message" : "messages"}
                </button>
              )}

              {visible.map((update, index) => {
                const prev = index > 0 ? visible[index - 1] : undefined
                const showDay = !prev || dayKey(prev.at) !== dayKey(update.at)
                const unread = update.at > lastSeenAt && !update.resolved
                return (
                  <div key={update.id} className="flex flex-col">
                    {showDay && (
                      <div className={`${index === 0 ? "mb-2 mt-1" : "mb-2 mt-4"} text-center text-caption text-[var(--text-tertiary)]`}>
                        {formatDayHeading(update.at)}
                      </div>
                    )}
                    <article
                      data-personal-update-id={update.id}
                      data-resolved={update.resolved ? "" : undefined}
                      className={`group flex flex-col gap-1 ${update.resolved ? "opacity-55" : ""}`}
                    >
                      <div className="relative flex items-center gap-2 pl-[15px] text-caption text-[var(--text-tertiary)]">
                        {unread && (
                          <span
                            aria-label="Unread"
                            className="absolute left-1 inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-color,var(--text-secondary))] opacity-70"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenThread(update.sessionId)}
                          title="Open the chat that sent this"
                          className="cursor-pointer truncate font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                        >
                          {update.title}
                        </button>
                        <span className="shrink-0 tabular-nums">{formatClock(update.at)}</span>
                        {update.resolved && <span className="shrink-0">· Handled</span>}
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="noa-personal-received noa-selectable max-w-[min(85%,calc(100%-84px))] text-[length:var(--font-text-md-size)] leading-[var(--font-text-md-line-height)] text-[var(--text-primary)] [&_ul]:my-1 [&_ol]:my-1 [&_li]:my-0.5">
                          <Markdown text={update.message} />
                        </div>
                        <button
                          type="button"
                          onClick={() => onFollowUp(update)}
                          title="Reply in the chat that sent this"
                          className="shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-caption text-[var(--text-tertiary)] opacity-0 transition-opacity hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100"
                        >
                          Follow up
                        </button>
                      </div>

                      {update.choices && (update.answer !== undefined ? (
                        <div className="pl-[15px] text-caption text-[var(--text-tertiary)]">You chose: {update.answer}</div>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <div className="flex flex-wrap gap-2">
                            {update.choices.map((choice, choiceIndex) => (
                              <button
                                key={choice}
                                type="button"
                                disabled={!!choosing}
                                onClick={() => choose(update, choice)}
                                className="noa-press cursor-pointer rounded-full border border-[var(--border-default)] bg-transparent px-3 py-1 text-left text-body text-[var(--text-primary)] hover:bg-[var(--fill-hover)] disabled:cursor-default disabled:opacity-60"
                              >
                                {choice}
                                {choiceIndex === update.recommended && <span className="ml-1.5 text-caption text-[var(--text-tertiary)]">Recommended</span>}
                              </button>
                            ))}
                          </div>
                          {choiceErrors[update.id] && <div className="pl-[15px] text-caption text-[var(--text-danger)]">{choiceErrors[update.id]}</div>}
                        </div>
                      ))}
                    </article>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
      </div>
    </div>
  )
}
