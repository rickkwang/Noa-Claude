import { MODE_OPTIONS } from "../components/Composer"
import { formatReset } from "../components/CommandCard"
import { findModel } from "../lib/models"
import { OUTPUT_STYLES } from "../lib/outputStyles"
import type { AgentState, CommandCard } from "./reducer"

export type CardCommand = "status" | "usage" | "context" | "stats"

// The card a command the app answers itself adds to the transcript, or why it can't add one yet.
export function commandCardFor(action: CardCommand, state: AgentState, session: { title?: string; cwd: string; sessionId?: string }): CommandCard | string {
  if (state.busy) return `/${action} is available when Noa finishes this turn.`
  const usage = state.contextUsage
  if (action === "context") return usage ? { kind: "context", usage } : "Context usage is available once the session starts."
  if (action === "usage") return { kind: "usage", usage }
  if (action === "stats") return { kind: "stats" }
  const rows = (pairs: [string, string | undefined][]) => pairs.flatMap(([label, value]) => value ? [{ label, value }] : [])
  const plan = (key: "five_hour" | "seven_day") => {
    const window = usage?.rateLimits?.[key]
    return window ? `${Math.round(window.utilization * 100)}% used, resets ${formatReset(window.resets_at, key === "seven_day").replace(/^at /, "")}` : undefined
  }
  const mcp = state.mcpServers?.length ? `${state.mcpServers.filter(server => server.status === "connected").length} of ${state.mcpServers.length} connected` : undefined
  return { kind: "status", groups: [
    { label: "Session", rows: rows([
      ["Title", session.title],
      ["Folder", session.cwd],
      ["Session ID", state.sessionId ?? session.sessionId],
      ["Model", findModel(state.models, state.model)?.displayName ?? state.model],
      ["Effort", state.effort ?? "Default"],
      ["Permission mode", MODE_OPTIONS.find(option => option.value === (state.permissionMode ?? "default"))?.label ?? state.permissionMode],
      ["Output style", OUTPUT_STYLES.find(style => style.value === (state.outputStyle ?? "default"))?.label ?? state.outputStyle],
    ]) },
    { label: "Usage", rows: rows([
      ["Context window", usage && `${Math.round(usage.percentage)}% used (${usage.totalTokens.toLocaleString()} of ${usage.maxTokens.toLocaleString()} tokens)`],
      ["5-hour limit", plan("five_hour")],
      ["Weekly limit", plan("seven_day")],
    ]) },
    { label: "Account", rows: rows([
      ["Signed in as", state.account?.email ?? state.account?.displayName],
      ["Organization", state.account?.organization],
      ["Plan", state.account?.subscriptionType],
      ["MCP servers", mcp],
    ]) },
  ].filter(group => group.rows.length) }
}
