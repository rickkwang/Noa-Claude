import { memo, useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { createPortal } from "react-dom"
import type { AgentTask, Block, ToolBlock } from "../agent/reducer"
import { parseAutoModeDenial, type AutoModeDenialInfo } from "../agent/autoModeDenial"
import { formatElapsed, partialInput, shellStepLabel, toolActivityLabel, toolDiffStats, toolElapsedMs, toolRowSteps, toolShellSteps, type ShellStep } from "../agent/toolActivity"
import { BookOpen, Check, ChevronRight, ChevronUp, Copy, Edit2, FileText, Globe, List, Photo, Search, Stop, Terminal, Tool, Users, X } from "../lib/icons"
import { diffLines } from "diff"
import { Collapsible } from "./Collapsible"
import { Lightbox, type LightboxItem } from "./Lightbox"
import { CodeBlock, Markdown, OutputContext } from "./Markdown"
import { Widget } from "./RichContent"
import { SubagentActivity } from "./SubagentActivity"
import { ThinkingActivity } from "./ThinkingActivity"

// A tool call as a quiet activity line; body details stay collapsed until requested.
export function ToolCard({ block, step: stepProp, defaultOpen = false, active = block.status === "running", task, tasks, onStopTask, onOpenTask }: {
  block: ToolBlock
  // One file action of a shell command shown as its own row; a single-action command picks its own.
  step?: ShellStep
  defaultOpen?: boolean
  active?: boolean
  task?: AgentTask
  tasks?: AgentTask[]
  onStopTask?: (id: string) => void
  onOpenTask?: (id?: string) => void
}) {
  const { onOpenImages, threadTitle } = useContext(OutputContext)
  const steps = stepProp ? undefined : toolShellSteps(block)
  const step = stepProp ?? (steps?.length === 1 ? steps[0] : undefined)
  const baseLabel = step ? shellStepLabel(step, block.status !== "running") : toolActivityLabel(block, threadTitle)
  const live = task ? task.status === "running" : active && block.status === "running"
  const label = task
    ? {
        action: task.status === "unknown" ? "Subagent disconnected:" : task.status === "running" ? "Subagent working:" : task.status === "failed" ? "Subagent failed:" : task.status === "stopped" ? "Subagent stopped:" : "Subagent finished:",
        detail: task.description,
      }
    : baseLabel
  const [open, setOpen] = useState(defaultOpen)
  const userToggled = useRef(false)
  const [preview, setPreview] = useState<number>()
  const [rawOpen, setRawOpen] = useState(false)
  const rawCode = rawOpen ? (block.rawResult !== undefined ? JSON.stringify(block.rawResult, null, 2) : block.output) : undefined
  const [now, setNow] = useState(Date.now())
  const Icon = toolIcon(block, step ?? steps?.[0])
  const autoModeDenial = parseAutoModeDenial(block)
  // A call auto mode stopped never ran, so it has no diff to report.
  const diffStats = autoModeDenial ? undefined : toolDiffStats(block)
  const elapsed = toolElapsedMs(block, now)
  const elapsedLabel = block.name === "Bash" && !step && elapsed !== undefined
    ? block.status === "running"
      ? `for ${formatElapsed(elapsed)}`
      : block.status === "stopped"
        ? `after ${formatElapsed(elapsed)}`
        : block.status === "done" ? `in ${formatElapsed(elapsed)}` : undefined
    : undefined

  useEffect(() => {
    if (!userToggled.current) setOpen(defaultOpen)
  }, [defaultOpen])
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])

  if (block.name === "ShowWidget") {
    const done = typeof block.input.widget_code === "string"
    const input = done ? block.input : partialInput(block.partialJson, ["title", "widget_code"])
    if (typeof input.widget_code === "string" && input.widget_code) return <Widget title={typeof input.title === "string" ? input.title : ""} code={input.widget_code} done={done} />
  }
  if ((block.name === "Agent" || block.name === "Task") && (!autoModeDenial || task)) return <SubagentActivity blocks={[block]} tasks={tasks ?? (task ? [task] : [])} onOpenTask={onOpenTask} details={!onOpenTask && task ? <TaskDetail task={task} tasks={tasks} onStopTask={onStopTask} /> : undefined} />

  return (
    <div className="group/tool not-prose text-body" data-tool-activity={block.id}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${label.action}${label.detail ? ` ${label.detail}` : ""}`}
        onClick={() => {
          userToggled.current = true
          setOpen((value) => !value)
        }}
        className="-mx-3 flex min-h-7 w-[calc(100%+1.5rem)] min-w-0 cursor-pointer items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-sm px-3 py-1.5 text-left text-[length:var(--text-chat-sm)] leading-5 select-none text-[var(--text-tertiary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary,#2D2D2B)]">
        <Icon size={14} className="shrink-0" aria-hidden="true" />
        <span className={`min-w-0 flex-1 truncate ${live ? "noa-shimmer" : ""}`}>
          <span>{label.action}</span>
          {label.detail && <span> {label.detail}</span>}
        </span>
        {autoModeDenial && (
          <span data-auto-mode-denial={autoModeDenial.kind} className="shrink-0 text-[var(--text-secondary)]">
            {autoModeDenial.label}
          </span>
        )}
        {elapsedLabel && <span className="shrink-0 tabular-nums opacity-80">{elapsedLabel}</span>}
        {diffStats && (
          <span className="shrink-0 text-caption tabular-nums">
            {diffStats.additions > 0 && <span className="text-[var(--diff-added,#168447)]">+{diffStats.additions}</span>}
            {diffStats.deletions > 0 && <span className="ms-1 text-[var(--diff-removed,#C24444)]">-{diffStats.deletions}</span>}
          </span>
        )}
        <ChevronRight size={12} className={`shrink-0 opacity-0 transition-[transform,opacity] duration-300 group-hover/tool:opacity-100 group-focus-visible/tool:opacity-100 ${open ? "rotate-90" : ""}`} />
      </button>
      <Collapsible open={open}>
        <div className={`mt-1 mb-2 flex flex-col gap-2 [&>.noa-code-block]:my-0 ${block.name === "Bash" && !task ? "" : "ps-1"}`}>
          {autoModeDenial && <AutoModeDenialNote denial={autoModeDenial} />}
          {task ? <TaskDetail task={task} tasks={tasks} onStopTask={onStopTask} onOpenTask={onOpenTask} />
            : autoModeDenial && !DENIED_INPUT_TOOLS.has(block.name) ? null
            : <ToolBody block={autoModeDenial ? { ...block, output: undefined } : block} denied={!!autoModeDenial} active={active} onRaw={() => setRawOpen(true)} onCollapse={() => setOpen(false)} />}
          {!!block.images?.length && (
            <ToolImages
              images={block.images}
              onOpen={(items, index) => onOpenImages ? onOpenImages(items, index) : setPreview(index)}
              preview={preview}
              onPreview={setPreview}
            />
          )}
        </div>
      </Collapsible>
      {rawOpen && rawCode && (
        <RawOutputDialog title={block.name.startsWith("mcp__") ? rawMcpTitle(block.name) : label.action} language={block.name.startsWith("mcp__") ? "json" : "output"} code={rawCode} onClose={() => setRawOpen(false)} />
      )}
    </div>
  )
}

export function TaskDetail({ task, tasks, onStopTask, onOpenTask }: {
  task: AgentTask
  tasks?: AgentTask[]
  onStopTask?: (id: string) => void
  onOpenTask?: (id?: string) => void
}) {
  const completed = task.status === "completed"
  const blocks = task.turns.flatMap(turn => turn.role === "assistant" ? turn.blocks : [])
  // A task that stopped reporting (disconnected, failed) still ends on its answer when its last block is text.
  const lastText = blocks.findLastIndex(block => block.kind === "text" && block.text.trim().length > 0)
  const resultIndex = completed || (task.status !== "running" && lastText === blocks.length - 1) ? lastText : -1
  const result = blocks[resultIndex]
  const resultText = result?.kind === "text" ? result.text : undefined
  const activity = blocks.filter((_, index) => index !== resultIndex)
  const hasRunningChild = activity.some(block => block.kind === "tool" && (block.name === "Agent" || block.name === "Task") && tasks?.some(child => child.status === "running" && (child.id === block.id || child.toolUseId === block.id)))
  const summary = task.summary?.trim()
  return (
    <div className="flex flex-col gap-3 px-2 py-1">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-[var(--text-secondary)]">
        {/* The dot sits in the activity rows' 16px icon column, so the status text lines up with their labels. */}
        <span className="flex size-4 shrink-0 items-center justify-center"><span className={`size-1.5 rounded-full ${task.status === "failed" ? "bg-[#C24444]" : task.status === "running" ? "bg-[var(--accent-color)] noa-status-running" : task.status === "completed" ? "bg-[#168447]" : "bg-[var(--sidebar-text-muted)]"}`} /></span>
        <span className="font-medium capitalize text-[var(--text-secondary)]">{task.status}</span>
        {task.status !== "completed" && task.lastTool && <span className="min-w-0 truncate">· {task.lastTool}</span>}
        {task.usage && <span className="tabular-nums">· {task.usage.tool_uses} tools · {task.usage.total_tokens.toLocaleString()} tokens{(!completed || !activity.length) && ` · ${formatElapsed(task.usage.duration_ms)}`}</span>}
      </div>
      {summary && summary !== task.description.trim() && summary !== resultText?.trim() && <p className="m-0 whitespace-pre-wrap break-words text-body text-[var(--text-secondary)]">{task.summary}</p>}
      {!!activity.length && <TaskTranscript key={task.id} blocks={activity} tasks={tasks} active={task.status === "running" || hasRunningChild} completed={completed || resultIndex !== -1} durationMs={task.usage?.duration_ms} />}
      {resultText && <div data-task-result className="text-body"><Markdown text={resultText} /></div>}
      {task.outputFile && <p className="m-0 break-all text-caption text-[var(--text-tertiary)]">Output: {task.outputFile}</p>}
      {(onOpenTask || (onStopTask && task.status === "running" && task.id !== task.toolUseId)) && (
        <div className="mt-1 flex gap-2 border-t border-[var(--divider-subtle)] pt-2">
          {onOpenTask && (
            <button type="button" onClick={() => onOpenTask(task.id)} className="rounded-md border border-[var(--border-default)] px-2 py-1 text-caption">
              Open in Activity
            </button>
          )}
          {onStopTask && task.status === "running" && task.id !== task.toolUseId && (
            <button type="button" onClick={() => onStopTask(task.id)} className="rounded-md border border-[var(--border-default)] px-2 py-1 text-caption text-[#C24444]">
              Stop task
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function TaskTranscript({ blocks, tasks, active, completed, durationMs }: { blocks: Block[]; tasks?: AgentTask[]; active: boolean; completed: boolean; durationMs?: number }) {
  const collapsedByDefault = completed && !active
  const [open, setOpen] = useState(!collapsedByDefault)
  const toggled = useRef(false)
  useEffect(() => { if (!toggled.current) setOpen(!collapsedByDefault) }, [collapsedByDefault])
  const label = completed && !active && durationMs !== undefined ? `Worked for ${formatElapsed(durationMs)}` : active ? "Working" : "Activity"
  return (
    <div data-task-process className="noa-task-transcript min-w-0">
      <button type="button" aria-expanded={open} onClick={() => { toggled.current = true; setOpen(value => !value) }} className="group/task-process flex w-fit max-w-full min-w-0 items-center gap-2 text-left text-[length:var(--font-text-md-size)] leading-5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
        <span className={`shrink-0 ${active ? "noa-shimmer" : ""}`}>{label}</span>
        <ChevronRight size={12} className={`shrink-0 ${open ? "rotate-90" : ""}`} />
      </button>
      <Collapsible open={open}>
        <div className="noa-activity-list noa-activity-scroll noa-scroll-fade [--edge-fade-distance:24px] mt-2 flex max-h-56 flex-col gap-1 overflow-x-hidden overflow-y-auto leading-5">
          {blocks.map((block, index) => <TaskBlock key={index} block={block} tasks={tasks} active={active} />)}
        </div>
      </Collapsible>
    </div>
  )
}

function TaskBlock({ block, tasks, active }: { block: Block; tasks?: AgentTask[]; active: boolean }) {
  if (block.kind === "text") return <div className="py-1"><Markdown text={block.text} tone="muted" /></div>
  if (block.kind === "thinking") return <ThinkingActivity block={block} />
  if (block.kind === "tool") {
    const task = tasks?.find(candidate => candidate.id === block.id || candidate.toolUseId === block.id)
    return <>{toolRowSteps(block).map((step, s) => <ToolCard key={s} block={block} step={step} active={active} tasks={tasks} task={task} />)}</>
  }
  return null
}

// Heading: "Raw {server}.{tool} tool call output".
function rawMcpTitle(name: string): string {
  const [, server, ...tool] = name.split("__")
  return `Raw ${server}.${tool.join("__")} tool call output`
}

function toolIcon(block: ToolBlock, step?: ShellStep) {
  const file = str(block.input.file_path)
  if (block.status === "stopped" && block.name === "Bash") return Stop
  // Commands that only read, search or list files take the matching tool's icon.
  if (step) return step.kind === "read" ? BookOpen : step.kind === "search" ? Search : List
  if (block.name === "Bash") return Terminal
  if (block.name === "Grep" || block.name === "Glob" || block.name === "WebSearch") return Search
  if (block.name === "WebFetch") return Globe
  if (block.name === "Agent" || block.name === "Task") return Users
  if (/\.(?:avif|gif|jpe?g|png|webp)$/i.test(file)) return Photo
  if (block.name === "Write") return FileText
  if (block.name === "Edit" || block.name === "MultiEdit") return Edit2
  if (block.name === "Read") return BookOpen
  if (block.name === "List") return List
  return Tool
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function basename(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path
}

// Tools whose input still shows what an auto mode denial stopped; others show only the note.
const DENIED_INPUT_TOOLS = new Set(["Bash", "Write", "Edit", "MultiEdit"])

// Replaces the raw denial text the agent reads with one plain sentence for the user.
function AutoModeDenialNote({ denial }: { denial: AutoModeDenialInfo }) {
  if (denial.kind === "unavailable" || denial.kind === "overflow")
    return <p role="status" className="m-0 text-[var(--text-secondary)]">{denial.reason}</p>
  const reason = denial.category && denial.reason !== denial.category ? `${denial.reason} (${denial.category})` : denial.reason
  return (
    <p role="status" className="m-0 text-[var(--text-secondary)]">
      {denial.label}
      {reason && <>: <bdi className="break-words text-[var(--text-primary)]">{reason}</bdi></>}
    </p>
  )
}

function ToolBody({ block, denied = false, active, onRaw, onCollapse }: { block: ToolBlock; denied?: boolean; active: boolean; onRaw: () => void; onCollapse: () => void }) {
  const i = block.input
  const output = block.output?.trim() ? <CodeBlock lang="output" code={block.output} /> : null
  const image = /\.(?:avif|gif|jpe?g|png|webp)$/i.test(str(i.file_path))
  if (block.name === "ViewImage" || (block.name === "Read" && (image || block.images?.length))) return block.status === "error" || !block.images?.length ? output : null

  if (block.name.startsWith("mcp__")) {
    const result = block.rawResult as { structuredContent?: unknown } | undefined
    return <>
      {output}
      {result?.structuredContent !== undefined && <CodeBlock lang="json" code={JSON.stringify(result.structuredContent, null, 2)} />}
      {block.rawResult !== undefined && <button type="button" onClick={onRaw} title="Show raw tool call output" className="self-start rounded-md px-2 py-1 text-caption text-[var(--accent-color)]">Raw result</button>}
      {!output && block.rawResult === undefined && <EmptyToolBody label={block.status === "running" ? "Waiting for result…" : "Tool returned no content"} />}
    </>
  }
  switch (block.name) {
    case "WebSearch": {
      const result = block.rawResult as { results?: ({ content: { title: string; url: string; snippet?: string }[] } | string)[] } | undefined
      return <div className="flex flex-col gap-3">{result?.results?.map((group, index) => typeof group === "string" ? <Markdown key={index} text={group} /> : <div key={index} className="flex flex-col gap-2">{group.content.map((hit, i) => <div key={i}>{/^https?:\/\//i.test(hit.url) ? <a href={hit.url} target="_blank" rel="noreferrer" className="text-[var(--accent-color)] underline">{hit.title}</a> : <span>{hit.title}</span>}{hit.snippet && <p className="m-0 mt-1 text-caption">{hit.snippet}</p>}</div>)}</div>) ?? output}</div>
    }
    case "WebFetch": {
      const result = block.rawResult as { url?: string; result?: string; code?: number } | undefined
      return <div className="flex flex-col gap-2">{result?.url && /^https?:\/\//i.test(result.url) && <a href={result.url} target="_blank" rel="noreferrer" className="break-all text-caption text-[var(--accent-color)]">{result.url}{result.code ? ` · HTTP ${result.code}` : ""}</a>}{result?.result ? <Markdown text={result.result} /> : output}</div>
    }
    case "ExitPlanMode": {
      const plan = str(i.plan) || str((block.rawResult as { plan?: unknown } | undefined)?.plan)
      return plan ? <div data-plan-card className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-secondary)] px-4 py-3"><Markdown text={plan} /></div> : output ?? <EmptyToolBody label="No plan content" />
    }
    case "AskUserQuestion": {
      const questions = Array.isArray(i.questions) ? i.questions.filter((q): q is Record<string, unknown> => typeof q === "object" && q !== null) : []
      const answers = (block.rawResult as { answers?: Record<string, string> } | undefined)?.answers ?? {}
      return <ul data-user-input-response className="m-0 flex list-none flex-col gap-2 p-0">
        {questions.map((q, index) => {
          const question = str(q.question)
          return <li key={index} className="flex flex-col gap-0.5">
            <span className="text-[var(--text-secondary)]">{question}</span>
            <span className={answers[question] ? "text-[var(--text-primary)]" : "text-[var(--sidebar-text-muted)]"}>{answers[question] || "No answer provided"}</span>
          </li>
        })}
      </ul>
    }
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
    case "TaskList":
    case "TaskGet":
      return <><TaskChecklist block={block} active={active} />{output}</>
    case "Bash":
      return <ShellOutput block={block} denied={denied} onCollapse={onCollapse} />
    case "Read":
    case "Grep":
    case "Glob":
    case "List":
    case "Task":
      return output ?? <EmptyToolBody label={block.status === "running" ? "Waiting for result…" : "No output"} />
    case "Edit":
      return (
        <>
          <DiffView oldText={str(i.old_string)} newText={str(i.new_string)} />
          {output}
        </>
      )
    case "MultiEdit": {
      const edits = Array.isArray(i.edits)
        ? i.edits.filter((edit): edit is Record<string, unknown> => typeof edit === "object" && edit !== null)
        : []
      return (
        <>
          {edits.map((edit, index) => (
            <DiffView key={index} oldText={str(edit.old_string)} newText={str(edit.new_string)} />
          ))}
          {output}
        </>
      )
    }
    case "Write":
      return (
        <>
          <CodeBlock title={basename(str(i.file_path))} lang={str(i.file_path).split(".").pop() ?? ""} code={str(i.content)} />
          {output}
        </>
      )
    default:
      return output ? (
        <div className="flex min-w-0 flex-col gap-1">
          <div className="max-h-48 overflow-auto">{output}</div>
          <button type="button" onClick={onRaw} className="self-start rounded-md px-2 py-1 text-caption text-[var(--accent-color)] hover:bg-[var(--fill-hover)]">
            Raw output
          </button>
        </div>
      ) : <EmptyToolBody label={block.status === "running" ? "Waiting for result…" : "No details available"} />
  }
}

function TaskChecklist({ block, active }: { block: ToolBlock; active: boolean }) {
  const result = block.rawResult as { newTodos?: Record<string, unknown>[]; tasks?: Record<string, unknown>[]; task?: Record<string, unknown> } | undefined
  const entries = result?.newTodos ?? result?.tasks ?? (result?.task ? [result.task] : Array.isArray(block.input.todos) ? block.input.todos : [block.input])
  return <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Task checklist">
    {entries.map((entry, index) => {
      const text = str(entry.content) || str(entry.subject) || str(entry.taskId)
      if (!text) return null
      const status = str(entry.status) || (block.name === "TaskUpdate" ? "" : "pending")
      return <li key={index} className="flex items-start gap-2 text-[var(--text-secondary)]">
        {status && <span aria-label={status.replaceAll("_", " ")} className={active && status === "in_progress" ? "noa-shimmer" : undefined}>{status === "completed" ? "✓" : status === "in_progress" ? "◉" : status === "deleted" ? "−" : "○"}</span>}
        <span className={status === "completed" ? "text-[var(--text-tertiary)]" : undefined}>{text}</span>
      </li>
    })}
  </ul>
}

function RawOutputDialog({ title, language, code, onClose }: {
  title: string
  language: string
  code: string
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    restoreFocus.current = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    const overflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      document.body.style.overflow = overflow
      restoreFocus.current?.focus?.()
    }
  }, [])

  function onKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== "Tab") return
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    )
    if (!focusable?.length) return
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/35 p-6 backdrop-blur-[2px]" role="presentation" onMouseDown={onClose}>
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${title} raw output`}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
        className="noa-confirm-dialog flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-[var(--bg-card)] font-ui"
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--divider-subtle)] px-3 text-body">
          <span className="truncate">{title}</span>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close raw output" className="rounded p-1 text-[var(--sidebar-text-muted)] hover:bg-[var(--fill-hover)]">
            <X size={14} />
          </button>
        </div>
        <div className="min-h-0 overflow-auto p-3">
          <CodeBlock lang={language} code={code} />
        </div>
      </section>
    </div>,
    document.body,
  )
}

function EmptyToolBody({ label }: { label: string }) {
  return <p className="m-0 px-1 py-1 text-caption text-[var(--sidebar-text-muted)]">{label}</p>
}

function ToolImages({ images, onOpen, preview, onPreview }: {
  images: NonNullable<ToolBlock["images"]>
  onOpen: (items: LightboxItem[], index: number) => void
  preview?: number
  onPreview: (index: number | undefined) => void
}) {
  const items = images.map((image, index) => ({
    src: `data:${image.source.media_type};base64,${image.source.data}`,
    alt: `Tool result image ${index + 1}`,
  }))
  return (
    <>
      <div className="hide-scrollbar flex max-w-full gap-2 overflow-x-auto pb-1">
        {items.map((item, index) => (
          <button
            key={index}
            type="button"
            aria-label={`Open ${item.alt}`}
            onClick={() => onOpen(items, index)}
            className="noa-press size-32 shrink-0 cursor-zoom-in overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-secondary)]"
          >
            <img src={item.src} alt={item.alt} className="size-full object-cover" />
          </button>
        ))}
      </div>
      {preview !== undefined && (
        <Lightbox items={items} index={preview} onIndex={onPreview} onClose={() => onPreview(undefined)} />
      )}
    </>
  )
}

function ShellOutput({ block, denied, onCollapse }: { block: ToolBlock; denied: boolean; onCollapse: () => void }) {
  const command = str(block.input.command)
  const output = block.output ?? ""
  const [copied, setCopied] = useState<"all" | "command" | "output">()
  const [copyError, setCopyError] = useState(false)
  const [commandExpanded, setCommandExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const outputRef = useRef<HTMLDivElement>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timerRef.current), [])
  useEffect(() => {
    const element = outputRef.current
    if (!element) return
    const measure = () => setOverflowing(element.scrollHeight > element.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [output])

  async function copy(kind: "all" | "command" | "output", text: string) {
    try { await navigator.clipboard.writeText(text) } catch { setCopyError(true); return }
    setCopyError(false)
    setCopied(kind)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setCopied(undefined), 1500)
  }

  const status = block.status === "running" ? null
    : denied ? "Did not run"
    : block.status === "error" ? `Exit code ${block.exitCode ?? "unknown"}`
    : block.status === "unknown" ? "Connection lost"
    : block.status === "stopped" || block.interrupted ? "Stopped"
    : <><Check size={12} aria-hidden="true" />Success</>
  const headerButton = "flex size-7 items-center justify-center rounded-md hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
  const corner = "absolute end-2 top-0 flex size-6 items-center justify-center rounded-md text-[var(--sidebar-text-muted,#898781)] opacity-0 transition-opacity hover:bg-[var(--fill-hover)] focus-visible:opacity-100"

  return (
    <div className="noa-code-block overflow-hidden rounded-[20px] border-0 pb-3">
      <div className="flex h-9 items-center gap-2 px-3 font-ui text-caption text-[var(--text-secondary)]">
        <span className="flex-1">Shell</span>
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/tool:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            onClick={() => copy("all", [`$ ${command}`, output].filter(Boolean).join("\n"))}
            className={headerButton}
            aria-label={copied === "all" ? "Copied shell contents" : "Copy shell contents"}
            title={copied === "all" ? "Copied shell contents" : "Copy shell contents"}
          >
            {copied === "all" ? <Check size={14} /> : <Copy size={14} />}
          </button>
          <button type="button" onClick={onCollapse} className={headerButton} aria-label="Collapse shell" title="Collapse shell">
            <ChevronUp size={14} />
          </button>
        </div>
        {status && <span className={`flex items-center gap-1 ${block.status === "error" && !denied ? "text-[#C24444]" : ""}`}>{status}</span>}
      </div>
      <div className="group/command relative">
        <pre
          role="button"
          tabIndex={0}
          aria-expanded={commandExpanded}
          onClick={() => setCommandExpanded((value) => !value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return
            event.preventDefault()
            setCommandExpanded((value) => !value)
          }}
          className={`noa-selectable m-0 cursor-pointer whitespace-pre-wrap break-words pe-10 ps-3 font-mono text-[length:var(--code-font-size)] leading-[max(1.5em,20px)] text-[var(--text-primary)] ${commandExpanded ? "" : "line-clamp-2"}`}
        >
          <span className="select-none text-[var(--text-tertiary,#8F8F8F)]">$</span> {command}
        </pre>
        <button
          type="button"
          onClick={() => copy("command", command)}
          className={`${corner} group-hover/command:opacity-100`}
          aria-label={copied === "command" ? "Copied command" : "Copy command"}
          title={copied === "command" ? "Copied command" : "Copy command"}
        >
          {copied === "command" ? <Check size={12} /> : <Copy size={12} />}
        </button>
      </div>
      {output ? (
        <div className="group/output relative mt-2">
          <div ref={outputRef} role="region" aria-label="Command output" tabIndex={0} onKeyDown={(event) => { if (event.key === "Home" || event.key === "End") { event.preventDefault(); event.currentTarget.scrollTop = event.key === "Home" ? 0 : event.currentTarget.scrollHeight } }} className="noa-shell-output" data-overflow={overflowing}>
            <pre className="noa-selectable m-0 px-3 font-mono text-[length:var(--code-font-size)] leading-[max(1.5em,20px)] whitespace-pre">{output}</pre>
          </div>
          <button
            type="button"
            onClick={() => copy("output", output)}
            className={`${corner} group-hover/output:opacity-100`}
            aria-label={copied === "output" ? "Copied output" : "Copy output"}
            title={copied === "output" ? "Copied output" : "Copy output"}
          >
            {copied === "output" ? <Check size={12} /> : <Copy size={12} />}
          </button>
        </div>
      ) : block.status === "running" || denied ? null : (
        <div className="mt-2 px-3 text-caption text-[var(--sidebar-text-muted,#898781)]">No output</div>
      )}
      {copyError && <span role="status" className="mt-2 block px-3 text-caption text-[#C24444]">Could not copy. Try again.</span>}
    </div>
  )
}

// Line-level diff: unchanged lines stay in place as context, as in a unified diff.
// Memoized: the live turn re-renders on every streamed delta, and diffLines is costly on large edits.
const DiffView = memo(function DiffView({ oldText, newText }: { oldText: string; newText: string }) {
  const lines = diffLines(oldText, newText).flatMap((part) => {
    const text = part.value.endsWith("\n") ? part.value.slice(0, -1) : part.value
    const kind = part.added ? "+" : part.removed ? "-" : " "
    return text.split("\n").map((line) => ({ kind, line }))
  })
  return (
    <pre className="noa-selectable m-0 overflow-auto noa-code-block rounded-[20px] border-0 font-mono text-[length:var(--code-font-size)] leading-[1.625] max-h-80">
      {lines.map(({ kind, line }, i) => (
        <div key={i} className={`flex gap-2 whitespace-pre-wrap px-3 ${kind === "-" ? "bg-[color-mix(in_srgb,var(--diff-removed,#C24444)_20%,transparent)]" : kind === "+" ? "bg-[color-mix(in_srgb,var(--diff-added,#168447)_20%,transparent)]" : "text-[var(--sidebar-text-muted)]"}`}>
          <span className={`w-[1ch] shrink-0 select-none ${kind === "-" ? "text-[var(--diff-removed,#C24444)]" : kind === "+" ? "text-[var(--diff-added,#168447)]" : ""}`}>{kind === " " ? "" : kind === "-" ? "−" : "+"}</span>
          <span className="min-w-0 flex-1">{line}</span>
        </div>
      ))}
    </pre>
  )
})
