import { isWinter } from "../lib/snowfall"
import { briefingText, needsBriefingInput, partitionBriefings } from "../lib/briefings"
import { useState } from "react"
import type { PersonalUpdate, ProjectInfo } from "../api"
import { CalendarCheck, ChevronDown, Clock, Edit2, Globe, MessageCircle } from "../lib/icons"
import type { AppMode } from "./TopBar"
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

// Headings for the new coding task. `{name}` drops out, with its comma, when there is no name.
const CODING_HEADINGS = [
  "What’s up next, {name}?",
  "Building something, {name}?",
  "Any bugs need squashing?",
  "What shall we break today?",
  "Ship something, {name}?",
  "Which TODO is haunting you?",
  "Your move, {name}",
  "Pick a fight with a bug",
  "Refactor o’clock?",
  "What’s the plot today?",
  "Dream big, commit small",
  "Make the tests go green?",
  "Any itch to scratch, {name}?",
  "What should exist next?",
  "New task, who dis?",
  "Tell me the weird part",
  "Semicolons at the ready",
  "What’s bugging you, {name}?",
  "Let’s make the diff pretty",
  "One more feature, {name}?",
]

// The same draft keeps its heading; a new one never repeats the line just shown.
let shownHeading: { key: number; line: string } | undefined

function codingHeading(key: number, name?: string, now = new Date()): string {
  if (shownHeading?.key !== key) {
    const hour = now.getHours()
    const day = now.getDay()
    const timely =
      hour < 5 ? ["The bugs are asleep. Are you?", "Night shift, {name}?"]
      : day === 5 && hour >= 17 ? ["Deploying on a Friday?", "One last merge, {name}?"]
      : day === 0 || day === 6 ? ["Side quest time, {name}?", "Off the clock, on a roll?"]
      : hour < 11 ? ["First commit of the day?"]
      : hour >= 22 ? ["Just one more commit?"]
      : []
    const wintry = isWinter(now) ? ["Snowed in, {name}?", "Cocoa first, then code?", "Let it snow, let it ship"] : []
    const options = [...CODING_HEADINGS, ...timely, ...wintry].filter((line) => line !== shownHeading?.line)
    shownHeading = { key, line: options[Math.floor(Math.random() * options.length)]! }
  }
  const { line } = shownHeading
  return name ? line.replace("{name}", name) : line.replace(", {name}", "")
}

function relativeTime(ms: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60000))
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  if (mins < 1440) return `${Math.round(mins / 60)}h ago`
  return `${Math.round(mins / 1440)}d ago`
}

export function EmptyState({
  statsOpen,
  onStatsOpenChange,
  cwd,
  sessionKey,
  projects,
  appMode = "coding",
  userName,
  onQuickPrompt,
  briefings = [],
  onOpenBriefing,
}: {
  statsOpen: boolean
  onStatsOpenChange: (open: boolean) => void
  cwd: string
  sessionKey: number
  projects: ProjectInfo[]
  appMode?: AppMode
  userName?: string
  onQuickPrompt?: (text: string) => void
  briefings?: PersonalUpdate[]
  onOpenBriefing?: (sessionId: string) => void
}) {
  const [briefingsFolded, setBriefingsFolded] = useState(() => localStorage.getItem("noa-agent.homeBriefingsFolded") === "true")
  const toggleBriefings = () => {
    localStorage.setItem("noa-agent.homeBriefingsFolded", String(!briefingsFolded))
    setBriefingsFolded(!briefingsFolded)
  }
  const isPersonal = appMode === "personal" || projects.find((item) => item.path === cwd)?.kind === "personal"
  const grouped = isPersonal ? partitionBriefings(briefings) : { pending: [], recent: [] }
  const recent = [...grouped.pending, ...grouped.recent].slice(0, 3)
  const pendingCount = [...grouped.pending, ...grouped.recent].filter((update) => !update.read && !update.resolved).length
  if (isPersonal) {
    return (
      <div className="noa-empty-state flex min-h-0 flex-1 flex-col items-center [justify-content:safe_center] gap-related overflow-y-auto px-6 py-4 font-ui">
        <h1 className="noa-serif m-0 pb-3 text-center text-balance text-title [--serif-weight:360] leading-[1.2]">
          {personalGreeting(userName)}
        </h1>
        {onQuickPrompt && (
          <div role="group" aria-label="Suggestions" className="noa-start-card noa-start-suggestions">
            {PERSONAL_PROMPTS.map(({ icon: Icon, label, hint, text }) => (
              <div key={label}>
                <button type="button" onClick={() => onQuickPrompt(text)}>
                  <Icon size="sm" className="shrink-0" />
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
                <button type="button" aria-expanded={!briefingsFolded} onClick={toggleBriefings} className="!gap-bind">
                  <span>Briefings</span>
                  <ChevronDown size="xs" className={`noa-start-card-detail shrink-0 transition-transform ${briefingsFolded ? "-rotate-90" : ""}`} />
                  {briefingsFolded && pendingCount > 0 && <span className="noa-start-card-detail ms-1">{pendingCount} new</span>}
                </button>
              </div>
              {!briefingsFolded && recent.map((update) => {
                const { title, message, failed } = briefingText(update)
                const unread = !update.read && !update.resolved
                const Icon = update.result === "reported" || update.message.startsWith(`Scheduled task "${update.title}" `) ? Clock : MessageCircle
                return (
                  <div key={update.id}>
                    <button type="button" onClick={() => onOpenBriefing(update.sessionId)} title={message}>
                      <Icon size="sm" className="shrink-0" />
                      <span className={`min-w-0 truncate ${unread ? "font-medium" : ""}`}>{title}</span>
                      {unread && <span className="sr-only">Unread</span>}
                      <span className={`shrink-0 ${failed ? "text-[var(--text-danger)]" : "noa-start-card-detail"}`}>
                        {failed ? "Failed" : needsBriefingInput(update) ? "Needs input" : relativeTime(update.at)}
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
    <div className="noa-new-task-head flex min-h-0 flex-col items-center justify-end px-6 text-center font-ui">
      <h1 className="noa-serif m-0 shrink-0 text-balance">
        {codingHeading(sessionKey, userName)}
      </h1>
      <div className="noa-new-task-stats flex w-full shrink-0 justify-center">
        <StatsPanel open={statsOpen} onOpenChange={onStatsOpenChange} />
      </div>
    </div>
  )
}
