import { useCodingFocusMode, useThinkingDisplay } from "./hooks/useCodingFocusMode"
import { ElicitationCard } from "./components/ElicitationCard"
import { ErrorCard } from "./components/ErrorCard"
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { readJsonStorage, readStorage, removeStorage, writeStorage } from "./lib/storage"
import { isWindowResizing, onWindowResizeSettled, setDockMotionActive } from "./lib/windowResize"
import { ErrorBoundary } from "./components/ErrorBoundary"
import { useEvent } from "./hooks/useEvent"
import { startSplitResizeDrag, useElementHeight, useTurnDiffSync } from "./hooks/usePaneHelpers"
import { useAgent } from "./agent/useAgent"
import { prefetchSessionHistory } from "./agent/historyCache"
import { AGENT_EXITED_MID_TURN, isSubagentTask } from "./agent/reducer"
import type { ControlRequest, ImageAttachment, ImageBlock, TurnDiff, UserContent } from "./agent/protocol"
import {
  addProject,
  fetchMemory,
  fetchProjects,
  fetchSessions,
  query,
  removeProject,
  revealProject,
  renameSession,
  deleteSession,
  openCoordinator,
  messageCoordinator,
  fetchPersonalUpdates,
  changePersonalBriefings,
  answerPersonalUpdate,
  setThreadReminder,
  setThreadResolved,
  type PersonalUpdate,
  type ProjectInfo,
  type SessionSummary,
} from "./api"
import { briefingText, partitionBriefings } from "./lib/briefings"
import { greetingFor } from "./lib/mascotGreeting"
import { AgentAvatar, type AvatarClip } from "./components/AgentAvatar"
import { AgentProfile, parsePersonalIdentity } from "./components/AgentProfile"
import { AddProjectDialog } from "./components/AddProjectDialog"
import { useConfirm } from "./components/ConfirmDialog"
import { openPath } from "./components/FileMenu"
import { Composer, type CommandChoice } from "./components/Composer"
import { commandCardFor, type CardCommand } from "./agent/commandCards"
import { OUTPUT_STYLES } from "./lib/outputStyles"
import { EmptyState } from "./components/EmptyState"
import { Snowfall, SnowToggle } from "./components/Snowfall"
import { isWinter } from "./lib/snowfall"
import { FileDropOverlay } from "./components/FileDropOverlay"
import { MessageList, PersonalThreads } from "./components/MessageList"
import { BriefingsPage } from "./components/PersonalUpdatesFeed"
import { DiffActionDialog } from "./components/TurnDiffCard"
import { PermissionCard, type QuestionDraft } from "./components/PermissionCard"
import { QueuedMessages } from "./components/QueuedMessages"
import { RightPanel, SideChatsDot } from "./components/RightPanel"
import type { PanelTab, RightTab } from "./lib/panePrefs"
import { OverviewPanel, OVERVIEW_DOCK_INSET } from "./components/OverviewPanel"
import { ResizeHandle } from "./components/ResizeHandle"
import { usePanelWidth } from "./hooks/usePanelWidth"
import { useDesktopZoomFactor } from "./hooks/useDesktopZoomFactor"
import { TERMINAL_PANEL_DEFAULT_HEIGHT, TerminalPanel } from "./components/TerminalPanel"
import { openTerminal, setTerminalFontFamily, terminalTabs } from "./lib/terminalSessions"
import { openBrowser, projectBrowser } from "./lib/browserTabs"
import { forgetSideChats, openSideChatWith, sessionStarted, syncSideChats, type AttachmentDraft, type SideChatHost } from "./lib/sideChats"
import { useAppSettings } from "./hooks/useAppSettings"
import { isRunOnlySession, removeSessionBrowserState, useSessionSync } from "./hooks/useSessionSync"
import { Sidebar } from "./components/Sidebar"
import { LibraryPage } from "./components/LibraryPage"
import { registerAgentBrowserTab } from "./lib/browserTabs"
import TopBar, { TITLEBAR_ACTION_ICON_SIZE, TITLEBAR_CAPTION_START, TITLEBAR_INSET, TITLEBAR_MODE_PILL_ANCHOR, TITLEBAR_MODE_PILL_GAP, TITLEBAR_NAV_WIDTH, type AppMode } from "./components/TopBar"
import ThemeInjector from "./theme/ThemeInjector"
import { SettingsDialog } from "./components/SettingsDialog"
import { CustomizePage } from "./components/CustomizePage"
import { SchedulePage } from "./components/SchedulePage"
import { SearchDialog } from "./components/SearchDialog"
import { SessionActions, RewindDialog, type RewindPreview } from "./components/SessionActions"
import { SessionTitle } from "./components/SessionTitle"
import { SplitPane } from "./components/SplitPane"
import { PANE_CHAT_OVERFLOW_MIN, PANE_LEFT_PEEK_MIN, PANE_RIGHT_MIN, loadPaneSideState, paneRightWidth, savePaneSideState } from "./lib/panePrefs"
import {
  ROW_SPLIT,
  adjacentPaneIndex,
  closePrimaryPane,
  columnCount,
  cyclePaneIndex,
  findPaneDragTarget,
  findSplitTarget,
  isColStacked,
  loadSplitLayout,
  maxColumnsFor,
  moveOrSwapPane,
  moveTargetsForPane,
  fitSplitToWidth,
  openTaskInSplit,
  paneIndexOf,
  placeTask,
  promotePane,
  removePane,
  removeTasks,
  rowSplitFor,
  sameTask,
  saveSplitLayout,
  setFocusedPane,
  type PaneDragHover,
  type PanePos,
  type SplitHover,
  type SplitLayout,
  type SplitTask,
} from "./lib/splitPanes"
import { matchesShortcut } from "./lib/shortcuts"
import { rateLimitKey } from "./components/RateLimitNotice"
import type { AppSettings } from "./types"
import { ListDetails, SidebarClosed, SidebarOpen, User, X } from "./lib/icons"

// Noa's default layout widths.
const SIDEBAR_DEFAULT_WIDTH = 344
const SIDEBAR_MIN_WIDTH = 250
const SIDEBAR_MAX_WIDTH = 420
const RIGHT_PANEL_MIN_WIDTH = 320
const RIGHT_PANEL_DEFAULT_MAX = 400
const RIGHT_PANEL_MAX_WIDTH = 640
const rightPanelDefaultWidth = (workspaceWidth: number) =>
  Math.round(Math.min(RIGHT_PANEL_DEFAULT_MAX, Math.max(RIGHT_PANEL_MIN_WIDTH, workspaceWidth * 0.45)))
const DAY_MS = 864e5
// Keeps a subtree's last render while a pane or the window is being resized. Nothing inside depends on the widths,
// and re-rendering the sidebar, transcript and right panel on every drag frame made resizing stutter.
const HoldWhileResizing = memo(({ children }: { children: ReactNode; held: boolean }) => children, (_, next) => next.held)
// Per project: the subject each coordinator prompt had when last used or dismissed, and how long dismissal hides them.
const STEPS_SEEN_KEY = "noa-agent.coordinatorSteps"
const MAX_STEP_DISMISSALS = 3
const STEP_CLICK_GUARD_MS = 700
interface StepsSeen { subjects: Record<string, string>; until?: number; dismissals?: number }
interface NextStep { id: string; subject: string; label: string; prompt: string }

export function App() {
  // Optional workspace: /?cwd=/absolute/path. The bridge resolves the default when absent.
  const [workspace, setWorkspace] = useState<{ cwd: string; userName?: string }>()
  const [loadError, setLoadError] = useState<string>()

  useEffect(() => {
    fetch(`/api/info${query(new URLSearchParams(window.location.search).get("cwd") ?? undefined)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json()).error ?? `HTTP ${r.status}`)
        return (await r.json()) as { cwd: string; userName?: string }
      })
      .then(setWorkspace)
      .catch((err: Error) => setLoadError(err.message))
  }, [])

  if (loadError)
    return (
      <div className="grid h-full place-items-center text-[var(--sidebar-text,#52514E)]">
        Cannot open workspace: {loadError}
      </div>
    )
  if (!workspace)
    return <div className="grid h-full place-items-center text-[var(--sidebar-text,#52514E)]">Connecting…</div>
  return <Workspace cwd={workspace.cwd} userName={workspace.userName} />
}

// The launch URL can point at a coding project while the last active draft belongs to Personal.
function draftRuntime(dir: string): string | undefined {
  return readStorage(`noa-agent.draftRuntime:${dir}`) || undefined
}

function lastCodingProject(projects: ProjectInfo[]) {
  const last = readStorage("noa-agent.lastCodingProject")
  return projects.find(project => !project.missing && project.path === last) ?? projects.find(project => !project.missing)
}

function Workspace({ cwd, userName }: { cwd: string; userName?: string }) {
  // Workspace only mounts after the local bridge has answered /api/info. Give the
  // committed renderer a short probation period before confirming a trial launch.
  useEffect(() => {
    if (!window.noaDesktop?.updates?.confirmLaunch) return
    const timer = window.setTimeout(() => window.noaDesktop?.updates?.confirmLaunch?.(), 3000)
    return () => window.clearTimeout(timer)
  }, [])

  const [settings, setSettings] = useAppSettings()
  const [sessionTranscriptViews, setSessionTranscriptViews] = useState<Record<string, AppSettings["appearance"]["transcriptView"]>>(() => {
    const raw = readJsonStorage<Record<string, unknown> | null>("noa-agent.sessionTranscriptViews", {})
    return Object.fromEntries(Object.entries(raw ?? {}).filter((entry): entry is [string, AppSettings["appearance"]["transcriptView"]] =>
      entry[1] === "normal" || entry[1] === "focus" || entry[1] === "thinking" || entry[1] === "verbose"))
  })
  useEffect(() => {
    writeStorage("noa-agent.sessionTranscriptViews", JSON.stringify(sessionTranscriptViews))
  }, [sessionTranscriptViews])
  const setSessionTranscriptView = (id: string, view: AppSettings["appearance"]["transcriptView"]) => {
    setSessionTranscriptViews(previous => {
      const entries = Object.entries(previous).filter(([key]) => key !== id)
      return Object.fromEntries([...entries.slice(-199), [id, view]])
    })
  }
  const makeTranscriptViewDefault = (view: AppSettings["appearance"]["transcriptView"]) => {
    setSettings(previous => ({ ...previous, appearance: { ...previous.appearance, transcriptView: view } }))
  }
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Bumped by /rename without a title, which opens the title for editing.
  const [renameRequest, setRenameRequest] = useState(0)
  const [settingsPage, setSettingsPage] = useState<"mcp" | "hooks" | "appearance" | "personal">()
  const [page, setPage] = useState<"customize" | "schedule" | "briefings" | "library">()
  // Either full-window page.
  const customizeOpen = page !== undefined
  const [settingsSignIn, setSettingsSignIn] = useState(false)
  const readingWidth = settings.appearance.maxWidth
  // Never auto-resume a saved conversation. Keep the identity of an unsent draft on reload.
  const [session, setSession] = useState<{ cwd: string; resume?: string; runtimeId: string; key: number; keepPanel?: boolean }>(() => {
    const params = new URLSearchParams(window.location.search)
    const queryCwd = params.get("cwd")
    const queryResume = params.get("resume") || undefined
    try {
      const saved = JSON.parse(localStorage.getItem("noa-agent.current") ?? "null")
      if (saved?.cwd && (!queryCwd || saved.cwd === cwd)) {
        const restoreDraft = !queryResume && !saved.resume && typeof saved.runtimeId === "string"
        return { cwd: saved.cwd, resume: queryResume, runtimeId: restoreDraft ? saved.runtimeId : crypto.randomUUID(), key: 0 }
      }
    } catch {}
    return { cwd, resume: queryResume, runtimeId: crypto.randomUUID(), key: 0 }
  })
  const [projects, setProjects] = useState<ProjectInfo[]>([])
  const [startupMode] = useState<AppMode>(() => {
    try {
      return localStorage.getItem("noa-agent.appMode") === "personal" ? "personal" : "coding"
    } catch { return "coding" }
  })
  const lastModeSessionRef = useRef<Record<AppMode, { cwd: string; id?: string; runtimeId: string } | undefined>>({ coding: undefined, personal: undefined })
  const personalProject = useMemo(() => projects.find((project) => project.kind === "personal"), [projects])
  const regularProjects = useMemo(() => projects.filter((project) => project.kind !== "personal"), [projects])
  const appMode = personalProject ? (session.cwd === personalProject.path ? "personal" : "coding") : startupMode
  const [personalUpdates, setPersonalUpdates] = useState<PersonalUpdate[]>([])
  const [personalUnreadCount, setPersonalUnreadCount] = useState(0)
  // Until the startup session matches the saved mode, it is provisional: nothing about it is remembered.
  const [startupAligned, setStartupAligned] = useState(false)
  const personalRefresh = useRef(0)
  const refreshPersonalUpdates = useEvent(() => {
    const request = ++personalRefresh.current
    void fetchPersonalUpdates().then((data) => {
      if (request !== personalRefresh.current || !Array.isArray(data?.updates)) return
      // A waiting notice can resolve in place without changing its ID or unread count.
      setPersonalUpdates(previous => JSON.stringify(previous) === JSON.stringify(data.updates) ? previous : data.updates)
      setPersonalUnreadCount(data.unreadCount)
    }, () => {})
  })
  useEffect(() => {
    refreshPersonalUpdates()
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refreshPersonalUpdates()
    }, 15_000)
    const onFocus = () => refreshPersonalUpdates()
    window.addEventListener("focus", onFocus)
    return () => {
      clearInterval(timer)
      window.removeEventListener("focus", onFocus)
    }
  }, [])
  useEffect(() => {
    const offBrowser = window.noaDesktop?.preview?.onAgentOpen?.(({ id, cwd: tabCwd, url }) => {
      registerAgentBrowserTab(tabCwd, id, url)
    })
    const offPersonal = window.noaDesktop?.app?.onNewPersonalChat?.(() => {
      trayNewPersonalChat()
    })
    const offBriefings = window.noaDesktop?.app?.onOpenBriefings?.(() => {
      sidebarOpenBriefings()
    })
    return () => { offBrowser?.(); offPersonal?.(); offBriefings?.() }
  }, [])
  useEffect(() => {
    if (!startupAligned) return
    try { localStorage.setItem("noa-agent.appMode", appMode) } catch {}
  }, [startupAligned, appMode])
  const [refreshTick, setRefreshTick] = useState(0)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [rightOpen, setRightOpenState] = useState(() => loadPaneSideState(session.resume ?? session.runtimeId).open)
  // The agent profile takes over the right column until it is closed: the panel toggle only collapses and expands it
  // meanwhile. Showing something in the right panel closes it.
  const [profile, setProfile] = useState<"open" | "collapsed">()
  const activeProfile = appMode === "personal" ? profile : undefined
  const profileOpen = activeProfile === "open"
  const setRightOpen = (value: boolean | ((open: boolean) => boolean)) => { setProfile(undefined); setRightOpenState(value) }
  const [primarySideRatio, setPrimarySideRatio] = useState(() => loadPaneSideState(session.resume ?? session.runtimeId).widthRatio)
  const [searchOpen, setSearchOpen] = useState(false)
  // The translucent veil animates only for dock motion (never on first paint, when the flag is still off). The flag is derived
  // while rendering, so it lands in the same commit as the new material width; set from an effect it would arrive a
  // frame late and the veil would snap to its destination instead of transitioning.
  const [dockMotion, setDockMotion] = useState(false)
  const [dockedOpen, setDockedOpen] = useState(sidebarOpen)
  const [dockedRight, setDockedRight] = useState(rightOpen ? "panel" : "")
  // The column last changed from one content to the other, rather than opening or closing.
  const [columnSwap, setColumnSwap] = useState(false)
  const [splitMotionSuppressed, setSplitMotionSuppressed] = useState(false)
  // The bottom terminal panel: hiding it keeps its shells running.
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [terminalFocus, setTerminalFocus] = useState(0)
  const [rightTerminalFocus, setRightTerminalFocus] = useState(0)
  const [terminalHeight, setTerminalHeight] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("noa-agent.terminalHeight"))
      return saved > 0 ? saved : TERMINAL_PANEL_DEFAULT_HEIGHT
    } catch { return TERMINAL_PANEL_DEFAULT_HEIGHT }
  })
  useEffect(() => {
    try { localStorage.setItem("noa-agent.terminalHeight", String(terminalHeight)) } catch { /* Storage unavailable. */ }
  }, [terminalHeight])
  useEffect(() => setTerminalFontFamily(settings.terminal.fontFamily), [settings.terminal.fontFamily])
  // The docked column is visible while it is shown and fits; when it does not fit, the toggle opens a transient
  // popover instead. Both open only from the toggle: never persisted, and a column that stops fitting becomes
  // the popover, so widening the window again cannot re-dock it on its own.
  const [overviewShown, setOverviewShown] = useState(false)
  // The popover belongs to the session it was raised in, as Claude's rail overlay is keyed to its session id.
  const [overviewPopover, setOverviewPopover] = useState<number | null>(null)
  const [addingProject, setAddingProject] = useState(false)
  const [editingProject, setEditingProject] = useState<ProjectInfo>()
  const [quote, setQuote] = useState<{ text: string; key: number }>()
  const [dropped, setDropped] = useState<{ files: File[]; key: number }>()
  const [draggingFiles, setDraggingFiles] = useState(false)
  const [reference, setReference] = useState<{ path: string; key: number }>()
  const [prefill, setPrefill] = useState<{ text: string; key: number }>()
  const [editDraft, setEditDraft] = useState<{ text: string; images: ImageAttachment[]; key: number; silent?: boolean }>()
  const [queueEditId, setQueueEditId] = useState<string>()
  const [changes, setChanges] = useState<{ count: number; additions: number; deletions: number; branch: string; files: { path: string; additions: number; deletions: number; binary: boolean }[] }>()
  const branchByProject = useRef(new Map<string, string>())
  const [turnDiff, setTurnDiff] = useState<{ diff: TurnDiff; path?: string; key: number }>()
  const [pendingDiffAction, setPendingDiffAction] = useState<number>()
  // The right panel's open tools, remembered per session; a session without any starts on the New tab page.
  const [rightTabs, setRightTabs] = useState<PanelTab[]>(() => loadPaneSideState(session.resume ?? session.runtimeId).tabs)
  const [rightTab, selectRightTab] = useState<RightTab>(() => loadPaneSideState(session.resume ?? session.runtimeId).tab)
  // Showing a tool opens its tab when it was closed.
  const setRightTab = (tab: RightTab) => {
    if (tab !== "new" && tab !== "terminal" && tab !== "browser" && tab !== "sidechat") setRightTabs((tabs) => tabs.includes(tab) ? tabs : [...tabs, tab])
    selectRightTab(tab)
  }
  useEffect(() => {
    const open = (event: Event) => {
      if ((event as CustomEvent<{ cwd: string }>).detail.cwd !== session.cwd) return
      setRightOpen(true)
      selectRightTab("browser")
    }
    window.addEventListener('noa:open-browser', open)
    return () => window.removeEventListener('noa:open-browser', open)
  }, [session.cwd])
  const [focusTask, setFocusTask] = useState<{ id?: string; key: number }>()
  useEffect(() => { setFocusTask(undefined) }, [session.key])
  useEffect(() => { setTurnDiff(undefined) }, [session.key])

  const { state, notify, addCommandCard, afterContextRefresh, request, sendMessage, reloadCommands, loadEarlier, compactView, interrupt, answerPermission, answerElicitation, removeQueued, moveQueued, updateQueued, steerQueued, setQueuePaused, runQueued, stopTask, setModel, setProvider, saveProvider, fetchProviderModels, deleteProvider, setPermissionMode, setEffort, setOutputStyle, refreshSettings, changeMcp, refreshContext, setAutoCompactWindow, refreshMcp, turnDiffAction, clearDiffAction, startAuthentication, submitAuthenticationCode, closeAuthentication } =
    useAgent({
      cwd: session.cwd,
      resume: session.resume,
      sessionKey: session.key,
      runtimeId: session.runtimeId,
      defaultPermissionMode: settings.agent.permissionDefault === "inherit" ? undefined : settings.agent.permissionDefault,
      defaultOutputStyle: settings.agent.outputStyle,
    })
  const [dismissedRateLimit, setDismissedRateLimit] = useState<string>()
  const visibleRateLimit = state.rateLimit && rateLimitKey(state.rateLimit) !== dismissedRateLimit ? state.rateLimit : undefined
  const [forkPending, setForkPending] = useState(false)
  const [rewindMessage, setRewindMessage] = useState<{ id: string; text: string; images?: ImageBlock[]; preview?: RewindPreview; error?: string }>()
  const [rewinding, setRewinding] = useState(false)
  // The message text the last rewind put back into the composer, so an undo can take it back out.
  const rewoundDraft = useRef<string | undefined>(undefined)
  const [withdrawDraft, setWithdrawDraft] = useState<{ text: string; key: number }>()
  useEffect(() => setRewindMessage(undefined), [session.key])
  const activeId = state.sessionId ?? session.resume
  // Keep primary pane's right-sidebar state attached to its session so moving a session between primary and split panes preserves it.
  const [syncedSideKey, setSyncedSideKey] = useState(session.key)
  if (syncedSideKey !== session.key) {
    setSyncedSideKey(session.key)
    // A reconnect or worktree switch is the same task to the user; any other one without saved state starts closed and empty.
    const fallback = session.keepPanel ? { open: rightOpen, widthRatio: primarySideRatio, tabs: rightTabs, tab: rightTab } : { widthRatio: primarySideRatio }
    const nextSide = loadPaneSideState(session.resume ?? session.runtimeId, fallback)
    // Not `setRightOpen`: restoring another task's panel leaves an open profile where it is.
    setRightOpenState(nextSide.open)
    setPrimarySideRatio(nextSide.widthRatio)
    setRightTabs(nextSide.tabs)
    selectRightTab(nextSide.tab)
  }
  const prevSideSessionKeyRef = useRef(session.key)
  useEffect(() => {
    if (syncedSideKey !== session.key) return
    // On the first commit after a session switch, state.sessionId can still belong to the outgoing session
    // and rightOpen/tabs were just loaded from storage, so skip saving until a subsequent change.
    if (prevSideSessionKeyRef.current !== session.key) {
      prevSideSessionKeyRef.current = session.key
      return
    }
    if (session.resume && state.sessionId && state.sessionId !== session.resume) return
    savePaneSideState(session.resume ?? state.sessionId ?? session.runtimeId, { open: rightOpen, widthRatio: primarySideRatio, tabs: rightTabs, tab: rightTab })
  }, [syncedSideKey, session.key, session.resume, session.runtimeId, state.sessionId, rightOpen, primarySideRatio, rightTabs, rightTab])
  const sideChatHost = useMemo<SideChatHost>(() => ({ cwd: session.cwd, sessionId: activeId, runtimeId: session.runtimeId, effort: settings.agent.sideChatEffort }), [session.cwd, activeId, session.runtimeId, settings.agent.sideChatEffort])
  useEffect(() => {
    if (activeId) sessionStarted({ ...sideChatHost, sessionId: activeId })
  }, [sideChatHost])
  useEffect(() => {
    if (!customizeOpen) return
    const close = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("[role=dialog]")) setPage(undefined) }
    window.addEventListener("keydown", close)
    return () => window.removeEventListener("keydown", close)
  }, [customizeOpen])
  useEffect(() => {
    if (page === "customize" && state.connection === "ready") refreshMcp()
  }, [page, state.connection, refreshMcp])
  const transcriptView = (activeId ? sessionTranscriptViews[activeId] : undefined) ?? settings.appearance.transcriptView
  const codingModeSync = useCodingFocusMode(state.connection === "ready" && appMode === "coding", transcriptView === "focus", session.runtimeId, request)
  useThinkingDisplay(state.connection === "ready" && appMode === "coding", transcriptView, session.runtimeId, request)
  useEffect(() => {
    fetchProjects().then(setProjects)
  }, [])

  const { sessionsByProject, setSessionsByProject, loadedProjects, activeSessionRef, seedSessionUpdate, resetSessionTracking, markActiveSessionBusy, expectSessionUpdate } =
    useSessionSync({ projects, refreshTick, setRefreshTick, session, setSession, activeId, state })

  // Once on startup with a fresh (unresumed) session, align the workspace cwd with the saved appMode.
  useEffect(() => {
    if (startupAligned || !personalProject) return
    setStartupAligned(true)
    if (session.resume || state.turns.length > 0 || state.busy) return
    if (startupMode === "coding") {
      const project = lastCodingProject(regularProjects)
      if (session.cwd === personalProject.path && project) {
        setSession({ cwd: project.path, runtimeId: draftRuntime(project.path) ?? crypto.randomUUID(), key: Date.now() })
      }
      return
    }
    if (session.cwd !== personalProject.path) {
      setSession({ cwd: personalProject.path, runtimeId: draftRuntime(personalProject.path) ?? crypto.randomUUID(), key: Date.now() })
    }
  }, [startupAligned, personalProject, startupMode, session.cwd, session.resume, regularProjects, state.turns.length, state.busy])

  useEffect(() => {
    if (!state.diffAction) return
    setPendingDiffAction(undefined)
    if (state.diffAction.result.ok) setRefreshTick((n) => n + 1)
  }, [state.diffAction])

  useEffect(() => { setChanges(undefined) }, [session.cwd])
  useEffect(() => {
    let cancelled = false
    fetch(`/api/changes${query(session.cwd)}`)
      .then(async (r) => {
        if (!r.ok) return
        const body = await r.json()
        if (cancelled) return
        // Keep the last branch for this directory visible while its next Git scan runs.
        if (typeof body.branch === "string" && body.branch) branchByProject.current.set(session.cwd, body.branch)
        else branchByProject.current.delete(session.cwd)
        setChanges({
          count: body.files.length,
          additions: body.additions,
          deletions: body.deletions,
          branch: body.branch,
          files: body.files,
        })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [session.cwd, state.result, refreshTick])

  // A new user turn makes the previous turn's diff stale. If Changes is open,
  // Follow the new turn's live/final diff when Changes is open; reset when a new user prompt starts.
  useTurnDiffSync({ turns: state.turns, liveDiff: state.liveDiff, rightOpen, rightTab, setTurnDiff, resetOnNewUser: true })

  const requestDraftPrefix = `${session.cwd}:${activeId ?? session.runtimeId}:`
  const questionDrafts = useRef(new Map<string, QuestionDraft>())
  const elicitationDrafts = useRef(new Map<string, Record<string, string[]>>())
  useEffect(() => {
    if (state.connection !== "ready") return
    const prefix = requestDraftPrefix
    const pending = new Set([...state.permissions, ...state.elicitations].map(request => prefix + request.requestId))
    for (const drafts of [questionDrafts.current, elicitationDrafts.current]) {
      for (const key of drafts.keys()) if (key.startsWith(prefix) && !pending.has(key)) drafts.delete(key)
    }
  }, [requestDraftPrefix, state.connection, state.permissions, state.elicitations])

  useEffect(() => {
    writeStorage("noa-agent.current", JSON.stringify({ cwd: session.cwd, resume: activeId, runtimeId: session.runtimeId }))
  }, [session.cwd, session.runtimeId, activeId])
  // Each folder remembers its unsent draft until the draft becomes a conversation.
  useEffect(() => {
    if (!startupAligned) return
    const draftPointer = `noa-agent.draftRuntime:${session.cwd}`
    if (!activeId) writeStorage(draftPointer, session.runtimeId)
    else if (draftRuntime(session.cwd) === session.runtimeId) removeStorage(draftPointer)
  }, [startupAligned, session.cwd, session.runtimeId, activeId])
  useEffect(() => {
    if (startupAligned && regularProjects.some(project => project.path === session.cwd && !project.missing)) writeStorage("noa-agent.lastCodingProject", session.cwd)
  }, [startupAligned, regularProjects, session.cwd])
  const appearanceStyleKey = useMemo(() => JSON.stringify(settings.appearance), [settings.appearance])
  const onPersonalProvider = useCallback((providerId: string) => setProvider(providerId, true), [setProvider])
  const columnToggled = activeProfile ? profileOpen : rightOpen
  const panelToggle = (
    <button
      type="button"
      onClick={() => activeProfile ? setProfile(profileOpen ? "collapsed" : "open") : setRightOpen((o) => !o)}
      data-right-panel-toggle=""
      className="relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--noa-highlight-radius)] text-[var(--icon-ink,#52514E)] transition-colors hover:bg-[var(--noa-highlight-fill)] hover:text-[var(--text-primary,#2D2D2B)]"
      title="Right panel"
      aria-label="Right panel"
      aria-pressed={columnToggled}
    >
      {columnToggled ? <SidebarOpen size={TITLEBAR_ACTION_ICON_SIZE} style={{ transform: "scaleX(-1)" }} /> : <SidebarClosed size={TITLEBAR_ACTION_ICON_SIZE} style={{ transform: "scaleX(-1)" }} />}
      {!rightOpen && !activeProfile && <SideChatsDot host={sideChatHost} />}
    </button>
  )

  // Back and forward step through the tasks the user has opened, like browser history.
  const [history, setHistory] = useState<{ entries: { cwd: string; resume?: string; runtimeId?: string }[]; index: number }>()
  const pushHistory = (target: { cwd: string; resume?: string; runtimeId?: string }) =>
    setHistory((h) => {
      const past = h ? h.entries.slice(0, h.index + 1) : [{ cwd: session.cwd, resume: activeId, runtimeId: session.runtimeId }]
      return { entries: [...past, target], index: past.length }
    })
  useEffect(() => {
    if (!activeId) return
    setHistory((h) => h ? { ...h, entries: h.entries.map((entry, i) => i === h.index ? { ...entry, resume: activeId, runtimeId: session.runtimeId } : entry) } : h)
  }, [activeId, session.runtimeId])
  const goHistory = (step: -1 | 1) => {
    if (!history) return
    const index = history.index + step
    const target = history.entries[index]
    if (!target) return
    setStartupAligned(true)
    resetSessionTracking()
    if (target.resume) seedSessionUpdate(target.cwd, target.resume)
    setHistory({ ...history, index })
    setQuote(undefined)
    setReference(undefined)
    setEditDraft(undefined)
    setQueueEditId(undefined)
    setSession((s) => ({ cwd: target.cwd, resume: target.resume, runtimeId: target.runtimeId ?? crypto.randomUUID(), key: s.key + 1 }))
  }
  // Set while the session runs in a worktree: the project checkout that worktree belongs to.
  const [worktreeOf, setWorktreeOf] = useState<string>()
  useEffect(() => {
    let cancelled = false
    fetch(`/api/worktree${query(session.cwd)}`)
      .then((r) => (r.ok ? r.json() : { origin: null }))
      .then((info: { origin: string | null }) => !cancelled && setWorktreeOf(info.origin ?? undefined), () => !cancelled && setWorktreeOf(undefined))
    return () => { cancelled = true }
  }, [session.cwd])
  const worktreeRequest = async (cwd: string, body: { action: "create" | "remove"; base?: string }) => {
    const response = await fetch(`/api/worktree${query(cwd)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error ?? "Git command failed")
    return result as { path?: string }
  }
  // A worktree is made as soon as the switch turns on and dropped again when it turns off, so an
  // abandoned new task leaves nothing behind but the switch's own state.
  const toggleWorktree = async (on: boolean) => {
    if (on) {
      const { path } = await worktreeRequest(session.cwd, { action: "create", base: changes?.branch === "Detached HEAD" ? undefined : changes?.branch })
      setWorktreeOf(session.cwd)
      newSession(path!, undefined, true)
    } else if (worktreeOf) {
      const worktree = session.cwd
      newSession(worktreeOf, undefined, true)
      await worktreeRequest(worktree, { action: "remove" }).catch(() => undefined)
    }
  }
  const newSession = (dir?: string, runtimeId: string = crypto.randomUUID(), keepPanel = false) => {
    setStatsOpen(false)
    setStartupAligned(true)
    setQuote(undefined)
    setReference(undefined)
    setEditDraft(undefined)
    setQueueEditId(undefined)
    resetSessionTracking()
    pushHistory({ cwd: dir ?? session.cwd, runtimeId })
    setSession((s) => ({ cwd: dir ?? s.cwd, resume: undefined, runtimeId, key: s.key + 1, keepPanel }))
  }
  const selectSession = (dir: string, id: string) => {
    setStartupAligned(true)
    if (dir === session.cwd && id === activeId) return
    setQuote(undefined)
    setReference(undefined)
    setEditDraft(undefined)
    setQueueEditId(undefined)
    resetSessionTracking()
    seedSessionUpdate(dir, id)
    const runtimeId = crypto.randomUUID()
    pushHistory({ cwd: dir, resume: id, runtimeId })
    setSession((s) => ({ cwd: dir, resume: id, runtimeId, key: s.key + 1 }))
  }
  // Split view: tasks opened beside the main one via drag, Alt+Click, or menu.
  const [split, setSplit] = useState<SplitLayout>(loadSplitLayout)
  useEffect(() => saveSplitLayout(split), [split])
  // A pane whose task is gone (deleted outside this window, say) closes once its project's full list has loaded.
  useEffect(() => {
    setSplit((layout) => removeTasks(layout, (pane) => loadedProjects.has(pane.cwd) && !sessionsByProject[pane.cwd]?.some((item) => item.id === pane.id)))
  }, [loadedProjects, sessionsByProject])
  const [splitHover, setSplitHover] = useState<SplitHover>()
  const [paneDrag, setPaneDrag] = useState<{ paneIndex: number; label: string; left: number; top: number; hover?: PaneDragHover }>()
  const [cmdHeld, setCmdHeld] = useState(false)
  const paneHostRef = useRef<HTMLDivElement>(null)
  const primaryPaneRef = useRef<HTMLDivElement>(null)
  const primaryCellRef = useRef<HTMLDivElement>(null)
  const splitDraggingRef = useRef(false)
  const [paneHostSize, setPaneHostSize] = useState({ width: 0, height: 0 })
  const [primaryPaneWidth, setPrimaryPaneWidth] = useState(0)
  useEffect(() => {
    if (dockMotion) return
    const host = paneHostRef.current
    const primary = primaryPaneRef.current
    let frame = 0
    let deferred = false
    const sync = () => {
      frame = 0
      if (splitDraggingRef.current) return
      if (host) {
        const w = host.offsetWidth
        const h = host.offsetHeight
        setPaneHostSize((cur) => (cur.width === w && cur.height === h ? cur : { width: w, height: h }))
      }
      if (primary) {
        const pw = primary.offsetWidth
        setPrimaryPaneWidth((cur) => (cur === pw ? cur : pw))
      }
    }
    const schedule = () => {
      if (isWindowResizing()) { deferred = true; return }
      if (!frame) frame = requestAnimationFrame(sync)
    }
    sync()
    const observer = new ResizeObserver(schedule)
    if (host) observer.observe(host)
    if (primary) observer.observe(primary)
    const unsubSettle = onWindowResizeSettled(() => {
      if (!deferred) return
      deferred = false
      if (!frame) frame = requestAnimationFrame(sync)
    })
    return () => {
      if (frame) cancelAnimationFrame(frame)
      unsubSettle()
      observer.disconnect()
    }
  }, [dockMotion])
  const primaryTask: SplitTask | undefined = activeId ? { cwd: session.cwd, id: activeId } : undefined
  // Park the columns the window can't fit at their minimum width, and restore them when it widens or a closed
  // column frees room.
  const fitColumns = paneHostSize.width ? maxColumnsFor(paneHostSize.width) : 0
  const shownColumns = columnCount(split.panes)
  useEffect(() => {
    if (fitColumns) setSplit((layout) => fitSplitToWidth(layout, fitColumns, primaryTask))
  }, [fitColumns, shownColumns])
  // A pane showing the main task (reached through history, say) steps aside while it is the main one; the columns
  // close up around it.
  const shownSplit = primaryTask && split.panes.some((pane) => sameTask(pane, primaryTask)) ? removePane(split, primaryTask) : split
  const splitActive = shownSplit.panes.length > 0
  const focusedIndex = Math.min(shownSplit.focusedIndex, shownSplit.panes.length)
  // Pane indices count the shown panes; the stored layout may also hold the main task, so map by task.
  const focusPane = (index: number) => {
    const task = shownSplit.panes[index - 1]
    setSplit((layout) => setFocusedPane(layout, task ? paneIndexOf(layout.panes, task) ?? 0 : 0))
  }
  const openTaskList = shownSplit.panes.map((pane) => `${pane.cwd}\0${pane.id}`).join("\n")
  const openTaskKeys = useMemo(() => new Set(openTaskList ? openTaskList.split("\n") : []), [openTaskList])
  const splitColumns = columnCount(shownSplit.panes)
  const hasStackedSplit = shownSplit.panes.some((pane) => pane.pos.row === 1)
  // The rows as drawn: the stored split, held so each pane keeps a usable height.
  const splitRow = rowSplitFor(shownSplit.rowSplit, paneHostSize.height || window.innerHeight)
  const splitWeights = shownSplit.weights.length === splitColumns ? shownSplit.weights : Array.from({ length: splitColumns }, () => 1)
  const colTracksValue = splitWeights.map((weight) => `minmax(0, ${weight}fr)`).join(" ")
  const rowTracksValue = hasStackedSplit ? `minmax(0, ${splitRow * 100}%) minmax(0, 1fr)` : "minmax(0, 1fr)"
  // Sync CSS grid variables imperatively (never via JSX style) so React re-renders cannot clobber live drag values.
  useLayoutEffect(() => {
    const host = paneHostRef.current
    if (!host || splitDraggingRef.current) return
    host.style.setProperty("--noa-col-tracks", colTracksValue)
    host.style.setProperty("--noa-pane-row", String(splitRow))
    host.style.setProperty("--noa-pane-row-tracks", rowTracksValue)
  }, [colTracksValue, splitRow, rowTracksValue])
  // Track modifier key while split view is open to enable Cmd/Ctrl+drag anywhere on a pane.
  const isMacPlatform = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
  useEffect(() => {
    if (!splitActive) { setCmdHeld(false); return }
    const onKeyDown = (e: KeyboardEvent) => { if (isMacPlatform ? e.key === "Meta" : e.key === "Control") setCmdHeld(true) }
    const onKeyUp = (e: KeyboardEvent) => { if (isMacPlatform ? e.key === "Meta" : e.key === "Control") setCmdHeld(false) }
    const onBlur = () => setCmdHeld(false)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)
    window.addEventListener("blur", onBlur)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("keyup", onKeyUp)
      window.removeEventListener("blur", onBlur)
    }
  }, [splitActive, isMacPlatform])
  // Opening a task that sits in a pane focuses or swaps it with the main task.
  const showTask = (dir: string, id: string) => {
    const promotedFromSplit = split.panes.some((pane) => sameTask(pane, { cwd: dir, id }))
    if (promotedFromSplit) setSplit((layout) => promotePane(layout, { cwd: dir, id }, primaryTask))
    selectSession(dir, id)
  }
  const openInSplit = (dir: string, id: string) => {
    setSplit((layout) => openTaskInSplit(layout, { cwd: dir, id }, primaryTask, maxColumnsFor(paneHostSize.width || window.innerWidth)))
  }
  const closePrimary = () => {
    const result = closePrimaryPane(shownSplit)
    if (!result) return
    setSplit(result.layout)
    selectSession(result.promoted.cwd, result.promoted.id)
  }
  const closeSecondaryByIndex = (paneIdx: number) => {
    const target = shownSplit.panes[paneIdx - 1]
    if (!target) return
    setSplit((layout) => removePane(layout, target))
  }
  const movePaneTo = (paneIndex: number, target: PanePos) => {
    const result = moveOrSwapPane(shownSplit, paneIndex, target, primaryTask, maxColumnsFor(paneHostSize.width || window.innerWidth))
    if (!result) return
    setSplit(result.layout)
    if (result.promoted) selectSession(result.promoted.cwd, result.promoted.id)
  }
  const splitMenuFor = (dir: string, id: string) => {
    if (!splitActive) return undefined
    const paneIdx = paneIndexOf(shownSplit.panes, { cwd: dir, id }, primaryTask)
    if (paneIdx === undefined) return undefined
    const moves = moveTargetsForPane(shownSplit.panes, paneIdx, maxColumnsFor(paneHostSize.width || window.innerWidth), !!primaryTask).map((item) => ({
      label: item.label,
      onSelect: () => movePaneTo(paneIdx, item.target),
    }))
    return {
      moves,
      onClose: () => (paneIdx === 0 ? closePrimary() : closeSecondaryByIndex(paneIdx)),
    }
  }
  const startPaneDrag = useEvent((event: React.PointerEvent<HTMLElement>, paneIndex: number, label: string) => {
    if (event.button !== 0 || !splitActive) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startY = event.clientY
    let moved = false
    let latestHover: PaneDragHover | undefined
    // Pointer moves can outpace the screen; one state update per frame keeps the workspace from re-rendering per event.
    let frame = 0
    let pointer = { x: 0, y: 0 }
    const onMove = (e: PointerEvent) => {
      if (!moved) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
        moved = true
        document.body.classList.add("noa-session-dragging")
      }
      pointer = { x: e.clientX, y: e.clientY }
      frame ||= requestAnimationFrame(() => {
        frame = 0
        latestHover = findPaneDragTarget(pointer.x, pointer.y, { ...shownSplit, rowSplit: splitRow }, paneIndex)
        setPaneDrag({ paneIndex, label, left: pointer.x, top: pointer.y, hover: latestHover })
      })
    }
    const onEnd = (e: PointerEvent) => {
      cancelAnimationFrame(frame)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onEnd)
      window.removeEventListener("pointercancel", onCancel)
      document.body.classList.remove("noa-session-dragging")
      setPaneDrag(undefined)
      if (!moved) return
      const finalHover = findPaneDragTarget(e.clientX, e.clientY, { ...shownSplit, rowSplit: splitRow }, paneIndex) ?? latestHover
      if (finalHover) movePaneTo(paneIndex, finalHover.target)
    }
    const onCancel = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onEnd)
      window.removeEventListener("pointercancel", onCancel)
      document.body.classList.remove("noa-session-dragging")
      setPaneDrag(undefined)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onEnd)
    window.addEventListener("pointercancel", onCancel)
  })
  const onPaneModifierDrag = useEvent((event: React.PointerEvent<HTMLElement>, paneIndex: number, label: string) => {
    if (!splitActive || event.button !== 0) return
    if (!(isMacPlatform ? event.metaKey : event.ctrlKey)) return
    const target = event.target as HTMLElement | null
    if (target?.closest("button, a, input, textarea, [contenteditable='true'], .xterm")) return
    startPaneDrag(event, paneIndex, label)
  })
  const onTaskDrag = useEvent((phase: "move" | "end" | "cancel", x: number, y: number, task: SplitTask) => {
    // A task already open, as the main task or in a pane, has nowhere new to go.
    const open = (primaryTask && sameTask(task, primaryTask)) || shownSplit.panes.some((pane) => sameTask(pane, task))
    const hover = phase === "cancel" || customizeOpen || open ? undefined : findSplitTarget(x, y, { ...shownSplit, rowSplit: splitRow }, !!primaryTask)
    if (phase === "move") {
      if (hover) prefetchSessionHistory(task.cwd, task.id)
      setSplitHover((current) =>
        current === hover || (
          current && hover &&
          current.rect.left === hover.rect.left &&
          current.rect.top === hover.rect.top &&
          current.rect.width === hover.rect.width &&
          current.rect.height === hover.rect.height &&
          current.target.kind === hover.target.kind
        ) ? current : hover,
      )
      return !!hover
    }
    setSplitHover(undefined)
    if (phase === "cancel" || !hover) return false
    const placed = placeTask(shownSplit, task, hover.target, primaryTask, maxColumnsFor(paneHostSize.width || window.innerWidth))
    if (!placed) return true
    setSplit(placed.layout)
    if (placed.primary) {
      selectSession(placed.primary.cwd, placed.primary.id)
    }
    return true
  })
  const [focusFile, setFocusFile] = useState<{ path: string; at: number; line?: number; endLine?: number }>()
  const openFile = (path: string, line?: number, endLine?: number) => {
    setRightOpen(true)
    setRightTab("files")
    setFocusFile({ path, line, endLine, at: Date.now() })
  }

  async function addProjectPaths(paths: string[], name: string) {
    setProjects(await addProject(paths, name))
  }

  const { confirm, dialog: confirmDialog } = useConfirm()
  async function removeSession(cwd: string, id: string, title: string) {
    const sideChats = Object.values(sessionsByProject).flat().find((item) => item.id === id)?.sideChats ?? []
    // The bridge keeps only those something was asked in.
    const used = sideChats.filter((chat) => chat.lastReplyAt || chat.error || chat.status)
    let keep = false
    const confirmed = await confirm({
      title: "Delete this task?",
      description: `"${title}" and its conversation will be permanently removed from this computer${!sideChats.length ? "" : sideChats.length === 1 ? ", with its side chat" : `, with its ${sideChats.length} side chats, closed ones included`}.${sideChats.some((chat) => chat.status) ? " A side chat is still working, and deleting stops it." : ""}${!used.length ? "" : ` If you delete only this task, ${used.length === 1 ? "the side chat you used becomes a task of its own" : `the ${used.length} side chats you used become tasks of their own`}.`}`,
      ...(used.length && { other: { label: "Delete only this task", choose: () => { keep = true } } }),
      confirmLabel: "Delete",
      danger: true,
    })
    if (!confirmed) return
    try {
      await deleteSession(cwd, id, keep)
    } catch (error) {
      await confirm({ title: "Could not delete the task", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" })
      return
    }
    removeSessionBrowserState(cwd, id)
    forgetSideChats(cwd, id, keep ? used.map((chat) => chat.id) : [])
    setSplit((layout) => removeTasks(layout, (pane) => pane.id === id))
    const owner = projects.find((project) => sessionsByProject[project.path]?.some((item) => item.id === id))?.path ?? cwd
    const updated = await fetchSessions(owner).catch(() => undefined)
    if (updated) setSessionsByProject((all) => ({ ...all, [owner]: updated }))
    const active = activeSessionRef.current
    if (id === active.id && cwd === active.cwd) newSession(owner)
    setHistory((h) => h ? {
      entries: h.entries.filter((entry) => entry.resume !== id),
      index: h.entries.slice(0, h.index).filter((entry) => entry.resume !== id).length,
    } : h)
  }
  async function removeProjectPath(path: string) {
    const name = projects.find((project) => project.path === path)?.name ?? path
    const confirmed = await confirm({
      title: "Remove this project?",
      description: `"${name}" will leave the sidebar. Its folder and tasks stay on this computer.`,
      confirmLabel: "Remove",
      danger: true,
    })
    if (!confirmed) return
    try {
      const remaining = await removeProject(path)
      setProjects(remaining)
      // The open task's folder is no longer in any listed project, so its CLI can no longer start: move to a new task elsewhere.
      const cwd = activeSessionRef.current.cwd
      if (!remaining.some((project) => project.sources.some((root) => cwd === root || cwd.startsWith(root + "/")))) {
        const next = remaining.find((project) => project.kind !== "personal" && !project.missing) ?? remaining[0]
        if (next) newSession(next.path)
      }
    } catch (error) {
      await confirm({ title: "Could not remove the project", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" })
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const bindings = settings.shortcuts
      // Split-view navigation and close shortcuts.
      if (splitActive && !document.querySelector('dialog[open], [role="dialog"]')) {
        if (matchesShortcut(e, bindings.closePane)) {
          e.preventDefault()
          if (focusedIndex === 0) closePrimary()
          else closeSecondaryByIndex(focusedIndex)
          return
        }
        const direction = ([
          ["focusPaneLeft", "ArrowLeft"],
          ["focusPaneRight", "ArrowRight"],
          ["focusPaneUp", "ArrowUp"],
          ["focusPaneDown", "ArrowDown"],
        ] as const).find(([id]) => matchesShortcut(e, bindings[id]))?.[1]
        if (direction) {
          const next = adjacentPaneIndex(shownSplit.panes, focusedIndex, direction)
          if (next !== undefined && next !== focusedIndex) {
            e.preventDefault()
            focusPane(next)
          }
          return
        }
        const cycle = matchesShortcut(e, bindings.nextPane) ? 1 : matchesShortcut(e, bindings.previousPane) ? -1 : 0
        if (cycle) {
          e.preventDefault()
          focusPane(cyclePaneIndex(shownSplit.panes, focusedIndex, cycle))
          return
        }
      }
      // Bindings match the physical key (KeyboardEvent.code), so input sources that remap the backtick (e.g. Chinese "·") still open the terminal.
      if (matchesShortcut(e, bindings.newTask)) {
        e.preventDefault()
        setSearchOpen(false)
        newSession()
      } else if (matchesShortcut(e, bindings.findTasks)) {
        e.preventDefault()
        setSearchOpen(open => !open)
      } else if (matchesShortcut(e, bindings.settings)) {
        e.preventDefault()
        setSearchOpen(false)
        setSettingsOpen(true)
      } else if (focusedIndex === 0) {
        if (matchesShortcut(e, bindings.bottomPanel)) {
          e.preventDefault()
          setTerminalOpen(open => !open)
        } else if (matchesShortcut(e, bindings.terminal)) {
          e.preventDefault()
          openDefaultTerminal()
        } else if (matchesShortcut(e, bindings.changes)) {
          e.preventDefault()
          showPanelTool("changes")
        } else if (matchesShortcut(e, bindings.files)) {
          e.preventDefault()
          showPanelTool("files")
        } else if (matchesShortcut(e, bindings.browser) && window.noaDesktop?.preview) {
          e.preventDefault()
          if (projectBrowser(session.cwd).tabs.length === 0) openBrowser(session.cwd)
          else showPanelTool("browser")
        } else if (matchesShortcut(e, bindings.sideChat)) {
          e.preventDefault()
          showSideChat()
        }
      }
      if (
        focusedIndex === 0 &&
        e.key === "Escape" &&
        state.busy &&
        !e.defaultPrevented &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !document.querySelector('dialog[open], [role="dialog"], [role="menu"]')
      ) {
        e.preventDefault()
        interrupt()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [state.busy, activeId, session, history, settings.terminal.defaultLocation, settings.shortcuts, splitActive, focusedIndex, shownSplit.panes])

  // The terminal shortcut opens the bottom panel or a right-panel terminal, as settings choose.
  function openDefaultTerminal() {
    if (settings.terminal.defaultLocation === "right") {
      if (terminalTabs(session.cwd, "right").ids.length === 0) openTerminal(session.cwd, "right")
      setRightOpen(true)
      setRightTab("terminal")
      setRightTerminalFocus(n => n + 1)
    } else showBottomTerminal()
  }
  function showPanelTool(tool: "changes" | "files" | "browser") {
    setRightOpen(true)
    setRightTab(tool)
  }
  function showBottomTerminal() {
    setTerminalOpen(true)
    setTerminalFocus(n => n + 1)
  }

  async function showSideChat(options?: Parameters<typeof openSideChatWith>[2], draft?: AttachmentDraft) {
    const { runtimeId } = activeSessionRef.current
    const opened = await openSideChatWith(sideChatHost, draft, { ...options, focusView: settings.appearance.transcriptView === "focus" })
    // Another task may have been selected while its attachments were saved.
    if (opened && activeSessionRef.current.runtimeId === runtimeId) {
      setRightOpen(true)
      setRightTab("sidechat")
    }
    return opened
  }
  const sideChatProps = { host: sideChatHost, settings, projects, onAddToPrompt: (text: string) => setQuote({ text, key: Date.now() }) }

  const activeSummary = sessionsByProject[session.cwd]?.find((s) => s.id === activeId)
  const threadsById = useMemo(() => new Map(Object.values(sessionsByProject).flat().map(item => [item.id, item])), [sessionsByProject])
  const listedSideChats = activeId ? threadsById.get(activeId)?.sideChats : undefined
  useEffect(() => syncSideChats(sideChatHost, listedSideChats), [sideChatHost, listedSideChats])
  const replyId = activeId && threadsById.get(activeId)?.lastReplyId
  useEffect(() => {
    if (appMode !== "coding" || !activeId || !replyId || page || state.connection !== "ready" || !state.turns.length) return
    const markRead = () => {
      if (document.hasFocus()) writeStorage(`noa-agent.read-reply:${activeId}`, replyId)
    }
    markRead()
    window.addEventListener("focus", markRead)
    return () => window.removeEventListener("focus", markRead)
  }, [appMode, activeId, replyId, page, state.connection, state.turns.length])
  const firstUserText = state.turns.find((t): t is Extract<typeof t, { role: "user" }> => t.role === "user" && !t.local)?.text
  const title =
    sessionsByProject[session.cwd]?.find((s) => !isRunOnlySession(s) && s.id === activeId)?.title ??
    firstUserText?.replace(/\s+/g, " ").trim().slice(0, 80)

  // Retry resends the last prompt: the bridge has no regenerate call, so this is a new turn with the same content.
  // After Noa stopped, Retry restarts it first and sends once the new connection is ready.
  const retryOnConnect = useRef<{ key: number; content: UserContent } | undefined>(undefined)
  function retryLast() {
    const last = state.turns.findLast((turn): turn is Extract<typeof turn, { role: "user" }> => turn.role === "user" && !turn.local)
    if (!last) return
    const content = last.images?.length
      ? [...last.images, ...(last.text ? [{ type: "text" as const, text: last.text }] : [])]
      : last.text
    if (!content) return
    if (state.connection === "closed") {
      retryOnConnect.current = { key: session.key + 1, content }
      reconnect(false)
      return
    }
    if (appMode === "coding" && !codingModeSync.canSend) return
    markActiveSessionBusy()
    sendMessage(content)
  }
  useEffect(() => {
    const pending = retryOnConnect.current
    if (!pending || pending.key !== session.key || state.connection !== "ready" || (appMode === "coding" && !codingModeSync.canSend)) return
    retryOnConnect.current = undefined
    markActiveSessionBusy()
    sendMessage(pending.content)
  }, [session.key, state.connection, appMode, codingModeSync.canSend])

  // Edit loads the message back into the composer; sending it again adds a new turn rather than rewriting history.
  // `silent` puts the message back without the edit banner: after a rewind it is simply the next draft.
  function editMessage(text: string, images?: ImageBlock[], queuedId?: string, silent?: boolean) {
    setQueueEditId(queuedId)
    setEditDraft({
      text,
      images: (images ?? []).map((image, index) => ({
        id: crypto.randomUUID(),
        name: `image-${index + 1}.${image.source.media_type.split("/")[1] ?? "png"}`,
        dataUrl: `data:${image.source.media_type};base64,${image.source.data}`,
      })),
      key: Date.now(),
      silent,
    })
  }
  const rewindBlocked = state.connection !== "ready" ? "Rewind is available once Noa is connected"
    : state.busy ? "Stop the current task to rewind"
      : state.queue.length ? "Send or clear queued messages to rewind"
        : state.tasks.some(task => task.status === "running") ? "Stop background tasks to rewind"
          : rewinding ? "Rewinding…" : undefined
  const personalEditBlocked = state.connection !== "ready" ? "Edit is available once Noa is connected"
    : state.busy ? "Stop the current reply to edit"
      : state.queue.length ? "Send or clear queued messages to edit"
        : state.tasks.some(task => task.status === "running") ? "Stop running tasks to edit"
          : rewinding ? "Updating message…" : undefined
  async function inlineEditPersonalMessage(id: string, nextText: string) {
    if (rewinding || personalEditBlocked) return false
    setRewinding(true)
    try {
      await sessionAction({ subtype: "session_action", action: "rewind", user_message_id: id, mode: "conversation" })
      setRefreshTick(n => n + 1)
      refreshContext()
    } catch (error) {
      notify((error as Error).message || "Could not edit message.")
      return false
    } finally {
      setRewinding(false)
    }
    setStartupAligned(true)
    if (!await sendMessage(nextText)) {
      editMessage(nextText, undefined, undefined, true)
      notify("Original message was removed, but sending the edited text failed. Your draft is in the input box.")
      return false
    }
    markActiveSessionBusy()
    return true
  }
  function finishRewind(mode: "both" | "conversation" | "files", text: string, images?: ImageBlock[]) {
    if (mode !== "files") { editMessage(text, images, undefined, true); rewoundDraft.current = text }
    setRefreshTick(n => n + 1)
    refreshContext()
  }
  function showCommandCard(action: CardCommand) {
    const show = (current: typeof state) => {
      const result = commandCardFor(action, current, { title, cwd: session.cwd, sessionId: activeId })
      if (typeof result === "string") notify(result)
      else addCommandCard(`/${action}`, result)
    }
    if (action === "stats" || state.busy) show(state)
    else afterContextRefresh(show)
  }
  const firstLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 80)
  const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
  const commandChoices = useEvent((action: string): CommandChoice[] | undefined => {
    if (action === "theme") return (["system", "light", "dark"] as const).map(value => ({ name: capitalize(value), value, active: settings.appearance.theme === value }))
    if (action === "output-style") return OUTPUT_STYLES.map(style => ({ name: style.label, value: style.value, description: style.description, active: (state.outputStyle ?? "default") === style.value }))
    // The CLI lists the advisor models this provider accepts in the command's hint, e.g. "[fable|opus|off]".
    if (action === "advisor") return state.commands.find(command => command.name === "advisor")?.argumentHint?.replace(/^\[|\]$/g, "").split("|").filter(Boolean)
      .map(value => ({ name: capitalize(value), value, description: value === "off" ? "Stop consulting an advisor" : `Consult ${capitalize(value)} at key moments` }))
    if (action === "rewind") return state.turns.flatMap(turn => turn.role === "user" && !turn.local && turn.text.trim() ? [{ name: firstLine(turn.text), value: turn.id, description: turn.sentAt ? new Date(turn.sentAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : undefined }] : []).reverse()
    // The Files panel opens only files inside the project, so memory loaded from elsewhere is left out.
    if (action === "memory") return (state.contextUsage?.memoryFiles ?? []).filter(file => file.path.startsWith(`${session.cwd}/`))
      .map(file => ({ name: file.path.slice(session.cwd.length + 1), value: file.path, description: file.type }))
  })
  // Rewinding asks first only when files changed after the message; otherwise there is nothing to choose,
  // so the chat rewinds at once and the message returns to the composer, with a marker left in its place.
  // A rewind rewrites this session's transcript; marking it as expected keeps the sync from reloading the
  // session (and restarting Noa), which would also drop the rewind's undo.
  const sessionAction = (body: ControlRequest) => {
    if (activeId && body.subtype === "session_action" && !body.dry_run) expectSessionUpdate(session.cwd, activeId)
    return request(body)
  }
  async function startRewind(id: string, text: string, images?: ImageBlock[]) {
    if (rewinding) return
    setRewinding(true)
    try {
      const preview: RewindPreview = await request({ subtype: "session_action", action: "rewind", user_message_id: id, mode: "both", dry_run: true })
      if (preview.canRewind && preview.filesChanged?.length) {
        setRewindMessage({ id, text, images, preview })
        return
      }
      await sessionAction({ subtype: "session_action", action: "rewind", user_message_id: id, mode: "conversation" })
      finishRewind("conversation", text, images)
    } catch (error) {
      setRewindMessage({ id, text, images, error: (error as Error).message })
    } finally {
      setRewinding(false)
    }
  }
  const undoRewind = useEvent(async () => {
    const result: { text?: string } | undefined = await sessionAction({ subtype: "session_action", action: "undo_rewind" })
    // The message is back in the conversation, so the copy in the composer goes too, unless it was edited.
    const withdrawn = rewoundDraft.current ?? result?.text
    if (withdrawn !== undefined) setWithdrawDraft({ text: withdrawn, key: Date.now() })
    rewoundDraft.current = undefined
    setRefreshTick(n => n + 1)
    refreshContext()
  })
  function editQueued(message: typeof state.queue[number]) {
    setQueuePaused(true)
    const content = typeof message.content === "string"
      ? { text: message.content, images: [] as ImageBlock[] }
      : {
          text: message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n"),
          images: message.content.filter((block): block is ImageBlock => block.type === "image"),
        }
    editMessage(content.text, content.images, message.id)
  }
  useEffect(() => {
    if (queueEditId && !state.queue.some((message) => message.id === queueEditId)) {
      setQueueEditId(undefined)
      setEditDraft(undefined)
    }
  }, [queueEditId, state.queue])
  // The project chat runs the project's other sessions as threads.
  const projectCwd = worktreeOf ?? session.cwd
  const coordinatorId = sessionsByProject[projectCwd]?.find((item) => item.coordinator)?.id
  const inCoordinator = !!activeId && activeId === coordinatorId
  // A thread opened from the project chat shows beside it.
  const [threadPaneId, setThreadPaneId] = useState<string>()
  const paneSession = inCoordinator && threadPaneId ? sessionsByProject[projectCwd]?.find((item) => item.id === threadPaneId) : undefined
  const paneThread = paneSession && { id: paneSession.id, cwd: paneSession.cwd ?? projectCwd, title: paneSession.title }
  // Leaving the project chat, switching to another project's, or the thread being deleted closes the pane.
  const paneOpen = !!paneSession
  useEffect(() => {
    if (paneOpen) return
    setThreadPaneId(undefined)
    setRightTabs((tabs) => tabs.filter((tab) => tab !== "thread"))
  }, [paneOpen])
  const openThread = useEvent((id: string) => {
    setThreadPaneId(id)
    setRightOpen(true)
    setRightTab("thread")
  })
  // Briefings entries link back to the Personal chat, scheduled run, or dispatched Coding thread that sent them.
  const openPersonalRelayedThread = useEvent((id: string) => {
    for (const [projCwd, list] of Object.entries(sessionsByProject)) {
      const found = list.find((item) => item.id === id)
      if (found) {
        setPage(undefined)
        selectSession(found.cwd ?? projCwd, id)
        return
      }
    }
    // Guessing a folder for an unknown id opens a task that cannot start, so say why it cannot open instead.
    const loading = projects.some((project) => !loadedProjects.has(project.path))
    void confirm(loading
      ? { title: "Still loading your chats", description: "Try again in a moment.", confirmLabel: "OK", cancelLabel: "Close" }
      : { title: "This chat is no longer available", description: "The chat, scheduled run or Coding thread that sent this was deleted.", confirmLabel: "OK", cancelLabel: "Close" })
  })
  // Follow-ups continue in the chat, scheduled run or Coding thread that sent the briefing, where its context lives;
  // a new Personal chat is only the fallback once that source is gone.
  const followUpPersonalUpdate = useEvent((update: PersonalUpdate) => {
    if (!personalProject) return
    setPage(undefined)
    const quoted = update.message.split("\n").map((line) => `> ${line}`).join("\n")
    const sourceDir = Object.entries(sessionsByProject)
      .flatMap(([dir, list]) => list.filter((item) => item.id === update.sessionId).map((item) => item.cwd ?? dir))[0]
    if (sourceDir) {
      selectSession(sourceDir, update.sessionId)
      setPrefill({ text: `About this briefing:\n${quoted}\n\n`, key: Date.now() })
    } else {
      newSession(personalProject.path)
      setPrefill({ text: `Following up on "${update.title}":\n${quoted}\n\n`, key: Date.now() })
    }
  })
  // A picked option goes to the chat that posted the briefing, which then opens so its work and approvals are in view.
  const choosePersonalUpdate = useEvent(async (update: PersonalUpdate, choice: string) => {
    const data = await answerPersonalUpdate(update.id, choice)
    personalRefresh.current++
    setPersonalUpdates(data.updates)
    setPersonalUnreadCount(data.unreadCount)
    openPersonalRelayedThread(update.sessionId)
  })
  const summarizePersonalUpdates = useEvent((items: PersonalUpdate[]) => {
    if (!personalProject || !items.length) return
    setPage(undefined)
    newSession(personalProject.path)
    const lines = items.map((item) => {
      const { title, message } = briefingText(item)
      return `- **${title}**: ${message.replace(/\s*\n\s*/g, " · ")}`
    }).join("\n")
    setPrefill({ text: `Please summarize these briefings and highlight anything that needs my attention:\n\n${lines}`, key: Date.now() })
  })
  const briefingsOpen = page === "briefings"
  const [briefingsToolbarHost, setBriefingsToolbarHost] = useState<HTMLSpanElement | null>(null)
  const briefingGroups = briefingsOpen ? partitionBriefings(personalUpdates) : undefined
  const briefingsToSummarize = briefingGroups ? [...briefingGroups.pending, ...briefingGroups.recent] : []
  const briefingWrites = useRef<Promise<unknown>>(Promise.resolve())
  const updatePersonalBriefings = useEvent((action: "read" | "shelve" | "shelve-read" | "restore", ids: string[]) => {
    const work = briefingWrites.current.then(async () => {
      const data = await changePersonalBriefings(action, ids)
      personalRefresh.current++
      setPersonalUpdates(data.updates)
      setPersonalUnreadCount(data.unreadCount)
      return data.changedIds
    })
    briefingWrites.current = work.catch(() => {})
    return work
  })
  const activeThread = coordinatorId && !inCoordinator ? sessionsByProject[projectCwd]?.find((item) => item.id === activeId) : undefined
  // Keyed by the titles themselves, so a session list refresh that changes no title keeps the transcript's context stable.
  const threadTitlesKey = inCoordinator ? JSON.stringify((sessionsByProject[projectCwd] ?? []).map((item) => [item.id, item.title])) : ""
  const threadTitles = useMemo(() => threadTitlesKey ? Object.fromEntries(JSON.parse(threadTitlesKey) as [string, string][]) : undefined, [threadTitlesKey])
  // Forking mid-turn would copy a partial conversation.
  const forkBlocked = state.connection !== "ready" || state.busy || !!state.queue.length || state.tasks.some(task => task.status === "running")
  async function forkSession() {
    setForkPending(true)
    try {
      const result = await request({ subtype: "session_action", action: "fork", ...(title && { title: forkTitle(title) }) })
      setRefreshTick(n => n + 1)
      selectSession(session.cwd, result.sessionId)
    } finally { setForkPending(false) }
  }
  function forkOrExplain() {
    if (forkBlocked) void confirm({ title: "Can't fork right now", description: "Wait for the current turn, queued messages and background tasks to finish.", confirmLabel: "OK", cancelLabel: "Close" })
    else forkSession().catch((error) => confirm({ title: "Could not fork the task", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" }))
  }
  // A fork from the sidebar of a task that is not open opens it first and forks once it is ready; leaving it cancels.
  const [pendingFork, setPendingFork] = useState<{ id: string; opened: boolean }>()
  useEffect(() => {
    if (!pendingFork) return
    if (activeId !== pendingFork.id) {
      if (pendingFork.opened) setPendingFork(undefined)
      return
    }
    if (state.connection !== "ready") {
      if (!pendingFork.opened) setPendingFork({ ...pendingFork, opened: true })
      return
    }
    setPendingFork(undefined)
    forkOrExplain()
  }, [pendingFork, activeId, state.connection])
  function forkTask(cwd: string, id: string) {
    if (id === activeId) return forkOrExplain()
    setPendingFork({ id, opened: false })
    selectSession(cwd, id)
  }
  async function renameTask(cwd: string, id: string, name: string) {
    try {
      if (id === activeId) expectSessionUpdate(cwd, id)
      await renameSession(cwd, id, name)
    } catch (error) {
      await confirm({ title: "Could not rename the task", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" })
      return
    }
    const owner = projects.find((project) => sessionsByProject[project.path]?.some((item) => item.id === id))?.path ?? cwd
    const updated = await fetchSessions(owner).catch(() => undefined)
    if (updated) setSessionsByProject((all) => ({ ...all, [owner]: updated }))
  }
  // "Title" forks as "Title (fork)", "Title (fork)" as "Title (fork 2)".
  function forkTitle(title: string) {
    const match = title.match(/^(.*) \(fork(?: (\d+))?\)$/)
    return match ? `${match[1]} (fork ${match[2] ? Number(match[2]) + 1 : 2})` : `${title} (fork)`
  }
  // In a project with a coordinator, forking a thread asks the coordinator for a new thread that picks up from it.
  async function forkThread(direction?: string) {
    if (!activeId) return
    const title = sessionsByProject[projectCwd]?.find((item) => item.id === activeId)?.title ?? "this thread"
    const text = `Fork thread "${title}" (${activeId}): read it with get_session, then start a new thread that picks up from where it is${direction ? ` and takes this direction instead: ${direction}` : " and tries a different approach"}. Leave the original thread as it is.`
    try {
      selectSession(projectCwd, await messageCoordinator(projectCwd, text))
    } catch (error) {
      await confirm({ title: "Could not fork the thread", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" })
    }
  }
  const remindThread = useEvent(async (id: string, at: number | null) => {
    try {
      await setThreadReminder(projectCwd, id, at)
      const updated = await fetchSessions(projectCwd).catch(() => undefined)
      if (updated) setSessionsByProject((all) => ({ ...all, [projectCwd]: updated }))
    } catch (error) {
      await confirm({ title: "Could not set the reminder", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" })
    }
  })
  const resolveThread = useEvent(async (id: string, resolved: boolean) => {
    try {
      await setThreadResolved(projectCwd, id, resolved)
      const updated = await fetchSessions(projectCwd).catch(() => undefined)
      if (updated) setSessionsByProject((all) => ({ ...all, [projectCwd]: updated }))
    } catch (error) {
      await confirm({ title: "Could not update the thread", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" })
    }
  })
  // Prompts for the project chat, offered from the threads' state so the user need not open them one by one.
  // Each has a subject; once used or dismissed it stays hidden until its subject changes.
  const [stepsSeen, setStepsSeen] = useState<Record<string, StepsSeen>>(() => {
    try { return JSON.parse(localStorage.getItem(STEPS_SEEN_KEY) ?? "{}") } catch { return {} }
  })
  useEffect(() => {
    try { localStorage.setItem(STEPS_SEEN_KEY, JSON.stringify(stepsSeen)) } catch { /* Storage unavailable. */ }
  }, [stepsSeen])
  // Every prompt the threads' state calls for now, before hiding the ones already used or dismissed.
  const allSteps = useMemo(() => {
    if (!inCoordinator || !sessionsByProject[projectCwd]) return undefined
    const now = Date.now()
    const threads = sessionsByProject[projectCwd].filter((item) => !item.coordinator && !item.resolvedAt)
    const ids = (items: SessionSummary[]) => items.map((item) => item.id).sort().join(" ")
    const waiting = threads.filter((item) => item.status === "waiting")
    const failed = threads.filter((item) => !item.status && item.error)
    const working = threads.filter((item) => item.status === "running" || item.status === "queued")
    // A thread started over a day ago that is still active, as a long-running piece of work to check on.
    const long = threads.filter((item) => item.status !== "waiting" && !item.error && item.createdAt <= now - DAY_MS && item.updatedAt >= now - DAY_MS)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    const steps: NextStep[] = [
      ...(waiting.length ? [{ id: "waiting", subject: ids(waiting), label: waiting.length === 1 ? "1 thread needs you" : `${waiting.length} threads need you`, prompt: "Which threads are waiting on me, and what does each one need from me?" }] : []),
      ...(failed.length ? [{ id: "failed", subject: ids(failed), label: failed.length === 1 ? "1 thread failed" : `${failed.length} threads failed`, prompt: "Which threads failed, why, and what do you suggest for each?" }] : []),
      ...(long ? [{ id: "thread", subject: long.id, label: `Check on ${long.title.length > 32 ? `${long.title.slice(0, 31)}…` : long.title}`, prompt: `How is "${long.title}" going? Check it with get_session and tell me where it stands.` }] : []),
      // The status report comes back each hour.
      ...(threads.length ? [{ id: "status", subject: String(Math.floor(now / 36e5)), label: working.length ? `Status of ${working.length} running` : "Status report", prompt: "Give me a status report: for every thread, where it stands and anything it needs from me." }] : []),
    ]
    return steps
  }, [inCoordinator, sessionsByProject, projectCwd])
  const nextSteps = useMemo(() => {
    const seen = stepsSeen[projectCwd]
    if (!allSteps || (seen?.dismissals ?? 0) >= MAX_STEP_DISMISSALS || (seen?.until && seen.until > Date.now())) return []
    return allSteps.filter((step) => seen?.subjects[step.id] !== step.subject)
  }, [allSteps, stepsSeen, projectCwd])
  // A prompt whose state has passed is forgotten, so the same state coming back offers it again.
  useEffect(() => {
    const subjects = stepsSeen[projectCwd]?.subjects
    if (!allSteps || !subjects) return
    const lapsed = Object.keys(subjects).filter((id) => allSteps.find((step) => step.id === id)?.subject !== subjects[id])
    if (lapsed.length) setStepsSeen((all) => ({ ...all, [projectCwd]: { ...all[projectCwd]!, subjects: Object.fromEntries(Object.entries(subjects).filter(([id]) => !lapsed.includes(id))) } }))
  }, [allSteps, stepsSeen, projectCwd])
  // The prompts keep their row while a turn runs, so the composer does not jump; a click right as they appear is a misclick.
  const stepsVisible = nextSteps.length > 0 && !state.busy && !state.queue.length
  const stepsShownAt = useRef(0)
  const stepIds = nextSteps.map((step) => step.id).join(" ")
  useEffect(() => { if (stepsVisible) stepsShownAt.current = performance.now() }, [stepsVisible, stepIds])
  const markSteps = (steps: NextStep[], dismissed: boolean) => setStepsSeen((all) => {
    const seen = all[projectCwd] ?? { subjects: {} }
    const dismissals = (seen.dismissals ?? 0) + (dismissed ? 1 : 0)
    return {
      ...all,
      [projectCwd]: {
        subjects: { ...seen.subjects, ...Object.fromEntries(steps.map((step) => [step.id, step.subject])) },
        ...(dismissals && { dismissals }),
        // Dismissing hides the prompts for a day the first time, a week after that, and for good after the third.
        ...(dismissed ? { until: Date.now() + (dismissals > 1 ? 7 : 1) * DAY_MS } : seen.until && { until: seen.until }),
      },
    }
  })
  async function sendComposer(content: UserContent) {
    if (!queueEditId && appMode === "coding" && !codingModeSync.canSend) return false
    setStartupAligned(true)
    const steer = state.busy && settings.composer.followUpMode === "steer"
    if (queueEditId) {
      if (!await updateQueued(queueEditId, content)) return false
      setQueueEditId(current => current === queueEditId ? undefined : current)
    } else {
      if (!await sendMessage(content, steer ? "steer" : undefined)) return false
      markActiveSessionBusy()
    }
    setEditDraft(current => current === editDraft ? undefined : current)
    return true
  }
  const hasTurns = state.turns.length > 0 || state.busy
  // A resumed session is never a new task; keep the conversation layout until history arrives.
  const resumingEmpty = !!session.resume && !hasTurns
  const isNewTask = !hasTurns && !resumingEmpty
  const snowy = isNewTask && appMode === "coding" && !splitActive && isWinter(new Date())
  // Settled once sessions have loaded, so the mascot does not greet from an empty history.
  const sessionsLoaded = loadedProjects.size > 0
  const greeting = useMemo(() => {
    if (!sessionsLoaded || appMode === "personal") return undefined
    const newest = (items: SessionSummary[] = []) => items.length ? Math.max(...items.map((item) => item.updatedAt)) : undefined
    return greetingFor({
      now: new Date(),
      lastHere: newest(sessionsByProject[session.cwd]),
      lastAny: newest(Object.values(sessionsByProject).flat()),
    })
  }, [session.key, session.cwd, sessionsLoaded, appMode]) // eslint-disable-line react-hooks/exhaustive-deps
  // Stable props for the memoized Composer: streaming re-renders App every frame, and the
  // composer should only re-render when something it shows changes.
  const composerEditDraft = useMemo(
    () => editDraft ? { ...editDraft, queued: !!queueEditId, label: queueEditId ? "Edit queued message" : "Edit and resend" } : undefined,
    [editDraft, queueEditId],
  )
  const composerEvents = {
    onDismissRateLimit: useEvent(() => { if (state.rateLimit) setDismissedRateLimit(rateLimitKey(state.rateLimit)) }),
    onQuoteConsumed: useEvent(() => setQuote(undefined)),
    onDroppedConsumed: useEvent(() => setDropped(undefined)),
    onPrefillConsumed: useEvent(() => setPrefill(undefined)),
    onCancelEdit: useEvent(() => {
      setEditDraft(undefined)
      setQueueEditId(undefined)
    }),
    onProject: useEvent((dir?: string) => newSession(dir)),
    onBranchChange: useEvent(() => setRefreshTick((n) => n + 1)),
    onWorktree: useEvent((on: boolean) => toggleWorktree(on)),
    onSend: useEvent((content: UserContent) => sendComposer(content)),
    onReconnect: useEvent(() => reconnect(true)),
    onCommand: useEvent((action: string, value?: string, images?: ImageBlock[], draft?: AttachmentDraft) => {
      if (action === "btw" && inCoordinator && value) {
        const question = `Side question: ${value}\n\nAnswer it in a new thread so the threads already running are not interrupted.`
        return sendComposer(images?.length ? [...images, { type: "text", text: question }] : question)
      }
      else if (action === "fork") {
        if (inCoordinator) void confirm({ title: "Open a thread to fork it", description: "/fork starts a new thread from the thread you are in. In the project chat, describe the new work instead.", confirmLabel: "OK", cancelLabel: "Close" })
        else if (!activeId) void confirm({ title: "Nothing to fork yet", description: "Send a message first, then fork the task.", confirmLabel: "OK", cancelLabel: "Close" })
        else if (coordinatorId) void forkThread(value)
        else forkOrExplain()
      } else if (action === "btw") {
        return showSideChat({ text: value, images }, draft)
      } else if (action === "new") newSession()
      else if (action === "resume") {
        setSearchOpen(true)
      } else if (action === "settings") setSettingsOpen(true)
      else if (action === "login") { setSettingsSignIn(true); setSettingsOpen(true) }
      else if (action === "status" || action === "usage" || action === "context" || action === "stats") showCommandCard(action)
      else if (action === "theme" && value) {
        setSettings(previous => ({ ...previous, appearance: { ...previous.appearance, theme: value as AppSettings["appearance"]["theme"] } }))
        notify(value === "system" ? "Following the system appearance" : `Switched to ${value} mode`)
      } else if (action === "output-style" && value) {
        const label = OUTPUT_STYLES.find((style) => style.value === value)?.label ?? value
        if ((state.outputStyle ?? "default") === value) notify(`Output style already set to ${label}.`)
        else { setOutputStyle(value); notify(`Output style set to ${label}.`) }
      } else if (action === "advisor" && value) return sendComposer(`/advisor ${value}`)
      else if (action === "rewind" && value) {
        const turn = state.turns.find((t): t is Extract<typeof t, { role: "user" }> => t.role === "user" && t.id === value)
        if (rewindBlocked) notify(rewindBlocked)
        else if (turn) void startRewind(turn.id, turn.text, turn.images)
      } else if (action === "memory" && value) openFile(value)
      else if (action === "rename") {
        if (!activeId) notify("Start a session before renaming it.")
        else if (!value) setRenameRequest(n => n + 1)
        else void renameTask(session.cwd, activeId, value).then(() => notify(`Renamed to “${value}”.`), () => notify("Couldn’t rename this session."))
      } else if (action === "copy") {
        const nth = value ? Number(value) : 1
        const replies = state.turns.filter(t => t.role === "assistant").map(t => t.blocks.flatMap(b => b.kind === "text" ? [b.text] : []).join("\n\n").trim()).filter(Boolean)
        const reply = Number.isInteger(nth) && nth >= 1 ? replies.at(-nth) : undefined
        if (!Number.isInteger(nth) || nth < 1) notify("Use /copy, or /copy 2 or higher for an earlier reply.")
        else if (!reply) notify(replies.length ? `There are only ${replies.length} replies to copy.` : "No reply to copy yet.")
        else void navigator.clipboard.writeText(reply).then(() => notify(nth === 1 ? "Copied Noa’s latest reply" : `Copied reply ${nth} from the end`), () => notify("Couldn’t copy. Try again."))
      } else if (action === "diff") { setRightOpen(true); setRightTab("changes") }
      else if (action === "mcp" || action === "hooks") { setSettingsPage(action); setSettingsOpen(true) }
      else if (action === "plugin") setPage("customize")
      else if (action === "plan") setPermissionMode("plan")
      else if (action === "stop") interrupt()
      else if (action === "reload") reloadCommands()
    }),
  }
  // The mode switch rides the sidebar's right end, so the sidebar is never narrower than the titlebar's own controls
  // plus the switch. The inset term grows as zoom drops, since that clearance is fixed on screen.
  const zoomFactor = useDesktopZoomFactor()
  const sidebarMinWidth = Math.max(
    SIDEBAR_MIN_WIDTH,
    Math.ceil(TITLEBAR_INSET / Math.min(zoomFactor, 1) + TITLEBAR_NAV_WIDTH + TITLEBAR_MODE_PILL_GAP + TITLEBAR_MODE_PILL_ANCHOR),
  )
  const sidebar = usePanelWidth("noa-agent.sidebarWidth", SIDEBAR_DEFAULT_WIDTH, sidebarMinWidth, SIDEBAR_MAX_WIDTH)
  // Keep the existing Files width preference, but share it across all right panel tabs.
  const rightPanel = usePanelWidth(
    "noa-agent.filesOnlyWidth",
    rightPanelDefaultWidth(Math.max(0, window.innerWidth - sidebar.width)),
    RIGHT_PANEL_MIN_WIDTH,
    RIGHT_PANEL_MAX_WIDTH,
  )
  // Dragging follows the pointer, so the column's width transition is off while a handle is held.
  const [resizing, setResizing] = useState(false)
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  const [windowResizing, setWindowResizing] = useState(false)
  const resizeNeedsLiveWidthRef = useRef(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let raf = 0
    let wasClamped = window.innerWidth < sidebar.width + 360
    const syncSize = () => {
      const width = window.innerWidth
      wasClamped = width < sidebar.width + 360
      setWindowWidth(width)
    }
    const resize = () => {
      setWindowResizing((prev) => (prev ? prev : true))
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0
          const nowClamped = window.innerWidth < sidebar.width + 360
          // Only re-render root Workspace mid-drag when right panel is open or sidebar clamping is entering/exiting.
          if (resizeNeedsLiveWidthRef.current || nowClamped || wasClamped) syncSize()
        })
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        setWindowResizing(false)
        syncSize()
      }, 150)
    }
    window.addEventListener("resize", resize, { passive: true })
    return () => { window.removeEventListener("resize", resize); cancelAnimationFrame(raf); clearTimeout(timer) }
  }, [sidebar.width])
  const outerRightOpen = activeProfile ? profileOpen : rightOpen && !splitActive
  resizeNeedsLiveWidthRef.current = outerRightOpen
  // Which of the two the column shows; it keeps showing that one while it slides shut.
  const [lastColumnProfile, setColumnProfile] = useState(false)
  // In split view the column only ever holds the profile.
  const columnProfile = appMode === "personal" && (!!activeProfile || (splitActive || !rightOpen) && lastColumnProfile)
  if (columnProfile !== lastColumnProfile) setColumnProfile(columnProfile)
  const [prevSplitActive, setPrevSplitActive] = useState(splitActive)
  const splitJustChanged = prevSplitActive !== splitActive
  if (splitJustChanged) {
    setPrevSplitActive(splitActive)
    setSplitMotionSuppressed(true)
  }
  useEffect(() => {
    if (!splitMotionSuppressed) return
    let frame2 = 0
    const frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => setSplitMotionSuppressed(false))
    })
    return () => {
      cancelAnimationFrame(frame1)
      if (frame2) cancelAnimationFrame(frame2)
    }
  }, [splitMotionSuppressed])
  const sidebarJustChanged = dockedOpen !== sidebarOpen
  // What the column shows, to tell a swap from the column opening or closing.
  const rightShown = !outerRightOpen ? "" : columnProfile ? "profile" : "panel"
  const rightJustChanged = dockedRight !== rightShown
  if (sidebarJustChanged || rightJustChanged) {
    setDockedOpen(sidebarOpen)
    setDockedRight(rightShown)
    if (rightJustChanged) setColumnSwap(!!dockedRight && !!rightShown)
    // The System 7 preset docks at once (see noa.css), so there is no motion to hold the content for.
    if (document.documentElement.dataset.appearancePreset !== "system7" && (sidebarJustChanged || (!splitJustChanged && !splitMotionSuppressed))) setDockMotion(true)
  }
  useEffect(() => {
    if (!dockMotion) return
    const timer = setTimeout(() => setDockMotion(false), 520)
    return () => clearTimeout(timer)
  }, [dockMotion, sidebarOpen, rightShown])
  useLayoutEffect(() => {
    setDockMotionActive(dockMotion)
    return () => setDockMotionActive(false)
  }, [dockMotion])
  const moving = resizing || windowResizing || splitMotionSuppressed
  const animate = moving ? "" : "transition-[width,--noa-edge-fade,border-radius,--noa-right-edge] duration-500 ease-in-out"
  // Closed panes keep their content width while the outer edge slides away.
  const chatMin = 352
  const sidebarTarget = Math.round(Math.max(sidebarMinWidth, Math.min(sidebar.width, windowWidth - (outerRightOpen ? RIGHT_PANEL_MIN_WIDTH + chatMin : chatMin))))
  const sidebarWidth = sidebarOpen ? sidebarTarget : 0
  const workspaceWidth = windowWidth - sidebarWidth
  const rightMax = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(RIGHT_PANEL_MAX_WIDTH, workspaceWidth - chatMin))
  const rightTarget = Math.min(rightPanel.width, rightMax)
  const resizableRight = rightMax > RIGHT_PANEL_MIN_WIDTH
  const [personalAgentName, setPersonalAgentName] = useState("Noa")
  useEffect(() => {
    const personalPath = personalProject?.path
    if (appMode !== "personal" || !personalPath) return
    let stale = false
    const load = () => {
      void fetchMemory(personalPath).then((files) => {
        if (stale) return
        const identityFile = files.find((entry) => entry.key === "identity")
        setPersonalAgentName(parsePersonalIdentity(identityFile?.content).name)
      }, () => {})
    }
    load()
    window.addEventListener("focus", load)
    return () => { stale = true; window.removeEventListener("focus", load) }
  }, [appMode, personalProject?.path, refreshTick, state.result])
  useEffect(() => {
    if (appMode !== "personal" && profile) setProfile(undefined)
  }, [appMode, profile])
  const avatarClip: AvatarClip = appMode !== "personal" ? "idle"
    : state.permissions.length || state.elicitations.length ? "still"
    : !state.busy ? "idle"
    : state.turns.some((turn) => turn.role === "assistant" && turn.blocks.some((block) => block.kind === "tool" && block.status === "running" && /^(Write|Edit|NotebookEdit)$/.test(block.name))) ? "making_something"
    : "working"
  const avatar = {
    reduceMotion: settings.appearance.motion === "reduced",
    name: personalAgentName,
    clip: avatarClip,
  }
  const rightWidth = outerRightOpen ? rightTarget : 0
  // The panel and the profile share the column and its width. On a swap the old content goes at once and the new
  // fades in, so the two never show through each other; closing fades the content as it slides.
  const columnLayer = (top: boolean) => `${top ? "noa-edge-fade-left " : ""}absolute inset-y-0 right-0 h-full ${top && outerRightOpen
    ? moving ? "" : `transition-opacity ${columnSwap ? "duration-200 ease-out" : "duration-500 ease-in-out"}`
    : `invisible opacity-0 ${moving || outerRightOpen ? "" : "transition-[opacity,visibility] duration-500 ease-in-out"}`}`
  // When split view is active, the primary pane owns its own inline right sidebar sized within column 0.
  const [primaryInlineRightMounted, setPrimaryInlineRightMounted] = useState(() => splitActive && rightOpen)
  if (splitActive && rightOpen && !primaryInlineRightMounted) setPrimaryInlineRightMounted(true)
  if (!splitActive && primaryInlineRightMounted) setPrimaryInlineRightMounted(false)
  const primaryRightMetrics = paneRightWidth(primaryPaneWidth, primarySideRatio)
  const primaryInlineRightWidth = splitActive && rightOpen && primaryPaneWidth > 0 ? primaryRightMetrics.width : 0
  // The overview docks as a column while the chat area is wide enough;
  // otherwise it floats over the chat as a popover.
  // Measure the chat column itself: window-size state lags a live resize and the sidebar animates, so a
  // computed width can dock the overview while the real column is too narrow to hold it.
  const chatColumnRef = useRef<HTMLDivElement>(null)
  const terminalOpenRef = useRef(terminalOpen)
  terminalOpenRef.current = terminalOpen
  // Only the docking threshold is kept, so a live resize that stays on one side of it does not re-render the app.
  const [measuredChatWide, setMeasuredChatWide] = useState<boolean>()
  const [chatHeight, setChatHeight] = useState(window.innerHeight)
  // Sync chatHeight once when the terminal opens after being closed during resizes.
  useEffect(() => {
    if (terminalOpen && chatColumnRef.current) setChatHeight(chatColumnRef.current.offsetHeight)
  }, [terminalOpen])
  // While a side panel slides or the window resizes, wait for it to settle instead of flipping mid-motion.
  useEffect(() => {
    if (dockMotion) return
    const el = chatColumnRef.current
    if (!el) return
    // The overview docks beside the main task, so in split view it measures that pane rather than the whole column.
    const cell = primaryCellRef.current
    let raf = 0
    let deferred = false
    const measure = () => {
      raf = 0
      setMeasuredChatWide((cell ?? el).offsetWidth >= 611)
      if (terminalOpenRef.current) setChatHeight(el.offsetHeight)
    }
    const schedule = () => {
      if (isWindowResizing()) { deferred = true; return }
      if (!raf) raf = requestAnimationFrame(measure)
    }
    measure()
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    if (cell) observer.observe(cell)
    const unsubSettle = onWindowResizeSettled(() => {
      if (!deferred) return
      deferred = false
      if (!raf) raf = requestAnimationFrame(measure)
    })
    return () => { cancelAnimationFrame(raf); unsubSettle(); observer.disconnect() }
  }, [dockMotion])
  // The right panel opening does not undock it by itself: the docked column rides the chat edge while the panel slides
  // and turns into the popover in place only if the settled chat column is too narrow.
  const overviewDocked = measuredChatWide ?? workspaceWidth - rightWidth >= 611
  const overviewDockedVisible = overviewShown && overviewDocked
  const overviewPopoverOpen = overviewPopover === session.key && !overviewDockedVisible
  const overviewVisible = overviewDockedVisible || overviewPopoverOpen
  useEffect(() => { if (overviewPopover !== null && !overviewPopoverOpen) setOverviewPopover(null) }, [overviewPopover, overviewPopoverOpen])
  // A docked column that stops fitting turns into the popover instead of vanishing, and a popover docks once the column fits.
  useEffect(() => { if (overviewShown && !overviewDocked) { setOverviewShown(false); setOverviewPopover(session.key) } }, [overviewShown, overviewDocked, session.key])
  useEffect(() => { if (overviewPopoverOpen && overviewDocked) { setOverviewPopover(null); setOverviewShown(true) } }, [overviewPopoverOpen, overviewDocked])
  const toggleOverview = () => {
    if (overviewVisible) {
      setOverviewPopover(null)
      if (overviewDockedVisible) setOverviewShown(false)
      return
    }
    if (overviewDocked) setOverviewShown(true)
    else setOverviewPopover(session.key)
  }
  const overviewDockInset = overviewDockedVisible ? OVERVIEW_DOCK_INSET : 0
  const openOverview = () => { if (!overviewVisible) toggleOverview() }
  // The composer remounts per session key, so a send that triggered the reconnect is handed to the next mount by key.
  const [sendOnConnectKey, setSendOnConnectKey] = useState<number>()
  const reconnect = (thenSend: boolean) => {
    setSendOnConnectKey(thenSend ? session.key + 1 : undefined)
    setSession((s) => ({ ...s, resume: activeId, key: s.key + 1, keepPanel: true }))
  }
  // An error the transcript already shows on a turn is not repeated above the composer.
  const looseError = state.error && !state.turns.some(turn => turn.role === "assistant" && turn.error === state.error) ? state.error : undefined
  // Without a reported error, the last line the agent logged before exiting (not a stack frame) is the likeliest cause.
  const startFailure = state.startFailed ? state.logs.findLast(line => !/^agent exited \(code |^\s+at /.test(line)) : undefined
  // A turn that Noa stopped in the middle of already shows the failure, with Retry, at the end of the transcript
  // (Personal replies render plain text errors without a Retry card, so keep the disconnect card there).
  const lastTurn = state.turns.at(-1)
  const stoppedMidTurn = appMode !== "personal" && lastTurn?.role === "assistant" && lastTurn.error?.startsWith(AGENT_EXITED_MID_TURN) === true
  const sessionFailure = state.connection === "closed" && (state.startFailed || !stoppedMidTurn)
  // Subagents open their transcript in the right panel; background processes live in the Overview's Tasks card.
  const openTask = (id?: string) => {
    const task = id ? state.tasks.find(task => task.id === id) : undefined
    if (task && !isSubagentTask(task)) { openOverview(); return }
    setRightOpen(true)
    setRightTab("subagents")
    setFocusTask({ id, key: Date.now() })
  }

  // Column 0 stacks when a pane sits below the main task; other columns when they hold two panes.
  const splitStacked = (col: number) => isColStacked(shownSplit.panes, col)
  const sessionTitles = (task: SplitTask) => sessionsByProject[task.cwd]?.find((item) => item.id === task.id)?.title
    ?? Object.values(sessionsByProject).flat().find((item) => item.id === task.id)?.title
  // Dragging a column edge mutates CSS grid tracks directly during drag and commits to state once on release.
  function resizeColumns(event: React.PointerEvent<HTMLElement>, col: number) {
    if (event.button !== 0) return
    event.preventDefault()
    const host = paneHostRef.current
    if (!host) return
    const cols = [...host.querySelectorAll<HTMLElement>(":scope > [data-pane-col]")]
    const left = cols[col - 1]?.getBoundingClientRect()
    const right = cols[col]?.getBoundingClientRect()
    if (!left || !right) return
    const startX = event.clientX
    const weights = splitWeights.slice()
    let liveWeights = weights
    const pair = weights[col - 1]! + weights[col]!
    const span = left.width + right.width
    startSplitResizeDrag(event, host, splitDraggingRef, "true", (e) => {
      const leftWidth = Math.min(span - 240, Math.max(240, left.width + e.clientX - startX))
      const next = weights.slice()
      next[col - 1] = pair * leftWidth / span
      next[col] = pair - next[col - 1]!
      liveWeights = next
      host.style.setProperty("--noa-col-tracks", next.map((w) => `minmax(0, ${w}fr)`).join(" "))
    }, () => {
      setSplit((layout) => ({ ...layout, weights: liveWeights }))
      if (primaryPaneRef.current) setPrimaryPaneWidth(primaryPaneRef.current.offsetWidth)
    })
  }
  // Dragging the rule between stacked panes updates the CSS row variable directly and commits on release.
  function resizeRows(event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    const host = paneHostRef.current
    const column = event.currentTarget.closest<HTMLElement>("[data-pane-col]")?.getBoundingClientRect()
    if (!host || !column) return
    let liveRow = splitRow
    startSplitResizeDrag(event, host, splitDraggingRef, "row", (e) => {
      const nextRow = Math.min(ROW_SPLIT.max, Math.max(ROW_SPLIT.min, rowSplitFor((e.clientY - column.top) / column.height, column.height)))
      liveRow = nextRow
      host.style.setProperty("--noa-pane-row", String(nextRow))
      host.style.setProperty("--noa-pane-row-tracks", `minmax(0, ${nextRow * 100}%) minmax(0, 1fr)`)
    }, () => {
      setSplit((layout) => ({ ...layout, rowSplit: liveRow }))
    })
  }
  // Dragging the intersection between a column divider and a row divider updates both CSS variables directly.
  function resizeCorner(event: React.PointerEvent<HTMLElement>, col: number) {
    if (event.button !== 0) return
    event.preventDefault()
    const host = paneHostRef.current
    if (!host) return
    const cols = [...host.querySelectorAll<HTMLElement>(":scope > [data-pane-col]")]
    const left = cols[col]?.getBoundingClientRect()
    const right = cols[col + 1]?.getBoundingClientRect()
    if (!left || !right) return
    const startX = event.clientX
    const weights = splitWeights.slice()
    let liveWeights = weights
    let liveRow = splitRow
    const pair = weights[col]! + weights[col + 1]!
    const span = left.width + right.width
    startSplitResizeDrag(event, host, splitDraggingRef, "corner", (e) => {
      const leftWidth = Math.min(span - 240, Math.max(240, left.width + e.clientX - startX))
      const next = weights.slice()
      next[col] = pair * leftWidth / span
      next[col + 1] = pair - next[col]!
      liveWeights = next
      const nextRow = Math.min(ROW_SPLIT.max, Math.max(ROW_SPLIT.min, rowSplitFor((e.clientY - left.top) / left.height, left.height)))
      liveRow = nextRow
      host.style.setProperty("--noa-col-tracks", next.map((w) => `minmax(0, ${w}fr)`).join(" "))
      host.style.setProperty("--noa-pane-row", String(nextRow))
      host.style.setProperty("--noa-pane-row-tracks", `minmax(0, ${nextRow * 100}%) minmax(0, 1fr)`)
    }, () => {
      setSplit((layout) => ({ ...layout, weights: liveWeights, rowSplit: liveRow }))
      if (primaryPaneRef.current) setPrimaryPaneWidth(primaryPaneRef.current.offsetWidth)
    })
  }

  const footerRef = useRef<HTMLDivElement>(null)
  // The usage card opens over the new-task composer, which steps aside until the card is closed.
  const [statsOpen, setStatsOpen] = useState(false)
  useEffect(() => setStatsOpen(false), [session.cwd, isNewTask, appMode])
  // New-task menus open downwards, so each is capped at the room left below its own top edge.
  useEffect(() => {
    const footer = footerRef.current
    if (!footer || !isNewTask || appMode !== "coding") return
    const fit = () => {
      for (const menu of footer.querySelectorAll<HTMLElement>(".noa-floating-panel, .noa-approval-menu")) {
        // offsetTop ignores the opening animation's scale.
        const top = (menu.offsetParent?.getBoundingClientRect().top ?? 0) + menu.offsetTop
        menu.style.maxHeight = `${Math.max(96, window.innerHeight - top - 8)}px`
      }
    }
    const observer = new MutationObserver(fit)
    observer.observe(footer, { childList: true, subtree: true })
    window.addEventListener("resize", fit)
    return () => { observer.disconnect(); window.removeEventListener("resize", fit) }
  }, [isNewTask, appMode, session.cwd])
  const changeStatsOpen = (open: boolean) => {
    setStatsOpen(open)
    if (!open) requestAnimationFrame(() => footerRef.current?.querySelector<HTMLTextAreaElement>("textarea.noa-composer-editor-text")?.focus({ preventScroll: true }))
  }
  const footerHeight = useElementHeight(footerRef)

  // Warm the history cache for the top recent sessions in the active project during idle time so switching is instant.
  useEffect(() => {
    const list = sessionsByProject[session.cwd]
    if (!list?.length) return
    const candidates = list.filter((item) => item.id !== activeId).slice(0, 6)
    if (!candidates.length) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let index = 0
    const pump = () => {
      if (cancelled || index >= candidates.length) return
      const item = candidates[index++]!
      prefetchSessionHistory(item.cwd ?? session.cwd, item.id)
      timer = setTimeout(pump, 60)
    }
    timer = setTimeout(pump, 150)
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer) }
  }, [sessionsByProject, session.cwd, activeId])

  // Stable Sidebar callbacks, so the memoized Sidebar skips renders while streamed output updates the workspace.
  const sidebarActive = useMemo(() => ({ cwd: session.cwd, id: customizeOpen ? undefined : activeId }), [session.cwd, customizeOpen, activeId])
  const sidebarNewSession = useEvent((dir?: string) => { setPage(undefined); newSession(dir) })
  const sidebarSelect = useEvent((dir: string, id: string) => { setPage(undefined); showTask(dir, id) })
  const sidebarOpenInSplit = useEvent((dir: string, id: string) => { setPage(undefined); openInSplit(dir, id) })
  const sidebarSplitMenuFor = useEvent(splitMenuFor)
  const sidebarAddProject = useEvent(() => { setEditingProject(undefined); setAddingProject(true) })
  const sidebarEditProject = useEvent((project: ProjectInfo) => { setAddingProject(false); setEditingProject(project) })
  const sidebarRemoveProject = useEvent(removeProjectPath)
  const sidebarRevealProject = useEvent((path: string) => revealProject(path).catch((error: Error) =>
    confirm({ title: "Could not reveal the project", description: error.message, confirmLabel: "OK", cancelLabel: "Close" })))
  const sidebarOpenCoordinator = useEvent((path: string) => { setPage(undefined); openCoordinator(path).then((id) => selectSession(path, id), (error) => confirm({ title: "Could not open the coordinator", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" })) })
  const sidebarOpenBriefings = useEvent(() => {
    if (!personalProject) return
    setPage("briefings")
    refreshPersonalUpdates()
  })
  const trayNewPersonalChat = useEvent(() => {
    if (personalProject) sidebarNewSession(personalProject.path)
  })
  const sidebarDeleteSession = useEvent(removeSession)
  const sidebarRenameSession = useEvent(renameTask)
  const sidebarForkSession = useEvent((dir: string, id: string) => { setPage(undefined); forkTask(dir, id) })
  const sidebarOpenSessionIn = useEvent((dir: string, target: string) => openPath(dir, "", target).catch((error) => confirm({ title: "Could not open the task folder", description: (error as Error).message, confirmLabel: "OK", cancelLabel: "Close" })))
  const sidebarSearch = useEvent(() => setSearchOpen(true))
  const sidebarSettings = useEvent(() => setSettingsOpen(true))
  const sidebarCustomize = useEvent(() => setPage("customize"))
  const sidebarSchedule = useEvent(() => setPage("schedule"))
  const sidebarLibrary = useEvent(() => setPage("library"))
  const selectPaneSession = useEvent((cwd: string, id: string) => showTask(cwd, id))
  const renamePaneSession = useEvent(renameTask)
  const closePaneSession = useEvent((cwd: string, id: string) => { setSplit((layout) => removePane(layout, { cwd, id })) })
  const gripPaneDrag = useEvent((event: React.PointerEvent<HTMLElement>, cwd: string, id: string) => {
    const paneIndex = shownSplit.panes.findIndex((pane) => sameTask(pane, { cwd, id })) + 1
    startPaneDrag(event, paneIndex, sessionTitles({ cwd, id }) ?? "Task")
  })

  return (
    <div
      data-sidebar-dock-motion={dockMotion ? "true" : undefined}
      data-sidebar-expanded={sidebarOpen ? "true" : undefined}
      data-customize-open={customizeOpen || undefined}
      className="noa-app-shell h-screen w-screen flex flex-col isolate bg-[var(--bg-sidebar,#FBFBF9)] text-[var(--text-primary,#2D2D2B)] font-ui overflow-hidden relative selection:bg-[color-mix(in_srgb,var(--text-primary)_14%,transparent)]"
      style={
        {
          "--noa-sidebar-material-width": `${sidebarWidth}px`,
        } as React.CSSProperties
      }
    >
      <ThemeInjector settings={settings} />
      {/* A square window has no traffic lights; noa.css shows this title bar with its own boxes instead. It goes last
          in <body>: the shell applies app regions in document order, so a later drag band would swallow its clicks. */}
      {window.noaDesktop?.appearance?.windowControl && createPortal(
        <div className="noa-window-boxes">
          <button type="button" aria-label="Close window" onClick={() => void window.noaDesktop?.appearance?.windowControl?.("close")} />
          <span>Noa</span>
          <button type="button" aria-label="Zoom window" onClick={() => void window.noaDesktop?.appearance?.windowControl?.("zoom")} />
        </div>,
        document.body,
      )}

      {/* The sidebar runs the full height behind the titlebar, as in Noa; the TopBar paints only beside it. */}
      <div
        data-sidebar-container
        data-sidebar-column-surface="true"
        data-sidebar-expanded={sidebarOpen ? "true" : undefined}
        inert={!sidebarOpen ? true : undefined}
        className={`absolute inset-y-0 left-0 z-10 overflow-hidden bg-[var(--bg-sidebar,#FBFBF9)] ${moving ? "" : "transition-[width] duration-500 ease-in-out"}`}
        style={{ width: sidebarWidth, contain: "strict" }}
      >
        <div
          className="h-full transition-opacity duration-500 ease-in-out"
          style={{ width: sidebarTarget, opacity: sidebarOpen ? 1 : 0, willChange: dockMotion ? "opacity" : undefined }}
        >
          <HoldWhileResizing held={moving || dockMotion}>
            <Sidebar
              appMode={appMode}
              projects={projects}
              sessions={sessionsByProject}
              loadedProjects={loadedProjects}
              active={sidebarActive}
              onNewSession={sidebarNewSession}
              onSelect={sidebarSelect}
              openTasks={openTaskKeys}
              onTaskDrag={onTaskDrag}
              onOpenInSplit={sidebarOpenInSplit}
              splitMenuFor={sidebarSplitMenuFor}
              onAddProject={sidebarAddProject}
              onEditProject={sidebarEditProject}
              onRemoveProject={sidebarRemoveProject}
              onRevealProject={sidebarRevealProject}
              onOpenCoordinator={sidebarOpenCoordinator}
              briefingsOpen={briefingsOpen}
              personalUnreadCount={personalUnreadCount}
              onOpenBriefings={personalProject ? sidebarOpenBriefings : undefined}
              onDeleteSession={sidebarDeleteSession}
              onRenameSession={sidebarRenameSession}
              onForkSession={sidebarForkSession}
              onOpenSessionIn={sidebarOpenSessionIn}
              onSearch={sidebarSearch}
              onSettings={sidebarSettings}
              onCustomize={sidebarCustomize}
              customizeOpen={page === "customize"}
              onSchedule={sidebarSchedule}
              scheduleOpen={page === "schedule"}
              onLibrary={sidebarLibrary}
              libraryOpen={page === "library"}
            />
          </HoldWhileResizing>
        </div>
      </div>
      {/* The content surface rides over the sidebar floor, so its left edge is a rounded card edge instead of a
          straight hairline; the sidebar colour shows through the corner notches. Behind the in-flow columns. */}
      <div
        aria-hidden="true"
        data-content-surface
        data-flush={sidebarOpen ? undefined : true}
        className={`noa-content-surface ${moving ? "" : "transition-[left,border-radius,border-left-color] duration-500 ease-in-out"}`}
        style={{ left: sidebarWidth }}
      />
      {outerRightOpen && !customizeOpen && resizableRight && (
        <ResizeHandle
          label="Resize right panel"
          grow={-1}
          width={rightWidth}
          defaultWidth={rightPanelDefaultWidth(workspaceWidth)}
          onResize={(width) => rightPanel.set(Math.min(width, rightMax))}
          onDraggingChange={setResizing}
          style={{ top: 44, right: rightWidth - 4, zIndex: 40 }}
        />
      )}
      {sidebarOpen && (
        <ResizeHandle
          label="Resize sidebar"
          grow={1}
          width={sidebarWidth}
          defaultWidth={SIDEBAR_DEFAULT_WIDTH}
          onResize={sidebar.set}
          onDraggingChange={setResizing}
          style={{ left: sidebarWidth - 4 }}
        />
      )}
      {/* The right column runs the full height too, so its cards start at the top edge. In split view each pane renders its own right panel instead. */}
      <div
        data-right-panel-container
        data-flush={outerRightOpen ? undefined : true}
        inert={!outerRightOpen || customizeOpen ? true : undefined}
        className={`noa-right-surface absolute inset-y-0 right-0 z-30 overflow-hidden bg-[var(--surface-page,#F9F9F7)] ${splitActive && !columnProfile ? "hidden" : customizeOpen ? "invisible pointer-events-none" : ""} ${animate}`}
        // No-drag and above the titlebar, so the tab row can sit level with the panel toggle.
        style={
          {
            width: rightWidth,
            "--noa-edge-fade": outerRightOpen ? "0px" : "28px",
            WebkitAppRegion: "no-drag",
          } as React.CSSProperties
        }
      >
        {!splitActive && (
          <div className={columnLayer(!columnProfile)} style={{ width: rightTarget }}>
            <HoldWhileResizing held={moving || customizeOpen || settingsOpen}>
              <RightPanel
                shortcuts={settings.shortcuts}
                state={state}
                onStopTask={stopTask}
                cwd={session.cwd}
                isPersonal={projects.some((project) => project.kind === "personal" && project.path === session.cwd)}
                open={outerRightOpen && !columnProfile}
                tabs={rightTabs}
                onTabs={setRightTabs}
                onEmpty={() => setRightOpen(false)}
                onReopened={() => setRightOpen(true)}
                tab={rightTab}
                onTab={setRightTab}
                terminalFocusKey={rightTerminalFocus}
                onBottomTerminal={showBottomTerminal}
                onReference={(path) => setReference({ path, key: Date.now() })}
                onWorkspaceChange={() => setRefreshTick((n) => n + 1)}
                workspaceRefreshKey={refreshTick}
                focusFile={focusFile}
                focusTask={focusTask}
                turnDiff={turnDiff}
                sessions={sessionsByProject[worktreeOf ?? session.cwd] ?? []}
                activeSessionId={activeId}
                sideChat={sideChatProps}
                onRemindThread={coordinatorId ? remindThread : undefined}
                onResolveThread={coordinatorId ? resolveThread : undefined}
                onSelectSession={(id) => inCoordinator ? openThread(id) : selectSession(sessionsByProject[worktreeOf ?? session.cwd]?.find((s) => s.id === id)?.cwd ?? worktreeOf ?? session.cwd, id)}
                thread={paneThread}
                onOpenThreadFull={() => paneThread && selectSession(paneThread.cwd, paneThread.id)}
                onCloseThread={() => setThreadPaneId(undefined)}
              />
            </HoldWhileResizing>
          </div>
        )}
        {appMode === "personal" && personalProject && (
          <div className={columnLayer(columnProfile)} style={{ width: rightTarget }}>
            {/* Kept mounted in Personal Agent mode, so it opens with its avatar already loaded and where it was left. */}
            <AgentProfile
              cwd={personalProject.path}
              projects={projects}
              open={profileOpen}
              covered={customizeOpen}
              refreshKey={refreshTick}
              avatar={<AgentAvatar {...avatar} visible={profileOpen && !customizeOpen && !settingsOpen} />}
              agentName={personalAgentName}
              onClose={() => setProfile(undefined)}
              onEditAvatar={() => { setSettingsPage("personal"); setSettingsOpen(true) }}
              onOpenSchedule={sidebarSchedule}
              connectorRuntime={{
                ready: state.connection === "ready",
                busy: state.busy || state.queue.length > 0 || state.permissions.length > 0 || state.elicitations.length > 0 || state.tasks.some(task => task.status === "running"),
                pending: state.mcpPending,
                action: state.mcpAction,
                servers: state.mcpServers,
                configRevision: state.mcpConfigRevision,
                refresh: refreshMcp,
                reconnect: changeMcp,
              }}
              onIdentityNameChange={setPersonalAgentName}
              onSendToAgent={sendComposer}
            />
          </div>
        )}
      </div>

      <TopBar
        resizing={moving}
        sidebarOpen={sidebarOpen}
        sidebarWidth={sidebarWidth}
        sidebarTarget={sidebarTarget}
        rightWidth={customizeOpen ? 0 : rightWidth}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
        canBack={!!history && history.index > 0}
        canForward={!!history && history.index < history.entries.length - 1}
        onBack={() => goHistory(-1)}
        onForward={() => goHistory(1)}
        appMode={appMode}
        onAppMode={(next) => {
          if (next === appMode || !personalProject) return
          lastModeSessionRef.current[appMode] = { cwd: session.cwd, id: activeId, runtimeId: session.runtimeId }
          setPage(undefined)
          const saved = lastModeSessionRef.current[next]
          if (next === "personal") {
            const targetCwd = personalProject.path
            if (saved && saved.cwd === targetCwd && saved.id) {
              selectSession(saved.cwd, saved.id)
            } else {
              newSession(targetCwd, saved?.cwd === targetCwd ? saved.runtimeId : draftRuntime(targetCwd))
            }
          } else {
            const fallbackCwd = lastCodingProject(regularProjects)?.path ?? (!regularProjects.length && cwd !== personalProject.path ? cwd : undefined)
            if (saved && saved.cwd !== personalProject.path) {
              if (saved.id) selectSession(saved.cwd, saved.id)
              else newSession(saved.cwd, saved.runtimeId)
            } else if (fallbackCwd) {
              newSession(fallbackCwd, draftRuntime(fallbackCwd))
            } else {
              sidebarAddProject()
            }
          }
        }}
        center={briefingsOpen && !splitActive ? (
          <SessionTitle
            title="Briefings"
            actions={
              <>
                {briefingsToSummarize.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const unread = briefingsToSummarize.filter((item) => !item.read && !item.resolved)
                      summarizePersonalUpdates((unread.length > 0 ? unread : briefingsToSummarize).slice(0, 10))
                    }}
                    className="inline-flex h-7 items-center rounded-[var(--noa-highlight-radius)] px-2 text-caption text-[var(--text-tertiary)] hover:bg-[var(--noa-highlight-fill)] hover:text-[var(--text-primary)]"
                  >
                    {personalUnreadCount > 0 ? "Summarize new" : "Summarize recent"}
                  </button>
                )}
                <span ref={setBriefingsToolbarHost} className="inline-flex items-center" />
              </>
            }
          />
        ) : customizeOpen || splitActive || appMode === "personal" ? undefined : (
          <SessionTitle
            key={activeId ?? session.key}
            title={title}
            editRequest={renameRequest}
            actions={activeId && <SessionActions
              disabled={forkBlocked}
              transcriptView={transcriptView}
              defaultTranscriptView={settings.appearance.transcriptView}
              onMakeTranscriptViewDefault={makeTranscriptViewDefault}
              onTranscriptViewChange={(view) => setSessionTranscriptView(activeId, view)}
              onFork={forkSession}
              resolve={activeThread && !activeThread.status && !state.busy ? { resolved: !!activeThread.resolvedAt, onSelect: () => void resolveThread(activeThread.id, !activeThread.resolvedAt) } : undefined} />}
            onRename={
              activeId && !state.busy
                ? async (name) => {
                    expectSessionUpdate(session.cwd, activeId)
                    const updated = await renameSession(session.cwd, activeId, name)
                    setSessionsByProject((all) => ({ ...all, [session.cwd]: updated }))
                  }
                : undefined
            }
          />
        )}
      />
      {/* In single-pane mode the toggles sit at the window's top-right corner; in split view each pane owns its own controls. */}
      {!customizeOpen && !splitActive && (
        <div
          className="noa-titlebar-actions absolute right-[15px] top-[calc(8px+var(--noa-titlebar-lift,0px))] z-40"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          <div className="flex items-center gap-bind">
            {snowy && <SnowToggle />}
            {appMode === "personal" && (
              <button
                type="button"
                title="Agent profile"
                aria-label="Agent profile"
                aria-pressed={profileOpen}
                onClick={() => setProfile(profileOpen ? undefined : "open")}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--noa-highlight-radius)] text-[var(--icon-ink,#52514E)] transition-colors hover:bg-[var(--noa-highlight-fill)] hover:text-[var(--text-primary,#2D2D2B)] aria-pressed:bg-[var(--fill-active)]"
              >
                <User size={TITLEBAR_ACTION_ICON_SIZE} />
              </button>
            )}
            <button
              type="button"
              onClick={toggleOverview}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--noa-highlight-radius)] text-[var(--icon-ink,#52514E)] transition-colors hover:bg-[var(--noa-highlight-fill)] hover:text-[var(--text-primary,#2D2D2B)] aria-pressed:bg-[var(--fill-active)]"
              title="Overview"
              aria-label="Overview"
              data-overview-toggle=""
              aria-pressed={overviewVisible}
            >
              <ListDetails size={TITLEBAR_ACTION_ICON_SIZE} />
            </button>
            {panelToggle}
          </div>
        </div>
      )}

      <div className="flex-1 flex min-h-0 overflow-visible relative">
        <div
          ref={chatColumnRef}
          inert={customizeOpen ? true : undefined}
          // Always stack above the titlebar (top 44px is pointer-events-none) so entering/exiting split view never re-layers the workspace.
          className={`relative z-[21] flex min-w-0 flex-1 flex-col ${customizeOpen ? "invisible" : ""} ${moving ? "" : splitActive ? "transition-[margin-left] duration-500 ease-in-out" : "transition-[margin-left,margin-right] duration-500 ease-in-out"}`}
          style={{ marginLeft: sidebarWidth, marginRight: rightWidth }}
        >
          {/* Split view: CSS Grid pane host spanning full height including the titlebar band. */}
          <div
            ref={paneHostRef}
            data-pane-host=""
            data-split={splitActive ? "" : undefined}
            data-cmd-held={cmdHeld ? "" : undefined}
            data-pane-dragging={paneDrag ? "" : undefined}
            className="pointer-events-none relative -mt-11 grid min-h-0 flex-1"
          >
          {/* Primary pane (column 0, row 0) */}
          <div
            ref={primaryPaneRef}
            role="region"
            aria-label={title ?? "Primary pane"}
            aria-current={splitActive && focusedIndex === 0 ? "true" : undefined}
            data-pane=""
            data-pane-index={0}
            data-focused={focusedIndex === 0 ? "" : undefined}
            className="relative flex min-h-0 min-w-0"
            style={{ gridColumn: 1, gridRow: splitStacked(0) ? 1 : "1 / -1" }}
            onPointerDownCapture={() => focusPane(0)}
            onFocusCapture={() => focusPane(0)}
            onPointerDown={(event) => onPaneModifierDrag(event, 0, title ?? "Task")}
          >
          {splitActive && (
            <button
              type="button"
              aria-hidden="true"
              tabIndex={-1}
              title="Drag to move pane"
              className="noa-pane-grip pointer-events-auto"
              style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
              onPointerDown={(event) => startPaneDrag(event, 0, title ?? "Task")}
              onMouseDown={(e) => e.preventDefault()}
            />
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {splitActive ? (
            <div
              className="noa-titlebar-row pointer-events-none relative flex h-11 shrink-0 items-center gap-bind pr-2"
              style={{ paddingLeft: sidebarOpen ? 12 : TITLEBAR_CAPTION_START }}
            >
              <div className="flex min-w-0 flex-1 items-center">
                <div className="pointer-events-auto flex min-w-0 max-w-full items-center" style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}>
                  <SessionTitle
                    key={activeId ?? session.key}
                    title={title}
                    editRequest={renameRequest}
                    actions={activeId && <SessionActions
                      disabled={forkBlocked}
                      transcriptView={transcriptView}
                      defaultTranscriptView={settings.appearance.transcriptView}
                      onMakeTranscriptViewDefault={makeTranscriptViewDefault}
                      onTranscriptViewChange={appMode === "coding" ? (view) => setSessionTranscriptView(activeId, view) : undefined}
                      onFork={forkSession}
                      resolve={activeThread && !activeThread.status && !state.busy ? { resolved: !!activeThread.resolvedAt, onSelect: () => void resolveThread(activeThread.id, !activeThread.resolvedAt) } : undefined} />}
                    onRename={
                      activeId && !state.busy
                        ? async (name) => {
                            expectSessionUpdate(session.cwd, activeId)
                            const updated = await renameSession(session.cwd, activeId, name)
                            setSessionsByProject((all) => ({ ...all, [session.cwd]: updated }))
                          }
                        : undefined
                    }
                  />
                </div>
              </div>
              <div
                className="noa-pane-actions pointer-events-auto flex shrink-0 items-center gap-bind"
                style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
              >
                <button
                  type="button"
                  onClick={toggleOverview}
                  className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--noa-highlight-radius)] text-[var(--icon-ink,#52514E)] transition-colors hover:bg-[var(--noa-highlight-fill)] hover:text-[var(--text-primary,#2D2D2B)] aria-pressed:bg-[var(--fill-active)]"
                  title="Overview"
                  aria-label="Overview"
                  data-overview-toggle=""
                  aria-pressed={overviewVisible}
                >
                  <ListDetails size={TITLEBAR_ACTION_ICON_SIZE} />
                </button>
                {!rightOpen && (
                  <>
                    {panelToggle}
                    <button
                      type="button"
                      onClick={closePrimary}
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--noa-highlight-radius)] text-[var(--icon-ink,#52514E)] transition-colors hover:bg-[var(--noa-highlight-fill)] hover:text-[var(--text-primary,#2D2D2B)]"
                      title="Close pane"
                      aria-label="Close pane"
                    >
                      <X size={TITLEBAR_ACTION_ICON_SIZE} />
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div aria-hidden="true" className="h-11 shrink-0" />
          )}
          <div className="relative flex min-h-0 flex-1 flex-col" style={splitActive ? { minWidth: PANE_CHAT_OVERFLOW_MIN } : undefined}>
          {/* The conversation and its floating composer sit above the terminal panel. */}
          <div
            ref={primaryCellRef}
            data-personal-conversation={appMode === "personal" || undefined}
            className="pointer-events-auto relative flex min-h-0 flex-1 flex-col"
            onDragEnter={(event) => {
              if (event.dataTransfer.types.includes("Files")) setDraggingFiles(true)
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return
              event.preventDefault()
              event.dataTransfer.dropEffect = "copy"
            }}
            onDragLeave={(event) => {
              // Crossing between children also fires dragleave; only leaving the pane (or a cancelled drag,
              // whose relatedTarget is null) ends the overlay.
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false)
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return
              event.preventDefault()
              setDraggingFiles(false)
              const files = Array.from(event.dataTransfer.files)
              if (files.length) setDropped({ files, key: Date.now() })
            }}
            data-overview-docked={overviewDockInset ? true : undefined}
            style={{ paddingRight: overviewDockInset, "--noa-overview-dock": `${overviewDockInset}px`, "--composer-overlay": `${footerHeight}px` } as React.CSSProperties}
          >
            {snowy && <Snowfall />}
            {draggingFiles && <FileDropOverlay />}
            {hasTurns ? (
              <HoldWhileResizing held={moving || customizeOpen || settingsOpen}>
                <PersonalThreads value={threadsById}>
                <MessageList
                  key={session.key}
                  dockMotion={dockMotion}
                  threadTitles={threadTitles}
                  onOpenThread={inCoordinator ? openThread : appMode === "personal" ? openPersonalRelayedThread : undefined}
                  cwd={session.cwd}
                  sessionId={activeId}
                  historyBefore={state.historyBefore}
                  historyLoading={state.historyLoading}
                  onLoadEarlier={loadEarlier}
                  onCompactView={appMode === "personal" ? compactView : undefined}
                  onOpenFile={openFile}
                  turns={state.turns}
                  busy={state.busy || (Boolean(state.hydratedFromCache) && (sessionsByProject[session.cwd]?.some((item) => item.id === activeId && item.status === "running") ?? false))}
                  activePromptId={state.activePromptId}
                  result={state.result}
                  readingWidth={readingWidth}
                  liveDiff={state.liveDiff}
                  onTurnDiff={(diff, path) => {
                    setTurnDiff({ diff, path, key: Date.now() })
                    setRightOpen(true)
                    setRightTab("changes")
                  }}
                  onTurnDiffAction={(diff, action) => {
                    if (diff.turnIndex === undefined) return
                    setPendingDiffAction(diff.turnIndex)
                    turnDiffAction(diff.turnIndex, action)
                  }}
                  diffActionPending={pendingDiffAction}
                  onRetry={retryLast}
                  onEdit={editMessage}
                  onInlineEdit={appMode === "personal" && !state.external ? inlineEditPersonalMessage : undefined}
                  inlineEditBlocked={appMode === "personal" ? personalEditBlocked : undefined}
                  onRewind={state.external || appMode === "personal" ? undefined : startRewind}
                  rewindBlocked={rewindBlocked}
                  onUndoRewind={state.external || appMode === "personal" ? undefined : undoRewind}
                  onQuote={text => setQuote({ text, key: Date.now() })}
                  onAskAside={quote => showSideChat({ quote })}
                  onRemember={appMode === "personal" ? text => void sendComposer(`Remember this for future conversations:\n\n${text.split("\n").map(line => `> ${line}`).join("\n")}`) : undefined}
                  tasks={state.tasks}
                  onStopTask={stopTask}
                  onOpenTask={openTask}
                  personalMode={appMode === "personal"}
                  caption={activeSummary?.scheduled ? `Scheduled run · ${activeSummary.title}` : undefined}
                  transcriptView={transcriptView}
                />
                </PersonalThreads>
              </HoldWhileResizing>
            ) : resumingEmpty ? (
              <div className="flex-1" />
            ) : (
              <EmptyState
                statsOpen={statsOpen}
                onStatsOpenChange={changeStatsOpen}
                cwd={session.cwd}
                sessionKey={session.key}
                projects={projects}
                appMode={appMode}
                userName={userName}
                onQuickPrompt={(text) => setPrefill({ text, key: Date.now() })}
                briefings={personalUpdates}
                onOpenBriefing={openPersonalRelayedThread}
              />
            )}
            {/* With a conversation the composer floats over the list:
                messages scroll beneath it and a gradient fades them out above the card. */}
            <div ref={footerRef} data-covered={statsOpen || undefined} inert={statsOpen} className={!isNewTask ? "noa-conversation-footer" : appMode === "coding" ? "noa-conversation-footer-flow noa-new-task-column noa-conversation-column shrink-0 pb-2" : "noa-conversation-footer-flow shrink-0 pb-2 pt-2"}>
              <div className="noa-conversation-column noa-composer-column flex flex-col gap-related" style={{ "--noa-reading-measure": `${readingWidth}px` } as React.CSSProperties}>
                {codingModeSync.failed && <p role="alert" className="m-0 px-2 text-caption text-[var(--text-danger)]">Couldn’t confirm the transcript view with the agent. Reconnect or switch views to retry.</p>}
                {state.external && (
                  <p role="status" className="m-0 px-2 text-caption text-[var(--text-tertiary)]">
                    {state.external.status === "busy" ? "Working in a terminal" : "Open in a terminal"} (pid {state.external.pid}). Updates appear here; close it there to continue in this window.
                  </p>
                )}
                {sessionFailure && (
                  <ErrorCard
                    className="w-full"
                    headline={state.startFailed ? "Noa couldn’t start" : "Noa stopped"}
                    hint={state.startFailed ? "Try again. If it keeps happening, quit and reopen Noa." : "Try again to restart Noa and pick up where you left off."}
                    details={looseError ?? startFailure}
                    onRetry={() => reconnect(false)}
                  />
                )}
                {(state.permissions.length > 0 || state.elicitations.length > 0) && (
                  <div className="flex min-h-0 max-h-[50vh] flex-col gap-related overflow-y-auto p-px">
                    {state.permissions.map((permission) => (
                      <PermissionCard key={permission.requestId} permission={permission} onAnswer={answerPermission} draft={questionDrafts.current.get(requestDraftPrefix + permission.requestId)} onDraftChange={draft => questionDrafts.current.set(requestDraftPrefix + permission.requestId, draft)} />
                    ))}
                    {state.elicitations.map((request) => <ElicitationCard key={request.requestId} request={request} onAnswer={answerElicitation} draft={elicitationDrafts.current.get(requestDraftPrefix + request.requestId)} onDraftChange={draft => elicitationDrafts.current.set(requestDraftPrefix + request.requestId, draft)} />)}
                  </div>
                )}
                {state.queue.length > 0 && (
                  <QueuedMessages
                    messages={state.queue}
                    busy={state.busy}
                    paused={state.queuePaused}
                    editing={!!queueEditId}
                    onMove={moveQueued}
                    onRemove={removeQueued}
                    onEdit={editQueued}
                    onSteer={steerQueued}
                    onRetry={(id) => {
                      moveQueued(id, 0)
                      setQueuePaused(false)
                      runQueued()
                    }}
                    onRun={runQueued}
                    onPaused={setQueuePaused}
                  />
                )}
                {/* The new-task composer keeps its place: the notice stands in the space above it, out of the flow. */}
                {state.notice && <p role="status" className={`m-0 px-1 text-caption text-[var(--sidebar-text-muted)]${isNewTask ? " absolute bottom-full pb-2" : ""}`}>{state.notice}</p>}
                {looseError && state.connection !== "closed" && (
                  <p role="alert" className="m-0 break-words px-1 text-caption text-[#C24444]">
                    {looseError}
                  </p>
                )}
                {nextSteps.length > 0 && (
                  <div role="group" aria-label="Suggested questions" aria-hidden={!stepsVisible} inert={!stepsVisible} className={`flex flex-wrap gap-related px-1 ${stepsVisible ? "" : "invisible"}`}>
                    {nextSteps.map((step) => (
                      <button key={step.id} type="button" onClick={(event) => {
                        // A keyboard press (detail 0) is deliberate; a pointer click this soon after the row appeared is not.
                        if (event.detail && performance.now() - stepsShownAt.current < STEP_CLICK_GUARD_MS) return
                        markSteps([step], false)
                        sendComposer(step.prompt)
                      }} className="h-6 rounded-full border border-[var(--border-default)] px-2 text-caption text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]">
                        {step.label}
                      </button>
                    ))}
                    <button type="button" aria-label="Dismiss suggestions" title="Dismiss" onClick={() => markSteps(nextSteps, true)} className="flex size-6 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]">
                      <X size="xs" />
                    </button>
                  </div>
                )}
                <Composer
                  key={session.key}
                  rateLimit={visibleRateLimit}
                  onDismissRateLimit={composerEvents.onDismissRateLimit}
                  draftKey={`noa-agent.draft:${session.cwd}:${activeId ?? session.runtimeId}`}
                  reference={reference}
                  quote={quote}
                  onQuoteConsumed={composerEvents.onQuoteConsumed}
                  dropped={dropped}
                  onDroppedConsumed={composerEvents.onDroppedConsumed}
                  prefill={prefill}
                  onPrefillConsumed={composerEvents.onPrefillConsumed}
                  editDraft={composerEditDraft}
                  withdrawDraft={withdrawDraft}
                  onCancelEdit={composerEvents.onCancelEdit}
                  effort={state.effort}
                  onEffort={setEffort}
                  cwd={session.cwd}
                  projects={projects}
                  onProject={composerEvents.onProject}
                  branch={branchByProject.current.get(session.cwd)}
                  onBranchChange={composerEvents.onBranchChange}
                  worktreeOf={worktreeOf}
                  onWorktree={composerEvents.onWorktree}
                  newTask={isNewTask}
                  personalMode={appMode === "personal"}
                  contextUsage={settings.composer.showContextUsage ? state.contextUsage : undefined}
                  onAutoCompactWindow={setAutoCompactWindow}
                  sendShortcut={settings.composer.sendShortcut}
                  followUpMode={settings.composer.followUpMode}
                  showFullAccess={settings.composer.showFullAccess}
                  systemCaret={settings.composer.systemCaret}
                  mascot={appMode === "personal" || state.connection === "closed" || state.permissions.length || state.elicitations.length ? "none" : settings.composer.mascot}
                  greeting={greeting}
                  userName={userName}
                  connection={forkPending ? "connecting" : state.connection}
                  forking={forkPending}
                  readOnly={!!state.external}
                  busy={state.busy}
                  models={state.models}
                  model={state.model}
                  mode={state.permissionMode}
                  commands={state.commands}
                  terminalCommands={state.terminalCommands}
                  commandChoices={commandChoices}
                  onNotice={notify}
                  onSend={composerEvents.onSend}
                  viewSync={codingModeSync.failed ? "failed" : codingModeSync.pending ? "pending" : undefined}
                  onReconnect={composerEvents.onReconnect}
                  sendOnConnect={sendOnConnectKey === session.key}
                  onCommand={composerEvents.onCommand}
                  onInterrupt={interrupt}
                  onModel={setModel}
                  providers={appMode === "personal" ? state.providers : undefined}
                  providerPending={appMode === "personal" ? state.providerPending : undefined}
                  onProvider={appMode === "personal" ? onPersonalProvider : undefined}
                  onMode={setPermissionMode}
                />
              </div>
            </div>
            {appMode === "personal" && (
              <AgentAvatar {...avatar} visible={!profileOpen && !briefingsOpen} inset={overviewDockInset} onOpen={() => setProfile("open")} />
            )}
            <OverviewPanel
              state={state}
              cwd={session.cwd}
              open={overviewVisible}
              workspaceRefreshKey={refreshTick}
              endInset={8}
              // The popover stops above the composer card (the footer's 32px top padding is only a fade).
              bottomInset={Math.max(0, footerHeight - 32)}
              docked={overviewDockedVisible}
              onClose={() => setOverviewPopover(null)}
              onRefreshContext={refreshContext}
              onRefreshMcp={refreshMcp}
              onReference={(path) => setReference({ path, key: Date.now() })}
              onOpenChanges={() => { setRightOpen(true); setRightTab("changes") }}
              onOpenTask={openTask}
              onStopTask={stopTask}
            />
          </div>
          <div className="pointer-events-auto">
            <TerminalPanel
              cwd={session.cwd}
              open={terminalOpen}
              height={terminalHeight}
              available={chatHeight}
              styleKey={appearanceStyleKey}
              focusKey={terminalFocus}
              onHeight={setTerminalHeight}
              onHide={() => setTerminalOpen(false)}
              onDraggingChange={setResizing}
              onMovedToRight={() => { setRightOpen(true); setRightTab("terminal"); setRightTerminalFocus(n => n + 1) }}
            />
          </div>
          </div>
          </div>
          {/* Primary pane's own inline right sidebar while split view is active (kept mounted after first open). */}
          {splitActive && primaryInlineRightMounted && (
            <div
              data-pane-right-panel=""
              inert={!rightOpen ? true : undefined}
              className={`pointer-events-auto relative z-20 flex h-full min-h-0 shrink-0 flex-col border-l-[0.5px] border-[var(--divider-subtle,#E6E2DA)] bg-[var(--surface-page,#F9F9F7)] ${rightOpen ? "" : "hidden"}`}
              style={{
                width: `${(primarySideRatio * 100).toFixed(2)}%`,
                minWidth: PANE_RIGHT_MIN,
                maxWidth: `calc(100% - ${PANE_LEFT_PEEK_MIN}px)`,
                WebkitAppRegion: "no-drag",
              } as React.CSSProperties}
            >
              <ResizeHandle
                label="Resize pane right panel"
                grow={-1}
                width={primaryInlineRightWidth}
                defaultWidth={primaryRightMetrics.defaultWidth}
                onResize={(nextWidth) => {
                  if (!primaryPaneWidth) return
                  const clamped = Math.max(primaryRightMetrics.min, Math.min(primaryRightMetrics.max, nextWidth))
                  setPrimarySideRatio(clamped / primaryPaneWidth)
                }}
                onDraggingChange={setResizing}
                style={{ top: 44, left: -4, zIndex: 30 }}
              />
              <HoldWhileResizing held={moving}>
                <RightPanel
                  shortcuts={settings.shortcuts}
                  state={state}
                  onStopTask={stopTask}
                  cwd={session.cwd}
                  isPersonal={projects.some((project) => project.kind === "personal" && project.path === session.cwd)}
                  open={rightOpen}
                  tabs={rightTabs}
                  onTabs={setRightTabs}
                  onEmpty={() => setRightOpen(false)}
                  onReopened={() => setRightOpen(true)}
                  tab={rightTab}
                  onTab={setRightTab}
                  terminalFocusKey={rightTerminalFocus}
                  onBottomTerminal={showBottomTerminal}
                  onReference={(path) => setReference({ path, key: Date.now() })}
                  onWorkspaceChange={() => setRefreshTick((n) => n + 1)}
                  workspaceRefreshKey={refreshTick}
                  focusFile={focusFile}
                  focusTask={focusTask}
                  turnDiff={turnDiff}
                  sessions={sessionsByProject[worktreeOf ?? session.cwd] ?? []}
                  activeSessionId={activeId}
                  sideChat={sideChatProps}
                  onRemindThread={coordinatorId ? remindThread : undefined}
                  onResolveThread={coordinatorId ? resolveThread : undefined}
                  onSelectSession={(id) => inCoordinator ? openThread(id) : selectSession(sessionsByProject[worktreeOf ?? session.cwd]?.find((s) => s.id === id)?.cwd ?? worktreeOf ?? session.cwd, id)}
                  thread={paneThread}
                  onOpenThreadFull={() => paneThread && selectSession(paneThread.cwd, paneThread.id)}
                  onCloseThread={() => setThreadPaneId(undefined)}
                  headerActions={
                    <div
                      className="noa-pane-actions ml-1 flex shrink-0 items-center gap-bind"
                      style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                    >
                      {panelToggle}
                      <button
                        type="button"
                        onClick={closePrimary}
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[var(--noa-highlight-radius-xs)] text-[var(--icon-ink,#52514E)] transition-colors hover:bg-[var(--noa-highlight-fill)] hover:text-[var(--text-primary,#2D2D2B)]"
                        title="Close pane"
                        aria-label="Close pane"
                      >
                        <X size="sm" />
                      </button>
                    </div>
                  }
                />
              </HoldWhileResizing>
            </div>
          )}
          </div>
          {/* Secondary split panes placed directly onto the CSS Grid. */}
          {shownSplit.panes.map((pane, idx) => {
            const paneIndex = idx + 1
            const task = { cwd: pane.cwd, id: pane.id }
            const paneTitle = sessionTitles(task)
            const stacked = splitStacked(pane.pos.col)
            const isFocused = focusedIndex === paneIndex
            return (
              <div
                key={`${pane.cwd}\0${pane.id}`}
                role="region"
                aria-label={paneTitle ?? "Secondary pane"}
                aria-current={isFocused ? "true" : undefined}
                data-pane=""
                data-pane-index={paneIndex}
                data-focused={isFocused ? "" : undefined}
                className={`pointer-events-auto relative flex min-h-0 min-w-0 flex-col ${pane.pos.row === 1 ? "border-t-[0.5px] border-[var(--divider-subtle,#E6E2DA)]" : ""}`}
                style={{
                  gridColumn: pane.pos.col + 1,
                  gridRow: stacked ? pane.pos.row + 1 : "1 / -1",
                }}
                onPointerDownCapture={() => focusPane(paneIndex)}
                onFocusCapture={() => focusPane(paneIndex)}
                onPointerDown={(event) => onPaneModifierDrag(event, paneIndex, paneTitle ?? "Task")}
              >
                <SplitPane
                  cwd={pane.cwd}
                  id={pane.id}
                  title={paneTitle}
                  titlebar={pane.pos.row === 0}
                  focused={isFocused}
                  settings={settings}
                  transcriptView={sessionTranscriptViews[pane.id] ?? settings.appearance.transcriptView}
                  projects={projects}
                  // A worktree task's list lives under its project, not under the worktree path.
                  sessions={sessionsByProject[pane.cwd] ?? Object.values(sessionsByProject).find((list) => list.some((item) => item.id === pane.id)) ?? []}
                  onSelectSession={selectPaneSession}
                  onRename={renamePaneSession}
                  onClose={closePaneSession}
                  onGripPointerDown={gripPaneDrag}
                />
              </div>
            )
          })}
          {/* Column overlay tracks: dividers, vertical sashes, horizontal sashes, and corner resize handles. */}
          {Array.from({ length: splitColumns }, (_, col) => {
            const stacked = splitStacked(col)
            const hasCorner = col < splitColumns - 1 && (stacked || splitStacked(col + 1))
            return (
              <div
                key={col}
                data-pane-col=""
                className={`pointer-events-none relative min-w-0 ${col > 0 ? "border-l-[0.5px] border-[var(--divider-subtle,#E6E2DA)]" : ""}`}
                style={{ gridColumn: col + 1, gridRow: "1 / -1" }}
              >
                {col > 0 && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize split columns"
                    className="noa-pane-resize-col"
                    style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                    onPointerDown={(event) => resizeColumns(event, col)}
                    onDoubleClick={() => setSplit((layout) => ({ ...layout, weights: Array.from({ length: splitColumns }, () => 1) }))}
                  >
                    <span aria-hidden="true" className="noa-resize-indicator" />
                  </div>
                )}
                {stacked && (
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label="Resize split rows"
                    className="noa-pane-resize-row"
                    style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                    onPointerDown={(event) => resizeRows(event)}
                    onDoubleClick={() => setSplit((layout) => ({ ...layout, rowSplit: ROW_SPLIT.default }))}
                  >
                    <span aria-hidden="true" className="noa-resize-indicator" />
                  </div>
                )}
                {hasCorner && (
                  <div
                    role="separator"
                    aria-label="Resize split grid intersection"
                    className="noa-pane-resize-corner"
                    style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                    onPointerDown={(event) => resizeCorner(event, col)}
                    onDoubleClick={() =>
                      setSplit((layout) => ({
                        ...layout,
                        weights: Array.from({ length: splitColumns }, () => 1),
                        rowSplit: ROW_SPLIT.default,
                      }))
                    }
                  />
                )}
              </div>
            )
          })}
          {(splitHover ?? paneDrag?.hover) && (
            <div
              aria-hidden="true"
              className="noa-split-drop"
              style={{
                left: (splitHover ?? paneDrag?.hover)!.rect.left,
                top: (splitHover ?? paneDrag?.hover)!.rect.top,
                width: Math.max(0, (splitHover ?? paneDrag?.hover)!.rect.width - 16),
                height: Math.max(0, (splitHover ?? paneDrag?.hover)!.rect.height - 16),
              }}
            >
              <span className="noa-split-drop-label">{(splitHover ?? paneDrag?.hover)!.label}</span>
            </div>
          )}
          </div>
          {paneDrag && createPortal(
            <div
              aria-hidden="true"
              className="noa-drag-overlay pointer-events-none fixed z-[100] flex h-7 max-w-60 -translate-x-1/2 -translate-y-1/2 items-center overflow-hidden rounded-lg px-3 font-ui text-body"
              style={{ left: paneDrag.left, top: paneDrag.top }}
            >
              <span className="min-w-0 truncate">{paneDrag.label}</span>
            </div>,
            document.body,
          )}
        </div>
      </div>

      {addingProject && <AddProjectDialog onAdd={addProjectPaths} onClose={() => setAddingProject(false)} />}
      {rewindMessage && <RewindDialog message={rewindMessage} cwd={session.cwd} preview={rewindMessage.preview} initialError={rewindMessage.error} request={sessionAction} onClose={() => setRewindMessage(undefined)} onDone={mode => {
        finishRewind(mode, rewindMessage.text, rewindMessage.images)
        setRewindMessage(undefined)
      }} />}
      {searchOpen && (
        <ErrorBoundary title="Search couldn't render" resetKey={searchOpen} overlay onClose={() => setSearchOpen(false)}>
          <SearchDialog cwd={session.cwd} projects={projects} sessions={sessionsByProject} onNewSession={() => { setPage(undefined); newSession() }} onOpenFolder={() => { setEditingProject(undefined); setAddingProject(true) }} onSelectSession={(dir, id) => { setPage(undefined); selectSession(dir, id) }} onOpenFile={openFile} onClose={() => setSearchOpen(false)} newTaskShortcut={settings.shortcuts.newTask} />
        </ErrorBoundary>
      )}
      {confirmDialog}
      {editingProject && (
        <AddProjectDialog
          project={editingProject}
          onAdd={addProjectPaths}
          onClose={() => setEditingProject(undefined)}
        />
      )}
      {state.diffAction && (
        <DiffActionDialog
          action={state.diffAction.action}
          result={state.diffAction.result}
          onClose={clearDiffAction}
        />
      )}
      {customizeOpen && (
        <div
          data-customize-page
          data-settings-surface="true"
          className={`absolute -inset-y-[0.5px] right-0 z-[15] overflow-hidden border-[0.5px] border-r-0 bg-[var(--surface-page,#F9F9F7)] ${moving ? "" : "transition-[left,border-radius,border-color] duration-500 ease-in-out"}`}
          // Top and bottom borders sit just outside the window so the corner arcs keep their full width.
          style={{
            left: sidebarWidth,
            borderColor: sidebarOpen ? "var(--border-default, rgba(45,45,43,0.078))" : "transparent",
            borderRadius: sidebarOpen ? "var(--noa-surface-radius) 0 0 var(--noa-surface-radius)" : 0,
          }}
        >
          {page === "briefings" ? (
            <ErrorBoundary title="This page couldn't render" resetKey={page}>
              <BriefingsPage
                updates={personalUpdates}
                toolbarHost={briefingsToolbarHost}
                onUpdate={updatePersonalBriefings}
                readingWidth={readingWidth}
                avatar={<AgentAvatar {...avatar} clip="idle" visible={!profileOpen} onOpen={() => { setPage(undefined); setProfile("open") }} />}
                onOpenThread={openPersonalRelayedThread}
                onFollowUp={followUpPersonalUpdate}
                onChoose={choosePersonalUpdate}
                onNewChat={() => { if (personalProject) { setPage(undefined); newSession(personalProject.path) } }}
              />
            </ErrorBoundary>
          ) : (
          <div className="h-full overflow-y-auto pt-11 [scrollbar-gutter:stable_both-edges]">
            <div className="mx-auto flex max-w-[960px] flex-col gap-group px-8 pb-12 pt-8">
              <ErrorBoundary title="This page couldn't render" resetKey={page}>
                {page === "library" ? (
                  <LibraryPage
                    key={appMode}
                    mode={appMode}
                    projects={projects}
                    sessions={sessionsByProject}
                    onOpenChat={sidebarSelect}
                  />
                ) : page === "schedule" ? (
                  <SchedulePage projects={projects} activeCwd={session.cwd} onOpenTask={(dir, id) => { setPage(undefined); selectSession(dir, id) }} />
                ) : (
                  <CustomizePage
                    skills={state.commands.filter((command) => command.type === "prompt")}
                    mcpServers={state.mcpServers}
                    mcpAction={state.mcpAction}
                    mcpLocked={state.connection !== "ready" || state.busy || !!state.mcpPending}
                    onChangeMcp={changeMcp}
                    onReloadCommands={() => reloadCommands(true)}
                    onOpenMcp={() => { setPage(undefined); setSettingsPage("mcp"); setSettingsOpen(true) }}
                    onTrySkill={(name) => { setPage(undefined); setPrefill({ text: `/${name} `, key: Date.now() }) }}
                  />
                )}
              </ErrorBoundary>
            </div>
          </div>
          )}
        </div>
      )}
      {settingsOpen && (
        <ErrorBoundary title="Settings couldn't render" resetKey={settingsOpen} overlay onClose={() => { setSettingsOpen(false); setSettingsSignIn(false); setSettingsPage(undefined) }}>
          <SettingsDialog
          navWidth={sidebarTarget}
          navResizeHandle={
            <ResizeHandle
              label="Resize sidebar"
              grow={1}
              width={sidebarTarget}
              defaultWidth={SIDEBAR_DEFAULT_WIDTH}
              onResize={sidebar.set}
              onDraggingChange={setResizing}
              style={{ left: sidebarTarget - 4 }}
            />
          }
          settings={settings}
          agent={state}
          request={request}
          onReconnect={async () => {
            const response = await fetch(`/api/restart${query(session.cwd)}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ runtimeId: session.runtimeId, sessionId: activeId }),
            })
            if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? "Could not reconnect this chat.")
            setSession(current => ({ ...current, resume: activeId, runtimeId: crypto.randomUUID(), key: current.key + 1, keepPanel: true }))
          }}
          onRefreshSettings={refreshSettings}
          onRefreshMcp={refreshMcp}
          onChangeMcp={changeMcp}
          onModel={setModel}
          onProvider={appMode === "personal" ? onPersonalProvider : setProvider}
          onSaveProvider={saveProvider}
          onFetchProviderModels={fetchProviderModels}
          onDeleteProvider={deleteProvider}
          onEffort={setEffort}
          onOutputStyle={setOutputStyle}
          onMode={setPermissionMode}
          onChange={setSettings}
          onClose={() => { setSettingsOpen(false); setSettingsSignIn(false); setSettingsPage(undefined) }}
          signIn={settingsSignIn}
          personalMode={appMode === "personal"}
          initialPage={settingsPage ?? (appMode === "personal" ? "personal" : undefined)}
          account={state.account}
          auth={state.auth}
          onStartAuthentication={startAuthentication}
          onSubmitAuthenticationCode={submitAuthenticationCode}
          onCloseAuthentication={() => {
            const completed = state.auth?.status === "complete"
            closeAuthentication()
            if (completed && settingsSignIn) {
              setSettingsOpen(false)
              setSettingsSignIn(false)
            }
          }}
        />
        </ErrorBoundary>
      )}
    </div>
  )
}
