import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { PopupMenu, anchorBelow, type PopupMenuAnchor } from "./PopupMenu"
import { MarqueeText } from "./MarqueeText"
import { UpdateButton } from "./UpdateButton"
import { useSessionHoverCard } from "./SessionHoverCard"
import { Collapsible } from "./Collapsible"
import { loadEditors, revealLabel, type Editor } from "./FileMenu"
import { prefetchSessionHistory } from "../agent/historyCache"
import { prefetchPersonalConnectors, prefetchPlugins, prefetchQuietHours, prefetchSchedules, prefetchSkillsState, projectSessions, type ProjectInfo, type SessionSummary } from "../api"
import type { AppMode } from "./TopBar"
import {
  ArrowUpDown,
  ChevronRight,
  SidebarBriefings,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Settings,
  SidebarCompose,
  SidebarLibrary,
  SidebarSchedule,
  SidebarSearch,
  SidebarSliders,
  SquarePen,
} from "../lib/icons"

// Tasks shown per project before "Show more".
const TASK_PREVIEW = 5
// Recents lists every project's tasks in one list, ten at a time.
const RECENTS_PREVIEW = 10

const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties
const noDragRegion = { WebkitAppRegion: "no-drag" } as CSSProperties

// Pins and the pinned/project drag order live in the browser. Unpinned tasks keep the server's newest-first order.
type SessionPrefs = {
  pinned: Record<string, Record<string, true>>
  pinnedOrder: string[]
  // Project paths in the user's drag order.
  projects: string[]
  // Per project, tasks whose forks are hidden.
  forksHidden: Record<string, Record<string, true>>
}
const SESSION_PREFS_KEY = "noa-agent.sessionPrefs"

type RecentsSort = "updated" | "created"
type RecentsPrefs = { collapsed: boolean; sort: RecentsSort; project: string | null }
const RECENTS_PREFS_KEY = "noa-agent.recents"

function loadRecentsPrefs(): RecentsPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENTS_PREFS_KEY) ?? "{}") as Partial<RecentsPrefs>
    return {
      collapsed: raw.collapsed === true,
      sort: raw.sort === "created" ? "created" : "updated",
      project: typeof raw.project === "string" ? raw.project : null,
    }
  } catch {
    return { collapsed: false, sort: "updated", project: null }
  }
}

function loadSessionPrefs(): SessionPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_PREFS_KEY) ?? "{}") as Partial<SessionPrefs>
    return { pinned: raw.pinned ?? {}, pinnedOrder: raw.pinnedOrder ?? [], projects: raw.projects ?? [], forksHidden: raw.forksHidden ?? {} }
  } catch {
    return { pinned: {}, pinnedOrder: [], projects: [], forksHidden: {} }
  }
}

// The stored drag order first; projects added since keep the server's order.
function orderedProjects(prefs: SessionPrefs, projects: ProjectInfo[]): ProjectInfo[] {
  const byPath = new Map(projects.map((project) => [project.path, project]))
  const stored = prefs.projects.flatMap((path) => byPath.get(path) ?? [])
  const seen = new Set(stored)
  return [...stored, ...projects.filter((project) => !seen.has(project))]
}

// Each fork goes under the oldest task in its fork chain that is in the list; a fork of a fork does not nest deeper.
function nestForks(sessions: SessionSummary[]): { session: SessionSummary; forks: SessionSummary[] }[] {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const rootOf = (session: SessionSummary) => {
    const seen = new Set([session.id])
    let root = session
    for (let parent = byId.get(root.forkedFrom ?? ""); parent && !seen.has(parent.id); parent = byId.get(parent.forkedFrom ?? "")) {
      seen.add(parent.id)
      root = parent
    }
    return root
  }
  const families = new Map(sessions.filter((session) => rootOf(session) === session).map((session) => [session.id, { session, forks: [] as SessionSummary[] }]))
  for (const session of sessions) {
    const root = rootOf(session)
    if (root !== session) families.get(root.id)!.forks.push(session)
  }
  return [...families.values()]
}

interface ActiveSession {
  cwd: string
  id?: string
}

interface SidebarProps {
  appMode: AppMode
  projects: ProjectInfo[]
  // Sessions per project path, newest first.
  sessions: Record<string, SessionSummary[]>
  // Projects whose latest session read succeeded; stale preferences are only pruned after a successful read.
  loadedProjects: ReadonlySet<string>
  active: ActiveSession
  // Without a path the active project is used.
  onNewSession: (cwd?: string) => void
  onSelect: (cwd: string, id: string) => void
  onAddProject: () => void
  onEditProject: (project: ProjectInfo) => void
  onRemoveProject: (path: string) => void
  onRevealProject: (path: string) => void
  onOpenCoordinator: (path: string) => void
  briefingsOpen?: boolean
  personalUnreadCount?: number
  onOpenBriefings?: () => void
  onDeleteSession: (cwd: string, id: string, title: string) => void
  onRenameSession: (cwd: string, id: string, title: string) => Promise<void>
  onForkSession: (cwd: string, id: string) => void
  // `target` is an editor type, or "finder" to reveal the task's folder.
  onOpenSessionIn: (cwd: string, target: string) => void
  onSearch: () => void
  onLibrary?: () => void
  libraryOpen?: boolean
  onSettings: () => void
  onCustomize: () => void
  customizeOpen?: boolean
  onSchedule: () => void
  scheduleOpen?: boolean
  // Tasks open in split-view panes, keyed `${cwd}\0${id}`; they show as active too.
  openTasks?: ReadonlySet<string>
  // A task dragged out of the sidebar over the split-view panes. Returns true while the pointer is over a pane
  // target (on "move") or when the drop opened the task (on "end").
  onTaskDrag?: (phase: "move" | "end" | "cancel", x: number, y: number, task: { cwd: string; id: string }) => boolean
  // Opens a task in split view (Alt+Click or context menu).
  onOpenInSplit?: (cwd: string, id: string) => void
  // Split-view menu actions for a task that is already open in a split pane.
  splitMenuFor?: (cwd: string, id: string) => { moves: { label: string; onSelect: () => void }[]; onClose: () => void } | undefined
}

function SidebarDestination({ label, active, icon, onOpen, prefetch, customize }: {
  label: string
  active: boolean
  icon: ReactNode
  onOpen: () => void
  prefetch?: () => void
  customize?: boolean
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      data-sidebar-nav-row
      data-customize-nav={customize || undefined}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={onOpen}
      className={`noa-sidebar-tree-item noa-sidebar-tree-row noa-agent-sidebar-row ${active ? "is-active" : "noa-sidebar-hover-surface-subtle"} mx-2 mb-1 flex h-[30px] shrink-0 items-center gap-2 rounded-[var(--noa-highlight-radius)] pl-[7px] pr-2 text-body`}
    >
      {icon}
      <span data-sidebar-destination-label className="min-w-0 truncate font-ui">{label}</span>
    </button>
  )
}

function prefetchCustomize() {
  prefetchPlugins()
  prefetchSkillsState()
}

// Noa's sidebar: search, a Projects toolbar, then one collapsible group per project folder.
const isMac = navigator.platform.includes("Mac")

function SidebarView({
  appMode,
  projects,
  sessions,
  loadedProjects,
  active,
  onNewSession,
  onSelect,
  onAddProject,
  onEditProject,
  onRemoveProject,
  onRevealProject,
  onOpenCoordinator,
  briefingsOpen = false,
  personalUnreadCount = 0,
  onOpenBriefings,
  onDeleteSession,
  onRenameSession,
  onForkSession,
  onOpenSessionIn,
  onSearch,
  onLibrary,
  libraryOpen = false,
  onSettings,
  onCustomize,
  customizeOpen = false,
  onSchedule,
  scheduleOpen = false,
  openTasks,
  onTaskDrag,
  onOpenInSplit,
  splitMenuFor,
}: SidebarProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [pinsOpen, setPinsOpen] = useState(true)
  const [prefs, setPrefs] = useState<SessionPrefs>(loadSessionPrefs)
  const [recentsPrefs, setRecentsPrefs] = useState<RecentsPrefs>(loadRecentsPrefs)
  const [recentsUnfolded, setRecentsUnfolded] = useState(false)
  const [recentsMenu, setRecentsMenu] = useState<{ anchor: PopupMenuAnchor; trigger: Element }>()
  // A task drag carries its project in `path`; a project drag uses an empty `path` and the project path as `id`.
  const dragRef = useRef<DragStart | undefined>(undefined)
  const suppressClickRef = useRef(false)
  const [dragging, setDragging] = useState<DragState>()
  const [dropTarget, setDropTarget] = useState<{ kind: DragKind; path: string; id: string; edge: "before" | "after" }>()

  useEffect(() => {
    try {
      localStorage.setItem(SESSION_PREFS_KEY, JSON.stringify(prefs))
    } catch {
      // Ordering is a convenience; a full storage quota must not break the sidebar.
    }
  }, [prefs])

  useEffect(() => {
    if (!loadedProjects.size) return
    setPrefs((current) => {
      let changed = false
      const pinned = { ...current.pinned }
      const forksHidden = { ...current.forksHidden }
      const currentProjects = new Set(projects.map((project) => project.path))
      for (const path of loadedProjects) {
        if (!currentProjects.has(path)) continue
        const ids = new Set((sessions[path] ?? []).map((session) => session.id))
        const currentPinned = current.pinned[path]
        if (currentPinned) {
          const nextPinned = Object.fromEntries(Object.entries(currentPinned).filter(([id]) => ids.has(id)))
          if (Object.keys(nextPinned).length !== Object.keys(currentPinned).length) {
            changed = true
            if (Object.keys(nextPinned).length) pinned[path] = nextPinned
            else delete pinned[path]
          }
        }
        const currentHidden = current.forksHidden[path]
        if (currentHidden) {
          const nextHidden = Object.fromEntries(Object.entries(currentHidden).filter(([id]) => ids.has(id)))
          if (Object.keys(nextHidden).length !== Object.keys(currentHidden).length) {
            changed = true
            if (Object.keys(nextHidden).length) forksHidden[path] = nextHidden
            else delete forksHidden[path]
          }
        }
      }
      return changed ? { ...current, pinned, forksHidden, pinnedOrder: current.pinnedOrder.filter(id => Object.values(pinned).some(group => group[id])) } : current
    })
  }, [loadedProjects, projects, sessions])

  useEffect(() => {
    try {
      localStorage.setItem(RECENTS_PREFS_KEY, JSON.stringify(recentsPrefs))
    } catch {
      // A view preference; losing it must not break the sidebar.
    }
  }, [recentsPrefs])

  const personalProject = useMemo(() => projects.find((project) => project.kind === "personal"), [projects])
  const regularProjects = useMemo(() => projects.filter((project) => project.kind !== "personal"), [projects])
  const sortedProjects = useMemo(() => orderedProjects(prefs, regularProjects), [prefs, regularProjects])
  const modeProjects = useMemo(
    () => (appMode === "personal" ? (personalProject ? [personalProject] : []) : sortedProjects),
    [appMode, personalProject, sortedProjects],
  )
  // A filter on a project that has since been removed falls back to all projects.
  const recentsProject = regularProjects.some((project) => project.path === recentsPrefs.project) ? recentsPrefs.project : null
  const recents = useMemo(() => {
    const key = recentsPrefs.sort === "created" ? "createdAt" : "updatedAt"
    const pinned = new Set(regularProjects.flatMap(project => Object.keys(prefs.pinned[project.path] ?? {})
      .map(id => `${project.canonicalPath ?? project.path}\0${id}`)))
    const visible = regularProjects.filter(project => recentsProject === null || project.path === recentsProject)
    return projectSessions(visible, sessions)
      .filter(({ project, session }) => !session.coordinator && !pinned.has(`${project.canonicalPath ?? project.path}\0${session.id}`))
      .sort((a, b) => b.session[key] - a.session[key])
  }, [regularProjects, sessions, recentsProject, recentsPrefs.sort, prefs.pinned])

  const isActive = (cwd: string, id: string) => (active.cwd === cwd && id === active.id) || !!openTasks?.has(`${cwd}\0${id}`)

  // Drop the global drag cursor if the sidebar unmounts mid-drag.
  useEffect(() => () => document.body.classList.remove("noa-session-dragging"), [])

  const pinnedSessions = useMemo(() => {
    const index = new Map(prefs.pinnedOrder.map((id, position) => [id, position]))
    return modeProjects.flatMap(project => (sessions[project.path] ?? [])
      .filter(session => prefs.pinned[project.path]?.[session.id])
      .map(session => ({ project, session })))
      .sort((a, b) => (index.get(a.session.id) ?? index.size) - (index.get(b.session.id) ?? index.size))
  }, [modeProjects, sessions, prefs])

  const personalGroup = useMemo(() => {
    if (!personalProject) return undefined
    const all = (sessions[personalProject.path] ?? []).filter(
      (session) => !prefs.pinned[personalProject.path]?.[session.id] && (!session.scheduled || session.status === "waiting"),
    )
    return { project: personalProject, families: nestForks(all) }
  }, [personalProject, sessions, prefs])

  const groups = useMemo(
    () =>
      sortedProjects.map((project) => {
        const all = (sessions[project.path] ?? []).filter(session => !prefs.pinned[project.path]?.[session.id])
        return { project, families: nestForks(all) }
      }),
    [sortedProjects, sessions, prefs],
  )

  const isPinned = (path: string, id: string) => !!prefs.pinned[path]?.[id]

  // The task menu's actions, the same wherever the task is listed. A working task can't be renamed or forked yet.
  function taskActions(project: ProjectInfo, session: SessionSummary) {
    const cwd = session.cwd ?? project.path
    const inSplit = !!splitMenuFor?.(cwd, session.id)
    return {
      onTogglePin: () => togglePin(project.path, session.id),
      onDelete: () => onDeleteSession(cwd, session.id, session.title),
      onRename: session.status ? undefined : (title: string) => onRenameSession(cwd, session.id, title),
      onFork: session.status ? undefined : () => onForkSession(cwd, session.id),
      onOpenIn: (target: string) => onOpenSessionIn(cwd, target),
      onOpenInSplit: !inSplit && onOpenInSplit ? () => onOpenInSplit(cwd, session.id) : undefined,
      // Read when the menu opens: pane moves change with the layout, which doesn't re-render this memoized list.
      splitMenu: inSplit ? () => splitMenuFor?.(cwd, session.id) : undefined,
    }
  }

  function toggleForks(path: string, id: string) {
    setPrefs((current) => {
      const hidden = { ...current.forksHidden[path] }
      if (hidden[id]) delete hidden[id]
      else hidden[id] = true
      return { ...current, forksHidden: { ...current.forksHidden, [path]: hidden } }
    })
  }

  function togglePin(path: string, id: string) {
    if (!isPinned(path, id)) {
      setPinsOpen(true)
      requestAnimationFrame(() => document.querySelector(`[aria-label="Pinned"] [data-session-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }))
    }
    setPrefs((current) => {
      const pinned = { ...current.pinned[path] }
      const pinnedOrder = current.pinnedOrder.filter(key => key !== id)
      if (pinned[id]) delete pinned[id]
      else {
        pinned[id] = true
        pinnedOrder.unshift(id)
      }
      return { ...current, pinned: { ...current.pinned, [path]: pinned }, pinnedOrder }
    })
  }

  // Only pinned tasks are reordered by hand; the rest follow the server's newest-first order.
  function reorder(fromId: string, toId: string, edge: "before" | "after") {
    if (fromId === toId) return
    const order = pinnedSessions.map(({ session }) => session.id)
    const from = order.indexOf(fromId)
    if (from < 0) return
    order.splice(from, 1)
    const to = order.indexOf(toId)
    if (to < 0) return
    order.splice(edge === "before" ? to : to + 1, 0, fromId)
    setPrefs(current => {
      const reordered = new Set(order)
      const existing = new Set(current.pinnedOrder)
      let index = 0
      const pinnedOrder = [...current.pinnedOrder, ...order.filter(id => !existing.has(id))]
        .map(id => reordered.has(id) ? order[index++]! : id)
      return { ...current, pinnedOrder }
    })
  }

  // Alt+↑/↓ moves a pinned task one place.
  function moveBy(id: string, direction: -1 | 1) {
    const group = pinnedSessions.map(({ session }) => session)
    const position = group.findIndex((session) => session.id === id)
    const target = group[position + direction]
    if (!target) return
    reorder(id, target.id, direction < 0 ? "before" : "after")
  }

  function reorderProject(fromPath: string, toPath: string, edge: "before" | "after") {
    if (fromPath === toPath) return
    const order = orderedProjects(prefs, regularProjects).map((project) => project.path)
    order.splice(order.indexOf(fromPath), 1)
    const to = order.indexOf(toPath)
    if (to < 0) return
    order.splice(edge === "before" ? to : to + 1, 0, fromPath)
    setPrefs((current) => ({ ...current, projects: order }))
  }

  // Alt+↑/↓ moves a project one place.
  function moveProjectBy(path: string, direction: -1 | 1) {
    const order = sortedProjects.map((project) => project.path)
    const target = order[order.indexOf(path) + direction]
    if (target) reorderProject(path, target, direction < 0 ? "before" : "after")
  }

  // 4px of travel before a press becomes a drag, so click-to-open stays reliable.
  function startDrag(event: PointerEvent<HTMLElement>, kind: DragKind, path: string, id: string, label: string, cwd = path) {
    // A portaled menu bubbles pointer events through React to the row; capturing them would redirect its clicks to the row.
    if (event.button !== 0 || !event.currentTarget.contains(event.target as Node) || (event.target as HTMLElement).closest("[data-session-action]")) return
    const rect = event.currentTarget.getBoundingClientRect()
    dragRef.current = {
      kind,
      path,
      cwd,
      id,
      label,
      x: event.clientX,
      y: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      moved: false,
      projectOpen: kind === "project" && event.currentTarget.getAttribute("aria-expanded") === "true",
      projectInset: kind === "project" ? getComputedStyle(event.currentTarget).paddingInlineStart : undefined,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function findDropSlot(container: HTMLElement | undefined, items: HTMLElement[], x: number, y: number, isStart: (el: HTMLElement) => boolean) {
    if (!container || !items.length) return undefined
    const bounds = container.getBoundingClientRect()
    if (x < bounds.left - 16 || x > bounds.right + 16 || y < bounds.top - 12 || y > bounds.bottom + 12) return undefined
    const index = items.findIndex((item) => {
      const rect = item.getBoundingClientRect()
      return y < rect.top + rect.height / 2
    })
    const targetIndex = index === -1 ? items.length : index
    const startIndex = items.findIndex(isStart)
    if (startIndex !== -1 && (targetIndex === startIndex || targetIndex === startIndex + 1)) return undefined
    return targetIndex < items.length
      ? { item: items[targetIndex]!, edge: "before" as const }
      : { item: items.at(-1)!, edge: "after" as const }
  }

  function findDropTarget(start: DragStart, x: number, y: number) {
    // Unpinned tasks keep the server's order; they drag only into split view.
    if (start.kind === "task") return undefined
    if (start.kind === "project") {
      const container = document.querySelector<HTMLElement>("[data-project-list]") ?? undefined
      const groups = container ? [...container.querySelectorAll<HTMLElement>("[data-project-group]")] : []
      const slot = findDropSlot(container, groups, x, y, (group) => group.dataset.projectGroup === start.id)
      const path = slot?.item.dataset.projectGroup
      return slot && path ? { kind: start.kind, path: "", id: path, edge: slot.edge } : undefined
    }
    const container = document.querySelector<HTMLElement>('[data-session-list="pinned"]') ?? undefined
    const rows = container ? [...container.querySelectorAll<HTMLElement>("[data-session-id]")] : []
    const slot = findDropSlot(container, rows, x, y, (row) => row.dataset.sessionId === start.id)
    return slot ? { kind: start.kind, path: slot.item.dataset.sessionPath!, id: slot.item.dataset.sessionId!, edge: slot.edge } : undefined
  }

  const dragRafRef = useRef<number | undefined>(undefined)
  const dragPointRef = useRef<{ x: number; y: number } | undefined>(undefined)

  function moveDrag(event: PointerEvent<HTMLElement>) {
    const start = dragRef.current
    if (!start) return
    if (!start.moved) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 4) return
      start.moved = true
      document.body.classList.add("noa-session-dragging")
    }
    dragPointRef.current = { x: event.clientX, y: event.clientY }
    if (dragRafRef.current !== undefined) return
    dragRafRef.current = requestAnimationFrame(() => {
      dragRafRef.current = undefined
      const currentStart = dragRef.current
      const pt = dragPointRef.current
      if (!currentStart?.moved || !pt) return
      // The floating copy keeps the grab point under the pointer.
      setDragging({
        kind: currentStart.kind,
        path: currentStart.path,
        id: currentStart.id,
        label: currentStart.label,
        projectOpen: currentStart.projectOpen,
        projectInset: currentStart.projectInset,
        left: pt.x - currentStart.offsetX,
        top: pt.y - currentStart.offsetY,
      })
      const nextTarget = currentStart.kind !== "project" && onTaskDrag?.("move", pt.x, pt.y, { cwd: currentStart.cwd, id: currentStart.id })
        ? undefined
        : findDropTarget(currentStart, pt.x, pt.y)
      setDropTarget((prev) =>
        prev?.kind === nextTarget?.kind && prev?.path === nextTarget?.path && prev?.id === nextTarget?.id && prev?.edge === nextTarget?.edge
          ? prev
          : nextTarget,
      )
    })
  }

  function endDrag(event: PointerEvent<HTMLElement>) {
    const pendingMove = dragRafRef.current !== undefined
    if (pendingMove) {
      cancelAnimationFrame(dragRafRef.current!)
      dragRafRef.current = undefined
    }
    dragPointRef.current = undefined
    const start = dragRef.current
    dragRef.current = undefined
    document.body.classList.remove("noa-session-dragging")
    if (!start?.moved) {
      setDropTarget(undefined)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    // The click that follows this pointerup belongs to the drag, not to row selection.
    suppressClickRef.current = true
    setTimeout(() => { suppressClickRef.current = false }, 0)
    // A move still waiting for its frame has not updated dropTarget; read the release point instead.
    const target = pendingMove ? findDropTarget(start, event.clientX, event.clientY) : dropTarget
    setDragging(undefined)
    setDropTarget(undefined)
    if (start.kind !== "project" && onTaskDrag?.("end", event.clientX, event.clientY, { cwd: start.cwd, id: start.id })) return
    if (!target || target.kind !== start.kind) return
    if (start.kind === "project") reorderProject(start.id, target.id, target.edge)
    else reorder(start.id, target.id, target.edge)
  }

  function cancelDrag() {
    const start = dragRef.current
    if (start?.moved && start.kind !== "project") onTaskDrag?.("cancel", 0, 0, { cwd: start.cwd, id: start.id })
    dragRef.current = undefined
    document.body.classList.remove("noa-session-dragging")
    setDragging(undefined)
    setDropTarget(undefined)
  }

  // Any task row drags into split view.
  function taskDrag(path: string, session: SessionSummary) {
    return {
      dragging: dragging?.kind === "task" && dragging.id === session.id,
      onPointerDown: (event: PointerEvent<HTMLElement>) => startDrag(event, "task", path, session.id, session.title, session.cwd ?? path),
      onPointerMove: moveDrag,
      onPointerUp: endDrag,
      onPointerCancel: cancelDrag,
    }
  }

  function selectSession(path: string, id: string, altKey = false) {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    if (altKey && onOpenInSplit) {
      onOpenInSplit(path, id)
      return
    }
    onSelect(path, id)
  }

  function toggleUnfolded(path: string) {
    setUnfolded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  function toggle(path: string) {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  return (
    <div className="noa-sidebar-surface noa-sidebar-fade-scope w-full h-full min-h-0 flex flex-col shrink-0 relative">
      {/* Titlebar band: the traffic lights and sidebar toggle sit over it, so it stays draggable. At 40px the
          Search action sits below the traffic lights, aligned with New task. */}
      <div data-sidebar-titlebar-band className="h-10 shrink-0" style={dragRegion} />

      <button
        type="button"
        onClick={onSearch}
        data-sidebar-nav-row
        aria-label="Search"
        aria-haspopup="dialog"
        aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
        className="noa-sidebar-search noa-sidebar-tree-item noa-sidebar-tree-row noa-sidebar-hover-surface-subtle mx-2 mb-1 flex h-[30px] shrink-0 items-center gap-2 rounded-lg pl-[7px] pr-2 text-body"
      >
        <SidebarSearch className="-mx-px shrink-0" />
        <span className="truncate">Search</span>
      </button>

      {appMode === "personal" && onOpenBriefings && (
        <button
          type="button"
          data-personal-briefings
          data-sidebar-nav-row
          aria-current={briefingsOpen ? "page" : undefined}
          onClick={onOpenBriefings}
          className={`noa-sidebar-tree-item noa-sidebar-tree-row noa-agent-sidebar-row ${briefingsOpen ? "is-active" : "noa-sidebar-hover-surface-subtle"} mx-2 mb-1 flex h-[30px] shrink-0 items-center gap-2 rounded-[var(--noa-highlight-radius)] pl-[7px] pr-2 text-body`}
        >
          <SidebarBriefings className="-mx-px shrink-0" />
          <span className="truncate">Briefings</span>
          {personalUnreadCount > 0 && (
            <span
              data-personal-unread-badge=""
              className="ms-auto shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)] px-1.5 py-px text-micro font-medium leading-4 text-[var(--text-secondary)]"
            >
              {personalUnreadCount > 99 ? "99+" : personalUnreadCount}
            </span>
          )}
        </button>
      )}

      <button
        type="button"
        onClick={() => onNewSession(appMode === "personal" ? personalProject?.path : undefined)}
        data-sidebar-nav-row
        className="noa-sidebar-tree-item noa-sidebar-tree-row noa-sidebar-hover-surface-subtle mx-2 mb-1 flex h-[30px] shrink-0 items-center gap-2 rounded-lg pl-[7px] pr-2 text-body"
      >
        <SidebarCompose className="-mx-px shrink-0" />
        <span className="truncate">{appMode === "personal" ? "New chat" : "New task"}</span>
      </button>

      {onLibrary && (
        <SidebarDestination label="Library" active={libraryOpen} onOpen={onLibrary} icon={<SidebarLibrary className="-mx-px shrink-0" />} />
      )}

      {appMode === "coding" && (
        <>
          <SidebarDestination label="Scheduled" active={scheduleOpen} onOpen={onSchedule} prefetch={prefetchSchedules} icon={<SidebarSchedule className="-mx-px shrink-0" />} />
          <SidebarDestination label="Customize" active={customizeOpen} onOpen={onCustomize} prefetch={prefetchCustomize} customize icon={<SidebarSliders className="-mx-px shrink-0" />} />
        </>
      )}

      <div className="noa-sidebar-scroll noa-sidebar-scroll-fade group/tree flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
        <div className={appMode === "coding" ? "pb-2 pt-1.5" : "pb-2"}>
          {pinnedSessions.length > 0 && (
            <section aria-label="Pinned" data-sidebar-text-list className="mb-2">
              <div data-sidebar-section-heading className="h-[30px] flex items-center pl-[10px] pr-2">
                <button
                  type="button"
                  aria-expanded={pinsOpen}
                  onClick={() => setPinsOpen(open => !open)}
                  data-sidebar-section-label
                  className="group flex min-w-0 flex-1 items-center gap-1 pl-[5px] text-chat-sm text-[var(--text-tertiary,#898781)] font-ui"
                >
                  Pinned
                  <ChevronRight size="sm" className={`shrink-0 transition-[transform,opacity] duration-300 ease-[cubic-bezier(.19,1,.22,1)] ${pinsOpen ? "rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" : ""}`} />
                </button>
              </div>
              <Collapsible open={pinsOpen} duration={300} fade>
              <div data-session-list="pinned" className="flex flex-col gap-px pt-1">
              {pinnedSessions.map(({ project, session }) => (
                <SessionRow
                  key={`${project.path}\0${session.id}`}
                  id={session.id}
                  cwd={session.cwd}
                  path={project.path}
                  title={session.title}
                  updatedAt={session.updatedAt}
                  projectName={project.name}
                  worktree={worktreeName(session, project)}
                  status={session.status}
                  active={isActive(session.cwd ?? project.path, session.id)}
                  pinned
                  dragging={dragging?.kind === "session" && dragging.id === session.id}
                  dropEdge={dropTarget?.kind === "session" && dropTarget.id === session.id ? dropTarget.edge : undefined}
                  onClick={(event) => selectSession(session.cwd ?? project.path, session.id, event.altKey)}
                  {...taskActions(project, session)}
                  onMove={direction => moveBy(session.id, direction)}
                  onPointerDown={event => startDrag(event, "session", project.path, session.id, session.title, session.cwd ?? project.path)}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={cancelDrag}
                />
              ))}
              </div>
              </Collapsible>
            </section>
          )}
          {appMode === "personal" && personalGroup && (() => {
            const { project, families } = personalGroup
            const forksHidden = prefs.forksHidden[project.path] ?? {}
            return (
              <section aria-label="Chats" data-personal-space data-sidebar-text-list className="mt-1 font-ui">
                <div data-sidebar-section-heading="flush" className="h-[30px] flex items-center pl-[15px] pr-3">
                  <span data-sidebar-section-label className="text-chat-sm text-[var(--text-tertiary,#898781)] font-ui">Chats</span>
                </div>
                <div className="flex flex-col gap-px pb-2 pt-px">
                  {families.length === 0 ? (
                    <p data-sidebar-text-empty className="m-0 px-[15px] py-2 text-caption text-[var(--sidebar-text-muted,#898781)]">
                      No chats yet.
                    </p>
                  ) : (
                    (unfolded.has(project.path) ? families : families.slice(0, RECENTS_PREVIEW)).map(({ session, forks }) => (
                      <div key={session.id} className="relative flex flex-col gap-px">
                        <SessionRow
                          id={session.id}
                          cwd={session.cwd}
                          path={project.path}
                          title={session.title}
                          updatedAt={session.updatedAt}
                          projectName={project.name}
                          status={session.status ?? (forksHidden[session.id] ? forks.find((fork) => fork.status)?.status : undefined)}
                          active={isActive(session.cwd ?? project.path, session.id)}
                          pinned={isPinned(project.path, session.id)}
                          {...taskDrag(project.path, session)}
                          onClick={(event) => selectSession(session.cwd ?? project.path, session.id, event.altKey)}
                          {...taskActions(project, session)}
                          forks={forks.length ? { open: !forksHidden[session.id], onToggle: () => toggleForks(project.path, session.id) } : undefined}
                        />
                        {forks.length > 0 && (
                          <Collapsible open={!forksHidden[session.id]} duration={200} openDuration={200} ease="cubic-bezier(.4,0,.2,1)" fade>
                            <div className="flex flex-col gap-px">
                              {forks.map((fork) => (
                                <SessionRow
                                  key={fork.id}
                                  id={fork.id}
                                  cwd={fork.cwd}
                                  path={project.path}
                                  title={fork.title}
                                  updatedAt={fork.updatedAt}
                                  projectName={project.name}
                                  status={fork.status}
                                  active={isActive(fork.cwd ?? project.path, fork.id)}
                                  indent
                                  nested
                                  pinned={false}
                                  {...taskDrag(project.path, fork)}
                                  onClick={(event) => selectSession(fork.cwd ?? project.path, fork.id, event.altKey)}
                                  {...taskActions(project, fork)}
                                />
                              ))}
                            </div>
                          </Collapsible>
                        )}
                      </div>
                    ))
                  )}
                  {families.length > RECENTS_PREVIEW && (
                    <button
                      type="button"
                      onClick={() => toggleUnfolded(project.path)}
                      data-sidebar-text-more
                      className="noa-sidebar-hover-surface-subtle mx-2 mb-0.5 block min-h-[30px] w-[calc(100%-1rem)] cursor-pointer rounded-lg pl-[7px] pr-2 py-1 text-left text-body text-[var(--sidebar-text-muted,#898781)] hover:text-[var(--text-primary,#2D2D2B)]"
                    >
                      {unfolded.has(project.path) ? "Show less" : "Show more"}
                    </button>
                  )}
                </div>
              </section>
            )
          })()}
          {appMode === "coding" && (
          <>
          <div data-sidebar-section-heading className="group/projects noa-sidebar-toolbar-mask h-[30px] flex items-center pl-[10px] pr-3 gap-0.5 shrink-0 z-10 overflow-visible">
            <button
              type="button"
              aria-expanded={projectsOpen}
              data-sidebar-section-label
              onClick={() => setProjectsOpen((open) => !open)}
              className="group flex min-w-0 flex-1 items-center gap-1 pl-[5px] text-chat-sm text-[var(--text-tertiary,#898781)] font-ui"
            >
              Projects
              <ChevronRight
                size="sm"
                className={`shrink-0 transition-[transform,opacity] duration-300 ease-[cubic-bezier(.19,1,.22,1)] ${projectsOpen ? "rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" : ""}`}
              />
            </button>
            {/* Hidden until the header is hovered or focused. */}
            <span className="flex opacity-0 group-hover/projects:opacity-100 focus-within:opacity-100">
              <IconButton title="Add project folder" label="Add project" onClick={onAddProject}>
                <FolderPlus size="sm" />
              </IconButton>
            </span>
          </div>
          {regularProjects.length === 0 && (
            <button
              type="button"
              onClick={onAddProject}
              className="mx-4 mt-2 text-left text-caption text-[var(--accent-color,#CC7D5E)] hover:underline"
            >
              Add a project folder to start
            </button>
          )}
          <Collapsible open={projectsOpen} duration={300} fade>
            <div data-project-list className="flex flex-col gap-px pt-1">
            {groups.map(({ project, families }) => {
              const isOpen = expanded.has(project.path)
              const forksHidden = prefs.forksHidden[project.path] ?? {}
              return (
                <div
                  key={project.path}
                  data-project-group={project.path}
                  className="relative font-ui"
                >
                  {dropTarget?.kind === "project" && dropTarget.id === project.path && (
                    <DropIndicator edge={dropTarget.edge} className="left-2 right-2" />
                  )}
                  <ProjectRow
                    project={project}
                    open={isOpen}
                    dragging={dragging?.kind === "project" && dragging.id === project.path}
                    onToggle={() => toggle(project.path)}
                    onMove={(direction) => moveProjectBy(project.path, direction)}
                    onPointerDown={(event) => startDrag(event, "project", "", project.path, project.name)}
                    onPointerMove={moveDrag}
                    onPointerUp={endDrag}
                    onPointerCancel={cancelDrag}
                    onNewSession={() => onNewSession(project.path)}
                    onEdit={() => onEditProject(project)}
                    onRemove={() => onRemoveProject(project.path)}
                    onReveal={() => onRevealProject(project.path)}
                    onOpenCoordinator={() => onOpenCoordinator(project.path)}
                  />
                  <Collapsible open={isOpen} duration={300} fade>
                    <div className="flex flex-col gap-px pb-2 pt-px">
                      {(unfolded.has(project.path) ? families : families.slice(0, TASK_PREVIEW)).map(({ session, forks }) => (
                        <div key={session.id} className="relative flex flex-col gap-px">
                        <SessionRow
                          id={session.id}
                          cwd={session.cwd}
                          path={project.path}
                          title={session.title}
                          updatedAt={session.updatedAt}
                          projectName={project.name}
                          worktree={worktreeName(session, project)}
                          // Hidden forks that are working or waiting still show on the task they sit under.
                          status={session.status ?? (forksHidden[session.id] ? forks.find((fork) => fork.status)?.status : undefined)}
                          active={isActive(session.cwd ?? project.path, session.id)}
                          indent
                          pinned={isPinned(project.path, session.id)}
                          {...taskDrag(project.path, session)}
                          onClick={(event) => selectSession(session.cwd ?? project.path, session.id, event.altKey)}
                          {...taskActions(project, session)}
                          forks={forks.length ? { open: !forksHidden[session.id], onToggle: () => toggleForks(project.path, session.id) } : undefined}
                        />
                        {forks.length > 0 && (
                          <Collapsible open={!forksHidden[session.id]} duration={200} openDuration={200} ease="cubic-bezier(.4,0,.2,1)" fade>
                            <div className="flex flex-col gap-px">
                              {forks.map((fork) => (
                                <SessionRow
                                  key={fork.id}
                                  id={fork.id}
                                  cwd={fork.cwd}
                                  path={project.path}
                                  title={fork.title}
                                  updatedAt={fork.updatedAt}
                                  projectName={project.name}
                                  worktree={worktreeName(fork, project)}
                                  status={fork.status}
                                  active={isActive(fork.cwd ?? project.path, fork.id)}
                                  indent
                                  nested
                                  pinned={false}
                                  {...taskDrag(project.path, fork)}
                                  onClick={(event) => selectSession(fork.cwd ?? project.path, fork.id, event.altKey)}
                                  {...taskActions(project, fork)}
                                />
                              ))}
                            </div>
                          </Collapsible>
                        )}
                        {forks.length > 0 && !forksHidden[session.id] && dropTarget?.kind === "session" && dropTarget.path === project.path && dropTarget.id === session.id && dropTarget.edge === "after" && (
                          <DropIndicator edge="after" indented className="inset-x-2" />
                        )}
                        </div>
                      ))}
                      {families.length > TASK_PREVIEW && (
                        <button
                          type="button"
                          onClick={() => toggleUnfolded(project.path)}
                          className="noa-sidebar-hover-surface-subtle mx-2 mb-0.5 block min-h-[30px] w-[calc(100%-1rem)] cursor-pointer rounded-lg py-1 text-left text-body text-[var(--sidebar-text-muted,#898781)] hover:text-[var(--text-primary,#2D2D2B)]"
                          style={{ paddingLeft: "29px" }}
                        >
                          {unfolded.has(project.path) ? "Show less" : "Show more"}
                        </button>
                      )}
                    </div>
                  </Collapsible>
                </div>
              )
            })}
            </div>
          </Collapsible>
          {regularProjects.length > 0 && (
            <section aria-label="Recents" data-sidebar-text-list className="mt-3">
              <div data-sidebar-section-heading className="group/recents h-[30px] flex items-center pl-[10px] pr-3 gap-0.5">
                <button
                  type="button"
                  aria-expanded={!recentsPrefs.collapsed}
                  data-sidebar-section-label
                  onClick={() => setRecentsPrefs((current) => ({ ...current, collapsed: !current.collapsed }))}
                  className="group flex min-w-0 flex-1 items-center gap-1 pl-[5px] text-chat-sm text-[var(--text-tertiary,#898781)] font-ui"
                >
                  Recents
                  {/* Expanded, the chevron shows only on hover, as in Codex. */}
                  <ChevronRight
                    size="sm"
                    className={`shrink-0 transition-[transform,opacity] duration-300 ease-[cubic-bezier(.19,1,.22,1)] ${recentsPrefs.collapsed ? "" : "rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"}`}
                  />
                  {/* A collapsed list still shows that one of its tasks is working. */}
                  {recentsPrefs.collapsed && recents.some(({ session }) => session.status) && (
                    <span role="status" aria-label="Tasks running" className={`ml-1 ${recents.some(({ session }) => session.status === "running") ? "noa-status-running" : "size-1.5 shrink-0 rounded-full bg-[var(--accent-color)]"}`} />
                  )}
                </button>
                {/* Shown on hover; an active filter keeps them visible. */}
                <span
                  className={`flex items-center gap-0.5 group-hover/recents:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 ${recentsProject ? "opacity-100" : "opacity-0"}`}
                >
                  <button
                    type="button"
                    aria-label="Recents options"
                    title="Recents options"
                    aria-haspopup="menu"
                    aria-expanded={!!recentsMenu}
                    onClick={(event) => {
                      const trigger = event.currentTarget
                      setRecentsMenu((current) => (current ? undefined : { anchor: anchorBelow(trigger), trigger }))
                    }}
                    className={`flex size-6 items-center justify-center rounded-md noa-sidebar-hover-surface noa-press ${
                      recentsMenu ? "text-[var(--text-primary,#2D2D2B)]" : "text-[var(--sidebar-text-muted,#898781)] hover:text-[var(--text-primary,#2D2D2B)]"
                    }`}
                  >
                    <MoreHorizontal size="sm" />
                  </button>
                  {recentsMenu && (
                    <PopupMenu
                      label="Recents options"
                      anchor={recentsMenu.anchor}
                      trigger={recentsMenu.trigger}
                      onClose={() => setRecentsMenu(undefined)}
                      entries={[
                        {
                          label: "Sort tasks by",
                          icon: ArrowUpDown,
                          submenu: (
                            [
                              ["updated", "Last updated"],
                              ["created", "Created"],
                            ] as const
                          ).map(([sort, label]) => ({
                            key: sort,
                            label,
                            checked: recentsPrefs.sort === sort,
                            onSelect: () => setRecentsPrefs((current) => ({ ...current, sort })),
                          })),
                        },
                        { kind: "separator" },
                        { kind: "heading", label: "Show" },
                        {
                          key: "all",
                          label: "All projects",
                          checked: recentsProject === null,
                          onSelect: () => setRecentsPrefs((current) => ({ ...current, project: null })),
                        },
                        {
                          label: "Only one project",
                          icon: Folder,
                          submenu: regularProjects.map((project) => ({
                            key: project.path,
                            label: project.name,
                            checked: recentsProject === project.path,
                            onSelect: () => setRecentsPrefs((current) => ({ ...current, project: project.path })),
                          })),
                        },
                      ]}
                    />
                  )}
                  <IconButton
                    title={recentsProject ? "New task in this project" : "New task"}
                    label="New task"
                    onClick={() => onNewSession(recentsProject ?? undefined)}
                  >
                    <SquarePen size="sm" />
                  </IconButton>
                </span>
              </div>
              <Collapsible open={!recentsPrefs.collapsed} duration={300} fade>
                <div className="flex flex-col gap-px pt-1 font-ui">
                  {(recentsUnfolded ? recents : recents.slice(0, RECENTS_PREVIEW)).map(({ project, session }) => (
                    <SessionRow
                      key={`${project.path}\0${session.id}`}
                      id={session.id}
                      cwd={session.cwd}
                      path={project.path}
                      title={session.title}
                      updatedAt={session.updatedAt}
                      projectName={project.name}
                      worktree={worktreeName(session, project)}
                      status={session.status}
                      active={isActive(session.cwd ?? project.path, session.id)}
                      pinned={isPinned(project.path, session.id)}
                      {...taskDrag(project.path, session)}
                      onClick={(event) => selectSession(session.cwd ?? project.path, session.id, event.altKey)}
                      {...taskActions(project, session)}
                    />
                  ))}
                  {recents.length > RECENTS_PREVIEW && (
                    <button
                      type="button"
                      onClick={() => setRecentsUnfolded((open) => !open)}
                      className="noa-sidebar-hover-surface-subtle mx-2 mb-0.5 block min-h-[30px] w-[calc(100%-1rem)] cursor-pointer rounded-lg py-1 text-left text-body text-[var(--sidebar-text-muted,#898781)] hover:text-[var(--text-primary,#2D2D2B)]"
                      data-sidebar-text-more
                      style={{ paddingLeft: "7px" }}
                    >
                      {recentsUnfolded ? "Show less" : "Show more"}
                    </button>
                  )}
                  {recents.length === 0 && (
                    <div data-sidebar-text-empty className="pl-[15px] py-1 text-caption text-[var(--sidebar-text-muted,#898781)]">
                      {recentsProject ? "No tasks in this project yet" : "No tasks yet"}
                    </div>
                  )}
                </div>
              </Collapsible>
            </section>
          )}
          </>
          )}
        </div>
      </div>
      {dragging && <DragOverlay drag={dragging} />}
      <div className="flex shrink-0 items-center gap-1 border-t-[0.5px] border-[var(--panel-divider)] px-2 py-1.5" style={noDragRegion}>
        <button
          type="button"
          onPointerEnter={() => { prefetchSchedules(); prefetchPersonalConnectors(); prefetchQuietHours() }}
          onFocus={() => { prefetchSchedules(); prefetchPersonalConnectors(); prefetchQuietHours() }}
          onClick={onSettings}
          data-sidebar-settings-row
          className="noa-sidebar-tree-item noa-sidebar-hover-surface-subtle flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded-lg pl-[7px] pr-2 text-body text-[var(--sidebar-text-muted)] hover:text-[var(--text-primary,#2D2D2B)]"
        >
          <Settings size="sm" className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">Settings</span>
        </button>
        <UpdateButton />
      </div>
    </div>
  )
}

function IconButton({
  title,
  label,
  onClick,
  children,
}: {
  title: string
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
      className="flex size-6 items-center justify-center rounded-[var(--noa-highlight-radius-xs)] noa-sidebar-hover-surface text-[var(--sidebar-text-muted,#898781)] hover:text-[var(--text-primary,#2D2D2B)] noa-press"
      title={title}
      aria-label={label}
    >
      {children}
    </button>
  )
}

// "session" is a pinned task (reorderable), "task" any other task (split view only).
type DragKind = "session" | "project" | "task"
type DragStart = { kind: DragKind; path: string; cwd: string; id: string; label: string; x: number; y: number; offsetX: number; offsetY: number; moved: boolean; projectOpen?: boolean; projectInset?: string }
type DragState = { kind: DragKind; path: string; id: string; label: string; left: number; top: number; projectOpen?: boolean; projectInset?: string }

// The drop indicator: a 2px accent rule with a hollow ring at its start, on the edge being dropped onto.
function DropIndicator({ edge, indented, className }: { edge: "before" | "after"; indented?: boolean; className: string }) {
  return (
    <div
      aria-hidden="true"
      role="presentation"
      className={`noa-drop-indicator pointer-events-none absolute z-10 h-0 ${edge === "before" ? "top-0" : "bottom-0"} ${indented ? "is-indented" : ""} ${className}`}
    />
  )
}

// The floating copy that follows the pointer while a row is dragged.
function DragOverlay({ drag }: { drag: DragState }) {
  return createPortal(
    <div
      aria-hidden="true"
      data-sidebar-project-drag={drag.kind === "project" ? "" : undefined}
      className="noa-drag-overlay pointer-events-none fixed z-[100] flex h-[30px] max-w-80 items-center gap-2 overflow-hidden rounded-lg font-ui text-body"
      style={{ left: drag.left, top: drag.top, paddingInlineStart: drag.projectInset ?? 8, paddingRight: 12 }}
    >
      {drag.kind === "project" && (drag.projectOpen ? <FolderOpen className="-mx-px shrink-0" /> : <Folder className="-mx-px shrink-0" />)}
      <span className="min-w-0 truncate">{drag.label}</span>
    </div>,
    document.body,
  )
}

// A project folder header; its actions appear on hover, as Noa's tree rows do.
function ProjectRow({
  project,
  open,
  dragging,
  onToggle,
  onMove,
  onNewSession,
  onEdit,
  onRemove,
  onReveal,
  onOpenCoordinator,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  project: ProjectInfo
  open: boolean
  dragging: boolean
  onToggle: () => void
  onMove: (direction: -1 | 1) => void
  onNewSession: () => void
  onEdit: () => void
  onRemove: () => void
  onReveal: () => void
  onOpenCoordinator: () => void
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void
  onPointerMove: (event: PointerEvent<HTMLElement>) => void
  onPointerUp: (event: PointerEvent<HTMLElement>) => void
  onPointerCancel: () => void
}) {
  const [menu, setMenu] = useState<{ anchor: PopupMenuAnchor; trigger: Element }>()
  return (
    <div className="noa-sidebar-tree-item mb-0.5">
      <div
        data-sidebar-project-row
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault()
            onMove(e.key === "ArrowUp" ? -1 : 1)
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            onToggle()
          }
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        className={`noa-sidebar-tree-row noa-agent-sidebar-row group flex h-[30px] items-center gap-[7px] pl-[6px] pr-1 mx-2 rounded-[var(--noa-highlight-radius)] cursor-pointer select-none ${menu ? "is-active" : ""} ${dragging ? "noa-session-row-dragging" : ""}`}
      >
        {open ? (
          <FolderOpen className="-mx-px shrink-0" />
        ) : (
          <Folder className="-mx-px shrink-0" />
        )}
        <span
          className={`min-w-0 flex-1 truncate text-body ${project.missing ? "text-[var(--sidebar-text-muted,#898781)] line-through" : ""}`}
        >
          {project.name}
        </span>
        {project.missing && <span className="shrink-0 text-caption text-[#C24444]">missing</span>}
        <span
          data-session-action
          className={`flex shrink-0 items-center gap-0.5 group-hover:opacity-100 focus-within:opacity-100 ${menu ? "opacity-100" : "opacity-0"}`}
          style={noDragRegion}
        >
          <button
            type="button"
            aria-label={`Project actions for ${project.name}`}
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(event) => {
              event.stopPropagation()
              const trigger = event.currentTarget
              setMenu((current) => (current ? undefined : { anchor: anchorBelow(trigger), trigger }))
            }}
            className="flex size-6 items-center justify-center rounded-[var(--noa-highlight-radius-xs)] noa-sidebar-hover-surface text-[var(--sidebar-text-muted,#898781)] hover:text-[var(--text-primary,#2D2D2B)] noa-press"
          >
            <MoreHorizontal size="sm" />
          </button>
          {menu && (
            <PopupMenu
              label={`Project actions for ${project.name}`}
              anchor={menu.anchor}
              trigger={menu.trigger}
              onClose={() => setMenu(undefined)}
              entries={[
                { label: "Edit project", onSelect: onEdit },
                ...(!project.missing
                  ? [
                      { label: "Coordinator", onSelect: onOpenCoordinator },
                      { label: "Reveal in Finder", onSelect: onReveal },
                      { kind: "separator" as const },
                    ]
                  : []),
                { label: "Remove project", onSelect: onRemove },
              ]}
            />
          )}
          {!project.missing && (
            <button
              type="button"
              aria-label="New task in project"
              onClick={(event) => {
                event.stopPropagation()
                onNewSession()
              }}
              className="flex size-6 items-center justify-center rounded-[var(--noa-highlight-radius-xs)] noa-sidebar-hover-surface text-[var(--sidebar-text-muted,#898781)] hover:text-[var(--text-primary,#2D2D2B)] noa-press"
            >
              <SquarePen size="sm" />
            </button>
          )}
        </span>
      </div>
    </div>
  )
}

function worktreeName(session: SessionSummary, project: ProjectInfo): string | undefined {
  return session.cwd && session.cwd !== project.path ? session.cwd.split("/").filter(Boolean).pop() : undefined
}

// Same row shell as Noa's FileNode (noa-sidebar-tree-item / noa-sidebar-tree-row).
function SessionRow({
  id,
  cwd,
  path,
  title,
  updatedAt,
  projectName,
  worktree,
  status,
  active,
  indent,
  nested,
  forks,
  pinned,
  dragging,
  dropEdge,
  onClick,
  onTogglePin,
  onDelete,
  onRename,
  onFork,
  onOpenIn,
  onOpenInSplit,
  splitMenu,
  onMove,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  id: string
  // The folder the task runs in, when it is not the project folder.
  cwd?: string
  path: string
  title: string
  updatedAt?: number
  projectName?: string
  // Folder name of the worktree the task runs in, when it is not the project folder.
  worktree?: string
  status?: "running" | "waiting" | "queued"
  active: boolean
  indent?: boolean
  // A fork shown under the task it came from.
  nested?: boolean
  // Set on a task that has forks nested under it.
  forks?: { open: boolean; onToggle: () => void }
  pinned: boolean
  dragging?: boolean
  dropEdge?: "before" | "after"
  onClick?: (event: { altKey?: boolean }) => void
  onTogglePin?: () => void
  onDelete?: () => void
  // Unset while the task can't be renamed or forked.
  onRename?: (title: string) => Promise<void>
  onFork?: () => void
  onOpenIn?: (target: string) => void
  onOpenInSplit?: () => void
  splitMenu?: () => { moves: { label: string; onSelect: () => void }[]; onClose: () => void } | undefined
  onMove?: (direction: -1 | 1) => void
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void
  onPointerMove?: (event: PointerEvent<HTMLElement>) => void
  onPointerUp?: (event: PointerEvent<HTMLElement>) => void
  onPointerCancel?: () => void
}) {
  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    // Alt+arrows reorder without a pointer; Enter/Space still activates the row.
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault()
      onMove?.(e.key === "ArrowUp" ? -1 : 1)
      return
    }
    if (onClick && e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault()
      onClick({ altKey: e.altKey })
    }
  }
  const hoverCard = useSessionHoverCard({ title, updatedAt, project: projectName, worktree }, !dragging)
  const [menu, setMenu] = useState<{ anchor: PopupMenuAnchor; trigger?: Element }>()
  const [editors, setEditors] = useState<Editor[]>([])
  useEffect(() => { if (menu) void loadEditors(path).then(setEditors) }, [menu, path])
  // The draft name while the title is being edited in place.
  const [draft, setDraft] = useState<string>()
  // Escape or Enter ends the edit before the input's blur can run with the old draft.
  const renameDone = useRef(false)
  function finishRename(save: boolean) {
    if (renameDone.current) return
    renameDone.current = true
    const name = draft?.trim()
    setDraft(undefined)
    if (save && name && name !== title) void onRename?.(name)
  }
  const titleText = draft === undefined ? title : (
    <input
      autoFocus
      data-session-action
      aria-label="Task name"
      value={draft}
      maxLength={120}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onBlur={() => finishRename(true)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === "Enter") finishRename(true)
        else if (event.key === "Escape") finishRename(false)
      }}
      className="min-w-0 w-full bg-transparent text-[var(--text-primary,#2D2D2B)] outline-none"
    />
  )
  const prefetchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => {
    if (prefetchTimer.current !== undefined) clearTimeout(prefetchTimer.current)
  }, [])
  const schedulePrefetch = () => {
    if (active || !path || !id) return
    if (prefetchTimer.current !== undefined) clearTimeout(prefetchTimer.current)
    prefetchTimer.current = setTimeout(() => {
      prefetchTimer.current = undefined
      prefetchSessionHistory(cwd ?? path, id)
    }, 80)
  }
  const cancelPrefetch = () => {
    if (prefetchTimer.current !== undefined) {
      clearTimeout(prefetchTimer.current)
      prefetchTimer.current = undefined
    }
  }
  const split = menu ? splitMenu?.() : undefined
  return (
    <div className="font-ui mb-0.5 noa-sidebar-tree-item">
      <div
        data-session-id={onPointerDown ? id : undefined}
        data-session-path={onPointerDown ? path : undefined}
        data-session-pinned={onPointerDown ? (pinned ? "true" : "false") : undefined}
        role="button"
        aria-current={active ? "page" : undefined}
        tabIndex={0}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenu({ anchor: { left: event.clientX, top: event.clientY + 4, bottom: event.clientY - 4 } })
        }}
        onPointerEnter={(event) => { schedulePrefetch(); hoverCard.triggerProps.onPointerEnter(event) }}
        onPointerLeave={() => { cancelPrefetch(); hoverCard.triggerProps.onPointerLeave() }}
        onFocus={hoverCard.triggerProps.onFocus}
        onBlur={hoverCard.triggerProps.onBlur}
        onPointerDown={(event) => {
          cancelPrefetch()
          if (!active && path && id) prefetchSessionHistory(cwd ?? path, id)
          hoverCard.triggerProps.onPointerDown()
          onPointerDown?.(event)
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        className={`noa-sidebar-tree-row relative flex h-[30px] items-center justify-between py-0 px-2 mx-2 rounded-lg cursor-pointer select-none group ${
          active ? "noa-agent-sidebar-row is-active" : "noa-agent-sidebar-row"
        } ${dragging ? "noa-session-row-dragging" : ""}`}
        style={{ paddingLeft: nested ? "47px" : indent ? "29px" : "7px" }}
      >
        {dropEdge && <DropIndicator edge={dropEdge} indented={indent} className="inset-x-0" />}
        {forks ? (
          <span className={`flex min-w-0 flex-1 items-center gap-1 ${status ? "" : "-mr-2 group-hover:mr-6 group-focus-within:mr-6"}`}>
            {draft === undefined ? <MarqueeText className="flex-initial! w-auto!">{title}</MarqueeText> : titleText}
            <button
              type="button"
              data-session-action
              aria-expanded={forks.open}
              aria-label={forks.open ? "Hide nested sessions" : "Show nested sessions"}
              onClick={(event) => {
                event.stopPropagation()
                forks.onToggle()
              }}
              className="-m-0.5 flex shrink-0 items-center justify-center rounded-md p-0.5 text-[var(--sidebar-text-muted,#898781)] noa-sidebar-hover-surface hover:text-[var(--text-primary,#2D2D2B)] noa-press"
            >
              <ChevronRight size="sm" className={`transition-transform duration-200 ease-[cubic-bezier(.4,0,.2,1)] ${forks.open ? "rotate-90" : ""}`} />
            </button>
          </span>
        ) : (
          draft === undefined ? <MarqueeText className={status ? "" : "-mr-2 group-hover:mr-6 group-focus-within:mr-6"}>{title}</MarqueeText> : <span className="flex min-w-0 flex-1 mr-6">{titleText}</span>
        )}
        <span className={`${status ? "ml-2 flex shrink-0" : "absolute inset-y-0 right-2 flex"} items-center gap-1`}>
          {status && <span role="status" aria-label={status === "waiting" ? "Approval required" : status === "running" ? "Running" : "Queued"} className={`size-1.5 shrink-0 rounded-full ${status === "running" ? "noa-status-running" : status === "waiting" ? "bg-amber-500" : "animate-pulse bg-[var(--accent-color)]"}`} />}
          <button
            type="button"
            data-session-action
            aria-label="Task options"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            title="Task options"
            onClick={(event) => {
              event.stopPropagation()
              const trigger = event.currentTarget
              setMenu((current) => (current ? undefined : { anchor: anchorBelow(trigger), trigger }))
            }}
            className={`flex size-6 items-center justify-center rounded-md noa-sidebar-hover-surface text-[var(--sidebar-text-muted,#898781)] hover:text-[var(--text-primary,#2D2D2B)] noa-press translate-x-1 ${
              status
                // Collapsed to nothing while hidden so the status dot sits at the row's edge, not left of an invisible button.
                ? "-ml-1 w-0 overflow-hidden opacity-0 group-hover:ml-0 group-hover:w-6 group-hover:opacity-100 group-focus-within:ml-0 group-focus-within:w-6 group-focus-within:opacity-100 aria-expanded:ml-0 aria-expanded:w-6 aria-expanded:opacity-100"
                : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
            }`}
          >
            <MoreHorizontal size="sm" />
          </button>
        </span>
      </div>
      {hoverCard.card}
      {menu && (
        <PopupMenu
          label="Task options"
          minWidth={160}
          anchor={menu.anchor}
          trigger={menu.trigger}
          onClose={() => setMenu(undefined)}
          entries={[
            ...(onOpenIn ? [
              {
                label: "Open in",
                submenu: [
                  ...editors.map((editor) => ({ key: editor.type, label: editor.name, onSelect: () => onOpenIn(editor.type) })),
                  ...(editors.length ? [{ kind: "separator" as const }] : []),
                  { key: "finder", label: revealLabel, onSelect: () => onOpenIn("finder") },
                ],
              },
              { kind: "separator" as const },
            ] : []),
            ...(onOpenInSplit ? [{ label: "Open in split view", onSelect: onOpenInSplit }, { kind: "separator" as const }] : []),
            ...(split ? [
              ...(split.moves.length > 0 ? [{ label: "Move", submenu: split.moves }] : []),
              { label: "Close pane", onSelect: split.onClose },
              { kind: "separator" as const },
            ] : []),
            { label: pinned ? "Unpin" : "Pin", shortcut: "p", onSelect: onTogglePin },
            { label: "Rename", shortcut: "r", disabled: !onRename, onSelect: () => { renameDone.current = false; setDraft(title) } },
            { label: "Fork", shortcut: "f", disabled: !onFork, onSelect: onFork },
            { kind: "separator" },
            { label: "Delete", danger: true, shortcut: "d", onSelect: onDelete },
          ]}
        />
      )}
    </div>
  )
}

// Memoized so App-level updates (streamed output, drags) do not re-render the whole session list.
export const Sidebar = memo(SidebarView)
