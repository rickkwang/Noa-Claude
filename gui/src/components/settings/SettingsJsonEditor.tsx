import { useEffect, useRef, useState } from "react"
import type { ControlRequest } from "../../agent/protocol"
import { useConfirm } from "../ConfirmDialog"
import { Row, Section, Select, actionButton, fieldInput, primaryButton } from "./controls"

type Scope = "user" | "project" | "local"
// `error` says why the file could not be parsed; there is nothing to edit then.
// `warnings` name entries in the file that Noa ignores.
type Snapshot = { value: Record<string, unknown>; revision: string; path?: string; error?: string; warnings?: string[] }

const scopeOptions: [string, string][] = [
  ["user", "All projects"],
  ["local", "This project · private"],
  ["project", "This project · shared"],
]

export function SettingsJsonEditor({
  disabled,
  request,
  onSaved,
  onDirtyChange,
}: {
  disabled: boolean
  request: (request: ControlRequest) => Promise<any>
  onSaved: () => void | Promise<void>
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<Scope>("user")
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [text, setText] = useState("")
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [pending, setPending] = useState(false)
  const [openingExternal, setOpeningExternal] = useState(false)
  const { confirm, dialog } = useConfirm()
  const editorRef = useRef<HTMLDivElement>(null)

  const baseline = snapshot ? JSON.stringify(snapshot.value, null, 2) : ""
  const dirty = !!snapshot && text !== baseline

  function apply(next: Snapshot) {
    setSnapshot(next)
    setText(JSON.stringify(next.value, null, 2))
  }

  useEffect(() => {
    onDirtyChange?.(dirty || pending)
  }, [dirty, pending, onDirtyChange])

  useEffect(() => {
    if (!open || disabled || snapshot) return
    let cancelled = false
    setError(undefined)
    void request({ subtype: "configuration", action: "get", kind: "settings", scope })
      .then((loaded: Snapshot) => {
        if (cancelled) return
        if (loaded.error) setError(loaded.error)
        else apply(loaded)
      })
      .catch((err) => { if (!cancelled) setError((err as Error).message) })
    return () => { cancelled = true }
  }, [open, scope, request, disabled, snapshot])

  useEffect(() => {
    if (open) editorRef.current?.scrollIntoView({ block: "nearest" })
  }, [open])

  const mayDiscard = () =>
    !dirty ||
    confirm({
      title: "Discard unsaved changes?",
      description: "Your changes to settings.json have not been saved.",
      confirmLabel: "Discard",
      cancelLabel: "Keep editing",
      danger: true,
    })

  async function save() {
    if (!snapshot || pending) return
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (err) {
      setError(`Invalid JSON: ${(err as Error).message}`)
      return
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setError("settings.json must be a JSON object.")
      return
    }
    setPending(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const result = await request({
        subtype: "configuration",
        action: "save",
        kind: "settings",
        scope,
        revision: snapshot.revision,
        value: parsed as Record<string, unknown>,
      })
      apply(result)
      setNotice("Saved. Some settings apply to new sessions only.")
      await onSaved()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPending(false)
    }
  }

  async function openInEditor() {
    const openPath = window.noaDesktop?.openPath
    if (!openPath || openingExternal || disabled) return
    setOpeningExternal(true)
    setError(undefined)
    try {
      let targetPath = snapshot?.path
      if (!targetPath) {
        const loaded: Snapshot = await request({ subtype: "configuration", action: "get", kind: "settings", scope })
        targetPath = loaded.path
      }
      if (!targetPath) {
        setError("Could not locate settings.json for this scope.")
        return
      }
      const res = await openPath(targetPath)
      if (res?.error) setError(res.error)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setOpeningExternal(false)
    }
  }

  const canOpenExternal = Boolean(window.noaDesktop?.openPath)

  return (
    <>
      <Section title="Settings file">
        <Row
          label="settings.json"
          description="Your settings on this computer, shared with the terminal."
        >
          <div className="flex shrink-0 items-center gap-related">
            {canOpenExternal && (
              <button
                type="button"
                disabled={disabled || openingExternal}
                className={actionButton}
                onClick={() => void openInEditor()}
              >
                {openingExternal ? "Opening…" : "Open in editor"}
              </button>
            )}
            <button
              type="button"
              disabled={disabled || pending}
              className={actionButton}
              aria-expanded={open}
              onClick={async () => {
                if (!open) {
                  setSnapshot(undefined)
                  setOpen(true)
                } else if (await mayDiscard()) {
                  if (snapshot) apply(snapshot)
                  setOpen(false)
                  setError(undefined)
                }
              }}
            >
              {open ? "Close editor" : "Edit JSON"}
            </button>
          </div>
        </Row>
        {open && (
          <div ref={editorRef} className="flex flex-col gap-stack p-4">
            <div className="flex flex-wrap items-center justify-between gap-related">
              <span className="text-body">File scope</span>
              <Select
                label="Settings file scope"
                value={scope}
                options={scopeOptions}
                disabled={disabled || pending}
                onChange={async (value) => {
                  if (await mayDiscard()) {
                    setSnapshot(undefined)
                    setScope(value as Scope)
                    setNotice(undefined)
                  }
                }}
              />
            </div>
            <p className="m-0 text-caption text-[var(--sidebar-text-muted)]">
              {scope === "user"
                ? "All projects on this computer."
                : scope === "project"
                  ? "Saved with the project and shareable."
                  : "This project on this computer only."}
            </p>
            {!snapshot && !error && (
              <p role="status" className="m-0 text-caption text-[var(--sidebar-text-muted)]">
                Loading settings.json…
              </p>
            )}
            {snapshot && (
              <fieldset disabled={disabled || pending} className="flex min-w-0 flex-col gap-stack">
                <textarea
                  aria-label="settings.json contents"
                  value={text}
                  rows={12}
                  spellCheck={false}
                  className={`${fieldInput} resize-y py-2 font-mono text-caption leading-5`}
                  onChange={(event) => {
                    setText(event.target.value)
                    setNotice(undefined)
                  }}
                />
                {snapshot.warnings?.map((warning) => (
                  <p key={warning} className="m-0 break-words text-caption text-[var(--text-danger)]">
                    {warning}
                  </p>
                ))}
                <div className="flex flex-wrap items-center justify-between gap-stack">
                  <p className="m-0 text-caption text-[var(--sidebar-text-muted)]">
                    Validated against the settings schema before saving.
                  </p>
                  <button
                    type="button"
                    disabled={!dirty || pending}
                    className={primaryButton}
                    onClick={() => void save()}
                  >
                    {pending ? "Saving…" : "Save JSON"}
                  </button>
                </div>
                {snapshot.path && (
                  <details className="text-caption text-[var(--sidebar-text-muted)]">
                    <summary className="cursor-pointer">File location</summary>
                    <p className="mt-1 break-all font-mono">{snapshot.path}</p>
                  </details>
                )}
              </fieldset>
            )}
            {error && (
              <p role="alert" className="m-0 break-words text-caption text-[var(--text-danger)]">
                {error}
              </p>
            )}
            {error && (
              <button
                type="button"
                disabled={pending || disabled}
                className={`${actionButton} self-start`}
                onClick={async () => {
                  if (await mayDiscard()) {
                    setError(undefined)
                    setSnapshot(undefined)
                  }
                }}
              >
                Reload file
              </button>
            )}
            {notice && (
              <p role="status" className="m-0 text-caption text-[var(--sidebar-text-muted)]">
                {notice}
              </p>
            )}
          </div>
        )}
      </Section>
      {dialog}
    </>
  )
}
