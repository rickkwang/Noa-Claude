// Persistent configuration for Personal Agent connectors: built-in Mac apps and external MCP servers.
import { existsSync, readFileSync } from "node:fs"
import { createHash, createHmac, randomBytes } from "node:crypto"
import { writeFileAtomic } from "./safeWrite"
import { acquireSettingsLock } from "../../src/utils/settings/settingsLock"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { ensurePersonalWorkspace, personalDir } from "./personal"

// "allow" runs without asking, "ask" asks every time, "off" hides the tools.
export type ConnectorAccess = "allow" | "ask" | "off"
// The agent's own tools: saved "allow" or "deny"; anything unsaved asks.
export type ToolAccess = "allow" | "deny"
// Write actions the user chose "Always allow" for on an approval card; changing write access clears them.
type Saved = { allowedActions: string[] }

export interface MacConnectorConfig {
  calendar: { read: ConnectorAccess; write: ConnectorAccess } & Saved
  reminders: { read: ConnectorAccess; write: ConnectorAccess } & Saved
  notes: { read: ConnectorAccess; write: ConnectorAccess } & Saved
  mail: { read: ConnectorAccess; draft: ConnectorAccess } & Saved
  messages: { read: ConnectorAccess; send: "ask" | "off" } & Saved
  contacts: { read: ConnectorAccess } & Saved
  obsidian: { read: ConnectorAccess; write: ConnectorAccess; vaultPath: string } & Saved
}

export interface PersonalMcpServerConfig {
  type?: "http" | "sse" | "stdio"
  url?: string
  headers?: Record<string, string>
  command?: string
  args?: string[]
  env?: Record<string, string>
}

export interface PersonalMcpServerSummary {
  name: string
  type: "http" | "sse" | "stdio"
  host?: string
}

export type WebReadAccess = "allow" | "ask" | "deny"

export interface PersonalConnectorsState {
  platform: string
  mac: MacConnectorConfig
  mcpServers: PersonalMcpServerSummary[]
  mcpRevision: string
  browserSites: string[]
  interactSites: string[]
  webRead: WebReadAccess
  networkHosts: string[]
  scheduleActions: string[]
  toolAccess: Record<string, ToolAccess>
}

const DEFAULT_MAC_CONNECTORS: MacConnectorConfig = {
  calendar: { read: "allow", write: "ask", allowedActions: [] },
  reminders: { read: "allow", write: "ask", allowedActions: [] },
  notes: { read: "allow", write: "ask", allowedActions: [] },
  mail: { read: "off", draft: "ask", allowedActions: [] },
  messages: { read: "off", send: "off", allowedActions: [] },
  contacts: { read: "off", allowedActions: [] },
  obsidian: { read: "off", write: "ask", vaultPath: "", allowedActions: [] },
}

const MCP_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/

export function connectorsConfigPath(): string {
  return join(personalDir(), "connectors.json")
}

function personalMcpFilePath(): string {
  return join(personalDir(), "mcp.json")
}

export function expandHomePath(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (trimmed === "~") return homedir()
  if (trimmed.startsWith("~/")) return resolve(homedir(), trimmed.slice(2))
  return resolve(trimmed)
}

// Earlier configs stored booleans: an enabled read ran freely, and any write asks, since writes were once off by default.
function asAccess(value: unknown, fallback: ConnectorAccess, legacyOn: ConnectorAccess, legacyOff: ConnectorAccess = "off"): ConnectorAccess {
  if (value === "allow" || value === "ask" || value === "off") return value
  if (typeof value === "boolean") return value ? legacyOn : legacyOff
  return fallback
}

function asActions(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && !!item))] : []
}

function normalizeMacConfig(raw: unknown): MacConnectorConfig {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const sub = (key: string) => {
    const val = obj[key]
    return val && typeof val === "object" && !Array.isArray(val) ? val as Record<string, unknown> : {}
  }
  const calendar = sub("calendar")
  const reminders = sub("reminders")
  const notes = sub("notes")
  const mail = sub("mail")
  const messages = sub("messages")
  const contacts = sub("contacts")
  const obsidian = sub("obsidian")
  const pair = (sub: Record<string, unknown>, key: "calendar" | "reminders" | "notes") => ({
    read: asAccess(sub.read, DEFAULT_MAC_CONNECTORS[key].read, "allow"),
    write: asAccess(sub.write, DEFAULT_MAC_CONNECTORS[key].write, "ask", "ask"),
    allowedActions: asActions(sub.allowedActions),
  })
  return {
    calendar: pair(calendar, "calendar"),
    reminders: pair(reminders, "reminders"),
    notes: pair(notes, "notes"),
    mail: {
      read: asAccess(mail.read, DEFAULT_MAC_CONNECTORS.mail.read, "allow"),
      draft: asAccess(mail.draft, DEFAULT_MAC_CONNECTORS.mail.draft, "ask", "ask"),
      allowedActions: asActions(mail.allowedActions),
    },
    messages: {
      read: asAccess(messages.read, DEFAULT_MAC_CONNECTORS.messages.read, "allow"),
      // Sending is never allowed outright: "Always allow" on a card covers only that recipient.
      send: asAccess(messages.send, DEFAULT_MAC_CONNECTORS.messages.send, "ask", "off") === "off" ? "off" : "ask",
      allowedActions: asActions(messages.allowedActions),
    },
    contacts: {
      read: asAccess(contacts.read, DEFAULT_MAC_CONNECTORS.contacts.read, "allow"),
      allowedActions: asActions(contacts.allowedActions),
    },
    obsidian: {
      read: asAccess(obsidian.read, DEFAULT_MAC_CONNECTORS.obsidian.read, "allow"),
      write: asAccess(obsidian.write, DEFAULT_MAC_CONNECTORS.obsidian.write, "ask", "ask"),
      vaultPath: typeof obsidian.vaultPath === "string" ? obsidian.vaultPath.trim() : "",
      allowedActions: asActions(obsidian.allowedActions),
    },
  }
}

function readConnectorsFileStrict(): Record<string, unknown> {
  const file = connectorsConfigPath()
  if (!existsSync(file)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"))
  } catch (error) {
    throw new Error(`Refusing to overwrite malformed connectors.json: ${(error as Error).message}`)
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Refusing to overwrite malformed connectors.json: root must be a JSON object.")
  }
  return parsed as Record<string, unknown>
}

function readConnectorsFile(): Record<string, unknown> {
  try {
    return readConnectorsFileStrict()
  } catch {
    return {}
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  ensurePersonalWorkspace()
  writeFileAtomic(file, JSON.stringify(data, null, 2) + "\n", 0o600)
}

function withConnectorsLock<T>(file: string, operation: () => T): T {
  ensurePersonalWorkspace()
  const release = acquireSettingsLock(file)
  try { return operation() } finally { release() }
}

function updateConnectorsFile(mutate: (current: Record<string, unknown>) => Record<string, unknown> | undefined): void {
  const file = connectorsConfigPath()
  withConnectorsLock(file, () => {
    const next = mutate(readConnectorsFileStrict())
    if (next !== undefined) writeJsonAtomic(file, next)
  })
}

export function readMacConnectors(): MacConnectorConfig {
  try {
    const parsed = readConnectorsFileStrict()
    return normalizeMacConfig(parsed.mac ?? parsed)
  } catch {
    // The defaults would turn on reads the user may have turned off, so an unreadable config asks for everything.
    const config = normalizeMacConfig({})
    for (const entry of Object.values(config)) if (entry.read === "allow") entry.read = "ask"
    return config
  }
}

export function canReadMacInBackground(connector: keyof MacConnectorConfig): boolean {
  return readMacConnectors()[connector].read === "allow"
}

export function writeMacConnectors(next: MacConnectorConfig): MacConnectorConfig {
  const normalized = normalizeMacConfig(next)
  updateConnectorsFile((current) => ({ ...current, mac: normalized }))
  return normalized
}

// Origins the user chose "Always allow" for, so the Personal browser opens them without asking.
// `interactSites` is a separate grant to follow links and type there, since `allowedSites` was approved for reading only.
type SiteList = "allowedSites" | "interactSites"
function browserSitesFrom(parsed: Record<string, unknown>, list: SiteList = "allowedSites"): string[] {
  const saved = (parsed.browser as Partial<Record<SiteList, unknown>> | undefined)?.[list]
  const sites = Array.isArray(saved) ? saved : []
  return [...new Set(sites.filter((site): site is string => typeof site === "string" && !!site))].sort()
}
export function readBrowserSites(): string[] {
  return browserSitesFrom(readConnectorsFile())
}
export function readInteractSites(): string[] {
  return browserSitesFrom(readConnectorsFile(), "interactSites")
}
function withBrowserSites(parsed: Record<string, unknown>, list: SiteList, sites: string[]): Record<string, unknown> {
  return { ...parsed, browser: { ...(parsed.browser as object | undefined), [list]: [...new Set(sites)].sort() } }
}

// Whether the agent reads public web pages without asking. Unset means allow; an unreadable config or value asks.
export function readWebAccess(): WebReadAccess {
  try {
    const web = readConnectorsFileStrict().web as { read?: unknown } | undefined
    if (web === undefined) return "allow"
    return web?.read === "allow" || web?.read === "deny" ? web.read : "ask"
  } catch {
    return "ask"
  }
}

// Saves an approval card's "Always allow": a read covers the whole connector, a write only that action.
export function rememberMacApproval(connector: keyof MacConnectorConfig, kind: "read" | "write", action: string): void {
  updateConnectorsFile((parsed) => {
    const mac = normalizeMacConfig(parsed.mac ?? parsed)
    const entry = mac[connector] as Record<string, unknown> & Saved
    if (kind === "read") entry.read = "allow"
    else entry.allowedActions = [...new Set([...entry.allowedActions, action])]
    return { ...parsed, mac }
  })
}

// Scheduled-task tools the user chose "Always allow" for, so the agent creates, changes or deletes tasks without asking.
const SCHEDULE_ACTIONS = ["create_scheduled_task", "update_scheduled_task", "delete_scheduled_task"]
function scheduleActionsFrom(parsed: Record<string, unknown>): string[] {
  const schedule = parsed.schedule as { allowedActions?: unknown } | undefined
  const actions = Array.isArray(schedule?.allowedActions) ? schedule.allowedActions : []
  return SCHEDULE_ACTIONS.filter((action) => actions.includes(action))
}
export function readScheduleActions(): string[] {
  return scheduleActionsFrom(readConnectorsFile())
}

export function allowScheduleAction(action: string): void {
  updateConnectorsFile((parsed) => ({
    ...parsed,
    schedule: { allowedActions: [...new Set([...scheduleActionsFrom(parsed), action])] },
  }))
}

// The agent's own tools (commands, files) in Personal chats, grouped into the actions an "Always allow" covers.
const TOOL_ACTIONS: Record<string, [action: string, title: string]> = {
  Bash: ["commands", "Run a command?"],
  Edit: ["files", "Change a file?"],
  Write: ["files", "Change a file?"],
  Read: ["reading", "Read a file?"],
  Glob: ["reading", "Read a file?"],
  Grep: ["reading", "Read a file?"],
  // A sandboxed command asks for each new host it connects to.
  SandboxNetworkAccess: ["network", "Let a command connect to the internet?"],
}
export function personalToolAction(tool: string): { action: string; title: string } {
  const [action, title] = TOOL_ACTIONS[tool] ?? [tool, `Use ${tool}?`]
  return { action, title }
}

function toolAccessFrom(parsed: Record<string, unknown>): Record<string, ToolAccess> {
  const access = (parsed.tools as { access?: unknown } | undefined)?.access
  if (!access || typeof access !== "object" || Array.isArray(access)) return {}
  return Object.fromEntries(Object.entries(access).filter((entry): entry is [string, ToolAccess] => entry[1] === "allow" || entry[1] === "deny"))
}
export function readToolAccess(): Record<string, ToolAccess> {
  return toolAccessFrom(readConnectorsFile())
}

export function setToolAccess(action: string, access: ToolAccess | "ask"): void {
  updateConnectorsFile((parsed) => {
    const { [action]: _, ...rest } = toolAccessFrom(parsed)
    return { ...parsed, tools: { access: access === "ask" ? rest : { ...rest, [action]: access } } }
  })
}

export function allowBrowserSite(origin: string): void {
  updateConnectorsFile((parsed) => withBrowserSites(parsed, "allowedSites", [...browserSitesFrom(parsed), origin]))
}

export function allowInteractSite(origin: string): void {
  updateConnectorsFile((parsed) => withBrowserSites(parsed, "interactSites", [...browserSitesFrom(parsed, "interactSites"), origin]))
}

// Hosts the user chose "Always allow" for on a command's network card.
function networkHostsFrom(parsed: Record<string, unknown>): string[] {
  return asActions((parsed.network as { allowedHosts?: unknown } | undefined)?.allowedHosts).sort()
}
export function readNetworkHosts(): string[] {
  return networkHostsFrom(readConnectorsFile())
}
export function allowNetworkHost(host: string): void {
  updateConnectorsFile((parsed) => ({ ...parsed, network: { allowedHosts: [...new Set([...networkHostsFrom(parsed), host])] } }))
}

function readPersonalMcpText(): string {
  try { return readFileSync(personalMcpFilePath(), "utf8") }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""
    throw error
  }
}

// Bind a runtime snapshot to the saved config without exposing config or a reusable digest.
const mcpRevisionKey = randomBytes(32)
export function personalMcpRevision(text: string): string {
  return personalMcpRevisionForDigest(createHash("sha256").update(text).digest("hex"))
}

export function personalMcpRevisionForDigest(digest: string): string {
  return createHmac("sha256", mcpRevisionKey).update(digest).digest("hex")
}

function readPersonalMcpMapStrict(text = readPersonalMcpText()): Record<string, PersonalMcpServerConfig> {
  if (!text && !existsSync(personalMcpFilePath())) return {}
  let parsed: { mcpServers?: unknown }
  try {
    parsed = JSON.parse(text) as { mcpServers?: unknown }
  } catch (error) {
    throw new Error(`Refusing to overwrite malformed mcp.json: ${(error as Error).message}`)
  }
  const servers = parsed?.mcpServers
  if (servers === undefined) return {}
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    throw new Error("Refusing to overwrite malformed mcp.json: mcpServers must be a JSON object.")
  }
  const out: Record<string, PersonalMcpServerConfig> = {}
  for (const [name, entry] of Object.entries(servers)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue
    out[name] = entry as PersonalMcpServerConfig
  }
  return out
}

export function readPersonalMcpMap(): Record<string, PersonalMcpServerConfig> {
  try {
    return readPersonalMcpMapStrict()
  } catch {
    return {}
  }
}

function writePersonalMcpMap(servers: Record<string, PersonalMcpServerConfig>): void {
  writeJsonAtomic(personalMcpFilePath(), { mcpServers: servers })
}

function sanitizeStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim()
    if (!key || typeof v !== "string") continue
    out[key] = v
  }
  return Object.keys(out).length ? out : undefined
}

function summarizeMcpServer(name: string, config: PersonalMcpServerConfig): PersonalMcpServerSummary {
  const inferredType: "http" | "sse" | "stdio" =
    config.type === "sse" ? "sse"
      : config.type === "http" || (config.url && !config.command) ? "http"
      : "stdio"
  const host = config.url ? URL.parse(config.url)?.host : undefined
  return { name, type: inferredType, ...(host && { host }) }
}

export function getPersonalConnectorsState(): PersonalConnectorsState {
  const mac = readMacConnectors()
  let text = ""
  let map: Record<string, PersonalMcpServerConfig> = {}
  try {
    text = readPersonalMcpText()
    map = readPersonalMcpMapStrict(text)
  } catch { /* An invalid config is not usable by the runtime. */ }
  const mcpServers = Object.entries(map)
    .map(([name, config]) => summarizeMcpServer(name, config))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    platform: process.platform,
    mac,
    mcpServers,
    mcpRevision: personalMcpRevision(text),
    browserSites: readBrowserSites(),
    interactSites: readInteractSites(),
    webRead: readWebAccess(),
    networkHosts: readNetworkHosts(),
    scheduleActions: readScheduleActions(),
    toolAccess: readToolAccess(),
  }
}

export function personalConnectorsAction(raw: unknown): { status: number; body: unknown } {
  try {
    return runPersonalConnectorsAction(raw)
  } catch (error) {
    return { status: 500, body: { error: (error as Error).message } }
  }
}

function runPersonalConnectorsAction(raw: unknown): { status: number; body: unknown } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { status: 400, body: { error: "Invalid request body." } }
  }
  const body = raw as Record<string, unknown>
  const action = body.action

  if (action === "set-mac") {
    const connector = body.connector
    const patch = body.patch
    if (typeof connector !== "string" || !patch || typeof patch !== "object" || Array.isArray(patch)) {
      return { status: 400, body: { error: "Expected connector and patch." } }
    }
    let unknown = false
    updateConnectorsFile((parsed) => {
      const current = normalizeMacConfig(parsed.mac ?? parsed)
      const p = patch as Record<string, unknown>
      if (!Object.hasOwn(current, connector)) {
        unknown = true
        return undefined
      }
      const entry = current[connector as keyof MacConnectorConfig] as Record<string, unknown> & Saved
      const writeKey = connector === "mail" ? "draft" : connector === "messages" ? "send" : connector === "contacts" ? undefined : "write"
      for (const key of writeKey ? ["read", writeKey] : ["read"]) {
        if (p[key] === undefined) continue
        const next = asAccess(p[key], entry[key] as ConnectorAccess, key === "read" ? "allow" : "ask")
        if (writeKey && key === writeKey && next !== entry[key]) entry.allowedActions = []
        entry[key] = next
      }
      if (connector === "obsidian" && typeof p.vaultPath === "string") entry.vaultPath = p.vaultPath.trim()
      return { ...parsed, mac: normalizeMacConfig(current) }
    })
    if (unknown) return { status: 400, body: { error: `Unknown connector: ${connector}` } }
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "upsert-mcp") {
    const name = typeof body.name === "string" ? body.name.trim() : ""
    if (!MCP_NAME_RE.test(name)) {
      return { status: 400, body: { error: "Server name must be 1–64 characters (letters, numbers, ., _, -)." } }
    }
    const cfg = body.config && typeof body.config === "object" && !Array.isArray(body.config)
      ? body.config as Record<string, unknown>
      : null
    if (!cfg) return { status: 400, body: { error: "Missing server config." } }
    const type = cfg.type === "sse" ? "sse" : cfg.type === "stdio" ? "stdio" : "http"
    let entry: PersonalMcpServerConfig
    if (type === "http" || type === "sse") {
      const rawUrl = typeof cfg.url === "string" ? cfg.url.trim() : ""
      let parsedUrl: URL
      try { parsedUrl = new URL(rawUrl) } catch { return { status: 400, body: { error: "Enter a valid http:// or https:// URL." } } }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        return { status: 400, body: { error: "Only http:// and https:// URLs are supported." } }
      }
      const headers = sanitizeStringRecord(cfg.headers)
      entry = { type, url: parsedUrl.toString(), ...(headers ? { headers } : {}) }
    } else {
      const command = typeof cfg.command === "string" ? cfg.command.trim() : ""
      if (!command) return { status: 400, body: { error: "Command is required for a local stdio server." } }
      const args = Array.isArray(cfg.args)
        ? cfg.args.filter((item): item is string => typeof item === "string" && item.length > 0)
        : []
      const env = sanitizeStringRecord(cfg.env)
      entry = { type: "stdio", command, ...(args.length ? { args } : {}), ...(env ? { env } : {}) }
    }
    withConnectorsLock(personalMcpFilePath(), () => {
      const map = readPersonalMcpMapStrict()
      map[name] = entry
      writePersonalMcpMap(map)
    })
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "remove-site" || action === "remove-interact-site") {
    const list = action === "remove-site" ? "allowedSites" : "interactSites"
    updateConnectorsFile((parsed) => withBrowserSites(parsed, list, browserSitesFrom(parsed, list).filter((item) => item !== body.site)))
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "remove-network-host") {
    updateConnectorsFile((parsed) => ({ ...parsed, network: { allowedHosts: networkHostsFrom(parsed).filter((item) => item !== body.site) } }))
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "set-web-read") {
    if (!["allow", "ask", "deny"].includes(String(body.access))) return { status: 400, body: { error: "Expected web page access." } }
    updateConnectorsFile((parsed) => ({ ...parsed, web: { read: body.access } }))
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "remove-schedule-action") {
    updateConnectorsFile((parsed) => ({
      ...parsed,
      schedule: { allowedActions: scheduleActionsFrom(parsed).filter((item) => item !== body.name) },
    }))
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "set-tool-action") {
    const name = typeof body.name === "string" ? body.name : ""
    if (!name || !["allow", "ask", "deny"].includes(String(body.access))) return { status: 400, body: { error: "Expected an action name and access." } }
    setToolAccess(name, body.access as ToolAccess | "ask")
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "remove-mcp") {
    const name = typeof body.name === "string" ? body.name.trim() : ""
    if (!name) return { status: 400, body: { error: "Missing server name." } }
    withConnectorsLock(personalMcpFilePath(), () => {
      const map = readPersonalMcpMapStrict()
      delete map[name]
      writePersonalMcpMap(map)
    })
    return { status: 200, body: getPersonalConnectorsState() }
  }

  return { status: 400, body: { error: "Unknown connectors action." } }
}
