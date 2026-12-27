import type { AgentState, McpAction } from "../../agent/reducer"
import { collectAutoModeDenials } from "../../agent/autoModeDenial"
import type { PermissionMode } from "../../agent/protocol"
import { Check, ChevronDown } from "../../lib/icons"
import { findModel } from "../../lib/models"
import { outputStyleDescription, outputStyleOptions } from "../../lib/outputStyles"
import { Row, Section, Select, Toggle, actionButton, settingsRowFrame, settingsRowLabel } from "./controls"
import type { AppSettings } from "../../types"
import { useConfirm } from "../ConfirmDialog"

type DefaultMode = AppSettings["agent"]["permissionDefault"]

const permissionOptions: [DefaultMode, string][] = [
  ["inherit", "Follow Noa settings"],
  ["auto", "Auto"],
  ["default", "Manual"],
  ["acceptEdits", "Accept edits"],
  ["plan", "Plan"],
]

// Pages that show the connected CLI's state: configuration, hooks and MCP servers.
const settingsSummary = `${settingsRowFrame} cursor-pointer list-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-color)]/35`

export const sourceLabels: Record<string, string> = {
  bundled: "Bundled",
  builtin: "Built-in",
  plugin: "Plugin",
  mcp: "MCP",
  userSettings: "User",
  projectSettings: "Project",
  localSettings: "Local project",
  flagSettings: "Session",
  policySettings: "Managed",
}

export function RefreshBar({ agent }: { agent: AgentState }) {
  const disconnected = agent.connection !== "ready"
  if (!disconnected && !agent.error) return null
  return (
    <div className="flex flex-col gap-related">
      {disconnected && (
        <p className="m-0 text-body text-[var(--sidebar-text-muted)]">Connect Noa to load settings.</p>
      )}
      {agent.error && (
        <p role="alert" className="m-0 rounded-xl border border-[var(--text-danger)]/40 bg-[var(--text-danger)]/10 px-3 py-2 text-caption text-[var(--text-danger)]">
          {agent.error}
        </p>
      )}
    </div>
  )
}

export function ConfigurationPage({
  agent,
  settings,
  personalMode = false,
  onChange,
  onModel,
  onEffort,
  onOutputStyle,
  onMode,
}: {
  agent: AgentState
  settings: AppSettings
  personalMode?: boolean
  onChange: (settings: AppSettings) => void
  onModel: (model: string) => void
  onEffort: (effort: string | null) => void
  onOutputStyle: (style: string) => void
  onMode: (mode: PermissionMode) => void
}) {
  const disconnected = agent.connection !== "ready"
  const { confirm, dialog } = useConfirm()
  const permissionMode = settings.agent.permissionDefault
  const setPermission = (permissionDefault: DefaultMode) =>
    onChange({ ...settings, agent: { ...settings.agent, permissionDefault } })
  // Mirrors the composer: permission mode and effort may change mid-turn; the model and output
  // style may not, since a switch appends transcript messages or rewrites the system prompt.
  const locked = disconnected || agent.busy
  const activeModel = findModel(agent.models, agent.model)
  const modelOptions: [string, string][] = agent.models.map((m) => [m.value, m.displayName])
  if (agent.model && !activeModel) modelOptions.unshift([agent.model, agent.model])
  const effortOptions: [string, string][] = [["default", "Default"], ...(activeModel?.supportsEffort ? activeModel.supportedEffortLevels ?? [] : []).map((level): [string, string] => [level, level])]
  const autoModeDenials = collectAutoModeDenials(agent.turns)
  const autoModeRules = agent.cliSettings?.effective.autoMode
  const hasAutoModeRules = Boolean(
    autoModeRules?.allow?.length ||
      autoModeRules?.soft_deny?.length ||
      autoModeRules?.hard_deny?.length ||
      autoModeRules?.environment?.length,
  )
  const showAutoModeSection =
    !personalMode && (agent.permissionMode === "auto" || hasAutoModeRules || autoModeDenials.length > 0)

  return (
    <>
      <Section title="Current chat">
        <Row label="Model" description="For this chat only. Set the default model in Providers.">
          <Select
            value={activeModel?.value ?? agent.model ?? ""}
            options={modelOptions}
            disabled={locked || !modelOptions.length}
            onChange={onModel}
          />
        </Row>
        <Row label="Reasoning effort" description="For this chat only.">
          <Select
            value={agent.effort ?? "default"}
            options={effortOptions}
            disabled={disconnected || effortOptions.length < 2}
            onChange={(value) => onEffort(value === "default" ? null : value)}
          />
        </Row>
        {!personalMode && (
          <Row label="Output style" description={outputStyleDescription(agent.outputStyle) ?? "For this chat only."}>
            <Select
              value={agent.outputStyle ?? "default"}
              options={outputStyleOptions(agent.outputStyle)}
              disabled={locked}
              onChange={onOutputStyle}
            />
          </Row>
        )}
        {!personalMode && (
          <Row
            label="Current permissions"
            description="For this chat only. Subject to managed policies and model limits."
          >
            <Select
              value={agent.permissionMode ?? "default"}
              options={[
                ...(agent.permissionMode && !permissionOptions.some(([mode]) => mode === agent.permissionMode)
                  ? [[agent.permissionMode, agent.permissionMode === "bypassPermissions" ? "Bypass permissions" : agent.permissionMode] as [string, string]]
                  : []),
                ...permissionOptions.filter(
                  ([mode]) =>
                    mode !== "inherit" &&
                    (mode !== "auto" || activeModel?.supportsAutoMode !== false || agent.permissionMode === "auto")
                ),
              ]}
              disabled={disconnected}
              onChange={(value) => onMode(value as PermissionMode)}
            />
          </Row>
        )}
      </Section>
      <Section title={personalMode ? "Coding defaults & access" : "Defaults & access"}>
        <Row
          label="Default permissions"
          description="Noa reads and edits files in its workspace and asks before going further. Follow Noa settings uses permissions.defaultMode."
        >
          <Select
            value={permissionMode}
            options={permissionOptions.filter(([mode]) => mode !== "auto" || activeModel?.supportsAutoMode !== false || permissionMode === "auto")}
            onChange={(value) => setPermission(value as DefaultMode)}
          />
        </Row>
        <Row
          label="Bypass permissions"
          description="Show Bypass permissions in the permissions menu. It lets Noa edit any file and use the network without approval."
        >
          <Toggle
            label="Show Bypass permissions in the menu"
            checked={settings.composer.showFullAccess}
            onChange={async (showFullAccess) => {
              if (showFullAccess && !(await confirm({
                title: "Make Bypass permissions available?",
                description: "When selected, Noa can access the internet and read and edit files without asking for approval, including potentially destructive commands. Turning this on adds Bypass permissions to the permissions menu. It does not turn Bypass permissions on.",
                confirmLabel: "Confirm",
                danger: true,
              }))) return
              onChange({ ...settings, composer: { ...settings.composer, showFullAccess } })
            }}
          />
        </Row>
        <Row label="Default output style" description={personalMode ? "For new Coding chats." : "For new chats."}>
          <Select
            value={settings.agent.outputStyle}
            options={[["inherit", "Follow Noa settings"], ...outputStyleOptions(settings.agent.outputStyle === "inherit" ? undefined : settings.agent.outputStyle)]}
            onChange={(outputStyle) => onChange({ ...settings, agent: { ...settings.agent, outputStyle } })}
          />
        </Row>
        <Row label="Side chat effort" description="For new Coding side chats. A lower level answers sooner, but with some providers the first answer can’t reuse the cached conversation.">
          <Select
            value={settings.agent.sideChatEffort}
            options={[["inherit", "Same as main session"], ["low", "Low"], ["medium", "Medium"], ["high", "High"]]}
            onChange={(value) => onChange({ ...settings, agent: { ...settings.agent, sideChatEffort: value as AppSettings["agent"]["sideChatEffort"] } })}
          />
        </Row>
      </Section>
      <Section title="Configuration sources">
        {agent.cliSettings ? (
          agent.cliSettings.sources?.length ? (
            agent.cliSettings.sources.map(({ source, settings: values }) => (
              <Row
                key={source}
                label={sourceLabels[source] ?? source}
                description={
                  source === "policySettings"
                    ? "Managed by your organization"
                    : source === "flagSettings"
                      ? "Overrides for this session"
                      : undefined
                }
              >
                <span className="shrink-0 text-caption text-[var(--sidebar-text-muted)]">
                  {Object.keys(values).length} {Object.keys(values).length === 1 ? "setting" : "settings"}
                </span>
              </Row>
            ))
          ) : (
            <Row label="Using Noa defaults" />
          )
        ) : (
          <Row label={disconnected ? "Noa is disconnected" : "Loading…"} />
        )}
      </Section>
      <Section title="Permission rules">
        {!agent.cliSettings ? (
          <Row label={disconnected ? "Noa is disconnected" : "Loading…"} />
        ) : (
          (["allow", "ask", "deny"] as const).map((kind) => {
            const rules = agent.cliSettings?.effective.permissions?.[kind] ?? []
            const label = { allow: "Allow", ask: "Ask", deny: "Deny" }[kind]
            return rules.length ? (
              <details key={kind} data-permission-kind={kind} className="group">
                <summary className={settingsSummary}>
                  <span className={settingsRowLabel}>{label}</span>
                  <span className="flex items-center gap-related text-caption text-[var(--sidebar-text-muted)]">
                    {rules.length} {rules.length === 1 ? "rule" : "rules"}
                    <ChevronDown size="sm" className="transition-transform group-open:rotate-180" />
                  </span>
                </summary>
                <ul className="noa-selectable ms-4 me-2 my-0 max-h-64 list-none overflow-y-auto [scrollbar-gutter:stable] pb-2 font-mono text-caption leading-5">
                  {rules.map((rule, index) => (
                    <li
                      key={index}
                      className="whitespace-pre-wrap break-all border-b border-[var(--divider-subtle)] py-2 ps-3 last:border-b-0"
                    >
                      {rule}
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <Row key={kind} label={label}>
                <span className="shrink-0 text-caption text-[var(--sidebar-text-muted)]">0 rules</span>
              </Row>
            )
          })
        )}
      </Section>
      {showAutoModeSection && (
        <Section title="Auto mode">
          {autoModeDenials.length > 0 ? (
            <details data-auto-mode-denials className="group" open>
              <summary className={settingsSummary}>
                <span className={settingsRowLabel}>Recent blocks in this chat</span>
                <span className="flex items-center gap-related text-caption text-[var(--sidebar-text-muted)]">
                  {autoModeDenials.length} {autoModeDenials.length === 1 ? "block" : "blocks"}
                  <ChevronDown size="sm" className="transition-transform group-open:rotate-180" />
                </span>
              </summary>
              <ul className="noa-selectable ms-4 me-2 my-0 max-h-64 list-none overflow-y-auto [scrollbar-gutter:stable] pb-2 text-caption leading-5">
                {autoModeDenials.map((denial) => (
                  <li
                    key={denial.id}
                    className="flex flex-col gap-0 border-b border-[var(--divider-subtle)] py-2 ps-3 last:border-b-0"
                  >
                    <div className="flex items-baseline justify-between gap-stack">
                      <span className="min-w-0 truncate text-[var(--text-primary)]">
                        {denial.toolName}
                        {denial.target && <span className="font-mono text-[var(--text-secondary)]"> {denial.target}</span>}
                      </span>
                      <span className="shrink-0 text-[var(--sidebar-text-muted)]">{denial.category ?? denial.label}</span>
                    </div>
                    {denial.reason && denial.reason !== denial.category && (
                      <span className="break-words text-[var(--text-secondary)]">{denial.reason}</span>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          ) : (
            <Row label="Recent blocks in this chat" description="No actions blocked by auto mode" />
          )}
          {hasAutoModeRules ? (
            (
              [
                ["allow", "Allow rules"],
                ["soft_deny", "Soft deny rules"],
                ["hard_deny", "Hard deny rules"],
                ["environment", "Environment"],
              ] as const
            ).map(([kind, label]) => {
              const rules = autoModeRules?.[kind] ?? []
              if (!rules.length) return null
              return (
                <details key={kind} data-auto-mode-kind={kind} className="group">
                  <summary className={settingsSummary}>
                    <span className={settingsRowLabel}>{label}</span>
                    <span className="flex items-center gap-related text-caption text-[var(--sidebar-text-muted)]">
                      {rules.length} {rules.length === 1 ? "rule" : "rules"}
                      <ChevronDown size="sm" className="transition-transform group-open:rotate-180" />
                    </span>
                  </summary>
                  <ul className="noa-selectable ms-4 me-2 my-0 max-h-64 list-none overflow-y-auto [scrollbar-gutter:stable] pb-2 font-mono text-caption leading-5">
                    {rules.map((rule, index) => (
                      <li
                        key={index}
                        className="whitespace-pre-wrap break-words border-b border-[var(--divider-subtle)] py-2 ps-3 last:border-b-0"
                      >
                        {rule}
                      </li>
                    ))}
                  </ul>
                </details>
              )
            })
          ) : agent.cliSettings ? (
            <Row
              label="Classifier rules"
              description="Built-in defaults. Customize under autoMode in settings.json."
            />
          ) : null}
        </Section>
      )}
      {dialog}
    </>
  )
}

function mcpStatusDisplay(status: string): { label: string; dotClass: string } {
  switch (status) {
    case "connected":
      return { label: "Connected", dotClass: "bg-emerald-500" }
    case "failed":
      return { label: "Failed", dotClass: "bg-[var(--text-danger)]" }
    case "needs-auth":
      return { label: "Needs authentication", dotClass: "bg-amber-500" }
    case "pending":
      return { label: "Connecting…", dotClass: "bg-[var(--accent-color)]" }
    case "disabled":
      return { label: "Disabled", dotClass: "bg-[var(--sidebar-text-muted)]/50" }
    default:
      return {
        label: status ? status.charAt(0).toUpperCase() + status.slice(1) : "Unknown",
        dotClass: "bg-[var(--sidebar-text-muted)]/50",
      }
  }
}

// What a server's row says while its reconnect, enable or disable runs, and how it ended.
export function mcpActionStatus(action: McpAction | undefined, server: string): { label: string; dotClass: string; failed?: boolean } | undefined {
  if (action?.server !== server) return
  if (!action.done) return { label: action.kind === "reconnect" ? "Reconnecting…" : action.kind === "enable" ? "Enabling…" : "Disabling…", dotClass: "bg-[var(--accent-color)]" }
  if (action.error) return { label: `Couldn't ${action.kind}: ${action.error}`, dotClass: "bg-[var(--text-danger)]", failed: true }
  // A finished enable or disable already shows as the server's new status; a finished reconnect shows on its button.
}

export const mcpReconnected = (action: McpAction | undefined, server: string) =>
  action?.server === server && action.kind === "reconnect" && !!action.done && !action.error

export function McpPage({ agent, onChangeMcp }: { agent: AgentState; onChangeMcp: (name: string, enabled?: boolean) => void }) {
  const locked = agent.connection !== "ready" || agent.busy
  return (
    <Section title="Connected servers">
      {!agent.mcpServers?.length ? (
        <Row label={agent.mcpServers ? "No MCP servers connected" : agent.connection === "closed" ? "Noa is disconnected" : "Loading…"} />
      ) : (
        agent.mcpServers.map((server) => {
          const action = mcpActionStatus(agent.mcpAction, server.name)
          const status = action ?? mcpStatusDisplay(server.status)
          return (
            <Row
              key={server.name}
              label={server.name}
              description={
                <span role="status" className="inline-flex items-center gap-related">
                  <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${status.dotClass}`} />
                  <span className={action?.failed ? "break-words text-[var(--text-danger)]" : undefined}>{status.label}</span>
                </span>
              }
            >
              <div className="flex gap-related">
                <button
                  type="button"
                  disabled={locked || agent.mcpPending || server.status === "disabled" || server.status === "pending"}
                  className={actionButton}
                  onClick={() => onChangeMcp(server.name)}
                >
                  {mcpReconnected(agent.mcpAction, server.name) ? <><Check size="sm" />Reconnected</> : "Reconnect"}
                </button>
                <button
                  type="button"
                  disabled={locked || agent.mcpPending || server.status === "pending"}
                  className={actionButton}
                  onClick={() => onChangeMcp(server.name, server.status === "disabled")}
                >
                  {server.status === "disabled" ? "Enable" : "Disable"}
                </button>
              </div>
            </Row>
          )
        })
      )}
    </Section>
  )
}

export function HooksPage({ agent }: { agent: AgentState }) {
  const hooks = agent.cliSettings?.hooks
  const disconnected = agent.connection !== "ready"
  return (
    <Section title="Configured hooks">
      {hooks?.restricted && (
        <Row
          label="Custom hooks restricted"
          description="Settings, policy or safe mode may hide or disable hooks."
        />
      )}
      {!hooks ? (
        <Row
          label={agent.cliSettings ? "Hook details unavailable" : disconnected ? "Noa is disconnected" : "Loading…"}
        />
      ) : hooks.items.length === 0 ? (
        <Row label="No hooks available" />
      ) : (
        hooks.items.map((hook, index) => (
          <details key={index} className="group">
            <summary className={settingsSummary}>
              <span className={settingsRowLabel}>{hook.event}</span>
              <span className="flex items-center gap-related text-caption text-[var(--sidebar-text-muted)]">
                {sourceLabels[hook.source] ?? hook.source} · {hook.type}
                <ChevronDown size="sm" className="transition-transform group-open:rotate-180" />
              </span>
            </summary>
            <div className="mx-4 ps-3 pb-3 text-caption text-[var(--sidebar-text-muted)]">
              {hook.matcher && <p>Matcher: {hook.matcher}</p>}
              {hook.timeout !== undefined && <p>Timeout: {hook.timeout}s</p>}
              <pre className="noa-selectable m-0 mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-mono">
                {hook.text}
              </pre>
            </div>
          </details>
        ))
      )}
    </Section>
  )
}
