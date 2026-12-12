import { useState } from "react"
import type { PersonalUpdate, ProjectInfo } from "../api"
import { CalendarCheck, ChevronDown, Clock, Edit2, Globe, MessageCircle } from "../lib/icons"
import type { AppMode } from "./TopBar"
import { ProjectPicker } from "./ProjectPicker"
import { StatsPanel } from "./StatsPanel"

const PERSONAL_PROMPTS = [
  { icon: CalendarCheck, label: "Plan my day", hint: "Sort out what matters most", text: "Help me plan my day and prioritize what matters most." },
  { icon: Edit2, label: "Draft a note", hint: "Saves to your notes folder", text: "Help me draft a note and save it to my notes folder." },
  { icon: Globe, label: "Browse & research", hint: "Reads a site for you", text: "Open a website in my Personal Browser and summarize the key takeaways." },
]

// One short line per part of the day; the pick changes daily, not on every render.
function personalGreeting(name?: string, now = new Date()): string {
  const hour = now.getHours()
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" })
  const you = name ? `, ${name}` : ""
  const weekend = now.getDay() === 0 || now.getDay() === 6
  const options =
    hour < 5 ? [`Still up${you}?`, "The world is asleep", "Can’t sleep, or won’t?", "Just us and the quiet", "Thoughts are louder at night", "Be gentle with yourself"]
    : hour < 9 ? [`Morning${you}`, "First light, first thought", "Did you dream of anything?", "Tea or coffee?", "The day is still unwritten", "Open a window first"]
    : hour < 12 ? (weekend
      ? [`Slow mornings suit you${you}`, "No alarm today, I hope", "Pancakes or plans?", `It’s ${weekday}. Breathe out`, "Nothing has to happen today"]
      : [`What matters today${you}?`, "One good thing at a time", "Where shall we begin?", `So, ${weekday}`, "What would make today good?", "Start small"])
    : hour < 14 ? [`Have you eaten${you}?`, "Lunch first, then the world", "A pause is also progress", "Look up for a moment"]
    : hour < 18 ? (weekend
      ? ["The afternoon is yours", `Been outside yet${you}?`, "A good day to wander", "Read anything lovely lately?", "No plans is a fine plan"]
      : [`How’s the day treating you${you}?`, "Time for a second cup?", "What’s on your mind?", "Stretch, then tell me", "Halfway there, nicely done"])
    : hour < 22 ? (now.getDay() === 5
      ? [`You made it${you}`, "Friday, at last", "Let the week go"]
      : [`How was your day${you}?`, "What made you smile today?", "Tell me something good", "Dinner, then daydreams", "The day softens", "What will you remember today?"])
    : [`Time to rest${you}?`, "One last thing?", "Leave it here, sleep lighter", "Tomorrow can hold the rest", "What are you grateful for?", "Put the day down gently"]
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

// Reads the notices the server words itself (server/personalCoding.ts, server/schedule.ts); any other message came from the chat named in the title.
function briefingRow(update: PersonalUpdate) {
  const thread = update.message.match(/^(?:Finished|Failed in|Needs your input \([^)]*\) in) "(.*?)"[:.]/s)?.[1]
  const scheduled = update.message.startsWith(`Scheduled task "${update.title}" `)
  const failed = thread !== undefined ? update.message.startsWith("Failed in ") : scheduled && !update.waiting
  return {
    // Older notices can quote the dispatch envelope of a thread that had no title yet.
    label: thread?.startsWith("<personal-agent-dispatch") ? "Coding thread" : thread ?? update.title,
    scheduled,
    failed,
  }
}

export function EmptyState({
  cwd,
  projects,
  appMode = "coding",
  userName,
  onSelectProject,
  onAddProject,
  onQuickPrompt,
  briefings = [],
  briefingsSeenAt = 0,
  onOpenBriefing,
}: {
  cwd: string
  projects: ProjectInfo[]
  appMode?: AppMode
  userName?: string
  onSelectProject: (path: string) => void
  onAddProject: () => void
  onQuickPrompt?: (text: string) => void
  briefings?: PersonalUpdate[]
  briefingsSeenAt?: number
  onOpenBriefing?: (sessionId: string) => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const [briefingsFolded, setBriefingsFolded] = useState(() => localStorage.getItem("noa-agent.homeBriefingsFolded") === "true")
  const toggleBriefings = () => {
    localStorage.setItem("noa-agent.homeBriefingsFolded", String(!briefingsFolded))
    setBriefingsFolded(!briefingsFolded)
  }
  const project = projects.find((item) => item.path === cwd)
  const isPersonal = appMode === "personal" || project?.kind === "personal"
  const name = project?.name ?? (cwd.split("/").filter(Boolean).pop() ?? cwd)
  // The latest few, with any that still wait for the user first.
  const waits = (update: PersonalUpdate) => !!update.waiting && !update.resolved
  const recent = [...briefings].sort((a, b) => Number(waits(b)) - Number(waits(a)) || b.at - a.at).slice(0, 3)
  const pendingCount = briefings.filter((update) => !update.resolved && (update.waiting || update.at > briefingsSeenAt)).length
  if (isPersonal) {
    return (
      <div className="noa-empty-state flex min-h-0 flex-1 flex-col items-center [justify-content:safe_center] gap-3 overflow-y-auto px-6 py-4 font-ui">
        <h1 className="noa-serif m-0 pb-3 text-center text-balance text-[length:var(--text-title)] [--serif-weight:360] leading-[1.2]">
          {personalGreeting(userName)}
        </h1>
        {onQuickPrompt && (
          <div role="group" aria-label="Suggestions" className="noa-start-card">
            {PERSONAL_PROMPTS.map(({ icon: Icon, label, hint, text }) => (
              <div key={label}>
                <button type="button" onClick={() => onQuickPrompt(text)}>
                  <Icon size={16} className="shrink-0" />
                  <span className="shrink-0">{label}</span>
                  <span className="noa-start-card-detail min-w-0 truncate">{hint}</span>
                </button>
              </div>
            ))}
          </div>
        )}
        {recent.length > 0 && onOpenBriefing && (
          // Holds the expanded height, so folding the card does not re-center the page under the pointer.
          <div className="flex w-full justify-center" style={{ minHeight: 41 * (recent.length + 1) + 1 }}>
            <div role="group" aria-label="Briefings" className="noa-start-card self-start">
              <div>
                <button type="button" aria-expanded={!briefingsFolded} onClick={toggleBriefings}>
                  <span>Briefings</span>
                  <ChevronDown size={12} className={`noa-start-card-detail shrink-0 transition-transform ${briefingsFolded ? "-rotate-90" : ""}`} />
                  {briefingsFolded && pendingCount > 0 && <span className="noa-start-card-detail">{pendingCount} new</span>}
                </button>
              </div>
              {!briefingsFolded && recent.map((update) => {
                const { label, scheduled, failed } = briefingRow(update)
                const unread = update.at > briefingsSeenAt && !update.resolved
                const Icon = scheduled ? Clock : MessageCircle
                return (
                  <div key={update.id}>
                    <button type="button" onClick={() => onOpenBriefing(update.sessionId)} title={update.message}>
                      <Icon size={16} className="shrink-0" />
                      <span className={`min-w-0 truncate ${unread ? "font-medium" : ""}`}>{label}</span>
                      {unread && <span className="sr-only">Unread</span>}
                      <span className={`shrink-0 ${failed ? "text-[var(--text-danger)]" : "noa-start-card-detail"}`}>
                        {failed ? "Failed" : waits(update) ? "Needs input" : relativeTime(update.at)}
                      </span>
                    </button>
                  </div>
                )
              })}
            </div>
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
