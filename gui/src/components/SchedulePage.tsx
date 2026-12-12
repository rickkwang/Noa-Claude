import { useCallback, useEffect, useMemo, useState } from "react"
import { fetchSchedules, getCachedSchedules, scheduleAction, startScheduleTask, type ProjectInfo, type ScheduleFrequency, type ScheduleRun, type ScheduledTask } from "../api"
import { ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, Filter, Folder, MessageCircle, MoreHorizontal, Search, Settings } from "../lib/icons"
import { useConfirm } from "./ConfirmDialog"
import { PopupMenu, anchorBelow, type PopupMenuAnchor } from "./PopupMenu"
import { Row, Section, Toggle, fieldInput, primaryButton } from "./settings/controls"

type Kind = ScheduleFrequency["kind"]
const KINDS: [Kind, string][] = [["manual", "Manual"], ["once", "Once"], ["hourly", "Hourly"], ["daily", "Daily"], ["weekdays", "Weekdays"], ["weekly", "Weekly"], ["cron", "Cron expression"], ["mail", "New mail"]]
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const MODES: [string, string, string][] = [
  ["acceptEdits", "Accept edits", "Edits files without asking. Other actions wait for your approval in the sidebar."],
  ["default", "Ask permissions", "Asks before edits and commands. The run waits in the sidebar until you approve."],
  ["auto", "Auto", "Decides which actions are safe and runs them without asking."],
  ["plan", "Plan mode", "Reads and plans only. Makes no changes."],
]

interface Draft { id?: string; revision?: string; name: string; prompt: string; cwd: string; kind: Kind; time: string; weekday: number; cron: string; at: string; match: string; mode: string; model: string }

function toFrequency(draft: Draft): ScheduleFrequency {
  switch (draft.kind) {
    case "manual": case "hourly": return { kind: draft.kind }
    case "cron": return { kind: "cron", cron: draft.cron }
    case "once": return { kind: "once", at: draft.at }
    case "mail": return { kind: "mail", match: draft.match }
    case "weekly": return { kind: "weekly", time: draft.time, weekday: draft.weekday }
    default: return { kind: draft.kind, time: draft.time }
  }
}

function fromTask(task: ScheduledTask): Draft {
  const f = task.frequency
  return { id: task.id, revision: task.revision, name: task.name, prompt: task.prompt, cwd: task.cwd, mode: task.mode, model: task.model ?? "", kind: f.kind, time: "time" in f ? f.time : "09:00", weekday: f.kind === "weekly" ? f.weekday : 1, cron: f.kind === "cron" ? f.cron : "", at: f.kind === "once" ? f.at : tomorrowAtNine(), match: f.kind === "mail" ? f.match : "" }
}

// A local "YYYY-MM-DDTHH:MM" for the date-time field's starting value.
function tomorrowAtNine(): string {
  const at = new Date()
  at.setDate(at.getDate() + 1)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T09:00`
}

// What the frequency means in practice, shown under the schedule while editing.
function schedulePreview(draft: Draft): string {
  if (draft.kind === "manual") return "Runs only when you choose Run now."
  if (draft.kind === "once") {
    const at = Date.parse(draft.at)
    if (Number.isNaN(at)) return "Choose a date and time."
    return at <= Date.now() ? "This time has passed. Choose a future time or confirm a run when enabling this task." : `Runs ${nextLabel(at)}, then turns off.`
  }
  if (draft.kind === "mail") return "Checks every 2 minutes while Mail is open and Mail reading is on in Connectors. Runs once per new unread message whose sender or subject contains this text; leave it empty for any new mail."
  if (draft.kind === "hourly") return "Runs at the start of every hour."
  if (draft.kind === "cron") return "Five fields: minute, hour, day of month, month, day of week. Uses this computer’s time zone."
  const [hour, minute] = draft.time.split(":").map(Number)
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return "Choose a time."
  const now = new Date()
  for (let day = 0; day < 8; day++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour, minute)
    const weekday = at.getDay()
    const fits = draft.kind === "daily" || (draft.kind === "weekdays" ? weekday >= 1 && weekday <= 5 : weekday === draft.weekday)
    if (fits && at > now) return `Next run ${nextLabel(at.getTime())}.`
  }
  return ""
}

function ago(ms: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000))
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 1440) return `${Math.round(minutes / 60)}h ago`
  return `${Math.round(minutes / 1440)}d ago`
}

export function nextLabel(ms: number): string {
  const when = new Date(ms)
  const time = when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const days = Math.round((new Date(when).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000)
  return days === 0 ? `today at ${time}` : days === 1 ? `tomorrow at ${time}` : `${when.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} at ${time}`
}

const RUN_LABELS: Record<ScheduleRun["state"], string> = {
  starting: "Starting", running: "Running", waiting: "Waiting for approval or input", succeeded: "Succeeded",
  failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted", skipped: "Skipped",
}

export function isScheduleRunActive(run: ScheduleRun): boolean {
  return run.state === "starting" || run.state === "running" || run.state === "waiting"
}

export function latestScheduleRun(task: ScheduledTask): ScheduleRun | undefined {
  return task.runs?.find(isScheduleRunActive) ?? task.runs?.[0]
}

export const scheduleRunLabel = (run: ScheduleRun) =>
  run.state === "succeeded" && run.outcome ? (run.outcome === "quiet" ? "Checked, nothing to report" : "Sent to Briefings") : RUN_LABELS[run.state]

export const scheduleProject = (projects: ProjectInfo[], cwd: string) => projects.find((project) => project.path === cwd || project.sources.includes(cwd))?.name ?? cwd.split("/").pop() ?? cwd

// A native select with the chevron drawn over it; `width` sizes the wrapper and the select fills it.
function Select({ width, children, ...props }: { width: string } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={`relative shrink-0 ${width}`}>
      <select {...props} className={`${fieldInput} h-8 appearance-none pr-8`}>{children}</select>
      <ChevronDown size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--sidebar-text-muted)]" />
    </div>
  )
}
// A prompt box with the project picker in its footer, as in the composer.
function PromptBox({ label, value, onChange, placeholder, cwd, onCwd, projects, projectName }: { label: string; value: string; onChange: (value: string) => void; placeholder: string; cwd: string; onCwd: (cwd: string) => void; projects: ProjectInfo[]; projectName: (cwd: string) => string }) {
  return (
    <div className="flex flex-col rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)]">
      <textarea aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} rows={5} placeholder={placeholder} className="resize-none bg-transparent px-3 py-2.5 text-body leading-5 text-[var(--text-primary)] outline-none placeholder:text-[var(--sidebar-text-muted)]" />
      <div className="flex items-center border-t border-[var(--border-default)] px-1.5 py-1.5">
        <div className="relative inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-chat-sm text-[var(--sidebar-text-muted)] hover:bg-[var(--settings-fill-hover)] hover:text-[var(--text-primary)]">
          <Folder size={14} />
          {projectName(cwd)}
          <ChevronDown size={12} />
          <select aria-label="Project" value={cwd} onChange={(e) => onCwd(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0">
            {projects.map((project) => <option key={project.path} value={project.path}>{project.name}</option>)}
          </select>
        </div>
      </div>
    </div>
  )
}

type Sort = "name" | "next" | "last"
type Status = "all" | "on" | "off"
const iconButton = "inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-[var(--sidebar-text-muted)] hover:bg-[var(--settings-fill-hover)] hover:text-[var(--text-primary)]"
const backLink = "-ml-1 inline-flex items-center gap-1 self-start text-chat-sm text-[var(--sidebar-text-muted)] hover:text-[var(--text-primary)]"
const fieldHint = "text-caption leading-4 text-[var(--sidebar-text-muted)]"
const fieldLabel = "text-chat-sm font-medium leading-[18px] text-[var(--text-primary)]"
const blank = (cwd: string): Draft => ({ name: "", prompt: "", cwd, kind: "daily", time: "09:00", weekday: 1, cron: "", at: tomorrowAtNine(), match: "", mode: "acceptEdits", model: "" })

function sameSchedules(a: ScheduledTask[] | undefined, b: ScheduledTask[]): boolean {
  return a !== undefined && a.length === b.length && JSON.stringify(a) === JSON.stringify(b)
}

export function SchedulePage({ projects, activeCwd, onOpenTask }: { projects: ProjectInfo[]; activeCwd: string; onOpenTask: (cwd: string, id: string) => void }) {
  const { confirm, dialog } = useConfirm()
  const [tasks, setTasks] = useState<ScheduledTask[] | undefined>(() => getCachedSchedules())
  const [error, setError] = useState<string>()
  const [filter, setFilter] = useState("")
  const [draft, setDraft] = useState<Draft>()
  const [saving, setSaving] = useState(false)
  const [menu, setMenu] = useState<{ task: ScheduledTask; anchor: PopupMenuAnchor; trigger: Element }>()
  const [headerMenu, setHeaderMenu] = useState<{ kind: "new" | "filter" | "sort"; anchor: PopupMenuAnchor; trigger: Element }>()
  const [searching, setSearching] = useState(false)
  const [status, setStatus] = useState<Status>("all")
  const [sort, setSort] = useState<Sort>("name")
  const [compose, setCompose] = useState<{ request: string; cwd: string }>()
  const usable = useMemo(() => projects.filter((project) => !project.missing), [projects])
  const projectName = (cwd: string) => scheduleProject(projects, cwd)

  const applyTasks = useCallback((list: ScheduledTask[]) => {
    setTasks((prev) => sameSchedules(prev, list) ? prev : list)
  }, [])
  const refresh = useCallback(() => fetchSchedules().then((list) => { applyTasks(list); return list }, (e: Error) => { setError(e.message); return undefined }), [applyTasks])
  useEffect(() => {
    let cancelled = false
    const poll = () => {
      void fetchSchedules().then(
        (list) => { if (!cancelled) applyTasks(list) },
        (e: Error) => { if (!cancelled) setError(e.message) },
      )
    }
    poll()
    const onVisible = () => { if (document.visibilityState === "visible") poll() }
    const timer = setInterval(onVisible, 5_000)
    document.addEventListener("visibilitychange", onVisible)
    return () => { cancelled = true; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible) }
  }, [applyTasks])

  const mutate = async (work: Promise<ScheduledTask[]>) => {
    setError(undefined)
    try { setTasks(await work); return true } catch (e) {
      setError((e as Error).message)
      await refresh()
      return false
    }
  }
  const run = async (task: ScheduledTask) => {
    setError(undefined)
    try { const started = await startScheduleTask({ action: "run", id: task.id }); await refresh(); onOpenTask(started.cwd, started.sessionId) } catch (e) { setError((e as Error).message) }
  }
  const startCompose = async () => {
    if (!compose) return
    setError(undefined)
    setSaving(true)
    try { const started = await startScheduleTask({ action: "compose", ...compose }); setCompose(undefined); onOpenTask(started.cwd, started.sessionId) } catch (e) { setError((e as Error).message) }
    setSaving(false)
  }
  const defaultCwd = usable.find((p) => p.path === activeCwd)?.path ?? usable[0]?.path ?? activeCwd
  const remove = async (task: ScheduledTask) => {
    if (await confirm({ title: `Delete “${task.name}”?`, description: "Tasks this scheduled task already started are kept.", confirmLabel: "Delete", danger: true })) await mutate(scheduleAction({ action: "delete", id: task.id, expectedRevision: task.revision }))
  }
  const confirmPast = (at: string) => confirm({
    title: "Run this task now?",
    description: `${new Date(at).toLocaleString()} has passed. Noa will run the task at the next check, then turn it off.`,
    confirmLabel: "Run once",
  })
  const toggle = async (task: ScheduledTask, enabled: boolean) => {
    const f = task.frequency
    const runIfPast = enabled && f.kind === "once" && Date.parse(f.at) <= Date.now()
    if (runIfPast && !await confirmPast(f.at)) return
    await mutate(scheduleAction({ action: "update", id: task.id, expectedRevision: task.revision, enabled, runIfPast }))
  }
  const save = async (latest = tasks): Promise<void> => {
    if (!draft) return
    const previous = latest?.find(task => task.id === draft.id)
    const runIfPast = draft.kind === "once" && Date.parse(draft.at) <= Date.now() && previous?.enabled !== false
      && (previous?.frequency.kind !== "once" || previous.frequency.at !== draft.at)
    // The task can change while the form is open: a one-time run turns it off, or a chat edits it.
    if (previous && previous.revision !== draft.revision && !await confirm({
      title: "This task changed while you were editing",
      description: (
        <>
          <p className="m-0">Saving replaces the version below with yours. The task stays {previous.enabled ? "on" : "off"}.</p>
          <p className="m-0 mt-2 font-medium">{previous.name} · {previous.summary}</p>
          <p className="m-0 mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{previous.prompt}</p>
        </>
      ),
      confirmLabel: "Save mine",
    })) return
    if (runIfPast && !await confirmPast(draft.at)) return
    setSaving(true)
    setError(undefined)
    const expectedRevision = previous?.revision ?? draft.revision
    try {
      setTasks(await scheduleAction({ runIfPast, expectedRevision, action: draft.id ? "update" : "create", id: draft.id, name: draft.name, prompt: draft.prompt, cwd: draft.cwd, frequency: toFrequency(draft), mode: draft.mode, model: draft.model.trim() || undefined }))
      setDraft(undefined)
    } catch (e) {
      const list = await refresh()
      const current = list?.find(task => task.id === draft.id)
      if (current && current.revision !== expectedRevision) {
        setSaving(false)
        return save(list)
      }
      setError((e as Error).message)
    }
    setSaving(false)
  }

  const shown = useMemo(() => (tasks ?? [])
    .filter((task) => `${task.name} ${task.prompt}`.toLowerCase().includes(filter.trim().toLowerCase()))
    .filter((task) => status === "all" || (status === "on" ? task.enabled && task.frequency.kind !== "manual" : !task.enabled))
    .sort((a, b) => sort === "next" ? (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) : sort === "last" ? (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0) : 0),
    [tasks, filter, status, sort],
  )

  if (compose) {
    const close = () => { setCompose(undefined); setError(undefined) }
    return (
      <>
        <div className="flex flex-col gap-2">
          <button type="button" className={backLink} onClick={close}>
            <ChevronLeft size={14} />
            Scheduled
          </button>
          <h1 className="m-0 noa-serif text-[26px] leading-8 text-[var(--text-primary)]">Create with Noa</h1>
        </div>
        <div className="flex flex-col gap-2">
          <span className={fieldLabel}>What should run on a schedule?</span>
          <PromptBox label="What should run on a schedule?" value={compose.request} onChange={(request) => setCompose({ ...compose, request })} placeholder="Every weekday morning, review yesterday’s commits and list anything risky." cwd={compose.cwd} onCwd={(cwd) => setCompose({ ...compose, cwd })} projects={usable} projectName={projectName} />
          <span className="text-caption text-[var(--sidebar-text-muted)]">Claude asks anything it still needs, then sets the task up.</span>
        </div>
        {error && <p role="alert" className="m-0 text-chat-sm text-[var(--text-danger)]">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={`${primaryButton} !bg-transparent !text-[var(--text-primary)] border-[var(--border-default)]`} onClick={close}>Cancel</button>
          <button type="button" className={primaryButton} disabled={saving || !compose.request.trim() || !compose.cwd} onClick={startCompose}>Start</button>
        </div>
      </>
    )
  }

  if (draft) {
    const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch })
    const timed = draft.kind === "daily" || draft.kind === "weekdays" || draft.kind === "weekly"
    const personal = usable.find((project) => project.path === draft.cwd)?.kind === "personal"
    return (
      <>
        <div className="flex flex-col gap-2">
          <button type="button" className={backLink} onClick={() => { setDraft(undefined); setError(undefined) }}>
            <ChevronLeft size={14} />
            Scheduled
          </button>
          <h1 className="m-0 noa-serif text-[26px] leading-8 text-[var(--text-primary)]">{draft.id ? "Edit scheduled task" : "New scheduled task"}</h1>
        </div>
        <div className="flex flex-col gap-6">
          <label className="flex flex-col gap-2">
            <span className={fieldLabel}>Name <span className="font-normal text-[var(--sidebar-text-muted)]">(optional)</span></span>
            <input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="Defaults to the first line of the instructions" className={`${fieldInput} h-8`} />
          </label>
          <div className="flex flex-col gap-2">
            <span className={fieldLabel}>Instructions</span>
            <PromptBox label="Instructions" value={draft.prompt} onChange={(prompt) => set({ prompt })} placeholder={personal ? "Check my calendar and mail for anything urgent today." : "Review yesterday’s commits and list anything risky."} cwd={draft.cwd} onCwd={(cwd) => set({ cwd })} projects={usable} projectName={projectName} />
          </div>
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-2">
              <span className={fieldLabel}>Schedule</span>
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label="Frequency" value={draft.kind} onChange={(e) => set({ kind: e.target.value as Kind })} width="w-[150px]">
                  {KINDS.filter(([kind]) => kind !== "mail" || personal || draft.kind === "mail").map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
                </Select>
                {draft.kind === "weekly" && (
                  <Select aria-label="Day" value={draft.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })} width="w-[130px]">
                    {WEEKDAYS.map((day, i) => <option key={day} value={i}>{day}</option>)}
                  </Select>
                )}
                {timed && <input aria-label="Time" type="time" value={draft.time} onChange={(e) => set({ time: e.target.value })} className={`${fieldInput} h-8 !w-[88px] [&::-webkit-calendar-picker-indicator]:hidden`} />}
                {draft.kind === "once" && <input aria-label="Date and time" type="datetime-local" value={draft.at} onChange={(e) => set({ at: e.target.value })} className={`${fieldInput} h-8 !w-[200px]`} />}
                {draft.kind === "mail" && <input aria-label="Sender or subject contains" value={draft.match} onChange={(e) => set({ match: e.target.value })} placeholder="Sender or subject contains" spellCheck={false} className={`${fieldInput} h-8 !w-[200px]`} />}
                {draft.kind === "cron" && <input aria-label="Cron expression" value={draft.cron} onChange={(e) => set({ cron: e.target.value })} placeholder="0 9 * * 1-5" spellCheck={false} className={`${fieldInput} h-8 !w-[150px] font-mono`} />}
              </div>
              <span className={fieldHint}>{schedulePreview(draft)}</span>
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <span className={fieldLabel}>Permissions</span>
              {personal ? (
                <span className={fieldHint}>Personal tasks follow your Profile → Connectors settings instead of Coding permission modes.</span>
              ) : (
                <>
                  <Select aria-label="Permissions" value={draft.mode} onChange={(e) => set({ mode: e.target.value })} width="w-[150px]">
                    {MODES.map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
                  </Select>
                  <span className={fieldHint}>{MODES.find(([mode]) => mode === draft.mode)?.[2]}</span>
                </>
              )}
            </div>
          </div>
          <label className="flex flex-col gap-2">
            <span className={fieldLabel}>Model <span className="font-normal text-[var(--sidebar-text-muted)]">(optional)</span></span>
            <input value={draft.model} onChange={(e) => set({ model: e.target.value })} placeholder="Default model (e.g. claude-haiku-4-5)" spellCheck={false} className={`${fieldInput} h-8 max-w-[320px] font-mono`} />
            <span className={fieldHint}>Use a lighter model for routine briefings or checks. Pauses automatically after 3 unread runs.</span>
          </label>
        </div>
        {error && <p role="alert" className="m-0 text-chat-sm text-[var(--text-danger)]">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={`${primaryButton} !bg-transparent !text-[var(--text-primary)] border-[var(--border-default)]`} onClick={() => { setDraft(undefined); setError(undefined) }}>Cancel</button>
          <button type="button" className={primaryButton} disabled={saving || !draft.prompt.trim() || !draft.cwd} onClick={() => save()}>{draft.id ? "Save" : "Create"}</button>
        </div>
        {dialog}
      </>
    )
  }

  const open = (kind: "new" | "filter" | "sort") => (e: React.MouseEvent) => setHeaderMenu({ kind, anchor: anchorBelow(e.currentTarget), trigger: e.currentTarget })
  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <h1 className="m-0 noa-serif text-[26px] leading-8 text-[var(--text-primary)]">Scheduled</h1>
        <div className="flex items-center gap-1">
          {(tasks?.length ?? 0) > 0 && (
            <>
              <button type="button" aria-label="Search scheduled tasks" aria-pressed={searching} className={iconButton} onClick={() => { setSearching(!searching); setFilter("") }}><Search size={15} /></button>
              <button type="button" aria-label="Filter scheduled tasks" aria-haspopup="menu" className={`${iconButton} ${status !== "all" ? "text-[var(--text-primary)]" : ""}`} onClick={open("filter")}><Filter size={15} /></button>
              <button type="button" aria-label="Sort scheduled tasks" aria-haspopup="menu" className={iconButton} onClick={open("sort")}><ArrowUpDown size={15} /></button>
            </>
          )}
          <button type="button" aria-haspopup="menu" className={`${primaryButton} ml-1.5`} onClick={open("new")}>
            New task
            <ChevronDown size={13} />
          </button>
        </div>
      </div>
      <p className="-mt-3 m-0 text-chat-sm text-[var(--sidebar-text-muted)]">Scheduled tasks run in the background while Noa stays in your menu bar and your computer is awake.</p>
      {searching && (tasks?.length ?? 0) > 0 && (
        <label className="flex h-7 w-full max-w-[320px] items-center gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--text-primary)_5%,transparent)] px-2.5 text-[var(--sidebar-text-muted)] focus-within:bg-[color-mix(in_srgb,var(--text-primary)_7%,transparent)]">
          <Search size={13} className="shrink-0" />
          <input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search scheduled tasks" aria-label="Search scheduled tasks" className="min-w-0 flex-1 bg-transparent text-chat-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--sidebar-text-muted)]" />
        </label>
      )}
      {error && <p role="alert" className="m-0 text-chat-sm text-[var(--text-danger)]">{error}</p>}
      {tasks === undefined ? (
        !error && <p className="m-0 text-chat-sm text-[var(--sidebar-text-muted)]">Loading scheduled tasks</p>
      ) : tasks.length === 0 ? (
        <p className="m-0 py-6 text-center text-chat-sm text-[var(--sidebar-text-muted)]">No scheduled tasks yet. Create one to run a prompt on a schedule.</p>
      ) : shown.length === 0 ? (
        <p className="m-0 py-6 text-center text-chat-sm text-[var(--sidebar-text-muted)]">{filter.trim() ? `No scheduled tasks match “${filter.trim()}”` : "No scheduled tasks match this filter."}</p>
      ) : (
        <Section>
          {shown.map((task) => {
            const latest = latestScheduleRun(task)
            return (
              <div key={task.id}>
                <Row
                  label={task.name}
                  description={
                    <>
                      {task.summary} · {projectName(task.cwd)}
                      {task.enabled && task.nextRunAt ? ` · next ${nextLabel(task.nextRunAt)}` : task.enabled && task.frequency.kind === "cron" ? " · No possible run date. Edit the schedule." : task.frequency.kind !== "manual" && !task.enabled ? " · off" : ""}
                      {task.lastError && task.lastError !== latest?.error && <span className="text-[var(--text-danger)]"> · {task.lastError}</span>}
                      {latest && (
                        <>
                          {" · "}
                          {latest.sessionId ? (
                            <button
                              type="button"
                              onClick={() => onOpenTask(latest.cwd ?? task.cwd, latest.sessionId!)}
                              className={`cursor-pointer underline-offset-2 hover:underline ${
                                latest.state === "failed"
                                  ? "text-[var(--text-danger)]"
                                  : isScheduleRunActive(latest)
                                    ? "font-medium text-[var(--text-primary)]"
                                    : "hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {scheduleRunLabel(latest)}{!isScheduleRunActive(latest) ? ` ${ago(latest.startedAt)}` : ""}
                            </button>
                          ) : (
                            <span className={latest.state === "failed" ? "text-[var(--text-danger)]" : undefined}>
                              {scheduleRunLabel(latest)}{!isScheduleRunActive(latest) ? ` ${ago(latest.startedAt)}` : ""}
                            </span>
                          )}
                        </>
                      )}
                      {!latest && task.lastRunAt && !task.lastError && task.lastSessionId && (
                        <> · <button type="button" className="cursor-pointer underline-offset-2 hover:text-[var(--text-primary)] hover:underline" onClick={() => onOpenTask(task.cwd, task.lastSessionId!)}>Result unknown · {ago(task.lastRunAt)}</button></>
                      )}
                    </>
                  }
                >
                  <div className="flex items-center gap-2">
                    {task.frequency.kind !== "manual" && <Toggle checked={task.enabled} label={`${task.enabled ? "Turn off" : "Turn on"} ${task.name}`} onChange={(enabled) => toggle(task, enabled)} />}
                    <button
                      type="button"
                      aria-label={`Actions for ${task.name}`}
                      aria-haspopup="menu"
                      onClick={(e) => setMenu({ task, anchor: anchorBelow(e.currentTarget), trigger: e.currentTarget })}
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-[var(--sidebar-text-muted)] hover:bg-[var(--settings-fill-hover)] hover:text-[var(--text-primary)]"
                    >
                      <MoreHorizontal size={16} />
                    </button>
                  </div>
                </Row>
                {!!task.runs?.length && (
                  <details className="group px-4 pb-3 text-caption text-[var(--sidebar-text-muted)]">
                    <summary className="inline-flex cursor-pointer list-none items-center gap-1 select-none hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
                      <ChevronRight size={12} className="shrink-0 transition-transform duration-150 group-open:rotate-90" />
                      <span>Run history ({task.runs.length})</span>
                    </summary>
                    <ul className="mt-2 mb-0 flex list-none flex-col gap-1.5 border-t border-[var(--divider-subtle)] pt-2 pl-0">
                      {task.runs.map(run => (
                        <li key={run.id} className="break-words">
                          <div className="flex flex-wrap items-baseline gap-x-1.5">
                            {run.sessionId ? (
                              <button
                                type="button"
                                className={`cursor-pointer underline-offset-2 hover:underline ${
                                  run.state === "failed"
                                    ? "text-[var(--text-danger)]"
                                    : isScheduleRunActive(run)
                                      ? "font-medium text-[var(--text-primary)]"
                                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                                onClick={() => onOpenTask(run.cwd ?? task.cwd, run.sessionId!)}
                              >
                                {scheduleRunLabel(run)}
                              </button>
                            ) : (
                              <span className={run.state === "failed" ? "text-[var(--text-danger)]" : undefined}>{scheduleRunLabel(run)}</span>
                            )}
                            <span>·</span>
                            <span>{run.trigger === "manual" ? "Manual" : run.trigger === "event" ? "New mail" : "Scheduled"}</span>
                            <span>·</span>
                            <span className="tabular-nums">{new Date(run.startedAt).toLocaleString()}</span>
                          </div>
                          {run.error && <span className="mt-0.5 block text-[var(--text-danger)]">{run.error}</span>}
                          {run.note && <span className="mt-0.5 block">{run.note}</span>}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )
          })}
        </Section>
      )}
      {menu && (
        <PopupMenu
          anchor={menu.anchor}
          trigger={menu.trigger}
          label={`Actions for ${menu.task.name}`}
          onClose={() => setMenu(undefined)}
          entries={[
            { label: "Run now", onSelect: () => run(menu.task) },
            { label: "Edit", onSelect: () => setDraft(fromTask(menu.task)) },
            { label: "Duplicate", onSelect: () => { mutate(scheduleAction({ action: "duplicate", id: menu.task.id, expectedRevision: menu.task.revision })) } },
            { kind: "separator" },
            { label: "Delete", danger: true, onSelect: () => remove(menu.task) },
          ]}
        />
      )}
      {headerMenu && (
        <PopupMenu
          anchor={headerMenu.anchor}
          trigger={headerMenu.trigger}
          label={headerMenu.kind === "new" ? "New task" : headerMenu.kind === "filter" ? "Filter scheduled tasks" : "Sort scheduled tasks"}
          onClose={() => setHeaderMenu(undefined)}
          entries={
            headerMenu.kind === "new"
              ? [
                  { label: "Create with Noa", icon: MessageCircle, onSelect: () => setCompose({ request: "", cwd: defaultCwd }) },
                  { label: "Set up manually", icon: Settings, onSelect: () => setDraft(blank(defaultCwd)) },
                ]
              : headerMenu.kind === "filter"
                ? ([["all", "All"], ["on", "On"], ["off", "Off"]] as const).map(([value, label]) => ({ label, checked: status === value, onSelect: () => setStatus(value) }))
                : ([["name", "Name"], ["next", "Next run"], ["last", "Last run"]] as const).map(([value, label]) => ({ label, checked: sort === value, onSelect: () => setSort(value) }))
          }
        />
      )}
      {dialog}
    </>
  )
}
