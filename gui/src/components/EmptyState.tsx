import { useEffect, useState } from "react"
import { fetchSchedules, type ProjectInfo, type ScheduledTask } from "../api"
import { ChevronRight, Clock } from "../lib/icons"
import type { AppMode } from "./TopBar"
import { ProjectPicker } from "./ProjectPicker"
import { StatsPanel } from "./StatsPanel"

const PERSONAL_PROMPTS = [
  { label: "Plan my day", text: "Help me plan my day and prioritize what matters most." },
  { label: "Draft a note", text: "Help me draft a note and save it to my notes folder." },
  { label: "Browse & research", text: "Open a website in my Personal Browser and summarize the key takeaways." },
  { label: "Weekly reflection", text: "Help me do a quick weekly reflection and set next week's focus." },
]

function personalGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return "Good morning"
  if (hour < 18) return "Good afternoon"
  return "Good evening"
}

function relativeTime(ms: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60000))
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  if (mins < 1440) return `${Math.round(mins / 60)}h ago`
  return `${Math.round(mins / 1440)}d ago`
}

export function EmptyState({
  cwd,
  projects,
  appMode = "coding",
  onSelectProject,
  onAddProject,
  onQuickPrompt,
  onOpenSession,
}: {
  cwd: string
  projects: ProjectInfo[]
  appMode?: AppMode
  onSelectProject: (path: string) => void
  onAddProject: () => void
  onQuickPrompt?: (text: string) => void
  onOpenSession?: (cwd: string, id: string) => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const [briefings, setBriefings] = useState<ScheduledTask[]>([])
  const project = projects.find((item) => item.path === cwd)
  const isPersonal = appMode === "personal" || project?.kind === "personal"
  const name = project?.name ?? (cwd.split("/").filter(Boolean).pop() ?? cwd)
  useEffect(() => {
    if (!isPersonal) return
    let stale = false
    void fetchSchedules().then((all) => {
      if (stale) return
      const recent = all
        .filter((task) => task.cwd === cwd && task.lastRunAt && task.lastSessionId)
        .sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0))
        .slice(0, 3)
      setBriefings(recent)
    }, () => {})
    return () => { stale = true }
  }, [isPersonal, cwd])
  if (isPersonal) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-y-auto px-6 py-4 text-center font-ui">
        <div className="flex flex-col items-center gap-1.5">
          <h1 data-wave-obstacle="14" className="noa-serif relative m-0 text-balance text-[length:var(--text-title)] leading-[1.2]">
            {personalGreeting()}
          </h1>
          <p className="m-0 text-body text-[var(--text-secondary,#60605E)]">
            Your personal space for notes, research, and daily routines.
          </p>
        </div>
        {onQuickPrompt && (
          <div className="flex max-w-[520px] flex-wrap items-center justify-center gap-2">
            {PERSONAL_PROMPTS.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => onQuickPrompt(item.text)}
                className="cursor-pointer rounded-full border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-1.5 text-chat-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong,var(--border-default))] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
        {briefings.length > 0 && onOpenSession && (
          <div className="mt-1 flex w-full max-w-[440px] flex-col text-left">
            <span className="pb-1.5 pl-[13px] text-caption font-medium text-[var(--sidebar-text-muted)]">Recent briefings</span>
            <div className="flex flex-col rounded-2xl border border-[var(--border-default)] bg-[color-mix(in_srgb,var(--bg-card,#FFFFFF)_45%,transparent)] p-1">
              {briefings.map((task, i) => (
                <div key={task.id} className="flex flex-col">
                  {i > 0 && <div aria-hidden="true" className="mx-2 my-1 h-px bg-[var(--divider-subtle)]" />}
                  <button
                    type="button"
                    onClick={() => onOpenSession(task.cwd, task.lastSessionId!)}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[12px] px-2 py-2.5 text-left transition-colors hover:bg-[var(--fill-hover)]"
                  >
                    <Clock size={16} className="shrink-0 text-[var(--icon-ink)]" />
                    <span className="min-w-0 flex-1 truncate text-chat-sm font-medium text-[var(--text-primary)]">{task.name}</span>
                    {(task.unreadRuns ?? 0) > 0 && <span className="size-1.5 shrink-0 rounded-full bg-[var(--accent-color)]" />}
                    <span className="shrink-0 text-caption text-[var(--sidebar-text-muted)]">{relativeTime(task.lastRunAt!)}</span>
                    <ChevronRight size={14} className="shrink-0 text-[var(--sidebar-text-muted)]" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center gap-4 overflow-y-auto px-6 py-4 text-center font-ui">
      <h1 data-wave-obstacle="14" className="noa-serif relative mx-0 mb-0 mt-auto shrink-0 text-balance text-[length:var(--text-title)] leading-[1.2]">
        What should we build in{" "}
        <button
          onClick={() => setPickerOpen(true)}
          aria-haspopup="menu"
          aria-expanded={pickerOpen}
          title={cwd}
          className="inline-block max-w-full cursor-pointer break-words whitespace-normal align-baseline underline decoration-dotted decoration-[1px] decoration-[var(--text-secondary,#60605E)] underline-offset-4 hover:text-[var(--text-secondary,#60605E)]"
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
