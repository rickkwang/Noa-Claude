import { useEffect, useState } from "react"
import type { AgentState, McpAction } from "../../agent/reducer"
import { collectAutoModeDenials } from "../../agent/autoModeDenial"
import type { ControlRequest, PermissionMode } from "../../agent/protocol"
import { Check, ChevronDown } from "../../lib/icons"
import { findModel } from "../../lib/models"
import { outputStyleDescription, outputStyleOptions } from "../../lib/outputStyles"
import { Row, Section, Select, TextField, Toggle, actionButton, fieldInput, primaryButton, settingsRowFrame, settingsRowLabel } from "./controls"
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

const cleanupOptions: [string, string][] = [
  ["default", "Default (30 days)"],
  ["7", "7 days"],
  ["14", "14 days"],
  ["30", "30 days"],
  ["60", "60 days"],
  ["90", "90 days"],
  ["365", "365 days"],
]

const envToText = (env: Record<string, string> | undefined) =>
  Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n")

function parseEnvText(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        const at = line.indexOf("=")
        if (at < 1 || !line.slice(0, at).trim()) {
          throw new Error("Use KEY=value on each environment line.")
        }
        return [line.slice(0, at).trim(), line.slice(at + 1)]
      }),
  )
}

const OVERRIDE_SOURCES = ["policySettings", "flagSettings", "localSettings", "projectSettings"] as const

function overrideLabel(
  sources: AgentState["cliSettings"] extends infer T ? T extends { sources: infer S } ? S : never : never,
  key: string,
  nestedKey?: string,
): string | undefined {
  if (!sources?.length) return undefined
  for (const sourceName of OVERRIDE_SOURCES) {
    const entry = sources.find((s) => s.source === sourceName)
    if (!entry) continue
    const raw = (entry.settings as Record<string, unknown>)[key]
    if (nestedKey) {
      if (raw && typeof raw === "object" && (raw as Record<string, unknown>)[nestedKey] !== undefined) {
        return sourceLabels[sourceName] ?? sourceName
      }
    } else if (raw !== undefined) {
      return sourceLabels[sourceName] ?? sourceName
    }
  }
  return undefined
}

function withOverrideNote(base: string, overriddenBy?: string): string {
  return overriddenBy ? `${base} Overridden by ${overriddenBy} settings.` : base
}

export function ConfigurationPage({
  agent,
  settings,
  personalMode = false,
  request,
  onRefreshSettings,
  onChange,
  onModel,
  onEffort,
  onOutputStyle,
  onMode,
}: {
  agent: AgentState
  settings: AppSettings
  personalMode?: boolean
  request?: (request: ControlRequest) => Promise<any>
  onRefreshSettings?: () => Promise<boolean>
  onChange: (settings: AppSettings) => void
  onModel: (model: string) => void
  onEffort: (effort: string | null) => void
  onOutputStyle: (style: string) => void
  onMode: (mode: PermissionMode) => void
}) {
  const disconnected = agent.connection !== "ready"
  const { confirm, dialog } = useConfirm()
  const [cliPatchPending, setCliPatchPending] = useState(false)
  const [cliPatchError, setCliPatchError] = useState<string>()
  const effective = agent.cliSettings?.effective
  const userSource = agent.cliSettings?.sources?.find((s) => s.source === "userSettings")?.settings
  const savedEnv = envToText(userSource?.env)
  // Unset until edited, so a refresh of the other settings leaves an unsaved edit alone.
  const [envEdit, setEnvEdit] = useState<string>()
  const envDraft = envEdit ?? savedEnv

  async function patchCliSettings(patch: Record<string, unknown>) {
    if (!request || disconnected || agent.busy || cliPatchPending) return false
    setCliPatchPending(true)
    setCliPatchError(undefined)
    try {
      await request({ subtype: "configuration", kind: "settings", scope: "user", action: "patch", value: patch })
      await onRefreshSettings?.()
      return true
    } catch (err) {
      setCliPatchError((err as Error).message)
      return false
    } finally {
      setCliPatchPending(false)
    }
  }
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
      {!personalMode && request && (() => {
        const sources = agent.cliSettings?.sources ?? []
        const sandboxOverride = overrideLabel(sources, "sandbox", "enabled")
        const unsandboxedOverride = overrideLabel(sources, "sandbox", "allowUnsandboxedCommands")
        const autoMemoryOverride = overrideLabel(sources, "autoMemoryEnabled")
        const autoDreamOverride = overrideLabel(sources, "autoDreamEnabled")
        const languageOverride = overrideLabel(sources, "language")
        const attributionOverride = overrideLabel(sources, "attribution", "commit")
        const cleanupOverride = overrideLabel(sources, "cleanupPeriodDays")
        const gitignoreOverride = overrideLabel(sources, "respectGitignore")
        const thinkingOverride = overrideLabel(sources, "alwaysThinkingEnabled")
        const summariesOverride = overrideLabel(sources, "showThinkingSummaries")
        const bashMaxOverride = overrideLabel(sources, "bashOutputMaxChars")
        const compactOverride = overrideLabel(sources, "autoCompactWindow")
        const baseDisabled = locked || cliPatchPending || !agent.cliSettings
        return (
        <Section title="Behavior & sandbox">
          {cliPatchError && (
            <p role="alert" className="mx-4 mt-3 mb-0 rounded-xl border border-[var(--text-danger)]/40 bg-[var(--text-danger)]/10 px-3 py-2 text-caption text-[var(--text-danger)]">
              {cliPatchError}
            </p>
          )}
          <Row
            label="Local sandbox"
            description={withOverrideNote("Run shell commands in an isolated sandbox. Applies to new sessions.", sandboxOverride)}
          >
            <Toggle
              label="Local sandbox"
              disabled={baseDisabled || Boolean(sandboxOverride)}
              checked={effective?.sandbox?.enabled === true}
              onChange={(enabled) => void patchCliSettings({ sandbox: { enabled } })}
            />
          </Row>
          {effective?.sandbox?.enabled === true && (
            <Row
              label="Allow unsandboxed commands"
              description={withOverrideNote("Let the model request running a command outside the sandbox when needed.", unsandboxedOverride)}
            >
              <Toggle
                label="Allow unsandboxed commands"
                disabled={baseDisabled || Boolean(unsandboxedOverride)}
                checked={effective?.sandbox?.allowUnsandboxedCommands !== false}
                onChange={(allowUnsandboxedCommands) =>
                  void patchCliSettings({ sandbox: { allowUnsandboxedCommands } })
                }
              />
            </Row>
          )}
          <Row
            label="Auto memory"
            description={withOverrideNote("Save durable facts and preferences across sessions.", autoMemoryOverride)}
          >
            <Toggle
              label="Auto memory"
              disabled={baseDisabled || Boolean(autoMemoryOverride)}
              checked={effective?.autoMemoryEnabled !== false}
              onChange={(autoMemoryEnabled) => void patchCliSettings({ autoMemoryEnabled })}
            />
          </Row>
          <Row
            label="Auto dream"
            description={withOverrideNote("Consolidate and prune saved memory in the background.", autoDreamOverride)}
          >
            <Toggle
              label="Auto dream"
              disabled={baseDisabled || Boolean(autoDreamOverride)}
              checked={effective?.autoDreamEnabled !== false}
              onChange={(autoDreamEnabled) => void patchCliSettings({ autoDreamEnabled })}
            />
          </Row>
          <Row
            label="Response language"
            description={withOverrideNote("Preferred language for replies (blank uses default).", languageOverride)}
          >
            <TextField
              label="Response language"
              placeholder="Default"
              disabled={baseDisabled || Boolean(languageOverride)}
              value={effective?.language ?? ""}
              onChange={(language) => void patchCliSettings({ language: language || null })}
            />
          </Row>
          <Row
            label="Commit attribution"
            description={withOverrideNote("Text added to git commit messages, such as a Co-Authored-By trailer.", attributionOverride)}
          >
            <TextField
              label="Commit attribution"
              placeholder="None"
              disabled={baseDisabled || Boolean(attributionOverride)}
              value={effective?.attribution?.commit ?? ""}
              onChange={(commit) => void patchCliSettings({
                attribution: {
                  commit: commit || null,
                  // The older setting hides the line on pull requests, but is ignored once `attribution` is set.
                  ...(effective?.includeCoAuthoredBy !== undefined && effective.attribution === undefined && { pr: "" }),
                },
              })}
            />
          </Row>
          <Row
            label="Keep transcripts"
            description={withOverrideNote("Days before old local session transcripts are cleaned up.", cleanupOverride)}
          >
            <Select
              label="Keep transcripts"
              disabled={baseDisabled || Boolean(cleanupOverride)}
              value={
                effective?.cleanupPeriodDays !== undefined
                  ? String(effective.cleanupPeriodDays)
                  : "default"
              }
              options={[
                ...(effective?.cleanupPeriodDays !== undefined &&
                !cleanupOptions.some(([v]) => v === String(effective.cleanupPeriodDays))
                  ? [[String(effective.cleanupPeriodDays), `${effective.cleanupPeriodDays} days`] as [string, string]]
                  : []),
                ...cleanupOptions,
              ]}
              onChange={(value) =>
                void patchCliSettings({
                  cleanupPeriodDays: value === "default" ? null : Number(value),
                })
              }
            />
          </Row>
          <details data-settings-label="Advanced CLI settings" className="group">
            <summary className={settingsSummary}>
              <span className={settingsRowLabel}>Advanced CLI settings</span>
              <ChevronDown size="sm" className="text-[var(--sidebar-text-muted)] transition-transform group-open:rotate-180" />
            </summary>
            <div className="flex flex-col divide-y divide-[var(--divider-subtle)] border-t border-[var(--divider-subtle)]">
              <Row label="Respect .gitignore" description={withOverrideNote("Exclude gitignored files from file suggestions.", gitignoreOverride)}>
                <Toggle
                  label="Respect .gitignore"
                  disabled={baseDisabled || Boolean(gitignoreOverride)}
                  checked={effective?.respectGitignore !== false}
                  onChange={(respectGitignore) => void patchCliSettings({ respectGitignore })}
                />
              </Row>
              <Row label="Always thinking" description={withOverrideNote("Enable extended thinking by default for new turns.", thinkingOverride)}>
                <Toggle
                  label="Always thinking"
                  disabled={baseDisabled || Boolean(thinkingOverride)}
                  checked={effective?.alwaysThinkingEnabled !== false}
                  onChange={(alwaysThinkingEnabled) => void patchCliSettings({ alwaysThinkingEnabled })}
                />
              </Row>
              <Row label="Show thinking summaries" description={withOverrideNote("Display reasoning summaries in the transcript.", summariesOverride)}>
                <Toggle
                  label="Show thinking summaries"
                  disabled={baseDisabled || Boolean(summariesOverride)}
                  checked={effective?.showThinkingSummaries === true}
                  onChange={(showThinkingSummaries) => void patchCliSettings({ showThinkingSummaries })}
                />
              </Row>
              <Row label="Max Bash output" description={withOverrideNote("Characters kept from command output (blank uses default).", bashMaxOverride)}>
                <TextField
                  label="Max Bash output"
                  placeholder="Default"
                  disabled={baseDisabled || Boolean(bashMaxOverride)}
                  value={effective?.bashOutputMaxChars !== undefined ? String(effective.bashOutputMaxChars) : ""}
                  onChange={(raw) => {
                    if (!raw) return void patchCliSettings({ bashOutputMaxChars: null })
                    const n = Number(raw)
                    if (!Number.isInteger(n) || n < 1000) {
                      setCliPatchError("Max Bash output must be a whole number of at least 1000.")
                      return
                    }
                    void patchCliSettings({ bashOutputMaxChars: n })
                  }}
                />
              </Row>
              <Row label="Auto-compact window" description={withOverrideNote("Context token limit for auto-compaction (100000–1000000, blank uses default).", compactOverride)}>
                <TextField
                  label="Auto-compact window"
                  placeholder="Default"
                  disabled={baseDisabled || Boolean(compactOverride)}
                  value={effective?.autoCompactWindow !== undefined ? String(effective.autoCompactWindow) : ""}
                  onChange={(raw) => {
                    if (!raw) return void patchCliSettings({ autoCompactWindow: null })
                    const n = Number(raw)
                    if (!Number.isInteger(n) || n < 100_000 || n > 1_000_000) {
                      setCliPatchError("Auto-compact window must be a whole number between 100000 and 1000000.")
                      return
                    }
                    void patchCliSettings({ autoCompactWindow: n })
                  }}
                />
              </Row>
              <div className="flex flex-col gap-related px-4 py-3">
                <div className="flex items-center justify-between gap-related">
                  <div className="flex flex-col gap-0">
                    <span className={settingsRowLabel}>Environment variables</span>
                    <span className="text-caption text-[var(--sidebar-text-muted)]">KEY=value, one per line, saved to user settings.json.</span>
                  </div>
                  <button
                    type="button"
                    disabled={baseDisabled || envDraft === savedEnv}
                    className={primaryButton}
                    onClick={async () => {
                      try {
                        const parsed = parseEnvText(envDraft)
                        const envPatch: Record<string, string | null> = { ...parsed }
                        for (const existingKey of Object.keys(userSource?.env ?? {})) {
                          if (!(existingKey in parsed)) envPatch[existingKey] = null
                        }
                        const saved = await patchCliSettings({ env: Object.keys(parsed).length ? envPatch : null })
                        if (saved) setEnvEdit(undefined)
                      } catch (err) {
                        setCliPatchError((err as Error).message)
                      }
                    }}
                  >
                    {cliPatchPending ? "Saving…" : "Save env"}
                  </button>
                </div>
                <textarea
                  aria-label="User environment variables"
                  value={envDraft}
                  rows={3}
                  spellCheck={false}
                  disabled={baseDisabled}
                  placeholder="HTTP_PROXY=http://127.0.0.1:7890"
                  className={`${fieldInput} resize-y py-2 font-mono text-caption`}
                  onChange={(event) => setEnvEdit(event.target.value)}
                />
              </div>
            </div>
          </details>
        </Section>
        )
      })()}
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

export function HooksPage({
  agent,
  request,
  onRefreshSettings,
}: {
  agent: AgentState
  request?: (request: ControlRequest) => Promise<any>
  onRefreshSettings?: () => Promise<boolean>
}) {
  const hooks = agent.cliSettings?.hooks
  const disconnected = agent.connection !== "ready"
  const locked = disconnected || agent.busy
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const disabledAll = agent.cliSettings?.effective.disableAllHooks === true
  const disableAllOverride = overrideLabel(agent.cliSettings?.sources ?? [], "disableAllHooks")

  async function toggleDisableAll(disableAllHooks: boolean) {
    if (!request || locked || pending || disableAllOverride) return
    setPending(true)
    setError(undefined)
    try {
      await request({
        subtype: "configuration",
        kind: "settings",
        scope: "user",
        action: "patch",
        value: { disableAllHooks: disableAllHooks ? true : null },
      })
      await onRefreshSettings?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPending(false)
    }
  }

  return (
    <Section title="Configured hooks">
      {request && (
        <Row
          label="Disable all hooks"
          description={withOverrideNote("Temporarily skip all configured hooks in user settings.json.", disableAllOverride)}
        >
          <Toggle
            label="Disable all hooks"
            disabled={locked || pending || !agent.cliSettings || Boolean(disableAllOverride)}
            checked={disabledAll}
            onChange={(next) => void toggleDisableAll(next)}
          />
        </Row>
      )}
      {error && (
        <p role="alert" className="mx-4 my-2 rounded-xl border border-[var(--text-danger)]/40 bg-[var(--text-danger)]/10 px-3 py-2 text-caption text-[var(--text-danger)]">
          {error}
        </p>
      )}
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
