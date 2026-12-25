import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react"
import { fetchMemory, fetchMemoryTopic, fetchPersonalActivity, fetchSchedules, forgetMemory, getCachedPersonalActivity, getCachedSchedules, resetMemory, saveMemory, searchMemory, type MemoryFile, type PersonalActivity, type ProjectInfo, type ScheduledTask } from "../api"
import { ArrowLeft, BookOpen, Brain, ChevronRight, Clock, MoreHorizontal, Search, SquarePen, Trash2, User } from "../lib/icons"
import { useConfirm } from "./ConfirmDialog"
import { Markdown, OutputContext } from "./Markdown"
import { PanelTabStrip } from "./PanelTabStrip"
import { anchorBelow, PopupMenu, type PopupMenuAnchor } from "./PopupMenu"
import { PersonalConnectorsSection, type PersonalConnectorRuntime } from "./PersonalConnectorsSection"
import { isScheduleRunActive, latestScheduleRun, nextLabel, scheduleProject, scheduleRunLabel } from "./SchedulePage"
import { Segmented, actionButton, fieldInput, primaryButton } from "./settings/controls"

const FILE_TITLES: Record<MemoryFile["key"], string> = {
  identity: "Identity",
  soul: "Soul",
  user: "About you",
  instructions: "Instructions",
  memory: "Memory",
}
const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties
const noDragRegion = { WebkitAppRegion: "no-drag" } as CSSProperties
const OUTCOMES: Record<PersonalActivity["outcome"], string> = { auto: "Allowed by your settings", approved: "You approved", denied: "You declined", cancelled: "Cancelled before you answered", expired: "Request expired", sent: "Sent", blocked: "Blocked to protect your information" }
const SHORT_OUTCOMES: Record<PersonalActivity["outcome"], string> = { auto: "Allowed", approved: "Approved", denied: "Declined", cancelled: "Cancelled", expired: "Expired", sent: "Sent", blocked: "Blocked" }
const edited = (time: number | null) => time === null ? "Not created" : `Edited ${new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`

export function parsePersonalIdentity(content?: string): { name: string; tagline: string; vibe: string } {
  const field = (label: string) => {
    const raw = content?.match(new RegExp(`^\\s*(?:[-*]\\s+)?(?:\\*\\*)?${label}(?:\\*\\*)?\\s*[:：]\\s*(.+)$`, "im"))?.[1]?.trim()
    return raw?.replace(/^\*\*(.+)\*\*$/, "$1").trim()
  }
  return {
    name: field("Name") || "Noa",
    tagline: field("Tagline") || "Calm, capable, always in your corner",
    vibe: field("Vibe") || "Direct, concise, warm, and practical",
  }
}

// Links in a memory file are relative to the memory folder, which this stands for.
const MEMORY_ROOT = "/memory"
// The page leaves out the frontmatter, and reads `[[name]]` as a link to that memory.
const readable = (content: string) => content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").replace(/\[\[([\w.-]+)\]\]/g, "[$1]($1.md)")

const importPrompt = (memory: string) => `I am importing memory from another AI assistant. Please read the block below and remember the durable facts about me – who I am, my preferences, recurring topics, ongoing projects. Skip anything ephemeral or sensitive. Confirm what you stored.

---
${memory.trim()}
---`

type Draft = { content: string; revision: string }
// An unsaved edit outlives the panel closing or the project changing.
const draftKey = (file: MemoryFile) => `noa-memory-draft:${file.path}`

// Keep a consistent rhythm and hover surface, without outlining each row.
function Group({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-col gap-bind">{children}</div>
}

function Row({ icon: Icon, title, detail, trailing, hint, failed, ...button }: {
  icon: typeof Clock; title: string; detail?: string; trailing?: string; hint?: string; failed?: boolean
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title">) {
  return (
    <button type="button" title={hint} {...button} className="flex min-h-9 w-full cursor-pointer items-center gap-related rounded-lg px-2 py-1 text-left transition-colors enabled:hover:bg-[var(--fill-hover)] disabled:cursor-default">
      <Icon size="sm" className="shrink-0 text-[var(--icon-ink)]" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-chat-sm leading-[18px] text-[var(--text-primary)]">{title}</span>
        {detail && <span className="truncate text-caption leading-4 text-[var(--sidebar-text-muted)]">{detail}</span>}
      </span>
      {trailing && <span className={`max-w-[45%] shrink-0 truncate text-caption tabular-nums ${failed ? "text-[var(--text-danger)]" : "text-[var(--sidebar-text-muted)]"}`}>{trailing}</span>}
      <ChevronRight size="sm" className="shrink-0 text-[var(--sidebar-text-muted)]" />
    </button>
  )
}

const ACTIVITY_PREVIEW_SIZE = 8
// Only routine, auto-allowed file and command requests collapse. Other events stay individually visible.
function activityGroupTitle(title: string, count: number): string | undefined {
  switch (title) {
    case "Read a file?": return `${count} file reads or searches`
    case "Run a command?": return `${count} command requests`
    case "Change a file?": return `${count} file change requests`
  }
}

function ProfileLoadState({ label, loaded, empty, error, onRetry }: {
  label: string; loaded: boolean; empty?: string; error: string; onRetry: () => void
}) {
  if (error) return (
    <div className="flex min-h-9 items-center justify-between gap-related px-2 py-2 text-caption">
      <p role="alert" title={error} className="text-[var(--text-danger)]">
        {loaded ? `Could not refresh ${label}. Showing the last loaded data.` : `Could not load ${label}.`}
      </p>
      <button type="button" className="noa-panel-button shrink-0" onClick={onRetry}>Retry</button>
    </div>
  )
  const message = !loaded ? "Loading…" : empty
  return message ? <p role="status" className="px-2 py-2 text-caption text-[var(--sidebar-text-muted)]">{message}</p> : null
}

function ProfileActivity({ activity, error, onRetry }: { activity?: PersonalActivity[]; error: string; onRetry: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const moreId = useId()
  const groups: PersonalActivity[][] = []
  for (const entry of activity ?? []) {
    const previous = groups.at(-1)
    const first = previous?.[0]
    if (previous && first?.outcome === "auto" && entry.outcome === "auto"
      && entry.sessionId && first.sessionId === entry.sessionId
      && first.title === entry.title && activityGroupTitle(entry.title, 2)) {
      previous.push(entry)
    } else {
      groups.push([entry])
    }
  }
  // Anchor each group to its oldest event so an incoming event won't close a group you're reading.
  const keys = new Set<string>()
  const rows = groups.slice().reverse().map((entries) => {
    const oldest = entries[entries.length - 1]!
    const base = JSON.stringify([oldest.at, oldest.sessionId, oldest.title, oldest.outcome])
    let key = base
    for (let i = 1; keys.has(key); i++) key = `${base}:${i}`
    keys.add(key)
    return { entries, key }
  }).reverse()
  const rowClass = "flex min-h-9 items-center gap-related rounded-lg px-2 py-1"
  const branchClass = "noa-profile-tree-branch space-y-related pb-2 pe-2 ps-8 pt-1 text-caption leading-4 text-[var(--sidebar-text-muted)]"

  const renderRow = ({ entries, key }: (typeof rows)[number]) => {
    const entry = entries[0]!
    const grouped = entries.length > 1
    const time = new Date(entry.at).toLocaleString()
    const title = grouped ? activityGroupTitle(entry.title, entries.length) : entry.title
    const content = <>
      <Clock size="sm" className="shrink-0 text-[var(--icon-ink)]" />
      <span className="min-w-0 flex-1 truncate text-chat-sm leading-[18px]">{title}</span>
      <span title={time} className={`shrink-0 text-caption ${entry.outcome === "denied" ? "text-[var(--text-danger)]" : "text-[var(--sidebar-text-muted)]"}`}>{SHORT_OUTCOMES[entry.outcome]}</span>
    </>
    if (!grouped && !entry.detail) {
      return (
        <div key={key} data-activity-row="" className={rowClass} title={`${OUTCOMES[entry.outcome]} · ${time}`}>
          {content}<span className="w-3.5 shrink-0" />
        </div>
      )
    }
    return (
      <details key={key} data-activity-row="" className="group/event">
        <summary className={`${rowClass} cursor-pointer list-none hover:bg-[var(--fill-hover)] [&::-webkit-details-marker]:hidden`}>
          {content}<ChevronRight size="sm" className="shrink-0 text-[var(--sidebar-text-muted)] group-open/event:rotate-90" />
        </summary>
        {grouped ? (
          <ul className={branchClass}>
            {entries.map((item, index) => (
              <li key={`${item.at}-${entries.length - index}`} className="space-y-bind">
                <div>{new Date(item.at).toLocaleString()}</div>
                {item.detail && <p className="break-words">{item.detail}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <div className={branchClass}>
            <div>{OUTCOMES[entry.outcome]} · {time}</div>
            <p className="break-words">{entry.detail}</p>
          </div>
        )}
      </details>
    )
  }

  return (
    <div className="mt-3 px-1" data-profile-activity="">
      <Group>
        <ProfileLoadState label="activity" loaded={activity !== undefined} empty={!rows.length ? "No recent activity." : undefined} error={error} onRetry={onRetry} />
        {rows.slice(0, ACTIVITY_PREVIEW_SIZE).map(renderRow)}
        {rows.length > ACTIVITY_PREVIEW_SIZE && (
          <>
            <div id={moreId} className={expanded ? "flex flex-col gap-bind" : "hidden"}>
              {expanded && rows.slice(ACTIVITY_PREVIEW_SIZE).map(renderRow)}
            </div>
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={moreId}
              className="flex min-h-9 cursor-pointer items-center rounded-lg pe-2 ps-2 text-left text-chat-sm text-[var(--sidebar-text-muted)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? "Show less" : "Show more"}
            </button>
          </>
        )}
      </Group>
    </div>
  )
}

/** The agent's profile in the right column: its avatar, what it has scheduled, and the instructions and memory it works from. */
export function AgentProfile({ cwd, projects, open, covered, refreshKey, avatar, agentName, connectorRuntime, onClose, onEditAvatar, onOpenSchedule, onIdentityNameChange, onSendToAgent }: {
  cwd: string; projects: ProjectInfo[]; open: boolean; covered: boolean; refreshKey: number; avatar: ReactNode; agentName?: string; connectorRuntime: PersonalConnectorRuntime
  onClose: () => void; onEditAvatar: () => void; onOpenSchedule: () => void; onIdentityNameChange?: (name: string) => void
  /** Sends a message in the current Personal chat; resolves false when it was not sent. */
  onSendToAgent: (text: string) => Promise<boolean>
}) {
  const [schedules, setSchedules] = useState<ScheduledTask[] | undefined>(() => getCachedSchedules())
  const [scheduleError, setScheduleError] = useState("")
  const [scheduleRetry, setScheduleRetry] = useState(0)
  const [files, setFiles] = useState<MemoryFile[]>()
  const [section, setSection] = useState<"identity" | "connectors" | "schedule" | "activity">("identity")
  const [activity, setActivity] = useState<PersonalActivity[] | undefined>(() => getCachedPersonalActivity())
  const [activityError, setActivityError] = useState("")
  const [activityRetry, setActivityRetry] = useState(0)
  const [selected, setSelected] = useState<MemoryFile["key"]>()
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [memoryMenu, setMemoryMenu] = useState<PopupMenuAnchor>()
  const memoryMenuTrigger = useRef<HTMLButtonElement>(null)
  const topicFromIndex = useRef(false)
  // The file the memory index linked to, while one is open.
  const [topic, setTopic] = useState<string>()
  const [topicFile, setTopicFile] = useState<MemoryFile>()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Draft>()
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  // Bumped by discarding an edit, which reloads the file as it is on disk now.
  const [reloads, setReloads] = useState(0)
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<{ name?: string; matches: string[] }[]>()
  const [importing, setImporting] = useState<string>()
  const { confirm, dialog } = useConfirm()
  const root = useRef<HTMLDivElement>(null)
  const file = topic ? (topicFile?.name === topic ? topicFile : undefined) : files?.find((item) => item.key === selected)
  const dirty = !!file && !!draft && draft.content !== file.content

  // Another project has its own memory, so the panel starts over; avatar and layout stay as they are.
  const [shownCwd, setShownCwd] = useState(cwd)
  if (shownCwd !== cwd) {
    setShownCwd(cwd)
    setFiles(undefined)
    setTopicFile(undefined)
    setQuery("")
    setResults(undefined)
    setImporting(undefined)
    showOverview()
  }
  // Keys keep working after the control that had focus goes away with its view.
  useEffect(() => { if (open && !root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true }) }, [open, selected, topic, editing, memoryOpen])
  useEffect(() => { if (!open || covered) setMemoryMenu(undefined) }, [open, covered])
  useEffect(() => {
    if (!open) return
    let stale = false
    const failed = (e: Error) => { if (!stale) setError(e.message) }
    const load = () => {
      void fetchMemory(cwd).then((next) => { if (!stale) setFiles(next) }, failed)
      if (topic) void fetchMemoryTopic(cwd, topic).then((next) => { if (!stale) setTopicFile(next) }, failed)
    }
    load()
    window.addEventListener("focus", load)
    return () => { stale = true; window.removeEventListener("focus", load) }
  }, [cwd, open, refreshKey, selected, topic, reloads])
  // Searches as the query settles; an empty query shows the notes again.
  useEffect(() => {
    const q = query.trim()
    if (!open || !memoryOpen || !q) { setResults(undefined); return }
    setResults(undefined)
    let stale = false
    const timer = setTimeout(() => void searchMemory(cwd, q).then((next) => { if (!stale) setResults(next) }, (e: Error) => { if (!stale) setError(e.message) }), 200)
    return () => { stale = true; clearTimeout(timer) }
  }, [cwd, open, memoryOpen, query, reloads])
  // Scheduled tasks load before the first opening, so the rows below do not jump down; they run by the clock,
  // so an open profile keeps looking. A failed load keeps the last list and is reported only on the Schedule tab.
  useEffect(() => {
    let stale = false
    const load = () => void fetchSchedules().then((next) => {
      if (!stale) { setSchedules(next); setScheduleError("") }
    }, (error: Error) => { if (!stale) setScheduleError(error.message || "Could not load schedules.") })
    load()
    const timer = open ? setInterval(load, 5_000) : undefined
    window.addEventListener("focus", load)
    return () => { stale = true; clearInterval(timer); window.removeEventListener("focus", load) }
  }, [open, covered, refreshKey, scheduleRetry])
  // The activity list follows new actions while it is on screen.
  useEffect(() => {
    if (!open || section !== "activity") return
    let stale = false
    const load = () => void fetchPersonalActivity().then((next) => {
      if (!stale) { setActivity(next); setActivityError("") }
    }, (error: Error) => { if (!stale) setActivityError(error.message || "Could not load activity.") })
    load()
    const timer = setInterval(load, 5_000)
    return () => { stale = true; clearInterval(timer) }
  }, [open, section, activityRetry])
  // A file opens for reading, unless it has an unsaved edit or does not exist yet.
  // Before paint, so a draft never flashes the reading view first.
  useLayoutEffect(() => {
    if (!file) return
    let stored: Draft | undefined
    try { stored = JSON.parse(sessionStorage.getItem(draftKey(file)) ?? "null") || undefined } catch { /* Ignore unavailable draft storage. */ }
    setDraft(stored)
    setEditing(!!stored || !file.revision)
  }, [file?.path]) // eslint-disable-line react-hooks/exhaustive-deps

  function show(next?: MemoryFile["key"], nextTopic?: string) {
    setError("")
    setDraft(undefined)
    setEditing(false)
    setSelected(next)
    setTopic(nextTopic)
    if (!nextTopic) topicFromIndex.current = false
  }
  function showOverview() {
    setMemoryOpen(false)
    setMemoryMenu(undefined)
    show()
  }
  function backFromFile() {
    if (topic && (!memoryOpen || topicFromIndex.current)) show("memory")
    else if (memoryOpen) show()
    else showOverview()
  }

  const edit = (content: string) => {
    const next = { content, revision: draft?.revision ?? file!.revision }
    setDraft(next)
    try { sessionStorage.setItem(draftKey(file!), JSON.stringify(next)) }
    catch { setError("Draft storage is full. Save or copy your edits before leaving this file.") }
  }
  const discard = () => {
    sessionStorage.removeItem(draftKey(file!))
    setDraft(undefined)
    setEditing(false)
    setError("")
    setReloads((count) => count + 1)
  }
  const save = async () => {
    if (!dirty || saving) return
    setSaving(true)
    setError("")
    try {
      const saved = await saveMemory(cwd, file, draft!)
      if (saved.name) setTopicFile(saved)
      else {
        setFiles((all) => all?.map((item) => item.key === saved.key ? saved : item))
        if (saved.key === "identity") onIdentityNameChange?.(parsePersonalIdentity(saved.content).name)
      }
      discard()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const forget = async () => {
    if (!topic || !await confirm({ title: `Forget “${topic.replace(/\.md$/, "")}”?`, description: "Deletes the note and its index entry, not earlier chats. Start a new chat to be sure it uses fresh memory.", confirmLabel: "Forget", danger: true })) return
    try {
      await forgetMemory(cwd, topic)
      if (memoryOpen) show()
      else show("memory")
      setReloads((count) => count + 1)
    } catch (e) { setError((e as Error).message) }
  }
  const reset = async () => {
    if (!await confirm({ title: "Reset memory?", description: "Deletes saved memory notes. Chats, files, identity and your profile stay. Start a new chat to be sure it uses fresh memory.", confirmLabel: "Reset", danger: true })) return
    try {
      await resetMemory(cwd)
      setQuery("")
      setReloads((count) => count + 1)
    } catch (e) { setError((e as Error).message) }
  }
  const sendImport = async () => {
    if (!importing?.trim()) return
    if (await onSendToAgent(importPrompt(importing))) {
      setImporting(undefined)
      setError("")
    } else setError("Couldn’t send the import. Try again.")
  }

  const identityFile = files?.find((entry) => entry.key === "identity")
  const soulFile = files?.find((entry) => entry.key === "soul")
  const userFile = files?.find((entry) => entry.key === "user")
  const memoryEntry = files?.find((entry) => entry.key === "memory")
  const identity = parsePersonalIdentity(identityFile?.content)
  const displayName = identityFile ? identity.name : (agentName || identity.name)
  const topics = memoryEntry?.topics ?? []
  const orderedSchedules = (schedules ?? [])
    .filter((task) => task.cwd === cwd)
    .sort((a, b) =>
      Number(b.enabled) - Number(a.enabled)
      || Number(!a.lastError) - Number(!b.lastError)
      || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity),
    )
  const tabs = [{ key: "profile", title: displayName, icon: User }]

  return (
    <div
      ref={root}
      tabIndex={-1}
      data-agent-profile=""
      aria-label={displayName}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) {
          event.stopPropagation()
          if (memoryMenu) setMemoryMenu(undefined)
          else if (selected) backFromFile()
          else if (memoryOpen) showOverview()
          else onClose()
        }
        else if (event.key === "s" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save() }
      }}
      className="noa-agent-profile flex h-full min-h-0 w-full flex-col bg-[var(--surface-page,#F9F9F7)] font-ui outline-none"
    >
      {/* The same strip as the right panel's, clear of the buttons fixed over this corner. */}
      <PanelTabStrip className="noa-titlebar-row h-11 pr-[100px]" style={dragRegion} controlStyle={noDragRegion} label={displayName} tabs={tabs} activeKey="profile" onSelect={showOverview} onClose={onClose} />
      {/* Hidden rather than removed while a file is open, so the avatar never reloads on the way back. */}
      <div className={`noa-panel-body noa-profile-overview px-2 pt-2 pb-4 ${selected || memoryOpen ? "hidden" : "flex flex-col"}`}>
        {/* The avatar and the rows' icons start on the tab icon's column; the pencil and chevrons centre under the corner button. */}
        <div className="flex items-center gap-related pr-2 pl-3">
          {avatar}
          <button type="button" className="noa-panel-button ml-auto size-6 !p-0" aria-label="Change avatar" title="Change avatar" onClick={onEditAvatar}><SquarePen size="sm" /></button>
        </div>
        {error && !selected && <p className="px-3 pt-3 text-caption text-[var(--text-danger)]" role="alert">{error}</p>}
        <div className="mt-3">
          <Segmented
            fullWidth
            value={section}
            options={[
              ["identity", "Identity"],
              ["connectors", "Connectors"],
              ["schedule", "Schedule"],
              ["activity", "Activity"],
            ]}
            onChange={(next) => setSection(next as "identity" | "connectors" | "schedule" | "activity")}
          />
        </div>

              <div hidden={section !== "connectors"}>
                <PersonalConnectorsSection open={open && !covered && section === "connectors" && !selected && !memoryOpen} cwd={cwd} runtime={connectorRuntime} />
              </div>
              {section === "identity" ? (
                <div className="mt-3 px-1" data-profile-identity="">
                  <Group>
                    <Row icon={User} title="Name & vibe" disabled={!identityFile} onClick={() => show("identity")} />
                    <Row icon={BookOpen} title="Soul" hint="Persona and boundaries" disabled={!soulFile} data-memory-row="soul" onClick={() => show("soul")} />
                    <Row icon={User} title="About you" disabled={!userFile} data-memory-row="user" onClick={() => show("user")} />
                    <Row icon={Brain} title="Memory" trailing={topics.length ? String(topics.length) : undefined} data-memory-row="memory" disabled={!memoryEntry} onClick={() => { show(); setMemoryOpen(true) }} />
                  </Group>
                </div>
              ) : section === "connectors" ? null : section === "activity" ? (
                <ProfileActivity activity={activity} error={activityError} onRetry={() => setActivityRetry((current) => current + 1)} />
              ) : (
                <div className="mt-3 px-1" data-profile-schedule="">
                  <Group>
                    <ProfileLoadState label="schedules" loaded={schedules !== undefined} empty={!orderedSchedules.length ? "No scheduled tasks." : undefined} error={scheduleError} onRetry={() => setScheduleRetry((current) => current + 1)} />
                    {orderedSchedules.map((task) => {
                        const latest = latestScheduleRun(task)
                        const paused = task.autoPaused && !task.enabled
                        const failed = !paused && (!!task.lastError || latest?.state === "failed")
                        const upcoming = task.enabled && task.nextRunAt ? nextLabel(task.nextRunAt) : task.enabled ? task.frequency.kind === "cron" ? "No next run" : "Scheduled" : task.frequency.kind === "manual" ? "Manual" : "Off"
                        const running = latest && isScheduleRunActive(latest)
                        return <Row
                          key={task.id}
                          failed={failed}
                          data-schedule-row=""
                          icon={Clock}
                          title={task.name}
                          trailing={task.mailWatchBlocked ? "Not monitoring" : paused ? "Paused" : failed ? "Failed" : running ? scheduleRunLabel(latest) : upcoming}
                          hint={`${scheduleProject(projects, task.cwd)} · ${task.mailWatchBlocked ? "Set Mail read access to Always allow" : task.lastError ?? task.summary}`}
                          onClick={onOpenSchedule}
                        />
                    })}
                    <Row icon={Clock} title="Manage schedules" onClick={onOpenSchedule} />
                  </Group>
                </div>
              )}
      </div>
      {memoryOpen && !selected && (
        <>
          <div className="noa-panel-toolbar noa-file-header">
            <button type="button" className="noa-panel-button" aria-label="Back to profile" title="Back" onClick={showOverview}><ArrowLeft size="sm" /></button>
            <span className="noa-panel-title">Memory</span>
            <button
              ref={memoryMenuTrigger}
              type="button"
              className="noa-panel-button"
              aria-label="Memory actions"
              aria-haspopup="menu"
              aria-expanded={!!memoryMenu}
              onClick={(event) => setMemoryMenu(memoryMenu ? undefined : anchorBelow(event.currentTarget))}
            ><MoreHorizontal size="sm" /></button>
            {memoryMenu && <PopupMenu anchor={memoryMenu} trigger={memoryMenuTrigger.current} label="Memory actions" minWidth={150} onClose={() => setMemoryMenu(undefined)} entries={[
              { label: "Import memory", onSelect: () => { setImporting(""); setMemoryMenu(undefined) } },
              { kind: "separator" },
              { label: "Reset memory", danger: true, onSelect: () => { setMemoryMenu(undefined); void reset() } },
            ]} />}
          </div>
          {error && <p className="noa-panel-error" role="alert">{error}</p>}
          <div className="noa-panel-body flex flex-col gap-related px-3 pb-4" data-profile-memory="">
            {importing !== undefined ? (
              <div className="flex flex-col gap-related">
                <textarea autoFocus value={importing} aria-label="Memory to import" placeholder="Paste memory here." onChange={(event) => setImporting(event.target.value)} className={`${fieldInput} h-28 resize-none py-2 text-chat-sm`} />
                <div className="flex justify-end gap-related">
                  <button type="button" className={actionButton} onClick={() => setImporting(undefined)}>Cancel</button>
                  <button type="button" className={primaryButton} disabled={!importing.trim()} onClick={() => void sendImport()}>Import</button>
                </div>
              </div>
            ) : <>
              <label className="flex h-8 shrink-0 items-center gap-related rounded-lg border border-[var(--border-default)] px-2 focus-within:border-[var(--accent-color)]">
                <Search size="sm" className="shrink-0 text-[var(--sidebar-text-muted)]" />
                <input type="search" value={query} placeholder="Search memories" aria-label="Search memories" spellCheck={false} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-chat-sm outline-none placeholder:text-[var(--sidebar-text-muted)]" />
              </label>
              <Group>
                {query.trim() ? (
                  results === undefined ? <p className="px-2 py-2 text-caption text-[var(--sidebar-text-muted)]" role="status">Searching…</p> :
                  results.length === 0 ? <p className="px-2 py-2 text-caption text-[var(--sidebar-text-muted)]">No matches.</p> :
                  results.map((result) => (
                    <Row key={result.name ?? "MEMORY.md"} icon={Brain} title={result.name?.replace(/\.md$/, "") ?? "Memory index"} detail={result.matches[0]} onClick={() => { topicFromIndex.current = false; show("memory", result.name) }} />
                  ))
                ) : <>
                  <Row icon={BookOpen} title="Memory index" disabled={!memoryEntry} onClick={() => show("memory")} />
                  {topics.map((entry) => (
                    <Row key={entry.name} icon={Brain} title={entry.name.replace(/\.md$/, "")} hint={edited(entry.modifiedAt)} onClick={() => { topicFromIndex.current = false; show("memory", entry.name) }} />
                  ))}
                </>}
              </Group>
            </>}
            <p className="px-2 text-caption leading-4 text-[var(--sidebar-text-muted)]">Stored on this device. Relevant context is sent to your model provider.</p>
          </div>
        </>
      )}
      {selected && (
        <>
          <div className="noa-panel-toolbar noa-file-header">
            <button type="button" className="noa-panel-button" aria-label={memoryOpen || topic ? "Back to memory" : `Back to ${displayName}`} title="Back" onClick={backFromFile}><ArrowLeft size="sm" /></button>
            <span className="noa-panel-title" title={file ? `${file.path}${file.target ? ` → ${file.target}` : ""}` : undefined}>{topic?.replace(/\.md$/, "") ?? (memoryOpen && selected === "memory" ? "Memory index" : FILE_TITLES[selected])}</span>
            {file && (editing ? <>
              <button type="button" className="noa-panel-button is-text" disabled={saving} onClick={discard}>{dirty ? "Discard" : "Cancel"}</button>
              <button type="button" className="noa-panel-button is-text is-primary" disabled={!dirty || saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
            </> : <>
              {topic && <button type="button" className="noa-panel-button" aria-label="Forget this memory" title="Forget" onClick={() => void forget()}><Trash2 size="sm" /></button>}
              <button type="button" className="noa-panel-button" aria-label="Edit file" title="Edit" onClick={() => setEditing(true)}><SquarePen size="sm" /></button>
            </>)}
          </div>
          {error && <p className="noa-panel-error" role="alert">{error}</p>}
          {!file && !error && <p className="noa-panel-notice" role="status">Loading…</p>}
          {file && (editing ? (
            <div className="noa-panel-body is-code">
              <textarea
                autoFocus
                aria-label={`Edit ${topic ?? FILE_TITLES[selected].toLowerCase()}`}
                className="noa-file-editor"
                value={draft?.content ?? file.content}
                placeholder="This file does not exist yet. Saving creates it."
                spellCheck={false}
                readOnly={saving}
                onChange={(event) => edit(event.target.value)}
              />
            </div>
          ) : (
            <div className="noa-panel-body px-5 pb-4">
              <OutputContext.Provider value={selected === "memory" ? { cwd: MEMORY_ROOT, onOpenFile: (path) => { if (!topic) topicFromIndex.current = true; show("memory", path) } } : {}}>
                <Markdown text={readable(file.content)} className="text-chat-sm" />
              </OutputContext.Provider>
            </div>
          ))}
        </>
      )}
      {dialog}
    </div>
  )
}
