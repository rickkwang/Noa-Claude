// Persistent configuration for Personal Agent connectors: built-in Mac apps and external MCP servers.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { ensurePersonalWorkspace, personalDir } from "./personal"

export interface MacConnectorConfig {
  calendar: { read: boolean; write: boolean }
  reminders: { read: boolean; write: boolean }
  notes: { read: boolean; write: boolean }
  mail: { read: boolean; draft: boolean }
  obsidian: { read: boolean; write: boolean; vaultPath: string }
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
  url?: string
  headerKeys?: string[]
  command?: string
  args?: string[]
  envKeys?: string[]
}

export interface PersonalConnectorsState {
  platform: string
  mac: MacConnectorConfig
  mcpServers: PersonalMcpServerSummary[]
  browserSites: string[]
}

const DEFAULT_MAC_CONNECTORS: MacConnectorConfig = {
  calendar: { read: true, write: false },
  reminders: { read: true, write: false },
  notes: { read: true, write: false },
  mail: { read: false, draft: false },
  obsidian: { read: false, write: false, vaultPath: "" },
}

const MCP_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/

export function connectorsConfigPath(): string {
  return join(personalDir(), "connectors.json")
}

export function personalMcpFilePath(): string {
  return join(personalDir(), "mcp.json")
}

export function expandHomePath(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (trimmed === "~") return homedir()
  if (trimmed.startsWith("~/")) return resolve(homedir(), trimmed.slice(2))
  return resolve(trimmed)
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback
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
  const obsidian = sub("obsidian")
  return {
    calendar: {
      read: asBool(calendar.read, DEFAULT_MAC_CONNECTORS.calendar.read),
      write: asBool(calendar.write, DEFAULT_MAC_CONNECTORS.calendar.write),
    },
    reminders: {
      read: asBool(reminders.read, DEFAULT_MAC_CONNECTORS.reminders.read),
      write: asBool(reminders.write, DEFAULT_MAC_CONNECTORS.reminders.write),
    },
    notes: {
      read: asBool(notes.read, DEFAULT_MAC_CONNECTORS.notes.read),
      write: asBool(notes.write, DEFAULT_MAC_CONNECTORS.notes.write),
    },
    mail: {
      read: asBool(mail.read, DEFAULT_MAC_CONNECTORS.mail.read),
      draft: asBool(mail.draft, DEFAULT_MAC_CONNECTORS.mail.draft),
    },
    obsidian: {
      read: asBool(obsidian.read, DEFAULT_MAC_CONNECTORS.obsidian.read),
      write: asBool(obsidian.write, DEFAULT_MAC_CONNECTORS.obsidian.write),
      vaultPath: typeof obsidian.vaultPath === "string" ? obsidian.vaultPath.trim() : "",
    },
  }
}

function readConnectorsFile(): Record<string, unknown> {
  const file = connectorsConfigPath()
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function writeConnectorsFile(patch: Record<string, unknown>): void {
  ensurePersonalWorkspace()
  writeFileSync(connectorsConfigPath(), JSON.stringify({ ...readConnectorsFile(), ...patch }, null, 2) + "\n")
}

export function readMacConnectors(): MacConnectorConfig {
  const parsed = readConnectorsFile()
  return normalizeMacConfig(parsed.mac ?? parsed)
}

export function writeMacConnectors(next: MacConnectorConfig): MacConnectorConfig {
  const normalized = normalizeMacConfig(next)
  writeConnectorsFile({ mac: normalized })
  return normalized
}

// Origins the user chose "Always allow" for, so the Personal browser opens them without asking.
export function readBrowserSites(): string[] {
  const browser = readConnectorsFile().browser as { allowedSites?: unknown } | undefined
  const sites = Array.isArray(browser?.allowedSites) ? browser.allowedSites : []
  return [...new Set(sites.filter((site): site is string => typeof site === "string" && !!site))].sort()
}

export function allowBrowserSite(origin: string): void {
  writeConnectorsFile({ browser: { allowedSites: [...new Set([...readBrowserSites(), origin])].sort() } })
}

export function readPersonalMcpMap(): Record<string, PersonalMcpServerConfig> {
  const file = personalMcpFilePath()
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: unknown }
    const servers = parsed?.mcpServers
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) return {}
    const out: Record<string, PersonalMcpServerConfig> = {}
    for (const [name, entry] of Object.entries(servers)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue
      out[name] = entry as PersonalMcpServerConfig
    }
    return out
  } catch {
    return {}
  }
}

function writePersonalMcpMap(servers: Record<string, PersonalMcpServerConfig>): void {
  ensurePersonalWorkspace()
  const file = personalMcpFilePath()
  writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2) + "\n")
  try { chmodSync(file, 0o600) } catch { /* Best-effort permission tightening. */ }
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
  return {
    name,
    type: inferredType,
    ...(config.url ? { url: config.url } : {}),
    ...(config.headers && Object.keys(config.headers).length ? { headerKeys: Object.keys(config.headers) } : {}),
    ...(config.command ? { command: config.command } : {}),
    ...(config.args?.length ? { args: config.args } : {}),
    ...(config.env && Object.keys(config.env).length ? { envKeys: Object.keys(config.env) } : {}),
  }
}

export function getPersonalConnectorsState(): PersonalConnectorsState {
  const mac = readMacConnectors()
  const map = readPersonalMcpMap()
  const mcpServers = Object.entries(map)
    .map(([name, config]) => summarizeMcpServer(name, config))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    platform: process.platform,
    mac,
    mcpServers,
    browserSites: readBrowserSites(),
  }
}

export function personalConnectorsAction(raw: unknown): { status: number; body: unknown } {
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
    const current = readMacConnectors()
    const p = patch as Record<string, unknown>
    if (connector === "calendar" || connector === "reminders" || connector === "notes") {
      current[connector] = {
        read: typeof p.read === "boolean" ? p.read : current[connector].read,
        write: typeof p.write === "boolean" ? p.write : current[connector].write,
      }
    } else if (connector === "mail") {
      current.mail = {
        read: typeof p.read === "boolean" ? p.read : current.mail.read,
        draft: typeof p.draft === "boolean" ? p.draft : current.mail.draft,
      }
    } else if (connector === "obsidian") {
      current.obsidian = {
        read: typeof p.read === "boolean" ? p.read : current.obsidian.read,
        write: typeof p.write === "boolean" ? p.write : current.obsidian.write,
        vaultPath: typeof p.vaultPath === "string" ? p.vaultPath.trim() : current.obsidian.vaultPath,
      }
    } else {
      return { status: 400, body: { error: `Unknown connector: ${connector}` } }
    }
    writeMacConnectors(current)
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
    const map = readPersonalMcpMap()
    map[name] = entry
    writePersonalMcpMap(map)
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "remove-site") {
    const site = typeof body.site === "string" ? body.site : ""
    writeConnectorsFile({ browser: { allowedSites: readBrowserSites().filter((item) => item !== site) } })
    return { status: 200, body: getPersonalConnectorsState() }
  }

  if (action === "remove-mcp") {
    const name = typeof body.name === "string" ? body.name.trim() : ""
    if (!name) return { status: 400, body: { error: "Missing server name." } }
    const map = readPersonalMcpMap()
    delete map[name]
    writePersonalMcpMap(map)
    return { status: 200, body: getPersonalConnectorsState() }
  }

  return { status: 400, body: { error: "Unknown connectors action." } }
}
