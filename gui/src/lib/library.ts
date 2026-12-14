import { projectSessions, type ProjectInfo, type SessionSummary } from "../api"
import type { Turn } from "../agent/reducer"
import type { AppMode } from "../components/TopBar"

export type LibraryChat = { kind: "chat"; key: string; cwd: string; project: string; projectPath: string; session: SessionSummary; at: number }
export type LibraryFile = { kind: "file"; key: string; source: LibraryChat; path: string; title: string; format: string; at: number }
export type LibraryItem = LibraryChat | LibraryFile

const formats: Record<string, string> = {
  md: "Document", markdown: "Document", txt: "Text", rtf: "Document", docx: "Document", pdf: "PDF",
  pptx: "Slides", xlsx: "Spreadsheet", csv: "Spreadsheet", tsv: "Spreadsheet", html: "Web page",
  png: "Image", jpg: "Image", jpeg: "Image", gif: "Image", webp: "Image", avif: "Image", svg: "Image",
  mp3: "Audio", wav: "Audio", mp4: "Video", mov: "Video", webm: "Video",
}

export function libraryChats(mode: AppMode, projects: ProjectInfo[], sessions: Record<string, SessionSummary[]>): LibraryChat[] {
  return projectSessions(projects, sessions, (project, session) =>
    !project.missing && (mode === "personal") === (project.kind === "personal") && !session.coordinator && !session.scheduled)
    .map(({ project, session }): LibraryChat => ({
      kind: "chat", key: `${project.canonicalPath ?? project.path}\0${session.id}`, cwd: session.cwd ?? project.path,
      project: project.name, projectPath: project.path, session, at: session.updatedAt || session.createdAt,
    })).sort((a, b) => b.at - a.at)
}

function libraryPath(cwd: string, raw: string) {
  const root = cwd.replace(/[/\\]+$/, "")
  const portable = (value: string) => value.replaceAll("\\", "/")
  const path = portable(raw)
  const base = portable(root)
  const absolute = path.startsWith("/") || /^[a-z]:\//i.test(path)
  if (absolute && !path.startsWith(`${base}/`)) return
  const rel = (absolute ? path.slice(base.length + 1) : path).replace(/^\.\//, "")
  const parts = rel.split("/")
  if (parts.some(part => !part || part.startsWith(".")) || /[\u0000-\u001f]/.test(rel)) return
  const title = parts.at(-1)!
  const extension = title.slice(title.lastIndexOf(".") + 1).toLowerCase()
  if (title.includes(".") && Object.hasOwn(formats, extension)) return { path: rel, title, format: formats[extension]! }
}

export function libraryFiles(source: LibraryChat, turns: Turn[]): LibraryFile[] {
  const files = new Map<string, LibraryFile>()
  for (const turn of turns) {
    if (turn.role !== "assistant" || turn.streaming || turn.diff?.restoredByRewind) continue
    const add = (raw: string, at?: number) => {
      const file = libraryPath(source.cwd, raw)
      if (!file) return
      const key = `${source.cwd}\0${file.path}`
      files.set(key, { ...file, kind: "file", key, source, at: at || source.at })
    }
    for (const block of turn.blocks) {
      if (block.kind === "tool" && block.name === "Write" && block.status === "done" && typeof block.input.file_path === "string") {
        add(block.input.file_path, block.endedAt ?? block.sentAt ?? turn.startedAt)
      }
    }
    for (const file of turn.diff?.files ?? []) {
      if (!file.deleted && (file.binary || file.additions > 0)) add(file.path, turn.startedAt)
    }
  }
  return [...files.values()]
}

export function libraryDay(at: number, now = new Date()): string {
  if (!at || !Number.isFinite(at)) return "Earlier"
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return "Earlier"
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === now.toDateString()) return "Today"
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday"
  return new Intl.DateTimeFormat(undefined, {
    month: "long", day: "numeric", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date)
}
