import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import type {
  AccountInfo,
  CliSettings,
  ContextUsage,
  ControlRequest,
  McpServerStatus,
  Envelope,
  AgentMessage,
  UserContent,
  ModelInfo,
  ProviderInfo,
  Outgoing,
  PermissionMode,
  SlashCommand,
} from "./protocol"
import { initialState, reducer, type Permission, type AgentState, type McpAction, type CommandCard } from "./reducer"
import { loadCachedHistory, readCachedContextUsage, readCachedHistory, writeCachedContextUsage, writeCachedHistory } from "./historyCache"
import { personalReceipts } from "../lib/personalReceipts"

interface AgentOptions {
  cwd?: string
  // Session to reopen; undefined starts a new session.
  resume?: string
  // Changing sessionKey opens a fresh socket even when cwd and resume are unchanged.
  sessionKey: number
  runtimeId: string
  // GUI default for new sessions; the CLI's own default applies when unset.
  defaultPermissionMode?: PermissionMode
  // GUI default output style for new sessions; "inherit" keeps the CLI's own setting.
  defaultOutputStyle?: string
  // False for a second view of another session in the same folder, so it does not overwrite the folder's model preview.
  persistPreview?: boolean
  // True while the session to reopen is not there yet; connects once it is.
  waiting?: boolean
}

// Requests whose responses carry data the UI needs; everything else is fire-and-forget.
type ResponseKind =
  | "initialize"
  | "auth_urls"
  | "auth_complete"
  | "context_usage"
  | "mcp_status"
  | "mcp_action"
  | "settings"
  | "startup_settings"
  | "effort"
  | "output_style"
  | "provider"
  | "personal_provider"
  | "commands"
  | "commands-quiet"
  | { model: string }
  | { mode: PermissionMode }

type ModelPreview = Pick<AgentState, "models" | "model" | "effort" | "permissionMode">
function readModelPreview(cwd?: string): ModelPreview {
  try {
    const value = JSON.parse(localStorage.getItem(`noa-agent.modelPreview:${cwd ?? ""}`) ?? "null")
    if (value && Array.isArray(value.models) && value.models.every((m: ModelInfo) => m && typeof m.value === "string" && typeof m.displayName === "string") && typeof value.model === "string" && (value.effort === undefined || typeof value.effort === "string")) return { models: value.models, model: value.model, effort: value.effort, permissionMode: ["default", "auto", "acceptEdits", "plan"].includes(value.permissionMode) ? value.permissionMode : undefined }
  } catch {}
  return { models: [] }
}

const INITIALIZE_TIMEOUT_MS = 20_000

export function useAgent({ cwd, resume, sessionKey, runtimeId, defaultPermissionMode, defaultOutputStyle, persistPreview = true, waiting = false }: AgentOptions) {
  const [state, dispatch] = useReducer(reducer, undefined, () => {
    const cached = resume ? readCachedHistory(cwd, resume) : undefined
    const cachedContext = resume ? cached?.contextUsage ?? readCachedContextUsage(cwd, resume) : undefined
    return {
      ...initialState,
      ...readModelPreview(cwd),
      ...(defaultPermissionMode ? { permissionMode: defaultPermissionMode } : {}),
      ...cached,
      ...(cachedContext ? { contextUsage: cachedContext } : {}),
      ...(cached?.turns?.length ? { hydratedFromCache: true } : {}),
    }
  })
  // Bumped when another process releases the task this view was following, to attach a CLI of its own.
  const [followEnded, setFollowEnded] = useState(0)
  const queuedSelection = useRef<{ model?: string; effort?: string | null; mode?: PermissionMode }>({})
  const readyRef = useRef(false)
  readyRef.current = state.connection === "ready"
  // The socket handler outlives renders, so it reads the command list from here.
  const commandsRef = useRef<SlashCommand[]>([])
  commandsRef.current = state.commands
  const initCommandsRef = useRef<string[]>([])
  const lastInitMcpKeyRef = useRef("")
  const reloadedForCommandsRef = useRef("")
  // Read when a socket opens, so a new chat starts with the default in force at that moment.
  const defaultOutputStyleRef = useRef(defaultOutputStyle)
  defaultOutputStyleRef.current = defaultOutputStyle
  const modelPreviewCwdRef = useRef(cwd)
  useEffect(() => {
    if (!persistPreview || modelPreviewCwdRef.current !== cwd || state.connection !== "ready" || !state.models.length || !state.model) return
    try {
      localStorage.setItem(`noa-agent.modelPreview:${cwd ?? ""}`, JSON.stringify({ models: state.models, model: state.model, effort: state.effort, permissionMode: state.permissionMode }))
    } catch {}
  }, [persistPreview, cwd, state.connection, state.models, state.model, state.effort, state.permissionMode])
  const sessionToken = `${sessionKey}\0${cwd ?? ""}\0${resume ?? ""}\0${runtimeId}\0${followEnded}`
  const [renderedToken, setRenderedToken] = useState(sessionToken)
  if (renderedToken !== sessionToken) {
    setRenderedToken(sessionToken)
    const cachedHistory = resume ? readCachedHistory(cwd, resume) : undefined
    dispatch({
      type: "reset",
      modelPreview: { ...readModelPreview(cwd), ...(defaultPermissionMode ? { permissionMode: defaultPermissionMode } : {}) },
      cachedHistory,
      cachedContextUsage: resume ? cachedHistory?.contextUsage ?? readCachedContextUsage(cwd, resume) : undefined,
    })
  }
  const syncedTokenRef = useRef(sessionToken)
  useEffect(() => {
    if (syncedTokenRef.current !== sessionToken) return
    if (resume && state.sessionId && state.sessionId !== resume) return
    const id = resume ?? state.sessionId
    if (!cwd || !id || !state.contextUsage) return
    writeCachedContextUsage(cwd, id, state.contextUsage)
  }, [sessionToken, cwd, resume, state.sessionId, state.contextUsage])
  useEffect(() => {
    // Skip writes until the reset effect below has aligned state to the current session.
    if (syncedTokenRef.current !== sessionToken) return
    // After /clear the CLI reports a new session id; its turns must not be cached under the resumed one.
    if (resume && state.sessionId && state.sessionId !== resume) return
    const id = resume ?? state.sessionId
    if (!cwd || !id || state.turns.length === 0) return
    writeCachedHistory(cwd, id, { turns: state.turns, historyBefore: state.historyBefore, tasks: state.tasks })
  }, [sessionToken, cwd, resume, state.sessionId, state.turns, state.historyBefore, state.tasks])
  const defaultModeRef = useRef(defaultPermissionMode)
  defaultModeRef.current = defaultPermissionMode
  const socketRef = useRef<WebSocket | null>(null)
  const modeRef = useRef<PermissionMode | undefined>(undefined)
  const pendingRef = useRef(new Map<string, ResponseKind>())
  const requestsRef = useRef(new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; cleanup?: () => void }>())
  const mcpTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mcpClearTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mcpActionRef = useRef<McpAction | undefined>(undefined)
  // Records how the MCP action ended; a success note fades after a few seconds, an error stays until the next action.
  const finishMcpAction = useCallback((error?: string) => {
    const started = mcpActionRef.current
    mcpActionRef.current = undefined
    if (!started) return dispatch({ type: "mcp-pending", pending: false })
    const action: McpAction = { ...started, done: true, error }
    dispatch({ type: "mcp-result", action })
    if (mcpClearTimerRef.current) clearTimeout(mcpClearTimerRef.current)
    if (!error) mcpClearTimerRef.current = setTimeout(() => { mcpClearTimerRef.current = undefined; dispatch({ type: "mcp-result-clear", action }) }, 4000)
  }, [])
  const contextTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const contextRefreshAfterRef = useRef<"summary" | "full" | undefined>(undefined)
  const authCompletedRef = useRef(false)
  const pendingSends = useRef(new Map<string, (accepted: boolean) => void>())

  const write = useCallback((message: Outgoing) => {
    const socket = socketRef.current
    if (socket?.readyState !== WebSocket.OPEN) return false
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }, [])

  const control = useCallback(
    (request: ControlRequest, expects?: ResponseKind) => {
      if (expects === "mcp_action" && [...pendingRef.current.values()].includes("mcp_action")) return false
      if (expects === "context_usage" && [...pendingRef.current.values()].includes("context_usage")) {
        if (request.subtype === "get_context_usage" && request.detail === "full") contextRefreshAfterRef.current = "full"
        return false
      }
      const requestId = crypto.randomUUID()
      if (expects) pendingRef.current.set(requestId, expects)
      const sent = write({ type: "control_request", request_id: requestId, request })
      if (!sent && expects) pendingRef.current.delete(requestId)
      if (expects === "mcp_action") {
        if (sent) mcpTimerRef.current = setTimeout(() => {
          pendingRef.current.delete(requestId)
          mcpTimerRef.current = undefined
          finishMcpAction("Timed out. Refresh server status before trying again.")
        }, 60000)
        else dispatch({ type: "error", text: "Noa is disconnected." })
      }
      if (expects === "context_usage") {
        dispatch(sent ? { type: "context-request" } : { type: "context-error", error: "Agent is disconnected" })
        if (sent) contextTimerRef.current = setTimeout(() => {
          pendingRef.current.delete(requestId)
          contextTimerRef.current = undefined
          contextRefreshAfterRef.current = undefined
          dispatch({ type: "context-error", error: "Context request timed out. Try again." })
        }, 20000)
      }
      return sent
    },
    [write, finishMcpAction],
  )

  // A timeout or an aborted signal also tells the CLI to cancel, so it stops working on the request.
  // With `expects`, the response is also applied to the state as a `control` call with that kind would be.
  const request = useCallback((request: ControlRequest, { timeoutMs = 60000, signal, expects }: { timeoutMs?: number; signal?: AbortSignal; expects?: ResponseKind } = {}): Promise<any> => new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID()
    const onAbort = () => cancel(new DOMException("Cancelled", "AbortError"))
    const cleanup = () => signal?.removeEventListener("abort", onAbort)
    const cancel = (error: Error) => {
      if (!requestsRef.current.has(requestId)) return
      clearTimeout(timer)
      cleanup()
      requestsRef.current.delete(requestId)
      pendingRef.current.delete(requestId)
      write({ type: "control_cancel_request", request_id: requestId })
      reject(error)
    }
    const timer = setTimeout(() => cancel(new Error("Request timed out. Reconnect before trying again.")), timeoutMs)
    requestsRef.current.set(requestId, {
      resolve: (value) => { cleanup(); resolve(value) },
      reject: (error) => { cleanup(); reject(error) },
      timer,
      cleanup,
    })
    if (expects) pendingRef.current.set(requestId, expects)
    if (signal?.aborted) { cancel(new DOMException("Cancelled", "AbortError")); return }
    signal?.addEventListener("abort", onAbort, { once: true })
    if (!write({ type: "control_request", request_id: requestId, request })) {
      clearTimeout(timer)
      cleanup()
      requestsRef.current.delete(requestId)
      pendingRef.current.delete(requestId)
      reject(new Error("Noa is disconnected."))
    }
  }), [write])

  useEffect(() => {
    modelPreviewCwdRef.current = cwd
    syncedTokenRef.current = sessionToken
    queuedSelection.current = {}
    pendingRef.current.clear()
    for (const pending of requestsRef.current.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error("Noa disconnected before the request completed."))
    }
    requestsRef.current.clear()
    contextRefreshAfterRef.current = undefined
    modeRef.current = undefined
    initCommandsRef.current = []
    lastInitMcpKeyRef.current = ""
    reloadedForCommandsRef.current = ""
    if (waiting) return

    let cancelledHydrate = false
    if (cwd && resume && !readCachedHistory(cwd, resume)) {
      void loadCachedHistory(cwd, resume).then((entry) => {
        if (!cancelledHydrate && entry?.turns.length && syncedTokenRef.current === sessionToken) {
          dispatch({ type: "hydrate-cache", cachedHistory: entry })
        }
      })
    }

    const params = new URLSearchParams()
    if (cwd) params.set("cwd", cwd)
    if (resume) params.set("resume", resume)
    params.set("runtime", runtimeId)
    // Start the CLI in the chosen mode so the first turn and a resumed session already run under it.
    if (defaultModeRef.current && defaultModeRef.current !== "bypassPermissions" && defaultModeRef.current !== "dontAsk") params.set("mode", defaultModeRef.current)
    if (defaultOutputStyleRef.current && defaultOutputStyleRef.current !== "inherit") params.set("outputStyle", defaultOutputStyleRef.current)
    const url = new URL(`/ws?${params}`, window.location.href)
    url.protocol = url.protocol.replace("http", "ws")

    const socket = new WebSocket(url)
    socketRef.current = socket
    // Under StrictMode the effect runs twice; events from a replaced socket are ignored.
    const isCurrent = () => socketRef.current === socket
    const failSends = () => {
      for (const finish of pendingSends.current.values()) finish(false)
    }
    let initializationTimer: ReturnType<typeof setTimeout> | undefined
    const clearInitializationTimer = () => {
      if (initializationTimer !== undefined) clearTimeout(initializationTimer)
      initializationTimer = undefined
    }

    socket.onopen = () => {
      if (!isCurrent()) return
      initializationTimer = setTimeout(() => {
        if (!isCurrent()) return
        dispatch({
          type: "error",
          text: "Startup timed out after 20 seconds.",
        })
        socket.close()
      }, INITIALIZE_TIMEOUT_MS)
      control({ subtype: "initialize" }, "initialize")
    }

    let deltaFrame: number | undefined
    let pendingDeltas: Extract<AgentMessage, { type: "stream_event" }>[] = []
    const flushDeltas = () => {
      if (deltaFrame !== undefined) cancelAnimationFrame(deltaFrame)
      deltaFrame = undefined
      if (pendingDeltas.length === 1) dispatch({ type: "agent", message: pendingDeltas[0]! })
      else if (pendingDeltas.length > 1) dispatch({ type: "agent-batch", messages: pendingDeltas })
      pendingDeltas = []
    }

    // Coalesce the server's initial `attached` journal replay into one animation frame so switching
    // back to a running session commits cached-preview replacement + all replayed turns/tools atomically.
    let replayFrame: number | undefined
    let replayTimer: ReturnType<typeof setTimeout> | undefined
    let replayQueue: Envelope[] | null = null

    const processEnvelope = (envelope: Envelope, batchDeltas: boolean) => {
      if (envelope.kind === "agent" && envelope.message.type === "stream_event" && envelope.message.event.type === "content_block_delta") {
        const message = envelope.message
        const previous = pendingDeltas[pendingDeltas.length - 1]
        const next = message.event
        const last = previous?.event
        if (previous?.parent_tool_use_id === message.parent_tool_use_id && last?.type === "content_block_delta" && next.type === "content_block_delta" && last.index === next.index && last.delta.type === next.delta.type) {
          if (last.delta.type === "text_delta" && next.delta.type === "text_delta") last.delta.text += next.delta.text
          else if (last.delta.type === "thinking_delta" && next.delta.type === "thinking_delta") last.delta.thinking += next.delta.thinking
          else if (last.delta.type === "input_json_delta" && next.delta.type === "input_json_delta") last.delta.partial_json += next.delta.partial_json
        } else pendingDeltas.push(message)
        if (batchDeltas) deltaFrame ??= requestAnimationFrame(flushDeltas)
        return
      }
      flushDeltas()
      switch (envelope.kind) {
        case "interrupt":
          dispatch({ type: "interrupt-requested" })
          break
        case "send-result":
          pendingSends.current.get(envelope.id)?.(envelope.accepted)
          break
        case "attached":
          if (envelope.mode) modeRef.current = envelope.mode
          break
        case "external":
          clearInitializationTimer()
          dispatch({ type: "external", pid: envelope.pid, status: envelope.status })
          break
        case "turn-diff":
          dispatch({ type: "turn-diff", diff: envelope.diff, updateOnly: envelope.updateOnly })
          break
        case "turn-diff-live":
          dispatch({ type: "turn-diff-live", diff: envelope.diff })
          break
        case "turn-diff-action":
          dispatch({
            type: "turn-diff-action",
            turnIndex: envelope.turnIndex,
            action: envelope.action,
            result: envelope.result,
          })
          break
        case "history":
          dispatch({ type: "history", items: envelope.items, before: envelope.before, prepend: envelope.prepend })
          break
        case "user":
          // A message this window sent starts a receipt; the transcript marks it landed once its bubble is in place.
          if (!envelope.synthetic) personalReceipts.markSent(envelope.id)
          dispatch({ type: "user-sent", id: envelope.id, content: envelope.content, sentAt: envelope.at, synthetic: envelope.synthetic })
          break
        case "queue":
          dispatch({ type: "queue", messages: envelope.messages, paused: envelope.paused })
          break
        case "agent": {
          const message = envelope.message
          if (message.type === "system" && (message.subtype === "init" || message.subtype === "status") && message.permissionMode) modeRef.current = message.permissionMode
          // Connectors that finish connecting after the handshake contribute their prompts to the
          // turn's init message; the names are checked against the menu once the turn ends.
          if (message.type === "system" && message.subtype === "init") initCommandsRef.current = (message as { slash_commands?: string[] }).slash_commands ?? []
          if (message.type === "control_response") {
            const pending = requestsRef.current.get(message.response.request_id)
            if (pending) {
              clearTimeout(pending.timer)
              requestsRef.current.delete(message.response.request_id)
              if (message.response.subtype === "error") pending.reject(new Error(message.response.error ?? "Request failed"))
              else pending.resolve(message.response.response)
            }
            const kind = pendingRef.current.get(message.response.request_id)
            if (kind) {
              pendingRef.current.delete(message.response.request_id)
              if (kind === "context_usage") { clearTimeout(contextTimerRef.current); contextTimerRef.current = undefined }
              if (kind === "startup_settings") clearInitializationTimer()
              if (kind === "mcp_action") {
                clearTimeout(mcpTimerRef.current)
                mcpTimerRef.current = undefined
                finishMcpAction(message.response.subtype === "error" ? message.response.error ?? "Agent rejected the request" : undefined)
                control({ subtype: "mcp_status" }, "mcp_status")
              }
              if (message.response.subtype === "error") {
                const error = message.response.error ?? "Agent rejected the request"
                if (kind === "context_usage") dispatch({ type: "context-error", error })
                else if (kind === "auth_urls" || kind === "auth_complete") dispatch({ type: "auth-error", error })
                else if (kind === "provider" || kind === "personal_provider") {
                  dispatch({ type: "provider-error", error })
                  if (kind === "personal_provider") dispatch({ type: "error", text: error })
                }
                // An MCP action's error shows on the server's row instead.
                else if (kind !== "mcp_action") dispatch({ type: "error", text: error })
                if (kind === "initialize" || kind === "startup_settings") socket.close()
              } else routeResponse(kind, message.response.response)
              if (kind === "context_usage" && contextRefreshAfterRef.current) {
                const detail = contextRefreshAfterRef.current
                contextRefreshAfterRef.current = undefined
                control({ subtype: "get_context_usage", detail }, "context_usage")
              }
            }
          }
          if (message.type === "control_request" && !["can_use_tool", "elicitation"].includes(message.request.subtype)) {
            socket.send(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: `Unsupported GUI request: ${message.request.subtype}` } }))
          }
          if (message.type === "result" && !message.parent_tool_use_id) {
            if ([...pendingRef.current.values()].includes("context_usage")) contextRefreshAfterRef.current ??= "summary"
            else control({ subtype: "get_context_usage", detail: "summary" }, "context_usage")
            // A connector that landed after the handshake puts its prompts (mcp__*) or
            // namespaced skills (server:skill) in this turn's init list but not yet in the
            // menu. Ignore bare built-in names — init includes local-jsx commands that the
            // non-interactive menu intentionally omits.
            const known = new Set(commandsRef.current.map((command) => command.name))
            const initMcpPrompts = initCommandsRef.current.filter((name) => name.startsWith("mcp__")).sort()
            const knownMcpPromptCount = commandsRef.current.filter((command) => command.source === "mcp" && command.name.endsWith(" (MCP)")).length
            const initMcpKey = initMcpPrompts.join("\u0000")
            const missingNamespaced = initCommandsRef.current.filter((name) => name.includes(":") && !known.has(name)).sort()
            const mcpPromptsChanged =
              initMcpPrompts.length !== knownMcpPromptCount ||
              (lastInitMcpKeyRef.current !== "" && initMcpKey !== lastInitMcpKeyRef.current)
            lastInitMcpKeyRef.current = initMcpKey
            const key = `${initMcpKey}\u0001${missingNamespaced.join("\u0000")}`
            if ((mcpPromptsChanged || missingNamespaced.length > 0) && key !== reloadedForCommandsRef.current) {
              reloadedForCommandsRef.current = key
              control({ subtype: "reload_plugins" }, "commands-quiet")
            }
          }
          dispatch({ type: "agent", message, at: envelope.at })
          break
        }
        case "log":
          dispatch({ type: "log", text: envelope.text })
          break
        case "exit":
          failSends()
          for (const pending of requestsRef.current.values()) {
            clearTimeout(pending.timer)
            pending.reject(new Error("Noa exited before the request completed. Reconnect to continue."))
          }
          requestsRef.current.clear()
          dispatch({ type: "log", text: `agent exited (code ${envelope.code ?? "null"})` })
          dispatch({ type: "exit", code: envelope.code })
          break
      }
    }

    const flushReplay = () => {
      cancelledHydrate = true
      if (replayFrame !== undefined) cancelAnimationFrame(replayFrame)
      replayFrame = undefined
      clearTimeout(replayTimer)
      const queued = replayQueue
      replayQueue = null
      if (!queued || !isCurrent()) return
      for (const item of queued) processEnvelope(item, false)
      flushDeltas()
    }

    socket.onmessage = (event) => {
      if (!isCurrent()) return
      let envelope: Envelope
      try {
        envelope = JSON.parse(String(event.data)) as Envelope
      } catch {
        return
      }
      if (envelope.kind === "attached") {
        if (envelope.mode) modeRef.current = envelope.mode
        replayQueue = []
        replayFrame ??= requestAnimationFrame(flushReplay)
        // A hidden window gets no frames, and the held startup reply would time out.
        clearTimeout(replayTimer)
        replayTimer = setTimeout(flushReplay, 100)
        return
      }
      if (replayQueue) {
        replayQueue.push(envelope)
        return
      }
      processEnvelope(envelope, true)
    }

    socket.onclose = (event) => {
      flushReplay()
      clearInitializationTimer()
      if (isCurrent()) failSends()
      if (isCurrent() && event.code === 4000) {
        setFollowEnded(n => n + 1)
        return
      }
      if (isCurrent()) {
        for (const pending of requestsRef.current.values()) {
          clearTimeout(pending.timer)
          pending.reject(new Error("Noa disconnected before the request completed."))
        }
        requestsRef.current.clear()
        clearTimeout(mcpTimerRef.current)
        mcpTimerRef.current = undefined
        clearTimeout(contextTimerRef.current)
        contextTimerRef.current = undefined
        contextRefreshAfterRef.current = undefined
        dispatch({ type: "mcp-pending", pending: false })
        flushDeltas(); dispatch({ type: "connection", status: "closed" })
      }
    }

    function routeResponse(kind: ResponseKind, response: unknown) {
      if (typeof kind === "object") {
        if ("model" in kind) {
          // "default" resolves to the provider's concrete model in get_settings right below;
          // skipping the intermediate literal avoids a "Default" -> "<model>" label flash.
          if (kind.model !== "default") dispatch({ type: "model-set", model: kind.model })
          control({ subtype: "get_settings" }, "settings")
        } else { modeRef.current = kind.mode; dispatch({ type: "permission-mode-set", mode: kind.mode }) }
        return
      }
      if (kind === "commands" || kind === "commands-quiet") {
        const commands = (response as { commands?: SlashCommand[] })?.commands ?? []
        dispatch({ type: "control", payload: { kind: "commands", commands } })
        // Reloads that follow a settings change update the lists without announcing themselves in the composer.
        if (kind === "commands-quiet") return
        const errors = (response as { error_count?: number })?.error_count ?? 0
        dispatch({ type: "notice", text: `Reloaded ${commands.filter((command) => !command.hidden).length} commands and skills${errors ? ` · ${errors} plugin errors` : ""}` })
        return
      }
      if (kind === "auth_urls") {
        const body = (response ?? {}) as { automaticUrl?: unknown; manualUrl?: unknown }
        if (typeof body.automaticUrl === "string" && typeof body.manualUrl === "string") {
          dispatch({ type: "auth-urls", automaticUrl: body.automaticUrl, manualUrl: body.manualUrl })
          // Go straight to the browser and start waiting for its redirect, so sign-in finishes
          // on its own; the dialog only offers to reopen the page or paste a code.
          if (/^https?:\/\//.test(body.automaticUrl)) window.open(body.automaticUrl, "_blank", "noopener,noreferrer")
          if (!control({ subtype: "claude_oauth_wait_for_completion" }, "auth_complete"))
            dispatch({ type: "auth-error", error: "Noa is not connected. Reconnect and try again." })
        } else dispatch({ type: "auth-error", error: "Noa did not return a sign-in URL." })
        return
      }
      if (kind === "auth_complete") {
        if (authCompletedRef.current) return
        authCompletedRef.current = true
        const body = (response ?? {}) as Record<string, unknown>
        if (Array.isArray(body.providers) && Array.isArray(body.models)) {
          dispatch({
            type: "control",
            payload: {
              kind: "provider",
              models: body.models as ModelInfo[],
              providers: body.providers as ProviderInfo[],
              account: body.account as AccountInfo | undefined,
              model: body.model as string | undefined,
            },
          })
        }
        dispatch({ type: "auth-complete", account: (body.account as AccountInfo | undefined) ?? {} })
        control({ subtype: "get_settings" }, "settings")
        control({ subtype: "get_context_usage", detail: "summary" }, "context_usage")
        return
      }
      if (kind === "provider" || kind === "personal_provider") {
        const body = (response ?? {}) as Record<string, unknown>
        dispatch({
          type: "control",
          payload: {
            kind: "provider",
            models: (body.models as ModelInfo[] | undefined) ?? [],
            providers: (body.providers as ProviderInfo[] | undefined) ?? [],
            account: body.account as AccountInfo | undefined,
            model: body.model as string | undefined,
            ...(body.effort !== undefined ? { effort: body.effort as string | null } : {}),
          },
        })
        control({ subtype: "get_settings" }, "settings")
        control({ subtype: "get_context_usage", detail: "summary" }, "context_usage")
        return
      }
      if (kind === "effort" || kind === "output_style") {
        control({ subtype: "get_settings" }, "settings")
        return
      }
      if (kind === "mcp_action") return
      if (kind === "mcp_status") {
        const snapshot = response as { mcpServers?: McpServerStatus[]; mcpConfigRevision?: string } | undefined
        if (Array.isArray(snapshot?.mcpServers)) dispatch({ type: "control", payload: { kind: "mcp_status", servers: snapshot.mcpServers, configRevision: snapshot.mcpConfigRevision } })
        return
      }
      const body = (response ?? {}) as Record<string, unknown>
      if (kind === "initialize") {
        control({ subtype: "get_settings" }, "startup_settings")
        control({ subtype: "get_context_usage", detail: "summary" }, "context_usage")
        dispatch({
          type: "control",
          payload: {
            kind: "initialize",
            models: (body.models as ModelInfo[] | undefined) ?? [],
            commands: (body.commands as SlashCommand[] | undefined) ?? [],
            terminalCommands: body.terminal_commands as string[] | undefined,
            account: body.account as AccountInfo | undefined,
            providers: body.providers as ProviderInfo[] | undefined,
          },
        })
      } else if (kind === "settings" || kind === "startup_settings") {
        dispatch({ type: "control", payload: { kind: "settings", settings: body as unknown as CliSettings } })
        const applied = body.applied as { model?: string; effort?: string | null } | undefined
        const effective = body.effective as { permissions?: { defaultMode?: PermissionMode }; outputStyle?: string } | undefined
        if (applied?.model) dispatch({ type: "model-set", model: applied.model })
        dispatch({ type: "effort-set", effort: applied?.effort ?? undefined })
        dispatch({ type: "output-style-set", style: effective?.outputStyle })
        if (kind === "startup_settings") {
          dispatch({ type: "permission-mode-set", mode: modeRef.current ?? effective?.permissions?.defaultMode ?? "default" })
          const selection = queuedSelection.current
          queuedSelection.current = {}
          if (selection.mode !== undefined) {
            dispatch({ type: "permission-mode-set", mode: selection.mode })
            control({ subtype: "set_permission_mode", mode: selection.mode }, { mode: selection.mode })
          }
          if (selection.model !== undefined) {
            dispatch({ type: "model-set", model: selection.model })
            control({ subtype: "set_model", model: selection.model }, { model: selection.model })
          }
          if (selection.effort !== undefined) {
            dispatch({ type: "effort-set", effort: selection.effort ?? undefined })
            control({ subtype: "apply_flag_settings", settings: { effortLevel: selection.effort } }, "effort")
          }
          dispatch({ type: "connection", status: "ready" })
        }
      } else {
        dispatch({ type: "control", payload: { kind: "context_usage", usage: body as unknown as ContextUsage } })
      }
    }

    return () => {
      for (const [requestId, pending] of requestsRef.current) {
        // The runtime outlives this socket, so tell it to stop work nobody is waiting for.
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "control_cancel_request", request_id: requestId }))
        clearTimeout(pending.timer)
        pending.reject(new Error("Noa disconnected before the request completed."))
      }
      requestsRef.current.clear()
      cancelledHydrate = true
      if (replayFrame !== undefined) cancelAnimationFrame(replayFrame)
      clearTimeout(replayTimer)
      replayQueue = null
      if (deltaFrame !== undefined) cancelAnimationFrame(deltaFrame)
      pendingDeltas = []
      clearInitializationTimer()
      clearTimeout(contextTimerRef.current)
      contextTimerRef.current = undefined
      clearTimeout(mcpTimerRef.current)
      mcpTimerRef.current = undefined
      clearTimeout(mcpClearTimerRef.current)
      mcpClearTimerRef.current = undefined
      failSends()
      socketRef.current = null
      socket.close()
    }
  }, [cwd, resume, sessionKey, runtimeId, control, followEnded, waiting])

  const sendWithConfirmation = useCallback((message: Extract<Outgoing, { type: "user" | "queue_update" }>) => new Promise<boolean>(resolve => {
    const id = crypto.randomUUID()
    const finish = (accepted: boolean) => {
      clearTimeout(timer)
      pendingSends.current.delete(id)
      resolve(accepted)
    }
    const timer = setTimeout(() => finish(false), 10000)
    pendingSends.current.set(id, finish)
    if (!write(message.type === "user" ? { ...message, uuid: id } : { ...message, requestId: id })) finish(false)
  }), [write])
  const sendMessage = useCallback((content: UserContent, delivery?: "queue" | "steer") =>
    sendWithConfirmation({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, delivery }), [sendWithConfirmation])

  const interrupt = useCallback(() => {
    dispatch({ type: "interrupt-requested" })
    control({ subtype: "interrupt" })
  }, [control])

  const setModel = useCallback(
    (model: string) => {
      if (!readyRef.current) {
        queuedSelection.current.model = model
        dispatch({ type: "model-set", model })
        return
      }
      control({ subtype: "set_model", model }, { model })
    },
    [control],
  )

  const sendProviderControl = useCallback(
    (payload: ControlRequest, kind: "provider" | "personal_provider" = "provider") => {
      dispatch({ type: "provider-pending", pending: true })
      if (!control(payload, kind)) {
        const error = "Noa is not connected. Reconnect and try again."
        dispatch({ type: "provider-error", error })
        if (kind === "personal_provider") dispatch({ type: "error", text: error })
      }
    },
    [control],
  )

  const setProvider = useCallback(
    (providerId: string, personal?: boolean) =>
      sendProviderControl({ subtype: "set_provider", providerId, ...(personal && { personal }) }, personal ? "personal_provider" : "provider"),
    [sendProviderControl],
  )

  const saveProvider = useCallback(
    (draft: { id?: string; type?: string; name: string; baseUrl: string; apiKey: string; model: string }) =>
      sendProviderControl({ subtype: "provider_save", ...draft }),
    [sendProviderControl],
  )

  // Lists the endpoint's models. The agent also keeps them on the saved profile and replies with the refreshed provider state.
  const fetchProviderModels = useCallback(
    async (draft: { id?: string; type?: string; baseUrl: string; apiKey: string }) => {
      const body = (await request({ subtype: "provider_models", id: draft.id, type: draft.type ?? "", baseUrl: draft.baseUrl, apiKey: draft.apiKey })) as Record<string, unknown>
      dispatch({
        type: "control",
        payload: {
          kind: "provider",
          models: (body.models as ModelInfo[] | undefined) ?? [],
          providers: (body.providers as ProviderInfo[] | undefined) ?? [],
          account: body.account as AccountInfo | undefined,
          model: body.model as string | undefined,
        },
      })
      return (body.fetchedModels as string[] | undefined) ?? []
    },
    [request],
  )

  const deleteProvider = useCallback(
    (providerId: string) => sendProviderControl({ subtype: "provider_delete", providerId }),
    [sendProviderControl],
  )

  const setPermissionMode = useCallback(
    (mode: PermissionMode) => {
      if (!readyRef.current) {
        if (mode === "bypassPermissions" || mode === "dontAsk") return
        queuedSelection.current.mode = mode
        dispatch({ type: "permission-mode-set", mode })
        return
      }
      control({ subtype: "set_permission_mode", mode }, { mode })
    },
    [control],
  )

  const loadEarlier = useCallback(() => {
    if (!state.historyBefore || state.historyLoading) return
    if (write({ type: "history_before", before: state.historyBefore })) dispatch({ type: "history-loading" })
  }, [write, state.historyBefore, state.historyLoading])

  const compactView = useCallback(() => {
    if (state.busy || state.historyLoading || state.permissions.length > 0 || state.elicitations.length > 0) return
    write({ type: "history_latest" })
  }, [write, state.busy, state.historyLoading, state.permissions.length, state.elicitations.length])

  // Both resolve once the response is applied, or to false when it failed; a CLI error also shows on the settings page.
  const refreshSettings = useCallback(() => request({ subtype: "get_settings" }, { expects: "settings" }).then(() => true, () => false), [request])
  const changeMcp = useCallback((serverName: string, enabled?: boolean) => {
    const sent = control(enabled === undefined ? { subtype: "mcp_reconnect", serverName } : { subtype: "mcp_toggle", serverName, enabled }, "mcp_action")
    if (sent) {
      const action: McpAction = { server: serverName, kind: enabled === undefined ? "reconnect" : enabled ? "enable" : "disable" }
      mcpActionRef.current = action
      dispatch({ type: "mcp-pending", pending: true, action })
    }
  }, [control])
  const refreshMcp = useCallback(() => request({ subtype: "mcp_status" }, { expects: "mcp_status" }).then(() => true, () => false), [request])
  const refreshContext = useCallback(() => control({ subtype: "get_context_usage", detail: "full" }, "context_usage"), [control])
  const setAutoCompactWindow = useCallback(
    async (window: "auto" | number) => {
      await request({ subtype: "set_auto_compact_window", window })
      refreshContext()
    },
    [request, refreshContext],
  )

  const answerPermission = useCallback(
    (permission: Permission, allow: boolean, remember: boolean, updatedInput?: Record<string, unknown>, updatedPermissions?: unknown[]) => {
      const permissions = updatedPermissions ?? (remember ? permission.suggestions : undefined)
      const sent = write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: permission.requestId,
          response: allow
            ? {
                behavior: "allow",
                updatedInput: updatedInput ?? permission.input,
                ...(permissions?.length ? { updatedPermissions: permissions } : {}),
              }
            : { behavior: "deny", message: "User denied tool execution" },
        },
      })
      if (sent) dispatch({ type: "permission-answered", requestId: permission.requestId })
    },
    [write],
  )

  // Applies to this chat only; the default for new chats lives in the GUI settings.
  const setOutputStyle = useCallback(
    (style: string) => {
      if (!readyRef.current) return
      dispatch({ type: "output-style-set", style })
      control({ subtype: "apply_flag_settings", settings: { outputStyle: style } }, "output_style")
    },
    [control],
  )

  const setEffort = useCallback(
    (effort: string | null) => {
      if (!readyRef.current) {
        queuedSelection.current.effort = effort
        dispatch({ type: "effort-set", effort: effort ?? undefined })
        return
      }
      control({ subtype: "apply_flag_settings", settings: { effortLevel: effort } }, "effort")
    },
    [control],
  )

  const answerElicitation = useCallback((requestId: string, action: "accept" | "decline" | "cancel", content?: Record<string, unknown>) => {
    if (write({ type: "control_response", response: { subtype: "success", request_id: requestId, response: { action, content } } })) dispatch({ type: "permission-answered", requestId })
  }, [write])
  const removeQueued = useCallback((id: string) => { write({ type: "queue_remove", id }) }, [write])
  const moveQueued = useCallback((id: string, toIndex: number) => { write({ type: "queue_move", id, toIndex }) }, [write])
  const updateQueued = useCallback((id: string, content: UserContent) => sendWithConfirmation({ type: "queue_update", id, content }), [sendWithConfirmation])
  const steerQueued = useCallback((id: string) => { write({ type: "queue_steer", id }) }, [write])
  const setQueuePaused = useCallback((paused: boolean) => { write({ type: "queue_pause", paused }) }, [write])
  const runQueued = useCallback(() => { write({ type: "queue_run" }) }, [write])
  const reloadCommands = useCallback((quiet = false) => control({ subtype: "reload_plugins" }, quiet ? "commands-quiet" : "commands"), [control])
  const stopTask = useCallback((taskId: string) => control({ subtype: "stop_task", task_id: taskId }), [control])
  const turnDiffAction = useCallback(
    (turnIndex: number, action: "undo" | "reapply") => write({ type: "turn_diff_action", turnIndex, action }),
    [write],
  )
  const clearDiffAction = useCallback(() => dispatch({ type: "diff-action-clear" }), [])
  const startAuthentication = useCallback(() => {
    authCompletedRef.current = false
    dispatch({ type: "auth-start" })
    if (!control({ subtype: "claude_authenticate", loginWithClaudeAi: true }, "auth_urls"))
      dispatch({ type: "auth-error", error: "Noa is not connected. Reconnect and try again." })
  }, [control])
  const submitAuthenticationCode = useCallback((raw: string) => {
    const parsed = parseAuthorizationCode(raw)
    if (!parsed) {
      dispatch({ type: "auth-error", error: "Paste the authorization code and state from the browser." })
      return
    }
    if (!control({
      subtype: "claude_oauth_callback",
      authorizationCode: parsed.authorizationCode,
      state: parsed.state,
    }, "auth_complete"))
      dispatch({ type: "auth-error", error: "Noa is not connected. Reconnect and try again." })
  }, [control])
  const closeAuthentication = useCallback(() => dispatch({ type: "auth-close" }), [])

  const notify = useCallback((text: string) => dispatch({ type: "notice", text }), [])
  // A notice is a short confirmation: it clears itself after a few seconds unless another replaced it.
  useEffect(() => {
    const text = state.notice
    if (!text) return
    const timer = setTimeout(() => dispatch({ type: "clear-notice", text }), 4000)
    return () => clearTimeout(timer)
  }, [state.notice])
  const addCommandCard = useCallback((command: string, card: CommandCard) => dispatch({ type: "command-card", command, card }), [])
  // A card that reports context or plan usage waits for a fresh full measurement, then reads the state it produced.
  const latestStateRef = useRef(state)
  latestStateRef.current = state
  const measuredCards = useRef<{ since: number; show: (state: AgentState) => void }[]>([])
  useEffect(() => { measuredCards.current = [] }, [sessionToken])
  const afterContextRefresh = useCallback((show: (state: AgentState) => void) => {
    const inFlight = [...pendingRef.current.values()].includes("context_usage")
    if (!refreshContext() && !inFlight) { show(latestStateRef.current); return }
    measuredCards.current.push({ since: Date.now(), show })
  }, [refreshContext])
  useEffect(() => {
    if (state.contextLoading || !measuredCards.current.length) return
    const ready = measuredCards.current.filter(card => state.connection === "closed" || state.contextError || (state.contextUpdatedAt ?? 0) >= card.since)
    measuredCards.current = measuredCards.current.filter(card => !ready.includes(card))
    for (const card of ready) card.show(state)
  }, [state.contextLoading, state.contextUpdatedAt, state.contextError, state.connection])
  return { state: renderedToken === sessionToken ? state : initialState, notify, addCommandCard, afterContextRefresh, request, sendMessage, reloadCommands, loadEarlier, compactView, answerElicitation, removeQueued, moveQueued, updateQueued, steerQueued, setQueuePaused, runQueued, stopTask, interrupt, answerPermission, setModel, setProvider, saveProvider, fetchProviderModels, deleteProvider, setPermissionMode, setEffort, setOutputStyle, refreshSettings, changeMcp, refreshContext, setAutoCompactWindow, refreshMcp, turnDiffAction, clearDiffAction, startAuthentication, submitAuthenticationCode, closeAuthentication }
}

export function parseAuthorizationCode(raw: string): { authorizationCode: string; state: string } | undefined {
  const value = raw.trim()
  if (!value) return undefined
  try {
    const url = new URL(value)
    const authorizationCode = url.searchParams.get("code")
    const state = url.searchParams.get("state")
    if (authorizationCode && state) return { authorizationCode, state }
  } catch {
    // The browser success page also accepts the compact code#state form.
  }
  const separator = value.indexOf("#")
  if (separator <= 0 || separator === value.length - 1) return undefined
  return {
    authorizationCode: value.slice(0, separator),
    state: value.slice(separator + 1),
  }
}
