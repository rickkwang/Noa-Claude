import { useEffect, useRef, useState } from "react"
import { Check, X } from "../lib/icons"
import type { ReactNode } from "react"

export function SessionTitle({
  title,
  onRename,
  actions,
  editRequest,
}: {
  title?: string
  onRename?: (title: string) => Promise<void>
  actions?: ReactNode
  /** A changed value opens the title for editing, as clicking it does. */
  editRequest?: number
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const name = title ?? "New task"
  const seenRequest = useRef(editRequest)
  useEffect(() => {
    if (editRequest === seenRequest.current) return
    seenRequest.current = editRequest
    if (onRename) startEditing()
  }, [editRequest])

  function startEditing() {
    setDraft(name)
    setError(undefined)
    setEditing(true)
  }

  async function save() {
    if (!onRename || saving || !draft.trim()) return
    setSaving(true)
    setError(undefined)
    try {
      await onRename(draft.trim())
      setEditing(false)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="relative flex min-w-0 items-center gap-1.5 font-normal">
      {editing ? (
        <form
          className="flex min-w-0 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <input
            autoFocus
            aria-label="Task name"
            value={draft}
            maxLength={120}
            disabled={saving}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault()
                setEditing(false)
              }
            }}
            className="h-7 w-56 min-w-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2 text-[length:var(--text-chat-sm)] outline-none"
          />
          <button
            type="submit"
            aria-label="Save task name"
            disabled={saving || !draft.trim()}
            className="rounded-md p-1 disabled:opacity-40"
          >
            <Check size={13} />
          </button>
          <button type="button" aria-label="Cancel rename" onClick={() => setEditing(false)} className="rounded-md p-1">
            <X size={13} />
          </button>
        </form>
      ) : (
        <button
          type="button"
          disabled={!onRename}
          aria-label={onRename ? "Rename task" : name}
          title={onRename ? `${name}\nClick to rename` : name}
          onClick={startEditing}
          className="inline-flex h-7 min-w-0 max-w-[min(28vw,320px)] items-center rounded-md px-1 text-[length:var(--text-chat-sm)] leading-none text-[var(--sidebar-text)] enabled:hover:bg-[var(--fill-hover)]"
        >
          <span className="min-w-0 truncate leading-normal">{name}</span>
        </button>
      )}
      {actions}
      {error && (
        <span
          role="alert"
          className="noa-floating-panel absolute left-0 top-full mt-1 w-64 rounded-md bg-[var(--bg-card)] p-2 text-caption text-[#C24444]"
        >
          {error}
        </span>
      )}
    </div>
  )
}
