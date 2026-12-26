import type { SessionSummary } from "../api"
import { readStorage, writeStorage } from "../lib/storage"
import { WorkingOrb } from "./WorkingOrb"
import { ErrorCard, ErrorMarker, describeError } from "./ErrorCard"
import { useUserBubbleWidth } from "./useUserBubbleWidth"
import { useEvent } from "../hooks/useEvent"
import { isWindowResizing, onWindowResizeSettled } from "../lib/windowResize"
import { flushSync } from "react-dom"
import { createContext, Fragment, memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import type { AgentState, AgentTask, Block, ToolBlock, Turn } from "../agent/reducer"
import type { ImageBlock, TurnDiff } from "../agent/protocol"
import type { AppSettings } from "../types"
import { Lightbox, type LightboxItem } from "./Lightbox"
import {
  formatElapsed,
  groupActivityBlocks,
  groupActivityRuns,
  shellStepActiveLabel,
  toolActivityLabel,
  toolActivitySummary,
  toolElapsedMs,
  toolRowSteps,
  toolShellSteps,
  type ActivityRun,
  type ThinkingBlock as ThinkingBlockData,
} from "../agent/toolActivity"
import { ArrowDown, AlertTriangle, BookOpen, Bookmark, Check, ChevronRight, Copy, Edit2, FileText, MessageCircle, Photo, RotateCcw, Search, Terminal, Tool, PixelIcon, type IconSize } from "../lib/icons"
import { Collapsible } from "./Collapsible"
import { ErrorBoundary } from "./ErrorBoundary"
import { copyContent } from "./RichContent"
import { createVisualSession, VisualSession } from "./NativeVisual"
import { linkThreads, Markdown, OutputContext } from "./Markdown"
import { MessageRail, type MessageRailItem } from "./MessageRail"
import { AnimatedToolIcon, summaryAnimatedIcon, toolAnimatedIcon } from "./AnimatedToolIcon"
import { ToolCard, toolIcon } from "./ToolCard"
import { ThinkingActivity } from "./ThinkingActivity"
import { SubagentActivity, SubagentStatus } from "./SubagentActivity"
import { splitReferences } from "../lib/references"
import { contextCardFor } from "./ContextCard"
import { CommandCardView, compactTokens } from "./CommandCard"
import { animatePersonalReceive, animatePersonalSend, isReducedMotion } from "./personalSendMotion"
import { isEmojiOnlyMessage, personalBubbleStaggerMs, splitLeadingQuote, splitPersonalParagraphs } from "../lib/personalBubbles"
import { personalTimeline, type PersonalTimelineTurn } from "../lib/personalTimeline"
import { personalReceipts } from "../lib/personalReceipts"
import { stripAnsi } from "../lib/contextOutput"
import { RewindButton } from "./SessionActions"
import { LiveDiffSummary, TurnDiffCard } from "./TurnDiffCard"
import { streamSound } from "../lib/streamSound"

interface MessageListProps {
  turns: Turn[]
  // A side panel is sliding; the rail waits for it to settle before appearing.
  dockMotion?: boolean
  // In a project's coordinator chat: thread titles by session id, to name the thread a tool call acts on.
  threadTitles?: Record<string, string>
  // Opens a thread the project chat names.
  onOpenThread?: (id: string) => void
  cwd?: string
  onOpenFile?: (path: string, line?: number, endLine?: number) => void
  busy: boolean
  activePromptId?: AgentState["activePromptId"]
  result?: AgentState["result"]
  readingWidth: number
  liveDiff?: TurnDiff
  onTurnDiff?: (diff: TurnDiff, path?: string) => void
  onTurnDiffAction?: (diff: TurnDiff, action: "undo" | "reapply") => void
  diffActionPending?: number
  onRetry?: () => void
  onRewind?: (id: string, text: string, images?: ImageBlock[]) => void
  /** Why rewinding is unavailable right now; the button is disabled and shows it as a tooltip. */
  rewindBlocked?: string
  onUndoRewind?: () => Promise<void>
  onEdit?: (text: string, images?: ImageBlock[]) => void
  onInlineEdit?: (id: string, text: string) => void | Promise<boolean | void>
  inlineEditBlocked?: string
  onQuote?: (text: string) => void
  // Asks about a selection in a side chat.
  onAskAside?: (text: string) => void
  // In a side chat: puts an answer or a selection in the main session's composer.
  onAddToPrompt?: (text: string) => void
  /** Asks the agent to remember a message; offered only where the agent keeps memory. */
  onRemember?: (text: string) => void
  tasks?: AgentTask[]
  onStopTask?: (id: string) => void
  onOpenTask?: (id?: string) => void
  sessionId?: string
  historyBefore?: number
  historyLoading?: boolean
  onLoadEarlier?: () => void
  onCompactView?: () => void
  transcriptView?: AppSettings["appearance"]["transcriptView"]
  personalMode?: boolean
  // A line above the transcript saying what started it, for a run whose prompt is hidden.
  caption?: string
}

// Follows the bottom while the user is near it; a scroll away releases the pin.
const PIN_THRESHOLD = 24
// Only a scroll the user just caused may release the bottom; the list growing under a follow must not.
const USER_SCROLL_WINDOW_MS = 800
const JUMP_THRESHOLD = 24
// Used until the first measurement; the live value is --transcript-turn-gap, which follows the prose line height.
const DEFAULT_TURN_GAP = 24
const TURN_OVERSCAN = 2
const ESTIMATED_TURN_HEIGHT = 160
// Dual-threshold windowing for long-lived Personal Agent chats: when new content arrives, fold back
// to the latest history page (about 80 turns) if idle at the bottom (soft) or above the hard ceiling.
const PERSONAL_SOFT_TURNS = 160
const PERSONAL_HARD_TURNS = 320
const TODO_TOOLS = ["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]
// Errors that only signing in again fixes; Retry would fail the same way.
const SIGN_IN_ERROR = /\brun \/login\b/i
const scrollPositions = new Map<string, { top: number; pinned: boolean; heights: Map<string, number> }>()
let lastShowRail = false

export function MessageList({ turns, dockMotion, threadTitles, onOpenThread, cwd, onOpenFile, busy, activePromptId, result, readingWidth, liveDiff, onTurnDiff, onTurnDiffAction, diffActionPending, onRetry, onEdit, onInlineEdit, inlineEditBlocked, onRewind, rewindBlocked, onUndoRewind, onQuote, onAskAside, onAddToPrompt, onRemember, tasks, onStopTask, onOpenTask, sessionId, historyBefore, historyLoading, onLoadEarlier, onCompactView, transcriptView = "normal", personalMode = false, caption }: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [inlineEditId, setInlineEditId] = useState<string>()
  useEffect(() => { setInlineEditId(undefined) }, [sessionId])
  useEffect(() => { if (inlineEditBlocked) setInlineEditId(undefined) }, [inlineEditBlocked])
  const contentRef = useRef<HTMLDivElement>(null)
  const layoutRef = useRef<HTMLDivElement>(null)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const quoteMenuRef = useRef<HTMLDivElement>(null)
  const visualSession = useMemo(createVisualSession, [sessionId, cwd])
  const scrollKey = sessionId ? `${cwd}:${sessionId}` : undefined
  const savedScroll = scrollKey ? scrollPositions.get(scrollKey) : undefined
  const pinnedRef = useRef(savedScroll?.pinned ?? true)
  const lastPromptId = useRef<string | undefined>(undefined)
  const userScrollAt = useRef(0)
  const userPointerDown = useRef(false)
  const restoredRef = useRef(false)
  const firstTurnRef = useRef(turns[0]?.id)
  const previousLayoutOffset = useRef(0)
  const scrollFrame = useRef<number | undefined>(undefined)
  const measureFrame = useRef<number | undefined>(undefined)
  const measureObserver = useRef<ResizeObserver | null>(null)
  const pendingHeights = useRef(new Map<string, number>())
  const pendingAnchor = useRef<{ id: string; top: number; scrollTop: number } | undefined>(undefined)
  const historyAnchor = useRef<{ id: string; relativeTop: number; applied: boolean } | undefined>(undefined)
  const heightsRef = useRef(new Map(savedScroll?.heights))
  const turnGapRef = useRef(DEFAULT_TURN_GAP)
  // Rows are absolutely placed, so the layout box's row-gap only carries the resolved length here. True when it changed.
  const syncTurnGap = useCallback(() => {
    const gap = layoutRef.current ? Number.parseFloat(getComputedStyle(layoutRef.current).rowGap) : Number.NaN
    if (!Number.isFinite(gap) || gap === turnGapRef.current) return false
    turnGapRef.current = gap
    return true
  }, [])
  const offsetsRef = useRef(new Map<string, number>())
  const focusedTurn = useRef<string | undefined>(undefined)
  // The row whose visual frame a scroll gesture began on. The frame receives the whole gesture, momentum included, and
  // passes it on to the transcript; unmounting it would end the glide there.
  const heldTurn = useRef<string | undefined>(undefined)
  const pendingPrevious = useRef<string | undefined>(undefined)
  const jumpToken = useRef(0)
  // A smooth jump is under way; passing near the bottom must not re-pin the list.
  const jumping = useRef(false)
  const laidOutAt = useRef(-1)
  const scrolling = useRef(false)
  // How far the rows are drawn above their layout position, to undo a layout change while a scroll is gliding.
  const [drift, setDrift] = useState(0)
  const driftRef = useRef(0)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const [showJump, setShowJump] = useState(false)
  const [showRail, setShowRail] = useState(lastShowRail)
  const [selection, setSelection] = useState<{ text: string; left: number; top: number }>()
  const [preview, setPreview] = useState<{ items: LightboxItem[]; index: number }>()
  const [viewport, setViewport] = useState({ top: savedScroll?.top ?? 0, height: 0 })
  const [measured, setMeasured] = useState(0)

  useEffect(() => {
    const release = () => {
      if (userPointerDown.current) userScrollAt.current = performance.now()
      userPointerDown.current = false
    }
    window.addEventListener("pointerup", release, true)
    window.addEventListener("pointercancel", release, true)
    window.addEventListener("blur", release)
    return () => {
      window.removeEventListener("pointerup", release, true)
      window.removeEventListener("pointercancel", release, true)
      window.removeEventListener("blur", release)
    }
  }, [])

  // The scroll position on screen before this commit. Read while rendering: once the commit removes the typing row, the
  // shorter list has already clamped it.
  const scrollBeforeCommit = useRef(0)
  if (personalMode) scrollBeforeCommit.current = scrollRef.current?.scrollTop ?? 0

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const content = contentRef.current
    if (!scroll || !content) return
    let raf = 0
    let deferred = false
    const update = () => {
      raf = 0
      const bounds = scroll.getBoundingClientRect()
      const scale = scroll.offsetWidth > 0 ? bounds.width / scroll.offsetWidth : 1
      const fits = (content.getBoundingClientRect().left - bounds.left) / (scale > 0 ? scale : 1) >= 48
      // Mid-slide the rail may leave at once (it would overlap the text) but only appears once the slide settles.
      setShowRail((shown) => {
        const next = dockMotion ? shown && fits : fits
        lastShowRail = next
        return next
      })
    }
    const schedule = () => {
      if (isWindowResizing()) {
        deferred = true
        return
      }
      if (!raf) raf = requestAnimationFrame(update)
    }
    update()
    const observer = new ResizeObserver(schedule)
    observer.observe(scroll)
    observer.observe(content)
    const unsubSettle = onWindowResizeSettled(() => {
      if (!deferred) return
      deferred = false
      if (!raf) raf = requestAnimationFrame(update)
    })
    return () => {
      cancelAnimationFrame(raf)
      unsubSettle()
      observer.disconnect()
    }
  }, [dockMotion])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const previousFirst = firstTurnRef.current
    const offset = layoutRef.current?.offsetTop ?? 0
    if (previousFirst && previousFirst !== turns[0]?.id && !pinnedRef.current && turns.some((turn) => turn.id === previousFirst)) {
      const anchor = historyAnchor.current
      const top = anchor && offsetsRef.current.get(anchor.id)
      if (anchor && top !== undefined) {
        // New rows initially use estimated heights; the measurement pass below keeps this same row fixed.
        anchor.applied = true
        el.scrollTop = top + offset - anchor.relativeTop
      } else {
        const previousTop = offsetsRef.current.get(previousFirst)
        if (previousTop !== undefined) el.scrollTop += previousTop + offset - previousLayoutOffset.current
      }
    }
    firstTurnRef.current = turns[0]?.id
    // Sending a prompt always brings the newest turn into view, wherever the list was scrolled.
    const prompt = turns.findLast((turn) => turn.role === "user")?.id
    if (prompt !== undefined && lastPromptId.current !== undefined && prompt !== lastPromptId.current) {
      pinnedRef.current = true
      historyAnchor.current = undefined
    }
    lastPromptId.current = prompt
    previousLayoutOffset.current = offset
    if (!restoredRef.current && savedScroll && !savedScroll.pinned) el.scrollTop = savedScroll.top
    restoredRef.current = true
    if (pinnedRef.current) el.scrollTop = contentRef.current ? Math.max(0, layoutBottom(contentRef.current, el) - el.clientHeight) : el.scrollHeight
    const nextTop = el.scrollTop
    const nextHeight = el.clientHeight
    // Measure mounted virtual rows synchronously before paint so initial session mount never paints estimated spacer heights and jumps on the next rAF.
    let measuredAny = false
    for (const row of el.querySelectorAll<HTMLElement>("[data-virtual-turn-id]")) {
      const id = row.dataset.virtualTurnId
      if (!id) continue
      const h = Math.round(row.offsetHeight)
      if (h > 0 && heightsRef.current.get(id) !== h) {
        heightsRef.current.set(id, h)
        measuredAny = true
      }
    }
    if (syncTurnGap() || measuredAny) setMeasured((value) => value + 1)
    // While pinned to the bottom, visibleTurnRange only depends on viewport.height; skipping top updates avoids a second sync render before paint.
    setViewport((prev) => pinnedRef.current
      ? (prev.height === nextHeight ? prev : { top: nextTop, height: nextHeight })
      : (prev.top === nextTop && prev.height === nextHeight ? prev : { top: nextTop, height: nextHeight }))
  }, [turns])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let viewportFrame = 0
    let deferred = false
    const syncViewport = () => {
      viewportFrame = 0
      const nextTop = el.scrollTop
      const nextHeight = el.clientHeight
      setViewport((prev) => (prev.top === nextTop && prev.height === nextHeight ? prev : { top: nextTop, height: nextHeight }))
    }
    let lastHeight = el.clientHeight
    const observer = new ResizeObserver(() => {
      // A shorter viewport keeps its scroll position, which would leave the newest message below the edge.
      if (el.clientHeight !== lastHeight) {
        lastHeight = el.clientHeight
        if (pinnedRef.current && contentRef.current) el.scrollTop = layoutBottom(contentRef.current, el) - lastHeight
      }
      if (isWindowResizing()) { deferred = true; return }
      if (!viewportFrame) viewportFrame = requestAnimationFrame(syncViewport)
    })
    observer.observe(el)
    const unsubSettle = onWindowResizeSettled(() => {
      if (!deferred) return
      deferred = false
      if (!viewportFrame) viewportFrame = requestAnimationFrame(syncViewport)
    })
    return () => {
      cancelAnimationFrame(viewportFrame)
      unsubSettle()
      observer.disconnect()
      if (scrollFrame.current !== undefined) cancelAnimationFrame(scrollFrame.current)
      if (measureFrame.current !== undefined) cancelAnimationFrame(measureFrame.current)
      // StrictMode reruns this cleanup without unmounting; a stale frame id would make
      // onScroll and the row measurer skip scheduling forever, freezing turns at estimates.
      scrollFrame.current = undefined
      measureFrame.current = undefined
      measureObserver.current?.disconnect()
      measureObserver.current = null
    }
  }, [])

  const measureNewRows = useCallback((el: HTMLElement) => {
    let measuredMore = false
    for (const row of el.querySelectorAll<HTMLElement>("[data-virtual-turn-id]")) {
      const id = row.dataset.virtualTurnId
      if (!id || heightsRef.current.has(id)) continue
      const h = Math.round(row.offsetHeight)
      if (h > 0) {
        heightsRef.current.set(id, h)
        measuredMore = true
      }
    }
    if (!measuredMore) return
    // Rows mounted above the viewport replace their estimates; keep what is on screen where it was painted.
    if (!pinnedRef.current && !historyAnchor.current?.applied) pendingAnchor.current = firstVisibleRow(el)
    setMeasured((value) => value + 1)
  }, [])

  useLayoutEffect(() => {
    const el = scrollRef.current
    const anchor = pendingAnchor.current
    pendingAnchor.current = undefined
    // Only a layout change moves the list; a viewport change is the user's scroll and stays where they put it.
    const relayout = laidOutAt.current !== measured
    laidOutAt.current = measured
    if (!el) return
    if (relayout && pinnedRef.current) el.scrollTop = contentRef.current ? Math.max(0, layoutBottom(contentRef.current, el) - el.clientHeight) : el.scrollHeight
    else if (relayout && historyAnchor.current?.applied) {
      const top = offsetsRef.current.get(historyAnchor.current.id)
      if (top !== undefined) el.scrollTop = top + (layoutRef.current?.offsetTop ?? 0) - historyAnchor.current.relativeTop
    } else if (anchor) {
      const row = el.querySelector<HTMLElement>(`[data-virtual-turn-id="${cssEscape(anchor.id)}"]`)
      const moved = row ? row.getBoundingClientRect().top - anchor.top + el.scrollTop - anchor.scrollTop : 0
      // Writing scrollTop would cancel a scroll still gliding (a mouse wheel's, a smooth jump's), so during one the
      // rows move back instead; the scroll position takes the difference once the scroll ends.
      if (scrolling.current) {
        driftRef.current += moved
        setDrift(driftRef.current)
      } else el.scrollTop += moved
    }
    measureNewRows(el)
    const nextTop = el.scrollTop
    const nextHeight = el.clientHeight
    setViewport((prev) => pinnedRef.current
      ? (prev.height === nextHeight ? prev : { top: nextTop, height: nextHeight })
      : (prev.top === nextTop && prev.height === nextHeight ? prev : { top: nextTop, height: nextHeight }))
    // Also after the viewport moves: rows it mounts are measured before their first paint, not a frame later.
  }, [measured, viewport])

  useLayoutEffect(() => {
    const element = scrollRef.current
    return () => {
      if (!scrollKey || !element) return
      scrollPositions.delete(scrollKey)
      scrollPositions.set(scrollKey, { top: element.scrollTop + driftRef.current, pinned: pinnedRef.current, heights: new Map(heightsRef.current) })
      if (scrollPositions.size > 30) scrollPositions.delete(scrollPositions.keys().next().value!)
    }
  }, [scrollKey])

  // The composer's height arrives just after mounting; only its later changes move the list.
  useEffect(() => {
    if (!personalMode) return
    const timer = window.setTimeout(() => contentRef.current?.setAttribute("data-overlay-motion", ""), 800)
    return () => window.clearTimeout(timer)
  }, [personalMode])
  // The list eases down when the composer shrinks, but makes way at once when it grows (a draft's new line, an approval
  // card), so the newest message is never left behind it.
  useLayoutEffect(() => {
    const el = scrollRef.current, content = contentRef.current
    if (!personalMode || !el || !content) return
    for (const animation of content.getAnimations()) {
      if (!(animation instanceof CSSTransition) || animation.transitionProperty !== "padding-bottom") continue
      const [from, to] = (animation.effect as KeyframeEffect).getKeyframes()
      if (Number.parseFloat(String(to?.paddingBottom)) <= Number.parseFloat(String(from?.paddingBottom))) continue
      animation.finish()
      if (pinnedRef.current) el.scrollTop = layoutBottom(content, el) - el.clientHeight
    }
  })

  const quoteOpen = selection !== undefined
  useEffect(() => {
    if (!quoteOpen) return
    const dismissOutside = (event: Event) => {
      const menu = quoteMenuRef.current
      if (menu && !event.composedPath().includes(menu)) setSelection(undefined)
    }
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelection(undefined)
    }
    document.addEventListener("pointerdown", dismissOutside, true)
    document.addEventListener("focusin", dismissOutside, true)
    document.addEventListener("keydown", dismissOnEscape, true)
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true)
      document.removeEventListener("focusin", dismissOutside, true)
      document.removeEventListener("keydown", dismissOnEscape, true)
    }
  }, [quoteOpen])

  function captureSelection() {
    const selected = window.getSelection()
    const transcript = transcriptRef.current
    if (!onQuote || !transcript || !selected || selected.isCollapsed || !selected.rangeCount) { setSelection(undefined); return }
    const node = selected.anchorNode?.parentElement?.closest("[data-response-content]")
    if (!node || !node.contains(selected.focusNode)) { setSelection(undefined); return }
    const text = selected.toString()
    if (!text.trim()) { setSelection(undefined); return }
    const rect = selected.getRangeAt(0).getBoundingClientRect()
    // Stay in the transcript's stacking context when its pane is hidden or covered.
    const bounds = transcript.getBoundingClientRect()
    setSelection({
      text,
      left: Math.max(0, Math.min(rect.left - bounds.left, bounds.width - (onAskAside || onAddToPrompt ? 250 : 160))),
      top: Math.max(0, Math.min(rect.bottom - bounds.top + 8, bounds.height - 48)),
    })
  }

  function loadEarlierAtCurrentPosition() {
    if (!onLoadEarlier || historyLoading) return
    const el = scrollRef.current
    if (el) {
      const bounds = el.getBoundingClientRect()
      const rows = [...el.querySelectorAll<HTMLElement>("[data-virtual-turn-id]")]
        .map((row) => ({ id: row.dataset.virtualTurnId, bounds: row.getBoundingClientRect() }))
        .filter((row) => row.bounds.bottom > bounds.top && row.bounds.top < bounds.bottom)
      const row = rows.find((candidate) => candidate.bounds.top >= bounds.top) ?? rows[0]
      historyAnchor.current = row?.id
        ? { id: row.id, relativeTop: row.bounds.top - bounds.top, applied: false }
        : undefined
    }
    onLoadEarlier()
  }

  // The user's own input ends a smooth jump still gliding, so the jump does not pull the list back when their scroll
  // ends and reaching the bottom can pin it again.
  function releaseJump() {
    jumpToken.current++
    jumping.current = false
  }

  function settleDrift() {
    const el = scrollRef.current
    const shift = driftRef.current
    if (!el || !shift) return
    // Taken before the rows move: at the bottom, shorter content already clamps scrollTop by part of the shift.
    const top = el.scrollTop + shift
    driftRef.current = 0
    flushSync(() => setDrift(0))
    el.scrollTop = top
  }

  function onScrollEnd() {
    scrolling.current = false
    heldTurn.current = undefined
    settleDrift()
  }

  function onScroll() {
    setSelection(undefined)
    const el = scrollRef.current
    if (!el) return
    scrolling.current = true
    // Near the start the drawn rows must match their layout, but only once the difference would show: rows that
    // shrank leave empty space above the first row, and rows that grew put the first ones above the top. Settling
    // earlier would cancel a scroll still gliding.
    const unsettled = driftRef.current
    if (unsettled && el.scrollTop < (unsettled < 0 ? (layoutRef.current?.offsetTop ?? 0) - unsettled : 1)) settleDrift()
    // The list only ever scrolls itself to where the anchor puts it. Any other position is the user's scroll, even one
    // that reached it without a wheel event, as from over a visual's frame.
    const held = historyAnchor.current
    const heldTop = held?.applied ? offsetsRef.current.get(held.id) : undefined
    if (held?.applied && (heldTop === undefined || Math.abs(heldTop + (layoutRef.current?.offsetTop ?? 0) - held.relativeTop - el.scrollTop) > 1)) historyAnchor.current = undefined
    if (el.scrollTop < 80 && historyBefore && !historyLoading) loadEarlierAtCurrentPosition()
    const distance = (contentRef.current ? layoutBottom(contentRef.current, el) : el.scrollHeight) - el.scrollTop - el.clientHeight
    if (distance <= PIN_THRESHOLD && !jumping.current) pinnedRef.current = true
    else if (userPointerDown.current || performance.now() - userScrollAt.current < USER_SCROLL_WINDOW_MS) pinnedRef.current = false
    setShowJump(distance > JUMP_THRESHOLD)
    if (scrollFrame.current === undefined) {
      scrollFrame.current = requestAnimationFrame(() => {
        scrollFrame.current = undefined
        setViewport({ top: el.scrollTop, height: el.clientHeight })
      })
    }
  }

  const compactCheck = useRef<{ last?: string; busy?: boolean }>({})

  useEffect(() => {
    const previous = compactCheck.current
    const last = turns.at(-1)?.id
    compactCheck.current = { last, busy }
    // Only new content at the end (a new turn, or one that just finished) may fold the view; loading earlier pages must not.
    if (last === previous.last && !(previous.busy && !busy)) return
    if (!personalMode || !onCompactView || busy || historyLoading || turns.length <= PERSONAL_SOFT_TURNS) return
    const overHard = turns.length > PERSONAL_HARD_TURNS
    if (!overHard && !pinnedRef.current) return
    if (overHard) pinnedRef.current = true
    onCompactView()
  }, [personalMode, onCompactView, turns, busy, historyLoading])

  function jumpToBottom() {
    const el = scrollRef.current
    if (!el) return
    releaseJump()
    settleDrift()
    pinnedRef.current = true
    historyAnchor.current = undefined
    el.scrollTop = contentRef.current ? layoutBottom(contentRef.current, el) - el.clientHeight : el.scrollHeight
    setViewport({ top: el.scrollTop, height: el.clientHeight })
    setShowJump(false)
    if (personalMode && onCompactView && !busy && !historyLoading && turns.length > PERSONAL_SOFT_TURNS) onCompactView()
  }

  // Rows are memoized, so handlers they receive must keep one identity across renders.
  const handlers = useRef({ onStopTask, onOpenTask, onTurnDiff, onTurnDiffAction, onOpenFile, onOpenThread, onRemember, onAddToPrompt, onRetry })
  handlers.current = { onStopTask, onOpenTask, onTurnDiff, onTurnDiffAction, onOpenFile, onOpenThread, onRemember, onAddToPrompt, onRetry }
  const outputContext = useMemo(() => ({
    cwd,
    onOpenFile: (path: string, line?: number, endLine?: number) => handlers.current.onOpenFile?.(path, line, endLine),
    onOpenImages: (items: LightboxItem[], index: number) => setPreview({ items, index }),
    threadTitle: (id: string) => threadTitles?.[id],
    threadTitles,
    onOpenThread: (id: string) => handlers.current.onOpenThread?.(id),
  }), [cwd, threadTitles])
  const stableRemember = useCallback((text: string) => handlers.current.onRemember?.(text), [])
  const stableAddToPrompt = useCallback((text: string) => handlers.current.onAddToPrompt?.(text), [])
  const stableRetry = useCallback(() => handlers.current.onRetry?.(), [])
  const stableStopTask = useCallback((id: string) => handlers.current.onStopTask?.(id), [])
  const stableOpenTask = useCallback((id?: string) => handlers.current.onOpenTask?.(id), [])
  const stableTurnDiff = useCallback((diff: TurnDiff, path?: string) => handlers.current.onTurnDiff?.(diff, path), [])
  const stableTurnDiffAction = useCallback((diff: TurnDiff, action: "undo" | "reapply") => handlers.current.onTurnDiffAction?.(diff, action), [])
  const segmentCache = useRef<SegmentCache>(new Map())
  const segments = useMemo(() => groupTurns(personalMode ? personalTimeline(turns) : turns, segmentCache.current), [turns, personalMode])
  useEffect(() => {
    if (heightsRef.current.size <= segments.length + 32) return
    const active = new Set(segments.map((segment) => segment.id))
    for (const id of heightsRef.current.keys()) {
      if (!active.has(id)) heightsRef.current.delete(id)
    }
    for (const id of animatedRefsTurnIds.current) {
      if (!active.has(id)) animatedRefsTurnIds.current.delete(id)
    }
  }, [segments])
  const tail = segments.at(-1)
  // Read receipts are session-only: a message sent in this session shows Read once its bubble has landed,
  // stays visible while the typing bubble pulses, and folds away when the reply arrives.
  const [receipts, setReceipts] = useState(() => personalReceipts.snapshot())
  const updateReceipt = useCallback((id: string, patch: { landed?: boolean; landedAt?: number; readAt?: number; dismissed?: boolean }) => {
    const prev = personalReceipts.get(id)
    if (
      prev
      && (patch.landed === undefined || prev.landed === patch.landed)
      && (patch.landedAt === undefined || prev.landedAt === patch.landedAt)
      && (patch.readAt === undefined || prev.readAt === patch.readAt)
      && (patch.dismissed === undefined || prev.dismissed === patch.dismissed)
    ) return
    const next = personalReceipts.update(id, patch)
    setReceipts(previous => new Map(previous).set(id, next))
  }, [])
  const { lastUserIndex, lastUserSegment } = useMemo(() => {
    let index = -1
    let latest: Segment | undefined
    for (let i = segments.length - 1; i >= 0; i--) {
      const segment = segments[i]!
      if (segment.role !== "user") continue
      latest ??= segment
      if (!segment.local) { index = i; break }
    }
    return { lastUserIndex: index, lastUserSegment: latest }
  }, [segments])
  const latestUserId = lastUserIndex >= 0 ? segments[lastUserIndex]!.id : undefined
  const firstReplyAfterLatest = useMemo(() => {
    if (!personalMode || lastUserIndex < 0) return undefined
    for (let i = lastUserIndex + 1; i < segments.length; i++) {
      const seg = segments[i]!
      if (seg.role === "assistant" && !seg.interrupted && !seg.error && !seg.continuationOf) return seg
    }
    return undefined
  }, [personalMode, lastUserIndex, segments])
  // Keep fast-model replies held briefly behind the Read receipt and typing indicator so the
  // handoff (Read -> typing -> first bubble) feels conversational rather than instantaneous.
  const [replyHoldReleasedFor, setReplyHoldReleasedFor] = useState<string>()
  const firstReplyHoldMs = useMemo(() => {
    if (!firstReplyAfterLatest) return FIRST_REPLY_MIN_HOLD_MS
    const textLen = firstReplyAfterLatest.blocks
      .filter((block): block is Extract<Block, { kind: "text" }> => block.kind === "text")
      .reduce((sum, block) => sum + block.text.trim().length, 0)
    return Math.min(FIRST_REPLY_MAX_HOLD_MS, FIRST_REPLY_MIN_HOLD_MS + Math.round(textLen * 5))
  }, [firstReplyAfterLatest])
  const latestUserReceipt = latestUserId ? personalReceipts.get(latestUserId) : undefined
  const latestReceiptLandedAt = latestUserReceipt?.landedAt
  const firstReplyHoldRemainingMs = (() => {
    if (
      !personalMode
      || !latestUserId
      || !firstReplyAfterLatest
      || replyHoldReleasedFor === latestUserId
      || isReducedMotion()
      || historyLoading
    ) return 0
    if (!latestUserReceipt) return 0
    const anchor = latestUserReceipt.landedAt ?? latestUserReceipt.sentAt
    if (anchor === undefined) return 0
    return Math.max(0, anchor + firstReplyHoldMs - Date.now())
  })()
  const latestReceiptSentAt = latestUserReceipt?.sentAt
  const holdingFirstReply = firstReplyHoldRemainingMs > 0
  useEffect(() => {
    if (!holdingFirstReply || !latestUserId) return
    const anchor = latestReceiptLandedAt ?? latestReceiptSentAt
    if (anchor === undefined) return
    const remaining = Math.max(0, anchor + firstReplyHoldMs - Date.now())
    const timer = window.setTimeout(() => setReplyHoldReleasedFor(latestUserId), remaining)
    return () => window.clearTimeout(timer)
  }, [holdingFirstReply, latestUserId, latestReceiptLandedAt, latestReceiptSentAt, firstReplyHoldMs])
  const waitingForReply = personalMode && (busy || holdingFirstReply) && (!!tail || !!activePromptId)
  // The reply bubbles visible when the typing bubble was revealed; it shows only while that is still the latest.
  const [typingRevealedAt, setTypingRevealedAt] = useState<string>()
  const inFlightPersonalReplies = useMemo(() => {
    const active = new Set<string>()
    if (!personalMode) return active
    const prompt = waitingForReply && activePromptId ? segments.findIndex(segment => segment.id === activePromptId) : -1
    const pendingFrom = prompt === -1 ? segments.length - 1 : prompt + 1
    for (const [index, segment] of segments.entries()) {
      if (segment.role === "assistant" && (segment.streaming || (waitingForReply && index >= pendingFrom) || (holdingFirstReply && index > lastUserIndex))) active.add(segment.id)
    }
    return active
  }, [segments, personalMode, waitingForReply, activePromptId, holdingFirstReply, lastUserIndex])
  // Hide Personal assistant segments that have nothing to render (in-flight replies before
  // their first completed bubble, held fast-model first replies, or rewind-only markers).
  const pendingPersonalReplies = useMemo(() => {
    const pending = new Set<string>()
    if (!personalMode) return pending
    for (const [index, segment] of segments.entries()) {
      if (segment.role !== "assistant") continue
      // Late text from the reply before this message is already on screen; only the new reply is held.
      if (holdingFirstReply && lastUserIndex >= 0 && index > lastUserIndex && !segment.continuationOf && !segment.interrupted && !segment.error) {
        pending.add(segment.id)
        continue
      }
      const live = inFlightPersonalReplies.has(segment.id)
      const { blocks, receipt, links } = personalReplyContent(segment, segment.interrupted, live)
      if (!links.size && !blocks.length && (live || (!receipt && !segment.error))) pending.add(segment.id)
    }
    return pending
  }, [segments, personalMode, inFlightPersonalReplies, holdingFirstReply, lastUserIndex])
  const personalActivity = useMemo(
    () => (waitingForReply ? personalTypingActivity(segments, inFlightPersonalReplies) : undefined),
    [waitingForReply, segments, inFlightPersonalReplies],
  )
  const { visibleReply, visibleReplyIndex } = useMemo(() => {
    if (!personalMode) return { visibleReply: undefined, visibleReplyIndex: -1 }
    for (let i = segments.length - 1; i >= 0; i--) {
      const segment = segments[i]!
      if (segment.role === "assistant" && !pendingPersonalReplies.has(segment.id)) {
        return { visibleReply: segment, visibleReplyIndex: i }
      }
    }
    return { visibleReply: undefined, visibleReplyIndex: -1 }
  }, [personalMode, segments, pendingPersonalReplies])
  const visibleReplyLive = Boolean(visibleReply && inFlightPersonalReplies.has(visibleReply.id))
  const visibleReplyBubbles = useMemo(() => {
    if (!visibleReply) return [] as string[]
    const content = personalReplyContent(visibleReply, visibleReply.interrupted, visibleReplyLive)
    const bubbles: string[] = []
    for (const block of content.blocks) {
      if (block.kind !== "text") continue
      const cleaned = stripAnsi(block.text)
      if (contextCardFor(cleaned)) bubbles.push(cleaned)
      else bubbles.push(...splitPersonalParagraphs(cleaned))
    }
    if (content.receipt) bubbles.push(content.receipt)
    return bubbles
  }, [visibleReply, visibleReplyLive])
  const totalVisibleReplyBubbles = visibleReplyBubbles.length
  const mountedAtRef = useRef(Date.now())
  const settledTurnIds = useRef(new Set<string>())
  const justSentLatest = lastUserSegment?.role === "user" && !!lastUserSegment.sentAt && Date.now() - lastUserSegment.sentAt < 3000
  const isHydratingMount = !justSentLatest && Date.now() - mountedAtRef.current < 800
  const wasPendingReplies = useRef(new Set<string>())
  // Stagger multi-bubble bursts on a live Personal reply so fast models deliver one bubble at a time
  // instead of popping 3–4 bubbles onto the screen in a single frame.
  const visibleReplyAtTail = visibleReplyIndex >= 0 && visibleReplyIndex > lastUserIndex
  const canStaggerVisibleReply = Boolean(
    personalMode
    && visibleReply
    && visibleReplyAtTail
    && !isReducedMotion()
    && !isHydratingMount
    && !historyLoading
    && (wasPendingReplies.current.has(visibleReply.id) || inFlightPersonalReplies.has(visibleReply.id) || Boolean(visibleReply.continuationOf)),
  )
  const [stagger, setStagger] = useState<{ id: string; shown: number } | undefined>(undefined)
  const staggerRef = useRef<{ id: string; shown: number } | undefined>(undefined)
  const prevTotalRef = useRef<{ id?: string; total: number }>({ id: visibleReply?.id, total: totalVisibleReplyBubbles })
  let visibleReplyCount = totalVisibleReplyBubbles
  if (canStaggerVisibleReply && visibleReply && totalVisibleReplyBubbles > 1) {
    const sameId = staggerRef.current?.id === visibleReply.id
    if (sameId && staggerRef.current!.shown < totalVisibleReplyBubbles) {
      const fromState = stagger?.id === visibleReply.id ? stagger.shown : 0
      const shown = Math.max(staggerRef.current!.shown, fromState)
      visibleReplyCount = Math.min(totalVisibleReplyBubbles, shown)
      staggerRef.current = visibleReplyCount < totalVisibleReplyBubbles ? { id: visibleReply.id, shown: visibleReplyCount } : undefined
    } else {
      const prevTotal = prevTotalRef.current.id === visibleReply.id ? prevTotalRef.current.total : 0
      if (totalVisibleReplyBubbles > prevTotal + 1) {
        const shown = prevTotal + 1
        staggerRef.current = { id: visibleReply.id, shown }
        visibleReplyCount = shown
      } else {
        staggerRef.current = undefined
      }
    }
  } else {
    staggerRef.current = undefined
  }
  const isStaggering = Boolean(visibleReply && visibleReplyCount < totalVisibleReplyBubbles)
  useEffect(() => {
    prevTotalRef.current = { id: visibleReply?.id, total: totalVisibleReplyBubbles }
    if (!canStaggerVisibleReply || !visibleReply || visibleReplyCount >= totalVisibleReplyBubbles) {
      if (stagger) setStagger(undefined)
      return
    }
    const previousText = visibleReplyBubbles[visibleReplyCount - 1] ?? ""
    const delay = personalBubbleStaggerMs(previousText)
    const id = visibleReply.id
    const nextShown = visibleReplyCount + 1
    const timer = window.setTimeout(() => {
      setStagger((current) => (current?.id === id && current.shown >= nextShown ? current : { id, shown: nextShown }))
    }, delay)
    return () => window.clearTimeout(timer)
  }, [canStaggerVisibleReply, visibleReply?.id, visibleReplyCount, totalVisibleReplyBubbles])
  // A newly published bubble takes the typing bubble's place in the same frame; while the reply goes on, the typing
  // bubble comes back below it after the delay. When switching back into an already-running chat, show the typing
  // bubble immediately in place without replaying its entrance animation.
  const replySignature = `${visibleReply?.id}:${visibleReplyCount}`
  const settledReplySignatureRef = useRef<string | undefined>(undefined)
  if (waitingForReply && isHydratingMount) {
    settledReplySignatureRef.current = replySignature
  }
  const typingSettled = waitingForReply && settledReplySignatureRef.current === replySignature
  const typingRevealed = waitingForReply && !isStaggering && (typingSettled || typingRevealedAt === replySignature)
  const typingWasRevealed = useRef(false)
  // Each message starts a fresh wait, so a message sent while the assistant is still working is not rushed by the
  // bubble that was revealed for the one before it.
  useEffect(() => { typingWasRevealed.current = false }, [latestUserId])
  useEffect(() => {
    if (!waitingForReply) {
      settledReplySignatureRef.current = undefined
      typingWasRevealed.current = false
      return setTypingRevealedAt(undefined)
    }
    const reveal = () => {
      typingWasRevealed.current = true
      setTypingRevealedAt(replySignature)
    }
    if (settledReplySignatureRef.current === replySignature || isReducedMotion()) {
      reveal()
      return
    }
    // For a message just sent in this window, wait until the sent bubble has landed so Read gets
    // its full dwell before the typing indicator appears below it.
    const activeReceipt = latestUserId ? personalReceipts.get(latestUserId) : undefined
    if (!typingWasRevealed.current && activeReceipt && !activeReceipt.landed) {
      return
    }
    // The first bubble after a message waits out TYPING_FIRST_REVEAL_MS of visible time after landing;
    // one that follows another reply bubble comes TYPING_NEXT_REVEAL_MS after it.
    const delay = typingWasRevealed.current
      ? TYPING_NEXT_REVEAL_MS
      : activeReceipt?.landedAt !== undefined
        ? Math.max(0, activeReceipt.landedAt + TYPING_FIRST_REVEAL_MS - Date.now())
        : TYPING_FIRST_REVEAL_MS
    let timer: number | undefined
    const arm = () => {
      window.clearTimeout(timer)
      if (document.visibilityState !== "visible") return
      timer = window.setTimeout(reveal, delay)
    }
    arm()
    document.addEventListener("visibilitychange", arm)
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", arm) }
  }, [waitingForReply, replySignature, latestUserId, latestReceiptLandedAt])
  // When the wait ends without a new bubble, the typing row closes the way it opened instead of dropping the list at once.
  const typingShownFor = useRef<string | undefined>(undefined)
  const [, setTypingLeft] = useState(0)
  const typingLeaving = personalMode && !typingRevealed && typingShownFor.current === replySignature && !isReducedMotion()
  useLayoutEffect(() => {
    if (typingRevealed) typingShownFor.current = replySignature
    else if (!typingLeaving) typingShownFor.current = undefined
  })
  useEffect(() => {
    if (!typingLeaving) return
    const timer = window.setTimeout(() => {
      typingShownFor.current = undefined
      setTypingLeft((value) => value + 1)
    }, TYPING_LEAVE_MS)
    return () => window.clearTimeout(timer)
  }, [typingLeaving])
  const turnGap = personalMode ? personalTurnGap : turnGapRef.current
  const { layout, offsets } = useMemo(() => {
    const rows = layoutTurns(segments, heightsRef.current, turnGap, pendingPersonalReplies, -drift)
    const map = new Map<string, number>()
    for (let i = 0; i < rows.length; i++) map.set(rows[i]!.segment.id, rows[i]!.top)
    return { layout: rows, offsets: map }
  }, [segments, measured, turnGap, pendingPersonalReplies, drift])
  offsetsRef.current = offsets
  const layoutHeight = layout.length ? layout[layout.length - 1]!.top + layout[layout.length - 1]!.height : 0
  // A reply published by a timer mounts its row without a change to the turns, the viewport or a measurement; measure
  // it here so its estimated height is never painted.
  useLayoutEffect(() => {
    if (scrollRef.current) measureNewRows(scrollRef.current)
  }, [layout])
  const layoutHeightRef = useRef(layoutHeight)
  layoutHeightRef.current = layoutHeight
  const layoutOffset = layoutRef.current?.offsetTop ?? 32
  const visible = visibleTurnRange(
    layout,
    pinnedRef.current ? Math.max(0, layoutHeight - (viewport.height || 800)) : Math.max(0, viewport.top - layoutOffset),
    viewport.height || 800,
    TURN_OVERSCAN,
  )
  const observeTurn = useCallback((element: HTMLElement) => {
    const commit = () => {
      measureFrame.current = undefined
      const changes = [...pendingHeights.current].filter(([key, height]) => heightsRef.current.get(key) !== height)
      pendingHeights.current.clear()
      if (!changes.length) return
      const el = scrollRef.current
      if (el && !pinnedRef.current) pendingAnchor.current = firstVisibleRow(el)
      for (const [key, height] of changes) heightsRef.current.set(key, height)
      syncTurnGap()
      setMeasured((value) => value + 1)
    }
    const queue = (row: HTMLElement, measuredHeight?: number) => {
      const id = row.dataset.virtualTurnId
      if (!id) return
      pendingHeights.current.set(id, measuredHeight ?? row.offsetHeight)
      measureFrame.current ??= requestAnimationFrame(commit)
    }
    measureObserver.current ??= new ResizeObserver((entries) => {
      for (const entry of entries) {
        const blockSize = entry.borderBoxSize?.[0]?.blockSize
        queue(entry.target as HTMLElement, blockSize !== undefined ? Math.round(blockSize) : undefined)
      }
      // Outside a reply (or while a newly revealed Personal bubble is waiting to animate), lay out rows that changed
      // size before paint so they never overlap neighbors or jump a frame ahead of their receive motion. While a side
      // panel slides or the window resizes, every row on screen rewraps as the width changes, so this cannot wait for
      // the resize to settle, even during a reply.
      if ((!busyRef.current || pendingReceive.current || isWindowResizing()) && measureFrame.current !== undefined) {
        cancelAnimationFrame(measureFrame.current)
        flushSync(commit)
      }
      // Keep the tail pinned immediately while coalescing virtual-list height commits in rAF (never flushSync mid-stream).
      if (pinnedRef.current && !isWindowResizing()) {
        // scrollHeight also counts rows an animation has shifted down, which would send the list chasing them.
        const scroller = scrollRef.current, content = contentRef.current
        if (scroller && content) scroller.scrollTop = layoutBottom(content, scroller) - scroller.clientHeight
      }
    })
    measureObserver.current.observe(element)
    queue(element)
    return () => {
      measureObserver.current?.unobserve(element)
      if (element.dataset.virtualTurnId) pendingHeights.current.delete(element.dataset.virtualTurnId)
    }
  }, [])
  const visibleRows = layout.slice(visible.start, visible.end)
  for (const id of [focusedTurn.current, pendingAnchor.current?.id, heldTurn.current]) {
    const kept = id && layout.find((row) => row.segment.id === id)
    if (kept && !visibleRows.some((row) => row.segment.id === id)) {
      visibleRows.push(kept)
      visibleRows.sort((a, b) => a.index - b.index)
    }
  }

  // Between sending and the first token, and between model messages, nothing on screen
  // is live; keep a Thinking row so the turn never looks stalled.
  const awaitingModel = !personalMode && busy && (!tail ? !!activePromptId : tail.role === "user" || !hasLiveBlock(tail.blocks))
  const timeDividers = useMemo(
    () => personalMode ? personalTimeDividers(segments, !!historyBefore, pendingPersonalReplies) : undefined,
    [personalMode, segments, historyBefore, pendingPersonalReplies],
  )
  // A trailing tool group shows the wait in its own row instead (see ActivityGroup's pending).
  const awaitingInGroup = awaitingModel && tail?.role === "assistant" && endsInToolGroup(tail.blocks)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && (awaitingModel || waitingForReply) && pinnedRef.current) {
      el.scrollTop = contentRef.current ? Math.max(0, layoutBottom(contentRef.current, el) - el.clientHeight) : el.scrollHeight
    }
  }, [awaitingModel, waitingForReply, typingRevealed])

  // While following the bottom, growth outside the measured rows (the typing row opening, the composer overlay padding
  // changing height) keeps the newest message in view. The bottom is the column's layout edge: rows sliding into
  // place are translated and would stretch scrollHeight for the length of their animation.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content) return
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) el.scrollTop = layoutBottom(content, el) - el.clientHeight
      if (el.querySelector("[data-personal-working]")) recordWorkingOrigin()
    })
    observer.observe(content, { box: "border-box" })
    return () => observer.disconnect()
  }, [])

  // A message the person just sent in a Personal chat flies in from the composer. Until its row is mounted and
  // measured, the bubble stays hidden and the rows already on screen are held where they were painted.
  const sentUser = personalMode && lastUserIndex >= 0 ? segments[lastUserIndex] : undefined
  // A transcript that mounts after the send (the first message of a chat, or a session re-keyed once it gets its id)
  // never sees the id change, so a sent message that is not flying in is marked landed here.
  const flyingIds = useRef(new Set<string>())
  useEffect(() => {
    if (!personalMode || sentUser?.role !== "user") return
    const entry = personalReceipts.get(sentUser.id)
    if (!entry || entry.landed || flyingIds.current.has(sentUser.id) || pendingSend.current?.id === sentUser.id) return
    const now = Date.now()
    updateReceipt(sentUser.id, { landed: true, landedAt: entry.landedAt ?? now, readAt: entry.readAt ?? now })
  }, [personalMode, sentUser?.id, sentUser?.role, updateReceipt])
  const seenUserId = useRef(sentUser?.id)
  const pendingSend = useRef<{ id: string; scrollTop: number; origin: DOMRect; held: HTMLElement[]; timer: number; landed: () => void }>(undefined)
  useLayoutEffect(() => {
    if (!personalMode) return
    const el = scrollRef.current
    if (!el) return
    if (sentUser && sentUser.id !== seenUserId.current) {
      seenUserId.current = sentUser.id
      const composer = el.closest("[data-personal-conversation]")?.querySelector(".noa-agent-input")
      // A newly opened chat's last message is not one just sent.
      const justSent = sentUser.role === "user" && !!sentUser.sentAt && Date.now() - sentUser.sentAt < 3000
      if (justSent) {
        const id = sentUser.id
        // The receipt waits for the bubble to land, the way the reply side waits for the sent message to settle.
        const landed = () => {
          const current = personalReceipts.get(id)
          const now = Date.now()
          if (!current?.landed) updateReceipt(id, { landed: true, landedAt: current?.landedAt ?? now, readAt: current?.readAt ?? now })
        }
        if (!isReducedMotion() && composer) {
          const timer = window.setTimeout(() => {
            const pending = pendingSend.current
            if (pending?.id !== id) return
            pendingSend.current = undefined
            for (const row of pending.held) row.style.removeProperty("translate")
            el.querySelector<HTMLElement>(`[data-virtual-turn-id="${cssEscape(id)}"] [data-user-message-bubble]`)?.style.removeProperty("visibility")
            landed()
          }, 500)
          // Bubbles of the previous reply still waiting their turn are published by this commit, above the sent one. They
          // fade in once it has flown past them. The receive effect below has not counted them yet.
          const replyRow = visibleReply && el.querySelector(`[data-virtual-turn-id="${cssEscape(visibleReply.id)}"]`)
          if (replyRow && visibleReply.id === seenReply.current.id && wasPendingReplies.current.has(visibleReply.id)) {
            for (const late of [...replyRow.querySelectorAll<HTMLElement>(".noa-personal-received")].slice(seenReply.current.count)) {
              late.animate([{ opacity: 0 }, { opacity: 1 }], { delay: 110, duration: 160, easing: "ease-out", fill: "backwards" })
            }
          }
          pendingSend.current = { id, scrollTop: scrollBeforeCommit.current, origin: composer.getBoundingClientRect(), held: [], timer, landed }
        } else {
          landed()
        }
      }
    }
    const pending = pendingSend.current
    if (!pending) return
    const rows = [...el.querySelectorAll<HTMLElement>("[data-virtual-turn-id]")]
    const row = rows.find((item) => item.dataset.virtualTurnId === pending.id)
    const bubble = row?.querySelector<HTMLElement>("[data-user-message-bubble]")
    const others = rows.filter((item) => item !== row)
    const measuredHeight = heightsRef.current.get(pending.id)
    // Sent from more than a screen up, nothing painted before is still in view: make room for the message alone.
    const travelled = el.scrollTop - pending.scrollTop
    const shift = travelled > el.clientHeight ? (measuredHeight ?? 0) + PERSONAL_SPEAKER_GAP : travelled
    for (const item of pending.held) item.style.removeProperty("translate")
    const laidOutHeight = layout.find((item) => item.segment.id === pending.id)?.height
    if (!bubble || measuredHeight === undefined || laidOutHeight !== measuredHeight) {
      if (bubble) bubble.style.visibility = "hidden"
      for (const item of others) item.style.translate = `0px ${shift}px`
      pending.held = others
      return
    }
    pendingSend.current = undefined
    window.clearTimeout(pending.timer)
    bubble.style.removeProperty("visibility")
    // The flight replaces the row's fade-in.
    for (const animation of row!.querySelector(".noa-turn-item")?.getAnimations() ?? []) animation.finish()
    flyingIds.current.add(pending.id)
    let fallbackTimer: number | undefined
    const settle = () => {
      window.clearTimeout(fallbackTimer)
      flyingIds.current.delete(pending.id)
      pending.landed()
    }
    void animatePersonalSend(bubble, pending.origin, others.map((element) => ({ element, offset: shift })), {
      hasImages: Boolean(row?.querySelector("img")),
    }).then(settle)
    // The receipt cannot wait on an animation that never settles.
    fallbackTimer = window.setTimeout(settle, FLIGHT_SETTLE_FALLBACK_MS)
  })

  // A reply that just finished in a Personal chat grows out of the typing bubble, or springs in from the bottom-left.
  const seenReply = useRef<{ id?: string; count: number }>({ id: visibleReply?.id, count: visibleReplyCount })
  // Where the typing bubble rests, in scroll-content coordinates, so a reply can grow out of it. Read only once its
  // entrance has settled: mid-entrance it is shifted and scaled.
  const workingOrigin = useRef<{ left: number; top: number; width: number; height: number; layoutHeight: number } | undefined>(undefined)
  const recordWorkingOrigin = useCallback(() => {
    const el = scrollRef.current
    const bubble = el?.querySelector<HTMLElement>("[data-personal-working]")
    if (!el || !bubble || bubble.parentElement?.getAnimations({ subtree: true }).some((animation) => animation.playState === "running" && !(animation instanceof CSSAnimation && animation.effect?.getTiming().iterations === Infinity))) return
    const rect = bubble.getBoundingClientRect()
    workingOrigin.current = { left: rect.left, top: rect.top + el.scrollTop, width: rect.width, height: rect.height, layoutHeight: layoutHeightRef.current }
  }, [])
  const pendingReceive = useRef<{ id: string; fromIndex: number; scrollTop: number; origin?: DOMRect; held: HTMLElement[]; timer: number }>(undefined)
  const animatedRefsTurnIds = useRef(new Set<string>())
  useEffect(() => () => {
    if (pendingReceive.current) window.clearTimeout(pendingReceive.current.timer)
    if (pendingSend.current) window.clearTimeout(pendingSend.current.timer)
  }, [])
  useLayoutEffect(() => {
    if (!personalMode) return
    for (const id of inFlightPersonalReplies) wasPendingReplies.current.add(id)
    const el = scrollRef.current
    if (!el) return
    // This commit may already have moved the typing bubble; the place it was painted is the one recorded before.
    const resting = workingOrigin.current
    const origin = resting && new DOMRect(resting.left, resting.top - scrollBeforeCommit.current, resting.width, resting.height)
    const workingEl = waitingForReply ? el.querySelector<HTMLElement>("[data-personal-working]") : null
    if (!workingEl) workingOrigin.current = undefined
    else if (!workingOrigin.current || workingOrigin.current.layoutHeight !== layoutHeight) recordWorkingOrigin()
    const sameReply = visibleReply?.id === seenReply.current.id
    // Reference chips join a reply that is already on screen when its turn ends; they make room like a bubble does.
    const hasNewReferences = !!visibleReply && sameReply && !isStaggering && wasPendingReplies.current.has(visibleReply.id)
      && !animatedRefsTurnIds.current.has(visibleReply.id)
      && !!el.querySelector(`[data-virtual-turn-id="${cssEscape(visibleReply.id)}"] [data-bubble-references]`)
    // So does the error that ends a turn, in the typing bubble's place when the reply has nothing else to show.
    const errorKey = visibleReply?.error && !isStaggering ? `${visibleReply.id}:error` : undefined
    const hasNewError = !!errorKey && wasPendingReplies.current.has(visibleReply!.id) && !animatedRefsTurnIds.current.has(errorKey)
    const hasNewBubbles = !!visibleReply && (
      !sameReply
        ? visibleReplyCount > 0 || hasNewError
        : visibleReplyCount > seenReply.current.count || ((hasNewReferences || hasNewError) && !pendingReceive.current)
    )
    if (visibleReply && hasNewBubbles) {
      const fromIndex = sameReply ? seenReply.current.count : 0
      seenReply.current = { id: visibleReply.id, count: visibleReplyCount }
      const wasPending = wasPendingReplies.current.has(visibleReply.id)
      const continuation = Boolean(visibleReply.continuationOf)
      if (!inFlightPersonalReplies.has(visibleReply.id) && !isStaggering) wasPendingReplies.current.delete(visibleReply.id)
      if (inFlightPersonalReplies.size === 0 && !isStaggering) wasPendingReplies.current.clear()
      if (!workingEl) workingOrigin.current = undefined
      if (!isReducedMotion() && (wasPending || continuation) && (visibleReplyAtTail || continuation) && !isHydratingMount && !historyLoading) {
        if (pendingReceive.current) {
          for (const item of pendingReceive.current.held) item.style.removeProperty("visibility")
          window.clearTimeout(pendingReceive.current.timer)
        }
        const id = visibleReply.id
        const timer = window.setTimeout(() => {
          const current = pendingReceive.current
          if (current?.id !== id) return
          for (const item of current.held) item.style.removeProperty("visibility")
          pendingReceive.current = undefined
        }, 500)
        pendingReceive.current = {
          id,
          fromIndex,
          scrollTop: scrollBeforeCommit.current,
          origin: continuation ? undefined : origin,
          held: [],
          timer,
        }
      } else if (pendingReceive.current?.id === visibleReply.id) {
        for (const item of pendingReceive.current.held) item.style.removeProperty("visibility")
        window.clearTimeout(pendingReceive.current.timer)
        pendingReceive.current = undefined
      }
    } else if (visibleReply && !sameReply) {
      seenReply.current = { id: visibleReply.id, count: visibleReplyCount }
    }
    const pending = pendingReceive.current
    if (!pending) return
    const row = el.querySelector<HTMLElement>(`[data-virtual-turn-id="${cssEscape(pending.id)}"]`)
    const allBubbles = row ? [...row.querySelectorAll<HTMLElement>(".noa-personal-received")] : []
    const bubbles = allBubbles.slice(pending.fromIndex)
    const sources: HTMLElement[] = []
    let referenceNodes: HTMLElement[] = []
    if (row) {
      if (pending.fromIndex === 0) sources.push(...row.querySelectorAll<HTMLElement>("[data-personal-source]"))
      if (!isStaggering && !animatedRefsTurnIds.current.has(pending.id)) {
        referenceNodes = [...row.querySelectorAll<HTMLElement>("[data-bubble-references]")]
        sources.push(...referenceNodes)
      }
      if (errorKey && !animatedRefsTurnIds.current.has(errorKey)) sources.push(...row.querySelectorAll<HTMLElement>("[data-personal-error]"))
    }
    const measuredHeight = heightsRef.current.get(pending.id)
    const laidOutHeight = layout.find((item) => item.segment.id === pending.id)?.height
    const waitingForMeasure = measuredHeight === undefined
      || laidOutHeight !== measuredHeight
      || measuredHeight !== Math.round(row?.offsetHeight ?? 0)
    if (!row || waitingForMeasure) {
      for (const item of pending.held) item.style.removeProperty("visibility")
      const toHold = [...bubbles, ...sources]
      for (const item of toHold) item.style.visibility = "hidden"
      pending.held = toHold
      return
    }
    pendingReceive.current = undefined
    window.clearTimeout(pending.timer)
    for (const item of pending.held) item.style.removeProperty("visibility")
    if (!bubbles.length && !sources.length) return
    if (referenceNodes.length) animatedRefsTurnIds.current.add(pending.id)
    if (errorKey) animatedRefsTurnIds.current.add(errorKey)
    const shift = el.scrollTop - pending.scrollTop
    for (const animation of row.querySelector(".noa-turn-item")?.getAnimations() ?? []) animation.finish()
    // When a later bubble appends inside the same turn, slide earlier bubbles in that turn together with the rows above.
    const shifted: { element: HTMLElement; offset: number }[] = []
    if (shift) {
      for (const item of el.querySelectorAll<HTMLElement>("[data-virtual-turn-id]")) {
        if (item !== row) shifted.push({ element: item, offset: shift })
      }
      if (pending.fromIndex > 0) {
        const bubbleRows = row.querySelectorAll<HTMLElement>(".noa-personal-bubble-row")
        const count = Math.min(pending.fromIndex, bubbleRows.length)
        for (let i = 0; i < count; i++) shifted.push({ element: bubbleRows[i]!, offset: shift })
      }
    }
    animatePersonalReceive(bubbles, shifted, { origin: pending.origin, sources })
  })

  // The rail previews each prompt with the final answer of the reply that follows it.
  const railItems = useMemo<MessageRailItem[]>(() => {
    const items: MessageRailItem[] = []
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]!
      if (segment.role !== "user") continue
      const reply = nextPromptReply(segments, index)
      let preview = ""
      if (reply?.role === "assistant" && !pendingPersonalReplies.has(reply.id)) {
        const blocks = personalMode ? personalReplyContent(reply, reply.interrupted).blocks : reply.blocks
        for (let blockIndex = blocks.length - 1; blockIndex >= 0; blockIndex--) {
          const block = blocks[blockIndex]!
          if (block.kind !== "text") continue
          // The card clamps to three lines; copying only the head keeps streaming cheap.
          const start = block.text.search(/\S/)
          if (start === -1) continue
          preview = block.text.slice(start, start + 800).trimEnd()
          break
        }
      }
      const relay = relayed(segment.text)
      items.push({
        id: segment.id,
        label: firstLine(relay ? relay.kind === "activity" ? relay.lines.map((line) => `${line.title ?? ""}${line.text}`).join(" · ") : relay.text : segment.text) || "(No content)",
        preview,
      })
    }
    return items
  }, [segments, personalMode, pendingPersonalReplies])
  // Look up the visible prompt range without scanning the history on every scroll frame.
  const promptRows = useMemo(() => layout.filter(row => row.segment.role === "user"), [layout])
  const railTop = viewport.top - layoutOffset + 16
  const railBottom = viewport.top - layoutOffset + (viewport.height || 800)
  let railStart = firstRailRow(promptRows, row => row.top + row.height > railTop)
  let railEnd = firstRailRow(promptRows, row => row.top >= railBottom)
  if (railStart >= railEnd && promptRows.length) {
    // In a long answer, keep the most recent prompt (or the very first one) lit.
    railStart = Math.max(0, firstRailRow(promptRows, row => row.top > railTop) - 1)
    railEnd = railStart + 1
  }
  const activeRailIds = useMemo(
    () => promptRows.slice(railStart, railEnd).map(row => row.segment.id),
    [promptRows, railStart, railEnd],
  )

  const scrollToSegment = useEvent((id: string, behavior: ScrollBehavior) => {
    historyAnchor.current = undefined
    const scroller = scrollRef.current
    if (!scroller || !offsetsRef.current.has(id)) return
    settleDrift()
    pendingPrevious.current = undefined
    // A newer jump owns the viewport; older placement/flash work must stand down.
    const token = ++jumpToken.current
    jumping.current = false
    pinnedRef.current = false
    setShowJump(false)
    const targetTop = () => offsetsRef.current.get(id)! + (layoutRef.current?.offsetTop ?? 0)
    // Rows between here and the target were laid out from estimated heights. Anchoring the target lets the layout
    // pass mount and measure the rows around it before paint, and keeps it in place as their visuals load, until the
    // user scrolls.
    const place = (relativeTop: number) => {
      historyAnchor.current = { id, relativeTop, applied: true }
      scroller.scrollTop = targetTop() - relativeTop
      flushSync(() => setViewport({ top: scroller.scrollTop, height: scroller.clientHeight }))
    }
    // Glide over at most half a screen of rows that are already measured, not over every row in between.
    const lead = scroller.clientHeight / 2
    if (behavior === "smooth" && Math.abs(targetTop() - scroller.scrollTop) > lead) {
      place(scroller.scrollTop > targetTop() ? -lead : lead)
      historyAnchor.current = undefined
    }
    if (behavior !== "smooth" || Math.abs(targetTop() - scroller.scrollTop) < 1) place(0)
    else {
      const start = scroller.scrollTop
      const onEnd = () => {
        // The lead-in placement above reports its own scrollend late, before or just after the glide starts moving;
        // a list that has not moved yet or is still moving a frame later has not ended its glide.
        const at = scroller.scrollTop
        if (at === start) return
        requestAnimationFrame(() => {
          if (scroller.scrollTop !== at) return
          scroller.removeEventListener("scrollend", onEnd)
          if (token !== jumpToken.current) return
          jumping.current = false
          // Scroll to bottom or a send pinned the list while it glided; that scroll wins.
          if (!pinnedRef.current) place(0)
        })
      }
      jumping.current = true
      scroller.addEventListener("scrollend", onEnd)
      window.setTimeout(() => {
        if (token === jumpToken.current) jumping.current = false
        scroller.removeEventListener("scrollend", onEnd)
      }, 1200)
      scroller.scrollTo({ top: targetTop(), behavior })
    }
    const reduced = document.documentElement.dataset.reduceMotion === "true"
      || window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const deadline = performance.now() + 1500
    const flash = () => {
      if (token !== jumpToken.current) return
      const bubble = scrollRef.current?.querySelector<HTMLElement>(
        `[data-virtual-turn-id="${cssEscape(id)}"] [data-user-message-bubble]`,
      )
      if (bubble) {
        const resting = personalMode ? "var(--personal-sent-fill)" : "color-mix(in srgb, var(--accent-color) 8%, transparent)"
        const highlight = personalMode ? "color-mix(in srgb, var(--personal-sent-fill) 80%, black)" : "color-mix(in srgb, var(--accent-color) 26%, transparent)"
        bubble.animate([
          { backgroundColor: highlight },
          { backgroundColor: highlight, offset: 0.35 },
          { backgroundColor: resting },
        ], { duration: reduced ? 0 : 900, easing: "cubic-bezier(0.23, 1, 0.32, 1)" })
        return
      }
      if (performance.now() < deadline) requestAnimationFrame(flash)
    }
    requestAnimationFrame(flash)
  })

  const keyNavRef = useRef({ railItems, activeRailIds, historyBefore, onLoadEarlier: onLoadEarlier ? loadEarlierAtCurrentPosition : undefined, scrollToSegment })
  keyNavRef.current = { railItems, activeRailIds, historyBefore, onLoadEarlier: onLoadEarlier ? loadEarlierAtCurrentPosition : undefined, scrollToSegment }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || event.defaultPrevented || !["ArrowUp", "ArrowDown"].includes(event.key)) return
      const target = event.target instanceof Element ? event.target : null
      const composer = target?.matches('textarea[aria-label="Task instruction"]')
      if (target?.closest("[role=dialog], [role=menu], .noa-code-view") || document.querySelector("dialog[open]")) return
      if (!composer && target?.closest("input, textarea, select, [contenteditable]")) return
      if (target && target !== document.body && !composer && !target.closest(".noa-agent-scroll, .noa-message-rail")) return
      const { railItems: items, activeRailIds: activeIds, historyBefore: before, onLoadEarlier: loadEarlier, scrollToSegment: scrollTo } = keyNavRef.current
      const current = items.findIndex(item => item.id === activeIds[0])
      const next = current + (event.key === "ArrowUp" ? -1 : 1)
      if (next < 0 && before && loadEarlier) {
        event.preventDefault(); pendingPrevious.current = items[0]?.id; loadEarlier(); return
      }
      const item = items[next]
      if (!item) return
      event.preventDefault()
      scrollTo(item.id, "auto")
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  useLayoutEffect(() => {
    const id = pendingPrevious.current
    if (!id) return
    const index = railItems.findIndex(item => item.id === id)
    // Out of the commit: the jump renders its destination synchronously, which React cannot do inside an effect.
    if (index > 0) { pendingPrevious.current = undefined; queueMicrotask(() => scrollToSegment(railItems[index - 1]!.id, "auto")) }
  }, [turns])

  function renderSegment(segment: Segment, index: number) {
    const relay = segment.role === "user" ? relayed(segment.text) : undefined
    if (relay?.kind === "activity") {
      // In Personal chats the reply that follows names its source instead.
      if (personalMode && segments[index + 1]?.role === "assistant") return null
      return (
        <div role="status" aria-label="Thread activity" className="flex flex-col gap-bind text-chat-sm leading-5 text-[var(--text-tertiary)]">
          {relay.lines.map((line, i) => <p key={i} className="m-0 truncate">
            {line.id && onOpenThread ? <button type="button" onClick={() => onOpenThread(line.id!)} className="cursor-pointer font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline">{line.title}</button> : line.title}{line.text}
          </p>)}
        </div>
      )
    }
    if (segment.role === "user" && relay?.kind === "coordinator") {
      return (
        <div className="group/message flex flex-col items-end gap-bind">
          <span className="text-caption text-[var(--text-tertiary)]">From coordinator</span>
          <UserBubble text={relay.text} fold={!personalMode} />
          <MessageActions text={relay.text} kind="user" sentAt={personalMode ? undefined : segment.sentAt} />
        </div>
      )
    }
    if (segment.role === "user") {
      const { text: prose, paths } = splitReferences(segment.text)
      const { quote: leadingQuote, body: displayProse } = personalMode ? splitLeadingQuote(prose) : { quote: undefined, body: prose }
      const canInlineEdit = personalMode && Boolean(onInlineEdit) && index === lastUserIndex && !segment.images?.length && !paths.length && !segment.local
      const isEditingInline = canInlineEdit && !inlineEditBlocked && inlineEditId === segment.id
      const receipt = personalMode && index === lastUserIndex ? receipts.get(segment.id) : undefined
      const replyShown = segments.slice(index + 1).some(next => isPromptReply(next) && !pendingPersonalReplies.has(next.id))
      return (
        <div className="group/message flex flex-col items-end gap-bind">
          {segment.images?.length ? <MessageImages images={segment.images} onOpen={(items, imageIndex) => setPreview({ items, index: imageIndex })} /> : null}
          {paths.length > 0 && <MessageReferences paths={paths} onOpen={onOpenFile} />}
          {leadingQuote && !isEditingInline && (
            <div data-bubble-quote="" className="noa-bubble-quote">
              <span className="line-clamp-2">{leadingQuote}</span>
            </div>
          )}
          {displayProse && (
            <UserBubble
              text={isEditingInline ? prose : displayProse}
              fold={!personalMode}
              editing={isEditingInline}
              onSaveInlineEdit={canInlineEdit ? (nextText) => { setInlineEditId(undefined); void onInlineEdit?.(segment.id, nextText) } : undefined}
              onCancelInlineEdit={isEditingInline ? () => setInlineEditId(undefined) : undefined}
            />
          )}
          {receipt?.landed && receipt.readAt !== undefined && !isEditingInline && <PersonalReadReceipt readAt={receipt.readAt} hidden={replyShown || Boolean(receipt.dismissed)} />}
          {!isEditingInline && (
            <MessageActions
              text={prose}
              kind="user"
              // Personal chats date messages with dividers only, and omit coding-style rewind and user-side remember.
              sentAt={personalMode ? undefined : segment.sentAt}
              onRewind={!personalMode && onRewind && !segment.local ? () => onRewind(segment.id, segment.text, segment.images) : undefined}
              rewindBlocked={personalMode ? undefined : rewindBlocked}
              onEdit={
                index === lastUserIndex
                  ? canInlineEdit
                    ? () => setInlineEditId(segment.id)
                    : !personalMode && onEdit
                      ? () => onEdit(segment.text, segment.images)
                      : undefined
                  : undefined
              }
              editBlocked={canInlineEdit ? inlineEditBlocked : undefined}
              onRemember={!personalMode && onRemember && !busy ? () => onRemember(prose) : undefined}
            />
          )}
        </div>
      )
    }
    const active = busy && index === segments.length - 1
    const interrupted = segment.interrupted ?? (index === segments.length - 1 && !busy ? result?.interrupted : undefined)
    if (personalMode) {
      const sourcesAt = (at: number) => {
        const previous = segments[at - 1]
        const source = previous?.role === "user" ? relayed(previous.text) : undefined
        return source?.kind === "activity" ? source.lines.filter((line) => line.title) : undefined
      }
      const key = (lines?: { title?: string; id?: string }[]) => lines?.map((line) => line.id ?? line.title).join("\n") ?? ""
      // Only the first of consecutive updates from the same source names it.
      const own = segment.continuationOf ? undefined : sourcesAt(index)
      const sources = own?.length && segments[index - 2]?.role === "assistant" && key(sourcesAt(index - 2)) === key(own) ? undefined : own
      const live = inFlightPersonalReplies.has(segment.id)
      return (
        <PersonalReply
          segment={segment}
          live={live}
          interrupted={interrupted}
          sources={sources}
          maxBubbles={segment.id === visibleReply?.id && isStaggering ? visibleReplyCount : undefined}
          onOpenThread={onOpenThread}
          onRemember={!busy && onRemember ? stableRemember : undefined}
        />
      )
    }
    const hasTaskRef = Boolean(tasks?.length && segment.blocks.some((b) => b.kind === "subagent" || (b.kind === "tool" && (b.name === "Agent" || b.name === "Task" || tasks.some((t) => t.id === b.id || t.toolUseId === b.id)))))
    return (
      <AssistantSegment
        segment={segment}
        busy={active}
        durationMs={segment.durationMs ?? (index === segments.length - 1 && !busy ? result?.durationMs : undefined)}
        interrupted={interrupted}
        liveDiff={index === segments.length - 1 ? liveDiff : undefined}
        tasks={hasTaskRef ? tasks : undefined}
        onStopTask={onStopTask ? stableStopTask : undefined}
        onOpenTask={onOpenTask ? stableOpenTask : undefined}
        onTurnDiff={onTurnDiff ? stableTurnDiff : undefined}
        onTurnDiffAction={onTurnDiffAction ? stableTurnDiffAction : undefined}
        diffActionPending={diffActionPending}
        transcriptView={transcriptView}
        onRemember={onRemember ? stableRemember : undefined}
        onAddToPrompt={onAddToPrompt ? stableAddToPrompt : undefined}
        errorLive={index === segments.length - 1 && !busy}
        onRetry={index === segments.length - 1 && onRetry ? stableRetry : undefined}
      />
    )
  }

  // Only the marker that ends the conversation can be undone; once a message follows it, it is history.
  const lastTurn = turns.at(-1)
  const lastBlock = lastTurn?.role === "assistant" ? lastTurn.blocks.at(-1) : undefined
  const rewindMarkers = useMemo(() => ({ live: lastBlock?.kind === "rewind" ? lastBlock : undefined, blocked: rewindBlocked, onUndo: onUndoRewind }), [lastBlock, rewindBlocked, onUndoRewind])

  return (
    <VisualSession value={visualSession}><RewindMarkerContext value={rewindMarkers}><OutputContext value={outputContext}><div ref={transcriptRef} className="noa-transcript relative flex min-h-0 flex-1 flex-col">
    <div
      ref={scrollRef}
      onScroll={onScroll}
      onScrollEnd={onScrollEnd}
      onWheel={(event) => {
        if (event.target instanceof HTMLIFrameElement) {
          const id = event.target.closest<HTMLElement>("[data-virtual-turn-id]")?.dataset.virtualTurnId
          heldTurn.current = id
          // A wheel the visual scrolled by itself moves no transcript, so no scrollend comes to release the row.
          window.setTimeout(() => { if (!scrolling.current && heldTurn.current === id) heldTurn.current = undefined }, 150)
        }
        historyAnchor.current = undefined
        pendingPrevious.current = undefined
        releaseJump()
        if (event.deltaY < 0) userScrollAt.current = performance.now()
      }}
      onTouchMove={() => { historyAnchor.current = undefined; releaseJump(); userScrollAt.current = performance.now() }}
      onKeyDown={() => { historyAnchor.current = undefined; releaseJump(); userScrollAt.current = performance.now() }}
      onPointerDownCapture={(event) => {
        historyAnchor.current = undefined
        releaseJump()
        pendingPrevious.current = undefined
        userScrollAt.current = performance.now()
        userPointerDown.current = event.button === 0
        // Opening a section grows it downward from where it was clicked; following the bottom would push it up instead.
        if (event.target instanceof Element && event.target.closest("[aria-expanded]")) pinnedRef.current = false
      }}
      onMouseUp={captureSelection}
      onKeyUp={captureSelection}
      onFocusCapture={(event) => {
        const turn = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-virtual-turn-id]") : null
        if (turn?.dataset.virtualTurnId) focusedTurn.current = turn.dataset.virtualTurnId
      }}
      data-personal-chat={personalMode || undefined}
      className="noa-agent-scroll noa-scroll-fade relative flex-1 min-h-0 overflow-y-auto overscroll-contain"
    >
      {/* The rail is shown only when the centered column leaves enough room. */}
      <div ref={contentRef} className={`noa-conversation-column noa-transcript-column flex flex-col gap-[var(--transcript-block-gap)] ${personalMode ? "pt-16" : "pt-8"}`} style={{ "--noa-reading-measure": `${readingWidth}px`, paddingBottom: `calc(var(--composer-overlay, 0px) + ${personalMode ? 24 : 32}px)` } as CSSProperties}>
        {caption && <p className="m-0 self-center text-caption text-[var(--text-tertiary)]">{caption}</p>}
        {!!historyBefore && <button type="button" disabled={historyLoading} onClick={loadEarlierAtCurrentPosition} className="self-center rounded-lg px-3 py-2 text-caption text-[var(--text-secondary)]">{historyLoading ? "Loading earlier messages…" : "Load earlier messages"}</button>}
        <div ref={layoutRef} className="relative w-full gap-y-[var(--transcript-turn-gap)]" style={{ height: layoutHeight }}>
          {visibleRows.map((row, index) => {
            const at = timeDividers?.get(row.segment.id)
            const previous = visibleRows[index - 1]
            const joinsPrevious = personalMode && at === undefined
              && previous?.segment.role === "assistant" && row.segment.role === "assistant"
              && Boolean(previous.segment.continuationOf || row.segment.continuationOf)
              && Math.abs(row.top - previous.top - previous.height - personalTurnGap(previous.segment, row.segment)) < 0.01
            if (isHydratingMount) settledTurnIds.current.add(row.segment.id)
            const settledTurn = settledTurnIds.current.has(row.segment.id)
            return (
              <VirtualTurnRow key={row.segment.id} id={row.segment.id} top={row.top} observe={observeTurn} joinsPrevious={joinsPrevious}>
                <ErrorBoundary resetKey={row.segment.id}>
                  <div className="noa-turn-item noa-virtual-turn" {...(settledTurn ? { "data-settled": "" } : undefined)}>
                    {at !== undefined && <time dateTime={new Date(at).toISOString()} className="block pb-3 pt-3 text-center font-ui text-caption leading-4 text-[var(--text-secondary)]">{formatTimeDivider(at)}</time>}
                    {renderSegment(row.segment, row.index)}
                  </div>
                </ErrorBoundary>
              </VirtualTurnRow>
            )
          })}
        </div>

        {awaitingModel && !awaitingInGroup && <Working />}
        {(typingRevealed || typingLeaving) && <div className="noa-personal-typing-row" {...(typingLeaving ? { "data-leaving": "", "aria-hidden": true } : typingSettled ? { "data-settled": "" } : undefined)} {...(visibleReplyAtTail ? { "data-in-reply": "" } : undefined)} onAnimationEnd={recordWorkingOrigin}><Working personalMode activity={personalActivity} settled={typingSettled} /></div>}

        {!busy && result?.isError && !result.interrupted && onRetry && !SIGN_IN_ERROR.test(lastTurn?.role === "assistant" ? lastTurn.error ?? "" : "") && (personalMode || !(lastTurn?.role === "assistant" && lastTurn.error)) && (
          <div className="-mt-2 flex min-w-0 flex-wrap items-center gap-related text-chat-sm text-[var(--sidebar-text-muted,#898781)]">
            {!turns.some(turn => turn.role === "assistant" && turn.error) && <span className="text-[#C24444]">{personalMode ? "Couldn’t finish that reply." : "Finished with an error"}</span>}
            <button
              type="button"
              onClick={onRetry}
              className="noa-press flex h-6 items-center rounded-md px-2 text-caption text-[var(--accent-color)] first:-ml-2 hover:bg-[var(--fill-hover)]"
              title="Send the last message again"
            >
              {personalMode ? "Try again" : "Retry"}
            </button>
          </div>
        )}
      </div>

    </div>
      {!personalMode && <MessageRail key={sessionId ?? "new"} items={railItems} activeIds={activeRailIds} sessionId={sessionId} onJump={scrollToSegment} visible={showRail} />}
      {/* Scroll-to-bottom: a 32px round button that fades rather than mounts. */}
      <button
        type="button"
        aria-label="Scroll to bottom"
        aria-hidden={!showJump}
        tabIndex={showJump ? undefined : -1}
        onClick={jumpToBottom}
        data-show={showJump}
        className="noa-scroll-bottom noa-press"
      >
        {/* While the agent works the button shows working dots; hover swaps back to the arrow. */}
        {busy && <span className="noa-scroll-bottom-dots" aria-hidden="true"><span /><span /><span /></span>}
        <ArrowDown size="sm" className={busy ? "noa-scroll-bottom-arrow" : undefined} />
      </button>
      {selection && (
        <div ref={quoteMenuRef} className="noa-quote-popover absolute z-50 flex whitespace-nowrap rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] text-caption shadow-lg" style={{ left: selection.left, top: selection.top }} onMouseDown={event => event.preventDefault()}>
          {([["Quote selection", onQuote], ["Ask in side chat", onAskAside], ["Add to main prompt", onAddToPrompt]] as const).map(([label, action]) => action && (
            <button key={label} type="button" className="px-3 py-2" onClick={() => { action(selection.text); window.getSelection()?.removeAllRanges(); setSelection(undefined) }}>{label}</button>
          ))}
        </div>
      )}
      {preview && <Lightbox items={preview.items} index={preview.index} onIndex={(index) => setPreview({ ...preview, index })} onClose={() => setPreview(undefined)} />}
    </div></OutputContext></RewindMarkerContext></VisualSession>
  )
}

function MessageReferences({ paths, onOpen }: { paths: string[]; onOpen?: (path: string) => void }) {
  return (
    <div className="flex max-w-[70%] flex-wrap justify-end gap-related" aria-label="Referenced files">
      {paths.map((path) => (
        <button
          key={path}
          type="button"
          title={path}
          disabled={!onOpen}
          onClick={() => onOpen?.(path)}
          className="noa-press flex max-w-full items-center gap-bind rounded-md bg-[var(--fill-hover)] px-2 py-1 text-caption text-[var(--text-secondary)] enabled:hover:text-[var(--text-primary)]"
        >
          <FileText size="xs" className="shrink-0" aria-hidden="true" />
          <span className="truncate">{path}</span>
        </button>
      ))}
    </div>
  )
}

function MessageImages({ images, onOpen }: {
  images: ImageBlock[]
  onOpen: (items: LightboxItem[], index: number) => void
}) {
  const items = images.map((image, i) => ({
    src: `data:${image.source.media_type};base64,${image.source.data}`,
    alt: `Attached image ${i + 1}`,
  }))
  return (
    <div className="flex flex-wrap justify-end gap-related">
      {items.map((item, index) => (
        <button
          key={index}
          type="button"
          aria-label={`Open ${item.alt}`}
          onClick={() => onOpen(items, index)}
          className="cursor-zoom-in overflow-hidden rounded-xl border border-[var(--border-default)] noa-press"
        >
          <img src={item.src} alt={item.alt} className="max-h-56 max-w-64 object-contain" />
        </button>
      ))}
    </div>
  )
}

type AssistantSegmentData = {
  role: "assistant"
  id: string
  blocks: Block[]
  streaming: boolean
  startedAt?: number
  durationMs?: number
  interrupted?: boolean
  error?: string
  incomplete?: boolean
  continuationOf?: string
  hasContinuation?: boolean
  diff?: TurnDiff
}
type Segment = Extract<Turn, { role: "user" }> | AssistantSegmentData

type TurnLayoutRow = {
  segment: Segment
  index: number
  top: number
  height: number
}

function VirtualTurnRow({ id, top, observe, joinsPrevious, children }: {
  id: string
  top: number
  observe: (element: HTMLElement) => () => void
  joinsPrevious?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    return observe(element)
  }, [id, observe])
  return (
    <div ref={ref} data-virtual-turn-id={id} data-joins-personal-reply={joinsPrevious || undefined} className="absolute inset-x-0" style={{ top }}>
      {children}
    </div>
  )
}

// The topmost row on screen, so a layout change can be undone by scrolling it back to where it was painted.
function firstVisibleRow(scroller: HTMLElement): { id: string; top: number; scrollTop: number } | undefined {
  const bounds = scroller.getBoundingClientRect()
  let picked: { id: string; top: number } | undefined
  for (const item of scroller.querySelectorAll<HTMLElement>("[data-virtual-turn-id]")) {
    const rect = item.getBoundingClientRect()
    if (rect.bottom > bounds.top && rect.top < bounds.bottom && item.dataset.virtualTurnId && (!picked || rect.top < picked.top)) picked = { id: item.dataset.virtualTurnId, top: rect.top }
  }
  return picked && { ...picked, scrollTop: scroller.scrollTop }
}

// The bottom of the transcript column in its scroller, ignoring transforms that animations apply to its rows.
function layoutBottom(content: HTMLElement, scroller: HTMLElement): number {
  return content.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop
}


const PERSONAL_SPEAKER_GAP = 16
// Personal chats keep messages from one side close together and leave more room where the speaker changes.
function personalTurnGap(previous: Segment, next: Segment): number {
  return previous.role === next.role ? 4 : PERSONAL_SPEAKER_GAP
}

function layoutTurns(segments: Segment[], heights: Map<string, number>, gap: number | ((previous: Segment, next: Segment) => number), pendingReplies: ReadonlySet<string>, origin: number): TurnLayoutRow[] {
  let top = origin
  const rows: TurnLayoutRow[] = []
  for (const [index, segment] of segments.entries()) {
    // Unpublished replies have no row or gap. Measuring an empty row would move the pinned viewport twice.
    if (pendingReplies.has(segment.id)) continue
    const previous = rows.at(-1)
    if (previous) top += previous.height + (typeof gap === "number" ? gap : gap(previous.segment, segment))
    const height = heights.get(segment.id) ?? ESTIMATED_TURN_HEIGHT
    rows.push({ segment, index, top, height })
  }
  return rows
}

function firstRailRow(rows: TurnLayoutRow[], matches: (row: TurnLayoutRow) => boolean): number {
  let low = 0, high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (matches(rows[mid]!)) high = mid
    else low = mid + 1
  }
  return low
}

function visibleTurnRange(
  layout: TurnLayoutRow[],
  scrollTop: number,
  viewportHeight: number,
  overscan: number,
): { start: number; end: number } {
  if (!layout.length) return { start: 0, end: 0 }
  const top = Math.max(0, scrollTop)
  const bottom = top + Math.max(0, viewportHeight)
  let low = 0, high = layout.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (layout[mid]!.top + layout[mid]!.height < top) low = mid + 1
    else high = mid
  }
  const start = low
  high = layout.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (layout[mid]!.top < bottom) low = mid + 1
    else high = mid
  }
  const end = low
  return {
    start: Math.max(0, start - overscan),
    end: Math.min(layout.length, Math.max(start + 1, end) + overscan),
  }
}

function nextPromptReply(segments: Segment[], index: number): Segment | undefined {
  let next = segments[index + 1]
  while (next?.role === "assistant" && next.continuationOf) next = segments[++index + 1]
  return next?.role === "assistant" ? next : undefined
}

function earliest(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  return Math.min(a, b)
}

// Consecutive assistant turns after one user message form one reply. A segment
// whose source turns are all unchanged is reused, so memoized rows skip rendering.
type SegmentCache = Map<string, { sources: PersonalTimelineTurn[]; segment: AssistantSegmentData }>

function isMarker(turn: Extract<Turn, { role: "assistant" }>) {
  return turn.blocks.length > 0 && turn.blocks.every(block => block.kind === "rewind")
}

// An answer to the prompt it follows, as opposed to a rewind marker or late text that belongs to an earlier prompt.
function isPromptReply(segment: Segment) {
  return segment.role === "assistant"
    && !segment.continuationOf
    && !(segment.blocks.length > 0 && segment.blocks.every(block => block.kind === "rewind"))
}

function groupTurns(turns: PersonalTimelineTurn[], cache: SegmentCache): Segment[] {
  const segments: Segment[] = []
  const next: SegmentCache = new Map()
  for (let i = 0; i < turns.length;) {
    const first = turns[i++]!
    if (first.role === "user") {
      segments.push(first)
      continue
    }
    const group = [first]
    if (!isMarker(first)) {
      while (i < turns.length) {
        const turn = turns[i]!
        if (turn.role === "user" || isMarker(turn) || turn.continuationOf !== first.continuationOf) break
        group.push(turn)
        i++
      }
    }
    const cached = cache.get(first.id)
    const entry = cached && cached.sources.length === group.length && cached.sources.every((source, i) => source === group[i])
      ? cached : { sources: group, segment: mergeAssistantTurns(group) }
    next.set(first.id, entry)
    segments.push(entry.segment)
  }
  cache.clear()
  for (const [key, value] of next) cache.set(key, value)
  return segments
}

function mergeAssistantTurns(group: Extract<PersonalTimelineTurn, { role: "assistant" }>[]): AssistantSegmentData {
  const first = group[0]!
  if (group.length === 1) return first
  const segment: AssistantSegmentData = { role: "assistant", id: first.id, blocks: [], streaming: false, continuationOf: first.continuationOf }
  for (const turn of group) {
    for (const block of turn.blocks) segment.blocks.push(block)
    segment.hasContinuation ||= turn.hasContinuation
    segment.streaming ||= turn.streaming
    segment.startedAt = earliest(segment.startedAt, turn.startedAt)
    segment.durationMs = turn.durationMs ?? segment.durationMs
    segment.interrupted = turn.interrupted ?? segment.interrupted
    segment.error = turn.error ?? segment.error
    segment.incomplete = turn.incomplete ?? segment.incomplete
    segment.diff = turn.diff ?? segment.diff
  }
  return segment
}

export const PersonalThreads = createContext<ReadonlyMap<string, SessionSummary>>(new Map())

function PersonalThreadLinks({ links, onOpen }: { links: Map<string, string>; onOpen: (id: string) => void }) {
  const threads = use(PersonalThreads)
  // A thread first seen here starts as read, so only replies that arrive afterwards count as new.
  useEffect(() => {
    for (const id of links.keys()) {
      const thread = threads.get(id)
      if (thread && readStorage(`noa-agent.read-reply:${id}`) === null) writeStorage(`noa-agent.read-reply:${id}`, thread.lastReplyId ?? "none")
    }
  }, [links, threads])
  return <div data-personal-source="" className="flex max-w-full flex-col gap-bind ps-2 text-[length:var(--transcript-text-size)]">
    {[...links].map(([id, fallback]) => {
      const thread = threads.get(id)
      const title = thread?.title && !thread.title.startsWith("<personal-agent-dispatch") ? thread.title : fallback
      const read = readStorage(`noa-agent.read-reply:${id}`)
      const unread = thread?.lastReplyId && read !== null && read !== thread.lastReplyId
      const status = thread?.status === "waiting" ? "Needs you" : thread?.error ? "Failed" : unread ? "New reply" : null
      return <button key={id} data-personal-thread={id} type="button" title={title} onClick={() => onOpen(id)}
        className="flex min-h-8 max-w-full cursor-pointer items-center gap-bind rounded-lg px-2 text-start transition-colors hover:bg-[var(--fill-hover)] motion-reduce:transition-none">
        <svg aria-hidden width="11" height="14" viewBox="0 0 11 14" fill="none" className="shrink-0 translate-y-[5px] text-current opacity-25">
          <path d="M10 1.25H8.5C4.5 1.25 1.5 4.25 1.5 8.25V12.75" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <svg aria-hidden width="16" height="16" viewBox="0 0 1000 1000" fill="currentColor" className="shrink-0 translate-y-px"><path d="M898 475Q898 552 869 619.5Q840 687 788.5 738.5Q737 790 669.5 819Q602 848 525 848H181Q169 848 161 840.5Q153 833 152 822Q151 811 158 801L264 661Q256 671 257.5 682.5Q259 694 269 701Q268 701 250 684.5Q232 668 210 638Q189 609 170.5 567.5Q152 526 152 475Q152 395 181 327Q210 259 261.5 208.5Q313 158 380.5 130Q448 102 525 102Q602 102 669.5 131Q737 160 788.5 211.5Q840 263 869 330.5Q898 398 898 475ZM839 475Q839 410 815 353Q791 296 747.5 252.5Q704 209 647 185Q590 161 525 161Q460 161 403 184Q346 207 302.5 249.5Q259 292 235 349.5Q211 407 211 475Q211 513 225.5 546Q240 579 258 604Q276 629 290.5 642.5Q305 656 305 656Q315 663 316.5 675Q318 687 310 696L205 836Q212 827 210.5 816Q209 805 201 797Q193 789 181 789H525Q590 789 647 765Q704 741 747.5 697.5Q791 654 815 597Q839 540 839 475Z" /></svg>
        <span className="truncate">{title}</span>
        {status && <span className="shrink-0 text-[var(--text-secondary)]">· <span className={status === "New reply" ? "text-[light-dark(#2166ad,#80baff)]" : undefined}>{status}</span></span>}
      </button>
    })}
  </div>
}

function personalReplyContent(segment: AssistantSegmentData, interrupted?: boolean, live = false) {
  const links = new Map<string, string>()
  for (const block of segment.blocks) {
    if (block.kind !== "tool" || block.status !== "done" || !block.output || !/^mcp__personal_coding__coding_(dispatch_task|send_followup)$/.test(block.name)) continue
    try {
      const result = JSON.parse(block.output)
      if (result?.ok && typeof result.sessionId === "string" && result.sessionId) {
        links.set(result.sessionId, String(result.title || block.input.prompt || result.project).replace(/\s+/g, " ").slice(0, 80))
      }
    } catch { /* Incomplete tool output has no usable thread reference. */ }
  }
  // Show every completed non-empty text block as its own bubble, both live and after reload.
  // A stop or failure hides only the text it cut off; bubbles already delivered stay.
  const lastCall = segment.blocks.findLastIndex(block => block.kind === "tool" && block.name !== "Hook" && block.name !== "ShowWidget")
  const complete = !interrupted && !segment.incomplete && !segment.error
  const blocks = segment.blocks.filter((block) => {
    if (block.kind === "tool") return block.name === "ShowWidget" && block.status === "done" && typeof block.input.widget_code === "string" && !!block.input.widget_code
    return block.kind === "text" && block.done !== false && !block.cutOff && !!block.text.trim()
  })
  const tool = segment.blocks[lastCall]
  const toolStatus = !live && complete && !segment.hasContinuation && !blocks.some(block => block.kind === "text") && tool?.kind === "tool" ? tool.status : undefined
  const receipt = toolStatus === "done" ? "Done." : toolStatus === "error" ? "The action couldn’t be completed." : undefined
  return { blocks, links, receipt: links.size && toolStatus === "done" ? undefined : receipt, receiptAt: receipt && tool?.kind === "tool" ? tool.sentAt : undefined }
}

function personalTimeDividers(segments: Segment[], hasOlderMessages: boolean, pendingReplies: ReadonlySet<string>) {
  const dividers = new Map<string, number>()
  let previous: number | undefined
  for (const segment of segments) {
    const times: (number | undefined)[] = []
    if (segment.role === "user") {
      if (relayed(segment.text)?.kind === "activity") continue
      times.push(segment.sentAt)
    } else {
      if (pendingReplies.has(segment.id)) continue
      const { blocks, receiptAt } = personalReplyContent(segment, segment.interrupted)
      for (const block of blocks) {
        if (block.kind === "text" || block.kind === "tool") times.push(block.sentAt)
      }
      times.push(receiptAt)
    }
    const knownTimes = times.filter((at): at is number => at !== undefined && Number.isFinite(at))
    const first = knownTimes[0]
    if (first === undefined) continue
    if (previous === undefined ? !hasOlderMessages : first - previous > 30 * 60_000 || new Date(first).toDateString() !== new Date(previous).toDateString()) {
      dividers.set(segment.id, first)
    }
    previous = knownTimes.at(-1)
  }
  return dividers
}

function formatTimeDivider(at: number, now = new Date()): string {
  const date = new Date(at)
  const timeOptions: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" }
  const time = date.toLocaleTimeString(undefined, timeOptions)
  if (date.toDateString() === now.toDateString()) return time
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7)
  if (date >= monday && date < now) return `${date.toLocaleDateString(undefined, { weekday: "long" })} ${time}`
  return date.toLocaleString(undefined, { month: "short", day: "numeric", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric", ...timeOptions })
}

type PersonalRefChip = { glyph: string; label: string }

function personalReplyReferences(blocks: Block[]): PersonalRefChip[] {
  const seen = new Set<string>()
  const chips: PersonalRefChip[] = []
  for (const block of blocks) {
    if (block.kind !== "tool" || block.name === "Hook" || block.name === "ShowWidget") continue
    const lower = block.name.toLowerCase()
    let chip: PersonalRefChip | undefined
    if (lower.includes("calendar")) chip = { glyph: "📅", label: "Calendar" }
    else if (lower.includes("mail")) chip = { glyph: "✉️", label: "Mail" }
    else if (lower.includes("reminder") || lower.includes("schedule")) chip = { glyph: "⏰", label: "Reminders" }
    else if (lower.includes("contact")) chip = { glyph: "👤", label: "Contacts" }
    else if (lower.includes("browser")) chip = { glyph: "🌐", label: "Browser" }
    else if (lower.includes("coding")) chip = { glyph: "💻", label: "Coding" }
    else if (lower.includes("websearch") || lower.includes("webfetch") || lower.includes("search")) chip = { glyph: "🔍", label: "Web" }
    else if (lower.includes("note") || lower.includes("obsidian")) chip = { glyph: "📝", label: "Notes" }
    if (chip && !seen.has(chip.label)) {
      seen.add(chip.label)
      chips.push(chip)
    }
  }
  return chips
}

function PersonalMessageGroup({
  messages,
  live,
  references,
  source,
  onRemember,
  firstGroup,
  lastGroup,
}: {
  messages: string[]
  live: boolean
  firstGroup: boolean
  lastGroup: boolean
  references?: PersonalRefChip[]
  source?: ReactNode
  onRemember?: (text: string) => void
}) {
  return (
    <div data-response className="noa-personal-reply flex w-fit min-w-0 flex-col items-start">
      <div data-response-content className="flex min-w-0 max-w-full flex-col items-start gap-bind">
        {messages.map((message, index) => {
          const card = contextCardFor(message)
          const emojiOnly = !card && isEmojiOnlyMessage(message)
          return (
            <div key={index} className="noa-personal-bubble-row relative flex w-fit max-w-full items-end">
              <div
                {...(emojiOnly ? { "data-emoji-only": "" } : undefined)}
                data-personal-join-head={firstGroup && index === 0 && !card && !emojiOnly || undefined}
                data-personal-join-tail={lastGroup && index === messages.length - 1 && !card && !emojiOnly || undefined}
                className="noa-personal-received noa-response-text"
              >
                {card ?? <Markdown text={message} />}
              </div>
              {!live && <MessageActions text={message} onRemember={onRemember ? () => onRemember(message) : undefined} />}
            </div>
          )
        })}
      </div>
      {!!references?.length && (
        <div data-bubble-references="" className="noa-bubble-references">
          {references.map((chip) => (
            <span key={chip.label} className="noa-bubble-ref-chip">
              <span aria-hidden="true" className="noa-bubble-ref-glyph">{chip.glyph}</span>
              <span>{chip.label}</span>
            </span>
          ))}
        </div>
      )}
      {source}
    </div>
  )
}

const PersonalReply = memo(function PersonalReply({ segment, live = false, interrupted, sources, maxBubbles, onOpenThread, onRemember }: {
  segment: AssistantSegmentData
  live?: boolean
  interrupted?: boolean
  // Threads whose update this reply answers.
  sources?: { title?: string; id?: string }[]
  // Caps revealed bubbles while a multi-bubble burst is pacing in one by one.
  maxBubbles?: number
  onOpenThread?: (id: string) => void
  onRemember?: (text: string) => void
}) {
  const { blocks, receipt, links } = personalReplyContent(segment, interrupted, live)
  const references = useMemo(() => personalReplyReferences(segment.blocks).filter(ref => !links.size || ref.label !== "Coding"), [segment.blocks, links.size])
  const revealing = maxBubbles !== undefined
  let remaining = maxBubbles ?? Number.POSITIVE_INFINITY
  const items: ReactNode[] = []
  if (links.size && onOpenThread) items.push(<PersonalThreadLinks key="threads" links={links} onOpen={onOpenThread} />)
  let messages: string[] = []
  // The source sits right under the first bubble, aligned with its text.
  let source: ReactNode = !!sources?.length && (
    <p data-personal-source="" className="m-0 ps-3 text-caption text-[var(--text-tertiary)]">
      From {sources!.map((line, i) => <Fragment key={i}>{i > 0 && " · "}{line.id && onOpenThread
        ? <button type="button" onClick={() => onOpenThread(line.id!)} className="cursor-pointer underline underline-offset-2 hover:text-[var(--text-secondary)]">{line.title}</button>
        : line.title}</Fragment>)}
    </p>
  )
  function addMessageGroup(isFinalGroup: boolean) {
    if (!messages.length) return
    const groupMessages = messages
    const groupSource = source
    source = false
    const settledFinal = isFinalGroup && !revealing
    items.push(
      <PersonalMessageGroup
        key={items.length}
        messages={groupMessages}
        live={live || revealing}
        firstGroup={!items.length}
        lastGroup={settledFinal && !references.length && !groupSource && !receipt && !segment.error}
        references={settledFinal && !live ? references : undefined}
        source={groupSource}
        onRemember={onRemember}
      />,
    )
    messages = []
  }
  for (const block of blocks) {
    if (block.kind === "text") {
      if (remaining <= 0) break
      const cleaned = stripAnsi(block.text)
      const parts = contextCardFor(cleaned) ? [cleaned] : splitPersonalParagraphs(cleaned)
      const slice = parts.slice(0, remaining)
      messages.push(...slice)
      remaining -= slice.length
      continue
    }
    if (remaining <= 0) break
    addMessageGroup(false)
    if (block.kind === "tool") items.push(<ToolCard key={items.length} block={block} />)
  }
  addMessageGroup(true)
  const showReceipt = Boolean(receipt && remaining > 0)
  if (!items.length && !showReceipt && !segment.error) return null
  return (
    <div className="flex min-w-0 flex-col items-start gap-bind">
      {items}
      {showReceipt && <div role="status" className="noa-personal-received noa-response-text"><Markdown text={receipt!} /></div>}
      {!revealing && segment.error && <div data-personal-error=""><AssistantError text={segment.error} /></div>}
    </div>
  )
})

function AssistantError({ text }: { text: string }) {
  return <div role="alert" className="flex items-start gap-related text-chat-sm text-[#C24444]"><AlertTriangle size="sm" className="shrink-0" /><span className="whitespace-pre-wrap break-words">{text}</span></div>
}

function TurnError({ text, live, onRetry }: { text: string; live: boolean; onRetry?: () => void }) {
  const copy = describeError(text)
  return live
    ? <ErrorCard headline={copy.headline} hint={copy.hint} icon={copy.icon} details={text} onRetry={copy.retry ? onRetry : undefined} />
    : <ErrorMarker headline={copy.headline} icon={copy.icon} details={text} />
}

// Tool calls and reasoning fold into one "Worked for" row; the final answer stays visible.
const AssistantSegment = memo(AssistantSegmentView)
function AssistantSegmentView({ segment, busy, durationMs, interrupted, liveDiff, tasks, onStopTask, onOpenTask, onTurnDiff, onTurnDiffAction, diffActionPending, transcriptView = "normal", onRemember, onAddToPrompt, errorLive = false, onRetry }: {
  segment: AssistantSegmentData
  busy: boolean
  durationMs?: number
  interrupted?: boolean
  liveDiff?: TurnDiff
  tasks?: AgentTask[]
  onStopTask?: (id: string) => void
  onOpenTask?: (id?: string) => void
  onTurnDiff?: (diff: TurnDiff, path?: string) => void
  onTurnDiffAction?: (diff: TurnDiff, action: "undo" | "reapply") => void
  diffActionPending?: number
  transcriptView?: AppSettings["appearance"]["transcriptView"]
  onRemember?: (text: string) => void
  onAddToPrompt?: (text: string) => void
  // The last turn, not yet followed by another message: its error shows as a card with the way out.
  errorLive?: boolean
  onRetry?: () => void
}) {
  const isFocus = transcriptView === "focus"
  const isVerbose = transcriptView === "verbose"
  const showThinking = transcriptView === "thinking" || transcriptView === "verbose"
  const { runs, trackedTaskIds, hasActivity, finalTextIndex, lastActivityIndex } = useMemo(() => {
    const units = groupActivityBlocks(segment.blocks)
    const runs = groupActivityRuns(units)
    const trackedTaskIds = new Set<string>()
    for (const block of segment.blocks) if (block.kind === "subagent") trackedTaskIds.add(block.taskId)
    let hasActivity = false
    let finalTextIndex = -1
    let lastActivityIndex = -1
    for (let i = 0; i < runs.length; i++) {
      const k = runs[i]!.kind
      if (k === "text") finalTextIndex = i
      if (k === "activity" || k === "standalone" || k === "agents" || k === "subagents") {
        hasActivity = true
        lastActivityIndex = i
      }
    }
    return { runs, trackedTaskIds, hasActivity, finalTextIndex, lastActivityIndex }
  }, [segment.blocks])
  // The turn stays live between model messages (tool runs, the wait for the next reply), so
  // the working divider follows the turn rather than whichever message is streaming.
  const working = busy || segment.streaming
  const pending = busy && !hasLiveBlock(segment.blocks)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!working) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [working])
  const finalRun = finalTextIndex > lastActivityIndex ? runs[finalTextIndex] : undefined
  const finalTextStarted = finalRun?.kind === "text" && finalRun.block.text.trim().length > 0
  const [finalStartedAt, setFinalStartedAt] = useState<number>()
  useEffect(() => {
    if (!working) return
    // Text is the final answer only while nothing follows it; commentary followed by more tool calls resumes the work.
    if (finalTextStarted && finalStartedAt === undefined) setFinalStartedAt(Date.now())
    else if (!finalTextStarted && finalStartedAt !== undefined) setFinalStartedAt(undefined)
  }, [working, finalTextStarted, finalStartedAt])
  // The divider stays where it is for the whole turn; once the answer starts it stops at the work time.
  const workDivider = working && hasActivity && segment.startedAt !== undefined
    ? { durationMs: Math.max(0, (finalStartedAt ?? now) - segment.startedAt), live: finalStartedAt === undefined }
    : undefined
  // Everything that happened before the final answer collapses into one disclosure. Noa's
  // protocol has no final-channel flag, so the last text run is the final answer.
  const finalIndex = finalTextIndex
  // Without a final-channel marker, fold automatically only after the turn ends.
  // In Thinking mode, keep turns with reasoning expanded while still folding tool-only turns.
  const preFinalRuns = finalIndex > 0 ? runs.slice(0, finalIndex) : []
  const hasPreFinalThinking = preFinalRuns.some(
    run => run.kind === "activity" && run.blocks.some(block => block.kind === "thinking"),
  )
  const canCollapse = !isVerbose && !(showThinking && hasPreFinalThinking) && !busy && !segment.streaming && !interrupted && !segment.error && !segment.incomplete && finalIndex > 0 && preFinalRuns.some(run => run.kind !== "status")
  const collapsedCount = finalIndex > 0
    ? runs.reduce(
        (count, run, index) => index === finalIndex
          ? count
          : count + (run.kind === "activity" || run.kind === "agents" || run.kind === "subagents" ? run.blocks.length : run.kind === "text" || run.kind === "standalone" ? 1 : 0),
        0,
      )
    : 0
  const [activityCollapsed, setActivityCollapsed] = useState(canCollapse)
  const activityToggled = useRef(false)
  const prevTranscriptView = useRef(transcriptView)
  useEffect(() => {
    if (prevTranscriptView.current !== transcriptView) {
      prevTranscriptView.current = transcriptView
      activityToggled.current = false
      setActivityCollapsed(canCollapse)
      return
    }
    if (!activityToggled.current) setActivityCollapsed(canCollapse)
  }, [canCollapse, transcriptView])
  function toggleActivity() {
    activityToggled.current = true
    setActivityCollapsed((collapsed) => !collapsed)
  }
  // A turn that cannot fold (stopped, or no final answer yet) keeps the inline worked-for divider.
  const lastActivity = lastActivityIndex
  const workedForBefore = lastActivity === -1
    ? -1
    : runs.findIndex((run, index) => index > lastActivity && run.kind === "text")
  const displayDuration = durationMs ?? (
    finalStartedAt !== undefined && segment.startedAt !== undefined
      ? Math.max(0, finalStartedAt - segment.startedAt)
      : undefined
  )

  const blockIndexes = new Map<Block, number>()
  segment.blocks.forEach((block, index) => blockIndexes.set(block, index))

  function streamKeyFor(block: Block) {
    return `${segment.id}:${blockIndexes.get(block) ?? -1}`
  }

  function renderText(run: Extract<ActivityRun, { kind: "text" }>, index: number, workedFor?: ReactNode) {
    return (
      <div key={index} data-response className="group/message flex flex-col gap-bind">
        {workedFor}
        <div data-response-content><BlockView
          block={run.block}
          streaming={segment.streaming && run.block === segment.blocks[segment.blocks.length - 1]}
          streamKey={streamKeyFor(run.block)}
        /></div>
        {!busy && !segment.streaming && !interrupted && !segment.error && !segment.incomplete && index === finalTextIndex && (
          <MessageActions text={run.block.text} complete={run.block.done ?? true} onRemember={onRemember ? () => onRemember(run.block.text) : undefined} onAddToPrompt={onAddToPrompt ? () => onAddToPrompt(run.block.text) : undefined} />
        )}
      </div>
    )
  }

  // Only the newest todo list stays expanded; earlier snapshots stay folded.
  const latestTodo = segment.blocks.findLast((block): block is ToolBlock => block.kind === "tool" && TODO_TOOLS.includes(block.name))

  function renderStandalone(block: ToolBlock, index: number | string) {
    return <ToolCard key={`standalone-${index}`} block={block} active={busy} defaultOpen={!!block.images?.length || block.name === "Agent" || block.name === "Task" || block.name === "Hook" || block.name === "ExitPlanMode" || block.name === "AskUserQuestion" || block === latestTodo} tasks={tasks} task={tasks?.find(task => task.id === block.id || task.toolUseId === block.id)} onStopTask={onStopTask} onOpenTask={onOpenTask} />
  }

  function renderSubagents(run: Extract<ActivityRun, { kind: "subagents" }>, index: number, runningOnly = false) {
    const members = [...new Map(run.blocks.filter(block => !runningOnly || block.status === "running" && tasks?.some(task => task.id === block.taskId && task.status === "running")).map(block => [block.taskId, { id: block.taskId, description: block.description }])).values()]
    return <SubagentStatus key={`subagents-${index}`} members={members} status={run.blocks[0]!.status} onOpenTask={onOpenTask} />
  }

  const turnDiff = segment.diff && onTurnDiff
    ? (
        <TurnDiffCard
          diff={segment.diff}
          onOpen={(path) => onTurnDiff(segment.diff!, path)}
          onAction={onTurnDiffAction ? (action) => onTurnDiffAction(segment.diff!, action) : undefined}
          pending={diffActionPending !== undefined && diffActionPending === segment.diff.turnIndex}
        />
      )
    : null

  if (isFocus) {
    // Keep prompts, the final reply and a single activity summary. Interactive or failed work
    // must stay reachable, even if the user suppresses ordinary intermediate output.
    const completed = !working && finalIndex >= 0 && (finalTextStarted || !!segment.error || interrupted)
    const stepCount = segment.blocks.filter(block => block.kind === "tool").length
    return (
      <div data-focus-transcript="" className="group flex flex-col gap-[var(--transcript-block-gap)]">
        {(working || hasActivity || finalIndex > 0) && (
          <WorkedFor durationMs={working ? workDivider?.durationMs : displayDuration} stepCount={stepCount} interrupted={interrupted} collapsed={false} live={working} />
        )}
        {runs.map((run, index) => {
          if (run.kind === "text" && completed && index === finalIndex) return renderText(run, index)
          if (run.kind === "status") return <StatusBlock key={index} block={run.block} />
          if (run.kind === "standalone" && (run.block.status === "error" || ["AskUserQuestion", "ExitPlanMode", "ShowWidget"].includes(run.block.name))) return renderStandalone(run.block, index)
          if (run.kind === "activity" || run.kind === "agents") {
            return run.blocks.flatMap((block, offset) => block.kind === "tool" && block.status === "error" ? [renderStandalone(block, `${index}-${offset}`)] : [])
          }
          if (run.kind === "subagents" && working) return renderSubagents(run, index, true)
          return null
        })}
        {turnDiff}
        {segment.error && <TurnError text={segment.error} live={errorLive} onRetry={onRetry} />}
      </div>
    )
  }

  if (canCollapse && activityCollapsed) {
    // Children sit in the same slots, with the same keys, as in the expanded view below, so toggling keeps the
    // visible items mounted; a remounted visual would reload and grow in again.
    return (
      <div className="group flex flex-col gap-[var(--transcript-block-gap)]">
        <WorkedFor
          durationMs={durationMs}
          count={durationMs === undefined ? collapsedCount : undefined}
          collapsed
          onToggle={toggleActivity}
        />
        {null}
        {runs.map((run, i) => i === finalIndex ? renderText(run as Extract<ActivityRun, { kind: "text" }>, i) : run.kind === "status" ? <StatusBlock key={i} block={run.block} /> : run.kind === "subagents" ? renderSubagents(run, i, true) : run.kind === "agents" && run.blocks.some(block => tasks?.some(task => task.status === "running" && (task.id === block.id || task.toolUseId === block.id))) ? <SubagentActivity key={`agents-${i}`} blocks={run.blocks} tasks={tasks} trackedTaskIds={trackedTaskIds} onOpenTask={onOpenTask} /> : run.kind === "standalone" && (run.block.name === "ExitPlanMode" || run.block.name === "ShowWidget" || tasks?.some(task => task.status === "running" && (task.id === run.block.id || task.toolUseId === run.block.id))) ? renderStandalone(run.block, i) : null)}
        {null}
        {null}
        {turnDiff}
      </div>
    )
  }

  return (
    <div className="group flex flex-col gap-[var(--transcript-block-gap)]">
      {canCollapse && (
        <WorkedFor
          durationMs={durationMs}
          count={durationMs === undefined ? collapsedCount : undefined}
          collapsed={false}
          onToggle={toggleActivity}
        />
      )}
      {workDivider && <WorkedFor durationMs={workDivider.durationMs} live={workDivider.live} collapsed={false} />}
      {runs.map((run, index) => {
        const workedFor = !canCollapse && !working && index === workedForBefore && displayDuration !== undefined
          ? <WorkedFor durationMs={displayDuration} interrupted={interrupted} collapsed={false} />
          : null
        if (run.kind === "text") return renderText(run, index, workedFor)
        if (run.kind === "status") return <StatusBlock key={index} block={run.block} />
        if (run.kind === "standalone") return renderStandalone(run.block, index)
        if (run.kind === "subagents") return renderSubagents(run, index)
        if (run.kind === "agents") return <SubagentActivity key={`agents-${index}`} blocks={run.blocks} tasks={tasks} trackedTaskIds={trackedTaskIds} onOpenTask={onOpenTask} verbose={isVerbose} />
        if (showThinking && !isVerbose && run.blocks.some(b => b.kind === "thinking") && run.blocks.some(b => b.kind === "tool")) {
          // In Thinking mode, keep reasoning visible inline while keeping tool groups collapsed.
          const parts: ((ToolBlock | ThinkingBlockData)[])[] = []
          for (const block of run.blocks) {
            const last = parts.at(-1)
            if (block.kind === "thinking" || !last || last[0]?.kind === "thinking") parts.push([block])
            else last.push(block)
          }
          return parts.map((part, partIndex) =>
            part[0]?.kind === "thinking" ? (
              <ThinkingActivity key={`${index}-thinking-${partIndex}`} block={part[0]} expanded />
            ) : (
              <ActivityGroup
                key={`${index}-tools-${partIndex}`}
                blocks={part}
                pending={pending && index === runs.length - 1 && partIndex === parts.length - 1}
                tasks={tasks}
                onStopTask={onStopTask}
                onOpenTask={onOpenTask}
                verbose={false}
                showThinking={false}
              />
            ),
          )
        }
        return (
          <ActivityGroup
            key={index}
            blocks={run.blocks}
            pending={pending && index === runs.length - 1}
            tasks={tasks}
            onStopTask={onStopTask}
            onOpenTask={onOpenTask}
            verbose={isVerbose}
            showThinking={showThinking}
          />
        )
      })}
      {!canCollapse && durationMs !== undefined && workedForBefore === -1 && lastActivity !== -1 && (
        <WorkedFor durationMs={durationMs} interrupted={interrupted} collapsed={false} />
      )}
      {busy && liveDiff && !segment.diff && (
        <LiveDiffSummary diff={liveDiff} onOpen={() => onTurnDiff?.(liveDiff)} />
      )}
      {turnDiff}
      {interrupted && !hasActivity && <WorkedFor durationMs={durationMs} interrupted collapsed={false} />}
      {segment.error && <TurnError text={segment.error} live={errorLive} onRetry={onRetry} />}
    </div>
  )
}

// One collapsible summary per run of reasoning and tool calls, an
// agent-activity group. The body stays folded unless the user opens it.
const ActivityGroup = memo(function ActivityGroup({ blocks, pending, tasks, onStopTask, onOpenTask, verbose = false, showThinking = verbose }: {
  blocks: (ToolBlock | ThinkingBlockData)[]
  // The turn is waiting on the model after this group; the row keeps the wait instead of a new line below it.
  pending?: boolean
  tasks?: AgentTask[]
  onStopTask?: (id: string) => void
  onOpenTask?: (id?: string) => void
  verbose?: boolean
  showThinking?: boolean
}) {
  const [open, setOpen] = useState(verbose)
  const prevVerbose = useRef(verbose)
  useEffect(() => {
    if (prevVerbose.current === verbose) return
    prevVerbose.current = verbose
    setOpen(verbose)
  }, [verbose])
  const activityRef = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  useLayoutEffect(() => {
    const element = activityRef.current
    if (open && following.current && element) element.scrollTop = element.scrollHeight
  }, [open, blocks.length])
  const liveBlock = blocks.findLast(
    (block) => block.kind === "thinking" ? !block.done : block.status === "running",
  )
  const live = liveBlock !== undefined || !!pending
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  const { threadTitle } = use(OutputContext)
  const tools = blocks.filter((block): block is ToolBlock => block.kind === "tool")
  const summary = toolActivitySummary(tools)
  // The heading summarises what the group did; a failed call says so on its own row.
  const completedLabel = summary?.label || "Worked"
  const liveLabel = liveBlock?.kind === "thinking" || (!liveBlock && pending)
    ? "Thinking"
    : liveBlock?.kind === "tool"
      ? labelForTool(liveBlock, now, threadTitle)
      : completedLabel
  const SummaryIcon =
    summary?.kind === "edits" ? Edit2
      : summary?.kind === "images" ? Photo
        : summary?.kind === "commands" ? Terminal
          : summary?.kind === "reads" ? BookOpen
            : summary?.kind === "web" ? Search
              : Tool
  const liveTool = liveBlock?.kind === "tool" ? liveBlock : undefined
  const liveStep = liveTool ? toolShellSteps(liveTool)?.at(-1) : undefined
  const HeaderIcon = liveTool ? toolIcon(liveTool, liveStep) : SummaryIcon
  const headerAnimated = liveTool ? toolAnimatedIcon(liveTool, liveStep) : summaryAnimatedIcon(summary?.kind)

  if (!tools.length) return <>{blocks.map((block, index) => block.kind === "thinking" ? <ThinkingActivity key={index} block={block} expanded={showThinking} /> : null)}</>

  return (
    <div className="not-prose" data-work-activity={live ? "live" : "done"}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="group/activity relative inline-flex max-w-full min-w-0 cursor-pointer items-center gap-bind p-0 text-left text-[length:var(--font-text-md-size)] font-normal leading-5 text-[var(--text-secondary)] select-none hover:text-[var(--text-primary,#2D2D2B)]"
      >
        <span className="inline-flex min-w-0 items-center gap-related">
          {live && liveLabel === "Thinking"
            ? <WorkingOrb size={16} />
            : <AnimatedToolIcon icon={<HeaderIcon size="sm" className="shrink-0" aria-hidden="true" />} animated={headerAnimated} active={live} size={16} />}
          <span className={`min-w-0 truncate ${live ? "noa-shimmer" : ""}`}>{live ? liveLabel : completedLabel}</span>
        </span>
        <ChevronRight size="xs" className={`shrink-0 opacity-0 transition-[transform,opacity] duration-300 group-hover/activity:opacity-100 group-focus-visible/activity:opacity-100 ${open ? "rotate-90" : ""}`} />
      </button>
      <Collapsible open={open}>
        {() => (
          <div ref={activityRef} onScroll={(event) => { const e = event.currentTarget; following.current = e.scrollHeight - e.clientHeight - e.scrollTop <= 24 }} className={`noa-activity-list ms-2 mt-2 flex flex-col gap-bind overflow-x-hidden border-l border-[var(--divider-subtle)] ps-3 pe-1 focus-visible:outline-auto ${verbose ? "" : "noa-activity-scroll noa-scroll-fade [--edge-fade-distance:24px] max-h-56 overflow-y-auto overscroll-contain"}`} role="region" aria-label="Tool activity" tabIndex={open ? 0 : -1}>
            {blocks.flatMap((block, i) => {
              if (block.kind === "thinking") return [<ThinkingActivity key={`thinking-${i}`} block={block} expanded={showThinking} />]
              // A command that only reads, searches or lists shows one row per action once it finishes;
              // while it runs, the group heading names the action instead.
              if (block.status === "running" && toolShellSteps(block)) return []
              return toolRowSteps(block).map((step, s) => (
                <ToolCard
                  key={`tool-${block.id}-${i}-${s}`}
                  block={block}
                  step={step}
                  tasks={tasks}
                  task={tasks?.find((candidate) => candidate.id === block.id || candidate.toolUseId === block.id)}
                  defaultOpen={false}
                  onStopTask={onStopTask}
                  onOpenTask={onOpenTask}
                />
              ))
            })}
          </div>
        )}
      </Collapsible>
    </div>
  )
})

// What is visibly moving; a message that has started but shown nothing yet still counts as waiting.
function hasLiveBlock(blocks: Block[]): boolean {
  return blocks.some(block =>
    block.kind === "text" ? block.done === false && block.text.trim().length > 0
    : block.kind === "thinking" ? !block.done
      : block.kind === "tool" ? block.status === "running"
        : block.kind === "compaction" ? block.status === "running"
          : block.kind === "retry" ? !block.done
            : false)
}

// Mirrors when AssistantSegment renders its last run as an ActivityGroup summary row.
function endsInToolGroup(blocks: Block[]): boolean {
  const last = groupActivityRuns(groupActivityBlocks(blocks)).at(-1)
  return last?.kind === "activity" && last.blocks.some(block => block.kind === "tool")
}

function labelForTool(block: ToolBlock, now = Date.now(), threadTitle?: (id: string) => string | undefined): string {
  // A file action names what it is doing, without a timer.
  const step = toolShellSteps(block)?.at(-1)
  if (step) {
    const active = shellStepActiveLabel(step)
    return `${active.action} ${active.detail}`
  }
  const label = toolActivityLabel(block, threadTitle)
  const base = label.detail ? `${label.action} ${label.detail}` : label.action
  const elapsed = block.name === "Bash" && block.status === "running" ? toolElapsedMs(block, now) : undefined
  return elapsed === undefined ? base : `${base} for ${formatElapsed(elapsed)}`
}

function WorkedFor({ durationMs, count, stepCount, interrupted, collapsed, live, onToggle }: {
  durationMs?: number
  count?: number
  stepCount?: number
  interrupted?: boolean
  collapsed: boolean
  live?: boolean
  onToggle?: () => void
}) {
  const label = live
    ? durationMs === undefined || durationMs < 1000 ? "Working" : `Working for ${formatDuration(durationMs)}`
    : durationMs !== undefined
      ? interrupted ? `You stopped after ${formatDuration(durationMs)}` : `Worked for ${formatDuration(durationMs)}`
      : stepCount !== undefined && stepCount > 0 ? `${stepCount} ${stepCount === 1 ? "step" : "steps"}`
      : count !== undefined ? `${count} previous ${count === 1 ? "message" : "messages"}` : "Activity"
  if (!onToggle) {
    return (
      <div data-work-divider="" className="flex w-full min-h-0 flex-col items-start gap-related text-[length:var(--font-text-md-size)] tabular-nums text-[var(--sidebar-text-muted)]">
        <span className="whitespace-nowrap">{label}</span>
        <span className="h-px w-full bg-[var(--divider-subtle)] opacity-65" aria-hidden="true" />
      </div>
    )
  }
  return (
    <button
      data-work-divider=""
      type="button"
      aria-expanded={!collapsed}
      onClick={onToggle}
      className="group/worked flex w-full min-h-0 flex-col items-start gap-related rounded-md p-0 text-left text-[length:var(--font-text-md-size)] tabular-nums text-[var(--sidebar-text-muted)] hover:text-[var(--text-primary)]"
    >
      <span className="flex items-center gap-bind whitespace-nowrap">
        {label}
        <ChevronRight size="xs" className={`opacity-0 transition-[transform,opacity] duration-150 group-hover/worked:opacity-100 group-focus-visible/worked:opacity-100 ${collapsed ? "" : "rotate-90"}`} />
      </span>
      <span className="h-px w-full bg-[var(--divider-subtle)] opacity-65" aria-hidden="true" />
    </button>
  )
}

const RELAY_CHILD_RE = /<child-session-output nonce="([0-9a-f]{32})" untrusted="true">\n[^\n]*\n([\s\S]*)\n<\/child-session-output nonce="\1">/
const RELAY_COORD_RE = /<coordinator-context nonce="([0-9a-f]{32})" untrusted="true">\n[^\n]*\n([\s\S]*)\n<\/coordinator-context nonce="\1">/
const RELAY_THREAD_RE = /^- "(.*?)" \(([0-9a-f-]{36})\)/

// Fold long message content while keeping the toggle inside the bubble.
// Messages between a project's coordinator and its threads carry framing the user did not write; show what they say.
function relayed(text: string): { kind: "activity"; lines: { title?: string; id?: string; text: string }[] } | { kind: "coordinator"; text: string } | undefined {
  if (text.charCodeAt(0) !== 60) return undefined // Fast-path: does not start with '<'
  if (text.startsWith("<project-activity>")) {
    const content = text.match(RELAY_CHILD_RE)?.[2]
    return content === undefined ? undefined : { kind: "activity", lines: content.split("\n").map((line) => {
      const thread = line.match(RELAY_THREAD_RE)
      const rest = (thread ? line.slice(thread[0].length) : line).replace(/ https?:\/\/\S+/g, "")
      return thread ? { title: thread[1]!, id: thread[2]!, text: rest } : { text: rest }
    }).filter((line) => line.title || line.text) }
  }
  if (text.startsWith("<project-session-instructions")) {
    const content = text.match(RELAY_COORD_RE)?.[2]
    return content === undefined ? undefined : { kind: "coordinator", text: content }
  }
}

export function UserBubble({
  text,
  fold = true,
  editing = false,
  onSaveInlineEdit,
  onCancelInlineEdit,
}: {
  text: string
  fold?: boolean
  editing?: boolean
  onSaveInlineEdit?: (nextText: string) => void
  onCancelInlineEdit?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const fontRef = useRef<HTMLSpanElement>(null)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const [long, setLong] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState(text)
  useEffect(() => {
    if (!editing) return
    setDraft(text)
    requestAnimationFrame(() => {
      const ta = editorRef.current
      if (!ta) return
      ta.focus()
      ta.setSelectionRange(ta.value.length, ta.value.length)
      ta.style.height = "auto"
      ta.style.height = `${Math.min(260, ta.scrollHeight)}px`
    })
  }, [editing, text])
  useEffect(() => {
    if (!fold || editing) { setLong(false); return }
    const el = ref.current?.querySelector<HTMLElement>(".noa-output-markdown")
    if (!el) return
    const measure = () => {
      // Measure while folded: expanded content has no max-height to compare against.
      if (!expanded) setLong(el.scrollHeight > el.clientHeight + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [expanded, fold, text, editing])
  const folded = fold && long && !expanded
  const emojiOnly = !folded && !editing && isEmojiOnlyMessage(text)
  useUserBubbleWidth(ref, fontRef, text, (!fold || expanded) && !emojiOnly && !editing)
  if (editing) {
    const trimmed = draft.trim()
    const canSave = Boolean(trimmed && trimmed !== text.trim())
    const commit = () => { if (canSave) onSaveInlineEdit?.(trimmed) }
    return (
      <div
        ref={ref}
        data-user-message-bubble=""
        data-bubble-editing=""
        className="noa-user-message-bubble noa-bubble-inline-editor relative min-w-[220px] max-w-[85%] rounded-[18px] px-4 py-3 text-[length:var(--font-text-md-size)] leading-[var(--font-text-md-line-height)]"
      >
        <textarea
          ref={editorRef}
          value={draft}
          rows={1}
          aria-label="Edit message"
          onChange={(event) => {
            setDraft(event.target.value)
            event.target.style.height = "auto"
            event.target.style.height = `${Math.min(260, event.target.scrollHeight)}px`
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault()
              onCancelInlineEdit?.()
              return
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              commit()
            }
          }}
          className="block w-full resize-none bg-transparent text-inherit outline-none placeholder:opacity-60"
        />
        <div className="mt-2 flex flex-wrap items-center justify-end gap-related">
          <button
            type="button"
            onClick={() => onCancelInlineEdit?.()}
            className="cursor-pointer rounded-full px-3 py-1 text-caption opacity-80 transition-opacity hover:opacity-100"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={commit}
            className="cursor-pointer rounded-full bg-[color-mix(in_srgb,currentColor_16%,transparent)] px-3 py-1 text-caption font-medium transition-opacity hover:bg-[color-mix(in_srgb,currentColor_24%,transparent)] disabled:cursor-default disabled:opacity-40"
          >
            Send
          </button>
        </div>
      </div>
    )
  }
  return (
    <div
      ref={ref}
      data-user-message-bubble=""
      {...(emojiOnly ? { "data-emoji-only": "" } : undefined)}
      className="noa-user-message-bubble noa-selectable relative min-w-0 max-w-[85%] whitespace-pre-wrap break-words rounded-[10px] px-3 py-2 text-[length:var(--font-text-md-size)] leading-[var(--font-text-md-line-height)]"
    >
      <span ref={fontRef} aria-hidden="true" className="pointer-events-none invisible absolute w-max whitespace-nowrap">Mm&#27721;</span>
      <Markdown text={text} preserveUserText className={!fold || expanded ? undefined : `noa-user-message-clamped overflow-hidden ${folded ? "[mask-image:linear-gradient(to_bottom,black_calc(100%_-_3rem),transparent)]" : ""}`} />
      {fold && long && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="-mx-2 mt-1 block rounded-md px-2 py-1 text-start hover:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)]"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  )
}

function firstLine(text: string): string {
  const start = text.search(/\S/)
  if (start === -1) return ""
  const head = text.slice(start, start + 400)
  const newline = head.indexOf("\n")
  return (newline === -1 ? head : head.slice(0, newline)).trimEnd()
}

function cssEscape(value: string): string {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(value) : value.replace(/"/g, '\\"')
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

type PersonalTypingActivity = { glyph: string; label: string }

const DEFAULT_PERSONAL_ACTIVITY: PersonalTypingActivity = { glyph: "💭", label: "Thinking" }

function personalActivityForTool(name: string): PersonalTypingActivity {
  const lower = name.toLowerCase()
  if (lower.includes("calendar")) return { glyph: "📅", label: "Checking calendar" }
  if (lower.includes("mail")) return { glyph: "✉️", label: "Checking mail" }
  if (lower.includes("reminder") || lower.includes("schedule")) return { glyph: "⏰", label: "Checking reminders" }
  if (lower.includes("contact")) return { glyph: "👤", label: "Checking contacts" }
  if (lower.includes("browser")) return { glyph: "🌐", label: "Browsing" }
  if (lower.includes("coding")) return { glyph: "💻", label: "Working on code" }
  if (lower.includes("websearch") || lower.includes("webfetch") || lower.includes("search") || lower === "grep" || lower === "glob") {
    return { glyph: "🔍", label: "Looking that up" }
  }
  if (lower.includes("note") || lower.includes("obsidian") || lower === "read" || lower === "write" || lower === "edit") {
    return { glyph: "📝", label: "Checking notes" }
  }
  return DEFAULT_PERSONAL_ACTIVITY
}

function personalTypingActivity(segments: Segment[], pending: Set<string>): PersonalTypingActivity {
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i]!
    if (segment.role !== "assistant" || !pending.has(segment.id)) continue
    for (let j = segment.blocks.length - 1; j >= 0; j--) {
      const block = segment.blocks[j]!
      if (block.kind === "tool" && block.status === "running") {
        return personalActivityForTool(block.name)
      }
      if (block.kind === "retry" && !block.done) return { glyph: "⏳", label: "Busy, retrying" }
    }
  }
  return DEFAULT_PERSONAL_ACTIVITY
}

const TOOL_GLYPH_DELAY_MS = 150
const TOOL_GLYPH_MIN_DWELL_MS = 450
// Natural conversational pacing anchored to sent-bubble landing: ~0.85s before Read appears,
// ~1.25s visible dwell on Read before the typing bubble appears below it (at ~2.1s, while Read
// remains visible), and ~1.5–2.2s of typing dwell before the first reply bubble lands.
const READ_RECEIPT_DELAY_MS = 850
const TYPING_FIRST_REVEAL_MS = 2100
const TYPING_NEXT_REVEAL_MS = 850
const FIRST_REPLY_MIN_HOLD_MS = 3600
const FIRST_REPLY_MAX_HOLD_MS = 4300
// Matches noa-typing-row-close.
const TYPING_LEAVE_MS = 180
// Longer than the send flight, so it only lands a receipt whose flight never settled.
const FLIGHT_SETTLE_FALLBACK_MS = 1000

function PersonalReadReceipt({ readAt, hidden }: { readAt: number; hidden: boolean }) {
  // Mounted collapsed, then shown after a short natural beat so Read feels human rather than instant.
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    if (isReducedMotion()) {
      setEntered(true)
      return
    }
    let inner = 0
    let outer = 0
    const timer = window.setTimeout(() => {
      outer = requestAnimationFrame(() => { inner = requestAnimationFrame(() => setEntered(true)) })
    }, READ_RECEIPT_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [])
  const time = new Date(readAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return (
    <div className="noa-personal-receipt" {...(entered && !hidden ? { "data-shown": "" } : undefined)} role="status">
      <div className="noa-personal-receipt-clip">
        <div className="noa-personal-receipt-content">
          <span>Read {time}</span>
        </div>
      </div>
    </div>
  )
}

function PersonalTypingBubble({ activity, settled = false }: { activity?: PersonalTypingActivity; settled?: boolean }) {
  const target = activity ?? DEFAULT_PERSONAL_ACTIVITY
  const [shown, setShown] = useState<PersonalTypingActivity>(() => (settled ? target : DEFAULT_PERSONAL_ACTIVITY))
  const shownAt = useRef(settled ? Date.now() : 0)
  // Only the first activity after a settled (hydrated) mount skips the entry delay; later tool switches pace normally.
  const skipFirstDelay = useRef(settled)

  useEffect(() => {
    if (target.glyph === shown.glyph) {
      if (target.label !== shown.label) setShown(target)
      return
    }
    if (skipFirstDelay.current && shown.glyph === DEFAULT_PERSONAL_ACTIVITY.glyph) {
      skipFirstDelay.current = false
      shownAt.current = Date.now()
      setShown(target)
      return
    }
    const enteringTool = shown.glyph === DEFAULT_PERSONAL_ACTIVITY.glyph && target.glyph !== DEFAULT_PERSONAL_ACTIVITY.glyph
    const remainingDwell = shown.glyph === DEFAULT_PERSONAL_ACTIVITY.glyph
      ? 0
      : Math.max(0, TOOL_GLYPH_MIN_DWELL_MS - (Date.now() - shownAt.current))
    const delay = enteringTool ? TOOL_GLYPH_DELAY_MS : remainingDwell
    const timer = window.setTimeout(() => {
      shownAt.current = Date.now()
      setShown(target)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [target.glyph, target.label, shown.glyph, shown.label])

  const hasToolNote = shown.glyph !== DEFAULT_PERSONAL_ACTIVITY.glyph
  return <div
    role="status"
    aria-label={shown.label}
    title={shown.label}
    data-personal-working=""
    {...(hasToolNote ? { "data-working-note": "" } : undefined)}
    className="noa-personal-typing"
  >
    <span key={shown.glyph} className="noa-personal-typing-glyph" aria-hidden="true">{shown.glyph}</span>
    {hasToolNote && <span key={shown.label} className="noa-personal-typing-label">{shown.label}</span>}
    <span className="noa-personal-typing-dots" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
    {!hasToolNote && <span className="sr-only">{shown.label}</span>}
  </div>
}

export function Working({ personalMode = false, activity, settled = false }: { personalMode?: boolean; activity?: PersonalTypingActivity; settled?: boolean } = {}) {
  if (personalMode) return <PersonalTypingBubble activity={activity} settled={settled} />
  // Sits outside the turn items, so it carries the conversation typeface itself to match the rows above.
  return <div
    className="flex items-center gap-related text-[length:var(--font-text-md-size)] leading-5 text-[var(--text-tertiary)]"
    style={{ fontFamily: "var(--font-content, var(--font-ui))" }}
  >
    <WorkingOrb size={16} />
    <span className="noa-shimmer">Thinking</span>
  </div>
}

// Today shows the time, the past week the weekday and time, anything older the date and time.
function formatSentAt(sentAt: number, now = new Date()): string {
  const date = new Date(sentAt)
  const time: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" }
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const days = Math.round((startOfDay(date) - startOfDay(now)) / 864e5)
  if (days >= 0) return date.toLocaleString(undefined, time)
  if (days < 0 && days > -7) return date.toLocaleString(undefined, { ...time, weekday: "long" })
  return date.toLocaleString(undefined, { ...time, month: "short", day: "numeric" })
}

function MessageActions({ text, kind = "assistant", onEdit, editBlocked, onRewind, rewindBlocked, complete = true, sentAt, onRemember, onAddToPrompt }: {
  text: string
  onRemember?: () => void
  onAddToPrompt?: () => void
  kind?: "user" | "assistant"
  onRewind?: () => void
  rewindBlocked?: string
  onEdit?: () => void
  editBlocked?: string
  complete?: boolean
  sentAt?: number
}) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  if (!text || !complete) return null
  const iconSize: IconSize = "sm"
  const copyLabel = kind === "user" ? "Copy message" : "Copy response"
  return (
    <div className={`${kind === "assistant" ? "-ml-1 mt-1 min-h-6 gap-bind" : "mx-1 items-center gap-related"} noa-message-actions flex leading-4 opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100`}>
      {kind === "user" && sentAt !== undefined && <time dateTime={new Date(sentAt).toISOString()} className="text-caption text-[var(--text-tertiary)]">{formatSentAt(sentAt)}</time>}
      <div className={kind === "user" ? "flex items-center" : "contents"}>
      <button
        type="button"
        onClick={async event => {
          try {
            if (kind === "assistant") {
              const target = event.currentTarget.closest(".noa-personal-bubble-row")?.querySelector<HTMLElement>(".noa-personal-received")
                ?? event.currentTarget.closest("[data-response]")?.querySelector<HTMLElement>("[data-response-content]")
                ?? null
              await copyContent(target, text)
            } else await navigator.clipboard.writeText(text)
          } catch { setCopyError(true); return }
          setCopyError(false)
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        }}
        className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary,#5D5D5D)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary,#2D2D2B)] noa-press"
        aria-label={copied ? "Copied" : copyLabel}
        title={copied ? "Copied" : copyLabel}
      >
        {copied ? <Check size={iconSize} /> : <Copy size={iconSize} />}
      </button>
      {copyError && <span role="status" className="self-center text-caption text-[#C24444]">Could not copy. Try again.</span>}
      {onRemember && (
        <button
          type="button"
          onClick={onRemember}
          className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary,#5D5D5D)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary,#2D2D2B)] noa-press"
          aria-label="Remember this"
          title="Remember this"
        >
          <Bookmark size={iconSize} />
        </button>
      )}
      {onAddToPrompt && (
        <button
          type="button"
          onClick={onAddToPrompt}
          className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary,#5D5D5D)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary,#2D2D2B)] noa-press"
          aria-label="Add to main prompt"
          title="Add to main prompt"
        >
          <MessageCircle size={iconSize} />
        </button>
      )}
      {onRewind && <RewindButton blocked={rewindBlocked} onClick={onRewind} size={iconSize} />}
      {onEdit && (
        <button
          type="button"
          disabled={Boolean(editBlocked)}
          onClick={onEdit}
          className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary,#5D5D5D)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary,#2D2D2B)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent noa-press"
          aria-label="Edit message"
          title={editBlocked ?? "Edit message"}
        >
          <Edit2 size={iconSize} />
        </button>
      )}
      </div>
    </div>
  )
}

// Providers often deliver text as bursts of small deltas, the bursts seconds apart. Reveal at the
// stream's average arrival rate, but never faster than lets the buffer last 1.2x the longest gap
// seen, counting the current wait as a gap, so the text slows through the wait for the next burst
// instead of racing ahead and stopping. For the first second the rate is unknown and the reveal
// starts slow; a short initial hold builds a cushion.
const REVEAL_MIN_CPS = 15
const REVEAL_MAX_CPS = 300
const REVEAL_HOLD_CHARS = 30
const REVEAL_HOLD_MS = 600
const REVEAL_MIN_CUSHION_MS = 500
const REVEAL_RATE_FLOOR_MS = 1000
// The buffer never holds more than this much text, so lag stays bounded on a fast stream.
const REVEAL_MAX_LAG_MS = 4000
// Speed changes ease in over this time constant, so a new clump never causes a jump.
const REVEAL_RATE_SMOOTH_MS = 300
// After the stream ends the rest keeps the current speed, going faster only to finish within this time.
const REVEAL_FLUSH_MS = 4000
// A row that remounts later (virtual list) must not replay an answer it already revealed.
const FRESH_TEXT_MS = 15_000
const revealedTexts = new Set<string>()

type RevealPace = { shown: number; arrived: number; frame: number; last: number; rate: number; carry: number; flush: number; first: number; lastArrival: number; arrivals: number; received: number; maxGap: number }
// A finished turn folds into a different layout, and the virtual list can remount a row mid-stream;
// both remount the answer, so its reveal progress lives here and the new instance carries on.
const revealPaces = new Map<string, RevealPace>()

function PacedMarkdown({ text, streaming, fresh, streamKey }: { text: string; streaming?: boolean; fresh: boolean; streamKey?: string }) {
  const reduceMotion = typeof document !== "undefined" && (document.documentElement.dataset.reduceMotion === "true" || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  const replay = fresh && !(streamKey && revealedTexts.has(streamKey))
  const pace = useRef<RevealPace | null>(null)
  if (!pace.current) {
    // Resume only a reveal that has seen live text and is still live or was running a moment ago (a remount,
    // not a return to the conversation later); text present at mount counts as arrived only when it is live.
    const saved = streamKey ? revealPaces.get(streamKey) : undefined
    const start = streaming || replay ? 0 : text.length
    pace.current = saved?.arrivals && (streaming || performance.now() - saved.last < 1000) ? saved : { shown: start, arrived: streaming ? 0 : text.length, frame: 0, last: 0, rate: 0, carry: 0, flush: 0, first: 0, lastArrival: 0, arrivals: 0, received: 0, maxGap: 0 }
    if (streamKey) {
      revealPaces.set(streamKey, pace.current)
      // Entries leave once revealed; this only bounds ones a stopped stream never finished.
      if (revealPaces.size > 200) revealPaces.delete(revealPaces.keys().next().value!)
    }
  }
  const [shown, setShown] = useState(pace.current.shown)
  const textRef = useRef(text)
  textRef.current = text
  const streamingRef = useRef(streaming)
  streamingRef.current = streaming
  useEffect(() => {
    const p = pace.current!
    if (reduceMotion || (p.shown > text.length)) { p.shown = text.length; setShown(text.length); return }
    if (text.length > p.arrived) {
      const now = performance.now()
      if (p.lastArrival) p.maxGap = Math.max(p.maxGap, now - p.lastArrival)
      if (!p.first) p.first = now
      p.lastArrival = now
      p.arrivals++
      p.received += text.length - p.arrived
      p.flush = 0
    }
    p.arrived = text.length
    if (p.shown >= text.length) return
    // Text that was never streamed here (history, replay of finished messages) appears at once.
    if (!streaming && !replay && p.shown === 0) { p.shown = text.length; setShown(text.length); return }
    if (p.frame) return
    const tick = (now: number) => {
      const target = textRef.current
      const backlog = target.length - p.shown
      if (backlog <= 0 || document.hidden) {
        if (backlog > 0) { p.shown = target.length; setShown(target.length) }
        p.frame = 0; p.last = 0; p.carry = 0; p.flush = 0
        return
      }
      const dt = p.last ? Math.min(now - p.last, 50) : 16
      p.last = now
      const live = streamingRef.current
      if (live && p.shown === 0 && backlog < REVEAL_HOLD_CHARS && now - p.first < REVEAL_HOLD_MS) { p.frame = requestAnimationFrame(tick); return }
      let desired: number
      if (live) {
        const average = now - p.first >= REVEAL_RATE_FLOOR_MS ? p.received * 1000 / (now - p.first) : REVEAL_MIN_CPS
        const cushion = Math.min(REVEAL_MAX_LAG_MS, Math.max(REVEAL_MIN_CUSHION_MS, Math.max(p.maxGap, now - p.lastArrival) * 1.2))
        desired = Math.min(REVEAL_MAX_CPS, Math.max(REVEAL_MIN_CPS, backlog * 1000 / REVEAL_MAX_LAG_MS, Math.min(average, backlog * 1000 / cushion)))
      } else {
        if (!p.flush) p.flush = Math.max(REVEAL_MIN_CPS, p.rate, backlog * 1000 / REVEAL_FLUSH_MS)
        desired = p.flush
      }
      p.rate += (desired - p.rate) * Math.min(1, dt / REVEAL_RATE_SMOOTH_MS)
      p.carry += p.rate * dt / 1000
      const chars = Math.min(Math.floor(p.carry), backlog)
      if (chars > 0) {
        p.carry -= chars
        let next = p.shown + chars
        const code = target.charCodeAt(next - 1)
        if (code >= 0xd800 && code <= 0xdbff && next < target.length) next++
        p.shown = next
        setShown(next)
        // Only text that streamed in here; a replay of a finished answer stays silent.
        if (p.arrivals) streamSound(p.rate)
      }
      p.frame = requestAnimationFrame(tick)
    }
    p.frame = requestAnimationFrame(tick)
  }, [text, streaming, replay, reduceMotion])
  // StrictMode replays unmount then mount; clearing the handle lets the replayed effect restart the loop.
  useEffect(() => () => { cancelAnimationFrame(pace.current!.frame); pace.current!.frame = 0 }, [])
  const caughtUp = shown >= text.length
  useEffect(() => {
    if (!caughtUp || streaming || !streamKey) return
    revealedTexts.add(streamKey)
    revealPaces.delete(streamKey)
    if (revealedTexts.size > 2000) revealedTexts.delete(revealedTexts.values().next().value!)
  }, [caughtUp, streaming, streamKey])
  const { threadTitles } = use(OutputContext)
  const done = caughtUp && !streaming
  const linked = useMemo(() => done && threadTitles ? linkThreads(text, threadTitles) : text, [done, text, threadTitles])
  return <div className="noa-response-text"><Markdown text={caughtUp ? linked : text.slice(0, shown)} streaming={streaming || !caughtUp} streamKey={streamKey} /></div>
}

function BlockView({ block, streaming, streamKey }: { block: Block; streaming?: boolean; streamKey?: string }) {
  switch (block.kind) {
    case "compaction":
    case "retry":
    case "rewind":
    case "notice":
    case "card":
      return <StatusBlock block={block} />
    case "text":
      return contextCardFor(block.text) ?? <PacedMarkdown text={stripAnsi(block.text)} streaming={streaming} fresh={block.startedAt !== undefined && Date.now() - block.startedAt < FRESH_TEXT_MS} streamKey={streamKey} />
    case "thinking":
      return null
    case "tool":
      return <ToolCard block={block} />
  }
}

function StatusBlock({ block }: { block: Extract<Block, { kind: "compaction" | "retry" | "rewind" | "notice" | "card" }> }) {
  if (block.kind === "rewind") return <RewindMarker block={block} />
  if (block.kind === "notice") return <NoticeLine block={block} />
  if (block.kind === "card") return <CommandCardView card={block.card} />
  return <ProgressStatus block={block} />
}

function ProgressStatus({ block }: { block: Extract<Block, { kind: "compaction" | "retry" }> }) {
  const [delayed, setDelayed] = useState(false)
  useEffect(() => {
    if (block.kind !== "compaction" || block.status !== "running" || !block.startedAt) return
    const timer = setTimeout(() => setDelayed(true), Math.max(0, block.startedAt + 10000 - Date.now()))
    return () => clearTimeout(timer)
  }, [block])
  if (block.kind === "retry" && block.done) return null
  const live = block.kind === "retry" || block.status === "running"
  const label = block.kind === "retry" ? `Retrying ${block.attempt}/${block.maxRetries} · ${block.errorStatus ? `HTTP ${block.errorStatus} · ` : ""}${Math.ceil(block.delayMs / 1000)}s delay`
    : block.status === "running" ? `Compacting context${delayed ? " · This can take a few minutes" : ""}`
      : block.status === "unknown" ? "Compaction connection lost" : block.status === "stopped" ? "Compaction interrupted" : `${block.trigger === "auto" ? "Context automatically compacted" : "Context compacted"}${block.preTokens ? ` · from ${compactTokens(block.preTokens)} tokens` : ""}`
  return <div role="status" className="flex items-center gap-related text-[length:var(--font-text-md-size)] leading-5 text-[var(--text-secondary)]"><span aria-hidden="true">{block.kind === "compaction" ? <ListCollapseIcon /> : <AlertTriangle size="sm" />}</span><span className={live ? "noa-shimmer" : undefined}>{label}</span></div>
}

// Plain secondary text; only a warning carries an icon.
function NoticeLine({ block }: { block: Extract<Block, { kind: "notice" }> }) {
  return <div role="note" className="flex items-start gap-related text-[length:var(--font-text-md-size)] leading-5 text-[var(--text-secondary)] select-text">
    {block.level === "warning" && <span aria-hidden="true" className="flex h-5 shrink-0 items-center"><AlertTriangle size="sm" /></span>}
    <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{block.text}</span>
  </div>
}

const RewindMarkerContext = createContext<{ live?: Block; blocked?: string; onUndo?: () => Promise<void> }>({})

// A rewind leaves a quiet marker where the conversation was cut. While nothing has been sent after it,
// it offers to undo the rewind; an undo leaves no trace, as if the rewind never happened.
function RewindMarker({ block }: { block: Extract<Block, { kind: "rewind" }> }) {
  const { live, blocked, onUndo } = use(RewindMarkerContext)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const isLive = live === block
  const action = isLive ? onUndo : undefined
  const hint = `Bring back the removed messages${block.filesRestored ? ". Files stay as they are now" : ""}. Available until you send your next message.`
  const run = () => {
    if (!action || pending) return
    setPending(true)
    setError(undefined)
    void action().catch(error => setError((error as Error).message)).finally(() => setPending(false))
  }
  return <div role="status" className="flex flex-wrap items-center gap-x-related gap-y-bind text-[length:var(--font-text-md-size)] leading-5 text-[var(--text-secondary)]">
    <RotateCcw size="sm" aria-hidden="true" />
    <span>{isLive ? "Rewound to here" : "Rewound here · later messages were removed"}{block.at !== undefined && <> · <time dateTime={new Date(block.at).toISOString()}>{formatSentAt(block.at)}</time></>}</span>
    {action && <>
      <span aria-hidden="true">·</span>
      <button type="button" disabled={pending || !!blocked} title={blocked ?? hint} onClick={run} className="underline decoration-[color-mix(in_srgb,currentColor_40%,transparent)] underline-offset-2 hover:text-[var(--text-primary)] disabled:no-underline disabled:opacity-60">{pending ? "Undoing…" : "Undo rewind"}</button>
    </>}
    {error && <span role="alert" className="basis-full text-caption text-[var(--text-danger)]">{error}</span>}
  </div>
}

function ListCollapseIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><PixelIcon name="pane-threads" box={24} /><path d="M8 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2M16 3h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-2M9 8h6M9 12h6M9 16h3" /></svg>
}
