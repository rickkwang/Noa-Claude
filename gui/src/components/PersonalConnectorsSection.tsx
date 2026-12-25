import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  fetchPersonalConnectors,
  getCachedPersonalConnectors,
  updatePersonalConnectors,
  type MacConnectorConfig,
  type ConnectorAccess,
  type PersonalConnectorsRequest,
  type PersonalConnectorsState,
} from "../api"
import type { McpServerStatus } from "../agent/protocol"
import type { McpAction } from "../agent/reducer"
import { CheckCircle2, ChevronDown, ChevronRight, Clock, Download, FileText, Folder, Globe, MessageCircle, MoreHorizontal, Plug, Plus, Terminal, Trash2, User } from "../lib/icons"
import type { ChromeScan, SavedLogin } from "../types"
import { useConfirm } from "./ConfirmDialog"
import { anchorBelow, PopupMenu, type PopupMenuAnchor } from "./PopupMenu"
import { Segmented, Select, type SelectOption, actionButton, fieldInput, primaryButton } from "./settings/controls"

const SCHEDULE_ACTION_LABELS: Record<string, string> = {
  create_scheduled_task: "Create tasks",
  update_scheduled_task: "Change tasks",
  delete_scheduled_task: "Delete tasks",
}

// The agent's own tools, by the action an approval card's "Always allow" saves.
const TOOL_ACTIONS: [name: string, label: string, Icon: typeof Terminal][] = [
  ["commands", "Run commands", Terminal],
  ["network", "Use the internet in commands", Globe],
  ["files", "Change files", FileText],
  ["reading", "Read files", Folder],
]
const TOOL_ACCESS: SelectOption[] = [
  ["allow", "Always allow"],
  ["ask", "Ask every time"],
  ["deny", "Always deny"],
]

const MCP_PRESETS = [
  { id: "notion", label: "Notion", name: "notion", type: "http" as const, url: "https://mcp.notion.com/mcp" },
  { id: "linear", label: "Linear", name: "linear", type: "http" as const, url: "https://mcp.linear.app/mcp" },
  { id: "github", label: "GitHub", name: "github", type: "http" as const, url: "https://api.githubcopilot.com/mcp/" },
]

const ACCESS_OPTIONS: SelectOption[] = [
  ["allow", "Always allow"],
  ["ask", "Ask every time"],
  ["off", "Off"],
]
// Sending is approved per recipient on the card, never for everyone at once.
const SEND_OPTIONS: SelectOption[] = [["ask", "Ask every time"], ["off", "Off"]]
const connectorChildRow = "flex min-h-9 items-center gap-related rounded-lg px-2 py-1"

function accessSummary(read: ConnectorAccess, second: ConnectorAccess | undefined, secondKind: "write" | "draft" | "send" | undefined, configured = true): string {
  if (!configured) return "Not set"
  if (read === "off" && (!second || second === "off")) return "Off"
  const parts: string[] = []
  if (read === "allow") parts.push("Read")
  else if (read === "ask") parts.push("Ask read")
  const allowLabel = secondKind === "draft" ? "Drafts" : secondKind === "send" ? "Send" : "Write"
  const askLabel = secondKind === "draft" ? "Ask drafts" : secondKind === "send" ? "Ask send" : "Ask write"
  if (second === "allow") parts.push(allowLabel)
  else if (second === "ask") parts.push(askLabel)
  return parts.join(" · ")
}

// Only what the two controls do not already say.
function connectorNote(saved: number, extra?: string, noun = "action"): string | undefined {
  const parts = [extra, saved ? `${saved} ${noun}${saved === 1 ? "" : "s"} always allowed` : undefined].filter(Boolean)
  return parts.length ? parts.join(" · ") : undefined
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

function ConnectorCard({ icon: Icon = Plug, title, note, children }: { icon?: typeof Plug; title: string; note?: string; children: ReactNode }) {
  return (
    <details data-profile-connector-group="" className="group/connector">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-related rounded-lg px-2 py-1 text-chat-sm text-[var(--text-primary)] hover:bg-[var(--fill-hover)] [&::-webkit-details-marker]:hidden">
        <Icon size="sm" className="shrink-0 text-[var(--icon-ink)]" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <ChevronRight size="sm" className="shrink-0 text-[var(--sidebar-text-muted)] group-open/connector:rotate-90" />
      </summary>
      {note && (
        <p className="m-0 flex min-h-9 items-center pe-2 ps-8 text-caption leading-4 text-[var(--sidebar-text-muted)]">
          {note}
        </p>
      )}
      <div className="noa-profile-tree-branch mb-2 mt-1 flex flex-col gap-bind ps-6">
        {children}
      </div>
    </details>
  )
}

function MacConnectorRow({
  icon: Icon,
  title,
  summary,
  secondLabel = "Write",
  secondOptions = ACCESS_OPTIONS,
  note,
  read,
  second,
  disabled,
  expanded,
  showControls = true,
  onToggle,
  onRead,
  onSecond,
  children,
}: {
  icon: typeof Clock
  title: string
  summary: string
  secondLabel?: string
  secondOptions?: SelectOption[]
  note?: string
  read: ConnectorAccess
  second?: ConnectorAccess
  disabled: boolean
  expanded: boolean
  showControls?: boolean
  onToggle: () => void
  onRead: (next: ConnectorAccess) => void
  onSecond?: (next: ConnectorAccess) => void
  children?: React.ReactNode
}) {
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className={`${connectorChildRow} w-full cursor-pointer text-left transition-colors hover:bg-[var(--fill-hover)] ${
          expanded ? "bg-[var(--fill-hover)]" : ""
        }`}
      >
        <Icon size="sm" className="shrink-0 text-[var(--icon-ink)]" />
        <span className="min-w-0 flex-1 truncate text-chat-sm leading-[18px] text-[var(--text-primary)]">{title}</span>
        <span className="shrink-0 text-caption text-[var(--sidebar-text-muted)]">{summary}</span>
        {expanded
          ? <ChevronDown size="sm" className="shrink-0 text-[var(--sidebar-text-muted)]" />
          : <ChevronRight size="sm" className="shrink-0 text-[var(--sidebar-text-muted)]" />}
      </button>
      {expanded && (
        <div className="noa-profile-tree-branch flex flex-col gap-related pb-3 pe-2 ps-8 pt-2">
          {children}
          {showControls && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-related">
                <span className="text-caption text-[var(--sidebar-text-muted)]">Read</span>
                <Select compact value={read} options={ACCESS_OPTIONS} disabled={disabled} label={`${title} read access`} onChange={(next) => onRead(next as ConnectorAccess)} />
              </div>
              {second !== undefined && onSecond && (
                <div className="flex flex-wrap items-center justify-between gap-related">
                  <span className="text-caption text-[var(--sidebar-text-muted)]">{secondLabel}</span>
                  <Select compact value={second} options={secondOptions} disabled={disabled} label={`${title} ${secondLabel.toLowerCase()} access`} onChange={(next) => onSecond(next as ConnectorAccess)} />
                </div>
              )}
            </>
          )}
          {note && <p className="text-caption leading-4 text-[var(--sidebar-text-muted)]">{note}</p>}
        </div>
      )}
    </div>
  )
}

const LOGIN_MODES: SelectOption[] = [
  { value: "auto", label: "Use automatically", triggerLabel: "Auto" },
  { value: "ask", label: "Always ask", triggerLabel: "Ask" },
]
const siteName = (origin: string) => URL.parse(origin)?.host ?? origin

// Sign-ins kept in the desktop app's secure store. Passwords go straight to the main process and never come back.
function WebsiteLogins({ cwd, confirm }: { cwd: string; confirm: ReturnType<typeof useConfirm>["confirm"] }) {
  const store = window.noaDesktop?.logins
  const [logins, setLogins] = useState<SavedLogin[]>()
  const [menu, setMenu] = useState<PopupMenuAnchor>()
  const menuTrigger = useRef<HTMLButtonElement>(null)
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
    <ConnectorCard icon={User} title="Website logins">
      {logins?.map((login) => (
        <div key={login.id} className={`${connectorChildRow} transition-colors hover:bg-[var(--fill-hover)]`}>
          <Globe size="sm" className="shrink-0 text-[var(--icon-ink)]" />
          <div className="flex min-w-0 flex-1 flex-col gap-bind">
            <span className="truncate text-chat-sm leading-[18px] font-medium text-[var(--text-primary)]">{siteName(login.origin)}</span>
            <span className="truncate text-caption leading-4 text-[var(--sidebar-text-muted)]">{login.username || "No username"}</span>
          </div>
          <Select compact value={login.mode} options={LOGIN_MODES} disabled={busy} label={`${siteName(login.origin)} login use`} onChange={async (mode) => {
            const next = mode as SavedLogin["mode"]
            if (next === "auto" && login.mode !== "auto" && !await confirm({
              title: `Sign in to ${siteName(login.origin)} automatically?`,
              description: "Personal Agent will fill and submit this saved login on its site without asking first.",
              confirmLabel: "Use automatically",
            })) return
            void call({ action: "set-mode", id: login.id, mode: next })
          }} />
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
            <Trash2 size="sm" />
          </button>
        </div>
      ))}
      {draft ? (
        <form
          className="flex flex-col gap-related px-2 py-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (await call({ action: "add", ...draft, mode: "ask" })) setDraft(undefined)
          }}
        >
          <p className="text-caption leading-4 text-[var(--sidebar-text-muted)]">The agent can see the site and username, not the password.</p>
          <input autoFocus type="url" required value={draft.origin} placeholder="https://example.com" aria-label="Site" spellCheck={false} onChange={(e) => setDraft({ ...draft, origin: e.target.value })} className={`${fieldInput} h-7 text-caption`} />
          <input type="text" value={draft.username} placeholder="Username or email" aria-label="Username" autoComplete="off" spellCheck={false} onChange={(e) => setDraft({ ...draft, username: e.target.value })} className={`${fieldInput} h-7 text-caption`} />
          <input type="password" required value={draft.password} placeholder="Password" aria-label="Password" autoComplete="new-password" onChange={(e) => setDraft({ ...draft, password: e.target.value })} className={`${fieldInput} h-7 text-caption`} />
          <div className="flex justify-end gap-related">
            <button type="button" className={actionButton} onClick={() => setDraft(undefined)}>Cancel</button>
            <button type="submit" className={primaryButton} disabled={busy}>Save</button>
          </div>
        </form>
      ) : !scan && (
        <div className="flex items-center gap-bind">
          <button
            type="button"
            disabled={busy}
            onClick={() => setDraft({ origin: "", username: "", password: "" })}
            className={`${connectorChildRow} min-w-0 flex-1 cursor-pointer text-left text-chat-sm text-[var(--sidebar-text-muted)] transition-colors enabled:hover:bg-[var(--fill-hover)] enabled:hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40`}
          >
            <Plus size="sm" className="shrink-0" />
            <span>Add login</span>
          </button>
          <button
            ref={menuTrigger}
            type="button"
            aria-label="Website login actions"
            title="More actions"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            disabled={busy}
            className="noa-panel-button me-2 size-6 shrink-0 !p-0 text-[var(--sidebar-text-muted)]"
            onClick={(event) => {
              const trigger = event.currentTarget
              setMenu(menu ? undefined : { ...anchorBelow(trigger), left: trigger.getBoundingClientRect().right - 176 })
            }}
          >
            <MoreHorizontal size="sm" />
          </button>
          {menu && (
            <PopupMenu anchor={menu} trigger={menuTrigger.current} restoreFocusOnEscape label="Website login actions" minWidth={176} onClose={() => setMenu(undefined)} entries={[
              { label: "Import from Chrome…", icon: Download, onSelect: () => void startImport() },
              { label: "Clear browser cookies…", icon: Trash2, danger: true, onSelect: async () => {
                if (!await confirm({ title: "Clear browser cookies?", description: "Sites in the built-in browser sign you out. Saved logins are kept.", confirmLabel: "Clear", danger: true })) return
                if (await call({ action: "clear-cookies", cwd })) setNotice("Browser cookies cleared.")
              } },
            ]} />
          )}
        </div>
      )}
      {scan && (
        <div className="mt-2 flex flex-col gap-related rounded-lg bg-[var(--fill-hover)] px-2 py-3">
          <span className="text-chat-sm font-medium">Choose sites to import</span>
          {sites.length === 0 && <span className="text-caption text-[var(--sidebar-text-muted)]">Chrome has no saved passwords.</span>}
          <div className="flex max-h-48 flex-col gap-bind overflow-y-auto">
            {sites.map((origin) => (
              <label key={origin} className="flex items-center gap-related text-caption">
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
            <label className="flex items-start gap-related pt-2 text-caption">
              <input type="checkbox" checked={scan.copyCookies} onChange={(e) => setScan({ ...scan, copyCookies: e.target.checked })} />
              <span>Also copy Chrome’s cookies for the sites you picked, so you stay signed in to them.</span>
            </label>
          )}
          <div className="flex justify-end gap-related">
            <button type="button" className={actionButton} onClick={() => setScan(undefined)}>Cancel</button>
            <button type="button" className={primaryButton} disabled={busy || !scan.picked.size} onClick={() => void finishImport()}>Import</button>
          </div>
        </div>
      )}
      {(error || notice) && (
        <p role={error ? "alert" : "status"} className={`px-2 pt-2 text-caption leading-4 ${error ? "text-[var(--text-danger)]" : "text-[var(--sidebar-text-muted)]"}`}>{error || notice}</p>
      )}
    </ConnectorCard>
  )
}

export interface PersonalConnectorRuntime {
  ready: boolean
  busy: boolean
  pending?: boolean
  action?: McpAction
  servers?: McpServerStatus[]
  configRevision?: string
  refresh: () => Promise<boolean>
  reconnect: (name: string) => void
}

function connectorStatus(server?: McpServerStatus): string {
  switch (server?.status) {
    case "connected": return server.toolCount === undefined ? "Connected"
      : server.toolCount === 0 ? "Connected · No tools"
      : `Connected · ${server.toolCount} ${server.toolCount === 1 ? "tool" : "tools"}`
    case "failed": return "Couldn’t connect"
    case "needs-auth": return "Sign-in required"
    case "pending": return "Connecting…"
    case "disabled": return "Disabled"
    default: return "Not checked"
  }
}

export function PersonalConnectorsSection({ open, cwd, runtime }: { open: boolean; cwd: string; runtime: PersonalConnectorRuntime }) {
  const [state, setState] = useState<PersonalConnectorsState | undefined>(() => getCachedPersonalConnectors())
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [statusError, setStatusError] = useState(false)
  const [expandedConnector, setExpandedConnector] = useState<keyof MacConnectorConfig>()
  const [vaultDraft, setVaultDraft] = useState(() => getCachedPersonalConnectors()?.mac.obsidian.vaultPath ?? "")
  const [adding, setAdding] = useState(false)
  const [mcpName, setMcpName] = useState("")
  const [mcpType, setMcpType] = useState<"http" | "stdio">("http")
  const [mcpUrl, setMcpUrl] = useState("")
  const [mcpAuth, setMcpAuth] = useState("")
  const [mcpCommand, setMcpCommand] = useState("")
  const [mcpArgs, setMcpArgs] = useState("")
  const { confirm, dialog } = useConfirm()
  const mutatingRef = useRef(false)
  const mutationSeqRef = useRef(0)
  const committedVaultRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (!open) return
    let stale = false
    const load = (isInitial: boolean) => {
      if (!isInitial && mutatingRef.current) return
      const seq = mutationSeqRef.current
      void fetchPersonalConnectors().then(
        (next) => {
          if (stale || seq !== mutationSeqRef.current) return
          const prevVault = committedVaultRef.current
          const nextVault = next.mac.obsidian.vaultPath
          committedVaultRef.current = nextVault
          setState(next)
          if (prevVault === undefined) {
            setVaultDraft(nextVault)
          } else {
            // Preserve unsaved edits in the Obsidian vault input on window focus reload.
            setVaultDraft((draft) => draft === prevVault ? nextVault : draft)
          }
          setError("")
        },
        (e: Error) => { if (!stale) setError(e.message) },
      )
    }
    load(true)
    const onFocus = () => load(false)
    window.addEventListener("focus", onFocus)
    return () => { stale = true; window.removeEventListener("focus", onFocus) }
  }, [open])

  const { ready, busy: runtimeBusy, refresh } = runtime
  const hasMcpServers = !!state?.mcpServers.length
  useEffect(() => {
    if (!open || !ready || runtimeBusy || !hasMcpServers) return
    let stale = false
    setStatusError(false)
    // Query the live session's snapshot; opening the panel never starts a connector.
    void refresh().then(ok => { if (!stale) setStatusError(!ok) })
    return () => { stale = true }
  }, [open, ready, runtimeBusy, hasMcpServers, refresh])

  const mutate = async (request: PersonalConnectorsRequest) => {
    mutatingRef.current = true
    mutationSeqRef.current++
    setBusy(true)
    setError("")
    try {
      const next = await updatePersonalConnectors(request)
      const prevVault = committedVaultRef.current
      const nextVault = next.mac.obsidian.vaultPath
      committedVaultRef.current = nextVault
      setState(next)
      const savedVault = request.action === "set-mac" && request.connector === "obsidian" && "vaultPath" in request.patch
      setVaultDraft(draft => savedVault || draft === prevVault ? nextVault : draft)
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      mutatingRef.current = false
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
  const setAccess = async (connector: keyof MacConnectorConfig, title: string, key: "read" | "write" | "draft" | "send", next: ConnectorAccess) => {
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
  const setWebRead = async (next: "allow" | "ask" | "deny") => {
    if (next === "allow" && state?.webRead !== "allow" && !await confirm({
      title: "Always allow “Read web pages”?",
      description: "Personal Agent will read public pages without asking first. Addresses that could carry your private information are blocked.",
      confirmLabel: "Allow",
    })) return
    await mutate({ action: "set-web-read", access: next })
  }
  const setToolActionAccess = async (name: string, label: string, next: "allow" | "ask" | "deny") => {
    const current = state?.toolAccess[name] ?? "ask"
    if (next === "allow" && current !== "allow" && !await confirm({
      title: `Always allow “${label}”?`,
      description: name === "commands"
        ? "Personal Agent will run shell commands without asking first. Commands can change files in your home folder."
        : name === "network"
          ? "Commands will connect to common download sites and sites you name in the chat without asking first. GitHub and npm ask once. Other sites are blocked."
        : `Personal Agent will be able to ${label.toLowerCase()} without asking first.`,
      confirmLabel: "Allow",
    })) return
    await mutate({ action: "set-tool-action", name, access: next })
  }
  const row = (connector: keyof MacConnectorConfig, title: string, extra?: string) => {
    const entry = mac![connector] as { read: ConnectorAccess; write?: ConnectorAccess; draft?: ConnectorAccess; send?: ConnectorAccess; allowedActions: string[] }
    const secondKey: "write" | "draft" | "send" | undefined =
      connector === "mail" ? "draft" : connector === "messages" ? "send" : connector === "contacts" ? undefined : "write"
    const secondVal = secondKey ? entry[secondKey] : undefined
    const configured = connector !== "obsidian" || !!mac!.obsidian.vaultPath
    return {
      title,
      summary: accessSummary(entry.read, secondVal, secondKey, configured),
      secondLabel: secondKey === "draft" ? "Drafts" : secondKey === "send" ? "Send" : "Write",
      ...(secondKey === "send" && { secondOptions: SEND_OPTIONS }),
      read: entry.read,
      second: secondVal,
      disabled: busy,
      expanded: expandedConnector === connector,
      onToggle: () => setExpandedConnector((curr) => curr === connector ? undefined : connector),
      note: connectorNote(entry.allowedActions.length, extra, connector === "messages" ? "recipient" : "action"),
      onRead: (next: ConnectorAccess) => void setAccess(connector, title, "read", next),
      onSecond: secondKey ? (next: ConnectorAccess) => void setAccess(connector, title, secondKey, next) : undefined,
    }
  }

  const mac: MacConnectorConfig | undefined = state?.mac
  const isMac = state?.platform === "darwin"

  return (
    <div className="mt-3 flex flex-col gap-bind px-1" data-profile-connectors="">
      {error && (
        <p role="alert" className="pe-2 ps-8 text-caption text-[var(--text-danger)]">
          {error}
        </p>
      )}

      {mac && (
        <ConnectorCard icon={Folder} title={isMac ? "Local apps" : "Local vault"}>
          {isMac && (
            <>
              <MacConnectorRow icon={Clock} {...row("calendar", "Calendar")} />
              <MacConnectorRow icon={CheckCircle2} {...row("reminders", "Reminders")} />
              <MacConnectorRow icon={FileText} {...row("notes", "Notes")} />
              <MacConnectorRow icon={MessageCircle} {...row("mail", "Mail", "Never sends email")} />
              <MacConnectorRow icon={MessageCircle} {...row("messages", "Messages", "Read needs Full Disk Access · Send uses Messages.app")} />
              <MacConnectorRow icon={User} {...row("contacts", "Contacts", "Read-only")} />
            </>
          )}
          {/* Without a vault the tools stay hidden, so access controls appear once a folder is set. */}
          <MacConnectorRow icon={Folder} {...row("obsidian", "Obsidian")} showControls={!!mac.obsidian.vaultPath} disabled={busy || !mac.obsidian.vaultPath}>
            <input
              type="text"
              value={vaultDraft}
              placeholder="Vault folder"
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
              className={`${fieldInput} h-7 text-chat-sm`}
            />
          </MacConnectorRow>
        </ConnectorCard>
      )}

      {state && ([
        ["Browser sites", state.browserSites, "remove-site", "Remove"],
        ["Links and typing without asking", state.interactSites, "remove-interact-site", "Ask before following links or typing on"],
        ["Sites commands may use", state.networkHosts, "remove-network-host", "Remove"],
      ] as const).map(([title, sites, action, removeLabel]) => !!sites.length && (
        <ConnectorCard key={action} icon={Globe} title={title}>
          {sites.map((site) => (
            <div key={site} className={`${connectorChildRow} transition-colors hover:bg-[var(--fill-hover)]`}>
              <Globe size="sm" className="shrink-0 text-[var(--icon-ink)]" />
              <span className="min-w-0 flex-1 truncate text-chat-sm leading-[18px] text-[var(--text-primary)]">{site}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={`${removeLabel} ${site}`}
                title={`${removeLabel} ${site}`}
                onClick={() => void mutate({ action, site })}
                className="noa-panel-button size-6 shrink-0 !p-0 text-[var(--sidebar-text-muted)] hover:text-[var(--text-danger)]"
              >
                <Trash2 size="sm" />
              </button>
            </div>
          ))}
        </ConnectorCard>
      ))}

      {state && (
        <ConnectorCard icon={Terminal} title="Agent actions">
          <div className={`${connectorChildRow} transition-colors hover:bg-[var(--fill-hover)]`}>
            <Globe size="sm" className="shrink-0 text-[var(--icon-ink)]" />
            <span className="min-w-0 flex-1 truncate text-chat-sm leading-[18px] text-[var(--text-primary)]" title="With Always allow, pages open without asking, and addresses that could carry your private information are blocked">Read web pages</span>
            <Select compact value={state.webRead} options={TOOL_ACCESS} disabled={busy} label="Read web pages access" onChange={(next) => void setWebRead(next as "allow" | "ask" | "deny")} />
          </div>
          {TOOL_ACTIONS.map(([name, label, Icon]) => (
            <div key={name} className={`${connectorChildRow} transition-colors hover:bg-[var(--fill-hover)]`}>
              <Icon size="sm" className="shrink-0 text-[var(--icon-ink)]" />
              <span className="min-w-0 flex-1 truncate text-chat-sm leading-[18px] text-[var(--text-primary)]">{label}</span>
              <Select compact value={state.toolAccess[name] ?? "ask"} options={TOOL_ACCESS} disabled={busy} label={`${label} access`} onChange={(next) => void setToolActionAccess(name, label, next as "allow" | "ask" | "deny")} />
            </div>
          ))}
          {Object.entries(state.toolAccess).filter(([name]) => !TOOL_ACTIONS.some(([known]) => known === name)).map(([name, access]) => (
            <div key={name} className={`${connectorChildRow} transition-colors hover:bg-[var(--fill-hover)]`}>
              <Plug size="sm" className="shrink-0 text-[var(--icon-ink)]" />
              <span className="min-w-0 flex-1 truncate text-chat-sm leading-[18px] text-[var(--text-primary)]">{name} · {access === "allow" ? "always allowed" : "always denied"}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={`Ask before using ${name}`}
                title="Ask first again"
                onClick={() => void mutate({ action: "set-tool-action", name, access: "ask" })}
                className="noa-panel-button size-6 shrink-0 !p-0 text-[var(--sidebar-text-muted)] hover:text-[var(--text-danger)]"
              >
                <Trash2 size="sm" />
              </button>
            </div>
          ))}
        </ConnectorCard>
      )}

      {!!state?.scheduleActions.length && (
        <ConnectorCard icon={Clock} title="Scheduled tasks">
          {state.scheduleActions.map((name) => {
            const label = SCHEDULE_ACTION_LABELS[name] ?? name
            return (
              <div key={name} className={`${connectorChildRow} transition-colors hover:bg-[var(--fill-hover)]`}>
                <Clock size="sm" className="shrink-0 text-[var(--icon-ink)]" />
                <span className="min-w-0 flex-1 truncate text-chat-sm leading-[18px] text-[var(--text-primary)]">{label} without asking</span>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Ask before ${label.toLowerCase()}`}
                  title="Ask first again"
                  onClick={() => void mutate({ action: "remove-schedule-action", name })}
                  className="noa-panel-button size-6 shrink-0 !p-0 text-[var(--sidebar-text-muted)] hover:text-[var(--text-danger)]"
                >
                  <Trash2 size="sm" />
                </button>
              </div>
            )
          })}
        </ConnectorCard>
      )}

      <WebsiteLogins cwd={cwd} confirm={confirm} />

      <ConnectorCard title="MCP apps" note={state && state.mcpServers.length === 0 && !adding ? "No MCP apps." : undefined}>
        {!!statusError && ready && hasMcpServers && (
          <div className="flex items-center justify-between gap-related px-2 text-caption text-[var(--sidebar-text-muted)]" role="status">
            <span>Couldn’t refresh connection status.</span>
            <button type="button" className="noa-panel-button is-text shrink-0" onClick={() => {
              setStatusError(false)
              void refresh().then(ok => setStatusError(!ok))
            }}>Retry</button>
          </div>
        )}
        {state?.mcpServers.map((server) => {
          const report = ready ? runtime.servers?.find(entry => entry.name === server.name) : undefined
          const changed = ready && !!runtime.configRevision && !!state.mcpRevision && runtime.configRevision !== state.mcpRevision
          const current = state.mcpRevision && runtime.configRevision === state.mcpRevision ? report : undefined
          const action = current && runtime.action?.server === server.name ? runtime.action : undefined
          const reconnecting = runtime.pending && !!action
          const label = reconnecting ? "Reconnecting…" : changed ? "Applies on next message" : action?.error ? "Couldn’t reconnect" : connectorStatus(current)
          const canRetry = current && (current.status === "failed" || !!action?.error)
          return (
            <div key={server.name} className={`${connectorChildRow} transition-colors hover:bg-[var(--fill-hover)]`}>
              <Plug size="sm" className="shrink-0 text-[var(--icon-ink)]" />
              <div className="flex min-w-0 flex-1 flex-col gap-0">
                <span className="truncate text-chat-sm leading-[18px] font-medium text-[var(--text-primary)]">{server.name}</span>
                <span className="truncate text-caption leading-4 text-[var(--sidebar-text-muted)]" title={server.host ?? (server.type === "stdio" ? "Local command" : undefined)} data-mcp-connection-status="" role="status">
                  {label}
                </span>
              </div>
              {canRetry && (
                <button type="button" aria-label={`Reconnect ${server.name}`} title={runtimeBusy ? "Wait for this chat to finish" : `Reconnect ${server.name}`} className="noa-panel-button is-text shrink-0"
                  disabled={busy || runtimeBusy || runtime.pending} onClick={() => runtime.reconnect(server.name)}>Retry</button>
              )}
              <button type="button" disabled={busy || runtime.pending}
                aria-label={`Remove ${server.name}`} title={`Remove ${server.name}`}
                onClick={() => void mutate({ action: "remove-mcp", name: server.name })}
                className="noa-panel-button size-6 shrink-0 !p-0 text-[var(--sidebar-text-muted)] hover:text-[var(--text-danger)]">
                <Trash2 size="sm" />
              </button>
            </div>
          )
        })}

        {adding ? (
          <form onSubmit={(e) => void submitMcp(e)} className="flex flex-col gap-related px-2 py-2">
            <div className="flex flex-wrap gap-related">
              {MCP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setMcpName(preset.name)
                    setMcpType(preset.type)
                    setMcpUrl(preset.url)
                  }}
                  className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-1 text-caption text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-hover)]"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="Server name"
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
                  placeholder="Authorization header (optional)"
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
            <p className="text-caption leading-4 text-[var(--sidebar-text-muted)]">
              MCP calls may send task data to the connected service.
            </p>
            <div className="flex items-center justify-end gap-related">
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
            className={`${connectorChildRow} w-full cursor-pointer text-left text-chat-sm text-[var(--sidebar-text-muted)] transition-colors hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]`}
          >
            <Plus size="sm" className="shrink-0" />
            <span>Add MCP app</span>
          </button>
        )}
      </ConnectorCard>
      {dialog}
    </div>
  )
}
