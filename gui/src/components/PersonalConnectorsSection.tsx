import { useEffect, useState } from "react"
import {
  fetchPersonalConnectors,
  updatePersonalConnectors,
  type MacConnectorConfig,
  type ConnectorAccess,
  type PersonalConnectorsRequest,
  type PersonalConnectorsState,
} from "../api"
import { BookOpen, Clock, FileText, Folder, Globe, MessageCircle, Plug, Plus, Trash2 } from "../lib/icons"
import type { ChromeScan, SavedLogin } from "../types"
import { useConfirm } from "./ConfirmDialog"
import { Segmented, Select, actionButton, fieldInput, primaryButton } from "./settings/controls"

const MCP_PRESETS = [
  { id: "notion", label: "Notion", name: "notion", type: "http" as const, url: "https://mcp.notion.com/mcp" },
  { id: "linear", label: "Linear", name: "linear", type: "http" as const, url: "https://mcp.linear.app/mcp" },
  { id: "github", label: "GitHub", name: "github", type: "http" as const, url: "https://api.githubcopilot.com/mcp/" },
]

const ACCESS_OPTIONS: [ConnectorAccess, string][] = [["allow", "Always allow"], ["ask", "Ask every time"], ["off", "Off"]]

function permissionSummary(read: ConnectorAccess, second: ConnectorAccess, secondLabel: string, saved: number): string {
  const on = (access: ConnectorAccess) => access !== "off"
  const base = on(read) && on(second) ? `Read & ${secondLabel.toLowerCase()}`
    : on(read) ? "Read only"
      : on(second) ? `${secondLabel} only`
        : "Off"
  return saved ? `${base} · ${saved} ${saved === 1 ? "action" : "actions"} always allowed` : base
}

export function splitShellArgs(input: string): string[] {
  const args: string[] = []
  let current = ""
  let quote: '"' | "'" | null = null
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < input.length) {
        current += input[++i]!
      } else if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === "\\" && i + 1 < input.length) {
      current += input[++i]!
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current)
        current = ""
      }
    } else {
      current += ch
    }
  }
  if (current) args.push(current)
  return args
}

function ConnectorCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <h3 className="flex min-h-10 items-end pb-1.5 pl-[13px] text-body font-medium">{title}</h3>
      <div className="flex shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[color-mix(in_srgb,var(--bg-card,#FFFFFF)_30%,transparent)]">
        {children}
      </div>
    </>
  )
}

function MacConnectorRow({
  icon: Icon,
  title,
  detail,
  read,
  second,
  secondLabel,
  disabled,
  onRead,
  onSecond,
  extra,
}: {
  icon: typeof Clock
  title: string
  detail: string
  read: ConnectorAccess
  second: ConnectorAccess
  secondLabel: string
  disabled: boolean
  onRead: (next: ConnectorAccess) => void
  onSecond: (next: ConnectorAccess) => void
  extra?: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 px-3 py-3 [&+&]:border-t [&+&]:border-[var(--divider-subtle)]">
      <div className="flex min-w-0 items-start gap-2">
        <Icon size={15} className="mt-0.5 shrink-0 text-[var(--icon-ink)]" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-chat-sm leading-[18px] font-medium text-[var(--text-primary)]">{title}</span>
          <span className="text-caption leading-4 text-[var(--sidebar-text-muted)]">{detail}</span>
        </div>
      </div>
      {([["Read", read, onRead], [secondLabel, second, onSecond]] as const).map(([label, value, onChange]) => (
        <div key={label} className="flex items-center justify-between gap-2 pl-[23px] text-caption text-[var(--sidebar-text-muted)]">
          <span>{label}</span>
          <Select value={value} options={ACCESS_OPTIONS} disabled={disabled} label={`${title} ${label.toLowerCase()} access`} onChange={(next) => onChange(next as ConnectorAccess)} />
        </div>
      ))}
      {extra}
    </div>
  )
}

const LOGIN_MODES: [SavedLogin["mode"], string][] = [["auto", "Use automatically"], ["ask", "Always ask"]]
const siteName = (origin: string) => URL.parse(origin)?.host ?? origin

// Sign-ins kept in the desktop app's secure store. Passwords go straight to the main process and never come back.
function WebsiteLogins({ cwd, confirm }: { cwd: string; confirm: ReturnType<typeof useConfirm>["confirm"] }) {
  const store = window.noaDesktop?.logins
  const [logins, setLogins] = useState<SavedLogin[]>()
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<{ origin: string; username: string; password: string }>()
  const [scan, setScan] = useState<ChromeScan & { picked: Set<string>; copyCookies: boolean }>()

  const call = async (request: Parameters<NonNullable<typeof store>>[0]) => {
    setBusy(true)
    setError("")
    try {
      const result = await store!(request)
      if (result.logins) setLogins(result.logins)
      return result
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => { if (store) void call({ action: "list" }) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!store) return null

  const startImport = async () => {
    if (!await confirm({
      title: "Import from Chrome?",
      description: "Chrome quits first, and macOS asks to unlock “Chrome Safe Storage”. You choose which sites’ passwords to copy next.",
      confirmLabel: "Quit and continue",
    })) return
    setNotice("")
    const result = await call({ action: "chrome-scan" })
    if (result?.found) setScan({ found: result.found, cookies: !!result.cookies, picked: new Set(), copyCookies: false })
  }
  const finishImport = async () => {
    if (!scan) return
    const result = await call({ action: "chrome-import", origins: [...scan.picked], cookies: scan.copyCookies, cwd })
    if (!result?.imported) return
    setScan(undefined)
    setNotice(`Imported ${result.imported.logins} ${result.imported.logins === 1 ? "login" : "logins"}${scan.copyCookies ? ` and ${result.imported.cookies} cookies` : ""}.`)
  }
  const sites = [...new Set(scan?.found.map((login) => login.origin))]

  return (
    <>
      <ConnectorCard title="Website logins">
        {logins?.length === 0 && !draft && (
          <div className="px-3.5 py-3 text-caption leading-4 text-[var(--sidebar-text-muted)]">
            Personal Agent can sign in to these sites in the browser. It sees the site and username, never the password.
          </div>
        )}
        {logins?.map((login) => (
          <div key={login.id} className="flex items-center gap-2 px-3 py-2.5 [&+&]:border-t [&+&]:border-[var(--divider-subtle)]">
            <Globe size={15} className="shrink-0 text-[var(--icon-ink)]" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-chat-sm leading-[18px] font-medium text-[var(--text-primary)]">{siteName(login.origin)}</span>
              <span className="truncate text-caption leading-4 text-[var(--sidebar-text-muted)]">{login.username || "No username"}</span>
            </div>
            <Select value={login.mode} options={LOGIN_MODES} disabled={busy} label={`${siteName(login.origin)} login use`} onChange={(mode) => void call({ action: "set-mode", id: login.id, mode: mode as SavedLogin["mode"] })} />
            <button
              type="button"
              disabled={busy}
              aria-label={`Delete login for ${siteName(login.origin)}`}
              title="Delete login"
              onClick={async () => {
                if (await confirm({ title: `Delete the login for ${siteName(login.origin)}?`, confirmLabel: "Delete", danger: true })) void call({ action: "remove", id: login.id })
              }}
              className="noa-panel-button size-6 shrink-0 !p-0 text-[var(--sidebar-text-muted)] hover:text-[var(--text-danger)]"
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        {draft && (
          <form
            className="flex flex-col gap-2 px-3 py-3 [&+&]:border-t [&+&]:border-[var(--divider-subtle)]"
            onSubmit={async (event) => {
              event.preventDefault()
              if (await call({ action: "add", ...draft, mode: "ask" })) setDraft(undefined)
            }}
          >
            <input autoFocus type="url" required value={draft.origin} placeholder="https://example.com" aria-label="Site" spellCheck={false} onChange={(e) => setDraft({ ...draft, origin: e.target.value })} className={`${fieldInput} h-7 text-caption`} />
            <input type="text" value={draft.username} placeholder="Username or email" aria-label="Username" autoComplete="off" spellCheck={false} onChange={(e) => setDraft({ ...draft, username: e.target.value })} className={`${fieldInput} h-7 text-caption`} />
            <input type="password" required value={draft.password} placeholder="Password" aria-label="Password" autoComplete="new-password" onChange={(e) => setDraft({ ...draft, password: e.target.value })} className={`${fieldInput} h-7 text-caption`} />
            <div className="flex justify-end gap-2">
              <button type="button" className={actionButton} onClick={() => setDraft(undefined)}>Cancel</button>
              <button type="submit" className={primaryButton} disabled={busy}>Save to secure store</button>
            </div>
          </form>
        )}
      </ConnectorCard>
      {scan && (
        <div className="mt-2 flex flex-col gap-2 rounded-2xl border border-[var(--border-default)] px-3 py-3">
          <span className="text-chat-sm font-medium">Choose sites to import</span>
          {sites.length === 0 && <span className="text-caption text-[var(--sidebar-text-muted)]">Chrome has no saved passwords.</span>}
          <div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {sites.map((origin) => (
              <label key={origin} className="flex items-center gap-2 text-caption">
                <input
                  type="checkbox"
                  checked={scan.picked.has(origin)}
                  onChange={(e) => {
                    const picked = new Set(scan.picked)
                    if (e.target.checked) picked.add(origin)
                    else picked.delete(origin)
                    setScan({ ...scan, picked })
                  }}
                />
                <span className="truncate">{siteName(origin)}</span>
              </label>
            ))}
          </div>
          {scan.cookies && (
            <label className="flex items-start gap-2 border-t border-[var(--divider-subtle)] pt-2 text-caption">
              <input type="checkbox" checked={scan.copyCookies} onChange={(e) => setScan({ ...scan, copyCookies: e.target.checked })} />
              <span>Also copy Chrome’s cookies, so sites you are signed in to there stay signed in. They replace the built-in browser’s cookies.</span>
            </label>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className={actionButton} onClick={() => setScan(undefined)}>Cancel</button>
            <button type="button" className={primaryButton} disabled={busy || (!scan.picked.size && !scan.copyCookies)} onClick={() => void finishImport()}>Import</button>
          </div>
        </div>
      )}
      {!draft && !scan && (
        <div className="mt-2 flex flex-wrap gap-2 px-[13px]">
          <button type="button" className={actionButton} disabled={busy} onClick={() => setDraft({ origin: "", username: "", password: "" })}>Add login</button>
          <button type="button" className={actionButton} disabled={busy} onClick={() => void startImport()}>Import from Chrome…</button>
          <button
            type="button"
            className={actionButton}
            disabled={busy}
            onClick={async () => {
              if (!await confirm({ title: "Clear browser cookies?", description: "Sites in the built-in browser sign you out. Saved logins are kept.", confirmLabel: "Clear", danger: true })) return
              if (await call({ action: "clear-cookies", cwd })) setNotice("Browser cookies cleared.")
            }}
          >
            Clear browser cookies
          </button>
        </div>
      )}
      {(error || notice) && (
        <p role={error ? "alert" : "status"} className={`px-[13px] pt-1.5 text-caption leading-4 ${error ? "text-[var(--text-danger)]" : "text-[var(--sidebar-text-muted)]"}`}>{error || notice}</p>
      )}
    </>
  )
}

export function PersonalConnectorsSection({ open, cwd }: { open: boolean; cwd: string }) {
  const [state, setState] = useState<PersonalConnectorsState>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [vaultDraft, setVaultDraft] = useState("")
  const [adding, setAdding] = useState(false)
  const [mcpName, setMcpName] = useState("")
  const [mcpType, setMcpType] = useState<"http" | "stdio">("http")
  const [mcpUrl, setMcpUrl] = useState("")
  const [mcpAuth, setMcpAuth] = useState("")
  const [mcpCommand, setMcpCommand] = useState("")
  const [mcpArgs, setMcpArgs] = useState("")
  const { confirm, dialog } = useConfirm()

  useEffect(() => {
    if (!open) return
    let stale = false
    const load = () => {
      void fetchPersonalConnectors().then(
        (next) => {
          if (stale) return
          setState(next)
          setVaultDraft(next.mac.obsidian.vaultPath)
          setError("")
        },
        (e: Error) => { if (!stale) setError(e.message) },
      )
    }
    load()
    window.addEventListener("focus", load)
    return () => { stale = true; window.removeEventListener("focus", load) }
  }, [open])

  const mutate = async (request: PersonalConnectorsRequest) => {
    setBusy(true)
    setError("")
    try {
      const next = await updatePersonalConnectors(request)
      setState(next)
      setVaultDraft(next.mac.obsidian.vaultPath)
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  const resetForm = () => {
    setAdding(false)
    setMcpName("")
    setMcpType("http")
    setMcpUrl("")
    setMcpAuth("")
    setMcpCommand("")
    setMcpArgs("")
  }

  const submitMcp = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    const config = mcpType === "http"
      ? {
          type: "http" as const,
          url: mcpUrl.trim(),
          ...(mcpAuth.trim() ? { headers: { Authorization: mcpAuth.trim() } } : {}),
        }
      : {
          type: "stdio" as const,
          command: mcpCommand.trim(),
          args: splitShellArgs(mcpArgs),
        }
    const ok = await mutate({ action: "upsert-mcp", name: mcpName.trim(), config })
    if (ok) resetForm()
  }

  // Loosening access asks once; tightening applies at once. A changed write setting clears its saved actions.
  const setAccess = async (connector: keyof MacConnectorConfig, title: string, key: "read" | "write" | "draft", next: ConnectorAccess) => {
    const current = (state!.mac[connector] as Record<string, unknown>)[key]
    if (next === "allow" && current !== "allow" && !await confirm({
      title: "Allow more access?",
      description: key === "read"
        ? `Personal Agent will read from ${title} without asking first.`
        : `Personal Agent will be able to change ${title} without asking first.`,
      confirmLabel: "Allow",
    })) return
    await mutate({ action: "set-mac", connector, patch: { [key]: next } } as PersonalConnectorsRequest)
  }
  const row = (connector: keyof MacConnectorConfig, title: string) => {
    const entry = mac![connector] as { read: ConnectorAccess; write?: ConnectorAccess; draft?: ConnectorAccess; allowedActions: string[] }
    const secondKey = connector === "mail" ? "draft" : "write"
    const secondLabel = connector === "mail" ? "Draft" : "Write"
    return {
      title,
      read: entry.read,
      second: entry[secondKey]!,
      secondLabel,
      disabled: busy,
      detail: permissionSummary(entry.read, entry[secondKey]!, secondLabel, entry.allowedActions.length),
      onRead: (next: ConnectorAccess) => void setAccess(connector, title, "read", next),
      onSecond: (next: ConnectorAccess) => void setAccess(connector, title, secondKey, next),
    }
  }

  const mac: MacConnectorConfig | undefined = state?.mac
  const isMac = state?.platform === "darwin"

  return (
    <div className="mt-1 flex flex-col">
      {error && (
        <p role="alert" className="px-[13px] pt-2 text-caption text-[var(--text-danger)]">
          {error}
        </p>
      )}

      {mac && (
        <>
          <ConnectorCard title={isMac ? "Local apps" : "Local vault"}>
          {isMac && (
            <>
              <MacConnectorRow icon={Clock} {...row("calendar", "Calendar")} />
              <MacConnectorRow icon={FileText} {...row("reminders", "Reminders")} />
              <MacConnectorRow icon={BookOpen} {...row("notes", "Notes")} />
              <MacConnectorRow icon={MessageCircle} {...row("mail", "Mail")} detail={`${row("mail", "Mail").detail} · never auto-sends`} />
            </>
          )}
          <MacConnectorRow
            icon={Folder}
            {...row("obsidian", "Obsidian")}
            detail={mac.obsidian.vaultPath ? row("obsidian", "Obsidian").detail : "Set a vault folder to enable"}
            extra={(mac.obsidian.read !== "off" || mac.obsidian.write !== "off" || !!mac.obsidian.vaultPath) ? (
              <div className="flex items-center gap-1.5 pl-[23px]">
                <input
                  type="text"
                  value={vaultDraft}
                  placeholder="~/Documents/Obsidian"
                  aria-label="Obsidian vault path"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(e) => setVaultDraft(e.target.value)}
                  onBlur={() => {
                    if (vaultDraft.trim() !== mac.obsidian.vaultPath) {
                      void mutate({ action: "set-mac", connector: "obsidian", patch: { vaultPath: vaultDraft.trim() } })
                    }
                  }}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }}
                  className={`${fieldInput} h-7 text-caption`}
                />
              </div>
            ) : undefined}
          />
          </ConnectorCard>
          <p className="px-[13px] pt-1.5 text-caption leading-4 text-[var(--sidebar-text-muted)]">Choose Always allow on an approval card to stop asking for that action. Changing a Write setting clears those saved approvals.</p>
        </>
      )}

      {!!state?.browserSites.length && (
        <ConnectorCard title="Browser sites">
          {state.browserSites.map((site) => (
            <div key={site} className="flex items-center gap-2 px-3 py-2.5 [&+&]:border-t [&+&]:border-[var(--divider-subtle)]">
              <Globe size={15} className="shrink-0 text-[var(--icon-ink)]" />
              <span className="min-w-0 flex-1 truncate text-chat-sm leading-[18px] text-[var(--text-primary)]">{site}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={`Remove ${site}`}
                title={`Remove ${site}`}
                onClick={() => void mutate({ action: "remove-site", site })}
                className="noa-panel-button size-6 shrink-0 !p-0 text-[var(--sidebar-text-muted)] hover:text-[var(--text-danger)]"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </ConnectorCard>
      )}

      <WebsiteLogins cwd={cwd} confirm={confirm} />

      <ConnectorCard title="MCP apps">
        {state && state.mcpServers.length === 0 && !adding && (
          <div className="px-3.5 py-3 text-caption leading-4 text-[var(--sidebar-text-muted)]">
            Connect Notion, Linear, GitHub, or any MCP server for your Personal Agent.
          </div>
        )}
        {state?.mcpServers.map((server) => (
          <div
            key={server.name}
            className="flex items-center gap-2 px-3 py-2.5 [&+&]:border-t [&+&]:border-[var(--divider-subtle)]"
          >
            <Plug size={15} className="shrink-0 text-[var(--icon-ink)]" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-chat-sm leading-[18px] font-medium text-[var(--text-primary)]">{server.name}</span>
                <span className="rounded-md bg-[var(--fill-hover)] px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[var(--sidebar-text-muted)]">
                  {server.type}
                </span>
              </div>
              <span className="truncate text-caption leading-4 text-[var(--sidebar-text-muted)]">
                {server.url ?? [server.command, ...(server.args ?? [])].filter(Boolean).join(" ")}
              </span>
            </div>
            <button
              type="button"
              disabled={busy}
              aria-label={`Remove ${server.name}`}
              title={`Remove ${server.name}`}
              onClick={() => void mutate({ action: "remove-mcp", name: server.name })}
              className="noa-panel-button size-6 shrink-0 !p-0 text-[var(--sidebar-text-muted)] hover:text-[var(--text-danger)]"
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}

        {adding ? (
          <form onSubmit={(e) => void submitMcp(e)} className="flex flex-col gap-2.5 border-t border-[var(--divider-subtle)] px-3 py-3">
            <div className="flex flex-wrap gap-1.5">
              {MCP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setMcpName(preset.name)
                    setMcpType(preset.type)
                    setMcpUrl(preset.url)
                  }}
                  className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-0.5 text-caption text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-hover)]"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="Server name (e.g. notion)"
              aria-label="MCP server name"
              spellCheck={false}
              required
              className={`${fieldInput} h-8 text-chat-sm`}
            />
            <Segmented
              fullWidth
              value={mcpType}
              options={[
                ["http", "Remote URL"],
                ["stdio", "Local command"],
              ]}
              onChange={(next) => setMcpType(next as "http" | "stdio")}
            />
            {mcpType === "http" ? (
              <>
                <input
                  type="url"
                  value={mcpUrl}
                  onChange={(e) => setMcpUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  aria-label="MCP server URL"
                  spellCheck={false}
                  required
                  className={`${fieldInput} h-8 text-chat-sm`}
                />
                <input
                  type="password"
                  value={mcpAuth}
                  onChange={(e) => setMcpAuth(e.target.value)}
                  placeholder="Authorization header (optional, e.g. Bearer …)"
                  aria-label="Authorization header"
                  spellCheck={false}
                  className={`${fieldInput} h-8 text-chat-sm`}
                />
              </>
            ) : (
              <>
                <input
                  type="text"
                  value={mcpCommand}
                  onChange={(e) => setMcpCommand(e.target.value)}
                  placeholder="Command (e.g. npx)"
                  aria-label="MCP command"
                  spellCheck={false}
                  required
                  className={`${fieldInput} h-8 text-chat-sm`}
                />
                <input
                  type="text"
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="Arguments (space-separated)"
                  aria-label="MCP arguments"
                  spellCheck={false}
                  className={`${fieldInput} h-8 text-chat-sm`}
                />
              </>
            )}
            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <button type="button" className={actionButton} disabled={busy} onClick={resetForm}>
                Cancel
              </button>
              <button type="submit" className={primaryButton} disabled={busy || !mcpName.trim()}>
                Add
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex w-full cursor-pointer items-center gap-1.5 border-t border-[var(--divider-subtle)] px-3 py-2.5 text-left text-chat-sm text-[var(--sidebar-text-muted)] transition-colors hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus size={14} className="shrink-0" />
            <span>Add MCP app</span>
          </button>
        )}
      </ConnectorCard>
      {(adding || !!state?.mcpServers.length) && (
        <p className="px-[13px] pt-1.5 text-caption leading-4 text-[var(--sidebar-text-muted)]">
          MCP calls may send task data to the connected service.
        </p>
      )}

      <p className="px-[13px] pt-2.5 text-caption leading-4 text-[var(--sidebar-text-muted)]">
        Changes apply immediately on the next message.
      </p>
      {dialog}
    </div>
  )
}
