// Local HTTP and WebSocket bridge for the Noa CLI.
import { needsBriefingInput, partitionBriefings } from "../src/lib/briefings"
import { getClaudeConfigHomeDir } from "../../src/utils/envUtils"
import { timingSafeEqual } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import { promisify } from "node:util"
import { brotliDecompress } from "node:zlib"
import type { ServerWebSocket } from "bun"
import { SESSION_ID, countUserTurns, deleteSession, getHistoryContextUsage, historyPage, listSessions, loadHistory, renameSession, setSideChatClosed, sideChatsOf, sideChatUsed } from "./sessions"
import { addProject, isPathInListedProject, listProjects, removeProject } from "./projects"
import { isManagedWorktree, mediaResponse, projectWorktrees, workspaceRequest } from "./workspace"
import { avatarFile, avatarRequest } from "./avatar"
import { memoryRequest } from "./memory"
import { listPlugins, pluginAction } from "./plugins"
import { skillAction, skillsState } from "./skills"
import { statsSummary } from "./stats"
import { briefingScheduleIds, initSchedule, listSchedules, markPersonalSchedulesSeen, scheduleAction } from "./schedule"
import { closeSideChat, createSideChat, moveSideChatOut } from "./sideChats"
import type { ImageBlock } from "../src/agent/protocol"
import { attachAgent, agentMessage, canRelease, detachAgent, externalHolder, listAgentRuns, releaseSessionRuns, sendToSession, SPAWN_PERMISSION_MODES, stopSideChat, type SocketData } from "./agents"
import { coordinatorSession, ensureCoordinator, initCoordinator, messageCoordinator, reminders, resolutions, setThreadReminder, setThreadResolved } from "./coordinator"
import { attachTerminal, detachTerminal, TERMINAL_ID, terminalMessage, terminalSize, type TerminalSocketData } from "./terminal"
import { attachHostBridge, detachHostBridge, hostBridgeMessage, type HostBridgeSocketData } from "./hostBridge"
import { initPersonalBrowser } from "./personalBrowser"
import { initPersonalCoding } from "./personalCoding"
import { getPersonalConnectorsState, personalConnectorsAction } from "./personalConnectors"
import { initPersonalMac } from "./personalMac"
import { initPersonalAgent, flushPersonalUpdates } from "./personalAgent"
import { initPersonalFeeds } from "./personalFeeds"
import { isPersonalCwd, listPersonalActivity, listPersonalUpdates, markPersonalUpdatesSeen, personalBriefingAnswers, personalBriefingIsResolved, dispatchPendingPersonalBriefingChoices, personalBriefingSourceExists, personalDir, personalQuietHoursState, personalBriefingView, savePersonalBriefingAnswer, setPersonalQuietHours, updatePersonalBriefingView, type PersonalUpdate } from "./personal"

const REPO_ROOT = resolve(import.meta.dir, "../..")
initCoordinator(REPO_ROOT)
initPersonalBrowser()
initPersonalMac()
initPersonalCoding(REPO_ROOT)
initPersonalAgent()
initPersonalFeeds()
const DIST_DIR = resolve(import.meta.dir, "../dist")
const PORT = Number(process.env.NOA_GUI_PORT ?? 8787)

function resolveCwd(raw: string | null): string | null {
  if (!raw) return process.env.NOA_GUI_DEFAULT_CWD || REPO_ROOT
  const dir = resolve(raw)
  return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

const unpack = promisify(brotliDecompress)
async function serveStatic(pathname: string, req: Request): Promise<Response> {
  if (!existsSync(DIST_DIR)) {
    return new Response("GUI not built. Run `bun run dev` in gui/ or `bun run build`.", { status: 404 })
  }
  const path = resolve(DIST_DIR, pathname === "/" ? "index.html" : `.${pathname}`)
  // Reject paths that escape the dist directory.
  if (!path.startsWith(DIST_DIR + sep)) return new Response("Not found", { status: 404 })
  const headers = new Headers()
  // Vite fingerprints these URLs. Keep the entry HTML fresh across app updates.
  if (/^\/assets\/[^/]+-[\w-]{8}\.(js|css|woff2)$/.test(pathname)) {
    headers.set("Cache-Control", "private, max-age=31536000, immutable")
  }
  const file = Bun.file(path)
  if (statSync(path, { throwIfNoEntry: false })?.isFile()) return new Response(file, { headers })
  if (/\.(js|css)$/.test(path) && statSync(`${path}.br`, { throwIfNoEntry: false })?.isFile()) {
    const packed = Bun.file(`${path}.br`)
    headers.set("Content-Type", file.type)
    headers.set("Vary", "Accept-Encoding")
    if (req.headers.get("accept-encoding")?.split(",").some(value => value.trim() === "br")) {
      headers.set("Content-Encoding", "br")
      return new Response(packed, { headers })
    }
    // Plain HTTP clients may not advertise Brotli, unlike the desktop renderer.
    return new Response(await unpack(await packed.bytes()), { headers })
  }
  return new Response("Not found", { status: 404 })
}

// The desktop shell writes the token on stdin: any process of this user can read another's environment.
// It is kept on globalThis so a --hot reload, which reruns this module, still has it.
const TOKEN: string | undefined = process.env.NOA_GUI_TOKEN || ((globalThis as { noaGuiToken?: string }).noaGuiToken ??=
  process.env.NOA_GUI_TOKEN_STDIN === "1" ? readFileSync(0, "utf8").trim() || undefined : undefined)
const TOKEN_COOKIE = "noa_token"
// Without a token any local process can add a project and then read it, so running open is an explicit opt-in.
if (!TOKEN && process.env.NOA_GUI_INSECURE !== "1") {
  console.error("NOA_GUI_TOKEN is not set. Set it, or set NOA_GUI_INSECURE=1 to run the bridge without authentication.")
  process.exit(1)
}

// A forced desktop exit skips will-quit. Use the normal shutdown path for agents and PTYs.
const ownerPid = Number(process.env.NOA_GUI_OWNER_PID)
const lifecycle = globalThis as { noaOwnerTimer?: ReturnType<typeof setInterval> }
if (Number.isSafeInteger(ownerPid) && ownerPid > 1 && !lifecycle.noaOwnerTimer) {
  const checkOwner = () => {
    try { process.kill(ownerPid, 0) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") process.kill(process.pid, "SIGTERM")
    }
  }
  checkOwner()
  lifecycle.noaOwnerTimer = setInterval(checkOwner, 250)
  lifecycle.noaOwnerTimer.unref()
}
initSchedule(REPO_ROOT, schedulableFolder)

// The desktop shell hands the page a cookie and itself a bearer header; anything else on this machine is refused.
const TOKEN_BUF = TOKEN ? Buffer.from(TOKEN) : null
function tokenMatches(candidate: string | null | undefined): boolean {
  if (!TOKEN_BUF || typeof candidate !== "string") return false
  const a = Buffer.from(candidate)
  return a.length === TOKEN_BUF.length && timingSafeEqual(a, TOKEN_BUF)
}

function authorized(req: Request): boolean {
  if (!TOKEN) return true
  const bearer = req.headers.get("authorization")
  if (bearer?.startsWith("Bearer ") && tokenMatches(bearer.slice(7))) return true
  const url = new URL(req.url)
  if (url.pathname === "/ws/host-bridge" && tokenMatches(url.searchParams.get("token"))) return true
  const prefix = `${TOKEN_COOKIE}=`
  return (req.headers.get("cookie") ?? "").split(";").some((part) => {
    const trimmed = part.trim()
    return trimmed.startsWith(prefix) && tokenMatches(trimmed.slice(prefix.length))
  })
}

function schedulableFolder(cwd: string): boolean {
  return !!resolveCwd(cwd) && inListedProject(resolve(cwd))
}

function inListedProject(cwd: string): boolean {
  // The packaged app's home default is open even before any project is listed.
  return (!!process.env.NOA_GUI_DEFAULT_CWD && cwd === process.env.NOA_GUI_DEFAULT_CWD) || isManagedWorktree(cwd) || isPathInListedProject(REPO_ROOT, cwd)
}

// The signed-in Claude account's name, else the first word of the global git user.name. The account is
// read on every request so signing in or out shows on the next reload; git is read once per bridge run.
let cachedGitName: string | null | undefined
function userName(): string | undefined {
  try {
    const config = JSON.parse(readFileSync(join(getClaudeConfigHomeDir(), ".config.json"), "utf8"))
    const account = config.oauthAccount?.displayName?.trim()
    if (account) return account
  } catch {
    // No config file yet, or one mid-write: fall back to git.
  }
  if (cachedGitName === undefined) {
    const result = Bun.spawnSync(["git", "config", "--global", "user.name"], { stdout: "pipe", stderr: "ignore" })
    cachedGitName = result.success ? result.stdout.toString().trim().split(/\s+/)[0] || null : null
  }
  return cachedGitName ?? undefined
}

type BridgeSocketData = SocketData | TerminalSocketData | HostBridgeSocketData
const isTerminal = (ws: ServerWebSocket<BridgeSocketData>): ws is ServerWebSocket<TerminalSocketData> => "kind" in ws.data && ws.data.kind === "terminal"
const isHostBridge = (ws: ServerWebSocket<BridgeSocketData>): ws is ServerWebSocket<HostBridgeSocketData> => "kind" in ws.data && ws.data.kind === "host-bridge"

type Handler = (ctx: { req: Request; url: URL; cwd: string; server: Bun.Server<BridgeSocketData> }) => Response | undefined | Promise<Response | undefined>

// Routes that act on a folder. Every method a route accepts is listed here, and the folder must belong to a listed project.
const cwdRoutes: Record<string, { methods: string[]; handler: Handler }> = {}

function workspaceRoute(path: string, methods: string[]) {
  cwdRoutes[path] = {
    methods,
    async handler({ req, url, cwd }) {
      try {
        return json(await workspaceRequest(url, cwd, req.method === "POST" ? await req.json() : undefined, req.signal))
      } catch (error) {
        return json({ error: (error as Error).message }, 400)
      }
    },
  }
}
for (const path of ["/api/files", "/api/changes", "/api/diff", "/api/editors", "/api/grep", "/api/commits", "/api/patch"]) workspaceRoute(path, ["GET"])
for (const path of ["/api/file", "/api/branches", "/api/worktree"]) workspaceRoute(path, ["GET", "POST"])
for (const path of ["/api/git-action", "/api/open-in"]) workspaceRoute(path, ["POST"])

cwdRoutes["/api/memory"] = { methods: ["GET", "POST", "DELETE"], handler: ({ req, cwd }) => memoryRequest(req, cwd) }

cwdRoutes["/api/media"] = {
  methods: ["GET", "HEAD"],
  async handler({ req, url, cwd }) {
    try { return await mediaResponse(cwd, url.searchParams.get("path") ?? "", req) }
    catch (error) { return json({ error: (error as Error).message }, 400) }
  },
}

cwdRoutes["/ws"] = {
  methods: ["GET"],
  handler({ req, url, cwd, server }) {
    const resume = url.searchParams.get("resume") ?? undefined
    if (resume && !SESSION_ID.test(resume)) return new Response("invalid session id", { status: 400 })
    const runtimeId = url.searchParams.get("runtime") ?? crypto.randomUUID()
    if (!SESSION_ID.test(runtimeId)) return new Response("invalid runtime id", { status: 400 })
    const modeParam = url.searchParams.get("mode") ?? undefined
    if (modeParam && !SPAWN_PERMISSION_MODES.has(modeParam)) return new Response("invalid permission mode", { status: 400 })
    const outputStyleParam = url.searchParams.get("outputStyle") ?? undefined
    if (outputStyleParam && !/^[A-Za-z][A-Za-z0-9 _-]{0,63}$/.test(outputStyleParam)) return new Response("invalid output style", { status: 400 })
    if (server.upgrade(req, { data: { cwd, resume, runtimeId, mode: modeParam, outputStyle: outputStyleParam } })) return undefined
    return new Response("Expected WebSocket upgrade", { status: 426 })
  },
}

cwdRoutes["/terminal"] = {
  methods: ["GET"],
  handler({ req, url, cwd, server }) {
    const id = url.searchParams.get("id") ?? ""
    if (!TERMINAL_ID.test(id)) return new Response("invalid terminal id", { status: 400 })
    const data: TerminalSocketData = { kind: "terminal", cwd, id, cols: terminalSize(url.searchParams.get("cols"), 80), rows: terminalSize(url.searchParams.get("rows"), 24) }
    // A shell is the strongest thing the bridge hands out, so it is never served without the token.
    // The socket still opens so the panel can say why instead of retrying.
    if (!TOKEN) data.refused = "The terminal is unavailable: this bridge runs without NOA_GUI_TOKEN."
    if (server.upgrade(req, { data })) return undefined
    return new Response("Expected WebSocket upgrade", { status: 426 })
  },
}

function dispatchBriefingChoices() {
  return dispatchPendingPersonalBriefingChoices(choice =>
    sendToSession({ cwd: personalDir(), sessionId: choice.sessionId, messageId: choice.messageId, modelWritten: true }, choice.choice, REPO_ROOT),
  )
}
void dispatchBriefingChoices()
setInterval(() => { void dispatchBriefingChoices() }, 5_000).unref?.()

// Actionable entries live independently of the history window and the unread marker.
function briefingsState(limit = 500, entries = listPersonalUpdates()) {
  const { lastSeenAt, read, shelved } = personalBriefingView()
  const waiting = new Set(listAgentRuns().flatMap(run => run.waiting && run.sessionId ? [run.sessionId] : []))
  const latest = new Map(entries.map((update) => [update.sessionId, update.id]))
  const answers = personalBriefingAnswers()
  const scheduleIds = briefingScheduleIds()
  const history: Array<PersonalUpdate & { resolved?: boolean; answer?: string }> = []
  const pending: typeof history = []
  for (const entry of entries) {
    const scheduleId = entry.scheduleId ?? scheduleIds.get(entry.sessionId)
    const update = scheduleId && !entry.scheduleId ? { ...entry, scheduleId } : entry
    const answer = answers[update.id]
    if (personalBriefingIsResolved(update, latest, waiting, answers)) {
      history.push({ ...update, resolved: true, ...(answer !== undefined && { answer }) })
    } else if (update.waiting) pending.push({ ...update, resolved: false })
    else if (update.choices?.length) pending.push(update)
    else history.push(update)
  }
  const visibleHistory = history.slice(-limit).map((update) => ({ ...update, read: update.at <= lastSeenAt || read.has(update.id), shelved: shelved.has(update.id) }))
  const updates = [...visibleHistory, ...pending.map((update) => ({ ...update, read: update.at <= lastSeenAt || read.has(update.id), shelved: false }))].sort((a, b) => a.at - b.at)
  const shown = partitionBriefings(updates)
  return { updates, lastSeenAt, unreadCount: [...shown.pending, ...shown.recent].filter((update) => !update.read && !update.resolved).length }
}

cwdRoutes["/api/sessions"] = {
  methods: ["GET"],
  async handler({ cwd }) {
    // A Personal session the user never wrote in is an unattended scheduled run, even after its task is deleted or
    // the run has aged out of the task's history.
    const personal = isPersonalCwd(cwd)
    // Sessions started in the project's worktrees are listed with it, tagged with the folder they run in.
    const worktrees = personal ? [] : await projectWorktrees(cwd)
    const coordinator = personal ? undefined : coordinatorSession(cwd)
    const remindAt = reminders(cwd)
    const sessions = [
      ...listSessions(cwd).map((session) =>
        session.id === coordinator
          ? { ...session, title: "Coordinator", coordinator: true }
          : personal && countUserTurns(cwd, session.id) === 0
            ? { ...session, scheduled: true }
            : session,
      ),
      ...worktrees.flatMap((path) => listSessions(path).map((session) => ({ ...session, cwd: path }))),
    ]
    const resolvedAt = resolutions(cwd, sessions)
    return json(sessions
      .map((session) => ({ ...session, ...(remindAt.has(session.id) && { remindAt: remindAt.get(session.id) }), ...(resolvedAt.has(session.id) && { resolvedAt: resolvedAt.get(session.id) }) }))
      .sort((a, b) => b.updatedAt - a.updatedAt))
  },
}

cwdRoutes["/api/session-history"] = {
  methods: ["GET"],
  async handler({ cwd, url }) {
    const id = url.searchParams.get("id") ?? ""
    if (!id) return json({ error: "Missing session id" }, 400)
    const cursor = url.searchParams.get("before")
    const before = cursor === null ? undefined : Number(cursor)
    if (cursor !== null && (!/^\d+$/.test(cursor) || !Number.isSafeInteger(before))) return json({ error: "Invalid history cursor" }, 400)
    const items = await loadHistory(cwd, id)
    if (!items) return json({ items: [], before: 0 })
    const contextUsage = getHistoryContextUsage(cwd, id)
    return json({ ...historyPage(items, before), ...(contextUsage ? { contextUsage } : {}) })
  },
}

const isImageBlock = (block: any): block is ImageBlock =>
  block?.type === "image" && block.source?.type === "base64" && typeof block.source.media_type === "string" && typeof block.source.data === "string"
const SIDE_CHAT_EFFORTS = new Set(["low", "medium", "high"])
cwdRoutes["/api/side-chats"] = {
  methods: ["POST"],
  async handler({ req, cwd }) {
    const body = await req.json().catch(() => null) as { parent?: unknown; id?: unknown; text?: unknown; images?: unknown; focusView?: unknown; closed?: unknown; keep?: unknown; detach?: unknown; effort?: unknown } | null
    try {
      if (typeof body?.parent === "string") return json(await createSideChat(cwd, body.parent, REPO_ROOT, {
        ...(typeof body.id === "string" && { id: body.id }),
        ...(typeof body.text === "string" && { text: body.text }),
        ...(Array.isArray(body.images) && { images: body.images.filter(isImageBlock) }),
        focusView: body.focusView === true,
        ...(typeof body.effort === "string" && SIDE_CHAT_EFFORTS.has(body.effort) && { effort: body.effort }),
      }))
      if (typeof body?.id === "string" && body.detach === true) {
        await moveSideChatOut(cwd, body.id)
        return json({ ok: true })
      }
      if (typeof body?.id !== "string" || typeof body.closed !== "boolean") return json({ error: "Expected parent, or id and closed" }, 400)
      if (body.closed) return json(await closeSideChat(cwd, body.id, body.keep === true))
      setSideChatClosed(cwd, body.id, false)
      return json({ deleted: false, unsent: [] })
    } catch (error) {
      return json({ error: (error as Error).message }, 409)
    }
  },
}

cwdRoutes["/api/coordinator"] = {
  methods: ["POST"],
  handler({ cwd }) {
    if (isManagedWorktree(cwd)) return json({ error: "Open the coordinator from the project, not from a worktree" }, 400)
    return json({ sessionId: ensureCoordinator(cwd) })
  },
}

cwdRoutes["/api/coordinator/reminder"] = {
  methods: ["POST"],
  async handler({ req, cwd }) {
    const body = await req.json().catch(() => null) as { sessionId?: unknown; at?: unknown } | null
    if (typeof body?.sessionId !== "string" || (body.at !== null && typeof body.at !== "number")) return json({ error: "Expected sessionId and at" }, 400)
    try {
      await setThreadReminder(cwd, body.sessionId, body.at ?? undefined)
    } catch (error) {
      return json({ error: (error as Error).message }, 400)
    }
    return json({ ok: true })
  },
}

cwdRoutes["/api/coordinator/resolve"] = {
  methods: ["POST"],
  async handler({ req, cwd }) {
    const body = await req.json().catch(() => null) as { sessionId?: unknown; resolved?: unknown } | null
    if (typeof body?.sessionId !== "string" || typeof body.resolved !== "boolean") return json({ error: "Expected sessionId and resolved" }, 400)
    try {
      await setThreadResolved(cwd, body.sessionId, body.resolved)
    } catch (error) {
      return json({ error: (error as Error).message }, 400)
    }
    return json({ ok: true })
  },
}

cwdRoutes["/api/coordinator/message"] = {
  methods: ["POST"],
  async handler({ req, cwd }) {
    if (isManagedWorktree(cwd)) return json({ error: "Message the coordinator from the project, not from a worktree" }, 400)
    const body = await req.json().catch(() => null) as { text?: unknown } | null
    const text = typeof body?.text === "string" ? body.text.trim() : ""
    if (!text || text.startsWith("/")) return json({ error: "Expected a message that does not start with a slash" }, 400)
    try {
      return json({ sessionId: await messageCoordinator(cwd, text) })
    } catch (error) {
      return json({ error: (error as Error).message }, 500)
    }
  },
}

cwdRoutes["/api/restart"] = {
  methods: ["POST"],
  async handler({ req, cwd }) {
    const body = await req.json().catch(() => null) as { runtimeId?: unknown; sessionId?: unknown } | null
    if (typeof body?.runtimeId !== "string" || !SESSION_ID.test(body.runtimeId) ||
        (body.sessionId !== undefined && (typeof body.sessionId !== "string" || !SESSION_ID.test(body.sessionId))))
      return json({ error: "Invalid task identifier" }, 400)
    if (!await releaseSessionRuns(cwd, body.sessionId as string | undefined, body.runtimeId))
      return json({ error: "Stop running tasks and clear queued messages before reconnecting." }, 409)
    return json({ ok: true })
  },
}

async function sessionRequest(req: Request, cwd: string, id: string): Promise<Response> {
  if (req.method === "PATCH") {
    try {
      const body = (await req.json()) as { title?: unknown }
      if (typeof body.title !== "string") return json({ error: "Missing task name" }, 400)
      renameSession(cwd, id, body.title)
      return json(listSessions(cwd))
    } catch (error) {
      return json({ error: (error as Error).message }, 400)
    }
  }
  if (req.method === "DELETE") {
    if (externalHolder(id)) return json({ error: "This task is open in another Noa process. Close it there before deleting it." }, 409)
    // Its side chats are only reachable from it, so they go with it, or become tasks of their own.
    const sideChats = sideChatsOf(cwd, id)
    if (sideChats.some((sideChat) => externalHolder(sideChat))) return json({ error: "One of its side chats is open in another Noa process. Close it there first." }, 409)
    // Checked before anything is stopped or moved, so that a refusal leaves all of them as they were.
    if (!canRelease(cwd, id)) return json({ error: "Stop the task before deleting it" }, 409)
    const kept = new URL(req.url).searchParams.get("sideChats") === "keep" ? sideChats.filter((sideChat) => sideChatUsed(cwd, sideChat)) : []
    if (kept.some((sideChat) => !canRelease(cwd, sideChat))) return json({ error: "Wait for its side chats to finish, or stop them, before deleting only this task" }, 409)
    const deleted = sideChats.filter((sideChat) => !kept.includes(sideChat))
    if (deleted.some((sideChat) => !canRelease(cwd, sideChat, true))) return json({ error: "Stop what its side chats run in the background before deleting this task" }, 409)
    try {
      for (const sideChat of deleted) {
        await stopSideChat(sideChat)
        if (!await releaseSessionRuns(cwd, sideChat)) return json({ error: "Stop its side chats before deleting this task" }, 409)
      }
      if (!await releaseSessionRuns(cwd, id)) return json({ error: "Stop the task before deleting it" }, 409)
      for (const sideChat of kept) await moveSideChatOut(cwd, sideChat, true)
    } catch (error) {
      return json({ error: (error as Error).message }, 409)
    }
    try {
      for (const session of [...deleted, id]) deleteSession(cwd, session)
      return json({ ok: true })
    } catch (error) {
      return json({ error: (error as Error).message }, 400)
    }
  }
  const items = await loadHistory(cwd, id)
  return items ? json(items) : json({ error: "session not found" }, 404)
}

async function projectsRequest(req: Request, url: URL): Promise<Response> {
  const defaultCwd = resolveCwd(null)!
  if (req.method === "GET") return json(listProjects(defaultCwd))
  if (req.method === "POST") {
    const body = (await req.json().catch(() => null)) as { path?: unknown; name?: unknown; sources?: unknown } | null
    let error: string | null = "Missing path."
    if (typeof body?.path === "string") {
      try {
        const sources = Array.isArray(body.sources)
          ? body.sources.filter((source): source is string => typeof source === "string")
          : undefined
        error = addProject(defaultCwd, body.path, typeof body.name === "string" ? body.name : undefined, sources)
      } catch (caught) {
        error = (caught as Error).message
      }
    }
    return error ? json({ error }, 400) : json(listProjects(defaultCwd))
  }
  const path = url.searchParams.get("path")
  if (!path) return json({ error: "Missing path." }, 400)
  removeProject(defaultCwd, path)
  return json(listProjects(defaultCwd))
}

async function revealProject(req: Request): Promise<Response> {
  const body = (await req.json().catch(() => null)) as { path?: unknown } | null
  const path = typeof body?.path === "string" ? body.path : null
  // Only listed projects may be opened, so this cannot launch arbitrary paths.
  if (!path || !listProjects(resolveCwd(null)!).some((p) => p.path === path))
    return json({ error: "Unknown project." }, 400)
  Bun.spawn(["open", path])
  return json({ ok: true })
}

Bun.serve<BridgeSocketData>({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(req, server) {
    const url = new URL(req.url)
    // Reject DNS-rebinding requests: the Host must be a loopback name.
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return json({ error: "Host not allowed" }, 403)
    const origin = req.headers.get("origin")
    if (origin && origin !== url.origin && !["http://localhost:5173", "http://127.0.0.1:5173"].includes(origin))
      return json({ error: "Origin not allowed" }, 403)
    if (!authorized(req)) return json({ error: "Unauthorized" }, 401)

    const route = cwdRoutes[url.pathname]
    if (route) {
      if (!route.methods.includes(req.method)) return json({ error: "Method not allowed" }, 405)
      const cwd = resolveCwd(url.searchParams.get("cwd"))
      if (!cwd) return url.pathname === "/ws" ? new Response("cwd is not a directory", { status: 400 }) : json({ error: "cwd is not a directory" }, 400)
      if (!inListedProject(cwd)) return json({ error: "Only listed projects are accessible" }, 403)
      return route.handler({ req, url, cwd, server })
    }

    if (url.pathname === "/api/avatar") return avatarRequest(req.method)
    if (url.pathname.startsWith("/api/avatar/")) return avatarFile(req, url.pathname.slice("/api/avatar/".length))
    if (url.pathname === "/api/projects") {
      if (!["GET", "POST", "DELETE"].includes(req.method)) return json({ error: "Method not allowed" }, 405)
      return projectsRequest(req, url)
    }
    if (url.pathname === "/api/projects/reveal") {
      if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
      return revealProject(req)
    }
    if (url.pathname === "/api/plugins") {
      if (req.method === "GET") {
        try {
          return json(await listPlugins(REPO_ROOT))
        } catch (e) {
          return json({ error: e instanceof Error ? e.message : String(e) }, 502)
        }
      }
      if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
      const result = await pluginAction(REPO_ROOT, await req.json().catch(() => null))
      return json(result.body, result.status)
    }
    if (url.pathname === "/api/skills") {
      if (req.method === "GET") return json(await skillsState())
      if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
      const result = await skillAction(await req.json().catch(() => null))
      return json(result.body, result.status)
    }
    if (url.pathname === "/api/schedule") {
      if (req.method === "GET") {
        try { return json(listSchedules()) } catch (error) { return json({ error: error instanceof Error ? error.message : String(error) }, 500) }
      }
      if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
      const result = await scheduleAction(await req.json().catch(() => null))
      return json(result.body, result.status)
    }
    if (url.pathname === "/api/personal/connectors") {
      if (req.method === "GET") return json(getPersonalConnectorsState())
      if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
      const result = personalConnectorsAction(await req.json().catch(() => null))
      return json(result.body, result.status)
    }
    if (url.pathname === "/api/personal/activity") return json(listPersonalActivity())
    if (url.pathname === "/api/personal/quiet-hours") {
      if (req.method === "GET") return json(personalQuietHoursState())
      if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
      const result = setPersonalQuietHours(await req.json().catch(() => null))
      if (result.status === 200 && "active" in result.body && !result.body.active) flushPersonalUpdates()
      return json(result.body, result.status)
    }
    if (url.pathname === "/api/personal/tray-status") {
      const updates = briefingsState(20)
      const runs = listAgentRuns()
      const waitingCount = runs.filter((run) => run.waiting && isPersonalCwd(run.cwd)).length
      let proactiveEnabled = false
      try {
        proactiveEnabled = listSchedules().some((task) => task.id === "personal-proactive-check-in" && task.enabled)
      } catch (error) {
        console.error(`Could not read schedules for tray status: ${String(error)}`)
      }
      const lastActivity = listPersonalActivity(1)[0] ?? null
      return json({
        personalCwd: personalDir(),
        unreadBriefings: updates.unreadCount,
        waitingCount,
        proactiveEnabled,
        quietHours: personalQuietHoursState(),
        lastActivity,
      })
    }
    if (url.pathname === "/api/personal/updates") {
      if (req.method === "GET") {
        const limit = Number(url.searchParams.get("limit")) || 500
        return json(briefingsState(Math.min(500, Math.max(1, limit))))
      }
      if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
      const body = await req.json().catch(() => null) as { action?: unknown; at?: unknown; id?: unknown; ids?: unknown; choice?: unknown } | null
      // A pick on an entry's choices goes to the chat that posted it, as the user's own message.
      if (body?.action === "answer") {
        const update = listPersonalUpdates().find((item) => item.id === body.id)
        if (!update?.choices || !personalBriefingSourceExists(update.sessionId) || typeof body.choice !== "string" || !update.choices.includes(body.choice)) return json({ error: "This choice is no longer available." }, 404)
        try {
          if (!savePersonalBriefingAnswer(update, body.choice)) return json({ error: "This was already answered." }, 409)
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : String(error) }, 500)
        }
        void dispatchBriefingChoices()
        return json(briefingsState())
      }
      if (body?.action === "read" || body?.action === "shelve" || body?.action === "shelve-read" || body?.action === "restore") {
        if (!Array.isArray(body.ids) || body.ids.length > 500 || body.ids.some((id) => typeof id !== "string")) {
          return json({ error: "Expected a list of briefing IDs." }, 400)
        }
        const entries = listPersonalUpdates()
        const wanted = new Set(body.ids)
        const ids = briefingsState(Infinity, entries).updates.flatMap((entry) => {
          if (!wanted.has(entry.id)) return []
          if (body.action === "read") return entry.read ? [] : [entry.id]
          if (body.action === "restore") return entry.shelved ? [entry.id] : []
          if (entry.shelved || needsBriefingInput(entry)) return []
          return body.action !== "shelve-read" || entry.read ? [entry.id] : []
        })
        updatePersonalBriefingView(body.action === "shelve-read" ? "shelve" : body.action, ids, entries)
        if (body.action === "read" && ids.length > 0) {
          const changed = new Set(ids)
          markPersonalSchedulesSeen(new Set(entries.filter((entry) => changed.has(entry.id)).map((entry) => entry.sessionId)))
        }
        return json({ ...briefingsState(500, entries), changedIds: ids })
      }
      if (body?.action !== "mark-seen") return json({ error: "Expected action: mark-seen" }, 400)
      markPersonalUpdatesSeen(typeof body.at === "number" && Number.isFinite(body.at) ? body.at : Date.now())
      markPersonalSchedulesSeen()
      return json(briefingsState())
    }
    if (url.pathname === "/ws/host-bridge") {
      if (server.upgrade(req, { data: { kind: "host-bridge" } as HostBridgeSocketData })) return undefined
      return new Response("Upgrade failed", { status: 400 })
    }
    if (url.pathname === "/api/runs") return json(listAgentRuns())
    if (url.pathname === "/api/stats") {
      if (req.method !== "GET") return json({ error: "Method not allowed" }, 405)
      try {
        return json(await statsSummary(url.searchParams.get("range")))
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 500)
      }
    }
    if (url.pathname === "/api/info") {
      const cwd = resolveCwd(url.searchParams.get("cwd"))
      return cwd ? json({ cwd, userName: userName() }) : json({ error: "cwd is not a directory" }, 400)
    }

    const historyMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/)
    if (historyMatch) {
      if (!["GET", "PATCH", "DELETE"].includes(req.method)) return json({ error: "Method not allowed" }, 405)
      const cwd = resolveCwd(url.searchParams.get("cwd"))
      if (!cwd) return json({ error: "cwd is not a directory" }, 400)
      if (!inListedProject(cwd)) return json({ error: "Only listed projects are accessible" }, 403)
      let id: string
      try { id = decodeURIComponent(historyMatch[1]!) } catch { return json({ error: "Invalid task id" }, 400) }
      return sessionRequest(req, cwd, id)
    }

    return serveStatic(url.pathname, req)
  },
  websocket: {
    maxPayloadLength: 32 * 1024 * 1024,
    // Past the default 16 MB of unsent data Bun drops messages silently, which lost part of a replayed chat with images.
    backpressureLimit: 1024 * 1024 * 1024,
    closeOnBackpressureLimit: true,
    open(ws) {
      if (isHostBridge(ws)) attachHostBridge(ws)
      else if (isTerminal(ws)) attachTerminal(ws)
      else attachAgent(ws as ServerWebSocket<SocketData>, REPO_ROOT)
    },
    message(ws, raw) {
      if (isHostBridge(ws)) hostBridgeMessage(ws, raw)
      else if (isTerminal(ws)) terminalMessage(ws, raw)
      else return agentMessage(ws as ServerWebSocket<SocketData>, raw)
    },
    close(ws) {
      if (isHostBridge(ws)) detachHostBridge(ws)
      else if (isTerminal(ws)) detachTerminal(ws)
      else detachAgent(ws as ServerWebSocket<SocketData>)
    },
  },
})

console.log(`Noa GUI bridge listening on http://localhost:${PORT}`)
// Load the transcript recovery and context window code while the user is choosing a session.
const transcriptModule = "../../src/utils/sessionStorage"
const contextModule = "../../src/utils/context"
void import(transcriptModule).catch(() => {})
void import(contextModule).catch(() => {})
