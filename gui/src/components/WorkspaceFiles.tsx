import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react"
import { query } from "../api"
import { useFlash } from "../hooks/useActionFeedback"
import { removeStorage } from "../lib/storage"
import { useConfirm } from "./ConfirmDialog"
import { useWorkspaceChanges } from "../lib/workspaceChanges"
import { FileMenu, loadEditors, openPath, revealLabel, type Editor, type FileMenuTarget } from "./FileMenu"
import { useDiffPref } from "../lib/diffPrefs"
import { rememberFile } from "../lib/recentFiles"
import { ArrowLeft, ArrowUpRight, Check, CheckCircle2, GitBranch, FileCss, FileHtml, FileJavascript, FilePython, FileReact, FileTypescript, ChevronDown, Copy, FileText, Folder, FileJson, ListDetails, FileMarkdown, MoreHorizontal, Photo, PlusMinus, RefreshCcw, Search, SquarePen, PixelIcon } from "../lib/icons"

const CodeView = lazy(() => import("./CodeView"))
type Entry = { name: string; path: string; directory: boolean }
type Change = { path: string; oldPath?: string; status: string; additions: number; deletions: number; binary: boolean }
type Changes = { isGit: boolean; branch: string; files: Change[]; additions: number; deletions: number }
type Preview = { path: string; scope: string; view: string; content?: string; snapshot?: string; revision?: string; truncated?: boolean; binary?: boolean; kind?: string; dataUrl?: string }

// File-type glyphs in Codex's file-tree icon palette; colours come from the `.noa-glyph-*` classes in noa.css.
const GLYPHS: Record<string, [typeof FileText, string]> = {
  ts: [FileTypescript, "noa-glyph-blue"], mts: [FileTypescript, "noa-glyph-blue"], cts: [FileTypescript, "noa-glyph-blue"],
  tsx: [FileReact, "noa-glyph-cyan"], jsx: [FileReact, "noa-glyph-cyan"],
  js: [FileJavascript, "noa-glyph-yellow"], mjs: [FileJavascript, "noa-glyph-yellow"], cjs: [FileJavascript, "noa-glyph-yellow"],
  json: [FileJson, "noa-glyph-orange"], md: [FileMarkdown, "noa-glyph-green"], css: [FileCss, "noa-glyph-indigo"],
  html: [FileHtml, "noa-glyph-orange"], py: [FilePython, "noa-glyph-blue"],
  png: [Photo, "noa-glyph-image"], jpg: [Photo, "noa-glyph-image"], jpeg: [Photo, "noa-glyph-image"], gif: [Photo, "noa-glyph-image"], webp: [Photo, "noa-glyph-image"], svg: [Photo, "noa-glyph-image"],
}
export function FileGlyph({ name }: { name: string }) {
  const glyph = GLYPHS[name.split(".").pop()?.toLowerCase() ?? ""]
  if (!glyph) return <FileText size={15} />
  const Glyph = glyph[0]
  return <Glyph size={15} className={glyph[1]} />
}
// Middle truncation for path labels: the directory shrinks first, the file name stays whole.
// `crumbs` spaces the separators ("src / app / file.ts") for a file header.
function MiddlePath({ path, crumbs = false }: { path: string; crumbs?: boolean }) {
  const cut = path.lastIndexOf("/")
  const dir = path.slice(0, cut + 1)
  return <span className="noa-middle-path">{cut >= 0 && <span className="noa-middle-path-dir">{crumbs ? `${dir.slice(0, -1).split("/").join(" / ")} / ` : dir}</span>}<span className="noa-middle-path-base">{path.slice(cut + 1)}</span></span>
}

// Git lane glyphs: a rounded square holding a plus, minus or dot.
const GIT_FRAME = "M12.666 2.66797C13.3549 2.66797 13.9121 2.66735 14.3623 2.7041C14.8202 2.74151 15.2268 2.82084 15.6035 3.0127C16.1989 3.31608 16.6829 3.80115 16.9863 4.39649C17.1781 4.77304 17.2575 5.17902 17.2949 5.63672C17.3317 6.08689 17.3311 6.64406 17.3311 7.33301V12.666C17.3311 13.3549 17.3317 13.9121 17.2949 14.3623C17.2575 14.8203 17.1782 15.2268 16.9863 15.6035C16.6829 16.1988 16.1988 16.6829 15.6035 16.9863C15.2268 17.1783 14.8203 17.2575 14.3623 17.2949C13.9121 17.3317 13.3549 17.3311 12.666 17.3311H7.33301C6.64403 17.3311 6.08691 17.3317 5.63672 17.2949C5.17899 17.2575 4.77306 17.1781 4.39649 16.9863C3.80114 16.6829 3.31609 16.1989 3.0127 15.6035C2.82085 15.2269 2.74151 14.8202 2.7041 14.3623C2.66736 13.9122 2.66797 13.3548 2.66797 12.666V7.33301C2.66797 6.64406 2.66732 6.08689 2.7041 5.63672C2.74152 5.17904 2.82093 4.77302 3.0127 4.39649C3.31613 3.80104 3.80103 3.31611 4.39649 3.0127C4.77304 2.82092 5.17902 2.74152 5.63672 2.7041C6.08691 2.66732 6.64403 2.66797 7.33301 2.66797H12.666ZM7.33301 3.99805C6.6221 3.99805 6.12859 3.99894 5.74512 4.03027C5.36955 4.06098 5.15798 4.11775 5 4.19824C4.65484 4.37414 4.37416 4.65485 4.19824 5C4.11775 5.15797 4.06098 5.36959 4.03027 5.74512C3.99894 6.12858 3.99805 6.62214 3.99805 7.33301V12.666C3.99805 13.3767 3.99898 13.8705 4.03027 14.2539C4.06094 14.6292 4.11788 14.8411 4.19824 14.999C4.37412 15.3442 4.65487 15.6258 5 15.8018C5.15795 15.8822 5.36972 15.939 5.74512 15.9697C6.12859 16.0011 6.6221 16.001 7.33301 16.001H12.666C13.3767 16.001 13.8705 16.001 14.2539 15.9697C14.6292 15.9391 14.8411 15.8821 14.999 15.8018C15.3443 15.6258 15.6258 15.3443 15.8018 14.999C15.8821 14.8411 15.9391 14.6292 15.9697 14.2539C16.001 13.8705 16.001 13.3767 16.001 12.666V7.33301C16.001 6.62213 16.0011 6.12858 15.9697 5.74512C15.939 5.36976 15.8822 5.15795 15.8018 5C15.6258 4.65488 15.3442 4.37411 14.999 4.19824C14.8411 4.11787 14.6292 4.06094 14.2539 4.03027C13.8705 3.99898 13.3767 3.99805 12.666 3.99805H7.33301Z"
const GIT_MARK = {
  added: "M10 6.41797C10.367 6.41815 10.6649 6.71599 10.665 7.08301V9.33496H12.916C13.2832 9.33496 13.5809 9.63287 13.5811 10C13.5809 10.3671 13.2832 10.665 12.916 10.665H10.665V12.916C10.665 13.2832 10.3671 13.5809 10 13.5811C9.63284 13.5809 9.33496 13.2832 9.33496 12.916V10.665H7.08301C6.71596 10.6649 6.41815 10.367 6.41797 10C6.41813 9.63295 6.71595 9.33509 7.08301 9.33496H9.33496V7.08301C9.33513 6.71596 9.63295 6.4181 10 6.41797Z",
  deleted: "M12.916 9.33496C13.2833 9.33496 13.5811 9.63273 13.5811 10C13.5811 10.3673 13.2833 10.665 12.916 10.665H7.08301C6.71585 10.6649 6.41797 10.3672 6.41797 10C6.41797 9.63281 6.71585 9.33509 7.08301 9.33496H12.916Z",
  modified: "M10 8.33301C10.9205 8.33301 11.667 9.07953 11.667 10C11.667 10.9205 10.9205 11.667 10 11.667C9.07961 11.6669 8.334 10.9204 8.33399 10C8.33399 9.07958 9.0796 8.3331 10 8.33301Z",
}
const toneOf = (status: string) => status.includes("D") ? "deleted" : status === "??" || status.includes("A") ? "added" : "modified"
function GitMark({ status }: { status: string }) {
  const tone = toneOf(status)
  return <svg width={20} height={20} viewBox="0 0 20 20" className={`noa-git-mark is-${tone}`} aria-label={tone}><PixelIcon name={`git-${tone}`} size={20} box={20} /><path d={GIT_MARK[tone]} fill="currentColor" /><path d={GIT_FRAME} fill="currentColor" /></svg>
}
type ChangeNode = { dirs: Map<string, ChangeNode>; files: Change[] }
function changeTree(files: Change[]): ChangeNode {
  const root: ChangeNode = { dirs: new Map(), files: [] }
  for (const file of files) {
    let node = root
    for (const part of file.path.split("/").slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] })
      node = node.dirs.get(part)!
    }
    node.files.push(file)
  }
  return root
}

// "?query" in the Files filter searches file contents. Grouping follows Claude Code: at most 200 matches
// shown, 5 per file (the rest of that file becomes "More matches in this file."), from 241 requested.
type GrepMatch = { path: string; line: number; column: number; preview: string }
type GrepGroup = { path: string; matches: GrepMatch[]; more: boolean }
const GREP_REQUEST = 241, GREP_SHOWN = 200, GREP_PER_FILE = 5
function groupMatches(matches: GrepMatch[]) {
  let truncated = matches.length >= GREP_REQUEST, shown = 0
  const groups = new Map<string, GrepGroup>()
  for (const match of matches) {
    const group = groups.get(match.path)
    if (group && group.matches.length >= GREP_PER_FILE) group.more = true
    else if (shown >= GREP_SHOWN) { truncated = true; if (group) group.more = true }
    else { if (group) group.matches.push(match); else groups.set(match.path, { path: match.path, matches: [match], more: false }); shown++ }
  }
  return { groups: [...groups.values()], shown, truncated }
}
// The preview with whitespace runs collapsed and the query marked, smart case as the search itself.
function Snippet({ text, query }: { text: string; query: string }) {
  const line = text.trim().replace(/\s+/g, " ")
  const fold = query === query.toLowerCase()
  const hay = fold ? line.toLowerCase() : line
  const parts: ReactNode[] = []
  let from = 0
  for (let at = query ? hay.indexOf(query) : -1; at >= 0; at = hay.indexOf(query, at + query.length)) {
    parts.push(line.slice(from, at), <mark key={at}>{line.slice(at, at + query.length)}</mark>)
    from = at + query.length
  }
  parts.push(line.slice(from))
  return <>{parts}</>
}

// The folder rows changedRows renders, so "Collapse all files" / "Expand all files" can address every one.
function changeFolders(node: ChangeNode, base = ""): string[] {
  return [...node.dirs].flatMap(([name, child]) => {
    let label = name, leaf = child
    while (leaf.files.length === 0 && leaf.dirs.size === 1) { const [next, deeper] = [...leaf.dirs][0]!; label += `/${next}`; leaf = deeper }
    const path = base ? `${base}/${label}` : label
    return [path, ...changeFolders(leaf, path)]
  })
}

async function load<T>(route: string, cwd: string, params: Record<string, string> = {}, signal?: AbortSignal, body?: unknown): Promise<T> {
  const suffix = new URLSearchParams(params)
  const response = await fetch(`/api/${route}${query(cwd)}&${suffix}`, { signal, ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error ?? "Could not load workspace")
  return value as T
}

const TREE_OPEN_KEY = "noa-files-tree-open"
const TREE_WIDTH_KEY = "noa-files-tree-width"
// The tree starts at 250px and stays between 200px and 60% of the pane, always leaving the preview 220px.
const TREE_DEFAULT = 250
const TREE_MIN = 200
const PREVIEW_MIN = 220
const SPLIT_PANE_MIN = TREE_MIN + PREVIEW_MIN

export function WorkspaceFiles({ cwd, changes = false, scope: scopeProp, focus, reveal, foldAll, canSplit = true, active = true, refreshKey, onReference, onUpdated, onOpenChanges, onRevealInTree }: {
  cwd: string; changes?: boolean; scope?: string; focus?: { path: string; at: number; line?: number; endLine?: number; scope?: "all" }
  // Files tab: show this path in the tree. Changes tab: fold or unfold every folder of the grouped list.
  reveal?: { path: string; at: number }; foldAll?: { collapsed: boolean; seq: number }; canSplit?: boolean
  active?: boolean; refreshKey: number; onReference: (path: string) => void; onUpdated?: () => void; onOpenChanges?: (path?: string) => void; onRevealInTree?: (path: string) => void
}) {
  const [selected, setSelected] = useState<string>()
  // Wide Files panes keep the tree beside the open file; narrow ones swap between them.
  const rootRef = useRef<HTMLDivElement>(null)
  const [paneWidth, setPaneWidth] = useState(0)
  const [treeOpen, setTreeOpen] = useState(() => { try { return localStorage.getItem(TREE_OPEN_KEY) !== "false" } catch { return true } })
  const [treeWidth, setTreeWidth] = useState(() => { try { return Number(localStorage.getItem(TREE_WIDTH_KEY)) || TREE_DEFAULT } catch { return TREE_DEFAULT } })
  useLayoutEffect(() => {
    const element = rootRef.current
    if (!element) return
    if (element.offsetWidth > 0) setPaneWidth(element.offsetWidth)
    let raf = 0
    const observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width ?? element.offsetWidth)
      if (width <= 0) return
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0
          const w = element.offsetWidth
          if (w > 0) setPaneWidth((prev) => (prev === w ? prev : w))
        })
      }
    })
    observer.observe(element)
    return () => { cancelAnimationFrame(raf); observer.disconnect() }
  }, [])
  const [view, setView] = useState(changes ? "diff" : "file")
  const [ownScope, setScope] = useState("all")
  // The Changes tab owns the review source (its toolbar selector); Files keeps its own.
  const scope = scopeProp ?? ownScope
  // Branch and commit review sources cannot stage or revert.
  const readOnly = scope.includes(":")
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [tree, setTree] = useState<Record<string, Entry[]>>({})
  const [matches, setMatches] = useState<Entry[]>([])
  const [status, setStatus] = useState<(Changes & { scope: string })>()
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [statusError, setStatusError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [tick, setTick] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [notice, flashNotice] = useFlash<string>()
  // A manual refresh settles when the load it started (or a later one) finishes: the changes list
  // loads through the status request, everything else through the preview/tree request.
  const refreshWaiter = useRef<{ tick: number; status: boolean; done: (ok: boolean) => void }>(undefined)
  // What the preview/tree request last asked for, and the error its last failure showed.
  const requested = useRef("")
  const requestError = useRef<string>(undefined)
  const settleRefresh = (loadTick: number, status: boolean, ok: boolean) => {
    const waiter = refreshWaiter.current
    if (!waiter || waiter.status !== status || loadTick < waiter.tick) return
    refreshWaiter.current = undefined
    waiter.done(ok)
  }
  const [filter, setFilter] = useState("")
  const [search, setSearch] = useState("")
  // Diff layout comes from the shared Changes options; the file viewer keeps its own wrap setting.
  // File previews wrap by default so long lines never run past a narrow pane; Word wrap in the menu turns it off.
  const [codeWrap, setCodeWrap] = useState(() => { try { return localStorage.getItem("noa-file-wrap") !== "false" } catch { return true } })
  const [context, setContext] = useState("")
  const [findRequest, setFindRequest] = useState(0)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const [action, setAction] = useState("")
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [viewed, setViewed] = useState<Record<string, string>>({})
  const [menu, setMenu] = useState<FileMenuTarget>()
  const [fileTree] = useDiffPref("fileTree")
  const [wordDiff] = useDiffPref("wordDiff")
  const [hideWhitespace] = useDiffPref("hideWhitespace")
  const [sideBySide] = useDiffPref("sideBySide")
  const [wordWrap] = useDiffPref("wordWrap")
  const pendingReveal = useRef<string | undefined>(undefined)
  const [grep, setGrep] = useState<ReturnType<typeof groupMatches> & { query: string }>()
  const [jump, setJump] = useState<{ path: string; line: number; at: number }>()
  const [gotoRequest, setGotoRequest] = useState(0)
  const [diskNotice, setDiskNotice] = useState<string>()
  const [editors, setEditors] = useState<Editor[]>([])
  useEffect(() => { void loadEditors(cwd).then(setEditors) }, [cwd])
  const contentMode = !changes && filter.startsWith("?")
  const contentQuery = !changes && search.startsWith("?") ? search.slice(1).trimStart() : undefined
  const { confirm, dialog } = useConfirm()
  const current = preview?.path === selected && preview?.scope === scope && preview?.view === view ? preview : undefined
  const dirty = editing && draft !== current?.content
  const draftKey = selected ? `noa-file-draft:${cwd}:${selected}` : ""
  useEffect(() => {
    if (!dirty || !draftKey) return
    try { sessionStorage.setItem(draftKey, JSON.stringify({ content: draft, revision: current?.revision })) }
    catch { setError("Draft recovery storage is full. Keep this file open until you save or copy your edits.") }
  }, [dirty, draft, draftKey, current?.revision])
  useEffect(() => {
    if (!dirty) return
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [dirty])

  useEffect(() => { const timer = setTimeout(() => setSearch(filter), 150); return () => clearTimeout(timer) }, [filter])
  useEffect(() => {
    if (!active || editing) return
    const timer = setInterval(() => { if (document.visibilityState === "visible") setTick((n) => n + 1) }, 3000)
    return () => clearInterval(timer)
  }, [active, editing])
  useEffect(() => { try { localStorage.setItem("noa-file-wrap", String(codeWrap)) } catch { /* Storage unavailable. */ } }, [codeWrap])
  const sharedChanges = useWorkspaceChanges(cwd, scope, active, tick + refreshKey)
  const lastChangesSeq = useRef(0)
  useEffect(() => {
    if (!active || sharedChanges.seq === 0 || sharedChanges.seq === lastChangesSeq.current) return
    lastChangesSeq.current = sharedChanges.seq
    if (sharedChanges.data) setStatus({ ...sharedChanges.data, scope })
    if (sharedChanges.error) {
      setStatusError(sharedChanges.error)
      settleRefresh(tick, true, false)
    } else if (sharedChanges.data) {
      setStatusError(undefined)
      settleRefresh(tick, true, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, sharedChanges, scope])
  useEffect(() => {
    // Coming back from the editor or a hidden tab starts over, dropping errors raised meanwhile.
    if (!active || editing) { requested.current = ""; return }
    const controller = new AbortController()
    // A poll of the same target keeps the empty state or error on screen until it has an answer; resetting them here made them blink.
    const target = JSON.stringify([cwd, selected, view, scope, search, context])
    if (requested.current !== target) { setLoading(true); setError(undefined) }
    requested.current = target
    const request = selected
      ? load<Preview>(view === "diff" ? "diff" : "file", cwd, { path: selected, scope, context }, controller.signal).then((body) => {
          if (controller.signal.aborted) return
          if (view === "file") rememberFile(cwd, selected)
          let recovered: { content: string; revision: string } | undefined
          if (view === "file" && body.kind === "text") {
            try { recovered = JSON.parse(sessionStorage.getItem(`noa-file-draft:${cwd}:${selected}`) ?? "null") ?? undefined } catch { /* Ignore unavailable draft storage. */ }
          }
          setPreview({ ...body, path: selected, scope, view, ...(recovered ? { revision: recovered.revision } : {}) })
          if (recovered) { setDraft(recovered.content); setEditing(true); setError(recovered.revision === body.revision ? undefined : "Recovered your unsaved edits. The disk file has changed; saving will not overwrite it.") }
        })
      : changes ? Promise.resolve()
      : contentQuery !== undefined ? Promise.resolve()
      : search ? load<{ entries: Entry[]; truncated: boolean }>("files", cwd, { search }, controller.signal).then((body) => { setMatches(body.entries); setTruncated(body.truncated) })
      : Promise.all(["", ...expanded].map(async (path) => {
          const body = await load<{ entries: Entry[]; truncated: boolean }>("files", cwd, { path }, controller.signal)
          return [path, body] as const
        })).then((entries) => { setTree(Object.fromEntries(entries.map(([path, body]) => [path, body.entries]))); setTruncated(entries.some(([, body]) => body.truncated)) })
    request.then(() => {
      if (controller.signal.aborted) return
      const failed = requestError.current
      setError((shown) => shown === failed ? undefined : shown)
      settleRefresh(tick, false, true)
    }, (e) => { if (!controller.signal.aborted) { requestError.current = e.message; setError(e.message); settleRefresh(tick, false, false) } }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [cwd, selected, view, scope, expanded, search, changes, tick, refreshKey, active, editing, context])

  // Separators reveal their hidden lines from the same diff with every line of context, fetched on the first click.
  const [wantFull, setWantFull] = useState(false)
  const [fullDiff, setFullDiff] = useState<{ key: string; content: string }>()
  useEffect(() => { setWantFull(false) }, [selected, scope, cwd])
  // The count after the last hunk needs the whole file, so a loaded diff pulls the full version in the background.
  useEffect(() => { if (view === "diff" && current?.snapshot) setWantFull(true) }, [view, current?.snapshot, selected, scope])
  useEffect(() => {
    if (!wantFull || !selected || view !== "diff" || context) return
    const key = `${cwd}\0${scope}\0${selected}`
    if (fullDiff?.key === key) return
    const controller = new AbortController()
    load<Preview>("diff", cwd, { path: selected, scope, context: "all" }, controller.signal)
      .then((body) => { if (!controller.signal.aborted) setFullDiff({ key, content: body.content ?? "" }) })
      .catch(() => { /* Separators keep their counts when the full diff cannot be loaded. */ })
    return () => controller.abort()
  }, [wantFull, selected, view, scope, cwd, context, fullDiff?.key])

  const select = async (path?: string, nextView = changes ? "diff" : "file", nextScope?: "all") => {
    if (dirty && !(await confirm({
      title: "Discard unsaved edits?",
      description: `Changes to ${selected} have not been saved.`,
      confirmLabel: "Discard",
      danger: true,
    }))) return
    if (draftKey) sessionStorage.removeItem(draftKey)
    if (nextScope) { setStatusError(undefined); setScope(nextScope) }
    setEditing(false); setSelected(path); setView(nextView); setContext(""); setFindRequest(0); setError(undefined); setActionError(undefined)
  }  // Opening a file from the turn's change summary jumps straight to its diff.
  useEffect(() => {
    if (!focus) return
    void select(focus.path, changes ? "diff" : "file", changes ? focus.scope : undefined)
  }, [focus]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!foldAll || !status) return
    const folders = changeFolders(changeTree(status.files)).map((path) => `c:${path}`)
    setClosed((previous) => {
      const next = new Set([...previous].filter((key) => !key.startsWith("c:")))
      if (foldAll.collapsed) for (const key of folders) next.add(key)
      return next
    })
  }, [foldAll?.seq]) // eslint-disable-line react-hooks/exhaustive-deps

  // "Reveal in file tree": leave any open file, clear the filter, and open every folder above the path.
  useEffect(() => {
    if (!reveal) return
    void select().then(() => {
      setFilter(""); setSearch("")
      setClosed((previous) => { const next = new Set(previous); next.delete("@all"); return next })
      const parts = reveal.path.split("/")
      setExpanded((previous) => new Set([...previous, ...parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"))]))
      pendingReveal.current = reveal.path
    })
  }, [reveal?.at]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const path = pendingReveal.current
    if (!path || selected) return
    const row = rootRef.current?.querySelector<HTMLElement>(`[data-tree-path="${CSS.escape(path)}"]`)
    if (!row) return
    pendingReveal.current = undefined
    row.scrollIntoView({ block: "center" })
    row.focus({ preventScroll: true })
  }, [tree, selected])

  // A different review source may not contain the open file; return to the list.
  const prevScope = useRef(scopeProp)
  const prevFocus = useRef(focus)
  useEffect(() => {
    const scopeChanged = prevScope.current !== scopeProp
    const focusChanged = prevFocus.current !== focus
    prevScope.current = scopeProp
    prevFocus.current = focus
    if (changes && scopeChanged && !focusChanged) void select()
  }, [scopeProp, focus]) // eslint-disable-line react-hooks/exhaustive-deps

  // Content search runs when the query changes (or on an explicit refresh), never on the 3s poll:
  // a search over a large tree can outlast the poll interval.
  const [grepping, setGrepping] = useState(false)
  useEffect(() => {
    if (!active || contentQuery === undefined) return
    if (!contentQuery) { setGrep(undefined); return }
    const controller = new AbortController()
    let failed: string | undefined
    setGrepping(true)
    load<{ matches: GrepMatch[] }>("grep", cwd, { q: contentQuery, max: String(GREP_REQUEST) }, controller.signal)
      .then((body) => setGrep({ query: contentQuery, ...groupMatches(body.matches) }))
      .catch((e) => { if (!controller.signal.aborted) { failed = e.message; setError(failed) } })
      .finally(() => { if (!controller.signal.aborted) setGrepping(false) })
    // The next search drops this one's error, and no other: a save error can be on screen too.
    return () => { controller.abort(); setError((shown) => shown === failed ? undefined : shown) }
  }, [cwd, contentQuery, refreshKey, active])

  // While editing, say so when the file changes or disappears on disk (saving would refuse either way).
  useEffect(() => {
    setDiskNotice(undefined)
    if (!editing || !selected || !active) return
    const baseline = current?.revision
    let controller: AbortController | undefined
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return
      controller?.abort()
      controller = new AbortController()
      const signal = controller.signal
      load<Preview>("file", cwd, { path: selected }, signal)
        .then((body) => { if (!signal.aborted) setDiskNotice(body.revision && body.revision !== baseline ? "This file changed on disk since you started editing." : undefined) })
        .catch((e: Error) => { if (!signal.aborted) setDiskNotice(/ENOENT|no such file/i.test(e.message) ? "This file was deleted on disk since you started editing." : undefined) })
    }, 3000)
    return () => { clearInterval(timer); controller?.abort() }
  }, [editing, selected, active, cwd]) // eslint-disable-line react-hooks/exhaustive-deps
  const openMatch = (path: string, line?: number) => {
    if (line) setJump({ path, line, at: Date.now() })
    void select(path, "file")
  }
  const download = () => {
    if (!current || !selected) return
    const link = document.createElement("a")
    const url = current.kind === "image" ? current.dataUrl! : URL.createObjectURL(new Blob([current.content ?? ""], { type: "text/plain" }))
    link.href = url; link.download = selected.split("/").pop() ?? "file"; link.click()
    if (current.kind !== "image") setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const gitAction = async (kind: string, hunk?: number) => {
    if (kind.startsWith("revert")) {
      const ok = await confirm(hunk !== undefined
        ? { title: "Revert this hunk?", description: `Revert hunk ${hunk + 1} in ${selected}? This cannot be undone.`, confirmLabel: "Revert", danger: true }
        : scope === "staged"
          ? { title: "Unstage these changes?", description: `Remove the staged changes for ${selected}? Working files will be kept.`, confirmLabel: "Unstage", danger: true }
          : { title: "Discard these changes?", description: `Discard changes to ${selected}? This cannot be undone. Untracked files will be deleted.`, confirmLabel: "Discard", danger: true })
      if (!ok) return
    }
    setAction(kind); setActionError(undefined)
    try {
      await load("git-action", cwd, { scope, context }, undefined, { action: kind, path: selected, snapshot: current?.snapshot, hunk })
      if (hunk === undefined) await select()
      setTick((n) => n + 1); onUpdated?.()
    } catch (e) { setActionError((e as Error).message) } finally { setAction("") }
  }
  const save = async () => {
    setAction("save"); setError(undefined)
    try {
      const body = await load<Preview>("file", cwd, { path: selected! }, undefined, { content: draft, revision: current?.revision })
      removeStorage(draftKey, sessionStorage)
      setPreview({ ...body, path: selected!, scope, view }); setEditing(false); setTick((n) => n + 1); onUpdated?.()
    } catch (e) { setError((e as Error).message) } finally { setAction("") }
  }
  const copyText = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => { setActionError(undefined); flashNotice(`Copied ${what}`) }, (e) => setActionError(`Copy failed: ${e.message}`))
  const copyPath = () => copyText(selected ?? cwd, "path")
  // Menus close on click, so the result shows in the panel's notice line; a failure shows as the load error.
  const refresh = () => {
    setRefreshing(true)
    const done = (ok: boolean) => { setRefreshing(false); if (ok) flashNotice("Refreshed") }
    const status = changes && !selected
    // Record the tick this click produces, so a load that started before the click cannot settle it.
    setTick((n) => { refreshWaiter.current = { tick: n + 1, status, done }; return n + 1 })
  }
  const count = (file: Change) => <span className="noa-change-count">{file.binary ? "Binary" : <><span className="is-added">+{file.additions}</span><span className="is-removed">−{file.deletions}</span></>}</span>
  const toggleClosed = (key: string) => setClosed((previous) => { const next = new Set(previous); if (!next.delete(key)) next.add(key); return next })
  const { changeByPath, dirtyDirs } = useMemo(() => {
    const byPath = new Map<string, Change>()
    const dirs = new Set<string>()
    for (const f of status?.files ?? []) {
      byPath.set(f.path, f)
      let slash = f.path.indexOf("/")
      while (slash !== -1) {
        dirs.add(f.path.slice(0, slash))
        slash = f.path.indexOf("/", slash + 1)
      }
    }
    return { changeByPath: byPath, dirtyDirs: dirs }
  }, [status?.files])
  const dirty_ = (prefix: string) => dirtyDirs.has(prefix)
  const onTreeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const item = (event.target as HTMLElement).closest<HTMLButtonElement>('[role="treeitem"]')
    if (!item || !["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="treeitem"]'))
    const index = items.indexOf(item)
    const expanded = item.getAttribute("aria-expanded")
    let target: HTMLElement | null | undefined
    if (event.key === "ArrowDown") target = items[index + 1]
    else if (event.key === "ArrowUp") target = items[index - 1]
    else if (event.key === "Home") target = items[0]
    else if (event.key === "End") target = items.at(-1)
    else if (event.key === "ArrowRight" && expanded === "false") item.click()
    else if (event.key === "ArrowRight" && expanded === "true") target = item.nextElementSibling?.querySelector<HTMLElement>('[role="treeitem"]')
    else if (event.key === "ArrowLeft" && expanded === "true") item.click()
    else if (event.key === "ArrowLeft") target = item.parentElement?.closest('[role="group"]')?.previousElementSibling as HTMLElement | null
    event.preventDefault()
    target?.focus()
  }
  const openMenu = (event: MouseEvent<HTMLButtonElement>, path: string, directory: boolean, gone?: boolean) => {
    event.preventDefault()
    // The keyboard context-menu key reports no pointer position; anchor to the row instead.
    const rect = event.currentTarget.getBoundingClientRect()
    const fromKeyboard = event.clientX === 0 && event.clientY === 0
    setMenu({ x: fromKeyboard ? rect.left + 24 : event.clientX, y: fromKeyboard ? rect.bottom : event.clientY, path, directory, gone })
  }
  const row = (key: string, name: string, depth: number, opts: { directory?: boolean; opened?: boolean; marked?: boolean; change?: Change; stats?: boolean; onClick: () => void; title?: string; label?: ReactNode; menuPath?: string; treePath?: string }) => {
    const tone = opts.change ? toneOf(opts.change.status) : undefined
    const menuPath = opts.menuPath
    // Open folders stick under their ancestors (one 28px row per level).
    const sticky = opts.directory && opts.opened && depth >= rootDepth ? { position: "sticky" as const, top: (depth - rootDepth) * 28, zIndex: 20 - depth } : undefined
    const activeRow = !opts.directory && !!selected && opts.menuPath === selected
    return <button key={key} type="button" className={`noa-file-row${tone ? ` is-${tone}` : ""}${sticky ? " is-sticky" : ""}${activeRow ? " is-active" : ""}`} aria-current={activeRow || undefined} role="treeitem" aria-expanded={opts.directory ? !!opts.opened : undefined} style={sticky} title={opts.title ?? key} data-tree-path={opts.treePath} onClick={opts.onClick} onContextMenu={menuPath === undefined ? undefined : (event) => openMenu(event, menuPath, !!opts.directory, !!opts.change?.status.includes("D"))}>
      {depth > 0 && <span className={`noa-file-guides${opts.directory ? " is-folder" : ""}`} aria-hidden="true">{Array.from({ length: depth }, (_, i) => <span key={i} />)}</span>}
      <span className="noa-file-icon">{opts.directory ? <ChevronDown size={14} className={opts.opened ? undefined : "-rotate-90"} /> : <FileGlyph name={name} />}</span>
      <span className="noa-file-name">{opts.label ?? name}</span>
      {opts.stats && opts.change && !opts.change.binary && <span className="noa-row-stats">{opts.change.additions > 0 && <span className="is-added">+{opts.change.additions}</span>}{opts.change.deletions > 0 && <span className="is-removed">-{opts.change.deletions}</span>}</span>}
      {(opts.change || opts.marked) && <span className="noa-git-lane">{opts.change ? <GitMark status={opts.change.status} /> : <span className="noa-file-dot" aria-label="Contains changes" />}</span>}
    </button>
  }
  const sectioned = !search && !!status?.isGit && status.files.length > 0
  const rootDepth = sectioned && !changes ? 1 : 0
  const section = (key: string, label: string) => row(key, label, 0, { directory: true, opened: !closed.has(key), onClick: () => toggleClosed(key) })
  const treeRows = (directory: string, depth = rootDepth): React.ReactNode => (search ? matches : tree[directory] ?? []).map((entry) => {
    const opened = expanded.has(entry.path)
    return <div key={entry.path} role="none">{row(entry.path, search ? entry.path : entry.name, search ? 0 : depth, { menuPath: entry.path, treePath: search ? undefined : entry.path, directory: entry.directory && !search, opened, marked: entry.directory && dirty_(entry.path), change: changeByPath.get(entry.path), onClick: () => {
      if (!entry.directory) select(entry.path, "file")
      else setExpanded((previous) => { const next = new Set(previous); if (next.has(entry.path)) { for (const p of next) if (p === entry.path || p.startsWith(entry.path + "/")) next.delete(p) } else next.add(entry.path); return next })
    } })}{entry.directory && opened && <div role="group">{treeRows(entry.path, depth + 1)}</div>}</div>
  })
  const changedFile = (file: Change, depth: number, label?: ReactNode) => row(file.path, file.path.split("/").pop()!, depth, { menuPath: file.path, label, change: file, stats: changes, title: file.oldPath ? `${file.oldPath} → ${file.path}` : file.path, onClick: () => !changes && file.status.includes("D") ? onOpenChanges?.(file.path) : select(file.path, changes ? "diff" : "file") })
  const changedRows = (node: ChangeNode, base = "", depth = 1): React.ReactNode => <>
    {[...node.dirs].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => {
      // Fold single-directory chains into one row, as the full tree does.
      let label = name, leaf = child
      while (leaf.files.length === 0 && leaf.dirs.size === 1) { const [next, deeper] = [...leaf.dirs][0]!; label += `/${next}`; leaf = deeper }
      const path = base ? `${base}/${label}` : label, opened = !closed.has(`c:${path}`)
      return <div key={path} role="none">{row(`c:${path}`, label, depth, { menuPath: path, directory: true, opened, marked: true, title: path, onClick: () => toggleClosed(`c:${path}`) })}{opened && <div role="group">{changedRows(leaf, path, depth + 1)}</div>}</div>
    })}
    {node.files.sort((a, b) => a.path.localeCompare(b.path)).map((file) => changedFile(file, depth))}
  </>
  const currentStatus = status?.scope === scope ? status : undefined
  // The flat list shows folders only while every row has room for its full path; otherwise all rows show file names alone.
  const changeList = useRef<HTMLDivElement>(null)
  const [bareNames, setBareNames] = useState(false)
  useLayoutEffect(() => {
    const list = changeList.current
    if (!list) return
    const measure = () => {
      const crowded = [...list.querySelectorAll<HTMLElement>(".noa-middle-path")].some((path) => {
        const dir = path.querySelector<HTMLElement>(".noa-middle-path-dir")
        const base = path.querySelector<HTMLElement>(".noa-middle-path-base")
        return !!dir && !!base && dir.scrollWidth + base.scrollWidth > path.clientWidth
      })
      setBareNames(crowded)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [currentStatus, filter, fileTree, changes])
  const selectedChange = currentStatus?.files.find((f) => f.path === selected)
  const changeFiles = currentStatus?.files.filter((f) => f.path.toLowerCase().includes(filter.toLowerCase())) ?? []
  const button = "noa-panel-button"
  // The newest of a content-search jump and an external focus decides which line the viewer shows.
  const lineTarget = jump && jump.path === selected && !(focus && focus.path === selected && focus.at > jump.at) ? jump : focus?.path === selected ? focus : undefined
  const contentResults = !contentQuery ? <p className="noa-panel-empty">Type after ? to search in files</p>
    : grep?.query !== contentQuery ? grepping && <p className="noa-panel-empty" role="status">Searching files…</p>
    : !grep.groups.length ? <p className="noa-panel-empty">No matches in file contents</p>
    : <>{grep.groups.map((group) => <div key={group.path} role="none">
        {row(`g:${group.path}`, group.path.split("/").pop()!, 0, { menuPath: group.path, title: group.path, label: <><span>{group.path.split("/").pop()}</span>{group.path.includes("/") && <span className="noa-grep-dir">{group.path.slice(0, group.path.lastIndexOf("/"))}</span>}</>, onClick: () => openMatch(group.path) })}
        {group.matches.map((match) => <button key={`${match.line}:${match.column}`} type="button" role="treeitem" className="noa-file-row noa-grep-match" title={`${match.path}:${match.line}`} onClick={() => openMatch(match.path, match.line)}>
          <span className="noa-grep-line">{match.line}</span><span className="noa-grep-text"><Snippet text={match.preview} query={grep.query} /></span>
        </button>)}
        {group.more && <div className="noa-grep-more" aria-hidden="true">More matches in this file.</div>}
      </div>)}
      {grep.truncated && <p className="noa-panel-notice">Only {grep.shown} {grep.shown === 1 ? "match is" : "matches are"} shown. Keep typing to narrow.</p>}</>

  const split = !changes && paneWidth >= SPLIT_PANE_MIN
  const showTree = split && treeOpen
  const shownTreeWidth = Math.min(Math.max(treeWidth, TREE_MIN), Math.max(TREE_MIN, Math.min(paneWidth * 0.6, paneWidth - PREVIEW_MIN)))
  const toggleTree = () => setTreeOpen((open) => { try { localStorage.setItem(TREE_OPEN_KEY, String(!open)) } catch { /* Ignore unavailable storage. */ } return !open })
  const dragCleanupRef = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => dragCleanupRef.current?.(), [])
  // Dragging the tree's left edge resizes it; dragging well below the minimum hides it.
  const startTreeResize = (event: React.PointerEvent) => {
    if (event.button !== 0) return
    event.preventDefault()
    dragCleanupRef.current?.()
    const startX = event.clientX, startWidth = shownTreeWidth
    let next = startWidth
    const move = (e: PointerEvent) => { next = startWidth + startX - e.clientX; setTreeWidth(Math.max(TREE_MIN, next)) }
    const cleanup = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up)
      dragCleanupRef.current = undefined
    }
    const up = () => {
      cleanup()
      if (next < TREE_MIN * 0.75) { setTreeWidth(startWidth); toggleTree(); return }
      try { localStorage.setItem(TREE_WIDTH_KEY, String(Math.round(Math.max(TREE_MIN, next)))) } catch { /* Ignore unavailable storage. */ }
    }
    dragCleanupRef.current = cleanup
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up)
  }
  // Up/Down move between the open menu's items, wrapping at either end.
  const menuArrows = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)")]
    if (!items.length) return
    event.preventDefault()
    const at = items.indexOf(document.activeElement as HTMLElement)
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]!.focus()
  }
  // Menu toggles show a trailing check like the app's other menus instead of a native checkbox.
  const checkItem = (label: string, checked: boolean, toggle: () => void) => <button type="button" role="menuitemcheckbox" aria-checked={checked} className={button} onClick={toggle}>{label}<span className="noa-review-menu-check">{checked && <Check size={14} />}</span></button>
  const treeToggle = <button type="button" className={`${button}${showTree ? " is-pressed" : ""}`} aria-label="Toggle file tree" title="Toggle file tree" aria-pressed={showTree} onClick={toggleTree}><ListDetails size={14} /></button>
  const fileHeaderItems = <>
      {selected && !showTree && <button type="button" className={button} aria-label="Back to files" title="Back" onClick={() => select()}><ArrowLeft size={14} /></button>}
      <span className="noa-panel-title" title={selectedChange?.oldPath ? `Renamed from ${selectedChange.oldPath}` : selected ?? cwd}>{selected ? <MiddlePath path={selected} crumbs /> : (changes ? <span className="noa-branch">{status?.isGit && <GitBranch size={14} />}{status?.branch || "Changes"}</span> : "Project files")}</span>
      {selected && changes && view === "diff" && selectedChange && count(selectedChange)}
      {selected && editing && <><button type="button" className={`${button} is-text`} disabled={!!action} onClick={async () => { if (!dirty || (await confirm({ title: "Discard unsaved edits?", description: `Changes to ${selected} have not been saved.`, confirmLabel: "Discard", danger: true }))) { removeStorage(draftKey, sessionStorage); setEditing(false) } }}>Cancel</button><button type="button" className={`${button} is-text is-primary`} disabled={!dirty || !!action} onClick={save}>{action === "save" ? "Saving…" : "Save"}</button></>}
      {selected && !editing && view === "file" && current?.kind === "text" && <button type="button" className={button} aria-label="Edit file" title="Edit" onClick={() => { setDraft(current.content ?? ""); setEditing(true) }}><SquarePen size={14} /></button>}
      {/* Claude Code's diff file header: Open file (or back to the diff), then More actions. */}
      {selected && changes && !editing && <button type="button" className={button} aria-label={view === "diff" ? "Open file" : "Show diff"} title={view === "diff" ? "Open file" : "Show diff"} onClick={() => select(selected, view === "diff" ? "file" : "diff")}>{view === "diff" ? <ArrowUpRight size={14} /> : <PlusMinus size={14} />}</button>}
      {selected && !editing && <details className="noa-review-menu" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false }} onKeyDown={(event) => { if (event.key === "Escape") event.currentTarget.open = false; else menuArrows(event) }} onClick={(event) => { if ((event.target as HTMLElement).closest("button")) event.currentTarget.open = false }}>
        <summary role="button" className={button} aria-label="More actions" title="More actions"><MoreHorizontal size={16} /></summary>
        <div className="noa-review-menu-content noa-floating-panel" role="menu">
          {(view === "diff" || current?.kind === "text") && <button type="button" role="menuitem" className={button} onClick={() => setFindRequest((n) => n + 1)}>Find in file<kbd className="noa-review-menu-hint">⌘F</kbd></button>}
          {view === "file" && current?.kind === "text" && <>
            <button type="button" role="menuitem" className={button} onClick={() => setGotoRequest((n) => n + 1)}>Go to line<kbd className="noa-review-menu-hint">⌃G</kbd></button>
            {checkItem("Word wrap", codeWrap, () => setCodeWrap(!codeWrap))}
          </>}
          {view === "diff" && current?.snapshot && <>
            <button type="button" role="menuitem" className={button} onClick={() => setContext(context ? "" : "all")}>{context ? "Collapse context" : "Expand context"}</button>
            {checkItem("Viewed", viewed[selected] === current.snapshot, () => setViewed((v) => ({ ...v, [selected]: v[selected] === current.snapshot ? "" : current.snapshot! })))}
            {!readOnly && <div className="noa-review-menu-separator" role="separator" />}
            {!readOnly && scope !== "staged" && selectedChange && selectedChange.status[1] !== " " && <button type="button" role="menuitem" className={button} disabled={!!action} onClick={() => gitAction("stage")}>Stage file</button>}
            {!readOnly && scope !== "unstaged" && selectedChange && selectedChange.status !== "??" && selectedChange.status[0] !== " " && <button type="button" role="menuitem" className={button} disabled={!!action} onClick={() => gitAction("unstage")}>Unstage file</button>}
            {!readOnly && <button type="button" role="menuitem" className={button} disabled={!!action} onClick={() => gitAction("revert")}>Revert file</button>}
          </>}
          <div className="noa-review-menu-separator" role="separator" />
          {!selectedChange?.status.includes("D") && <button type="button" role="menuitem" className={button} onClick={() => onReference(selected)}>Attach as context</button>}
          <button type="button" role="menuitem" className={button} onClick={copyPath}>Copy path</button>
          {view === "file" && current?.kind === "text" && <button type="button" role="menuitem" className={button} onClick={() => copyText(current.content ?? "", "file contents")}>Copy file contents</button>}
          {view === "file" && current && current.kind !== "binary" && <button type="button" role="menuitem" className={button} onClick={download}>Download file</button>}
          {changes && onRevealInTree && !selectedChange?.status.includes("D") && <button type="button" role="menuitem" className={button} onClick={() => onRevealInTree(selected)}>Reveal in file tree</button>}
          {view === "file" && current && <>
            <div className="noa-review-menu-separator" role="separator" />
            {editors.length > 0 && <><div className="noa-review-menu-label">Open in</div>
              {editors.map((editor) => <button key={editor.type} type="button" role="menuitem" className={button} onClick={() => openPath(cwd, selected, editor.type).catch((e) => setActionError(e.message))}>{editor.name}</button>)}</>}
            <button type="button" role="menuitem" className={button} onClick={() => openPath(cwd, selected, "finder").catch((e) => setActionError(e.message))}>{revealLabel}</button>
          </>}
          <div className="noa-review-menu-separator" role="separator" />
          <button type="button" role="menuitem" className={button} disabled={!!action || refreshing} onClick={refresh}>{view === "diff" ? "Refresh" : "Reload file"}</button>
        </div>
      </details>}
      {split && treeToggle}
  </>
  const fileHeader = selected ? <div className="noa-panel-toolbar noa-file-header">{fileHeaderItems}</div> : <div className="noa-panel-toolbar noa-file-header">
      <span className="noa-panel-title" title={selectedChange?.oldPath ? `Renamed from ${selectedChange.oldPath}` : selected ?? cwd}>{selected ? <MiddlePath path={selected} crumbs /> : (changes ? <span className="noa-branch">{status?.isGit && <GitBranch size={14} />}{status?.branch || "Changes"}</span> : "Project files")}</span>
      {!selected && changes && currentStatus?.isGit && (currentStatus.additions > 0 || currentStatus.deletions > 0) && <span className="noa-row-stats"><span className="is-added">+{currentStatus.additions}</span><span className="is-removed">-{currentStatus.deletions}</span></span>}
      {!selected && <button type="button" className={button} aria-label={changes ? "Refresh changes" : "Refresh files"} title="Refresh" disabled={!!action || refreshing} onClick={refresh}><RefreshCcw size={14} /></button>}
  </div>
  const rootChip = <span className="noa-file-root-chip" title={cwd}><Folder size={16} />{cwd.split("/").filter(Boolean).pop() ?? "/"}</span>
  const rootMenu = <>
        <details className="noa-review-menu" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false }} onKeyDown={(event) => { if (event.key === "Escape") event.currentTarget.open = false }} onClick={(event) => { if ((event.target as HTMLElement).closest("button")) event.currentTarget.open = false }}>
          <summary role="button" className={button} aria-label="File actions" title="File actions"><MoreHorizontal size={16} /></summary>
          <div className="noa-review-menu-content noa-floating-panel">
            <button type="button" className={button} disabled={editing || !!action || refreshing} onClick={refresh}><RefreshCcw size={13} />Refresh</button>
            <button type="button" className={button} disabled={expanded.size === 0} onClick={() => setExpanded(new Set())}>Collapse all</button>
            <button type="button" className={button} onClick={copyPath}><Copy size={13} />Copy path</button>
          </div>
        </details>
  </>
  const searchBar = <>
      <div className="noa-file-search">
        <div className="noa-file-search-field"><Search size={14} /><input aria-label={changes ? "Filter changed files" : "Search files"} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={changes ? "Filter changed files" : "Filter, or ? to search in files"} /></div>
      </div>
  </>
  const treeTop = <>
      {!changes && <div className="noa-panel-toolbar noa-file-root">{rootChip}{rootMenu}</div>}
      {searchBar}
  </>
  const notices = <>
    {error && <p className="noa-panel-error" role="alert">{error}</p>}
    {actionError && <p className="noa-panel-error" role="alert">{actionError}</p>}
    {diskNotice && editing && <p className="noa-panel-notice" role="status">{diskNotice}</p>}
    {notice && !actionError && <p className="noa-panel-notice" role="status">{notice}</p>}
    {statusError && <p className="noa-panel-error" role="alert">Could not load changes: {statusError}{currentStatus && " · Showing last result"} <button type="button" className={button} onClick={() => setTick((n) => n + 1)}>Retry</button></p>}
    {loading && !current && selected && <p className="noa-panel-empty" role="status">Loading…</p>}
  </>
  const previewBody = current && (editing ? <textarea aria-label="Edit file content" className="noa-file-editor" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} /> : current.kind === "image" ? <div className="noa-image-preview"><img src={current.dataUrl} alt={selected} /></div> : current.kind === "binary" ? <p className="noa-panel-empty">Binary file cannot be previewed</p> : current.truncated ? <p className="noa-panel-empty">Diff too large to display. Open the file in your editor to review it.</p> : <Suspense fallback={<p className="noa-panel-empty">Loading code viewer…</p>}><CodeView focusRequest={lineTarget?.at} focusLine={lineTarget?.line} focusEndLine={lineTarget && "endLine" in lineTarget ? lineTarget.endLine : undefined} gotoRequest={gotoRequest} path={selected!} content={current.content ?? ""} diff={view === "diff"} split={sideBySide && canSplit} wrap={view === "diff" ? wordWrap : codeWrap} wordDiff={wordDiff} hideWhitespace={hideWhitespace} hunkScope={scope !== "all" && !readOnly && !selectedChange?.oldPath && !action ? scope : undefined} onHunkAction={gitAction} fullContent={fullDiff?.key === `${cwd}\0${scope}\0${selected}` ? fullDiff.content : undefined} onNeedFull={view === "diff" && !context ? () => setWantFull(true) : undefined} findRequest={findRequest} onCloseFind={() => setFindRequest(0)} /></Suspense>)
  const changeFilesTree = useMemo(() => changeTree(changeFiles), [changeFiles])
  const statusFilesTree = useMemo(() => changeTree(status?.files ?? []), [status?.files])
  const listBody = changes ? !currentStatus ? !statusError && <p className="noa-panel-empty" role="status">Loading changes…</p> : currentStatus.isGit === false ? <div className="noa-panel-empty"><p>This folder is not a Git repository</p><button type="button" className={button} disabled={!!action} onClick={() => gitAction("init")}>Create Git repository</button></div> : <div ref={changeList} role="tree" aria-label="Changed files" className={`noa-file-tree${bareNames ? " is-bare-names" : ""}`} onKeyDown={onTreeKey}>{changeFiles.length ? fileTree ? changedRows(changeFilesTree, "", 0) : [...changeFiles].sort((a, b) => a.path.localeCompare(b.path)).map((file) => changedFile(file, 0, <MiddlePath path={file.path} />)) : <div className="noa-panel-empty">{!filter && <CheckCircle2 size={20} />}<p>{filter ? "No matching files" : scope === "staged" ? "No staged changes" : scope === "unstaged" ? "No unstaged changes" : readOnly ? "No differences" : "Working tree clean"}</p></div>}</div>
        : contentMode ? <div role="tree" aria-label="File content matches" className="noa-file-tree" onKeyDown={onTreeKey}>{contentResults}</div>
        : <div role="tree" aria-label="Project files" className="noa-file-tree" onKeyDown={onTreeKey}>{!search && onOpenChanges && status?.isGit && <button type="button" role="treeitem" className="noa-file-row" onClick={() => onOpenChanges()}><span className="noa-file-icon"><ListDetails size={15} /></span><span className="noa-file-name">All changes</span></button>}
          {sectioned && <>{section("@changed", "Changed files")}{!closed.has("@changed") && <div role="group">{changedRows(statusFilesTree)}</div>}
          <div className="noa-file-divider" role="none" />{section("@all", "All files")}</>}
          {(search || !closed.has("@all")) && (sectioned ? <div role="group">{treeRows("")}</div> : treeRows(""))}{loading && !tree[""] && <p className="noa-panel-empty" role="status">{search ? "Searching files…" : "Loading directory entries…"}</p>}{!loading && !error && (search ? !matches.length : !tree[""]?.length) && <p className="noa-panel-empty">{search ? "No matching files" : "No files in this folder"}</p>}</div>
  return <div ref={rootRef} className={`noa-workspace-panel${changes ? " is-review" : ""}`}>
    {dialog}
    {menu && <FileMenu cwd={cwd} target={menu} onClose={() => setMenu(undefined)} onReference={onReference} onRevealInTree={onRevealInTree} onCopy={copyText} onError={setActionError} />}
    {(selected || changes) && !showTree ? fileHeader : null}
    {/* The file and the tree side by side under the tab strip; the file's header row spans only its own column. */}
    {showTree ? <div className="noa-files-split">
      <div className="noa-files-main">
        <div className="noa-panel-toolbar noa-file-header noa-files-head">{selected ? fileHeaderItems : <>{rootChip}<span className="noa-panel-title" />{rootMenu}{treeToggle}</>}</div>
        {notices}
        <div className={`noa-panel-body ${selected && !editing ? "is-code" : ""}`}>{selected ? previewBody : <div className="noa-panel-empty noa-files-placeholder"><Folder size={20} /><p>Open files appear here</p><span>Pick a file in the tree.</span></div>}</div>
        {current?.truncated && <p className="noa-panel-notice">Preview limit reached; some content is omitted.</p>}
      </div>
      <div className="noa-files-tree" style={{ width: shownTreeWidth }}>
        <div className="noa-files-resize" role="separator" aria-orientation="vertical" aria-label="Resize file tree" onPointerDown={startTreeResize} />
        {searchBar}
        <div className="noa-panel-body">{listBody}</div>
        {truncated && <p className="noa-panel-notice">Preview limit reached; some content is omitted.</p>}
      </div>
    </div> : <>
    {!selected && treeTop}
    {notices}
    <div className={`noa-panel-body ${selected && !editing ? "is-code" : ""}`}>
      {selected ? previewBody : listBody}
    </div>
    {(current?.truncated || !selected && truncated) && <p className="noa-panel-notice">Preview limit reached; some content is omitted.</p>}
    </>}
  </div>
}
