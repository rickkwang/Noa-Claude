import type {
  AccountInfo,
  CliSettings,
  HistoryItem,
  AgentMessage,
  ElicitationRequest,
  ImageBlock,
  QueuedMessage,
  UserContent,
  ContentBlock,
  ContextUsage,
  ControlPayload,
  McpServerStatus,
  ModelInfo,
  ProviderInfo,
  RateLimitInfo,
  PermissionMode,
  PermissionRequest,
  SlashCommand,
  StreamEvent,
  TurnDiff,
  TurnDiffActionResult,
} from "./protocol"

export type ToolBlock = {
  kind: "tool"
  id: string
  name: string
  input: Record<string, unknown>
  partialJson: string
  streamIndex?: number
  status: "running" | "done" | "error" | "stopped" | "unknown"
  output?: string
  rawResult?: unknown
  images?: ImageBlock[]
  exitCode?: number
  interrupted?: boolean
  startedAt?: number
  endedAt?: number
  sentAt?: number
}

type CompactionBlock = { kind: "compaction"; status: "running" | "done" | "stopped" | "unknown"; startedAt?: number; trigger?: "manual" | "auto"; preTokens?: number }
// Marks where the conversation was rewound; it stays in the transcript so later readers see the cut.
type RewindBlock = { kind: "rewind"; filesRestored?: boolean; at?: number }
type RetryBlock = { kind: "retry"; attempt: number; maxRetries: number; delayMs: number; errorStatus?: number | null; done?: boolean }
export type SubagentBlock = { kind: "subagent"; id: string; taskId: string; description: string; status: AgentTask["status"] }
// A line the CLI addresses to the person, such as the auto-compact window notice.
type NoticeBlock = { kind: "notice"; text: string; level: "notice" | "warning" }
// What a slash command the app answers itself shows in the transcript, captured when it ran.
export type CommandCard =
  | { kind: "status"; groups: { label: string; rows: { label: string; value: string }[] }[] }
  | { kind: "usage"; usage?: ContextUsage }
  | { kind: "context"; usage: ContextUsage }
  | { kind: "stats" }
type CardBlock = { kind: "card"; card: CommandCard }
export type Block =
  | CardBlock
  | CompactionBlock
  | RewindBlock
  | RetryBlock
  | NoticeBlock
  | SubagentBlock
  // startedAt marks text produced in this session; history and replays carry none.
  // cutOff marks text a stop or failure ended mid-stream.
  | { kind: "text"; text: string; done?: boolean; cutOff?: boolean; streamIndex?: number; startedAt?: number; sentAt?: number; deliveryOrder?: number }
  | { kind: "thinking"; text: string; done: boolean; startedAt?: number; streamIndex?: number }
  | ToolBlock

export type Turn =
  // `local` marks a command the app answered itself; the CLI never saw it, so it can't be rewound to.
  | { role: "user"; id: string; text: string; images?: ImageBlock[]; sentAt?: number; deliveryOrder?: number; local?: boolean }
  | {
      role: "assistant"
      id: string
      blocks: Block[]
      streaming: boolean
      messageId?: string
      stoppedStreamIndex?: number
      pendingAssistant?: { content: ContentBlock[]; messageId: string; at?: number }
      startedAt?: number
      durationMs?: number
      interrupted?: boolean
      error?: string
      incomplete?: boolean
      diff?: TurnDiff
    }

export interface Permission {
  requestId: string
  toolUseId: string
  toolName: string
  input: Record<string, unknown>
  title?: string
  allowLabel?: string
  description?: string
  decisionReason?: string
  suggestions: unknown[]
}

export interface AgentTask {
  id: string
  taskType?: string
  toolUseId?: string
  description: string
  status: "running" | "completed" | "failed" | "stopped" | "unknown"
  summary?: string
  outputFile?: string
  lastTool?: string
  usage?: { total_tokens: number; tool_uses: number; duration_ms: number }
  turns: Turn[]
}

// Agent-like tasks get avatars and a transcript; the rest (shells, monitors) are background processes.
export const isSubagentTask = (task: AgentTask) => !task.taskType || ["local_agent", "remote_agent", "in_process_teammate"].includes(task.taskType)

export interface AgentState {
  connection: "connecting" | "ready" | "closed"
  // The connection closed before Noa finished starting.
  startFailed?: boolean
  // Set while another Noa process writes this task and the view is read-only.
  external?: { pid: number; status?: string }
  sessionId?: string
  model?: string
  effort?: string
  outputStyle?: string
  // Unknown until the agent reports it in system/init.
  permissionMode?: PermissionMode
  models: ModelInfo[]
  providers: ProviderInfo[]
  providerPending: boolean
  providerError?: string
  commands: SlashCommand[]
  // Commands the CLI runs only in its interactive terminal.
  terminalCommands: string[]
  account?: AccountInfo
  auth?: {
    status: "starting" | "waiting" | "complete" | "error"
    automaticUrl?: string
    manualUrl?: string
    error?: string
  }
  contextUsage?: ContextUsage
  mcpServers?: McpServerStatus[]
  mcpConfigRevision?: string
  cliSettings?: CliSettings
  mcpPending?: boolean
  // The last reconnect, enable or disable, so the server row it came from can show its progress and outcome.
  mcpAction?: McpAction
  contextLoading?: boolean
  contextError?: string
  contextUpdatedAt?: number
  turns: Turn[]
  // Order within the live event log, including events that share a timestamp.
  deliveryOrder?: number
  // True while `turns` is only an optimistic preview loaded from historyCache before live replay/history arrives.
  hydratedFromCache?: boolean
  historyBefore?: number
  historyLoading?: boolean
  // Compact diff summary while the current turn is still running.
  liveDiff?: TurnDiff
  // Result of an Undo/Reapply request, shown in a dialog.
  diffAction?: { turnIndex: number; action: "undo" | "reapply"; result: TurnDiffActionResult; id: number }
  busy: boolean
  // The first prompt of the live run, which can also contain steering messages.
  activePromptId?: string
  stopping?: boolean
  elicitations: (ElicitationRequest & { requestId: string; completed?: boolean })[]
  tasks: AgentTask[]
  queue: QueuedMessage[]
  queuePaused: boolean
  // Latest rate-limit state; cleared once the limit reports "allowed" again.
  rateLimit?: RateLimitInfo
  permissions: Permission[]
  result?: { durationMs: number; costUsd?: number; isError: boolean; interrupted?: boolean }
  logs: string[]
  error?: string
  notice?: string
}

export interface McpAction { server: string; kind: "reconnect" | "enable" | "disable"; done?: boolean; error?: string }

type Action =
  | { type: "mcp-pending"; pending: boolean; action?: McpAction }
  | { type: "mcp-result"; action: McpAction }
  | { type: "mcp-result-clear"; action: McpAction }
  | { type: "context-request" }
  | { type: "context-error"; error: string }
  | { type: "history"; items: HistoryItem[]; before?: number; prepend?: boolean }
  | { type: "history-loading" }
  | { type: "reset"; modelPreview?: Pick<AgentState, "models" | "model" | "effort" | "permissionMode">; cachedHistory?: Pick<AgentState, "turns" | "historyBefore" | "tasks" | "contextUsage">; cachedContextUsage?: ContextUsage }
  | { type: "hydrate-cache"; cachedHistory: Pick<AgentState, "turns" | "historyBefore" | "tasks" | "contextUsage"> }
  | { type: "queue"; messages: QueuedMessage[]; paused?: boolean }
  | { type: "connection"; status: AgentState["connection"] }
  | { type: "external"; pid: number; status?: string }
  | { type: "user-sent"; id: string; text?: string; content?: UserContent; sentAt?: number; synthetic?: boolean }
  | { type: "history-user"; id: string; text: string; images?: ImageBlock[]; sentAt?: number }
  | { type: "turn-duration"; durationMs?: number; interrupted?: boolean; error?: string }
  | { type: "exit"; code: number | null }
  | { type: "compaction"; trigger: "manual" | "auto"; preTokens?: number }
  | { type: "command-card"; command: string; card: CommandCard }
  | { type: "turn-diff"; diff: TurnDiff; updateOnly?: boolean }
  | { type: "turn-diff-live"; diff: TurnDiff }
  | { type: "turn-diff-action"; turnIndex: number; action: "undo" | "reapply"; result: TurnDiffActionResult }
  | { type: "diff-action-clear" }
  | { type: "agent"; message: AgentMessage; at?: number }
  | { type: "agent-batch"; messages: AgentMessage[] }
  | { type: "control"; payload: ControlPayload }
  | { type: "model-set"; model: string }
  | { type: "provider-pending"; pending: boolean }
  | { type: "provider-error"; error?: string }
  | { type: "effort-set"; effort?: string }
  | { type: "output-style-set"; style?: string }
  | { type: "permission-mode-set"; mode: PermissionMode }
  | { type: "log"; text: string }
  | { type: "permission-answered"; requestId: string }
  | { type: "error"; text: string }
  | { type: "notice"; text: string }
  | { type: "clear-notice"; text: string }
  | { type: "interrupt-requested" }
  | { type: "auth-start" }
  | { type: "auth-urls"; automaticUrl: string; manualUrl: string }
  | { type: "auth-complete"; account: AccountInfo }
  | { type: "auth-error"; error: string }
  | { type: "auth-close" }

export const initialState: AgentState = {
  connection: "connecting",
  models: [],
  providers: [],
  providerPending: false,
  commands: [],
  terminalCommands: [],
  turns: [],
  busy: false,
  permissions: [],
  elicitations: [],
  tasks: [],
  queue: [],
  queuePaused: false,
  logs: [],
}

const MAX_LOGS = 50

// Short-circuiting structural equality for history snapshots; avoids allocating megabytes via JSON.stringify.
function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  const recA = a as Record<string, unknown>
  const recB = b as Record<string, unknown>
  const keysA = Object.keys(recA)
  const keysB = Object.keys(recB)
  let countA = 0
  for (const k of keysA) {
    if (recA[k] === undefined) continue
    countA++
    if (!deepEqual(recA[k], recB[k])) return false
  }
  let countB = 0
  for (const k of keysB) if (recB[k] !== undefined) countB++
  return countA === countB
}

function stableAssistantId(turns: Turn[], messageId?: string): string {
  if (!messageId) return crypto.randomUUID()
  return turns.some((turn) => turn.id === messageId) ? `${messageId}:${turns.length}` : messageId
}

export function reducer(state: AgentState, action: Action): AgentState {
  switch (action.type) {
    case "context-request": return { ...state, contextLoading: true, contextError: undefined }
    case "context-error": return { ...state, contextLoading: false, contextError: action.error }
    case "history-loading": return { ...state, historyLoading: true }
    case "history": {
      let restored = initialState
      let draftTurns: Turn[] = []
      const turnIds = new Set<string>()
      const toolIndex = new Map<string, { turnIdx: number; blockIdx: number }>()
      const msgTurns = new Map<string, number[]>()
      const indexTurn = (turnIdx: number) => {
        const t = draftTurns[turnIdx]!
        turnIds.add(t.id)
        if (t.role !== "assistant") return
        if (t.messageId) {
          let list = msgTurns.get(t.messageId)
          if (!list) {
            list = []
            msgTurns.set(t.messageId, list)
          }
          list.push(turnIdx)
        }
        for (let b = 0; b < t.blocks.length; b++) {
          const blk = t.blocks[b]!
          if (blk.kind === "tool") toolIndex.set(blk.id, { turnIdx, blockIdx: b })
        }
      }
      const append = (turn: Turn) => indexTurn(draftTurns.push(turn) - 1)
      for (const item of action.items) {
        if (item.kind === "user") {
          append({ role: "user", id: item.id ?? crypto.randomUUID(), text: item.text, images: item.images, sentAt: item.sentAt, deliveryOrder: item.deliveryOrder })
          continue
        }
        if (item.kind === "rewind") {
          append({ role: "assistant", id: crypto.randomUUID(), streaming: false, blocks: [{ kind: "rewind", filesRestored: item.filesRestored, at: item.at }] })
          continue
        }
        if (item.kind === "agent" && !("parent_tool_use_id" in item.message && item.message.parent_tool_use_id)) {
          const m = item.message
          if (m.type === "assistant") {
            const content = m.message.content.filter(block => block.type === "text" || block.type === "thinking" || block.type === "tool_use")
            if (content.length === 0) continue
            const msgId = m.message.id
            if (msgId) {
              const priorIdxs = msgTurns.get(msgId)
              if (priorIdxs && content.every(block => priorIdxs.some(ti => {
                const pt = draftTurns[ti]
                return pt?.role === "assistant" && containsBlock(pt.blocks, block)
              }))) continue
            }
            const blocks: Block[] = []
            for (const [i, block] of m.message.content.entries()) {
              if (block.type === "text") blocks.push({ kind: "text", text: block.text, done: true, ...(
                item.blockDelivery ? item.blockDelivery[i] : { sentAt: item.at, deliveryOrder: item.deliveryOrder }
              ) })
              else if (block.type === "thinking") blocks.push({ kind: "thinking", text: block.thinking, done: true })
              else if (block.type === "tool_use") {
                const loc = toolIndex.get(block.id)
                const existing = loc ? (draftTurns[loc.turnIdx] as Extract<Turn, { role: "assistant" }>)?.blocks[loc.blockIdx] as ToolBlock | undefined : undefined
                blocks.push({
                  kind: "tool",
                  id: block.id,
                  name: block.name,
                  input: block.input,
                  partialJson: "",
                  streamIndex: existing?.streamIndex,
                  status: existing?.status ?? "running",
                  output: existing?.output,
                  rawResult: existing?.rawResult,
                  images: existing?.images,
                  exitCode: existing?.exitCode,
                  interrupted: existing?.interrupted,
                  startedAt: existing?.startedAt,
                  endedAt: existing?.endedAt,
                  sentAt: existing?.sentAt ?? item.at,
                })
              }
            }
            const sourceMessageId = msgId ?? item.messageId
            let id = sourceMessageId || crypto.randomUUID()
            for (let suffix = draftTurns.length; turnIds.has(id); suffix++) id = `${sourceMessageId}:${suffix}`
            append({ role: "assistant", id, messageId: sourceMessageId, blocks, streaming: false })
            continue
          }
          if (m.type === "user" && typeof m.message.content !== "string") {
            for (const block of m.message.content) {
              if (block.type !== "tool_result") continue
              const loc = toolIndex.get(block.tool_use_id)
              if (!loc) continue
              const turn = draftTurns[loc.turnIdx] as Extract<Turn, { role: "assistant" }>
              const b = turn.blocks[loc.blockIdx]
              if (!b || b.kind !== "tool") continue
              turn.blocks[loc.blockIdx] = resolvedTool(b, block, m.tool_use_result, item.at, item.at)
            }
            continue
          }
        }
        if (item.kind === "turn-duration" && !item.error && !item.interrupted) {
          const last = draftTurns.at(-1)
          if (last?.role === "assistant" && !last.streaming) {
            draftTurns[draftTurns.length - 1] = { ...last, durationMs: item.durationMs, interrupted: false, error: undefined, incomplete: false }
            continue
          }
        }
        restored = { ...restored, turns: draftTurns }
        const prevLen = draftTurns.length
        if (item.kind === "turn-duration") restored = reducer(restored, { ...item, type: "turn-duration" })
        else if (item.kind === "compaction") restored = reducer(restored, { type: "compaction", trigger: item.trigger, preTokens: item.preTokens })
        else if (item.kind === "turn-diff") restored = reducer(restored, { type: "turn-diff", diff: item.diff })
        else restored = reducer(restored, { type: "agent", message: item.message, at: item.at })
        // These turns belong to this restore only. No state from a prior render is mutated.
        draftTurns = restored.turns
        for (let i = prevLen; i < draftTurns.length; i++) indexTurn(i)
      }
      let turns = settlePending(draftTurns, "unknown", false).map(turn => turn.role === "assistant" && turn.blocks.some(block => block.kind === "tool" && block.status === "unknown") ? { ...turn, incomplete: true } : turn)
      const tasks = restored.tasks.map(task => ({ ...task, turns: settlePending(task.turns, "unknown", false) }))
      // Reuse existing turn IDs when hydrating over a cached snapshot of the same page so React keeps mounted rows and scroll heights stable.
      if (!action.prepend && state.turns.length > 0 && action.before === state.historyBefore) {
        turns = turns.map((turn, i) => {
          const prev = state.turns[i]
          if (!prev || prev.role !== turn.role) return turn
          if (turn.role === "assistant" && prev.id !== turn.id) return { ...turn, id: prev.id }
          return turn
        })
        if (
          turns.length === state.turns.length &&
          tasks.length === state.tasks.length &&
          deepEqual(turns, state.turns) &&
          deepEqual(tasks, state.tasks)
        ) {
          // The server's history confirmed the preview, so a later send must append to it rather than replace it.
          return state.historyLoading || state.hydratedFromCache ? { ...state, historyLoading: false, hydratedFromCache: false } : state
        }
      }
      let combined = action.prepend ? [...turns, ...state.turns] : turns
      if (action.prepend) {
        const latest = new Map<string, ToolBlock>()
        for (const turn of state.turns) if (turn.role === "assistant") for (const block of turn.blocks) if (block.kind === "tool" && block.name === "Hook") latest.set(block.id, block)
        const seen = new Set<string>()
        combined = combined.map(turn => {
          if (turn.role !== "assistant") return turn
          let resolved = false
          const blocks = turn.blocks.flatMap((block): Block[] => {
            if (block.kind === "subagent") {
              if (seen.has(block.id)) return []
              seen.add(block.id)
              return [block]
            }
            if (block.kind !== "tool" || block.name !== "Hook") return [block]
            if (seen.has(block.id)) return []
            seen.add(block.id)
            const current = latest.get(block.id)
            if (!current) return [block]
            resolved ||= block.status === "unknown" && current.status !== "unknown"
            return [{ ...block, ...current }]
          })
          return { ...turn, blocks, incomplete: resolved && !blocks.some(block => block.kind === "tool" && block.status === "unknown") ? false : turn.incomplete }
        })
      }
      return { ...state, hydratedFromCache: false, historyBefore: action.before, historyLoading: false,
        turns: combined,
        tasks: action.prepend ? [...tasks.filter(task => !state.tasks.some(current => current.id === task.id)), ...state.tasks.map(current => {
          const earlier = tasks.find(task => task.id === current.id)
          return earlier && !current.turns.length ? { ...earlier, ...current, turns: earlier.turns, usage: current.usage ?? earlier.usage } : current
        })] : tasks }
    }
    case "queue":
      return { ...state, queue: action.messages, queuePaused: action.paused ?? state.queuePaused }
    case "reset":
      return {
        ...initialState,
        ...action.modelPreview,
        ...action.cachedHistory,
        ...(action.cachedContextUsage ? { contextUsage: action.cachedContextUsage } : {}),
        hydratedFromCache: Boolean(action.cachedHistory?.turns?.length),
      }
    case "hydrate-cache":
      // Only hydrate when the socket has not already delivered turns.
      if (state.turns.length > 0 || !action.cachedHistory.turns.length) {
        return !state.contextUsage && action.cachedHistory.contextUsage
          ? { ...state, contextUsage: action.cachedHistory.contextUsage }
          : state
      }
      return { ...state, ...action.cachedHistory, hydratedFromCache: true }
    case "external":
      return { ...state, external: { pid: action.pid, status: action.status }, error: undefined }
    case "compaction":
      return { ...state, turns: updateCompaction(state.turns, "done", action.trigger, action.preTokens) }
    case "command-card":
      return { ...state, notice: undefined, turns: [
        ...closeStreaming(state.turns),
        { role: "user", id: crypto.randomUUID(), text: action.command, sentAt: Date.now(), local: true },
        { role: "assistant", id: crypto.randomUUID(), streaming: false, blocks: [{ kind: "card", card: action.card }] },
      ] }
    case "exit": {
      const unfinished = state.busy || state.turns.some(t => t.role === "assistant" && (t.streaming || t.blocks.some(b => b.kind === "tool" && (b.status === "running" || b.status === "unknown"))))
      const error = unfinished && !state.stopping ? `${AGENT_EXITED_MID_TURN} (code ${action.code ?? "unknown"}).` : undefined
      return { ...state, connection: "closed", startFailed: state.connection === "connecting", contextLoading: false, busy: false, hydratedFromCache: false, activePromptId: undefined, stopping: false, permissions: [], elicitations: [], liveDiff: undefined,
        turns: unfinished ? stampTurn(settlePending(state.turns, "stopped"), undefined, state.stopping, error) : state.turns,
        tasks: state.tasks.map(task => task.status === "running" || task.status === "unknown" ? { ...task, status: "stopped", turns: settlePending(task.turns, "stopped") } : task), error: error ?? state.error }
    }
    case "connection": {
      let turns = action.status === "closed" ? settlePending(state.turns, "unknown") : state.turns
      const last = turns.at(-1)
      if (action.status === "closed" && state.busy && last?.role === "assistant") turns = [...turns.slice(0, -1), { ...last, incomplete: true }]
      return {
        ...state,
        connection: action.status,
        startFailed: action.status === "closed" ? state.connection === "connecting" : false,
        contextLoading: action.status === "closed" ? false : state.contextLoading,
        turns,
        tasks: action.status === "closed" ? state.tasks.map(task => task.status === "running" ? { ...task, status: "unknown", turns: settlePending(task.turns, "unknown") } : task) : state.tasks,
        busy: action.status === "closed" ? false : state.busy,
        hydratedFromCache: action.status === "closed" ? false : state.hydratedFromCache,
        activePromptId: action.status === "closed" ? undefined : state.activePromptId,
        stopping: action.status === "closed" ? false : state.stopping,
        liveDiff: action.status === "closed" ? undefined : state.liveDiff,
        permissions: action.status === "closed" ? [] : state.permissions,
        elicitations: action.status === "closed" ? [] : state.elicitations,
        providerPending: action.status === "closed" ? false : state.providerPending,
        providerError: action.status === "closed" ? undefined : state.providerError,
        auth: action.status === "closed" && state.auth && state.auth.status !== "complete"
          ? { ...state.auth, status: "error", error: "Noa disconnected during sign-in. Reconnect and try again." }
          : state.auth,
      }
    }
    case "user-sent": {
      // If `turns` was only pre-populated from historyCache and the server replays a brand-new live run
      // (whose journal has no `history` envelope), replace the cached preview cleanly instead of duplicating turns.
      const fromCache = Boolean(state.hydratedFromCache)
      const prior = fromCache ? [] : (state.busy ? state.turns : closeStreaming(state.turns))
      const duplicate = !action.synthetic && prior.some((turn) => turn.role === "user" && turn.id === action.id)
      const deliveryOrder = (state.deliveryOrder ?? 0) + 1
      return {
        ...state,
        hydratedFromCache: false,
        deliveryOrder,
        busy: true,
        activePromptId: !fromCache && state.busy ? (state.activePromptId ?? action.id) : action.id,
        stopping: false,
        error: undefined,
        notice: undefined,
        liveDiff: undefined,
        tasks: fromCache ? [] : state.tasks,
        // A synthetic trigger (e.g. Personal scheduled task) starts the turn without showing a user bubble.
        // A message sent while the agent is busy is a steer: the in-flight message keeps streaming above it.
        turns: action.synthetic || duplicate ? prior : [...prior, userTurn(action.id, action.content ?? action.text ?? "", action.sentAt, deliveryOrder)],
      }
    }
    case "history-user":
      return { ...state, turns: [...state.turns, { role: "user", id: action.id, text: action.text, images: action.images, sentAt: action.sentAt }] }
    case "turn-duration":
      return {
        ...state,
        turns: stampTurn(action.error || action.interrupted ? settlePending(markCutOff(state.turns), "stopped") : state.turns, action.durationMs, action.interrupted, action.error),
      }
    case "turn-diff": {
      // A bridge update carries turnIndex and replaces that turn in place; the
      // first event after a result belongs to the latest assistant turn.
      const matching = action.diff.turnIndex === undefined
        ? -1
        : state.turns.findIndex(
            (turn) => turn.role === "assistant" && turn.diff?.turnIndex === action.diff.turnIndex,
          )
      if (action.updateOnly && matching === -1) return state
      const index = matching !== -1 ? matching : state.turns.findLastIndex(turn => turn.role === "assistant" && turn.blocks.some(block => block.kind !== "compaction" && block.kind !== "retry" && block.kind !== "rewind" && block.kind !== "notice" && block.kind !== "card"))
      if (index === -1) return state
      const turns = state.turns.slice()
      turns[index] = { ...(turns[index] as Extract<Turn, { role: "assistant" }>), diff: action.diff }
      return { ...state, turns, liveDiff: undefined }
    }
    case "turn-diff-live":
      return { ...state, liveDiff: action.diff }
    case "turn-diff-action":
      return {
        ...state,
        diffAction: { turnIndex: action.turnIndex, action: action.action, result: action.result, id: Date.now() },
      }
    case "diff-action-clear":
      return { ...state, diffAction: undefined }
    case "log":
      return {
        ...state,
        logs: [...state.logs, action.text].slice(-MAX_LOGS),
        error: state.connection !== "ready" && /\[(?:CONFIG|AUTH)_ERROR\]/.test(action.text)
          ? action.text.replace(/\[(?:CONFIG|AUTH)_ERROR\]\s*/g, "").trim()
          : state.error,
      }
    case "notice":
      return { ...state, notice: action.text }
    case "clear-notice":
      return state.notice === action.text ? { ...state, notice: undefined } : state
    case "error":
      return { ...state, notice: undefined, error: action.text, logs: [...state.logs, action.text].slice(-MAX_LOGS) }
    case "interrupt-requested":
      return { ...state, stopping: true }
    case "auth-start":
      return { ...state, auth: { status: "starting" } }
    case "auth-urls":
      return { ...state, auth: { status: "waiting", automaticUrl: action.automaticUrl, manualUrl: action.manualUrl } }
    case "auth-complete":
      return { ...state, account: action.account, auth: { status: "complete" } }
    case "auth-error":
      return { ...state, auth: { ...state.auth, status: "error", error: action.error } }
    case "auth-close":
      return { ...state, auth: undefined }
    case "permission-answered":
      return { ...state, permissions: state.permissions.filter((p) => p.requestId !== action.requestId), elicitations: state.elicitations.filter((p) => p.requestId !== action.requestId) }
    case "provider-pending":
      return { ...state, providerPending: action.pending, ...(action.pending ? { providerError: undefined } : {}) }
    case "provider-error":
      return { ...state, providerPending: false, providerError: action.error }
    case "model-set":
      return { ...state, model: action.model }
    case "effort-set":
      return { ...state, effort: action.effort }
    case "output-style-set":
      return { ...state, outputStyle: action.style }
    case "permission-mode-set":
      return { ...state, permissionMode: action.mode }
    case "mcp-pending":
      return { ...state, mcpPending: action.pending, mcpAction: action.pending ? action.action : state.mcpAction?.done ? state.mcpAction : undefined, error: action.pending ? undefined : state.error }
    case "mcp-result":
      return { ...state, mcpPending: false, mcpAction: action.action }
    case "mcp-result-clear":
      return state.mcpAction === action.action ? { ...state, mcpAction: undefined } : state
    case "control":
      if (action.payload.kind === "settings") return { ...state, cliSettings: action.payload.settings }
      if (action.payload.kind === "mcp_status") return { ...state, mcpServers: action.payload.servers, mcpConfigRevision: action.payload.configRevision }
      if (action.payload.kind === "commands") return { ...state, commands: action.payload.commands }
      if (action.payload.kind === "initialize") {
        return {
          ...state,
          models: action.payload.models,
          providers: action.payload.providers ?? [],
          commands: action.payload.commands,
          terminalCommands: action.payload.terminalCommands ?? [],
          account: action.payload.account ?? state.account,
        }
      }
      if (action.payload.kind === "provider") {
        return {
          ...state,
          models: action.payload.models,
          providers: action.payload.providers,
          account: action.payload.account ?? state.account,
          model: action.payload.model ?? state.model,
          ...(action.payload.effort !== undefined ? { effort: action.payload.effort ?? undefined } : {}),
          providerPending: false,
          providerError: undefined,
        }
      }
      return { ...state, contextUsage: action.payload.usage, contextLoading: false, contextError: undefined, contextUpdatedAt: Date.now() }
    case "agent-batch": {
      let next = state
      for (const message of action.messages) next = reducer(next, { type: "agent", message })
      return next
    }
    case "agent": {
      if (action.at === undefined) return applyAgentMessage(state, action.message)
      const deliveryOrder = (state.deliveryOrder ?? 0) + 1
      const next = applyAgentMessage(state, action.message, action.at, deliveryOrder)
      return next === state ? state : { ...next, deliveryOrder }
    }
  }
}

function applyAgentMessage(state: AgentState, m: AgentMessage, at?: number, deliveryOrder?: number): AgentState {
  if ("parent_tool_use_id" in m && m.parent_tool_use_id) {
    const id = m.parent_tool_use_id
    const task = state.tasks.find((t) => t.id === id || t.toolUseId === id) ?? { id, toolUseId: id, description: "Subagent", status: "running" as const, turns: [] }
    const child = applyAgentMessage({ ...initialState, turns: task.turns }, { ...m, parent_tool_use_id: null } as AgentMessage, at)
    return { ...state, tasks: [...state.tasks.filter((t) => t !== task), { ...task, turns: child.turns }] }
  }

  switch (m.type) {
    case "system":
      if (m.subtype === "elicitation_complete") return { ...state, notice: `${m.mcp_server_name} authorization completed`, elicitations: state.elicitations.map(request => request.mcp_server_name === m.mcp_server_name && request.elicitation_id === m.elicitation_id ? { ...request, completed: true } : request) }
      if (m.subtype === "hook_started" || m.subtype === "hook_progress" || m.subtype === "hook_response") {
        const id = `hook:${m.hook_id}`
        const existing = findTool(state.turns, id)
        const block: ToolBlock = {
          ...existing,
          kind: "tool", id, name: "Hook",
          input: { hook_name: m.hook_name, hook_event: m.hook_event },
          partialJson: "",
          status: m.subtype !== "hook_response" ? "running" : m.outcome === "error" ? "error" : m.outcome === "cancelled" ? "stopped" : "done",
          output: m.output || [m.stdout, m.stderr].filter(Boolean).join("\n") || existing?.output,
          exitCode: m.exit_code ?? existing?.exitCode,
          startedAt: existing?.startedAt ?? Date.now(),
          endedAt: m.subtype === "hook_response" ? Date.now() : undefined,
        }
        return { ...state, turns: existing
          ? state.turns.map(turn => turn.role === "assistant" && turn.blocks.includes(existing) ? { ...turn, blocks: turn.blocks.map(b => b === existing ? block : b) } : turn)
          : appendNotice(state.turns, block) }
      }
      if (m.subtype === "task_started" || m.subtype === "task_progress" || m.subtype === "task_notification") {
        const existing = state.tasks.find((t) => t.id === m.task_id || (m.tool_use_id !== undefined && (t.id === m.tool_use_id || t.toolUseId === m.tool_use_id)))
        const task: AgentTask = {
          id: m.task_id,
          taskType: m.task_type ?? existing?.taskType,
          toolUseId: m.tool_use_id ?? existing?.toolUseId,
          description: m.description ?? existing?.description ?? "Background task",
          status: m.subtype === "task_started" ? "running" : m.status === "unknown" && existing && ["completed", "failed", "stopped"].includes(existing.status) ? existing.status : m.status ?? existing?.status ?? "running",
          summary: m.summary ?? existing?.summary,
          outputFile: m.output_file ?? existing?.outputFile,
          lastTool: m.last_tool_name ?? existing?.lastTool,
          usage: m.usage ?? existing?.usage,
          turns: m.status === "completed" || m.status === "failed" || m.status === "stopped"
            ? settlePending(existing?.turns ?? [], "stopped")
            : existing?.turns ?? [],
        }
        let turns = state.turns
        const isAgent = !task.taskType || task.taskType === "local_agent" || task.taskType === "remote_agent" || task.taskType === "in_process_teammate"
        if (isAgent && (m.subtype === "task_started" || m.subtype === "task_notification" && task.status !== "unknown" && task.status !== existing?.status)) {
          const id = `subagent:${m.uuid ?? `${task.id}:${task.status}`}`
          if (!turns.some(turn => turn.role === "assistant" && turn.blocks.some(block => block.kind === "subagent" && block.id === id)))
            turns = appendNotice(turns, { kind: "subagent", id, taskId: task.id, description: task.description, status: task.status })
        }
        return { ...state, turns, tasks: [...state.tasks.filter((t) => t !== existing), task] }
      }
      if (m.subtype === "compact_boundary") return { ...state, turns: updateCompaction(state.turns, "done", m.compact_metadata.trigger, m.compact_metadata.pre_tokens) }
      if (m.subtype === "informational") return m.tag === "auto_compact_window" || m.tag === "rejected_images" || m.tag === "side_chat_mode" || m.tag === "peer_message" ? { ...state, turns: appendNotice(state.turns, { kind: "notice", text: m.content, level: m.level === "warning" ? "warning" : "notice" }) } : state
      if (m.subtype === "api_retry") return { ...state, turns: appendNotice(settleRetry(state.turns), { kind: "retry", attempt: m.attempt, maxRetries: m.max_retries, delayMs: m.retry_delay_ms, errorStatus: m.error_status }) }
      if (m.subtype === "status") return { ...state, permissionMode: m.permissionMode ?? state.permissionMode, turns: m.status === "compacting" ? updateCompaction(state.turns, "running") : state.turns }
      if (m.subtype === "session_state_changed" && m.state === "idle") return { ...state, busy: false, activePromptId: undefined, turns: settlePending(state.turns, "stopped") }
      if (m.subtype !== "init") return state
      return {
        ...state,
        sessionId: m.session_id,
        model: m.model,
        permissionMode: m.permissionMode,
      }

    case "rate_limit_event":
      return { ...state, rateLimit: m.rate_limit_info.status === "allowed" ? undefined : m.rate_limit_info }

    case "tool_progress": {
      for (let t = state.turns.length - 1; t >= 0; t--) {
        const turn = state.turns[t]!
        if (turn.role !== "assistant") continue
        for (let b = turn.blocks.length - 1; b >= 0; b--) {
          const block = turn.blocks[b]!
          if (block.kind === "tool" && block.id === m.tool_use_id) {
            if (block.status !== "running" || block.startedAt !== undefined) return state
            const nextBlocks = turn.blocks.slice()
            nextBlocks[b] = { ...block, startedAt: Date.now() - m.elapsed_time_seconds * 1000 }
            const nextTurns = state.turns.slice()
            nextTurns[t] = { ...turn, blocks: nextBlocks }
            return { ...state, turns: nextTurns }
          }
        }
      }
      return state
    }

    case "stream_event": {
      let turns = applyStreamEvent(settleRetry(state.turns), m.event, at, deliveryOrder)
      const index = streamingIndex(turns)
      const turn = index === -1 ? undefined : turns[index] as Extract<Turn, { role: "assistant" }>
      if (m.event.type === "content_block_stop" && turn?.pendingAssistant)
        turns = finalizeAssistant(turns, turn.pendingAssistant.content, turn.pendingAssistant.messageId, at ?? turn.pendingAssistant.at, deliveryOrder)
      return { ...state, turns }
    }

    case "assistant": {
      if (!m.message.content.some(block => block.type === "text" || block.type === "thinking" || block.type === "tool_use")) return state
      const turns = settleRetry(state.turns)
      const index = streamingIndex(turns)
      const turn = index === -1 ? undefined : turns[index] as Extract<Turn, { role: "assistant" }>
      // The CLI yields a canonical block before forwarding its indexed stop event.
      if (turn && m.message.id && turn.messageId === m.message.id && m.message.content.length === 1 && turn.stoppedStreamIndex === undefined) {
        const block = m.message.content[0]!
        return { ...state, turns: turns.map((current, i) => i !== index ? current : { ...turn,
          pendingAssistant: { content: m.message.content, messageId: m.message.id!, at },
          blocks: turn.blocks.map(prior => block.type === "tool_use" && prior.kind === "tool" && prior.id === block.id ? { ...prior, input: block.input, partialJson: "" } : prior),
        }) }
      }
      return { ...state, turns: finalizeAssistant(turns, m.message.content, m.message.id, at, deliveryOrder) }
    }

    case "user":
      if (typeof m.message.content === "string") return state
      return { ...state, turns: applyToolResults(state.turns, m.message.content, m.tool_use_result, at) }

    case "result": {
      const error = m.is_error && !state.stopping ? m.errors?.join("\n") || m.result || `Agent failed (${m.subtype})` : undefined
      const turns = stampTurn(settlePending(completeResult(state.stopping || error ? markCutOff(state.turns) : state.turns, m.result, at, deliveryOrder, state.activePromptId), "stopped"), m.duration_ms, state.stopping, error)
      return {
        ...state,
        busy: false,
        activePromptId: undefined,
        stopping: false,
        error,
        logs: m.is_error && m.errors?.length ? [...state.logs, ...m.errors].slice(-MAX_LOGS) : state.logs,
        turns,
        result: {
          durationMs: m.duration_ms,
          costUsd: m.total_cost_usd,
          isError: m.is_error && !state.stopping,
          interrupted: state.stopping,
        },
      }
    }

    case "control_request":
      if (m.request.subtype === "elicitation") return { ...state, elicitations: [...state.elicitations, { ...(m.request as ElicitationRequest), requestId: m.request_id }] }
      if (m.request.subtype !== "can_use_tool") return { ...state, error: `Unsupported agent request: ${m.request.subtype}` }
      return {
        ...state,
        permissions: [...state.permissions, toPermission(m.request_id, m.request as PermissionRequest)],
      }

    case "control_cancel_request":
      return { ...state, permissions: state.permissions.filter((p) => p.requestId !== m.request_id), elicitations: state.elicitations.filter((p) => p.requestId !== m.request_id) }

    default:
      return state
  }
}

function toPermission(requestId: string, req: PermissionRequest): Permission {
  return {
    requestId,
    toolUseId: req.tool_use_id,
    toolName: req.tool_name,
    input: req.input,
    title: req.title,
    allowLabel: req.allow_label,
    description: req.description,
    decisionReason: req.decision_reason,
    suggestions: req.permission_suggestions ?? [],
  }
}

// Index of the assistant turn currently receiving stream deltas, or -1. A steering
// message lands after the turn that is still streaming, so look past trailing user turns.
function streamingIndex(turns: Turn[]): number {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    if (turn.role === "assistant") return turn.streaming ? i : -1
  }
  return -1
}

function withAssistant(turns: Turn[], index: number, update: (blocks: Block[]) => Block[]): Turn[] {
  const next = [...turns]
  const turn = next[index]
  if (turn?.role === "assistant") next[index] = { ...turn, blocks: update(turn.blocks) }
  return next
}

function isStreamBlock(block: Block): boolean {
  return block.kind === "text" || block.kind === "thinking" || (block.kind === "tool" && block.name !== "Hook")
}

function applyStreamEvent(turns: Turn[], event: StreamEvent, at?: number, deliveryOrder?: number): Turn[] {
  let index = streamingIndex(turns)
  let next = turns

  if (event.type === "message_start") return [...closeStreaming(turns), { role: "assistant", id: stableAssistantId(turns, event.message.id), messageId: event.message.id, blocks: [], streaming: true, startedAt: Date.now() }]
  if (event.type === "message_stop") return closeStreaming(turns, at, deliveryOrder)

  if (event.type === "content_block_start") {
    const block = event.content_block
    if (block.type !== "text" && block.type !== "thinking" && block.type !== "tool_use") return turns
    if (index === -1) {
      next = [...turns, { role: "assistant", id: crypto.randomUUID(), blocks: [], streaming: true, startedAt: Date.now() }]
      index = next.length - 1
    }
    const created: Block =
      block.type === "text"
        ? { kind: "text", text: "", done: false, startedAt: Date.now() }
        : block.type === "thinking"
          ? { kind: "thinking", text: "", done: false, startedAt: Date.now() }
          : { kind: "tool", id: block.id, name: block.name, input: {}, partialJson: "", status: "running", startedAt: Date.now() }
    return withAssistant(next, index, (blocks) => [...blocks, { ...created, streamIndex: event.index }])
  }

  if (index === -1) return turns

  if (event.type === "content_block_delta") {
    const delta = event.delta
    const currentTurn = next[index] as Extract<Turn, { role: "assistant" }>
    const blocks = currentTurn.blocks
    let lastIndex = blocks.length - 1
    if (event.index === undefined) {
      while (lastIndex >= 0 && !isStreamBlock(blocks[lastIndex]!)) lastIndex--
    } else {
      while (lastIndex >= 0) {
        const blk = blocks[lastIndex]!
        if (isStreamBlock(blk) && "streamIndex" in blk && blk.streamIndex === event.index) break
        lastIndex--
      }
    }
    const last = blocks[lastIndex]
    if (!last) return next
    let updated: Block | undefined
    if (delta.type === "text_delta" && last.kind === "text") updated = { ...last, text: last.text + delta.text }
    else if (delta.type === "thinking_delta" && last.kind === "thinking") updated = { ...last, text: last.text + delta.thinking }
    else if (delta.type === "input_json_delta" && last.kind === "tool") updated = { ...last, partialJson: last.partialJson + delta.partial_json }
    if (!updated) return next
    const nextBlocks = blocks.slice()
    nextBlocks[lastIndex] = updated
    const nextTurns = next.slice()
    nextTurns[index] = { ...currentTurn, blocks: nextBlocks }
    return nextTurns
  }

  if (event.type === "content_block_stop") {
    const currentTurn = next[index] as Extract<Turn, { role: "assistant" }>
    const blocks = currentTurn.blocks
    let lastIndex = blocks.length - 1
    if (event.index === undefined) {
      while (lastIndex >= 0 && !isStreamBlock(blocks[lastIndex]!)) lastIndex--
    } else {
      while (lastIndex >= 0) {
        const blk = blocks[lastIndex]!
        if (isStreamBlock(blk) && "streamIndex" in blk && blk.streamIndex === event.index) break
        lastIndex--
      }
      if (lastIndex === -1) return turns
    }
    const last = blocks[lastIndex]
    const nextBlocks = last && (last.kind === "thinking" || last.kind === "text")
      ? (() => { const copy = blocks.slice(); copy[lastIndex] = last.kind === "text" ? { ...last, done: true, sentAt: last.sentAt ?? at, deliveryOrder: last.deliveryOrder ?? deliveryOrder } : { ...last, done: true }; return copy })()
      : blocks
    const nextTurns = next.slice()
    nextTurns[index] = { ...currentTurn, blocks: nextBlocks, stoppedStreamIndex: event.index }
    return nextTurns
  }

  return turns
}

// The complete assistant message is authoritative: it replaces whatever the
// stream accumulated, and keeps tool results that already arrived.
function finalizeAssistant(turns: Turn[], content: ContentBlock[], messageId?: string, at?: number, deliveryOrder?: number): Turn[] {
  content = content.filter(block => block.type === "text" || block.type === "thinking" || block.type === "tool_use")
  if (!content.length) return turns
  const index = streamingIndex(turns)
  const open = turns[index]
  if (messageId && (index === -1 || (open?.role === "assistant" && open.messageId && open.messageId !== messageId))) {
    const prior = turns.findLastIndex(turn => turn.role === "assistant" && turn.messageId === messageId)
    if (prior !== -1) {
      // A late canonical block must not replace a newer stream or duplicate text already delivered.
      const unseen = content.filter(block => !hasDelivered(turns, messageId, block))
      if (!unseen.length) return turns
      if (index !== -1) {
        const original = turns[prior] as Extract<Turn, { role: "assistant" }>
        const [extra] = finalizeAssistant([], unseen, messageId, at, deliveryOrder)
        if (extra?.role !== "assistant") return turns
        const next = turns.slice()
        next[prior] = { ...original, blocks: [...original.blocks, ...extra.blocks] }
        return next
      }
      content = unseen
    }
  }
  const currentBlocks = index !== -1 ? (turns[index] as Extract<Turn, { role: "assistant" }>).blocks : []
  const currentTurn = index !== -1 ? turns[index] as Extract<Turn, { role: "assistant" }> : undefined
  const single = messageId && currentTurn?.messageId === messageId && content.length === 1 ? content[0]! : undefined
  // A confirmed tool replaces its own streamed block: another block (an empty text, say) may have stopped since it opened.
  const ownTool = single?.type === "tool_use" ? currentBlocks.findIndex(block => block.kind === "tool" && block.id === single.id) : -1
  const target = ownTool !== -1 ? ownTool
    : single && currentTurn!.stoppedStreamIndex !== undefined
      ? currentBlocks.findIndex(block => isStreamBlock(block) && "streamIndex" in block && block.streamIndex === currentTurn!.stoppedStreamIndex) : -1
  const streamedBlocks = target === -1 ? currentBlocks.filter(isStreamBlock) : [currentBlocks[target]!]
  let blockIndex = 0
  const blocks: Block[] = content.flatMap((block): Block[] => {
    const prior = streamedBlocks[blockIndex++]
    if (block.type === "text") return [{ kind: "text", text: block.text, done: true, streamIndex: prior && "streamIndex" in prior ? prior.streamIndex : undefined, startedAt: prior?.kind === "text" ? prior.startedAt : undefined, sentAt: (prior?.kind === "text" ? prior.sentAt : undefined) ?? at, deliveryOrder: (prior?.kind === "text" ? prior.deliveryOrder : undefined) ?? deliveryOrder }]
    if (block.type === "thinking") return [{
      kind: "thinking",
      text: block.thinking,
      done: true,
      streamIndex: prior && "streamIndex" in prior ? prior.streamIndex : undefined,
      startedAt: prior?.kind === "thinking" ? prior.startedAt : undefined,
    }]
    if (block.type === "tool_use") {
      const existing = findTool(turns, block.id)
      return [
        {
          kind: "tool",
          id: block.id,
          name: block.name,
          input: block.input,
          partialJson: "",
          streamIndex: existing?.streamIndex,
          status: existing?.status ?? "running",
          output: existing?.output,
          rawResult: existing?.rawResult,
          images: existing?.images,
          exitCode: existing?.exitCode,
          interrupted: existing?.interrupted,
          startedAt: existing?.startedAt,
          endedAt: existing?.endedAt,
          sentAt: existing?.sentAt ?? at,
        },
      ]
    }
    return []
  })

  if (target !== -1 && currentTurn) return turns.map((turn, i) => i === index ? { ...currentTurn, stoppedStreamIndex: undefined, pendingAssistant: undefined, blocks: currentBlocks.map((block, b) => b === target ? blocks[0]! : block) } : turn)

  if (index !== -1) {
    const next = [...turns]
    const current = turns[index] as Extract<Turn, { role: "assistant" }>
    let replacement = 0
    const merged = current.blocks.flatMap((block): Block[] => {
      if (!isStreamBlock(block)) return [block]
      return replacement < blocks.length ? [blocks[replacement++]!] : []
    })
    merged.push(...blocks.slice(replacement))
    next[index] = {
      role: "assistant",
      id: current.id,
      messageId: current.messageId ?? messageId,
      blocks: merged,
      streaming: false,
      startedAt: current.startedAt,
      durationMs: current.durationMs,
      interrupted: current.interrupted,
    }
    return next
  }
  return [...turns, { role: "assistant", id: stableAssistantId(turns, messageId), messageId, blocks, streaming: false }]
}

function hasDelivered(turns: Turn[], messageId: string, block: ContentBlock): boolean {
  return turns.some(turn => turn.role === "assistant" && turn.messageId === messageId && containsBlock(turn.blocks, block))
}

function containsBlock(blocks: Block[], block: ContentBlock): boolean {
  return blocks.some(prior =>
    block.type === "tool_use" ? prior.kind === "tool" && prior.id === block.id
      : block.type === "text" ? prior.kind === "text" && prior.text === block.text
        : block.type === "thinking" && prior.kind === "thinking" && prior.text === block.thinking)
}

type ToolResult = Extract<ContentBlock, { type: "tool_result" }>

function resolvedTool(tool: ToolBlock, result: ToolResult, fallback: unknown, at: number | undefined, endedAt: number | undefined): ToolBlock {
  const rawResult = result.tool_use_result ?? fallback
  const content = splitToolContent(result.content, rawResult)
  return {
    ...tool, ...content, rawResult, endedAt, sentAt: at ?? tool.sentAt,
    status: content.interrupted ? "stopped" : result.is_error ? "error" : "done",
  }
}

function applyToolResults(turns: Turn[], content: ContentBlock[], toolUseResult?: unknown, at?: number): Turn[] {
  const results = new Map<string, ToolResult>()
  for (const block of content) if (block.type === "tool_result" && !results.has(block.tool_use_id)) results.set(block.tool_use_id, block)
  if (!results.size) return turns
  let next = turns
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!
    if (turn.role !== "assistant") continue
    let blocks = turn.blocks
    for (let j = 0; j < blocks.length; j++) {
      const tool = blocks[j]!
      if (tool.kind !== "tool") continue
      const result = results.get(tool.id)
      if (!result) continue
      if (blocks === turn.blocks) blocks = blocks.slice()
      blocks[j] = resolvedTool(tool, result, toolUseResult, at, Date.now())
    }
    if (blocks === turn.blocks) continue
    if (next === turns) next = turns.slice()
    next[i] = { ...turn, blocks }
  }
  return next
}

function appendNotice(turns: Turn[], block: Block): Turn[] {
  const last = turns.at(-1)
  if (last?.role === "assistant") return [...turns.slice(0, -1), { ...last, blocks: [...last.blocks, block] }]
  return [...turns, { role: "assistant", id: crypto.randomUUID(), streaming: false, blocks: [block] }]
}

function updateCompaction(turns: Turn[], status: CompactionBlock["status"], trigger?: CompactionBlock["trigger"], preTokens?: number): Turn[] {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    if (turn.role === "user") break
    if (turn.role !== "assistant") continue
    if (turn.blocks.some(b => b.kind === "compaction" && b.status === "running")) return turns.map((t, index) => index === i ? { ...turn, blocks: turn.blocks.map(b => b.kind === "compaction" && b.status === "running" ? { ...b, status, trigger, preTokens } : b) } : t)
  }
  return appendNotice(turns, { kind: "compaction", status, trigger, preTokens, startedAt: status === "running" ? Date.now() : undefined })
}

function settleRetry(turns: Turn[]): Turn[] {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    if (turn.role === "user") break
    if (turn.role === "assistant" && turn.blocks.some(b => b.kind === "retry" && !b.done)) {
      const next = [...turns]
      next[i] = { ...turn, blocks: turn.blocks.map(b => b.kind === "retry" ? { ...b, done: true } : b) }
      return next
    }
  }
  return turns
}

function settlePending(turns: Turn[], status: "unknown" | "stopped", stampEndedAt = true): Turn[] {
  // Preserve settled turn identities so MessageList can reuse completed replies.
  let next = turns
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!
    if (turn.role !== "assistant") continue
    let blocks = turn.blocks
    for (let j = 0; j < blocks.length; j++) {
      const block = blocks[j]!
      let updated: Block
      if ((block.kind === "thinking" || block.kind === "text" || block.kind === "retry") && !block.done) {
        updated = { ...block, done: true }
      } else if (block.kind === "tool" && (block.status === "running" || block.status === "unknown")) {
        updated = stampEndedAt ? { ...block, status, endedAt: Date.now() } : { ...block, status }
      } else if (block.kind === "compaction" && (block.status === "running" || block.status === "unknown")) {
        updated = { ...block, status }
      } else continue
      if (blocks === turn.blocks) blocks = blocks.slice()
      blocks[j] = updated
    }
    if (blocks === turn.blocks && !turn.streaming && !turn.pendingAssistant && turn.stoppedStreamIndex === undefined) continue
    if (next === turns) next = turns.slice()
    next[i] = { ...turn, streaming: false, pendingAssistant: undefined, stoppedStreamIndex: undefined, blocks }
  }
  return next
}

// Closing a stream marks its text done, so text still being written has to be told apart first.
function markCutOff(turns: Turn[]): Turn[] {
  const index = streamingIndex(turns)
  const turn = turns[index]
  if (turn?.role !== "assistant" || !turn.blocks.some(block => block.kind === "text" && !block.done)) return turns
  const next = turns.slice()
  next[index] = { ...turn, blocks: turn.blocks.map(block => block.kind === "text" && !block.done ? { ...block, cutOff: true } : block) }
  return next
}

function closeStreaming(turns: Turn[], at?: number, deliveryOrder?: number): Turn[] {
  const index = streamingIndex(turns)
  if (index === -1) return turns
  const next = [...turns]
  const turn = next[index] as Turn & { role: "assistant" }
  next[index] = {
    ...turn,
    streaming: false,
    pendingAssistant: undefined,
    stoppedStreamIndex: undefined,
    blocks: turn.blocks.map((b) =>
      b.kind === "text" ? { ...b, done: true, sentAt: b.sentAt ?? at, deliveryOrder: b.deliveryOrder ?? deliveryOrder } : b.kind === "thinking" ? { ...b, done: true } : b,
    ),
  }
  return next
}

export const AGENT_EXITED_MID_TURN = "Agent exited before completing this turn"

function stampTurn(turns: Turn[], durationMs?: number, interrupted = false, error?: string): Turn[] {
  const closed = closeStreaming(turns)
  if (!closed.length) return closed
  const turn = closed.at(-1)!
  if (turn.role === "user") {
    return [
      ...closed,
      {
        role: "assistant",
        id: crypto.randomUUID(),
        blocks: [],
        streaming: false,
        durationMs,
        interrupted,
        error,
      },
    ]
  }
  const next = closed === turns ? turns.slice() : closed
  // A live API failure arrives both as the turn's last text and as the result error; show it once, as the error.
  const last = turn.blocks.at(-1)
  const echoed = error !== undefined && last?.kind === "text" && last.text.trim() === error.trim()
  next[next.length - 1] = {
    ...turn,
    ...(echoed && { blocks: turn.blocks.slice(0, -1) }),
    durationMs,
    interrupted,
    error,
    incomplete: false,
  }
  return next
}

function findTool(turns: Turn[], id: string): ToolBlock | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    if (turn.role !== "assistant") continue
    for (let b = turn.blocks.length - 1; b >= 0; b--) {
      const blk = turn.blocks[b]!
      if (blk.kind === "tool" && blk.id === id) return blk
    }
  }
  return undefined
}

function stringifyContent(content: unknown): string {
  if (typeof content === "string") return content
  if (typeof content === "object" && content !== null && "text" in content) return String(content.text)
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === "object" && part !== null && "text" in part ? String(part.text) : JSON.stringify(part),
      )
      .join("\n")
  }
  return JSON.stringify(content, null, 2)
}

function splitToolContent(content: unknown, toolUseResult?: unknown): {
  output?: string
  images?: ImageBlock[]
  exitCode?: number
  interrupted?: boolean
} {
  const parts = Array.isArray(content) ? content : [content]
  const images: ImageBlock[] = []
  const textParts: unknown[] = []
  for (const part of parts) {
    if (part?.type === "image" && part.source !== null && typeof part.source === "object") images.push(part)
    else textParts.push(part)
  }
  const result = typeof toolUseResult === "object" && toolUseResult !== null ? toolUseResult as Record<string, unknown> : undefined
  const stdout = typeof result?.stdout === "string" ? result.stdout : ""
  const stderr = typeof result?.stderr === "string" ? result.stderr : ""
  const fallback = [stdout, stderr].filter((value) => value.trim()).join("\n")
  const output = textParts.length > 0
    ? stringifyContent(textParts.length === 1 ? textParts[0] : textParts)
    : fallback || undefined
  const exitCode = typeof result?.exitCode === "number"
    ? result.exitCode
    : typeof result?.exit_code === "number"
      ? result.exit_code
      : undefined
  return {
    output: output?.trim() ? output : undefined,
    images: images.length ? images : undefined,
    exitCode,
    interrupted: result?.interrupted === true,
  }
}

function userTurn(id: string, content: UserContent, sentAt?: number, deliveryOrder?: number): Turn {
  return { role: "user", id, sentAt, deliveryOrder, text: typeof content === "string" ? content : content.filter((b) => b.type === "text").map((b) => b.text).join("\n"), images: typeof content === "string" ? undefined : content.filter((b): b is ImageBlock => b.type === "image") }
}

function completeResult(turns: Turn[], result?: string, at?: number, deliveryOrder?: number, activePromptId?: string): Turn[] {
  const closed = closeStreaming(turns, at, deliveryOrder)
  if (!result?.trim()) return closed
  const boundary = closed.findLastIndex(turn => turn.role === "user")
  const active = closed.findLastIndex(turn => turn.role === "user" && turn.id === activePromptId)
  const beforeSteer = active >= 0 && active < boundary ? closed.slice(active + 1, boundary) : []
  const earlierIds = new Set(beforeSteer.flatMap(turn => turn.role === "assistant" && turn.messageId ? [turn.messageId] : []))
  const replies = closed.slice(boundary + 1).filter((turn): turn is Extract<Turn, { role: "assistant" }> => turn.role === "assistant")
  const hasAnswer = replies.some(turn => !earlierIds.has(turn.messageId ?? "") && turn.blocks.some(block => block.kind === "text" && block.text.trim()))
  // A result can be the only final answer after steering. Ignore old progress text unless
  // this payload actually repeats the last reply sent in the same run.
  const priorText = [...beforeSteer, ...replies.filter(turn => earlierIds.has(turn.messageId ?? ""))]
    .flatMap(turn => turn.role === "assistant" ? turn.blocks : [])
    .findLast(block => block.kind === "text" && block.text.trim())
  if (hasAnswer || (priorText?.kind === "text" && priorText.text.trim() === result.trim())) return closed
  return [...closed, { role: "assistant", id: crypto.randomUUID(), blocks: [{ kind: "text", text: result, done: true, sentAt: at, deliveryOrder }], streaming: false }]
}
