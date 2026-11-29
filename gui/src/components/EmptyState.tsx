import { useState } from "react"
import type { ProjectInfo } from "../api"
import type { AppMode } from "./TopBar"
import { ProjectPicker } from "./ProjectPicker"
import { StatsPanel } from "./StatsPanel"

const PERSONAL_PROMPTS = [
  { label: "Plan my day", text: "Help me plan my day and prioritize what matters most." },
  { label: "Draft a note", text: "Help me draft a note and save it to my notes folder." },
  { label: "Research a topic", text: "Help me research a topic and summarize the key takeaways." },
  { label: "Weekly reflection", text: "Help me do a quick weekly reflection and set next week's focus." },
]

function personalGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return "Good morning"
  if (hour < 18) return "Good afternoon"
  return "Good evening"
}

export function EmptyState({
  cwd,
  projects,
  appMode = "coding",
  onSelectProject,
  onAddProject,
  onQuickPrompt,
}: {
  cwd: string
  projects: ProjectInfo[]
  appMode?: AppMode
  onSelectProject: (path: string) => void
  onAddProject: () => void
  onQuickPrompt?: (text: string) => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const project = projects.find((item) => item.path === cwd)
  const isPersonal = appMode === "personal" || project?.kind === "personal"
  const name = project?.name ?? (cwd.split("/").filter(Boolean).pop() ?? cwd)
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
