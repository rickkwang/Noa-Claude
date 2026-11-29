import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react"
import { fetchMemory, fetchMemoryTopic, fetchSchedules, saveMemory, type MemoryFile, type ProjectInfo, type ScheduledTask } from "../api"
import { ArrowLeft, BookOpen, Brain, ChevronRight, Clock, SquarePen, User } from "../lib/icons"
import { Markdown, OutputContext } from "./Markdown"
import { PanelTabStrip } from "./PanelTabStrip"
import { PersonalConnectorsSection } from "./PersonalConnectorsSection"
import { nextLabel, scheduleProject } from "./SchedulePage"
import { Segmented } from "./settings/controls"

const FILES: Record<MemoryFile["key"], { title: string; scope: string; icon: typeof BookOpen }> = {
  identity: { title: "Identity", scope: "Name & vibe", icon: User },
  soul: { title: "Soul", scope: "Persona & boundaries", icon: BookOpen },
  user: { title: "About you", scope: "Personal profile", icon: User },
  instructions: { title: "Instructions", scope: "All projects", icon: BookOpen },
  memory: { title: "Memory", scope: "This workspace", icon: Brain },
}
const CODING_KEYS: MemoryFile["key"][] = ["instructions", "memory"]
const TABS = [{ key: "profile", title: "Profile", icon: User }]
const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties
const noDragRegion = { WebkitAppRegion: "no-drag" } as CSSProperties
const edited = (time: number | null) => time === null ? "Not created" : `Edited ${new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`

function parseIdentity(content?: string): { name: string; tagline: string; vibe: string } {
  const field = (label: string) => content?.match(new RegExp(`^\\s*${label}\\s*:\\s*(.+)$`, "im"))?.[1]?.trim()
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

type Draft = { content: string; revision: string }
// An unsaved edit outlives the panel closing or the project changing.
const draftKey = (file: MemoryFile) => `noa-memory-draft:${file.path}`

// A titled group of rows on the overview.
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h3 className="flex min-h-10 items-end pb-1.5 pl-[13px] text-body font-medium">{title}</h3>
      <div className="flex shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[color-mix(in_srgb,var(--bg-card,#FFFFFF)_30%,transparent)]">{children}</div>
    </>
  )
}

// A row without an icon keeps its title in the same column as the others.
function Row({ icon: Icon, title, detail, failed, ...button }: { icon?: typeof Clock; title: string; detail?: string; failed?: boolean } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title">) {
  return (
    <button type="button" {...button} className="flex w-full cursor-pointer items-center gap-[5px] py-3 pr-3 pl-3 text-left transition-colors enabled:hover:bg-[var(--fill-hover)] disabled:cursor-default [&+&]:border-t [&+&]:border-[var(--divider-subtle)]">
      {Icon ? <Icon size={16} className="shrink-0 text-[var(--icon-ink)]" /> : <span className="w-4 shrink-0" />}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={`truncate text-chat-sm leading-[18px] ${detail ? "font-medium" : "text-[var(--sidebar-text-muted)]"}`}>{title}</span>
        {detail && <span title={failed ? detail : undefined} className={`truncate text-caption leading-4 ${failed ? "text-[var(--text-danger)]" : "text-[var(--sidebar-text-muted)]"}`}>{detail}</span>}
      </span>
      <ChevronRight size={14} className="shrink-0 text-[var(--sidebar-text-muted)]" />
    </button>
  )
}

/** The agent's profile in the right column: its avatar, what it has scheduled, and the instructions and memory it works from. */
export function AgentProfile({ cwd, projects, open, covered, refreshKey, avatar, onClose, onEditAvatar, onOpenSchedule }: {
  cwd: string; projects: ProjectInfo[]; open: boolean; covered: boolean; refreshKey: number; avatar: ReactNode
  onClose: () => void; onEditAvatar: () => void; onOpenSchedule: () => void
}) {
  const [schedules, setSchedules] = useState<ScheduledTask[]>([])
  const [files, setFiles] = useState<MemoryFile[]>()
  const [section, setSection] = useState<"identity" | "connectors" | "schedule">("identity")
  const [selected, setSelected] = useState<MemoryFile["key"]>()
  // The file the memory index linked to, while one is open.
  const [topic, setTopic] = useState<string>()
  const [topicFile, setTopicFile] = useState<MemoryFile>()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Draft>()
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  // Bumped by discarding an edit, which reloads the file as it is on disk now.
  const [reloads, setReloads] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const file = topic ? (topicFile?.name === topic ? topicFile : undefined) : files?.find((item) => item.key === selected)
  const dirty = !!file && !!draft && draft.content !== file.content

  // Another project has its own memory, so the panel starts over; avatar and layout stay as they are.
  const [shownCwd, setShownCwd] = useState(cwd)
  if (shownCwd !== cwd) {
    setShownCwd(cwd)
    setFiles(undefined)
    setTopicFile(undefined)
    show()
  }
  // Keys keep working after the control that had focus goes away with its view.
  useEffect(() => { if (open && !root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true }) }, [open, selected, topic, editing])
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
  // Scheduled tasks load before the first opening, so the rows below do not jump down; they run by the clock,
  // so an open profile keeps looking. A full-window page covering it may have changed them. A failed load keeps the
  // last list rather than reporting over the file being read or edited.
  useEffect(() => {
    let stale = false
    const load = () => void fetchSchedules().then((next) => { if (!stale) setSchedules(next) }, () => {})
    load()
    const timer = open ? setInterval(load, 30_000) : undefined
    window.addEventListener("focus", load)
    return () => { stale = true; clearInterval(timer); window.removeEventListener("focus", load) }
  }, [open, covered, refreshKey])
  // Failed tasks come first, then whatever runs soonest.
  const upcoming = schedules.filter((task) => task.enabled && task.nextRunAt)
    .sort((a, b) => Number(!a.lastError) - Number(!b.lastError) || a.nextRunAt! - b.nextRunAt!)
    .slice(0, 3)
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
      else setFiles((all) => all?.map((item) => item.key === saved.key ? saved : item))
      discard()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      ref={root}
      tabIndex={-1}
      data-agent-profile=""
      aria-label="Profile"
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.stopPropagation(); onClose() }
        else if (event.key === "s" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save() }
      }}
      className="noa-agent-profile flex h-full min-h-0 w-full flex-col bg-[var(--surface-page,#F9F9F7)] font-ui outline-none"
    >
      {/* The same strip as the right panel's, clear of the buttons fixed over this corner. */}
      <PanelTabStrip className="h-11 pr-[100px]" style={dragRegion} controlStyle={noDragRegion} label="Profile" tabs={TABS} activeKey="profile" onSelect={() => show()} onClose={onClose} />
      {/* Hidden rather than removed while a file is open, so the avatar never reloads on the way back. */}
      <div className={`noa-panel-body px-[7px] pt-2 pb-4 ${selected ? "hidden" : "flex flex-col"}`}>
        {/* The avatar and the rows' icons start on the tab icon's column; the pencil and chevrons centre under the corner button. */}
        <div className="flex items-center gap-3 pr-2 pl-[13px]">
          {avatar}
          <button type="button" className="noa-panel-button ml-auto size-6 !p-0" aria-label="Change avatar" title="Change avatar" onClick={onEditAvatar}><SquarePen size={14} /></button>
        </div>
        {error && !selected && <p className="px-[13px] pt-3 text-caption text-[var(--text-danger)]" role="alert">{error}</p>}
        {(() => {
          const isPersonalProfile = !!files?.some((entry) => entry.key === "soul" || entry.key === "identity") || projects.some((p) => p.kind === "personal" && p.path === cwd)
          if (!isPersonalProfile) {
            return (
              <>
                {upcoming.length > 0 && (
                  <Group title="Scheduled">
                    {upcoming.map((task) => (
                      <Row key={task.id} data-schedule-row="" icon={Clock} title={task.name} failed={!!task.lastError} detail={`${scheduleProject(projects, task.cwd)} · ${task.lastError ?? nextLabel(task.nextRunAt!)}`} onClick={onOpenSchedule} />
                    ))}
                    <Row title="See all scheduled tasks" onClick={onOpenSchedule} />
                  </Group>
                )}
                <Group title="Context">
                  {CODING_KEYS.map((key) => {
                    const { title, scope, icon } = FILES[key]
                    const item = files?.find((entry) => entry.key === key)
                    const resolvedScope = key === "memory" ? "This project" : scope
                    return <Row key={key} disabled={!item} data-memory-row={key} icon={icon} title={title} detail={`${resolvedScope}${item ? ` · ${edited(item.modifiedAt)}` : ""}`} onClick={() => show(key)} />
                  })}
                </Group>
              </>
            )
          }
          const identityFile = files?.find((entry) => entry.key === "identity")
          const soulFile = files?.find((entry) => entry.key === "soul")
          const userFile = files?.find((entry) => entry.key === "user")
          const memoryEntry = files?.find((entry) => entry.key === "memory")
          const identity = parseIdentity(identityFile?.content)
          const topics = memoryEntry?.topics ?? []
          const orderedSchedules = [...schedules].sort((a, b) =>
            Number(b.cwd === cwd) - Number(a.cwd === cwd)
            || Number(b.enabled) - Number(a.enabled)
            || Number(!a.lastError) - Number(!b.lastError)
            || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity),
          )
          return (
            <>
              <div className="mt-3">
                <Segmented
                  fullWidth
                  value={section}
                  options={[
                    ["identity", "Identity"],
                    ["connectors", "Connectors"],
                    ["schedule", "Schedule"],
                  ]}
                  onChange={(next) => setSection(next as "identity" | "connectors" | "schedule")}
                />
              </div>

              {section === "identity" ? (
                <div className="mt-1 flex flex-col">
                  <Group title="Identity">
                    <div className="flex flex-col gap-2 px-3 py-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="truncate text-body font-medium text-[var(--text-primary)]">{identity.name}</span>
                          <span className="text-caption leading-4 text-[var(--sidebar-text-muted)]">{identity.tagline}</span>
                        </div>
                        <button
                          type="button"
                          disabled={!identityFile}
                          aria-label="Edit identity"
                          title="Edit identity"
                          onClick={() => show("identity")}
                          className="noa-panel-button size-6 shrink-0 !p-0 disabled:opacity-50"
                        >
                          <SquarePen size={13} />
                        </button>
                      </div>
                      <div className="flex flex-col gap-0.5 border-t border-[var(--divider-subtle)] pt-2">
                        <span className="text-caption text-[var(--sidebar-text-muted)]">Vibe</span>
                        <span className="text-chat-sm leading-[18px] text-[var(--text-primary)]">{identity.vibe}</span>
                      </div>
                    </div>
                  </Group>

                  <Group title="Context">
                    <Row
                      disabled={!soulFile}
                      data-memory-row="soul"
                      icon={BookOpen}
                      title="Soul"
                      detail={`Persona & boundaries${soulFile ? ` · ${edited(soulFile.modifiedAt)}` : ""}`}
                      onClick={() => show("soul")}
                    />
                    <Row
                      disabled={!userFile}
                      data-memory-row="user"
                      icon={User}
                      title="About you"
                      detail={`Personal profile${userFile ? ` · ${edited(userFile.modifiedAt)}` : ""}`}
                      onClick={() => show("user")}
                    />
                    <Row
                      disabled={!memoryEntry}
                      data-memory-row="memory"
                      icon={Brain}
                      title="Memory"
                      detail={`Personal memory${memoryEntry ? ` · ${edited(memoryEntry.modifiedAt)}` : ""}`}
                      onClick={() => show("memory")}
                    />
                  </Group>

                  {topics.length > 0 && (
                    <Group title="Memory notes">
                      {topics.map((entry) => (
                        <Row
                          key={entry.name}
                          icon={Brain}
                          title={entry.name.replace(/\.md$/, "")}
                          detail={edited(entry.modifiedAt)}
                          onClick={() => show("memory", entry.name)}
                        />
                      ))}
                    </Group>
                  )}
                </div>
              ) : section === "connectors" ? (
                <PersonalConnectorsSection open={open && section === "connectors"} />
              ) : (
                <div className="mt-2 flex flex-col">
                  <Group title="Scheduled tasks">
                    {orderedSchedules.length === 0 ? (
                      <div className="px-3.5 py-4 text-chat-sm text-[var(--sidebar-text-muted)]">
                        No scheduled tasks yet. Create one to run daily summaries, briefings, or recurring checks automatically.
                      </div>
                    ) : (
                      orderedSchedules.map((task) => (
                        <Row
                          key={task.id}
                          data-schedule-row=""
                          icon={Clock}
                          title={task.name}
                          failed={!!task.lastError}
                          detail={`${scheduleProject(projects, task.cwd)} · ${task.lastError ?? (task.enabled && task.nextRunAt ? nextLabel(task.nextRunAt) : task.enabled ? task.summary : "Paused")}`}
                          onClick={onOpenSchedule}
                        />
                      ))
                    )}
                    <Row title="Manage all schedules" onClick={onOpenSchedule} />
                  </Group>
                </div>
              )}
            </>
          )
        })()}
      </div>
      {selected && (
        <>
          <div className="noa-panel-toolbar noa-file-header">
            <button type="button" className="noa-panel-button" aria-label={topic ? "Back to memory" : "Back to profile"} title="Back" onClick={() => show(topic ? "memory" : undefined)}><ArrowLeft size={14} /></button>
            <span className="noa-panel-title">{topic ?? FILES[selected].title}</span>
            {file && (editing ? <>
              <button type="button" className="noa-panel-button is-text" disabled={saving} onClick={discard}>{dirty ? "Discard" : "Cancel"}</button>
              <button type="button" className="noa-panel-button is-text is-primary" disabled={!dirty || saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
            </> : <button type="button" className="noa-panel-button" aria-label="Edit file" title="Edit" onClick={() => setEditing(true)}><SquarePen size={14} /></button>)}
          </div>
          {file && <p className="noa-panel-notice">{file.path}{file.target && ` → ${file.target}`}</p>}
          {error && <p className="noa-panel-error" role="alert">{error}</p>}
          {file && (editing ? (
            <div className="noa-panel-body is-code">
              <textarea
                autoFocus
                aria-label={`Edit ${topic ?? FILES[selected].title.toLowerCase()}`}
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
              <OutputContext.Provider value={selected === "memory" ? { cwd: MEMORY_ROOT, onOpenFile: (path) => show("memory", path) } : {}}>
                <Markdown text={readable(file.content)} className="text-chat-sm" />
              </OutputContext.Provider>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
