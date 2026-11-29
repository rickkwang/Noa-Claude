import { useEffect, useState } from "react"
import {
  fetchPersonalConnectors,
  updatePersonalConnectors,
  type MacConnectorConfig,
  type PersonalConnectorsRequest,
  type PersonalConnectorsState,
} from "../api"
import { BookOpen, Clock, FileText, Folder, Globe, MessageCircle, Plug, Plus, Trash2 } from "../lib/icons"
import { Segmented, Toggle, actionButton, fieldInput, primaryButton } from "./settings/controls"

const MCP_PRESETS = [
  { id: "notion", label: "Notion", name: "notion", type: "http" as const, url: "https://mcp.notion.com/mcp" },
  { id: "linear", label: "Linear", name: "linear", type: "http" as const, url: "https://mcp.linear.app/mcp" },
  { id: "github", label: "GitHub", name: "github", type: "http" as const, url: "https://api.githubcopilot.com/mcp/" },
]

function permissionSummary(read: boolean, second: boolean, secondLabel: string): string {
  if (read && second) return `Read & ${secondLabel.toLowerCase()}`
  if (read) return "Read only"
  if (second) return `${secondLabel} only`
  return "Off"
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
  onRead,
  onSecond,
  extra,
}: {
  icon: typeof Clock
  title: string
  detail: string
  read: boolean
  second: boolean
  secondLabel: string
  onRead: (next: boolean) => void
  onSecond: (next: boolean) => void
  extra?: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 px-3 py-3 [&+&]:border-t [&+&]:border-[var(--divider-subtle)]">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <Icon size={15} className="mt-0.5 shrink-0 text-[var(--icon-ink)]" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-chat-sm leading-[18px] font-medium text-[var(--text-primary)]">{title}</span>
            <span className="text-caption leading-4 text-[var(--sidebar-text-muted)]">{detail}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3 pt-0.5">
          <label className="flex items-center gap-1.5 text-caption text-[var(--sidebar-text-muted)]">
            <span>Read</span>
            <Toggle checked={read} onChange={onRead} label={`${title} read access`} />
          </label>
          <label className="flex items-center gap-1.5 text-caption text-[var(--sidebar-text-muted)]">
            <span>{secondLabel}</span>
            <Toggle checked={second} onChange={onSecond} label={`${title} ${secondLabel.toLowerCase()} access`} />
          </label>
        </div>
      </div>
      {extra}
    </div>
  )
}

export function PersonalConnectorsSection({ open }: { open: boolean }) {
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
              <MacConnectorRow
                icon={Clock}
                title="Calendar"
                detail={permissionSummary(mac.calendar.read, mac.calendar.write, "Write")}
                read={mac.calendar.read}
                second={mac.calendar.write}
                secondLabel="Write"
                onRead={(read) => void mutate({ action: "set-mac", connector: "calendar", patch: { read } })}
                onSecond={(write) => void mutate({ action: "set-mac", connector: "calendar", patch: { write } })}
              />
              <MacConnectorRow
                icon={FileText}
                title="Reminders"
                detail={permissionSummary(mac.reminders.read, mac.reminders.write, "Write")}
                read={mac.reminders.read}
                second={mac.reminders.write}
                secondLabel="Write"
                onRead={(read) => void mutate({ action: "set-mac", connector: "reminders", patch: { read } })}
                onSecond={(write) => void mutate({ action: "set-mac", connector: "reminders", patch: { write } })}
              />
              <MacConnectorRow
                icon={BookOpen}
                title="Notes"
                detail={permissionSummary(mac.notes.read, mac.notes.write, "Write")}
                read={mac.notes.read}
                second={mac.notes.write}
                secondLabel="Write"
                onRead={(read) => void mutate({ action: "set-mac", connector: "notes", patch: { read } })}
                onSecond={(write) => void mutate({ action: "set-mac", connector: "notes", patch: { write } })}
              />
              <MacConnectorRow
                icon={MessageCircle}
                title="Mail"
                detail={`${permissionSummary(mac.mail.read, mac.mail.draft, "Draft")} · never auto-sends`}
                read={mac.mail.read}
                second={mac.mail.draft}
                secondLabel="Draft"
                onRead={(read) => void mutate({ action: "set-mac", connector: "mail", patch: { read } })}
                onSecond={(draft) => void mutate({ action: "set-mac", connector: "mail", patch: { draft } })}
              />
            </>
          )}
          <MacConnectorRow
            icon={Folder}
            title="Obsidian"
            detail={mac.obsidian.vaultPath ? permissionSummary(mac.obsidian.read, mac.obsidian.write, "Write") : "Set a vault folder to enable"}
            read={mac.obsidian.read}
            second={mac.obsidian.write}
            secondLabel="Write"
            onRead={(read) => void mutate({ action: "set-mac", connector: "obsidian", patch: { read } })}
            onSecond={(write) => void mutate({ action: "set-mac", connector: "obsidian", patch: { write } })}
            extra={(mac.obsidian.read || mac.obsidian.write || !!mac.obsidian.vaultPath) ? (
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
          <p className="px-[13px] pt-1.5 text-caption leading-4 text-[var(--sidebar-text-muted)]">Enabled write actions still ask for approval before they run.</p>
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
    </div>
  )
}
