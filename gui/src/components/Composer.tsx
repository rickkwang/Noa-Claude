import { findModel } from "../lib/models"
import { SlashCommandMenu, type SlashMenuEntry } from "./SlashCommandMenu"
import { composerCommands, findComposerCommand, filterComposerCommands, slashAtCaret, type ComposerCommand, type GuiCommandAction } from "../agent/commands"
import { loadImageDraft, saveImageDraft } from "../agent/imageDrafts"
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react"
import { startEffortPixelGrid } from "./effortPixelGrid"
import type { AttachmentDraft } from "../lib/sideChats"
import type { ContextUsage, ImageAttachment, ImageBlock, RateLimitInfo, UserContent, ModelInfo, PermissionMode, ProviderInfo, SlashCommand } from "../agent/protocol"
import { RateLimitNotice } from "./RateLimitNotice"
import { ComposerCaret } from "./ComposerCaret"
import { hasUltrathink, ultrathinkNotice, UltrathinkText } from "./Ultrathink"
import { ComposerMascots } from "./ComposerMascots"
import type { Greeting } from "../lib/mascotGreeting"
import { FileAttachmentCard } from "./FileAttachmentCard"
import { Check, ChevronLeft, ChevronRight, Edit2, FileText, Folder, List, Photo, Queue, RotateCcw, SlidersHorizontal, Steer, Terminal, X } from "../lib/icons"
import { ContextUsageCard } from "./ContextUsageCard"
import { PlanUsageRows, UsageBar, compactTokens, contextSummary, hasPlanUsage, usageColor } from "./CommandCard"
import { Lightbox } from "./Lightbox"
import { useConfirm } from "./ConfirmDialog"
import { EnvironmentMenu } from "./EnvironmentMenu"
import { anchorBelow, PopupMenu, type PopupMenuAnchor } from "./PopupMenu"
import {
  ComposerChevronIcon,
  ComposerPlusIcon,
  ComposerReturnIcon,
  ComposerStopIcon,
} from "./ComposerIcons"
import type { ReactNode } from "react"
import type { ProjectInfo } from "../api"
import type { AgentState } from "../agent/reducer"
import type { AppSettings } from "../types"

const NEW_TASK_PLACEHOLDERS = [
  "A blank page, a quiet cursor.",
  "What are we conjuring today?",
  "Noa is listening.",
  "Got a half-baked idea?",
  "Do anything.",
  "Fresh branch, clean slate.",
]

const REPLY_PLACEHOLDERS = [
  "Work with Noa",
  "Where to next?",
  "Your move.",
  "Keep the thread going.",
  "Still here, still listening.",
]

const PERSONAL_PLACEHOLDER = "Message Noa"

export const MODE_OPTIONS: { value: PermissionMode; label: string; description: string }[] = [
  { value: "auto", label: "Auto", description: "Noa handles permission decisions" },
  { value: "default", label: "Manual", description: "Always ask before making changes" },
  { value: "acceptEdits", label: "Accept edits", description: "Automatically accept all file edits" },
  { value: "plan", label: "Plan", description: "Create a plan before making changes" },
  { value: "bypassPermissions", label: "Bypass permissions", description: "Noa can edit any file and run commands without asking" },
]

type MentionEntry = { name: string; path: string; directory: boolean }

// An @ token at a word boundary, from the @ through the caret. Email addresses don't match because
// the @ must follow the start of the line or whitespace.
function mentionAtCaret(value: string, caret: number): { query: string; start: number; end: number } | undefined {
  const before = value.slice(0, caret)
  const match = before.match(/(?:^|\s)@([^\s@]*)$/)
  if (!match) return undefined
  const query = match[1]!
  return { query, start: caret - query.length - 1, end: caret }
}

interface ComposerProps {
  connection: AgentState["connection"]
  readOnly?: boolean
  /** A fork is replacing this session; sends are not held, since the composer remounts for the fork. */
  forking?: boolean
  busy: boolean
  models: ModelInfo[]
  model?: string
  mode?: PermissionMode
  commands: SlashCommand[]
  terminalCommands?: string[]
  // Options the app supplies for commands that open a picker, such as /theme or /rewind; read when the picker opens.
  commandChoices?: (action: GuiCommandAction) => CommandChoice[] | undefined
  onNotice?: (text: string) => void
  onSend: (content: UserContent) => Promise<boolean>
  viewSync?: "pending" | "failed"
  /** Restarts a closed session; a send made while closed reconnects first. */
  onReconnect?: () => void
  /** Mounted by a send-triggered reconnect: hold that send until the new session is ready. */
  sendOnConnect?: boolean
  onCommand: (action: GuiCommandAction, value?: string, images?: ImageBlock[], draft?: AttachmentDraft) => Promise<boolean> | void
  onInterrupt: () => void
  onModel: (model: string) => void
  /** Personal chats pick their own provider under the models; coding chats use the one chosen in Settings. */
  providers?: ProviderInfo[]
  providerPending?: boolean
  onProvider?: (providerId: string) => void
  onMode: (mode: PermissionMode) => void
  draftKey: string
  reference?: { path: string; key: number }
  quote?: { text: string; key: number }
  onQuoteConsumed?: () => void
  // Files dropped anywhere on the conversation pane.
  dropped?: { files: File[]; key: number }
  onDroppedConsumed?: () => void
  // Loads an existing user message back into the composer when the user clicks Edit.
  // Text dropped into the draft from outside, e.g. a skill invocation chosen in settings.
  prefill?: { text: string; key: number }
  onPrefillConsumed?: () => void
  editDraft?: { text: string; images: ImageAttachment[]; key: number; label?: string; queued?: boolean; silent?: boolean }
  /** Takes back a draft the app put here (after an undone rewind), unless the user has edited it since. */
  withdrawDraft?: { text: string; key: number }
  onCancelEdit?: () => void
  effort?: string
  onEffort: (effort: string | null) => void
  cwd: string
  projects: ProjectInfo[]
  onProject: (cwd: string) => void
  // Current git branch of the project, shown in the environment popover.
  branch?: string
  // Called after the environment menu checks out or creates a branch.
  onBranchChange: () => void
  // The project checkout when the task runs in a worktree of it; `cwd` is then the worktree.
  worktreeOf?: string
  // Starts or discards the worktree (new tasks only); rejects with a message the menu shows.
  onWorktree: (on: boolean) => Promise<void>
  newTask: boolean
  personalMode?: boolean
  sendShortcut?: AppSettings["composer"]["sendShortcut"]
  followUpMode?: AppSettings["composer"]["followUpMode"]
  // Bypass permissions is hidden from the permission menu when the user turns it off in settings.
  showFullAccess?: boolean
  systemCaret?: boolean
  mascot?: AppSettings["composer"]["mascot"]
  userName?: string
  greeting?: Greeting
  contextUsage?: ContextUsage
  onAutoCompactWindow?: (window: "auto" | number) => Promise<void>
  // Usage-limit notice: shown in the environment strip for new tasks, above the composer otherwise.
  rateLimit?: RateLimitInfo
  onDismissRateLimit?: () => void
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"]

// Noa-styled composer: a rounded card with a hairline ring, slash menu, model and mode pickers.
// What the last rewind put into each draft, so a further rewind or an undo can take it back out. Kept
// outside the component because the composer remounts when the conversation reloads or the task changes.
const rewoundDrafts = new Map<string, { key: number; text: string; images: Set<string> }>()

import { readStorage, removeStorage, writeStorage } from "../lib/storage"

function persistDraft({ key, text }: { key: string; text: string }) {
  if (text) writeStorage(key, text)
  else removeStorage(key)
}

export const Composer = memo(function Composer({
  connection,
  readOnly,
  forking,
  busy,
  models,
  model,
  mode,
  commands,
  terminalCommands = [],
  commandChoices,
  onNotice,
  onSend,
  viewSync,
  onReconnect,
  sendOnConnect,
  onCommand,
  onInterrupt,
  onModel,
  providers,
  providerPending,
  onProvider,
  onMode,
  draftKey,
  reference,
  quote,
  onQuoteConsumed,
  dropped,
  onDroppedConsumed,
  prefill,
  onPrefillConsumed,
  editDraft,
  withdrawDraft,
  onCancelEdit,
  effort,
  onEffort,
  cwd,
  projects,
  onProject,
  branch,
  onBranchChange,
  worktreeOf,
  onWorktree,
  newTask,
  personalMode = false,
  contextUsage,
  onAutoCompactWindow,
  sendShortcut = "enter",
  followUpMode = "queue",
  showFullAccess = false,
  systemCaret = false,
  mascot = "clawd",
  userName,
  greeting,
  rateLimit,
  onDismissRateLimit,
}: ComposerProps) {
  const disabled = connection !== "ready"
  // Normal session attaches finish in a few hundred ms while typing/queuing already works; only show "Starting Noa…" if connecting stalls.
  const [connectingSlow, setConnectingSlow] = useState(false)
  useEffect(() => {
    if (connection !== "connecting") { setConnectingSlow(false); return }
    const timer = window.setTimeout(() => setConnectingSlow(true), 1200)
    return () => window.clearTimeout(timer)
  }, [connection])
  // Permission mode and effort can change mid-turn. The model stays fixed while busy: the CLI records
  // a switch by appending transcript messages, which must not land inside a running turn.
  const modelDisabled = !!readOnly || (connection !== "ready" && connection !== "connecting")
  const [text, setText] = useState(() => localStorage.getItem(draftKey) ?? "")
  const [references, setReferences] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`${draftKey}:references`) ?? "[]")
    } catch {
      return []
    }
  })
  // Files and folders dropped from outside, kept as absolute paths and shown as cards beside the images.
  const [files, setFiles] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`${draftKey}:files`) ?? "[]")
    } catch {
      return []
    }
  })
  const [images, setImages] = useState<ImageAttachment[]>([])
  const [imagesLoaded, setImagesLoaded] = useState(false)
  const initialDraftKey = useRef(draftKey)
  useEffect(() => {
    let cancelled = false
    loadImageDraft(initialDraftKey.current).then((saved) => {
      if (!cancelled) { setImages(saved); setImagesLoaded(true) }
    }).catch(() => {
      if (!cancelled) { setAttachmentError("Could not restore image attachments."); setImagesLoaded(true) }
    })
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    if (!imagesLoaded) return
    saveImageDraft(draftKey, images).catch(() => setAttachmentError("Could not save image drafts. Keep this task open until you send or copy the images."))
  }, [imagesLoaded, images, draftKey])
  const [contextOpen, setContextOpen] = useState(false)
  const [contextBreakdown, setContextBreakdown] = useState(false)
  const [autoCompactMenu, setAutoCompactMenu] = useState<PopupMenuAnchor>()
  const [autoCompactSaving, setAutoCompactSaving] = useState(false)
  const autoCompactTriggerRef = useRef<HTMLButtonElement>(null)
  const contextRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!contextOpen) {
      setAutoCompactMenu(undefined)
      return
    }
    const closeOutside = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null
      if (target instanceof Element && target.closest(".noa-popup-menu")) return
      if (!contextRef.current?.contains(target)) setContextOpen(false)
    }
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        if (autoCompactMenu) setAutoCompactMenu(undefined)
        else setContextOpen(false)
      }
    }
    document.addEventListener("pointerdown", closeOutside)
    document.addEventListener("keydown", closeOnEscape)
    return () => {
      document.removeEventListener("pointerdown", closeOutside)
      document.removeEventListener("keydown", closeOnEscape)
    }
  }, [contextOpen, autoCompactMenu])
  useEffect(() => setContextOpen(false), [draftKey])
  const [attachmentError, setAttachmentError] = useState<string>()
  const [loadingImages, setLoadingImages] = useState(false)
  const [pendingImages, setPendingImages] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)
  async function addImages(files: File[]) {
    if (!imagesLoaded) return
    setAttachmentError(undefined)
    setLoadingImages(true)
    setPendingImages(files.length)
    try {
      const loaded: ImageAttachment[] = []
      for (const file of files) {
        if (!IMAGE_TYPES.includes(file.type)) throw new Error("Use PNG, JPEG, GIF or WebP images.")
        if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} exceeds the 5 MB image limit.`)
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
          reader.readAsDataURL(file)
        })
        loaded.push({ id: crypto.randomUUID(), name: file.name, dataUrl })
      }
      setImages((current) => {
        if ([...current, ...loaded].reduce((size, image) => size + image.dataUrl.length, 0) > 28 * 1024 * 1024) {
          setAttachmentError("Images exceed the 20 MB combined limit. Remove an image and try again.")
          return current
        }
        return [...current, ...loaded]
      })
    } catch (error) { setAttachmentError((error as Error).message) }
    finally { setLoadingImages(false); setPendingImages(0) }
  }
  // Images become attachments; any other file or folder is attached by its absolute path.
  useEffect(() => {
    if (!dropped) return
    const isImage = (file: File) => IMAGE_TYPES.includes(file.type)
    const paths = dropped.files.filter((file) => !isImage(file)).map((file) => window.noaDesktop?.getPathForFile?.(file))
    const found = paths.filter((path): path is string => !!path)
    if (found.length) setFiles((items) => [...items, ...found.filter((path) => !items.includes(path))])
    const droppedImages = dropped.files.filter(isImage)
    // addImages clears the error first, so report unusable files after it starts.
    if (droppedImages.length) void addImages(droppedImages)
    if (paths.some((path) => !path)) setAttachmentError("Use PNG, JPEG, GIF or WebP images.")
    onDroppedConsumed?.()
    textareaRef.current?.focus()
  }, [dropped?.key])
  function removeImage(image: ImageAttachment) {
    setImages((current) => current.filter((candidate) => candidate.id !== image.id))
  }

  const [composing, setComposing] = useState(false)
  // macOS Electron dispatches a final Enter with isComposing=false just after compositionend.
  // The timestamp guard keeps that phantom key from sending a half-finished CJK sentence.
  const compositionEndAt = useRef(-Infinity)
  const [imagePreview, setImagePreview] = useState<number>()
  const [caret, setCaret] = useState(0)
  const [mentionItems, setMentionItems] = useState<MentionEntry[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [mentionLoading, setMentionLoading] = useState(false)
  const [inputFocused, setInputFocused] = useState(false)
  const [browserOpen, setBrowserOpen] = useState(false)
  const [browserAction, setBrowserAction] = useState<GuiCommandAction>()
  const [browserFilter, setBrowserFilter] = useState<string>()
  const composerRef = useRef<HTMLDivElement>(null)
  const [menuIndex, setMenuIndex] = useState(0)
  const [menuDismissed, setMenuDismissed] = useState(false)
  const [openSubmenuKey, setOpenSubmenuKey] = useState<string>()
  const [submenuKeyboard, setSubmenuKeyboard] = useState(false)
  const [submenuIndex, setSubmenuIndex] = useState(0)
  const [browserSearch, setBrowserSearch] = useState("")
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const textareaMetricsRef = useRef<HTMLSpanElement>(null)

  // The draft is saved shortly after typing pauses rather than on every keystroke. A pending save
  // is flushed when the draft key changes, on unmount, and when the window is closed.
  const pendingDraft = useRef<{ key: string; text: string } | null>(null)
  const latestDraft = useRef({ key: draftKey, text })
  useLayoutEffect(() => { latestDraft.current = { key: draftKey, text } }, [draftKey, text])
  useEffect(() => {
    const previous = pendingDraft.current
    if (previous && previous.key !== draftKey) persistDraft(previous)
    pendingDraft.current = { key: draftKey, text }
    const timer = setTimeout(() => {
      if (pendingDraft.current) persistDraft(pendingDraft.current)
      pendingDraft.current = null
    }, 300)
    return () => clearTimeout(timer)
  }, [text, draftKey])
  useEffect(() => {
    const flush = () => {
      if (pendingDraft.current) persistDraft(pendingDraft.current)
      pendingDraft.current = null
    }
    window.addEventListener("pagehide", flush)
    return () => { window.removeEventListener("pagehide", flush); flush() }
  }, [])
  useEffect(() => {
    if (references.length) writeStorage(`${draftKey}:references`, JSON.stringify(references))
    else removeStorage(`${draftKey}:references`)
  }, [references, draftKey])
  useEffect(() => {
    if (files.length) writeStorage(`${draftKey}:files`, JSON.stringify(files))
    else removeStorage(`${draftKey}:files`)
  }, [files, draftKey])

  useEffect(() => {
    if (!reference) return
    setReferences((items) => (items.includes(reference.path) ? items : [...items, reference.path]))
    textareaRef.current?.focus()
  }, [reference])

  useEffect(() => {
    if (!quote) return
    setText(value => `${value}${value.trim() ? "\n\n" : ""}${quote.text.split("\n").map(line => `> ${line}`).join("\n")}\n\n`)
    onQuoteConsumed?.()
    requestAnimationFrame(() => {
      const element = textareaRef.current
      if (!element) return
      element.focus()
      element.setSelectionRange(element.value.length, element.value.length)
    })
  }, [quote?.key])

  useEffect(() => {
    // Waits until the composer can take input, so the text is not dropped while it is still connecting.
    if (!prefill || disabled) return
    setText((current) => {
      const draft = current.trim()
      if (!draft) return prefill.text
      // A draft that is only a slash command is replaced; any other draft keeps its text after the new command.
      if (/^\/\S*$/.test(draft)) return prefill.text
      return `${prefill.text}${current.replace(/^\s+/, "")}`
    })
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
    // Consumed once, so a later remount for another task does not insert it again.
    onPrefillConsumed?.()
  }, [prefill?.key, disabled])

  // The draft without the rewound message at its start; undefined when the user has edited that part.
  const withoutRewound = (previous: string) => text === previous ? "" : text.startsWith(`${previous}\n\n`) ? text.slice(previous.length + 2) : undefined
  // Editing a sent message replaces the draft with its text and images. A rewound message goes in front of
  // the user's own draft instead, taking the place of the message an earlier rewind put there.
  useEffect(() => {
    if (!editDraft) return
    if (editDraft.silent) {
      const previous = rewoundDrafts.get(draftKey)
      // The composer remounts when the rewound conversation reloads; the message is already in the draft.
      if (previous?.key === editDraft.key) return
      const own = (previous && withoutRewound(previous.text)) ?? text
      const merged = own.trim() && editDraft.text ? `${editDraft.text}\n\n${own}` : editDraft.text || own
      setText(merged)
      // Saved at once: a remount reads the stored draft before the delayed save would have written it.
      persistDraft({ key: draftKey, text: merged })
      setImages([...editDraft.images, ...images.filter(image => !previous?.images.has(image.id))])
      rewoundDrafts.set(draftKey, { key: editDraft.key, text: editDraft.text, images: new Set(editDraft.images.map(image => image.id)) })
    } else {
      setText(editDraft.text)
      setImages(editDraft.images)
      setReferences([])
      setFiles([])
    }
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(editDraft.text.length, editDraft.text.length)
    })
  }, [editDraft?.key])

  // A request made before this composer mounted (another task's) is not for this draft.
  const withdrawnKey = useRef(withdrawDraft?.key)
  useEffect(() => {
    if (!withdrawDraft || withdrawnKey.current === withdrawDraft.key) return
    withdrawnKey.current = withdrawDraft.key
    const own = withoutRewound(withdrawDraft.text)
    if (own === undefined) return
    setText(own)
    const rewound = rewoundDrafts.get(draftKey)
    setImages(images.filter(image => !rewound?.images.has(image.id)))
    rewoundDrafts.delete(draftKey)
    onCancelEdit?.()
  }, [withdrawDraft?.key])

  const currentModel = findModel(models, model)
  const modelLabelKey = `noa-agent.modelLabel:${cwd}`
  const savedModelLabel = useMemo(() => {
    try { return localStorage.getItem(modelLabelKey) } catch { return null }
  }, [modelLabelKey, disabled])
  useEffect(() => {
    if (disabled || !model) return
    try { localStorage.setItem(modelLabelKey, currentModel?.displayName ?? model) } catch {}
  }, [disabled, modelLabelKey, model, currentModel?.displayName])
  const autoCompactHint = (() => {
    if (!contextUsage || contextUsage.isAutoCompactEnabled === false) return null
    const raw = contextUsage.rawMaxTokens ?? contextUsage.maxTokens
    const threshold = contextUsage.autoCompactThreshold
    if (!(threshold && threshold > 0 && threshold < raw)) return null
    const left = threshold - contextUsage.totalTokens
    if (!Number.isFinite(left)) return null
    if (left < 30_000) return "Auto-compacts soon"
    const step = 10 ** (String(Math.floor(left)).length - 2)
    return `${compactTokens(Math.floor(left / step) * step)} until auto-compact`
  })()
  const autoCompactSetting = (() => {
    if (!contextUsage || contextUsage.isAutoCompactEnabled === false) return null
    const currentWindow = contextUsage.rawMaxTokens ?? contextUsage.maxTokens
    const modelCeiling = Math.max(contextUsage.modelMaxTokens ?? currentWindow, currentWindow)
    const source = contextUsage.autocompactSource
    if (modelCeiling <= 200_000 && source !== "settings" && source !== "env") return null
    const userSet = source === "settings"
    const envLocked = source === "env"
    const presets = [1_000_000, 500_000, 400_000, 300_000]
    const windows = [...new Set([...presets.filter((w) => w <= modelCeiling), ...(userSet || envLocked ? [currentWindow] : [])])].sort((a, b) => b - a)
    const cappedBelowModel = modelCeiling > currentWindow && compactTokens(modelCeiling) !== compactTokens(currentWindow)
    const label = userSet || envLocked
      ? compactTokens(currentWindow)
      : cappedBelowModel
        ? `Auto (${compactTokens(currentWindow)})`
        : "Auto"
    const caption = autoCompactSaving
      ? "Updating…"
      : envLocked
        ? "Controlled by CLAUDE_CODE_AUTO_COMPACT_WINDOW"
        : cappedBelowModel
          ? `Model limit ${compactTokens(modelCeiling)} · compacts before ${compactTokens(currentWindow)}`
          : "Compacts automatically when context approaches this limit"
    return { currentWindow, modelCeiling, userSet, envLocked, windows, label, caption }
  })()
  const pickAutoCompactWindow = (next: "auto" | number) => {
    setAutoCompactMenu(undefined)
    if (!onAutoCompactWindow || !autoCompactSetting) return
    const same = next === "auto" ? !autoCompactSetting.userSet : autoCompactSetting.userSet && autoCompactSetting.currentWindow === next
    if (same) return
    setAutoCompactSaving(true)
    void onAutoCompactWindow(next)
      .catch((error) => onNotice?.(error instanceof Error ? error.message : "Could not update auto-compact window."))
      .finally(() => setAutoCompactSaving(false))
  }
  const currentMode = MODE_OPTIONS.find((m) => m.value === (mode ?? "default"))
  // Auto stays listed (greyed out) when the model can't run it; it is hidden only while the model list is loading.
  const autoUnsupported = !!currentModel && !currentModel.supportsAutoMode
  const permissionModes = MODE_OPTIONS.filter(
    (option) =>
      (option.value !== "auto" || currentModel !== undefined || mode === "auto") &&
      (option.value !== "bypassPermissions" || showFullAccess || mode === "bypassPermissions"),
  )
  const { confirm, dialog } = useConfirm()
  // Bypass skips every approval, so entering it needs an explicit confirmation.
  const selectMode = async (value: PermissionMode): Promise<boolean> => {
    if (value === "bypassPermissions" && mode !== "bypassPermissions" && !(await confirm({
      title: "Bypass permissions?",
      description: "Noa can access the internet and read and edit files without asking for approval, including potentially destructive commands, until you switch modes.",
      confirmLabel: "Confirm",
      danger: true,
    }))) return false
    onMode(value)
    return true
  }
  const modeUnavailable = (value: PermissionMode) => (value === "bypassPermissions" && connection !== "ready") || (value === "auto" && autoUnsupported && mode !== "auto")
  // Switching to a model that can't run auto drops back to Manual. Startup and resume keep the chosen mode.
  const previousModel = useRef(currentModel?.value)
  useEffect(() => {
    const switched = previousModel.current !== undefined && currentModel?.value !== undefined && previousModel.current !== currentModel.value
    previousModel.current = currentModel?.value ?? previousModel.current
    if (switched && mode === "auto" && autoUnsupported) onMode("default")
  }, [currentModel?.value])
  const effortLevels = currentModel?.supportsEffort ? (currentModel.supportedEffortLevels ?? []) : []
  const allCommands = useMemo(() => composerCommands(commands, personalMode).map((command) => ({
    ...command,
    disabled: command.action === "stop" ? !busy : ["model", "reload"].includes(command.action ?? "") ? disabled || busy : ["effort", "permissions", "plan", "output-style"].includes(command.action ?? "") ? disabled : command.action ? false : disabled,
  })), [commands, personalMode, disabled, busy])
  const slash = slashAtCaret(text, caret)
  const argumentCommand = slash?.argument !== undefined ? findComposerCommand(allCommands, slash.query) : undefined
  const submenu = browserAction ?? (argumentCommand?.action && (BUILTIN_PICKERS.includes(argumentCommand.action) || commandChoices && PICKER_ACTIONS.includes(argumentCommand.action)) ? argumentCommand.action : undefined)
  const slashQuery = browserOpen ? browserSearch : submenu ? slash?.argument ?? "" : slash?.argument === undefined ? slash?.query : undefined
  const menuOpen = !menuDismissed && (browserOpen || (!browserAction && inputFocused && slashQuery !== undefined))
  const menuItems = useMemo(() => {
    if (!menuOpen && slashQuery === undefined) return []
    const choices: ComposerCommand[] = submenu === "model"
      ? models.map((m) => ({ name: m.displayName, value: m.value, aliases: [m.value], description: m.description, argumentHint: "", action: "model", group: "Models", active: m.value === currentModel?.value, disabled: disabled || busy }))
      : submenu === "effort"
        ? [{ name: "Default", value: "default", description: "Use the model default", argumentHint: "", action: "effort", group: "Reasoning effort", active: !effort, disabled }, ...effortLevels.map((level) => ({ name: level, value: level, description: "", argumentHint: "", action: "effort" as const, group: "Reasoning effort", active: level === effort, disabled }))]
        : submenu === "permissions"
          ? permissionModes.map((option) => ({ name: option.label, value: option.value, description: modeUnavailable(option.value) ? "Not available for the selected model" : option.description, argumentHint: "", action: "permissions", group: "Permissions", active: option.value === mode, disabled: disabled || modeUnavailable(option.value) }))
          : submenu
            ? (commandChoices?.(submenu) ?? []).map((choice) => ({ argumentHint: "", description: "", ...choice, action: submenu, group: PICKER_TITLES[submenu] ?? submenu }))
            : allCommands.filter((command) => !browserFilter || command.group === browserFilter)
    return filterComposerCommands(choices, slashQuery ?? "")
  }, [menuOpen, slashQuery, submenu, models, currentModel?.value, disabled, busy, effort, effortLevels, mode, connection, autoUnsupported, allCommands, browserFilter])
  const menuTitle = submenu ? PICKER_TITLES[submenu] : browserFilter
  const compactRootSlash = !!slash && !browserOpen && !submenu && (slashQuery ?? "") === ""
  const rootSlashEntries = useMemo<SlashMenuEntry[] | undefined>(() => {
    if (!menuOpen || !compactRootSlash) return undefined
    const entries: SlashMenuEntry[] = []
    const skills = allCommands.filter((c) => c.group === "Skills")
    if (skills.length > 0) {
      entries.push({ kind: "header", key: "header:skills", label: "Skills" })
      for (const skill of skills.slice(0, 3)) {
        entries.push({ kind: "command", key: `skill:${skill.name}`, command: skill })
      }
      if (skills.length > 3) {
        entries.push({
          kind: "submenu",
          key: "submenu:all-skills",
          label: "All skills",
          muted: true,
          items: skills,
        })
      }
      entries.push({ kind: "separator", key: "sep:after-skills" })
    }
    const quickControls: SlashMenuEntry[] = []
    if (models.length > 0) {
      quickControls.push({
        kind: "submenu",
        key: "submenu:model",
        label: "Model",
        hint: currentModel?.displayName ?? savedModelLabel ?? undefined,
        disabled: disabled || busy,
        items: models.map((m) => ({
          name: m.displayName,
          value: m.value,
          aliases: [m.value],
          description: m.description,
          argumentHint: "",
          action: "model",
          group: "Models",
          active: m.value === currentModel?.value,
          disabled: disabled || busy,
        })),
      })
    }
    if (!personalMode && permissionModes.length > 0) {
      quickControls.push({
        kind: "submenu",
        key: "submenu:permissions",
        label: "Permission mode",
        hint: currentMode?.label,
        disabled,
        items: permissionModes.map((option) => ({
          name: option.label,
          value: option.value,
          description: modeUnavailable(option.value) ? "Not available for the selected model" : option.description,
          argumentHint: "",
          action: "permissions",
          group: "Permissions",
          active: option.value === mode,
          disabled: disabled || modeUnavailable(option.value),
        })),
      })
    }
    if (effortLevels.length > 0) {
      quickControls.push({
        kind: "submenu",
        key: "submenu:effort",
        label: "Effort",
        hint: effort || "Default",
        disabled,
        items: [
          {
            name: "Default",
            value: "default",
            description: "Use the model default",
            argumentHint: "",
            action: "effort",
            group: "Reasoning effort",
            active: !effort,
            disabled,
          },
          ...effortLevels.map((level) => ({
            name: level,
            value: level,
            description: "",
            argumentHint: "",
            action: "effort" as const,
            group: "Reasoning effort",
            active: level === effort,
            disabled,
          })),
        ],
      })
    }
    const pluginCommand = !personalMode ? allCommands.find((c) => c.action === "plugin") : undefined
    if (pluginCommand) {
      quickControls.push({
        kind: "command",
        key: "cmd:plugin",
        label: "Plugins",
        command: pluginCommand,
      })
    }
    if (quickControls.length > 0) {
      entries.push(...quickControls)
    }
    const regularCommands = allCommands.filter((c) => c.group !== "Skills")
    if (regularCommands.length > 0) {
      if (entries.length > 0 && entries[entries.length - 1]?.kind !== "separator") {
        entries.push({ kind: "separator", key: "sep:before-all-commands" })
      }
      entries.push({
        kind: "submenu",
        key: "submenu:all-commands",
        label: "All commands",
        muted: true,
        items: regularCommands,
      })
    }
    return entries.length > 0 ? entries : undefined
  }, [menuOpen, compactRootSlash, allCommands, models, currentModel?.value, currentModel?.displayName, savedModelLabel, disabled, busy, personalMode, permissionModes, currentMode?.label, mode, connection, autoUnsupported, effortLevels, effort])
  const selectableRootEntries = useMemo(
    () => rootSlashEntries?.filter((entry): entry is Extract<SlashMenuEntry, { kind: "command" | "submenu" }> => entry.kind === "command" || entry.kind === "submenu") ?? [],
    [rootSlashEntries],
  )
  const activeSubmenuEntry = useMemo(
    () => rootSlashEntries?.find((entry): entry is Extract<SlashMenuEntry, { kind: "submenu" }> => entry.kind === "submenu" && entry.key === openSubmenuKey),
    [rootSlashEntries, openSubmenuKey],
  )
  const openSlashSubmenu = (key: string | undefined, enterKeyboard = false) => {
    setOpenSubmenuKey(key)
    setSubmenuKeyboard(enterKeyboard && !!key)
    if (!key) {
      setSubmenuIndex(0)
      return
    }
    const entry = rootSlashEntries?.find((candidate): candidate is Extract<SlashMenuEntry, { kind: "submenu" }> => candidate.kind === "submenu" && candidate.key === key)
    if (!entry) return
    const activeIdx = entry.items.findIndex((item) => item.active && !item.disabled)
    const firstEnabled = entry.items.findIndex((item) => !item.disabled)
    setSubmenuIndex(activeIdx >= 0 ? activeIdx : firstEnabled >= 0 ? firstEnabled : 0)
  }
  const mention = inputFocused ? mentionAtCaret(text, caret) : undefined
  const mentionOpen = !!mention && !mentionDismissed && !menuOpen && !disabled
  const mentionPresence = usePresence(mentionOpen)
  const slashMenuPresence = usePresence(menuOpen)

  useEffect(() => { setMentionDismissed(false); setMentionIndex(0) }, [mention?.query])
  useEffect(() => {
    if (!mention) { setMentionItems([]); return }
    let cancelled = false
    const controller = new AbortController()
    // Debounced: typing a path shouldn't fire a git ls-files walk per keystroke.
    const timer = setTimeout(() => {
      setMentionLoading(true)
      fetch(`/api/files?cwd=${encodeURIComponent(cwd)}&search=${encodeURIComponent(mention.query)}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() : { entries: [] })
        .then((body: { entries?: MentionEntry[] }) => {
          if (!cancelled) setMentionItems((body.entries ?? []).filter((entry) => !entry.directory).slice(0, 50))
        })
        .catch(() => {})
        .finally(() => { if (!cancelled) setMentionLoading(false) })
    }, 120)
    return () => { cancelled = true; clearTimeout(timer); controller.abort() }
  }, [mention?.query, cwd])

  useEffect(() => {
    setMenuIndex(0)
    setMenuDismissed(false)
    setOpenSubmenuKey(undefined)
    setSubmenuKeyboard(false)
    setSubmenuIndex(0)
  }, [slashQuery, submenu, browserFilter, menuItems.length])
  useEffect(() => {
    if (!menuOpen) {
      setOpenSubmenuKey(undefined)
      setSubmenuKeyboard(false)
      return
    }
    const onOutside = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (target instanceof Element && target.closest(".noa-slash-submenu")) return
      if (!composerRef.current?.contains(target)) {
        setMenuDismissed(true)
        setOpenSubmenuKey(undefined)
        setSubmenuKeyboard(false)
        setBrowserOpen(false)
        setBrowserAction(undefined)
        setBrowserSearch("")
      }
    }
    document.addEventListener("mousedown", onOutside)
    return () => document.removeEventListener("mousedown", onOutside)
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      if (openSubmenuKey) {
        setOpenSubmenuKey(undefined)
        setSubmenuKeyboard(false)
        return
      }
      setMenuDismissed(true)
      setBrowserOpen(false)
      setBrowserAction(undefined)
      setBrowserSearch("")
      requestAnimationFrame(() => textareaRef.current?.focus())
    }
    window.addEventListener("keydown", onEscape, true)
    return () => window.removeEventListener("keydown", onEscape, true)
  }, [menuOpen, openSubmenuKey])

  // `field-sizing: content` grows the textarea up to the CSS max-height; this only notes when a draft passes one line.
  // Re-measure when the pane resizes too.
  const [multiline, setMultiline] = useState(false)
  const ultrathink = hasUltrathink(text)
  // A message steered into the running turn leaves that turn's effort alone.
  const effortNotice = ultrathink && !(busy && followUpMode === "steer") ? ultrathinkNotice(effort, effortLevels) : ""
  const shownEffortNotice = useRef("")
  useEffect(() => {
    if (effortNotice !== shownEffortNotice.current) onNotice?.(effortNotice)
    shownEffortNotice.current = effortNotice
  }, [effortNotice])
  const editorTypography = "text-[length:var(--transcript-text-size,var(--text-body))] leading-[1.45] noa-composer-editor-text"
  const syncHeightRef = useRef<() => void>(() => {})
  syncHeightRef.current = () => {
    const el = textareaRef.current
    if (!el) return
    if (!text) {
      setMultiline((prev) => (prev ? false : prev))
      return
    }
    const h = el.scrollHeight
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 20
    const nextMultiline = h > lineHeight * 1.6 + 20
    setMultiline((prev) => (prev === nextMultiline ? prev : nextMultiline))
  }
  useEffect(() => {
    syncHeightRef.current()
    // The browser scrolls only until the caret's line shows, which can leave it beside the actions over the bottom padding.
    // Only for new text: a resize must not move a draft the user scrolled back through.
    const el = textareaRef.current
    if (el && text && el.selectionEnd === text.length && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight
  }, [text])
  useEffect(() => {
    const el = textareaRef.current
    const metrics = textareaMetricsRef.current
    if (!el || !metrics) return
    let lastWidth = el.clientWidth
    let raf = 0
    const observer = new ResizeObserver((entries) => {
      const width = el.clientWidth
      if (width === lastWidth && !entries.some(entry => entry.target === metrics)) return
      lastWidth = width
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; syncHeightRef.current() })
    })
    observer.observe(el)
    // A font change need not change the width of the textarea.
    observer.observe(metrics)
    return () => { cancelAnimationFrame(raf); observer.disconnect() }
  }, [])

  // Typing never waits for the CLI to start; a send made while it is still connecting
  // is held and goes out as soon as the connection is ready.
  const [sendWhenReady, setSendWhenReady] = useState(!!sendOnConnect)
  useEffect(() => {
    if (!sendWhenReady) return
    if (connection === "closed" || forking) {
      setSendWhenReady(false)
      if (connection === "closed") setAttachmentError("Noa didn’t start, so your message wasn’t sent.")
    }
    // Wait for attachments still being read, or submit() would return early and drop the held send.
    else if (!disabled && !loadingImages && imagesLoaded) { setSendWhenReady(false); submit(true) }
  }, [sendWhenReady, connection, disabled, forking, loadingImages, imagesLoaded])

  const empty = !text.trim() && !images.length && !files.length
  const sending = useRef(false)
  const [waitingForView, setWaitingForView] = useState(false)
  const deferredSend = useRef<(() => Promise<void>) | null>(null)
  useEffect(() => {
    const run = deferredSend.current
    if (!run || (viewSync === "pending" && connection === "ready" && !readOnly && !editDraft?.queued)) return
    deferredSend.current = null
    setWaitingForView(false)
    if (!viewSync && connection === "ready" && !readOnly && !editDraft?.queued) void run()
    else sending.current = false
  }, [viewSync, connection, readOnly, editDraft?.queued])
  const sendWaiting = sendWhenReady || waitingForView
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  function replaceAcknowledgedText(next: string) {
    const latest = latestDraft.current
    if (!mounted.current || latest.text !== text) {
      if ((!mounted.current || latest.key !== draftKey) && readStorage(draftKey) === text) persistDraft({ key: draftKey, text: "" })
      if (pendingDraft.current?.key === draftKey && pendingDraft.current.text === text) pendingDraft.current = null
      return
    }
    if (latest.key !== draftKey && readStorage(draftKey) === text) persistDraft({ key: draftKey, text: "" })
    const updated = { key: latest.key, text: next }
    persistDraft(updated)
    pendingDraft.current = updated
    latestDraft.current = updated
    setText(next)
  }
  function send(submit: () => Promise<boolean> | void, accepted: () => void) {
    if (sending.current || (viewSync === "failed" && !editDraft?.queued)) return
    sending.current = true
    persistDraft({ key: draftKey, text })
    const run = async () => {
      let confirmed: boolean | void
      try {
        confirmed = await submit()
      } finally {
        sending.current = false
      }
      if (confirmed === false) {
        if (mounted.current) {
          setAttachmentError("Noa did not confirm this message. Check the conversation before resending.")
        }
        return
      }
      if (mounted.current) setAttachmentError(undefined)
      accepted()
    }
    if (viewSync === "pending" && !editDraft?.queued) {
      // Keep the payload the user submitted, not whatever they type while waiting.
      deferredSend.current = run
      setWaitingForView(true)
    } else void run()
  }
  // What is sent along with a text: the paths go in it, the images beside it.
  function withAttachments(text: string): { text: string; images: ImageBlock[] } {
    return {
      text: [
        text,
        references.length ? `Referenced project files:\n${references.map((path) => `- ${JSON.stringify(path)}`).join("\n")}` : "",
        files.length ? `Attached files:\n${files.map((path) => `- ${JSON.stringify(path)}`).join("\n")}` : "",
      ].filter(Boolean).join("\n\n"),
      images: images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.dataUrl.slice(5, image.dataUrl.indexOf(";")), data: image.dataUrl.slice(image.dataUrl.indexOf(",") + 1) } })),
    }
  }
  function clearSentAttachments() {
    setImages(current => current.filter(image => !images.includes(image)))
    setReferences(current => current.filter(path => !references.includes(path)))
    setFiles(current => current.filter(path => !files.includes(path)))
  }

  function submit(held = false) {
    if (waitingForView || (sendWhenReady && !held)) return
    const trimmed = text.trim()
    if (!trimmed && !images.length && !files.length) return
    if (disabled) {
      if (readOnly || forking) return
      if (connection !== "closed") setSendWhenReady(true)
      // The next mount reads the draft during render, before this one's unmount flush.
      else if (onReconnect) { persistDraft({ key: draftKey, text }); onReconnect() }
      return
    }
    if (loadingImages || !imagesLoaded) return
    const parsed = trimmed.match(/^\/([\w:.-]+)(?:\s+([\s\S]*))?$/)
    if (parsed) {
      const command = findComposerCommand(allCommands, parsed[1]!)
      if (!command) { setAttachmentError(unknownCommandError(parsed[1]!)); return }
      if (command.action) { runGuiCommand(command, parsed[2]?.trim() ?? "", true); return }
    } else if (trimmed === "/") { setMenuDismissed(false); return }
    const { text: prompt, images: blocks } = withAttachments(trimmed)
    const content: UserContent = blocks.length ? [...blocks, ...(prompt ? [{ type: "text" as const, text: prompt }] : [])] : prompt
    void send(() => onSend(content), () => {
      replaceAcknowledgedText("")
      clearSentAttachments()
    })
  }

  function unknownCommandError(name: string) {
    return terminalCommands.includes(name.toLowerCase())
      ? `/${name} isn’t available in the app. Run it in the terminal.`
      : `Unknown command /${name}. Use /help to browse available commands.`
  }

  function runGuiCommand(command: ComposerCommand, value: string, submitted = false) {
    if (editDraft?.queued) {
      setAttachmentError("This command cannot be queued. Cancel editing to run it.")
      return
    }
    if (command.disabled) { setAttachmentError(busy ? "Stop the current turn before changing this setting." : "Noa is still connecting."); return }
    setAttachmentError(undefined)
    const action = command.action!
    if (PICKER_ACTIONS.includes(action) && !value && (commandChoices || BUILTIN_PICKERS.includes(action))) {
      if (!BUILTIN_PICKERS.includes(action) && !commandChoices?.(action)?.length) { setAttachmentError(PICKER_EMPTY[action] ?? `/${command.name} has nothing to choose from yet.`); return }
      setBrowserSearch("")
      if (slash) { replaceSlash(`/${command.name} `); setBrowserOpen(false) }
      else { setBrowserAction(action); setBrowserOpen(true) }
      textareaRef.current?.focus(); return
    }
    if (action === "model") {
      onModel(value)
      onNotice?.(`Switched to ${models.find((m) => m.value === value || m.displayName.toLowerCase() === value.toLowerCase())?.displayName ?? value}`)
    } else if (action === "effort") {
      if (value !== "default" && !effortLevels.includes(value)) { setAttachmentError("Choose one of this model’s supported effort levels."); return }
      onEffort(value === "default" ? null : value)
      onNotice?.(`Set effort to ${value}`)
    } else if (action === "permissions") {
      if (!permissionModes.some((option) => option.value === value) || modeUnavailable(value as PermissionMode)) { setAttachmentError("Choose an available permission mode."); return }
      const label = permissionModes.find((option) => option.value === value)?.label ?? value
      void selectMode(value as PermissionMode).then((applied) => { if (applied) onNotice?.(`Permission mode: ${label}`) })
    } else if (PICKER_ACTIONS.includes(action) && commandChoices) {
      const typed = value.toLowerCase()
      const choice = commandChoices(action)?.find((option) => option.value === value || option.value.toLowerCase() === typed || option.name.toLowerCase() === typed)
      if (!choice) { setAttachmentError(`“${value}” isn’t an option for /${command.name}. Run /${command.name} to pick one.`); return }
      onCommand(action, choice.value)
    } else if (action === "help" || action === "skills") {
      setBrowserFilter(action === "skills" ? "Skills" : undefined)
      setBrowserSearch(""); setBrowserOpen(true); setBrowserAction(undefined); setMenuDismissed(false); if (slash) replaceSlash(""); textareaRef.current?.focus(); return
    } else {
      if (value && !["btw", "fork", "rename", "copy", ...PICKER_ACTIONS].includes(action)) { setAttachmentError(`/${command.name} does not take arguments.`); return }
      if (action === "btw" && value) {
        if (loadingImages || !imagesLoaded) return
        const question = withAttachments(value)
        void send(() => onCommand(action, question.text, question.images), () => {
          clearSentAttachments()
          if (submitted) replaceAcknowledgedText("")
          else if (slash) replaceAcknowledgedText(text.slice(0, slash.start) + text.slice(slash.end))
        })
      } else if (action === "btw" && (images.length || files.length || references.length)) {
        // With no question yet, they wait in the side chat's composer.
        if (loadingImages || !imagesLoaded) return
        void send(() => onCommand(action, value, undefined, { images, files, references }), clearSentAttachments)
      } else onCommand(action, value)
    }
    if (slash && !(action === "btw" && value)) replaceSlash("")
    setBrowserOpen(false); setBrowserAction(undefined); setBrowserSearch(""); setMenuDismissed(true)
  }

  function pickCommand(command: ComposerCommand, completeOnly = false) {
    if (command.disabled) return
    if (command.value !== undefined) { runGuiCommand(command, command.value); return }
    if (command.action && !completeOnly) { runGuiCommand(command, ""); return }
    if (command.type === "local" && !command.argumentHint && !completeOnly) {
      void send(() => onSend(`/${command.name}`), () => {
        if (slash) replaceAcknowledgedText(text.slice(0, slash.start) + text.slice(slash.end))
      })
    } else if (slash) replaceSlash(`/${command.name} `)
    else setText(`/${command.name} `)
    setBrowserOpen(false); setBrowserAction(undefined); setBrowserFilter(undefined); setBrowserSearch(""); setMenuDismissed(false)
    textareaRef.current?.focus()
  }

  function replaceSlash(next: string, focus = true) {
    if (!slash) return
    setText((value) => value.slice(0, slash.start) + next + value.slice(slash.end))
    const position = slash.start + next.length
    setCaret(position)
    if (!focus) return
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(position, position)
    })
  }

  function pickMention(entry: MentionEntry) {
    if (!mention) return
    setReferences((items) => (items.includes(entry.path) ? items : [...items, entry.path]))
    setText((value) => value.slice(0, mention.start) + value.slice(mention.end))
    setCaret(mention.start)
    setMentionDismissed(true)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(mention.start, mention.start)
    })
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) {
    // CJK IME: Enter confirms a composition and must not send.
    if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.defaultPrevented) return
    const justEndedComposition = performance.now() - compositionEndAt.current < 50
    compositionEndAt.current = -Infinity
    if (e.key === "Enter" && justEndedComposition) return

    if (mentionOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        if (mentionItems.length) setMentionIndex((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + mentionItems.length) % mentionItems.length)
        return
      }
      if (e.key === "Enter" || e.key === "Tab") {
        if (mentionItems.length) {
          e.preventDefault()
          pickMention(mentionItems[mentionIndex] ?? mentionItems[0]!)
          return
        }
        if (mentionLoading) { e.preventDefault(); return }
      }
      if (e.key === "Escape") {
        e.preventDefault()
        setMentionDismissed(true)
        return
      }
    }

    if (menuOpen) {
      if (rootSlashEntries && selectableRootEntries.length > 0) {
        if (submenuKeyboard && activeSubmenuEntry) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault()
            const step = e.key === "ArrowDown" ? 1 : -1
            const subItems = activeSubmenuEntry.items
            if (subItems.length) {
              setSubmenuIndex((i) => {
                let next = i
                for (let attempts = 0; attempts < subItems.length; attempts++) {
                  next = (next + step + subItems.length) % subItems.length
                  if (!subItems[next]?.disabled) return next
                }
                return i
              })
            }
            return
          }
          if (e.key === "ArrowLeft") {
            e.preventDefault()
            setOpenSubmenuKey(undefined)
            setSubmenuKeyboard(false)
            return
          }
          if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
            const subItem = activeSubmenuEntry.items[submenuIndex]
            if (subItem && !subItem.disabled) {
              e.preventDefault()
              pickCommand(subItem, e.key === "Tab")
              return
            }
          }
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault()
          const step = e.key === "ArrowDown" ? 1 : -1
          setOpenSubmenuKey(undefined)
          setSubmenuKeyboard(false)
          setMenuIndex((i) => {
            let next = i
            for (let attempts = 0; attempts < selectableRootEntries.length; attempts++) {
              next = (next + step + selectableRootEntries.length) % selectableRootEntries.length
              const candidate = selectableRootEntries[next]
              const isDisabled = candidate?.kind === "submenu" ? candidate.disabled : candidate?.command.disabled
              if (!isDisabled) return next
            }
            return i
          })
          return
        }
        const entry = selectableRootEntries[menuIndex]
        if (e.key === "ArrowRight" && entry?.kind === "submenu" && !entry.disabled) {
          e.preventDefault()
          openSlashSubmenu(entry.key, true)
          return
        }
        if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && entry) {
          e.preventDefault()
          if (entry.kind === "submenu") {
            if (!entry.disabled) openSlashSubmenu(entry.key, true)
          } else {
            pickCommand(entry.command, e.key === "Tab")
          }
          return
        }
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        const step = e.key === "ArrowDown" ? 1 : -1
        if (menuItems.length) setMenuIndex((i) => {
          let next = i
          for (let attempts = 0; attempts < menuItems.length; attempts++) {
            next = (next + step + menuItems.length) % menuItems.length
            if (!menuItems[next]?.disabled) return next
          }
          return i
        })
        return
      }
      // Enter runs what was typed: a name that no command contains is reported, not swapped for a loose match.
      const item = menuItems[menuIndex]
      const typed = slash && !browserOpen && !submenu ? slash.query.toLowerCase() : undefined
      const names = item ? [item.name, ...(item.aliases ?? [])].map((name) => name.toLowerCase()) : []
      if (e.key === "Enter" && !e.shiftKey && item && typed && !names.includes(typed) && (terminalCommands.includes(typed) || !names.some((name) => name.includes(typed)))) {
        e.preventDefault()
        setAttachmentError(unknownCommandError(slash!.query))
        return
      }
      if (e.key === "Tab" || e.key === "Enter" && !e.shiftKey && item) {
        e.preventDefault()
        if (menuItems[menuIndex]) pickCommand(menuItems[menuIndex], e.key === "Tab")
        return
      }
    }

    if (e.key === "Escape" && busy) {
      e.preventDefault()
      onInterrupt()
      return
    }

    // "modifier-enter-multiline": a single-line draft sends on plain Enter; once it spans lines, Enter needs the modifier.
    const plainEnterSends = sendShortcut === "enter" || (sendShortcut === "modifier-enter-multiline" && !text.includes("\n"))
    if (e.key === "Enter" && !e.shiftKey && (plainEnterSends || e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      submit()
    }
  }

  const modelItems: PickerItem[] = models.map((m, i) => ({
    key: m.value,
    title: m.value === "default" ? "Default" : m.displayName,
    active: m.value === currentModel?.value,
    disabled: busy && m.value !== currentModel?.value,
    onSelect: () => onModel(m.value),
    heading: i === 0 ? "Select model" : undefined,
  }))
  const providerItems: PickerItem[] = onProvider && providers && providers.length > 1
    ? providers.map((provider, i) => ({
        key: `provider:${provider.id}`,
        title: provider.name,
        active: provider.active,
        disabled: (busy || !!providerPending) && !provider.active,
        onSelect: () => { if (!provider.active) onProvider(provider.id) },
        heading: i === 0 ? "Provider" : undefined,
      }))
    : []

  const idlePlaceholder = useMemo(() => {
    if (personalMode) return PERSONAL_PLACEHOLDER
    const pool = newTask ? NEW_TASK_PLACEHOLDERS : REPLY_PLACEHOLDERS
    return pool[Math.floor(Math.random() * pool.length)]!
  }, [newTask, personalMode])

  return (
    <div ref={composerRef} data-new-task={newTask ? (personalMode ? "personal" : "coding") : undefined} className="noa-agent-composer relative">
      {!newTask && rateLimit && onDismissRateLimit && (
        <div className="mb-2">
          <RateLimitNotice info={rateLimit} onDismiss={onDismissRateLimit} />
        </div>
      )}
      {mentionPresence.mounted && (
        <div data-state={mentionPresence.closing ? "closing" : "open"} className="noa-slash-menu noa-floating-panel absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-panel bg-[var(--bg-card)]">
          <div className="flex items-center justify-between gap-stack border-b border-[var(--divider-subtle)] px-3 py-2 text-caption text-[var(--sidebar-text-muted)]">
            <span>Reference a file</span>
            {mention?.query && <span className="truncate font-mono">@{mention.query}</span>}
          </div>
          <div id="noa-file-mentions" role="listbox" aria-label="Project files" className="max-h-[min(320px,45vh)] overflow-y-auto p-inset-menu">
            {!mentionItems.length && (
              <p className="m-0 px-3 py-5 text-center text-body text-[var(--sidebar-text-muted)]">
                {mentionLoading ? "Searching…" : "No matching files"}
              </p>
            )}
            {mentionItems.map((entry, i) => {
              const cut = entry.path.lastIndexOf("/")
              return (
                <button
                  id={`noa-file-option-${i}`}
                  key={entry.path}
                  type="button"
                  role="option"
                  aria-selected={i === mentionIndex}
                  onMouseEnter={() => setMentionIndex(i)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickMention(entry)}
                  className={`noa-slash-option flex min-h-9 w-full items-center gap-related rounded-lg px-2 py-2 text-left text-body ${i === mentionIndex ? "is-selected" : ""}`}
                >
                  <FileText size="sm" className="shrink-0 text-[var(--sidebar-text-muted)]" />
                  <span className="min-w-0 truncate">{entry.name}</span>
                  {cut > 0 && <span className="min-w-0 flex-1 truncate text-right text-caption text-[var(--sidebar-text-muted)]">{entry.path.slice(0, cut + 1)}</span>}
                </button>
              )
            })}
          </div>
          <div className="flex gap-stack border-t border-[var(--divider-subtle)] px-3 py-2 text-caption text-[var(--sidebar-text-muted)]">
            <span>↑↓ Navigate</span>
            <span>↵ Reference</span>
            <span className="ml-auto">Esc Close</span>
          </div>
        </div>
      )}
      {slashMenuPresence.mounted && (
        <SlashCommandMenu
          items={menuItems}
          entries={rootSlashEntries}
          compact={!!slash && !browserOpen && !submenu}
          index={menuIndex}
          openSubmenuKey={openSubmenuKey}
          submenuIndex={submenuIndex}
          title={menuTitle}
          query={slashQuery}
          disabled={disabled}
          closing={slashMenuPresence.closing}
          onIndex={setMenuIndex}
          onSelect={(command) => {
            setOpenSubmenuKey(undefined)
            setSubmenuKeyboard(false)
            pickCommand(command)
          }}
          onOpenSubmenu={openSlashSubmenu}
          onSubmenuIndex={setSubmenuIndex}
          onQuery={(value) => {
            if (argumentCommand) {
              replaceSlash(`/${argumentCommand.name} ${value}`, false)
            } else {
              setBrowserSearch(value)
            }
          }}
          onKeyDown={onKeyDown}
        />
      )}

      <div className="noa-agent-input relative flex flex-col">
        <ComposerMascots visible={Boolean(newTask) && !personalMode} choice={mascot} greeting={greeting} userName={userName} />
        {editDraft && !editDraft.silent && (
          <div className="flex items-center gap-related border-b border-[var(--divider-subtle)] px-3 py-2 text-caption text-[var(--sidebar-text-muted)]">
            <Edit2 size="xs" />
            <span className="min-w-0 flex-1 truncate">{editDraft.label ?? "Edit and resend"}</span>
            <button
              type="button"
              onClick={() => {
                setText("")
                setImages([])
                setReferences([])
                setFiles([])
                onCancelEdit?.()
              }}
              className="rounded p-1 hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
              aria-label="Cancel edit"
            >
              <X size="xs" />
            </button>
          </div>
        )}
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(event) => { void addImages(Array.from(event.target.files ?? [])); event.target.value = "" }} />
        {(images.length > 0 || files.length > 0) && (
          <div className="flex flex-wrap gap-related px-3 pt-3">
            {files.map((path) => (
              <FileAttachmentCard key={path} path={path} onRemove={() => setFiles((items) => items.filter((item) => item !== path))} />
            ))}
            {images.map((image) => (
              <div key={image.id} className="noa-attachment relative">
                <button
                  type="button"
                  aria-label={`Preview ${image.name}`}
                  onClick={() => {
                    const index = images.findIndex((item) => item.id === image.id)
                    if (index >= 0) setImagePreview(index)
                  }}
                  className="block size-[122px] cursor-zoom-in overflow-hidden rounded-2xl"
                >
                  <img src={image.dataUrl} alt={image.name} className="size-full object-cover" />
                </button>
                <span aria-hidden="true" className="noa-attachment-ring" />
                <button
                  type="button"
                  aria-label={`Remove image ${image.name}`}
                  onClick={() => removeImage(image)}
                  className="noa-attachment-remove"
                >
                  <X size="xs" />
                </button>
              </div>
            ))}
          </div>
        )}
        {pendingImages > 0 && (
          <div className="flex flex-wrap gap-related px-3 pt-3" aria-label="Adding images">
            {Array.from({ length: pendingImages }, (_, index) => (
              <div key={index} className="noa-attachment-pending size-[122px] rounded-2xl border border-[var(--border-default)]" />
            ))}
          </div>
        )}
        {attachmentError && <p role="alert" className="m-0 px-3 pt-2 text-caption text-[#C24444]">{attachmentError}</p>}
        {references.length > 0 && (
          <div className="flex flex-wrap gap-bind px-2 pb-1.5 pt-2">
            {references.map((path) => (
              <span
                key={path}
                className="flex max-w-full items-center gap-bind rounded-md bg-[var(--surface-page)] px-2 py-1 text-caption"
              >
                <FileText size="xs" />
                <span className="truncate" title={path}>
                  {path}
                </span>
                <button
                  aria-label={`Remove reference ${path}`}
                  onClick={() => setReferences((items) => items.filter((item) => item !== path))}
                >
                  <X size="xs" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="relative flex items-end">
          <div className={`noa-composer-add absolute left-[var(--noa-composer-edge-action-inset)] z-10 ${multiline ? "bottom-2" : "top-1/2 -translate-y-1/2"}`}>
            <Picker
            align="left"
            hideChevron
            iconOnly
            label={<ComposerPlusIcon />}
            ariaLabel={personalMode ? "Add attachment" : "Add task context"}
            items={[
              { key: "images", title: "Add photos", icon: <Photo size="sm" />, active: false, onSelect: () => fileRef.current?.click() },
              {
                key: "files",
                title: personalMode ? "Files" : "Files and folders",
                icon: <FileText size="sm" />,
                active: false,
                onSelect: () => {
                  const el = textareaRef.current
                  const at = el?.selectionStart ?? text.length
                  const lead = at > 0 && !/\s/.test(text[at - 1]!) ? " " : ""
                  setText(text.slice(0, at) + lead + "@" + text.slice(at))
                  const next = at + lead.length + 1
                  setCaret(next)
                  setMentionDismissed(false)
                  requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(next, next) })
                },
              },
              ...(!personalMode ? [
                {
                  key: "skills",
                  title: "Skills",
                  icon: <List size="sm" />,
                  active: false,
                  onSelect: () => {
                    setBrowserSearch("")
                    setBrowserOpen(true)
                    setBrowserFilter("Skills")
                    setMenuDismissed(false)
                    textareaRef.current?.focus()
                  },
                },
                {
                  key: "commands",
                  title: "Commands",
                  icon: <Terminal size="sm" />,
                  active: false,
                  onSelect: () => {
                    setBrowserSearch("")
                    setBrowserOpen(true)
                    setBrowserFilter(undefined)
                    setMenuDismissed(false)
                    textareaRef.current?.focus()
                  },
                },
              ] : []),
            ]}
            menuTitle="Add"
          />
          </div>
          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length) }}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
              onPaste={(event) => {
                const files = Array.from(event.clipboardData.items).filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter((file): file is File => file !== null)
                if (files.length) { event.preventDefault(); void addImages(files) }
              }}
              onKeyDown={onKeyDown}
              onFocus={() => setInputFocused(true)}
              onBlur={(event) => {
                if (event.relatedTarget instanceof Element && event.relatedTarget.closest(".noa-slash-submenu")) return
                if (event.relatedTarget instanceof Node && composerRef.current?.contains(event.relatedTarget)) return
                setInputFocused(false)
                setOpenSubmenuKey(undefined)
                setSubmenuKeyboard(false)
                setBrowserOpen(false)
                setBrowserAction(undefined)
                setBrowserSearch("")
              }}
              aria-autocomplete="list"
              aria-controls={mentionOpen ? "noa-file-mentions" : menuOpen ? "noa-slash-commands" : undefined}
              aria-activedescendant={mentionOpen && mentionItems[mentionIndex] ? `noa-file-option-${mentionIndex}` : menuOpen && menuItems[menuIndex] ? `noa-slash-option-${menuIndex}` : undefined}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => { setComposing(false); compositionEndAt.current = performance.now() }}
              placeholder={readOnly ? "Running in a terminal" : connection === "closed" ? onReconnect ? "Send to reconnect" : "Noa disconnected" : disabled && connectingSlow ? "Starting Noa…" : busy ? (personalMode ? "Message Noa…" : followUpMode === "steer" ? "Add a follow-up…" : "Add a follow-up to the queue…") : idlePlaceholder}
              aria-label="Task instruction"
              disabled={!!readOnly && disabled}
              rows={1}
              className={`noa-scroll-fade field-sizing-content w-full min-h-[40px] max-h-[min(25dvh,var(--composer-editor-max-height,25dvh))] resize-none border-none bg-transparent pl-[var(--noa-composer-text-inset)] pr-[var(--noa-composer-text-inset)] pt-[11px] pb-[7px] ${editorTypography} outline-none placeholder:text-[var(--text-tertiary)] placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap ${systemCaret ? "" : "caret-transparent"} ${ultrathink ? "[-webkit-text-fill-color:transparent]" : ""}`}
            />
            {ultrathink && <UltrathinkText textareaRef={textareaRef} value={text} className={`pl-[var(--noa-composer-text-inset)] pr-[var(--noa-composer-text-inset)] pt-[11px] pb-[7px] ${editorTypography}`} />}
            <span ref={textareaMetricsRef} aria-hidden="true" className={`pointer-events-none invisible absolute left-0 top-0 w-max whitespace-nowrap ${editorTypography}`}>Mm汉</span>
            {text === "/" && menuOpen && !browserOpen && !submenu && !composing && (
              <span
                aria-hidden="true"
                className={`noa-slash-filter-hint pointer-events-none absolute inset-0 overflow-hidden whitespace-nowrap pl-[var(--noa-composer-text-inset)] pr-[var(--noa-composer-text-inset)] pt-[11px] pb-[7px] ${editorTypography}`}
              >
                <span className="invisible">/</span>
                <span className="ml-[3px] text-[var(--text-tertiary)]">Type to filter</span>
              </span>
            )}
            {!systemCaret && <ComposerCaret textareaRef={textareaRef} metricsRef={textareaMetricsRef} value={text} disabled={!!readOnly && disabled} />}
          </div>
          <button
            type="button"
            onClick={busy && !editDraft?.queued && empty && !sendWaiting ? onInterrupt : () => submit()}
            disabled={sendWaiting || ((!busy || editDraft?.queued) && (connection === "closed" && !onReconnect || forking || !!readOnly && disabled || loadingImages || !imagesLoaded || empty))}
            aria-busy={sendWaiting || undefined}
            aria-label={sendWaiting ? "Waiting to send" : editDraft?.queued ? "Save queued message" : busy && empty ? "Stop (Esc)" : busy ? (personalMode ? (followUpMode === "steer" ? "Send now" : "Send next") : followUpMode === "steer" ? "Steer" : "Queue message") : (personalMode ? "Send message" : "Run task")}
            title={sendWaiting ? "Sends when Noa is ready" : editDraft?.queued ? "Save queued message; queue stays paused" : busy && empty ? "Stop (Esc)" : busy ? (personalMode ? (followUpMode === "steer" ? "Send without interrupting" : "Send after this reply") : followUpMode === "steer" ? "Submit without interrupting the model" : "Queue after the current turn") : (personalMode ? "Send message" : "Run task")}
            data-action={busy && empty ? "stop" : busy ? followUpMode : "send"}
            className={`noa-primary-action absolute right-[var(--noa-composer-edge-action-inset)] z-10 flex size-[23px] shrink-0 items-center justify-center rounded-[6px] transition-[background-color,color,opacity,transform] noa-press ${multiline ? "bottom-2" : "top-1/2 -translate-y-1/2"} ${
              busy && !editDraft?.queued && !empty
                ? "bg-[var(--text-primary,#2D2D2B)] text-[var(--surface-page,#FFFFFF)] hover:opacity-90 disabled:opacity-50"
                : "bg-transparent text-[var(--text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-60"
            }`}
          >
            {sendWaiting
              ? <span aria-hidden="true" className="size-3 rounded-full border border-current border-r-transparent motion-safe:animate-spin" />
              : busy && !editDraft?.queued && empty
              ? <ComposerStopIcon />
              : busy && !editDraft?.queued ? followUpMode === "steer" ? <Steer size="sm" /> : <Queue size="sm" /> : (
                <ComposerReturnIcon />
              )}
          </button>
        </div>
        {argumentCommand?.argumentHint && !submenu && <p className="m-0 px-3 pb-1.5 text-caption text-[var(--sidebar-text-muted)]">/{argumentCommand.name} {argumentCommand.argumentHint}</p>}
      </div>
      <div data-coding-footer={!personalMode || undefined} data-wide-mode={!personalMode && (!currentMode || mode === "acceptEdits" || mode === "bypassPermissions") || undefined} className="noa-agent-footer mt-[5.6px] flex min-h-[23px] items-center justify-between gap-related px-[7.5px]">
        <div data-footer-group="project" className="-ms-1 flex min-w-0 items-center">
          {newTask && (
            rateLimit && onDismissRateLimit ? <RateLimitNotice info={rateLimit} inline onDismiss={onDismissRateLimit} /> : !personalMode && <>
            <Picker
              footerControl="project"
              ariaLabel={`Project: ${(worktreeOf ?? cwd).split("/").pop() || "/"}`}
              align="left"
              label={
                <>
                  <Folder className="shrink-0" />
                  <span className="noa-agent-project-label min-w-0 truncate">{(worktreeOf ?? cwd).split("/").pop() || "/"}</span>
                </>
              }
              items={projects
                .filter((p) => !p.missing && p.kind !== "personal")
                .map((p) => ({
                  key: p.path,
                  title: p.name,
                  description: p.path,
                  active: p.path === (worktreeOf ?? cwd),
                  onSelect: () => onProject(p.path),
                }))}
            />
            <EnvironmentMenu cwd={cwd} branch={branch} onBranchChange={onBranchChange} worktree={!!worktreeOf} canToggleWorktree={newTask} onWorktree={onWorktree} />
            </>
          )}
        </div>
        <div data-footer-group="options" className="ml-auto flex min-w-0 items-center">
          <Picker
            footerControl={personalMode ? undefined : "model"}
            ariaLabel="Model and reasoning effort"
            modelPicker
            hideChevron={personalMode}
            label={
              <>
                <span className="noa-agent-model-name max-w-[112px] truncate text-[var(--text-primary)]">
                  {currentModel?.displayName ?? model ?? (disabled ? savedModelLabel : undefined) ?? "Model"}
                </span>
                {currentModel?.supportsEffort && effort && currentModel.supportedEffortLevels?.includes(effort) && (
                  <span className="noa-agent-effort-label ms-1 capitalize text-[var(--text-tertiary)]">{effort}</span>
                )}
              </>
            }
            disabled={modelDisabled || models.length === 0}
            items={[...modelItems, ...providerItems]}
            header={effortLevels.length > 0 ? (toggleModels, active) => (
              <EffortSlider
                levels={effortLevels}
                effort={effort ?? null}
                modelName={currentModel?.displayName ?? ""}
                active={active}
                onEffort={onEffort}
                onToggleModels={toggleModels}
              />
            ) : undefined}
          />
          {/* Personal chats choose what runs without asking in Connectors, not with a session mode. */}
          {!personalMode && (
            <Picker
              footerControl="mode"
              hideChevron
              label={
                <>
                  <SlidersHorizontal size="sm" className="noa-agent-mode-icon shrink-0" aria-hidden="true" />
                  <span className="noa-agent-mode-label">{currentMode?.label ?? "Permissions"}</span>
                </>
              }
              ariaLabel={currentMode?.label ?? "Permissions"}
              compactPadding
              disabled={modelDisabled}
              tone={mode === "bypassPermissions" ? "danger" : undefined}
              items={permissionModes.map((m) => ({
                key: m.value,
                title: m.label,
                description: modeUnavailable(m.value) ? "Not available for the selected model" : m.description,
                active: m.value === mode,
                disabled: modeUnavailable(m.value),
                danger: m.value === "bypassPermissions",
                onSelect: () => void selectMode(m.value),
              }))}
              menuTitle="Permissions · this session"
            />
          )}
          {/* A new task has only the baseline prompt, whose sliver reads as a loading spinner. */}
          {contextUsage && !newTask && (
            <span
              ref={contextRef}
              className="noa-composer-context relative inline-flex shrink-0 items-center text-[var(--sidebar-text-muted)]"
            >
              <button
                type="button"
                data-footer-control="context"
                aria-label={`Context window, ${Math.round(contextUsage.percentage)}% used`}
                aria-haspopup="dialog"
                aria-expanded={contextOpen}
                onClick={() => setContextOpen(open => !open)}
                className="inline-flex h-[23px] w-8 cursor-pointer items-center justify-center rounded-[var(--noa-highlight-radius-xs)] transition-colors hover:bg-[var(--noa-highlight-fill)] aria-expanded:bg-[var(--noa-highlight-fill)] focus-visible:outline focus-visible:outline-1"
              >
                <span aria-hidden="true" data-context-meter="" className="flex h-2.5 w-6 shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)] p-0.5 [[data-theme=dark]_&]:bg-[color-mix(in_srgb,var(--text-primary)_16%,transparent)]">
                  {contextUsage.percentage > 0 && <span className="h-full min-w-1.5 rounded-full transition-[width] duration-300" style={{ width: `${Math.min(100, contextUsage.percentage)}%`, background: usageColor(contextUsage.percentage) }} />}
                </span>
              </button>
              {contextOpen && (
                <div
                  role="dialog"
                  aria-label="Context window"
                  className="noa-floating-panel absolute bottom-full right-0 z-40 mb-2 flex max-h-[min(640px,70vh)] w-[360px] max-w-[calc(100vw-2rem)] flex-col overflow-y-auto overscroll-contain rounded-[var(--menu-popover-radius)] bg-[var(--bg-card)] py-2 text-caption tabular-nums text-[var(--text-primary)] shadow-[var(--menu-shadow)]"
                >
                  <button
                    type="button"
                    aria-expanded={contextUsage.categories?.length ? contextBreakdown : undefined}
                    disabled={!contextUsage.categories?.length}
                    onClick={() => setContextBreakdown(open => !open)}
                    className="group flex min-h-5 items-center gap-related px-4 py-1 text-start text-[var(--sidebar-text-muted)]"
                  >
                    <span>Context window</span>
                    <span className="ms-auto">{contextSummary(contextUsage)}</span>
                    {!!contextUsage.categories?.length && <ChevronRight size="xs" className={`shrink-0 transition-transform group-hover:text-[var(--text-primary)] ${contextBreakdown ? "rotate-90" : ""}`} />}
                  </button>
                  {contextBreakdown && contextUsage.categories?.length
                    ? <div className="px-2"><ContextUsageCard usage={contextUsage} inPopover /></div>
                    : <span className="px-4 pb-1 pt-1"><UsageBar percentage={contextUsage.percentage} label="Context window" /></span>}
                  {contextUsage.percentage >= 50 && (
                    <span className="flex min-h-5 items-center gap-related px-4 py-1">
                      <span className="min-w-0 flex-1 truncate text-[var(--sidebar-text-muted)]">{autoCompactHint}</span>
                      <button
                        type="button"
                        disabled={busy || disabled}
                        title={busy ? "Available when Claude finishes this turn" : undefined}
                        onClick={() => void send(() => onSend("/compact"), () => setContextOpen(false))}
                        className="h-6 shrink-0 rounded-[var(--noa-highlight-radius-xs)] border border-[var(--border-default)] px-2 text-[var(--text-primary)] transition-colors hover:bg-[var(--noa-highlight-fill)] disabled:opacity-40 disabled:hover:bg-transparent"
                      >
                        Compact
                      </button>
                    </span>
                  )}
                  {autoCompactSetting && (
                    <>
                      <span className="mx-4 my-1 h-px shrink-0 bg-[var(--border-default)]" />
                      <div className="flex flex-col gap-0 px-4 py-1" data-auto-compact-setting="">
                        <div className="flex min-h-5 items-center justify-between gap-related">
                          <span className="min-w-0 truncate text-[var(--text-primary)]">Auto-compact window</span>
                          <button
                            ref={autoCompactTriggerRef}
                            type="button"
                            data-auto-compact-trigger=""
                            aria-label="Auto-compact window"
                            aria-haspopup="menu"
                            aria-expanded={!!autoCompactMenu}
                            disabled={autoCompactSetting.envLocked || autoCompactSaving || disabled || !!readOnly || !onAutoCompactWindow}
                            title={autoCompactSetting.envLocked ? "Controlled by CLAUDE_CODE_AUTO_COMPACT_WINDOW" : undefined}
                            onClick={() => {
                              if (autoCompactMenu) { setAutoCompactMenu(undefined); return }
                              if (autoCompactTriggerRef.current) setAutoCompactMenu(anchorBelow(autoCompactTriggerRef.current))
                            }}
                            className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-bind rounded-[var(--noa-highlight-radius-xs)] px-2 text-[var(--text-primary)] transition-colors hover:bg-[var(--noa-highlight-fill)] disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                          >
                            <span>{autoCompactSetting.label}</span>
                            <ComposerChevronIcon size="xs" className="text-[var(--sidebar-text-muted)]" />
                          </button>
                        </div>
                        <span className="text-[var(--sidebar-text-muted)]">{autoCompactSetting.caption}</span>
                      </div>
                      {autoCompactMenu && (
                        <PopupMenu
                          anchor={autoCompactMenu}
                          label="Auto-compact window"
                          trigger={autoCompactTriggerRef.current}
                          minWidth={160}
                          onClose={() => setAutoCompactMenu(undefined)}
                          entries={[
                            {
                              key: "auto",
                              label: "Auto",
                              checked: !autoCompactSetting.userSet && !autoCompactSetting.envLocked,
                              onSelect: () => pickAutoCompactWindow("auto"),
                            },
                            ...autoCompactSetting.windows.map((w) => ({
                              key: String(w),
                              label: compactTokens(w),
                              checked: autoCompactSetting.userSet && autoCompactSetting.currentWindow === w,
                              disabled: w !== autoCompactSetting.currentWindow && contextUsage.totalTokens >= w,
                              onSelect: () => pickAutoCompactWindow(w),
                            })),
                          ]}
                        />
                      )}
                    </>
                  )}
                  {hasPlanUsage(contextUsage) && (
                    <>
                      <span className="mx-4 my-1 h-px shrink-0 bg-[var(--border-default)]" />
                      <span className="flex min-h-5 items-center px-4 py-1 text-[var(--sidebar-text-muted)]">Plan usage limits</span>
                      <PlanUsageRows usage={contextUsage} rowClassName="px-4 py-1" />
                    </>
                  )}
                </div>
              )}
            </span>
          )}
        </div>
      </div>
      {imagePreview !== undefined && images.length > 0 && (
        <Lightbox
          items={images.map((image) => ({ src: image.dataUrl, alt: image.name, name: image.name }))}
          index={Math.min(imagePreview, images.length - 1)}
          onIndex={setImagePreview}
          onClose={() => setImagePreview(undefined)}
        />
      )}
      {dialog}
    </div>
  )
})

export interface CommandChoice { name: string; value: string; description?: string; active?: boolean }
// Commands that open a list of options in the composer menu when they run without an argument; the composer
// builds the first three itself, and the app supplies the rest through `commandChoices`.
const BUILTIN_PICKERS: string[] = ["model", "effort", "permissions"]
const PICKER_ACTIONS: string[] = [...BUILTIN_PICKERS, "theme", "output-style", "advisor", "rewind", "memory"]
const PICKER_TITLES: Partial<Record<string, string>> = { model: "Model", effort: "Reasoning effort", permissions: "Permissions", theme: "Theme", "output-style": "Output style", advisor: "Advisor", rewind: "Rewind to", memory: "Memory files" }
const PICKER_EMPTY: Partial<Record<string, string>> = { rewind: "Nothing to rewind to yet.", memory: "This session hasn’t loaded any memory files from this project." }

interface PickerItem {
  key: string
  title: string
  description?: string
  active: boolean
  onSelect: () => void
  heading?: string
  icon?: ReactNode
  leading?: ReactNode
  danger?: boolean
  disabled?: boolean
}

// Spring presets for the effort slider: thumb travel, and the thumb's grow/shrink under hover or press.
const THUMB_TRAVEL = { stiffness: 300, damping: 27 }
const THUMB_GROW = { stiffness: 420, damping: 38 }
const THUMB_SETTLE = { stiffness: 220, damping: 26 }
const THUMB_PRESSED_SCALE = 32 / 28

function createSpring(initial: number, apply: (value: number) => void) {
  let value = initial
  let velocity = 0
  let frame = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    frame = 0
  }
  const jump = (next: number) => {
    stop()
    value = next
    velocity = 0
    apply(next)
  }
  const to = (target: number, { stiffness, damping }: { stiffness: number; damping: number }) => {
    stop()
    if (document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return jump(target)
    let last = performance.now()
    const step = (now: number) => {
      const dt = Math.min(0.064, Math.max(0, now - last) / 1000)
      last = now
      const substeps = Math.max(1, Math.ceil(dt / 0.004))
      for (let i = 0; i < substeps; i++) {
        velocity += (-stiffness * (value - target) - damping * velocity) * (dt / substeps)
        value += velocity * (dt / substeps)
      }
      if (Math.abs(velocity) < 0.001 && Math.abs(value - target) < 1e-4) return jump(target)
      apply(value)
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }
  return { jump, to, stop, get value() { return value } }
}

function EffortSlider({
  levels,
  effort,
  modelName,
  active,
  onEffort,
  onToggleModels,
}: {
  levels: string[]
  effort: string | null
  modelName: string
  active: boolean
  onEffort: (effort: string | null) => void
  onToggleModels: () => void
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const last = levels.length - 1
  // No explicit effort (or one this model lacks) means the model default, shown as "Default" with no thumb.
  const selected = effort ? levels.indexOf(effort) : -1
  const target = selected >= 0 && last > 0 ? selected / last : 0
  const label = selected >= 0 ? levels[selected]!.charAt(0).toUpperCase() + levels[selected]!.slice(1) : "Default"
  const drag = useRef<{ x: number; y: number; grab: number; moving: boolean } | null>(null)
  const hovered = useRef(false)
  const [pressing, setPressing] = useState(false)
  const mounted = useRef(false)
  const isMax = last > 0 && selected === last
  const maxPresence = usePresence(isMax, 300)
  // Reaching the top level by hand plays the burst and sweeps the fill in; arriving already there just shows it.
  const [burst, setBurst] = useState(0)
  const commit = (level: string | null) => {
    if (level !== null && last > 0 && level === levels[last] && level !== effort) setBurst((k) => k + 1)
    onEffort(level)
  }

  const springs = useMemo(() => {
    const set = (name: string) => (value: number) => trackRef.current?.style.setProperty(name, String(value))
    return { pos: createSpring(0, set("--effort-pos")), scale: createSpring(1, set("--effort-scale")) }
  }, [])
  useLayoutEffect(() => () => { springs.pos.stop(); springs.scale.stop() }, [springs])
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      springs.pos.jump(target)
      springs.scale.jump(1)
    } else if (!drag.current?.moving) springs.pos.to(target, THUMB_TRAVEL)
  }, [springs, target])

  const fraction = (clientX: number, grab = 0) => {
    const rect = trackRef.current!.getBoundingClientRect()
    return Math.min(1, Math.max(0, (clientX - rect.left - 12 - grab) / Math.max(1, rect.width - 24)))
  }
  const thumbCenter = () => {
    const rect = trackRef.current!.getBoundingClientRect()
    return rect.left + 12 + (rect.width - 24) * springs.pos.value
  }
  const choose = (ratio: number) => {
    const level = levels[Math.round(ratio * last)]!
    if (level !== effort) commit(level)
  }
  const growThumb = (grown: boolean) => springs.scale.to(grown ? THUMB_PRESSED_SCALE : 1, grown ? THUMB_GROW : THUMB_SETTLE)
  const release = (e: ReactPointerEvent) => {
    const state = drag.current
    drag.current = null
    setPressing(false)
    hovered.current = selected >= 0 && Math.abs(e.clientX - thumbCenter()) <= 17
    growThumb(hovered.current)
    if (state?.moving) springs.pos.to(Math.round(springs.pos.value * last) / Math.max(1, last), THUMB_TRAVEL)
  }

  return (
    <div className="noa-model-picker-header">
      <div className="noa-model-picker-controls" data-active={active}>
        <button type="button" onClick={onToggleModels} aria-label="Select model" className="noa-model-picker-view">
          <span className="noa-model-picker-labels">
            <span className="noa-model-picker-model">{modelName}</span>
            <ComposerChevronIcon size="xs" />
          </span>
        </button>
        <button
          type="button"
          aria-label="Use default effort"
          title="Use default effort"
          disabled={selected < 0}
          onClick={() => commit(null)}
          className="noa-model-picker-reset"
        >
          <RotateCcw size="sm" />
        </button>
      </div>
      <div className="noa-model-picker-slider" data-active={active}>
        <div
          ref={trackRef}
          role="slider"
          tabIndex={active ? 0 : -1}
          aria-label="Reasoning effort"
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={Math.max(0, selected)}
          aria-valuetext={label}
          data-empty={selected < 0}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            const onThumb = selected >= 0 && Math.abs(e.clientX - thumbCenter()) <= 17
            drag.current = { x: e.clientX, y: e.clientY, grab: onThumb ? e.clientX - thumbCenter() : 0, moving: false }
            setPressing(true)
            growThumb(true)
            if (!onThumb) choose(fraction(e.clientX))
          }}
          onPointerMove={(e) => {
            const state = drag.current
            if (!state) {
              const over = selected >= 0 && Math.abs(e.clientX - thumbCenter()) <= 17
              if (over !== hovered.current) {
                hovered.current = over
                growThumb(over)
              }
              return
            }
            if (!state.moving && (e.clientX - state.x) ** 2 + (e.clientY - state.y) ** 2 < 16) return
            state.moving = true
            const ratio = fraction(e.clientX, state.grab)
            springs.pos.jump(ratio)
            choose(ratio)
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onPointerLeave={() => {
            if (drag.current || !hovered.current) return
            hovered.current = false
            growThumb(false)
          }}
          onKeyDown={(e) => {
            if (["ArrowRight", "ArrowUp", "ArrowLeft", "ArrowDown"].includes(e.key)) e.preventDefault()
            if (e.key === "ArrowRight" || e.key === "ArrowUp") commit(levels[Math.min(last, selected + 1)]!)
            if (e.key === "ArrowLeft" || e.key === "ArrowDown") commit(levels[Math.max(0, selected - 1)]!)
          }}
          className="noa-model-picker-track"
        >
          <span aria-hidden="true" className="noa-model-picker-tag" data-open={pressing && selected >= 0}>
            {label}
          </span>
          <div className="noa-model-picker-range">
            {maxPresence.mounted && active && <EffortMaxEffects closing={maxPresence.closing} reveal={burst > 0} />}
          </div>
          {levels.map((level, i) => (
            <span
              key={level}
              className="noa-model-picker-tick"
              data-selected={i <= selected}
              style={{ left: `calc(12px + (100% - 24px) * ${last > 0 ? i / last : 0})` }}
            />
          ))}
          {burst > 0 && (
            <span key={burst} aria-hidden="true" className="noa-model-picker-burst">
              {Array.from({ length: 16 }, (_, i) => <span key={i} />)}
            </span>
          )}
          <span className="noa-model-picker-thumb" />
        </div>
      </div>
    </div>
  )
}

// Top effort level: a dot-matrix fill inside the filled track.
function EffortMaxEffects({ closing, reveal }: { closing: boolean; reveal: boolean }) {
  const grid = useRef<HTMLSpanElement>(null)
  const still = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  useLayoutEffect(() => {
    const el = grid.current
    const track = el?.closest<HTMLElement>(".noa-model-picker-track")
    const measure = () => track?.style.setProperty("--effort-track-w", `${track.offsetWidth}px`)
    measure()
    const observer = track ? new ResizeObserver(measure) : undefined
    if (track) observer?.observe(track)
    const stop = el ? startEffortPixelGrid(el, still, reveal) : undefined
    return () => {
      observer?.disconnect()
      stop?.()
    }
  }, [still])
  return (
    <span aria-hidden="true" className="noa-model-picker-max" data-state={closing ? "closing" : "open"}>
      <span className="noa-model-picker-max-fill">
        <span ref={grid} className="noa-model-picker-max-grid" />
      </span>
    </span>
  )
}

// Slider and model list share one panel: the panel height eases between them while each view slides and fades.
function PickerViews({ showingModels, slider, children }: { showingModels: boolean; slider: ReactNode; children: ReactNode }) {
  const sliderView = useRef<HTMLDivElement>(null)
  const listView = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number>()
  const [ready, setReady] = useState(false)

  useLayoutEffect(() => {
    const views = [sliderView.current!, listView.current!]
    views[0]!.toggleAttribute("inert", showingModels)
    views[1]!.toggleAttribute("inert", !showingModels)
    const measure = () => setHeight(views[showingModels ? 1 : 0]!.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    views.forEach((view) => observer.observe(view))
    return () => observer.disconnect()
  }, [showingModels])
  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <div className="noa-model-picker-views" data-ready={ready} style={{ height }}>
      <div ref={sliderView} className="noa-model-picker-view-pane">{slider}</div>
      <div ref={listView} className="noa-model-picker-view-pane noa-model-picker-list-motion" data-active={showingModels}>
        {children}
      </div>
    </div>
  )
}

function Picker({
  label,
  items,
  disabled,
  tone,
  align,
  hideChevron,
  ariaLabel,
  iconOnly,
  header,
  modelPicker,
  compactPadding,
  menuTitle,
  footerControl,
}: {
  label: ReactNode
  items: PickerItem[]
  disabled?: boolean
  tone?: "danger"
  align?: "left"
  hideChevron?: boolean
  ariaLabel?: string
  iconOnly?: boolean
  modelPicker?: boolean
  compactPadding?: boolean
  menuTitle?: string
  footerControl?: "project" | "model" | "mode"
  header?: (toggleModels: () => void, active: boolean) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const presence = usePresence(open)
  const [showingModels, setShowingModels] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const hasHeader = Boolean(header)
  const backToHeader = (restoreFocus: boolean) => {
    setShowingModels(false)
    if (restoreFocus) {
      requestAnimationFrame(() => {
        ref.current?.querySelector<HTMLButtonElement>(".noa-model-picker-view")?.focus()
      })
    }
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopPropagation()
      if (hasHeader && showingModels) {
        backToHeader(true)
        return
      }
      if (footerControl && ref.current?.contains(document.activeElement)) trigger.current?.focus()
      setOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open, footerControl, hasHeader, showingModels])

  const list = (
    <div className={modelPicker ? "noa-model-picker-list" : menuTitle ? "noa-approval-list" : undefined}>
      {items.map((item, index) => (
      <div key={item.key}>
        {item.heading && (
          hasHeader && index === 0 ? (
            <button
              type="button"
              onClick={(e) => backToHeader(e.detail === 0)}
              aria-label="Back to reasoning effort"
              className="noa-model-picker-back"
            >
              <ChevronLeft size="xs" aria-hidden="true" />
              <span>{item.heading}</span>
            </button>
          ) : (
            <div className="px-2 pb-1 pt-2 text-caption text-[var(--sidebar-text-muted)]">{item.heading}</div>
          )
        )}
        <button
          type="button"
          disabled={item.disabled}
          onClick={() => {
            if (footerControl) trigger.current?.focus()
            item.onSelect()
            setOpen(false)
          }}
          aria-pressed={item.active}
          className={modelPicker ? "noa-model-picker-option" : item.icon || menuTitle ? `noa-approval-item${item.danger ? " is-danger" : ""}` : `flex w-full flex-col gap-0 rounded-md px-2 py-1 text-left ${
            item.active
              ? "bg-[var(--fill-hover)]"
              : "hover:bg-[var(--fill-hover)]"
          }`}
        >
          {item.icon && <span className="noa-approval-icon">{item.icon}</span>}
          <span className={item.icon || menuTitle ? "noa-approval-text" : "contents"}>
            <span className={modelPicker ? "noa-model-picker-option-label" : item.icon || menuTitle ? undefined : "text-body font-medium"}>
              {item.leading ? <span className="flex min-w-0 items-center gap-related">{item.leading}<span className="truncate">{item.title}</span></span> : item.title}
              {modelPicker && item.active && <Check size="sm" aria-hidden="true" />}
            </span>
            {item.description && (
              <span
                className={item.icon || menuTitle ? "noa-approval-desc" : `break-words text-caption text-[var(--sidebar-text-muted,#898781)]${footerControl === "project" ? " noa-project-menu-path" : ""}${modelPicker ? " mt-0" : ""}`}
              >
                {item.description}
              </span>
            )}
          </span>
          {(item.icon || menuTitle) && item.active && <Check size="sm" className="noa-approval-check" aria-hidden="true" />}
        </button>
      </div>
    ))}
    </div>
  )

  return (
    <div className="relative" ref={ref} data-footer-picker={footerControl}>
      <button
        ref={trigger}
        type="button"
        data-footer-control={footerControl}
        data-model-picker={modelPicker || undefined}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => {
          setShowingModels(false)
          setOpen((o) => !o)
        }}
        className={`flex min-w-0 items-center gap-bind whitespace-nowrap ${iconOnly ? "size-[23px] justify-center rounded-[var(--noa-highlight-radius-xs)] p-0" : `h-[23px] rounded-[var(--noa-highlight-radius-xs)] ${compactPadding ? "px-[7.5px]" : hideChevron ? "px-[7.5px]" : "pl-[7.5px] pr-1.5"}`} text-caption font-normal leading-[16px] transition-colors hover:bg-[var(--noa-highlight-fill)] aria-expanded:bg-[var(--noa-highlight-fill)] disabled:opacity-40 ${
          tone === "danger" ? "text-[#C24444]" : iconOnly ? "text-[var(--text-primary)]" : "text-[var(--sidebar-text,#52514E)]"
        }`}
      >
        {label}
        {!hideChevron && <ComposerChevronIcon size="sm" />}
      </button>
      {presence.mounted && (
        <div
          data-footer-popover={footerControl}
          inert={presence.closing}
          data-state={presence.closing ? "closing" : "open"}
          className={menuTitle
            ? `noa-approval-menu absolute bottom-full ${align === "left" ? "left-0" : "right-0"} z-30 mb-2 max-h-[55vh] overflow-auto`
            : `${modelPicker ? "noa-model-picker" : ""} noa-floating-panel absolute bottom-full ${align === "left" ? "left-0" : "right-0"} z-30 mb-2 max-h-[55vh] w-64 max-w-[80vw] overflow-auto rounded-panel p-inset-menu ${header ? "bg-[var(--effort-menu)]" : "bg-[var(--bg-card,#FFFFFF)]"}`}
        >
          {menuTitle && <div className="noa-approval-title">{menuTitle}</div>}
          {header ? (
            <PickerViews showingModels={showingModels} slider={header(() => setShowingModels(true), !showingModels)}>
              {list}
            </PickerViews>
          ) : list}
        </div>
      )}
    </div>
  )
}

function usePresence(open: boolean, duration = 90) {
  const [mounted, setMounted] = useState(open)
  useEffect(() => {
    if (open) {
      setMounted(true)
      return
    }
    if (!mounted) return
    const timer = setTimeout(() => setMounted(false), duration)
    return () => clearTimeout(timer)
  }, [duration, mounted, open])
  return { mounted, closing: mounted && !open }
}

