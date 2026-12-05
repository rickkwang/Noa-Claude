import { useState } from "react"
import type { PersonalUpdate } from "../api"

interface PersonalUpdatesFeedProps {
  updates: PersonalUpdate[]
  lastSeenAt: number
  readingWidth?: number
  compact?: boolean
  onOpenThread: (sessionId: string) => void
  onFollowUp: (update: PersonalUpdate) => void
}

function formatUpdateTime(at: number): string {
  const date = new Date(at)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const hh = String(date.getHours()).padStart(2, "0")
  const mm = String(date.getMinutes()).padStart(2, "0")
  if (sameDay) return `${hh}:${mm}`
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`
}

const DEFAULT_VISIBLE = 8

export function PersonalUpdatesFeed({
  updates,
  lastSeenAt,
  readingWidth,
  compact = false,
  onOpenThread,
  onFollowUp,
}: PersonalUpdatesFeedProps) {
  const [expanded, setExpanded] = useState(false)
  const [collapsed, setCollapsed] = useState(false)

  if (!updates.length) return null

  const ordered = [...updates].reverse()
  const visible = expanded ? ordered : ordered.slice(0, DEFAULT_VISIBLE)
  const hiddenCount = ordered.length - visible.length

  return (
    <section
      data-personal-updates-feed=""
      aria-label="Updates feed"
      className={compact ? "w-full shrink-0 px-4 pt-3 pb-1" : "flex-1 overflow-y-auto px-4 pt-6 pb-[calc(var(--composer-overlay,8rem)+1.5rem)]"}
    >
      <div className="noa-conversation-column mx-auto flex flex-col gap-2" style={readingWidth ? { maxWidth: readingWidth } : undefined}>
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2 text-caption text-[var(--text-tertiary)]">
            <span className="font-medium text-[var(--text-secondary)]">Updates</span>
            <span>{updates.length}</span>
          </div>
          {compact && (
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              className="cursor-pointer rounded px-1.5 py-0.5 text-caption text-[var(--text-tertiary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
            >
              {collapsed ? "Show" : "Hide"}
            </button>
          )}
        </div>

        {!collapsed && (
          <div className={`flex flex-col divide-y divide-[var(--border-subtle,var(--border-default))] rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated,var(--surface-elevated,transparent))]${compact ? " max-h-[min(40vh,320px)] overflow-y-auto" : ""}`}>
            {visible.map((update) => {
              const unread = update.at > lastSeenAt
              return (
                <article
                  key={update.id}
                  data-personal-update-id={update.id}
                  className="group flex items-start gap-3 px-3.5 py-2.5 text-[length:var(--font-text-sm-size,13px)] leading-5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      {unread && (
                        <span
                          aria-label="Unread"
                          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--text-primary)]"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenThread(update.sessionId)}
                        className="cursor-pointer truncate font-medium text-[var(--text-primary)] hover:underline"
                      >
                        {update.title}
                      </button>
                      <span className="text-caption text-[var(--text-tertiary)]">
                        {formatUpdateTime(update.at)}
                      </span>
                    </div>
                    <p className={`m-0 mt-0.5 whitespace-pre-wrap break-words text-[var(--text-secondary)]${compact ? " line-clamp-3" : ""}`}>
                      {update.message}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onFollowUp(update)}
                    className="shrink-0 cursor-pointer rounded-md border border-[var(--border-default)] px-2 py-0.5 text-caption text-[var(--text-secondary)] opacity-80 transition-opacity hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                  >
                    Follow up
                  </button>
                </article>
              )
            })}
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="w-full cursor-pointer px-3.5 py-2 text-left text-caption text-[var(--text-tertiary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
              >
                Show {hiddenCount} earlier {hiddenCount === 1 ? "update" : "updates"}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
