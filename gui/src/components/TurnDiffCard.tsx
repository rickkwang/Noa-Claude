import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react"
import { formatPatch, parsePatch } from "diff"
import type { TurnDiff, TurnDiffActionResult, TurnDiffFile } from "../agent/protocol"
import { RotateCcw, X } from "../lib/icons"
import { useConfirm } from "./ConfirmDialog"
import { VectorIcon } from "./VectorIcon"
import { FileGlyph } from "./WorkspaceFiles"
import CodeView from "./CodeView"
import { OutputContext } from "./Markdown"

const PATCH_INDEX_CACHE_MAX = 32
const patchIndexCache = new Map<string, Map<string, string>>()

function extractFilePatch(fullPatch: string, path: string): string {
  let index = patchIndexCache.get(fullPatch)
  if (!index) {
    index = new Map<string, string>()
    // Fast-path git unified patches: split sections directly without full AST parse/reformat.
    if (fullPatch.startsWith("diff --git ") || fullPatch.includes("\ndiff --git ")) {
      const sections = fullPatch.split(/(?=^diff --git )/m)
      for (const section of sections) {
        if (!section) continue
        const mNew = /^\+\+\+ (?:b\/)?([^\n\t]+)/m.exec(section)
        const mOld = /^--- (?:a\/)?([^\n\t]+)/m.exec(section)
        if (mNew?.[1] && mNew[1] !== "/dev/null") index.set(mNew[1], section)
        if (mOld?.[1] && mOld[1] !== "/dev/null" && !index.has(mOld[1])) index.set(mOld[1], section)
      }
    }
    if (index.size === 0) {
      try {
        for (const p of parsePatch(fullPatch)) {
          const formatted = formatPatch(p)
          const newName = p.newFileName?.replace(/^(a|b)\//, "")
          const oldName = p.oldFileName?.replace(/^(a|b)\//, "")
          if (newName && newName !== "/dev/null") index.set(newName, formatted)
          if (oldName && oldName !== "/dev/null" && !index.has(oldName)) index.set(oldName, formatted)
        }
      } catch { /* Malformed patch. */ }
    }
    if (patchIndexCache.size >= PATCH_INDEX_CACHE_MAX) {
      const oldest = patchIndexCache.keys().next().value
      if (oldest !== undefined) patchIndexCache.delete(oldest)
    }
    patchIndexCache.set(fullPatch, index)
  }
  return index.get(path) ?? ""
}

export function TurnDiffCard({ diff, onOpen, onAction, pending }: {
  diff: TurnDiff
  onOpen: (path?: string) => void
  onAction?: (action: "undo" | "reapply") => void
  pending?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const { onOpenFile } = useContext(OutputContext)
  const [previewFile, setPreviewFile] = useState<TurnDiffFile>()
  const trigger = useRef<HTMLButtonElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const previewPatch = useMemo(() => {
    if (!previewFile || !diff.patch) return ""
    return extractFilePatch(diff.patch, previewFile.patchPath ?? previewFile.path)
  }, [diff.patch, previewFile])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    if (!previewPatch || !preview.current || !trigger.current) return
    const panel = preview.current
    const rect = trigger.current.getBoundingClientRect()
    const above = rect.top > innerHeight - rect.bottom
    const width = Math.min(Math.max(0, rect.width - 64), innerWidth - 16)
    Object.assign(panel.style, {
      width: `${width}px`, left: `${Math.max(8, Math.min(rect.left + (rect.width - width) / 2, innerWidth - width - 8))}px`,
      top: above ? "auto" : `${rect.bottom}px`, bottom: above ? `${innerHeight - rect.top}px` : "auto",
      maxHeight: `${Math.max(0, Math.min(420, (above ? rect.top : innerHeight - rect.bottom) - 8))}px`,
    })
    panel.showPopover()
    const close = (event: Event) => {
      if (event.target instanceof Node && (panel.contains(event.target) || trigger.current?.contains(event.target))) return
      hidePreview()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault(); event.stopPropagation()
      trigger.current?.focus({ preventScroll: true })
      hidePreview()
    }
    window.addEventListener("keydown", escape, true)
    window.addEventListener("resize", close)
    window.addEventListener("scroll", close, true)
    document.addEventListener("pointerdown", close)
    return () => {
      if (panel.matches(":popover-open")) panel.hidePopover()
      window.removeEventListener("keydown", escape, true)
      window.removeEventListener("resize", close)
      window.removeEventListener("scroll", close, true)
      document.removeEventListener("pointerdown", close)
    }
  }, [previewPatch])
  function hidePreview() {
    window.clearTimeout(timer.current)
    setPreviewFile(undefined)
  }
  function showPreview(file: TurnDiffFile | undefined, button: HTMLButtonElement, delay = 0) {
    hidePreview()
    if (!file || file.binary || file.tooLarge || diff.truncated || !diff.patch) return
    trigger.current = button
    timer.current = window.setTimeout(() => setPreviewFile(file), delay)
  }
  function leavePreview(relatedTarget: EventTarget | null) {
    if (!(relatedTarget instanceof Node && preview.current?.contains(relatedTarget))) hidePreview()
  }
  function open(event: MouseEvent<HTMLButtonElement>, file?: TurnDiffFile) {
    hidePreview()
    if (file && (event.metaKey || event.ctrlKey) && onOpenFile) onOpenFile(file.path)
    else onOpen(file?.path)
  }
  const { confirm, dialog } = useConfirm()
  const file = diff.files.length === 1 ? diff.files[0] : undefined
  const previewLimit = diff.files.length === 4 ? 4 : 3
  const extraFiles = diff.files.length - previewLimit
  const shown = expanded ? diff.files : diff.files.slice(0, previewLimit)
  const nameCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { path } of diff.files) {
      const name = basename(path)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return counts
  }, [diff.files])
  const action = diff.reverted ? "reapply" : "undo"
  const canAct = onAction !== undefined && diff.turnIndex !== undefined && diff.undoable !== false

  return (
    <div className="noa-turn-diff-card">
      <div className="noa-turn-diff-headrow">
        {file ? (
          <button type="button" className="noa-turn-diff-header noa-turn-diff-control"
            onClick={event => open(event, file)}
            onMouseEnter={event => showPreview(file, event.currentTarget, 800)}
            onMouseLeave={event => leavePreview(event.relatedTarget)}
            onFocus={event => showPreview(file, event.currentTarget)}
            onBlur={event => leavePreview(event.relatedTarget)}
            aria-label={`${file.path}. View changes`} title={file.path}>
            <span className="noa-turn-diff-file-glyph"><FileGlyph name={file.path} /></span>
            <span className="truncate">{basename(file.path)}</span>
            <RowStats file={file} />
          </button>
        ) : (
          <span className="noa-turn-diff-title truncate">Edited {diff.files.length} files</span>
        )}
        {canAct && (
          <button
            type="button"
            className="noa-turn-diff-action noa-turn-diff-control"
            disabled={pending}
            onClick={async () => {
              if (await confirm({
                title: action === "undo" ? "Undo workspace changes?" : "Reapply workspace changes?",
                description: <>
                  <p className="m-0">This snapshot includes changes made while this turn ran, including edits from you or other tasks. This action affects all files listed below.</p>
                  <ul className="mt-2 max-h-48 overflow-auto break-all pl-5">
                    {diff.files.map((file) => <li key={file.path}>{file.path}</li>)}
                  </ul>
                </>,
                confirmLabel: action === "undo" ? "Undo changes" : "Reapply changes",
                danger: true,
              })) onAction(action)
            }}
            title={action === "undo" ? "Undo" : "Reapply"}
          >
            {action === "reapply" ? "Reapply" : "Undo"}
            {pending && <RotateCcw size="xs" aria-hidden="true" className="animate-spin" />}
          </button>
        )}
      </div>
      {!file && (
        <>
          <div className="noa-turn-diff-list">
            {shown.map((file) => {
              const name = basename(file.path)
              const folder = (nameCounts.get(name) ?? 0) > 1 ? file.path.slice(0, file.path.lastIndexOf("/")) || "." : null
              return (
                <button key={file.path} type="button" className="noa-turn-diff-row noa-turn-diff-control" onClick={event => open(event, file)} title={file.path}
                  onMouseEnter={event => showPreview(file, event.currentTarget, 800)} onMouseLeave={event => leavePreview(event.relatedTarget)}
                  onFocus={event => showPreview(file, event.currentTarget)} onBlur={event => leavePreview(event.relatedTarget)}>
                  <span className="noa-turn-diff-file-glyph"><FileGlyph name={name} /></span>
                  <span className="noa-turn-diff-file-label">
                    <span className="truncate">{name}</span>
                    {folder && <span className="noa-turn-diff-folder truncate">{folder}</span>}
                  </span>
                  <RowStats file={file} />
                </button>
              )
            })}
            {extraFiles > 0 && (
              <button type="button" className="noa-turn-diff-more noa-turn-diff-control" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>
                {expanded ? "Show less" : `Show ${extraFiles} more`}
              </button>
            )}
          </div>
          <button type="button" className="noa-turn-diff-view noa-turn-diff-control" onClick={event => open(event)}>
            <span>View changes</span>
            <Stats file={diff} />
          </button>
        </>
      )}
      {diff.truncated && <p className="noa-turn-diff-note">Diff too large to preview</p>}
      {diff.undoable === false && <p className="noa-turn-diff-note">{diff.restoredByRewind ? "A rewind restored these files to how they were before this turn." : "Undo is unavailable when a turn changes multiple source folders."}</p>}
      {previewFile && previewPatch && <div ref={preview} popover="manual" role="dialog" aria-label={`Changes to ${previewFile.path}`} data-turn-diff-preview
        className="noa-turn-diff-preview noa-floating-panel m-0 flex flex-col overflow-hidden rounded-lg p-0 text-[var(--text-primary)]" style={{ position: "fixed", inset: "auto" }}
        onMouseLeave={event => { if (!(event.relatedTarget instanceof Node && trigger.current?.contains(event.relatedTarget)) && !preview.current?.contains(document.activeElement)) hidePreview() }}>
        <div className="flex min-w-0 shrink-0 items-center gap-related border-b border-[var(--divider-subtle)] px-3 py-2 text-body">
          <span className="min-w-0 flex-1"><MiddlePath path={previewFile.path} /></span><RowStats file={previewFile} />
          <button type="button" aria-label="Close diff preview" onClick={hidePreview}><X size="sm" /></button>
        </div>
        <div className="noa-panel-body is-code"><CodeView path={previewFile.path} content={previewPatch} diff /></div>
      </div>}
      {dialog}
    </div>
  )
}

/** In-progress row above the composer: files changed while the turn runs. */
export function LiveDiffSummary({ diff, onOpen }: { diff: TurnDiff; onOpen: () => void }) {
  const count = diff.files.length
  if (count === 0) return null
  return (
    <button
      type="button"
      className="noa-live-diff noa-press"
      onClick={onOpen}
      aria-label={`${count} ${count === 1 ? "file" : "files"} changed. View changes`}
    >
      <VectorIcon name="square-plus-minus" size="sm" className="shrink-0" />
      <span className="noa-shimmer">{count} {count === 1 ? "file" : "files"} changed</span>
      <Stats file={diff} />
    </button>
  )
}

export function DiffActionDialog({ action, result, onClose }: {
  action: "undo" | "reapply"
  result: TurnDiffActionResult
  onClose: () => void
}) {
  useEffect(() => {
    if (!result.ok) return
    const timer = window.setTimeout(onClose, 3500)
    return () => window.clearTimeout(timer)
  }, [result, onClose])
  const reverted = action === "undo"
  if (result.ok) return (
    <div role="status" className="noa-turn-diff-notice noa-floating-panel fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-stack rounded-xl px-4 py-3 text-body text-[var(--text-primary)]">
      {reverted ? "Changes reverted" : "Changes reapplied"}
      <button type="button" aria-label="Dismiss notification" onClick={onClose}><X size="sm" /></button>
    </div>
  )
  const title =
    result.errorCode === "not-git-repo"
      ? `${reverted ? "Undo" : "Reapply"} requires a Git repository`
      : result.appliedPaths.length > 0
        ? `Some changes ${reverted ? "reverted" : "reapplied"}`
        : result.skippedPaths.length > 0 && result.conflictedPaths.length === 0
          ? `No changes ${reverted ? "reverted" : "reapplied"}`
          : `Failed to ${reverted ? "revert" : "reapply"} changes`
  const groups = [
    { label: `Applied cleanly (${result.appliedPaths.length})`, paths: result.appliedPaths, color: "" },
    { label: `Skipped (${result.skippedPaths.length})`, paths: result.skippedPaths, color: "text-[var(--sidebar-text-muted)]" },
    { label: `Conflicts (${result.conflictedPaths.length})`, paths: result.conflictedPaths, color: "text-[#C24444]" },
  ].filter((group) => group.paths.length > 0)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-6" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="noa-confirm-dialog w-full max-w-md rounded-2xl bg-[var(--bg-card)] p-inset-dialog font-ui text-[var(--text-primary)]"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="m-0 text-balance text-[length:var(--font-text-md-size)] font-medium tabular-nums">{title}</h2>
        {result.errorCode === "no-patch" && (
          <p className="mt-2 text-caption text-[var(--sidebar-text-muted)]">This turn has no stored patch to apply.</p>
        )}
        {result.errorCode === "not-git-repo" && (
          <p className="mt-2 text-caption text-[var(--sidebar-text-muted)]">This action only works when running in a Git repository.</p>
        )}
        {groups.length > 0 && (
          <div className="mt-3 flex max-h-[40vh] flex-col gap-stack overflow-y-auto">
            {groups.map((group) => (
              <div key={group.label}>
                <p className={`m-0 text-caption font-medium tabular-nums ${group.color}`}>{group.label}</p>
                <ul className="m-0 mt-1 list-none break-all p-0 text-caption text-[var(--sidebar-text-muted)]">
                  {group.paths.map((path) => <li key={path}>{path}</li>)}
                </ul>
              </div>
            ))}
          </div>
        )}
        {result.error && groups.length === 0 && (
          <p className="mt-2 whitespace-pre-wrap break-words text-caption text-[#C24444]">{result.error}</p>
        )}
        <div className="mt-4 flex justify-end">
          <button type="button" className="noa-panel-button" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}

function Stats({ file }: { file: TurnDiff }) {
  return (
    <span className="noa-turn-diff-stats">
      {file.additions > 0 && <span className="is-added">+{file.additions}</span>}
      {file.deletions > 0 && <span className="is-removed">-{file.deletions}</span>}
    </span>
  )
}

function RowStats({ file }: { file: TurnDiffFile }) {
  if (file.binary) return <span className="noa-turn-diff-note">Binary</span>
  return (
    <span className="noa-turn-diff-stats">
      {file.tooLarge && <span className="noa-turn-diff-note">Too large to render inline</span>}
      {file.additions > 0 && <span className="is-added">+{file.additions}</span>}
      {file.deletions > 0 && <span className="is-removed">-{file.deletions}</span>}
    </span>
  )
}

function basename(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path
}

export function MiddlePath({ path }: { path: string }) {
  const at = path.lastIndexOf("/")
  return (
    <span className="noa-middle-path" title={path}>
      {at > 0 && <span className="noa-middle-path-dir">{path.slice(0, at + 1)}</span>}
      <span className="noa-middle-path-base">{path.slice(at + 1)}</span>
    </span>
  )
}
