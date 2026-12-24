import { WorkspacePageTitle } from "./WorkspacePageTitle"
import { useEffect, useMemo, useRef, useState } from "react"
import { query, type ProjectInfo, type SessionSummary } from "../api"
import { initialState, reducer } from "../agent/reducer"
import type { HistoryItem } from "../agent/protocol"
import { libraryChats, libraryDay, libraryFiles, type LibraryChat, type LibraryFile, type LibraryItem } from "../lib/library"
import { FileText, MessageCircle, SidebarLibrary, SidebarSearch, X } from "../lib/icons"
import type { AppMode } from "./TopBar"
import { openPath, revealLabel } from "./FileMenu"

const PAGE_SIZE = 30
const FILE_BATCH = 12
const types = ["Chats", "Artifacts"] as const
type Filter = typeof types[number]
type Preview = { kind: "image"; dataUrl: string } | { kind: "text" | "binary"; content: string }
type HistoryScan = { chat: LibraryChat; before?: number }
type ArtifactScan = {
  items: LibraryFile[]
  signature: string
  request: number
  scanned: number
  pending: HistoryScan[]
  incomplete: boolean
}

async function scanHistory({ chat, before }: HistoryScan, signal: AbortSignal) {
  const cursor = before === undefined ? "" : `&before=${before}`
  const res = await fetch(`/api/session-history${query(chat.cwd)}&id=${encodeURIComponent(chat.session.id)}${cursor}`, { signal })
  if (!res.ok) throw new Error("Could not read history")
  const data = await res.json() as { items: HistoryItem[]; before: number }
  const restored = reducer(initialState, { type: "history", items: data.items, before: data.before })
  const next = Number.isSafeInteger(data.before) && data.before > 0 && (before === undefined || data.before < before)
    ? { chat, before: data.before } : undefined
  return { files: libraryFiles(chat, restored.turns), next }
}


export function LibraryPage({ mode, projects, sessions, onOpenChat }: {
  mode: AppMode
  projects: ProjectInfo[]
  sessions: Record<string, SessionSummary[]>
  onOpenChat: (cwd: string, id: string) => void
}) {
  const [type, setType] = useState<Filter>("Chats")
  const [search, setSearch] = useState("")
  const [project, setProject] = useState<string>()
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [scanRequest, setScanRequest] = useState(0)
  const [found, setFound] = useState<ArtifactScan>()
  const [selected, setSelected] = useState<LibraryFile>()
  const [error, setError] = useState("")
  const chats = useMemo(() => libraryChats(mode, projects, sessions), [mode, projects, sessions])
  const projectOptions = useMemo(() => [...new Map(chats.map(chat => [chat.projectPath, chat.project])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [chats])
  const scoped = useMemo(() => project ? chats.filter(chat => chat.projectPath === project) : chats, [chats, project])
  const signature = useMemo(() => JSON.stringify([mode, project, scoped.map(chat => [chat.key, chat.cwd, chat.at])]), [mode, project, scoped])
  const current = found?.signature === signature ? found : undefined
  const files = current?.items ?? []
  // Personal chats only need their summaries; defer transcript reads until Artifacts is opened.
  const loading = (mode === "coding" || type === "Artifacts") && scoped.length > 0 && current?.request !== scanRequest

  useEffect(() => {
    if (!loading) return
    const controller = new AbortController()
    const { signal } = controller
    async function collect() {
      const scanned = current?.scanned ?? 0
      const pending = current?.pending ?? []
      // Share each batch between older pages in a chat and not-yet-searched chats.
      const remaining = scoped.length - scanned
      const pastCount = Math.min(pending.length, Math.max(FILE_BATCH / 2, FILE_BATCH - remaining))
      const chats = scoped.slice(scanned, scanned + FILE_BATCH - pastCount)
      const jobs = [...pending.slice(0, pastCount), ...chats.map(chat => ({ chat }))]
      const next = pending.slice(pastCount)
      const output = new Map(current?.items.map(file => [file.key, file]))
      let incomplete = false
      for (let i = 0; i < jobs.length; i += 3) {
        if (signal.aborted) return
        const batch = await Promise.all(jobs.slice(i, i + 3).map(async job => {
          try {
            return await scanHistory(job, signal)
          } catch {
            incomplete = true
            return { files: [], next: job }
          }
        }))
        for (const page of batch) {
          if (page.next) next.push(page.next)
          for (const file of page.files) {
            const existing = output.get(file.key)
            if (!existing || file.at > existing.at) output.set(file.key, file)
          }
        }
      }
      if (!signal.aborted) setFound({ items: [...output.values()], signature, request: scanRequest, scanned: scanned + chats.length, pending: next, incomplete })
    }
    void collect()
    return () => controller.abort()
  }, [signature, scanRequest, loading])

  const items = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase()
    const candidates = type === "Artifacts" ? files : scoped
    return candidates
      .filter(item => {
        const text = item.kind === "chat" ? [item.session.title, item.project] : [item.title, item.format, item.source.project, item.path]
        return text.some(value => value.toLocaleLowerCase().includes(needle))
      }).sort((a, b) => b.at - a.at)
  }, [search, type, scoped, files])
  const days = new Map<string, LibraryItem[]>()
  for (const item of items.slice(0, limit)) {
    const day = libraryDay(item.at)
    const group = days.get(day) ?? []
    group.push(item)
    days.set(day, group)
  }
  const canFindMoreFiles = type === "Artifacts" && !!current && (current.scanned < scoped.length || current.pending.length > 0)
  const olderFilesLabel = current?.incomplete ? "Continue searching" : "Look for older artifacts"
  const scanMore = () => setScanRequest(n => n + 1)
  const switchType = (value: Filter) => { setType(value); setLimit(PAGE_SIZE); setError("") }

  return (
    <section className="flex min-w-0 flex-col gap-group" aria-labelledby="noa-library-title">
      <WorkspacePageTitle id="noa-library-title">Library</WorkspacePageTitle>
      <div className="flex flex-wrap items-center gap-related">
        <div className="flex shrink-0 items-center gap-bind" role="group" aria-label="Library type">
          {types.map(value => (
            <button key={value} type="button" className="noa-library-control hover:bg-[var(--fill-hover)] aria-pressed:bg-[var(--fill-active)]" aria-pressed={type === value} onClick={() => switchType(value)}>
              {value === "Chats" && mode === "coding" ? "Tasks" : value}
            </button>
          ))}
        </div>
        <label className="noa-library-control noa-library-search min-w-0 flex-1 gap-related border border-[var(--border-default)]">
          <SidebarSearch size="sm" />
          <input className="min-w-0 flex-1 bg-transparent outline-none" aria-label="Search library" placeholder="Search library" value={search} onChange={event => { setSearch(event.target.value); setLimit(PAGE_SIZE) }} />
        </label>
        {projectOptions.length > 1 && (
          <select aria-label="Library project" value={project ?? ""} onChange={event => { setProject(event.target.value || undefined); setLimit(PAGE_SIZE); setError("") }} className="noa-library-control max-w-44 border border-[var(--border-default)] bg-[var(--surface-page)]">
            <option value="">All projects</option>
            {projectOptions.map(([path, name]) => <option key={path} value={path}>{name}</option>)}
          </select>
        )}
      </div>
      {error && <p role="alert" className="m-0 text-body text-[var(--text-danger)]">{error}</p>}
      {days.size === 0 && (type !== "Artifacts" || !loading) ? (
        <div className="noa-library-empty">
          <SidebarLibrary size="lg" />
          <strong>{search.trim() ? "No matching items" : type === "Artifacts" ? (canFindMoreFiles ? "No recent artifacts" : "No artifacts found") : "Nothing in your library yet"}</strong>
          {!search.trim() && !canFindMoreFiles && <p>{type === "Artifacts" ? "Files your agent creates in a project appear here." : "Your local conversations appear here by date."}</p>}
          {canFindMoreFiles && <button type="button" className="noa-library-control hover:bg-[var(--fill-hover)]" onClick={scanMore}>{olderFilesLabel}</button>}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-group">
          {[...days].map(([day, entries]) => (
            <section key={day} aria-label={day}>
              <h2 className="mb-1 mt-0 px-2 text-caption font-medium text-[var(--text-tertiary)]">{day}</h2>
              <ul className="m-0 list-none p-0">
                {entries.map(item => (
                  <li key={`${item.kind}:${item.key}`}>
                    <button type="button" className="noa-library-row" onClick={() => {
                      setError("")
                      if (item.kind === "chat") onOpenChat(item.cwd, item.session.id)
                      else setSelected(item)
                    }}>
                      {item.kind === "chat" ? <MessageCircle className="shrink-0 text-[var(--text-tertiary)]" /> : <FileText className="shrink-0 text-[var(--text-tertiary)]" />}
                      <span className="min-w-0 flex-1 truncate text-left">{item.kind === "chat" ? item.session.title : item.title}</span>
                      <span className="noa-library-row-meta truncate">{item.kind === "chat" ? item.project : `${item.format} · ${item.source.project}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {current?.incomplete && !loading && type === "Artifacts" && <p role="status" className="m-0 px-2 text-caption text-[var(--text-tertiary)]">Some history couldn’t be read. Continue searching to retry.</p>}
      {loading && type === "Artifacts" && <p role="status" className="m-0 px-2 text-caption text-[var(--text-tertiary)]">Finding artifacts…</p>}
      {(items.length > limit || (days.size > 0 && canFindMoreFiles && !loading)) && (
        <div className="flex flex-wrap gap-related">
          {items.length > limit && <button type="button" className="noa-library-control hover:bg-[var(--fill-hover)]" onClick={() => setLimit(n => n + PAGE_SIZE)}>Show more</button>}
          {days.size > 0 && canFindMoreFiles && !loading && <button type="button" className="noa-library-control hover:bg-[var(--fill-hover)]" onClick={scanMore}>{olderFilesLabel}</button>}
        </div>
      )}
      {selected && <LibraryPreview key={selected.key} file={selected} onClose={() => setSelected(undefined)} onOpenChat={() => onOpenChat(selected.source.cwd, selected.source.session.id)} onError={setError} />}
    </section>
  )
}

function LibraryPreview({ file, onClose, onOpenChat, onError }: {
  file: LibraryFile
  onClose: () => void
  onOpenChat: () => void
  onError: (message: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [preview, setPreview] = useState<Preview>()
  const [hint, setHint] = useState("")
  useEffect(() => {
    dialog.current?.showModal()
    const controller = new AbortController()
    fetch(`/api/file${query(file.source.cwd)}&path=${encodeURIComponent(file.path)}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Preview is unavailable")
        return response.json() as Promise<Preview>
      })
      .then(data => { if (!controller.signal.aborted) setPreview(data) })
      .catch(error => { if (!controller.signal.aborted) setHint(error.message) })
    return () => controller.abort()
  }, [file])
  return (
    <dialog ref={dialog} className="noa-library-preview" aria-label={file.title} onCancel={event => { event.preventDefault(); onClose() }}>
      <header className="flex items-center justify-between gap-stack border-b border-[var(--divider-subtle)] p-4">
        <div className="min-w-0">
          <h2 className="m-0 truncate text-body font-medium" title={file.title}>{file.title}</h2>
          <p className="m-0 truncate text-caption text-[var(--text-tertiary)]" title={file.path}>{file.path}</p>
        </div>
        <button type="button" className="noa-library-control hover:bg-[var(--fill-hover)]" aria-label="Close preview" onClick={onClose}><X size="sm" /></button>
      </header>
      <div className="max-h-[55vh] overflow-auto p-4 text-body">
        {preview?.kind === "text" ? <pre className="m-0 whitespace-pre-wrap break-words text-caption">{preview.content}</pre>
          : preview?.kind === "image" && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/.test(preview.dataUrl)
            ? <img src={preview.dataUrl} alt={file.title} className="mx-auto max-h-[51vh] max-w-full object-contain" />
            : <p className="m-0 text-[var(--text-tertiary)]">{hint || (preview ? "Open the original from its folder." : "Loading preview…")}</p>}
      </div>
      <footer className="flex flex-wrap justify-end gap-related border-t border-[var(--divider-subtle)] p-3">
        <button type="button" className="noa-library-control hover:bg-[var(--fill-hover)]" onClick={onOpenChat}>Open source chat</button>
        <button type="button" className="noa-library-control hover:bg-[var(--fill-hover)]" onClick={() => openPath(file.source.cwd, file.path, "finder").catch((error: Error) => { onError(error.message); onClose() })}>{revealLabel}</button>
      </footer>
    </dialog>
  )
}
