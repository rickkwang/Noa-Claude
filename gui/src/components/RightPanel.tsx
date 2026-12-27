import { defaultShortcuts, formatBinding, type ShortcutBindings } from "../lib/shortcuts"
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { isSubagentTask, type AgentState } from "../agent/reducer"
import type { TurnDiff } from "../agent/protocol"
import { Folder, MessageCircle, MoreHorizontal, PaneBrowser, PaneChanges, PaneSideChat, PaneSubagents, PaneTerminal, PaneThreads, PanelBottom } from "../lib/icons"
import { browserVersion, closeBrowser, dismissWebUrl, localWebUrls, openBrowser, projectBrowser, selectBrowser, subscribeBrowser } from "../lib/browserTabs"
import { BrowserPanel } from "./BrowserPanel"
import { closeTerminal, moveTerminal, openTerminal, selectTerminal, snapshotTerminals, subscribeTerminals, terminalsVersion, terminalTabs } from "../lib/terminalSessions"
import { query } from "../api"
import { SPLIT_MIN_WIDTH, useDiffPref } from "../lib/diffPrefs"
import { PopupMenu, anchorBelow, type PopupMenuAnchor } from "./PopupMenu"
import { TurnReview } from "./TurnReview"
import { WorkspaceFiles } from "./WorkspaceFiles"
import { SubagentsPanel } from "./SubagentsPanel"
import { ThreadsPanel } from "./ThreadsPanel"
import type { ProjectInfo, SessionSummary } from "../api"
import { NewTabPage, ShortcutKeys, type NewTabTool } from "./NewTabPage"
import { PanelTabStrip, StateDot, pressingState } from "./PanelTabStrip"
import { TerminalView } from "./TerminalView"
import { SideChat } from "./SideChat"
import { ThreadPane } from "./ThreadPane"
import { SIDE_CHAT_TITLE, closeSideChat, dismissReopenError, markSideChatSeen, moveSideChatToTask, openSideChat, renameSideChat, reopenSideChat, selectSideChat, sideChatState, sideChats, sideChatsVersion, subscribeSideChats, type SideChatHost } from "../lib/sideChats"
import type { AppSettings } from "../types"
import { type PanelTab, type RightTab } from "../lib/panePrefs"

// The panel sits in a no-drag column; its tab row drags the window again, except on the tabs themselves.
const dragRegion = { WebkitAppRegion: "drag" } as CSSProperties
const noDragRegion = { WebkitAppRegion: "no-drag" } as CSSProperties

const SOURCES = { turn: "Last turn", all: "Uncommitted", unstaged: "Unstaged", staged: "Staged", branch: "Branch comparison", commit: "Committed" } as const

const TOOLS = {
  files: { title: "Files", icon: Folder },
  changes: { title: "Changes", icon: PaneChanges },
  subagents: { title: "Subagents", icon: PaneSubagents },
  threads: { title: "Threads", icon: PaneThreads },
  thread: { title: "Thread", icon: MessageCircle },
} as const
const TERMINAL_KEY = "terminal:"
const BROWSER_KEY = "browser:"
const SIDE_CHAT_KEY = "sidechat:"
// A hidden pane keeps its state but skips rendering until it is shown again.
const Pane = memo(({ children }: { hidden: boolean; children: ReactNode }) => children, (previous, next) => previous.hidden && next.hidden)

interface RightPanelProps {
  shortcuts?: ShortcutBindings
  state: AgentState
  onStopTask: (id: string) => void
  cwd: string
  // Personal workspace omits Git Changes from the strip and New tab menu.
  isPersonal?: boolean
  // Whether the panel is shown; a hidden panel keeps its panes but does not attach a terminal.
  open?: boolean
  tabs: PanelTab[]
  onTabs: (tabs: PanelTab[]) => void
  // The last tab was closed.
  onEmpty?: () => void
  // A closed tab came back, so the panel must be shown again.
  onReopened?: () => void
  tab: RightTab
  onTab: (tab: RightTab) => void
  terminalFocusKey?: number
  // A terminal moved to the bottom panel, or the New tab page asked for it.
  onBottomTerminal?: () => void
  onReference: (path: string) => void
  onWorkspaceChange?: () => void
  workspaceRefreshKey: number
  focusFile?: { path: string; at: number; line?: number; endLine?: number }
  turnDiff?: { diff: TurnDiff; path?: string; key: number }
  focusTask?: { id?: string; key: number }
  sessions: SessionSummary[]
  activeSessionId?: string
  onSelectSession: (id: string) => void
  onRemindThread?: (id: string, at: number | null) => void
  onResolveThread?: (id: string, resolved: boolean) => void
  // The session its side chats belong to, and where they put text for its composer.
  sideChat: { host: SideChatHost; settings: AppSettings; projects: ProjectInfo[]; onAddToPrompt: (text: string) => void }
  // A thread opened beside the project chat; closing its tab closes it.
  thread?: { id: string; cwd: string; title: string }
  onOpenThreadFull?: () => void
  onCloseThread?: () => void
  // Controls rendered at the trailing end of the tab strip (used in split panes).
  headerActions?: ReactNode
  // Uses a compact 36px tab strip when hosted inside a lower-row split pane.
  compactHeader?: boolean
}

function safeUrlHost(raw: string): string {
  try { return new URL(raw).host || raw } catch { return raw }
}

const turnWebUrlsCache = new WeakMap<object, string[]>()

function extractTurnWebUrls(turn: { role: string; streaming?: boolean; blocks?: { kind: string; text?: string }[] }): string[] {
  if (turn.role !== "assistant" || turn.streaming || !turn.blocks) return []
  const cached = turnWebUrlsCache.get(turn)
  if (cached) return cached
  const texts: string[] = []
  for (const block of turn.blocks) {
    if (block.kind === "text" && block.text) texts.push(block.text)
  }
  const urls = texts.length ? localWebUrls(texts.join("\n")) : []
  turnWebUrlsCache.set(turn, urls)
  return urls
}

/** On the button that opens the panel: a side chat in the closed panel wants the user's attention. */
export function SideChatsDot({ host }: { host: SideChatHost }) {
  useSyncExternalStore(subscribeSideChats, sideChatsVersion, sideChatsVersion)
  const state = pressingState(sideChats(host).open.map(sideChatState))
  return state && state !== "running" ? <StateDot state={state} className="absolute end-1 top-1" /> : null
}

// Right column: one pane under a tab strip.
export const RightPanel = memo(function RightPanel({ shortcuts = defaultShortcuts, state, onStopTask, cwd, isPersonal = false, open = true, tabs, onTabs, onEmpty, onReopened, tab, onTab, terminalFocusKey, onBottomTerminal, onReference, onWorkspaceChange, workspaceRefreshKey, focusFile, turnDiff, focusTask, sessions, activeSessionId, onSelectSession, onRemindThread, onResolveThread, sideChat, thread, onOpenThreadFull, onCloseThread, headerActions, compactHeader = false }: RightPanelProps) {
  useSyncExternalStore(subscribeTerminals, terminalsVersion, terminalsVersion)
  useSyncExternalStore(subscribeBrowser, browserVersion, browserVersion)
  const browser = projectBrowser(cwd)
  const supportsBrowser = typeof window !== 'undefined' && !!window.noaDesktop?.preview
  const activeBrowser = browser.tabs.find(page => page.id === browser.active) ?? browser.tabs[0]
  const replyUrls = useMemo(() => {
    if (!open) return []
    const out: string[] = []
    for (const turn of state.turns) {
      const urls = extractTurnWebUrls(turn)
      for (const u of urls) out.push(u)
    }
    return out
  }, [open, state.turns])
  const suggested = [...new Set([...browser.suggested, ...replyUrls])].filter(url => !browser.dismissed.has(url))
  useSyncExternalStore(subscribeSideChats, sideChatsVersion, sideChatsVersion)
  const chats = sideChats(sideChat.host)
  const terminals = snapshotTerminals(cwd, "right")
  const activeTerminal = terminals.find((terminal) => terminal.id === terminalTabs(cwd, "right").active) ?? terminals[0]
  // Strip order: tools, side chats, terminals, browser pages, unless tabs were dragged into another order.
  const [order, setOrder] = useState<string[]>([])
  const visibleTabs = isPersonal
    // Personal has no Git working tree: Changes appears only to review a turn's edits.
    ? tabs.filter((item) => item === "changes" ? item === tab && !!turnDiff : item === tab || (item !== "threads" && item !== "subagents"))
    : tabs
  const naturalKeys = [...visibleTabs, ...chats.open.map((chat) => SIDE_CHAT_KEY + chat.id), ...(isPersonal ? [] : terminals.map((terminal) => TERMINAL_KEY + terminal.id)), ...browser.tabs.map(page => BROWSER_KEY + page.id)]
  const rank = (key: string) => { const index = order.indexOf(key); return index < 0 ? order.length + naturalKeys.indexOf(key) : index }
  const stripKeys = [...naturalKeys].sort((a, b) => rank(a) - rank(b))
  const activeKey = tab === "terminal" ? (activeTerminal ? TERMINAL_KEY + activeTerminal.id : undefined) : tab === "browser" ? (activeBrowser ? BROWSER_KEY + activeBrowser.id : undefined) : tab === "sidechat" ? (chats.active && SIDE_CHAT_KEY + chats.active) : tab
  const shownKey = activeKey && stripKeys.includes(activeKey) ? activeKey : stripKeys.at(-1)
  // With no tabs at all the New tab page fills the panel, as an empty state.
  const shown: RightTab = !shownKey ? "new" : shownKey.startsWith(TERMINAL_KEY) ? "terminal" : shownKey.startsWith(BROWSER_KEY) ? "browser" : shownKey.startsWith(SIDE_CHAT_KEY) ? "sidechat" : (shownKey as PanelTab)
  // A tool's pane mounts when first shown, then stays so unsaved edits survive closing its tab.
  const visited = useRef(new Set<string>())
  if (open) visited.current.add(shown === "sidechat" ? shownKey! : shown)
  const mounted = (key: string) => visited.current.has(key)
  useEffect(() => {
    if (shownKey && shownKey !== activeKey) select(shownKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, activeKey])
  // A side chat counts as seen up to when the user left it, or the app.
  const watched = open && shown === "sidechat" ? shownKey!.slice(SIDE_CHAT_KEY.length) : undefined
  useEffect(() => {
    if (!watched) return
    const seen = () => { if (document.hasFocus()) markSideChatSeen(watched) }
    const left = () => markSideChatSeen(watched)
    seen()
    window.addEventListener("focus", seen)
    window.addEventListener("blur", left)
    window.addEventListener("pagehide", seen)
    return () => {
      window.removeEventListener("focus", seen)
      window.removeEventListener("blur", left)
      window.removeEventListener("pagehide", seen)
      seen()
    }
  }, [watched])
  function select(key: string) {
    if (key.startsWith(TERMINAL_KEY)) {
      selectTerminal(cwd, key.slice(TERMINAL_KEY.length))
      onTab("terminal")
    } else if (key.startsWith(BROWSER_KEY)) {
      selectBrowser(cwd, key.slice(BROWSER_KEY.length))
      onTab("browser")
    } else if (key.startsWith(SIDE_CHAT_KEY)) {
      selectSideChat(sideChat.host, key.slice(SIDE_CHAT_KEY.length))
      onTab("sidechat")
    } else onTab(key as RightTab)
  }
  function close(key: string) {
    const index = stripKeys.indexOf(key)
    const rest = stripKeys.filter((other) => other !== key)
    if (key.startsWith(TERMINAL_KEY)) closeTerminal(cwd, key.slice(TERMINAL_KEY.length))
    else if (key.startsWith(BROWSER_KEY)) closeBrowser(cwd, key.slice(BROWSER_KEY.length))
    else if (key.startsWith(SIDE_CHAT_KEY)) {
      visited.current.delete(key)
      closeSideChat(sideChat.host, key.slice(SIDE_CHAT_KEY.length))
    } else onTabs(tabs.filter((other) => other !== key))
    if (key === "thread") onCloseThread?.()
    if (key === shownKey) {
      const next = rest[Math.min(index, rest.length - 1)]
      if (next) select(next)
      else onTab("new")
    }
    if (!rest.length) onEmpty?.()
  }
  // A tool chosen on the New tab page takes that tab's place; an open tool is focused instead of duplicated.
  function openTool(id: string) {
    if (id === "browser") { openBrowser(cwd); onTab("browser"); return }
    if (id === "terminal") {
      openTerminal(cwd, "right")
      onTab("terminal")
      return
    }
    if (id === "sidechat") {
      openSideChat(sideChat.host, { fresh: true })
      onTab("sidechat")
      return
    }
    const tool = id as PanelTab
    if (!tabs.includes(tool)) onTabs([...tabs, tool])
    onTab(tool)
  }
  // The "+" menu and the empty panel list the same tools: workspace tools first, then the conversation's side views.
  const toolGroups: NewTabTool[][] = [
    [
      ...(!isPersonal ? [{ id: "changes", ...TOOLS.changes, keys: formatBinding(shortcuts.changes) }] : []),
      ...(supportsBrowser ? [{ id: "browser", title: "Browser", icon: PaneBrowser, keys: formatBinding(shortcuts.browser) }] : []),
      { id: "files", ...TOOLS.files, keys: formatBinding(shortcuts.files) },
      ...(!isPersonal ? [{ id: "terminal", title: "Terminal", icon: PaneTerminal, keys: formatBinding(shortcuts.terminal) }] : []),
      ...(!isPersonal ? [{ id: "threads", ...TOOLS.threads }] : []),
    ],
    ...(!isPersonal ? [[{ id: "sidechat", title: "New side chat", icon: PaneSideChat, keys: formatBinding(shortcuts.sideChat) }, { id: "subagents", ...TOOLS.subagents }]] : []),
  ]
  const [newMenu, setNewMenu] = useState<{ anchor: PopupMenuAnchor; trigger: Element }>()
  const [renaming, setRenaming] = useState<string>()
  const [tabMenu, setTabMenu] = useState<{ key: string; anchor: PopupMenuAnchor }>()
  const [selectedTask, setSelectedTask] = useState<string>()
  useEffect(() => { setSelectedTask(focusTask?.id) }, [focusTask, state.sessionId])
  const subagents = state.tasks.filter(isSubagentTask)
  const [fileChange, setFileChange] = useState<{ cwd: string; path: string; at: number; scope: "all" }>()
  // One review source: the last turn's patch or a slice of the working tree.
  const [source, setSource] = useState<"turn" | "all" | "unstaged" | "staged" | "branch" | "commit">("all")
  useEffect(() => {
    setSource(turnDiff ? "turn" : "all")
  }, [turnDiff?.key, turnDiff === undefined])
  const changeMode = source === "turn" && turnDiff ? "turn" : "working"
  // Branch comparison and commit review are read-only sources picked from a second selector.
  const [refs, setRefs] = useState<{ cwd: string; branches: { name: string; current: boolean }[]; commits: { sha: string; short: string; subject: string; date: string }[]; error?: string }>()
  const [branchTarget, setBranchTarget] = useState<string>()
  const [commitSha, setCommitSha] = useState<string>()
  useEffect(() => {
    if (source !== "branch" && source !== "commit") return
    const controller = new AbortController()
    const get = async <T,>(route: string) => {
      const response = await fetch(`/api/${route}${query(cwd)}`, { signal: controller.signal })
      const value = await response.json()
      if (!response.ok) throw new Error(value.error ?? "Could not load Git history")
      return value as T
    }
    Promise.all([get<{ isGit: boolean; current?: string | null; defaultBranch?: string | null; branches?: string[] }>("branches"), get<{ commits: NonNullable<typeof refs>["commits"] }>("commits")])
      .then(([branchInfo, history]) => {
        const names = branchInfo.branches ?? []
        setRefs({ cwd, branches: names.map((name) => ({ name, current: name === branchInfo.current })), commits: history.commits })
        setBranchTarget((chosen) => chosen && names.includes(chosen) ? chosen : names.find((name) => name !== branchInfo.current && name === branchInfo.defaultBranch) ?? names.find((name) => name !== branchInfo.current))
        setCommitSha((chosen) => chosen && history.commits.some((commit) => commit.sha === chosen) ? chosen : history.commits[0]?.sha)
      })
      .catch((error: Error) => { if (!controller.signal.aborted) setRefs({ cwd, branches: [], commits: [], error: error.message }) })
    return () => controller.abort()
  }, [source, cwd])
  const refsReady = refs?.cwd === cwd ? refs : undefined
  const [sourceMenu, setSourceMenu] = useState<{ anchor: PopupMenuAnchor; trigger: Element }>()
  const shownSource = changeMode === "turn" ? "turn" : source === "turn" ? "all" : source
  const [refMenu, setRefMenu] = useState<{ anchor: PopupMenuAnchor; trigger: Element }>()
  useEffect(() => { setRefMenu(undefined); setSourceMenu(undefined) }, [source, cwd])
  // Until a target is picked, a read-only comparison of HEAD with itself shows no differences rather than the working tree.
  const scope = source === "turn" ? "all" : source === "branch" ? `branch:${branchTarget ?? "HEAD"}` : source === "commit" ? (commitSha ? `commit:${commitSha}` : "branch:HEAD") : source
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle")
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(copyTimerRef.current), [])
  const copyApply = async (close: () => void) => {
    close()
    try {
      const response = await fetch(`/api/patch${query(cwd)}&${new URLSearchParams({ scope })}`)
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error)
      if (!value.patch) throw new Error("empty")
      await navigator.clipboard.writeText(`git apply <<'NOA_PATCH'\n${value.patch.replace(/\n?$/, "\n")}NOA_PATCH\n`)
      setCopied("done")
    } catch { setCopied("failed") }
    clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied("idle"), 2000)
  }
  const [revealFile, setRevealFile] = useState<{ path: string; at: number }>()
  const [foldAll, setFoldAll] = useState<{ collapsed: boolean; seq: number }>()
  const [fileTree, setFileTree] = useDiffPref("fileTree")
  const [wordDiff, setWordDiff] = useDiffPref("wordDiff")
  const [hideWhitespace, setHideWhitespace] = useDiffPref("hideWhitespace")
  const [sideBySide, setSideBySide] = useDiffPref("sideBySide")
  const [wordWrap, setWordWrap] = useDiffPref("wordWrap")
  const changesRef = useRef<HTMLDivElement>(null)
  const [canSplit, setCanSplit] = useState(true)
  useEffect(() => {
    const element = changesRef.current
    if (!element) return
    const observer = new ResizeObserver(() => { if (element.offsetWidth > 0) setCanSplit(element.offsetWidth >= SPLIT_MIN_WIDTH) })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[var(--surface-page,#F9F9F7)] font-ui">
      {/* Level with the window controls; the right inset clears the header buttons fixed over this corner. */}
      <PanelTabStrip
        className={compactHeader ? "h-9 pr-2" : headerActions ? "noa-titlebar-row h-11 pr-2" : "noa-titlebar-row h-11 pr-[100px]"}
        style={compactHeader ? noDragRegion : dragRegion}
        controlStyle={noDragRegion}
        trailing={headerActions}
        label="Panel tabs"
        tabs={stripKeys.map((key) => {
          if (key.startsWith(TERMINAL_KEY)) return { key, title: terminals.find((terminal) => TERMINAL_KEY + terminal.id === key)?.title ?? "Terminal", icon: PaneTerminal }
          if (key.startsWith(BROWSER_KEY)) {
            const page = browser.tabs.find(page => BROWSER_KEY + page.id === key)
            return { key, title: page?.title || (page?.url ? safeUrlHost(page.url) : "Browser"), icon: PaneBrowser }
          }
          if (key.startsWith(SIDE_CHAT_KEY)) {
            const chat = chats.open.find((chat) => SIDE_CHAT_KEY + chat.id === key)
            return { key, title: chat?.title ?? SIDE_CHAT_TITLE, icon: PaneSideChat, ...(chat && key !== `${SIDE_CHAT_KEY}${watched}` && { state: sideChatState(chat), detail: chat.waitingFor ?? chat.error ?? chat.summary, at: chat.waitingFor ? undefined : chat.error ? chat.errorAt : chat.lastReplyAt }) }
          }
          return { key, ...TOOLS[key as PanelTab], ...(key === "thread" && thread && { title: thread.title }) }
        })}
        activeKey={shownKey}
        onSelect={select}
        onClose={close}
        onContextMenu={(key, event) => { if (key.startsWith(TERMINAL_KEY) || chats.open.some((chat) => SIDE_CHAT_KEY + chat.id === key && !chat.starting)) setTabMenu({ key, anchor: { left: event.clientX, top: event.clientY, bottom: event.clientY } }) }}
        onNew={(button) => setNewMenu(newMenu ? undefined : { anchor: anchorBelow(button), trigger: button })}
        newLabel="New tab"
        editing={renaming}
        onEdited={(key, title) => {
          setRenaming(undefined)
          const name = title?.trim()
          if (name && name !== chats.open.find((chat) => SIDE_CHAT_KEY + chat.id === key)?.title) renameSideChat(sideChat.host, key.slice(SIDE_CHAT_KEY.length), name)
        }}
        onReorder={(from, to) => {
          const next = stripKeys.filter((key) => key !== from)
          next.splice(stripKeys.indexOf(to), 0, from)
          setOrder(next)
        }}
      />
      {newMenu && (
        <PopupMenu
          anchor={newMenu.anchor}
          trigger={newMenu.trigger}
          label="New tab"
          onClose={() => setNewMenu(undefined)}
          entries={[
            ...toolGroups.flatMap((group, index) => [
              ...(index > 0 ? [{ kind: "separator" as const }] : []),
              ...group.map((tool) => ({ key: tool.id, icon: tool.icon, onSelect: () => openTool(tool.id), label: tool.keys?.length ? <span className="flex w-full items-center justify-between gap-group">{tool.title}<ShortcutKeys keys={tool.keys} /></span> : tool.title })),
            ]),
            ...(chats.closed.length ? [{ key: "reopen-side-chat", label: "Reopen closed side chat", submenu: chats.closed.slice(0, 10).map((chat) => ({ key: chat.id, label: chat.title, onSelect: () => { void reopenSideChat(sideChat.host, chat); onTab("sidechat") } })) }] : []),
          ]}
        />
      )}
      {tabMenu && (
        <PopupMenu
          anchor={tabMenu.anchor}
          label={tabMenu.key.startsWith(SIDE_CHAT_KEY) ? "Side chat tab" : "Terminal tab"}
          onClose={() => setTabMenu(undefined)}
          entries={tabMenu.key.startsWith(SIDE_CHAT_KEY) ? [
            { key: "rename", label: "Rename side chat", onSelect: () => setRenaming(tabMenu.key) },
            ...(isPersonal ? [] : [{ key: "move", label: "Move to its own task", onSelect: () => {
              const id = tabMenu.key.slice(SIDE_CHAT_KEY.length)
              void moveSideChatToTask(sideChat.host, id).then((moved) => {
                if (!moved) return select(SIDE_CHAT_KEY + id)
                onWorkspaceChange?.()
                onSelectSession?.(id)
              })
            } }]),
            { key: "close", label: "Close side chat", onSelect: () => close(tabMenu.key) },
          ] : [{ key: "move-bottom", label: "Move to bottom pane", icon: PanelBottom, onSelect: () => { moveTerminal(cwd, tabMenu.key.slice(TERMINAL_KEY.length), "bottom"); onBottomTerminal?.() } }]}
        />
      )}
      {chats.closedLast && createPortal(
        <div role="status" className="noa-floating-panel fixed end-4 top-14 z-50 flex max-w-[320px] items-center gap-related rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2 text-caption text-[var(--text-secondary)]">
          <span className="min-w-0 truncate">Closed “{chats.closedLast.title}”</span>
          <button type="button" onClick={() => { void reopenSideChat(sideChat.host, chats.closedLast!); onReopened?.(); onTab("sidechat") }} className="noa-press shrink-0 rounded-md px-1 text-[var(--accent-color)] hover:bg-[var(--fill-hover)]">Undo</button>
        </div>, document.body)}
      {chats.reopenError && (
        <div role="alert" className="flex shrink-0 items-start gap-related px-3 py-2 text-caption text-[#C24444]">
          <p className="m-0 min-w-0 flex-1 break-words">{chats.reopenError}</p>
          <button type="button" onClick={() => dismissReopenError(sideChat.host)} className="noa-press shrink-0 rounded-md px-2 text-[var(--accent-color)] hover:bg-[var(--fill-hover)]">Dismiss</button>
        </div>
      )}
      {shown === "new" && (
        <NewTabPage
          groups={toolGroups}
          suggested={supportsBrowser ? suggested : []}
          onOpenUrl={url => { openBrowser(cwd, url); onTab("browser") }}
          onDismissUrl={url => dismissWebUrl(cwd, url)}
          onSelect={openTool}
        />
      )}
      {shown === "terminal" && activeTerminal && (
        <div className="flex min-h-0 flex-1 flex-col">
          <TerminalView key={activeTerminal.id} cwd={cwd} terminal={activeTerminal} visible={open} focusKey={terminalFocusKey} />
        </div>
      )}
      {activeBrowser && <div className="min-h-0 flex-1 flex-col" style={{ display: shown === "browser" ? "flex" : "none" }}>
        <BrowserPanel key={activeBrowser.id} cwd={cwd} tab={activeBrowser} visible={open && shown === "browser"} />
      </div>}
      <div id="panel-files" role="tabpanel" aria-labelledby="panel-tab-files" className="min-h-0 flex-1 flex-col overflow-hidden" style={{ display: shown === "files" ? "flex" : "none" }}>
        {mounted("files") && <Pane hidden={!open || shown !== "files"}>
          <WorkspaceFiles key={`files-${cwd}`} cwd={cwd} active={open && shown === "files"} focus={focusFile} reveal={revealFile} refreshKey={workspaceRefreshKey} onReference={onReference} onUpdated={onWorkspaceChange} onOpenChanges={(path) => { if (path) setFileChange({ cwd, path, at: Date.now(), scope: "all" }); setSource("all"); onTab("changes") }} />
        </Pane>}
      </div>
      <div ref={changesRef} id="panel-changes" role="tabpanel" aria-labelledby="panel-tab-changes" className="min-h-0 flex-1 flex-col overflow-hidden" style={{ display: shown === "changes" ? "flex" : "none" }}>
        <div className="noa-panel-toolbar noa-turn-scope">
          <button type="button" className="noa-ref-trigger is-source" aria-label="Review source" aria-haspopup="menu" aria-expanded={!!sourceMenu} onClick={(event) => setSourceMenu(sourceMenu ? undefined : { anchor: anchorBelow(event.currentTarget), trigger: event.currentTarget })}>{SOURCES[shownSource]}</button>
          {sourceMenu && (
            <PopupMenu
              anchor={sourceMenu.anchor}
              trigger={sourceMenu.trigger}
              label="Review source"
              onClose={() => setSourceMenu(undefined)}
              entries={(Object.keys(SOURCES) as (keyof typeof SOURCES)[]).filter((id) => (id === "turn" ? !!turnDiff : !isPersonal)).map((id) => ({ key: id, label: SOURCES[id], checked: id === shownSource, onSelect: () => setSource(id) }))}
            />
          )}
          {(source === "branch" || source === "commit") && (() => {
            const items = source === "branch" ? refsReady?.branches.filter((branch) => !branch.current) : refsReady?.commits
            if (!items?.length) return <span className="min-w-0 truncate text-caption text-[var(--sidebar-text-muted)]">{refsReady?.error ?? (refsReady ? (source === "branch" ? "No other branches" : "No commits yet") : "Loading…")}</span>
            const commit = refsReady?.commits.find((entry) => entry.sha === commitSha)
            const current = refsReady?.branches.find((branch) => branch.current)?.name ?? "HEAD"
            return <button type="button" className="noa-ref-trigger" aria-haspopup="menu" aria-expanded={!!refMenu} aria-label={source === "branch" ? "Compare with branch" : "Commit"} title={source === "branch" ? undefined : commit?.subject} onClick={(event) => setRefMenu(refMenu ? undefined : { anchor: anchorBelow(event.currentTarget), trigger: event.currentTarget })}>
              {source === "branch" ? `${current} → ${branchTarget ?? ""}` : commit ? `${commit.short} ${commit.subject}` : ""}
            </button>
          })()}
          {refMenu && (source === "branch" || source === "commit") && refsReady && (
            <PopupMenu
              anchor={refMenu.anchor}
              trigger={refMenu.trigger}
              label={source === "branch" ? "Review branches" : "Review commits"}
              onClose={() => setRefMenu(undefined)}
              entries={source === "branch"
                ? refsReady.branches.filter((branch) => !branch.current).map((branch) => ({ key: branch.name, label: <span className="noa-ref-option"><span className="noa-ref-subject">{branch.name}</span></span>, checked: branch.name === branchTarget, onSelect: () => setBranchTarget(branch.name) }))
                : refsReady.commits.map((commit) => ({ key: commit.sha, label: <span className="noa-ref-option"><span className="noa-ref-sha">{commit.short}</span><span className="noa-ref-subject">{commit.subject}</span><span className="noa-ref-date">{commit.date}</span></span>, checked: commit.sha === commitSha, onSelect: () => setCommitSha(commit.sha) }))}
            />
          )}
          {changeMode === "turn" && turnDiff && (
            <span className="min-w-0 truncate text-caption tabular-nums text-[var(--sidebar-text-muted)]">
              {turnDiff.diff.files.length} {turnDiff.diff.files.length === 1 ? "file" : "files"}
            </span>
          )}
          {/* Claude Code's Changes pane menu: file list, fold, then display groups. */}
          <details className="noa-review-menu" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false }} onKeyDown={(event) => { if (event.key === "Escape") event.currentTarget.open = false }}>
            <summary role="button" className="noa-panel-button" aria-label="Diff options" title="Diff options"><MoreHorizontal size="sm" /></summary>
            <div className="noa-review-menu-content noa-floating-panel">
              {changeMode === "working" && <>
                <label className="noa-viewed-label"><input type="checkbox" checked={fileTree} onChange={(event) => setFileTree(event.target.checked)} />Group files by folder</label>
                {fileTree && <>
                  <div className="noa-review-menu-separator" role="separator" />
                  <button type="button" className="noa-panel-button" onClick={(event) => { setFoldAll((fold) => ({ collapsed: true, seq: (fold?.seq ?? 0) + 1 })); event.currentTarget.closest("details")!.open = false }}>Collapse all files</button>
                  <button type="button" className="noa-panel-button" onClick={(event) => { setFoldAll((fold) => ({ collapsed: false, seq: (fold?.seq ?? 0) + 1 })); event.currentTarget.closest("details")!.open = false }}>Expand all files</button>
                </>}
                <div className="noa-review-menu-separator" role="separator" />
              </>}
              <label className="noa-viewed-label"><input type="checkbox" checked={sideBySide} onChange={(event) => setSideBySide(event.target.checked)} />Side by side{sideBySide && !canSplit && <span className="noa-review-menu-hint">Needs a wider pane</span>}</label>
              <label className="noa-viewed-label"><input type="checkbox" checked={wordWrap} onChange={(event) => setWordWrap(event.target.checked)} />Word wrap</label>
              <div className="noa-review-menu-separator" role="separator" />
              {changeMode === "working" && <button type="button" className="noa-panel-button" onClick={(event) => { void copyApply(() => { event.currentTarget.closest("details")!.open = false }) }}>{copied === "done" ? "Copied" : copied === "failed" ? "Nothing to copy" : "Copy git apply command"}</button>}
              {changeMode === "working" && <div className="noa-review-menu-separator" role="separator" />}
              <label className="noa-viewed-label"><input type="checkbox" checked={wordDiff} onChange={(event) => setWordDiff(event.target.checked)} />Highlight changed words</label>
              <label className="noa-viewed-label"><input type="checkbox" checked={hideWhitespace} onChange={(event) => setHideWhitespace(event.target.checked)} />Hide whitespace changes</label>
            </div>
          </details>
        </div>
        {mounted("changes") && <Pane hidden={!open || shown !== "changes"}>
          <div className="min-h-0 flex-1 flex-col" style={{ display: shown === "changes" && changeMode === "working" ? "flex" : "none" }}>
            <WorkspaceFiles key={`changes-${cwd}`} cwd={cwd} changes scope={scope} focus={fileChange?.cwd === cwd ? fileChange : undefined} foldAll={foldAll} canSplit={canSplit} onRevealInTree={(path) => { setRevealFile({ path, at: Date.now() }); onTab("files") }} active={open && shown === "changes" && changeMode === "working"} refreshKey={workspaceRefreshKey} onReference={onReference} onUpdated={onWorkspaceChange} />
          </div>
          {turnDiff && (
            <div className="min-h-0 flex-1 flex-col" style={{ display: shown === "changes" && changeMode === "turn" ? "flex" : "none" }}>
              <TurnReview diff={turnDiff.diff} focusPath={turnDiff.path} focusKey={turnDiff.key} canSplit={canSplit} />
            </div>
          )}
        </Pane>}
      </div>
      <div id="panel-subagents" role="tabpanel" aria-labelledby="panel-tab-subagents" className="min-h-0 flex-1 flex-col overflow-hidden" style={{ display: shown === "subagents" ? "flex" : "none" }}>
        {mounted("subagents") && <Pane hidden={shown !== "subagents"}>
          <SubagentsPanel tasks={subagents} selectedId={selectedTask} onSelect={setSelectedTask} onStopTask={onStopTask} />
        </Pane>}
      </div>
      <div id="panel-threads" role="tabpanel" aria-labelledby="panel-tab-threads" className="min-h-0 flex-1 flex-col overflow-hidden" style={{ display: shown === "threads" ? "flex" : "none" }}>
        {mounted("threads") && <Pane hidden={shown !== "threads"}>
          <ThreadsPanel sessions={sessions} activeId={activeSessionId} onSelect={onSelectSession} onRemind={onRemindThread} onResolve={onResolveThread} />
        </Pane>}
      </div>
      {thread && (
        <div id="panel-thread" role="tabpanel" aria-labelledby="panel-tab-thread" className="min-h-0 flex-1 flex-col overflow-hidden" style={{ display: shown === "thread" ? "flex" : "none" }}>
          <ThreadPane key={thread.id} thread={thread} onOpenFull={() => onOpenThreadFull?.()} />
        </div>
      )}
      {/* A side chat keeps its connection while another tab is shown, so its work stays in view when it is back. */}
      {chats.open.map((chat) => {
        const key = SIDE_CHAT_KEY + chat.id
        const visible = shownKey === key
        return mounted(key) && (
          <div key={key} role="tabpanel" aria-label={chat.title} className="min-h-0 flex-1 flex-col overflow-hidden" style={{ display: visible ? "flex" : "none" }}>
            <SideChat id={chat.id} title={chat.title} host={sideChat.host} settings={sideChat.settings} projects={sideChat.projects} visible={open && visible} focusKey={chats.focus} starting={chat.starting} readOnly={chat.readOnly} error={chats.errors.get(chat.id)} onAddToPrompt={sideChat.onAddToPrompt} />
          </div>
        )
      })}
    </div>
  )
}, (prev, next) => !prev.open && !next.open && prev.cwd === next.cwd && prev.tab === next.tab && prev.tabs === next.tabs)
