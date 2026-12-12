import { useState } from "react"
import type { PersonalUpdate, ProjectInfo } from "../api"
import { ChevronRight } from "../lib/icons"
import type { AppMode } from "./TopBar"
import { ProjectPicker } from "./ProjectPicker"
import { StatsPanel } from "./StatsPanel"

const PERSONAL_PROMPTS = [
  { label: "Plan my day", text: "Help me plan my day and prioritize what matters most." },
  { label: "Draft a note", text: "Help me draft a note and save it to my notes folder." },
  { label: "Browse & research", text: "Open a website in my Personal Browser and summarize the key takeaways." },
  { label: "Weekly reflection", text: "Help me do a quick weekly reflection and set next week's focus." },
]

// A few greetings per part of the day; the pick changes daily, not on every render.
function personalGreeting(now = new Date()): string {
  const hour = now.getHours()
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" })
  const weekend = now.getDay() === 0 || now.getDay() === 6
  const options =
    hour < 5 ? ["Still up?", "Burning the midnight oil", "Late night thoughts?"]
    : hour < 8 ? ["Early start", "Good morning", "Up with the sun"]
    : hour < 12 ? (weekend ? ["Good morning", `Happy ${weekday}`, "Slow morning?"] : ["Good morning", "Morning", `Happy ${weekday}`])
    : hour < 18 ? (weekend ? ["Good afternoon", `Happy ${weekday}`, "Afternoon, at your pace"] : ["Good afternoon", "Afternoon", "How's the day going?"])
    : hour < 22 ? ["Good evening", "Evening", "How was today?"]
    : ["Winding down?", "Good evening", "Late evening"]
  const day = Math.floor((now.getTime() - now.getTimezoneOffset() * 60_000) / 86_400_000)
  return options[day % options.length]!
}

function relativeTime(ms: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60000))
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  if (mins < 1440) return `${Math.round(mins / 60)}h ago`
  return `${Math.round(mins / 1440)}d ago`
}

// One-line preview of a briefing: markdown markers dropped, line breaks folded.
function plainPreview(message: string): string {
  return message.replace(/[*_`#>]/g, "").replace(/^\s*[-•]\s+/gm, "").replace(/\s+/g, " ").trim()
}

export function EmptyState({
  cwd,
  projects,
  appMode = "coding",
  onSelectProject,
  onAddProject,
  onQuickPrompt,
  briefings = [],
  briefingsSeenAt = 0,
  onOpenBriefing,
  onViewBriefings,
}: {
  cwd: string
  projects: ProjectInfo[]
  appMode?: AppMode
  onSelectProject: (path: string) => void
  onAddProject: () => void
  onQuickPrompt?: (text: string) => void
  briefings?: PersonalUpdate[]
  briefingsSeenAt?: number
  onOpenBriefing?: (sessionId: string) => void
  onViewBriefings?: () => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const project = projects.find((item) => item.path === cwd)
  const isPersonal = appMode === "personal" || project?.kind === "personal"
  const name = project?.name ?? (cwd.split("/").filter(Boolean).pop() ?? cwd)
  const recent = briefings.slice(-3).reverse()
  const newCount = briefings.filter((update) => update.at > briefingsSeenAt && !update.resolved).length
  if (isPersonal) {
    return (
      <div className="noa-empty-state flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-y-auto px-6 py-4 text-center font-ui">
        <div className="flex flex-col items-center gap-1.5">
          <h1 className="noa-serif relative m-0 text-balance text-[length:var(--text-title)] leading-[1.2]">
            {personalGreeting()}
          </h1>
          <p className="noa-serif m-0 text-body text-[var(--text-secondary,#60605E)]">
            Your personal space for notes, research, and daily routines.
          </p>
        </div>
        {/* The quick prompts set the column width; the briefings card stretches to it without widening it. */}
        {(onQuickPrompt || recent.length > 0) && (
          <div className={`flex ${onQuickPrompt ? "w-fit" : "w-full"} max-w-[520px] flex-col items-stretch gap-5`}>
            {onQuickPrompt && (
              <div className="flex flex-wrap items-center justify-center gap-2">
                {PERSONAL_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => onQuickPrompt(item.text)}
                    className="cursor-pointer rounded-full border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-1.5 text-chat-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--border-light)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            {recent.length > 0 && onOpenBriefing && (
              <div data-empty-briefings="" className="mt-1 flex w-0 min-w-full flex-col text-left">
                <div className="flex items-baseline justify-between pb-1.5 pl-3 pr-1.5">
                  <span className="text-caption font-medium text-[var(--sidebar-text-muted)]">
                    Briefings{newCount > 0 && <span className="font-normal"> · {newCount} new</span>}
                  </span>
                  {onViewBriefings && (
                    <button
                      type="button"
                      onClick={onViewBriefings}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-0.5 text-caption text-[var(--sidebar-text-muted)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
                    >
                      View all
                      <ChevronRight size={12} className="shrink-0" />
                    </button>
                  )}
                </div>
                <div className="flex flex-col rounded-2xl border border-[var(--border-default)] bg-[color-mix(in_srgb,var(--bg-card,#FFFFFF)_45%,transparent)] p-1">
                  {recent.map((update, i) => {
                    const unread = update.at > briefingsSeenAt && !update.resolved
                    return (
                      <div key={update.id} className="flex flex-col">
                        {i > 0 && <div aria-hidden="true" className="mx-2 my-1 h-px bg-[var(--divider-subtle)]" />}
                        <button
                          type="button"
                          onClick={() => onOpenBriefing(update.sessionId)}
                          title={update.message}
                          className={`relative flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-[12px] px-2 py-2 text-left transition-colors hover:bg-[var(--fill-hover)] ${update.resolved ? "opacity-55" : ""}`}
                        >
                          {unread && <span aria-label="Unread" className="absolute left-0.5 size-1.5 rounded-full bg-[var(--accent-color)]" />}
                          <span className="max-w-[40%] shrink-0 truncate text-chat-sm font-medium text-[var(--text-primary)]">{update.title}</span>
                          <span className="min-w-0 flex-1 truncate text-chat-sm text-[var(--text-secondary)]">{plainPreview(update.message)}</span>
                          <span className="shrink-0 text-caption text-[var(--sidebar-text-muted)]">{relativeTime(update.at)}</span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center gap-4 overflow-y-auto px-6 py-4 text-center font-ui">
      <h1 className="noa-serif relative mx-0 mb-0 mt-auto shrink-0 text-balance text-[length:var(--text-title)] leading-[1.2]">
        What should we build in{" "}
        <button
          onClick={() => setPickerOpen(true)}
          aria-haspopup="menu"
          aria-expanded={pickerOpen}
          title={cwd}
          className="noa-empty-project inline-block max-w-full cursor-pointer break-words whitespace-normal align-baseline underline decoration-dotted decoration-[1px] decoration-[var(--text-secondary,#60605E)] underline-offset-4 hover:text-[var(--text-secondary,#60605E)]"
        >
          {name}?
        </button>
        {pickerOpen && (
          <ProjectPicker
            projects={projects.filter((item) => item.kind !== "personal")}
            activeCwd={cwd}
            onSelect={(path) => {
              setPickerOpen(false)
              onSelectProject(path)
            }}
            onAddProject={() => {
              setPickerOpen(false)
              onAddProject()
            }}
            onClose={() => setPickerOpen(false)}
          />
        )}
      </h1>
      <div className="-mt-2.5 mb-auto flex w-full shrink-0 justify-center">
        <StatsPanel />
      </div>
    </div>
  )
}
