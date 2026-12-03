import { afterAll, expect, test } from "bun:test"
import { appendFileSync, mkdtempSync, mkdirSync, statSync, writeFileSync, rmSync, symlinkSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { readTranscriptForLoad, sanitizePath } from "../../src/utils/sessionStoragePortable"
import { agentMessage } from "../server/agents"
import { findTurnUserMessage, loadHistory, listSessions, renameSession, transcriptPath } from "../server/sessions"
import { initialState, reducer } from "../src/agent/reducer"
import { parseAuthorizationCode } from "../src/agent/useAgent"
import { MessageList } from "../src/components/MessageList"
import { Markdown } from "../src/components/Markdown"
import { ToolCard } from "../src/components/ToolCard"
import { migrateAppearance } from "../src/lib/appearanceMigration"
import { CONTENT_SAME_AS_UI, SYSTEM_DEFAULT_FONT } from "../src/lib/fontFamily"

const config = mkdtempSync(join(tmpdir(), "noa-gui-agent-test-"))
const originalConfig = process.env.CLAUDE_CONFIG_DIR
process.env.CLAUDE_CONFIG_DIR = config
afterAll(() => {
  if (originalConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfig
  rmSync(config, { recursive: true, force: true })
})
function transcript(cwd: string, entries: object[]) {
  const id = crypto.randomUUID()
  const dir = join(config, "projects", sanitizePath(cwd))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.jsonl`), entries.map((entry) => JSON.stringify({ cwd, ...entry })).join("\n") + "\n")
  return id
}
test("history preserves identical blocks at distinct transcript positions", async () => {
  const cwd = "/private/tmp/repeated-content-blocks"
  const id = transcript(cwd, [
    { type: "user", uuid: "u", parentUuid: null, message: { content: "Repeat" } },
    { type: "assistant", uuid: "a", parentUuid: "u", message: { id: "m", content: [{ type: "text", text: "same" }] } },
    { type: "assistant", uuid: "b", parentUuid: "a", message: { id: "m", content: [{ type: "text", text: "same" }] } },
  ])
  expect((await loadHistory(cwd, id))?.[1]).toMatchObject({ kind: "agent", message: { message: { content: [{ type: "text", text: "same" }, { type: "text", text: "same" }] } } })
})

test("history_latest folds an idle Personal journal to the latest history page and keeps updated model/mode", async () => {
  const cwd = "/private/tmp/noa-personal-fold"
  const id = transcript(cwd, [
    { type: "user", uuid: "u", parentUuid: null, message: { content: "hello" } },
    { type: "assistant", uuid: "a", parentUuid: "u", message: { id: "m", content: [{ type: "text", text: "hi" }] } },
  ])
  const init = { kind: "agent", message: { type: "system", subtype: "init", session_id: id, model: "old-model", permissionMode: "default" } }
  const sent: any[] = []
  const run: any = { personal: true, sessionId: id, cwd, model: "new-model", mode: "acceptEdits", historyReady: Promise.resolve(), initEnvelope: init, journal: [init, ...Array.from({ length: 200 }, (_, i) => ({ kind: "log", text: String(i) }))], queue: [], clients: new Set(), waiting: new Set(), activeTasks: new Set(), busy: false }
  const socket: any = { readyState: 1, data: { run }, send: (raw: string) => sent.push(JSON.parse(raw)) }
  await agentMessage(socket, JSON.stringify({ type: "history_latest" }))
  expect(run.journal.map((entry: any) => entry.kind === "agent" ? entry.message.subtype : entry.kind)).toEqual(["init", "history", "queue"])
  expect(run.journal[0]).toMatchObject({ kind: "agent", message: { subtype: "init", model: "new-model", permissionMode: "acceptEdits" } })
  expect(sent).toMatchObject([{ kind: "history", items: [{ kind: "user", text: "hello" }, { kind: "agent" }] }])
})

test("history_latest waits for turn settlement and concurrent journal fold before replying", async () => {
  const cwd = "/private/tmp/noa-personal-fold-race"
  const id = transcript(cwd, [
    { type: "user", uuid: "u", parentUuid: null, message: { content: "hello" } },
    { type: "assistant", uuid: "a", parentUuid: "u", message: { id: "m", content: [{ type: "text", text: "hi" }] } },
  ])
  const init = { kind: "agent", message: { type: "system", subtype: "init", session_id: id, model: "m", permissionMode: "acceptEdits" } }
  const sent: any[] = []
  let releaseFold!: () => void
  const foldPending = new Promise<void>((resolve) => { releaseFold = resolve })
  const run: any = {
    personal: true,
    sessionId: id,
    cwd,
    historyReady: Promise.resolve(),
    initEnvelope: init,
    journal: [init, ...Array.from({ length: 200 }, (_, i) => ({ kind: "log", text: String(i) }))],
    queue: [],
    clients: new Set(),
    waiting: new Set(),
    activeTasks: new Set(),
    busy: true,
    turnSucceeded: true,
    journalFoldPending: foldPending,
  }
  const socket: any = { readyState: 1, data: { run }, send: (raw: string) => sent.push(JSON.parse(raw)) }
  const request = agentMessage(socket, JSON.stringify({ type: "history_latest" }))
  setTimeout(() => {
    run.busy = false
    run.journal = [init, { kind: "history", items: [], before: 0 }, { kind: "queue", messages: [] }]
    run.journalFoldPending = undefined
    releaseFold()
  }, 30)
  await request
  expect(sent).toMatchObject([{ kind: "history", items: [{ kind: "user", text: "hello" }, { kind: "agent" }] }])
})

test("readTranscriptForLoad with keepPreCompact strips stale attribution snapshots while preserving pre-compact entries", async () => {
  const file = join(config, "attr-snap-strip.jsonl")
  // Real CLI transcripts emit `"type":"attribution-snapshot"` as the first JSON key.
  const lines = [
    JSON.stringify({ type: "user", uuid: "u1", parentUuid: null, message: { content: "before" } }),
    JSON.stringify({ type: "attribution-snapshot", messageId: "a1", files: { a: "x".repeat(4096) } }),
    JSON.stringify({ type: "attribution-snapshot", messageId: "a2", files: { b: "y".repeat(4096) } }),
    JSON.stringify({ type: "system", subtype: "compact_boundary", uuid: "b1", parentUuid: null, logicalParentUuid: "u1", compactMetadata: { trigger: "manual" } }),
    JSON.stringify({ type: "user", uuid: "u2", parentUuid: "b1", message: { content: "after" } }),
    JSON.stringify({ type: "attribution-snapshot", messageId: "a3", files: { c: "z" } }),
  ]
  writeFileSync(file, `${lines.join("\n")}\n`)
  const scan = await readTranscriptForLoad(file, statSync(file).size, { keepPreCompact: true })
  const text = scan.postBoundaryBuf.toString("utf8")
  expect(scan.boundaryStartOffset).toBe(0)
  expect(text).toContain('"before"')
  expect(text).toContain('"after"')
  expect(text).not.toContain('"messageId":"a1"')
  expect(text).not.toContain('"messageId":"a2"')
  expect(text).toContain('"messageId":"a3"')
})

test("reducer does not reuse earlier assistant turn IDs when folding to a later history page", () => {
  let state = reducer(initialState, {
    type: "history",
    before: 0,
    items: [
      { kind: "user", id: "u1", text: "first" },
      { kind: "agent", message: { type: "assistant", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "r1" }] } } },
      { kind: "user", id: "u2", text: "second" },
      { kind: "agent", message: { type: "assistant", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "text", text: "r2" }] } } },
    ],
  })
  const firstAssistantId = state.turns[1]!.id
  state = reducer(state, {
    type: "history",
    before: 2,
    items: [
      { kind: "user", id: "u2", text: "second" },
      { kind: "agent", message: { type: "assistant", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "text", text: "r2" }] } } },
    ],
  })
  expect(state.turns).toHaveLength(2)
  expect(state.turns[1]!.id).not.toBe(firstAssistantId)
})

test("Personal history spans compactions, even past the large-transcript skip; other chats stop at the latest one", async () => {
  const entries = [
    { type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-12-01T10:00:00Z", message: { content: "before compaction" } },
    { type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-12-01T10:00:01Z", message: { id: "m1", content: [{ type: "text", text: "x".repeat(6_000_000) }] } },
    { type: "system", subtype: "compact_boundary", uuid: "b1", parentUuid: null, logicalParentUuid: "a1", timestamp: "2026-12-01T10:01:00Z", compactMetadata: { trigger: "manual" } },
    { type: "user", uuid: "s1", parentUuid: "b1", isCompactSummary: true, isVisibleInTranscriptOnly: true, timestamp: "2026-12-01T10:01:01Z", message: { content: "Summary" } },
    { type: "user", uuid: "u2", parentUuid: "s1", timestamp: "2026-12-01T10:02:00Z", message: { content: "after compaction" } },
    { type: "assistant", uuid: "a2", parentUuid: "u2", timestamp: "2026-12-01T10:02:01Z", message: { id: "m2", content: [{ type: "text", text: "ok" }] } },
  ]
  const users = (items: any[] | null) => (items ?? []).filter((item) => item.kind === "user").map((item) => item.text)
  mkdirSync(join(config, "personal"), { recursive: true })
  const personal = realpathSync(join(config, "personal"))
  expect(users(await loadHistory(personal, transcript(personal, entries)))).toEqual(["before compaction", "after compaction"])
  const coding = "/private/tmp/noa-coding-compacted"
  expect(users(await loadHistory(coding, transcript(coding, entries)))).toEqual(["after compaction"])
})

test("Personal history keeps the prefix an auto compaction summarized while preserving the recent tail", async () => {
  const at = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00Z`
  const said = (uuid: string, parentUuid: string | null, text: string, minute: number) => [
    { type: "user", uuid, parentUuid, timestamp: at(minute), message: { content: text } },
    { type: "assistant", uuid: `${uuid}-reply`, parentUuid: uuid, timestamp: at(minute + 1), message: { id: `${uuid}-m`, content: [{ type: "text", text: "ok" }] } },
  ]
  // On disk an "up_to" compaction writes only the boundary and summary; the kept tail stays where it was and the next turn continues from it.
  const entries = [
    ...said("u1", null, "summarized away", 0),
    ...said("u2", "u1-reply", "kept tail", 2),
    { type: "system", subtype: "compact_boundary", uuid: "b1", parentUuid: null, logicalParentUuid: "u2-reply", timestamp: at(4), compactMetadata: { trigger: "auto", preservedSegment: { headUuid: "u2", anchorUuid: "s1", tailUuid: "u2-reply" } } },
    { type: "user", uuid: "s1", parentUuid: "b1", isCompactSummary: true, isVisibleInTranscriptOnly: true, timestamp: at(5), message: { content: "Summary" } },
    ...said("u3", "u2-reply", "after compaction", 6),
  ]
  mkdirSync(join(config, "personal"), { recursive: true })
  const personal = realpathSync(join(config, "personal"))
  const users = (await loadHistory(personal, transcript(personal, entries)) ?? []).filter((item) => item.kind === "user").map((item: any) => item.text)
  expect(users).toEqual(["summarized away", "kept tail", "after compaction"])
})

test("long project paths use the CLI transcript directory", async () => {
  const cwd = `/private/tmp/${"a".repeat(99)}/${"b".repeat(99)}/project`
  const id = transcript(cwd, [{ type: "user", message: { content: "long path task" } }])
  expect(listSessions(cwd).map((s) => s.id)).toContain(id)
  expect((await loadHistory(cwd, id))?.[0]).toMatchObject({ kind: "user", text: "long path task" })
})
test("task history is not truncated at 50 and cached titles refresh", () => {
  const cwd = `/private/tmp/noa-many-sessions-${crypto.randomUUID()}`
  const ids = Array.from({ length: 55 }, (_, index) => transcript(cwd, [{ type: "user", message: { content: `task ${index}` } }]))
  expect(listSessions(cwd)).toHaveLength(55)

  renameSession(cwd, ids[0]!, "Cached title updated")
  const renamed = listSessions(cwd).find((session) => session.id === ids[0])
  expect(renamed?.title).toBe("Cached title updated")
})
test("history follows the latest conversation leaf instead of replaying abandoned branches", async () => {
  const cwd = "/private/tmp/branched-project"
  const id = transcript(cwd, [
    {
      type: "user",
      uuid: "root",
      parentUuid: null,
      timestamp: "2026-01-01T00:00:00Z",
      message: { content: "question" },
    },
    {
      type: "assistant",
      uuid: "old",
      parentUuid: "root",
      timestamp: "2026-01-01T00:00:01Z",
      message: { id: "old", content: [{ type: "text", text: "obsolete" }] },
    },
    {
      type: "assistant",
      uuid: "current",
      parentUuid: "root",
      timestamp: "2026-01-01T00:00:02Z",
      message: { id: "current", content: [{ type: "text", text: "current answer" }] },
    },
  ])
  const history = await loadHistory(cwd, id)
  expect(history?.length).toBe(2)
  expect(JSON.stringify(history)).toContain("current answer")
  expect(JSON.stringify(history)).not.toContain("obsolete")
})
test("turn offsets resolve the current user message in non-ASCII transcripts", () => {
  const cwd = `/private/tmp/noa-unicode-offset-${crypto.randomUUID()}`
  const id = crypto.randomUUID()
  const file = transcriptPath(cwd, id)
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, JSON.stringify({
    type: "user",
    uuid: "11111111-1111-4111-8111-111111111111",
    cwd,
    message: { content: "你好，这是第一轮🙂" },
  }) + "\n")
  const offset = statSync(file).size
  const current = "22222222-2222-4222-8222-222222222222"
  appendFileSync(file, JSON.stringify({
    type: "user",
    uuid: current,
    cwd,
    message: { content: "第二轮" },
  }) + "\n")
  expect(findTurnUserMessage(cwd, id, offset)).toBe(current)
})
test("error results retain actionable details", () => {
  const state = reducer(initialState, {
    type: "agent",
    message: {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      duration_ms: 1,
      errors: ["Provider unavailable"],
    } as any,
  })
  expect(state.error).toBe("Provider unavailable")
})
test("an API error shows once, as the turn error", async () => {
  const text = "API Error: token request failed (400): invalid_grant. Run /login to sign in again."
  let state = reducer(initialState, { type: "user-sent", id: "u1", text: "hi" })
  state = reducer(state, { type: "agent", message: { type: "assistant", message: { id: "m1", model: "<synthetic>", content: [{ type: "text", text }] } } as any })
  state = reducer(state, { type: "agent", message: { type: "result", subtype: "success", is_error: true, duration_ms: 1, result: text } as any })
  const live = state.turns.at(-1) as any
  expect(live.blocks.filter((block: any) => block.kind === "text")).toEqual([])
  expect(live.error).toBe(text)

  // A restored turn needs no result record: the transcript marks the API error itself.
  const cwd = "/private/tmp/api-error-history"
  const id = transcript(cwd, [
    { type: "user", uuid: "u", parentUuid: null, message: { content: "hi" } },
    { type: "assistant", uuid: "a", parentUuid: "u", isApiErrorMessage: true, message: { id: "m", model: "<synthetic>", content: [{ type: "text", text: `${text}\nmore` }] } },
  ])
  const restored = reducer(initialState, { type: "history", items: (await loadHistory(cwd, id))! })
  const turn = restored.turns.at(-1) as any
  expect(turn.blocks.filter((block: any) => block.kind === "text")).toEqual([])
  expect(turn.error).toBe(`${text}\nmore`)
  expect(turn.durationMs).toBeUndefined()
})
test("MCP input requests are visible until answered or cancelled", () => {
  const state = reducer(initialState, {
    type: "agent",
    message: {
      type: "control_request",
      request_id: "mcp-form",
      request: {
        subtype: "elicitation",
        mcp_server_name: "fixture",
        message: "Choose a workspace",
        requested_schema: { type: "object" },
      },
    },
  })
  expect((state as any).elicitations).toHaveLength(1)
})

test("task events and child messages share one identity", () => {
  let state = reducer(initialState, {
    type: "agent",
    message: {
      type: "system",
      subtype: "task_started",
      task_id: "agent-1",
      tool_use_id: "toolu-1",
      description: "Inspect code",
    },
  })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "assistant",
      parent_tool_use_id: "toolu-1",
      message: { content: [{ type: "text", text: "Inspection result" }] },
    },
  })
  state = reducer(state, {
    type: "agent",
    message: { type: "system", subtype: "task_notification", task_id: "agent-1", status: "completed", summary: "Done" },
  })
  expect(state.tasks).toHaveLength(1)
  expect(state.tasks[0]).toMatchObject({ id: "agent-1", toolUseId: "toolu-1", status: "completed" })
  expect(state.tasks[0]?.turns).toHaveLength(1)
})
test("CLI compact recovery preserves the retained segment", async () => {
  const cwd = "/private/tmp/compact-project"
  const id = transcript(cwd, [
    {
      type: "user",
      uuid: "old",
      parentUuid: null,
      timestamp: "2026-01-01T00:00:00Z",
      message: { content: "old root" },
    },
    {
      type: "user",
      uuid: "keep",
      parentUuid: "old",
      timestamp: "2026-01-01T00:00:01Z",
      message: { content: "retained instruction" },
    },
    {
      type: "assistant",
      uuid: "tail",
      parentUuid: "keep",
      timestamp: "2026-01-01T00:00:02Z",
      message: { content: [{ type: "text", text: "retained answer" }] },
    },
    {
      type: "system",
      subtype: "compact_boundary",
      uuid: "boundary",
      parentUuid: null,
      timestamp: "2026-01-01T00:00:03Z",
      compactMetadata: { preservedSegment: { headUuid: "keep", tailUuid: "tail", anchorUuid: "summary" } },
    },
    {
      type: "user",
      uuid: "summary",
      parentUuid: "boundary",
      timestamp: "2026-01-01T00:00:04Z",
      isCompactSummary: true,
      message: { content: "summary" },
    },
    {
      type: "user",
      uuid: "after",
      parentUuid: "summary",
      timestamp: "2026-01-01T00:00:05Z",
      message: { content: "continue" },
    },
  ])
  const history = await loadHistory(cwd, id)
  expect(JSON.stringify(history)).toContain("retained instruction")
  expect(JSON.stringify(history)).toContain("retained answer")
  expect(JSON.stringify(history)).toContain("continue")
  expect(JSON.stringify(history)).not.toContain("old root")
})

test("local slash-command output is displayed from the result envelope", () => {
  let state = reducer(initialState, { type: "user-sent", id: "command", text: "/context" })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 1,
      result: "## Context Usage\n1.8k / 1m tokens",
    } as any,
  })
  expect(JSON.stringify(state.turns)).toContain("Context Usage")
})
test("result text does not duplicate an already rendered model answer", () => {
  let state = reducer(initialState, { type: "user-sent", id: "prompt", text: "/test-skill" })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "assistant",
      parent_tool_use_id: null,
      message: { content: [{ type: "text", text: "Skill result" }] },
    },
  })
  state = reducer(state, {
    type: "agent",
    message: { type: "result", subtype: "success", is_error: false, duration_ms: 1, result: "Skill result" } as any,
  })
  expect(state.turns.filter((turn) => turn.role === "assistant")).toHaveLength(1)
})
test("steering closes the in-flight assistant before starting the steered reply", () => {
  let state = reducer(initialState, { type: "user-sent", id: "first", text: "Start" })
  state = reducer(state, {
    type: "agent",
    message: { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", content_block: { type: "text" } } },
  })
  state = reducer(state, {
    type: "agent",
    message: { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Partial" } } },
  })
  state = reducer(state, { type: "user-sent", id: "steer", text: "Steer now" })
  state = reducer(state, {
    type: "agent",
    message: { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", content_block: { type: "text" } } },
  })
  state = reducer(state, {
    type: "agent",
    message: { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Steered reply" } } },
  })
  state = reducer(state, {
    type: "agent",
    message: { type: "result", subtype: "success", is_error: false, result: "Steered reply", duration_ms: 10 },
  })
  expect(state.turns.filter((turn) => turn.role === "assistant").map((turn) => "streaming" in turn && turn.streaming)).toEqual([false, false])
})

test("tool result images are preserved without stringifying base64 into output", () => {
  let state = reducer(initialState, { type: "user-sent", id: "image-task", text: "Inspect screenshots" })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        content: [
          { type: "tool_use", id: "tool-1", name: "Read", input: { file_path: "/tmp/before.png" } },
        ],
      },
    },
  })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "user",
      parent_tool_use_id: null,
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "tool-1",
            content: [
              { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } },
              { type: "text", text: "The screenshot is valid." },
            ],
          },
        ],
      },
    },
  })
  const tool = state.turns
    .flatMap((turn) => turn.role === "assistant" ? turn.blocks : [])
    .find((block) => block.kind === "tool")
  expect(tool).toMatchObject({
    output: "The screenshot is valid.",
    images: [{ type: "image", source: { media_type: "image/png", data: "YWJj" } }],
  })
})

test("tool result metadata preserves command exit status", () => {
  let state = reducer(initialState, { type: "user-sent", id: "command-task", text: "Run tests" })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "assistant",
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "bun test" } }] },
    },
  })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "user",
      parent_tool_use_id: null,
      message: {
        content: [{
          type: "tool_result",
          tool_use_id: "tool-1",
          content: "1 failed",
          is_error: true,
          tool_use_result: { stdout: "1 failed", stderr: "", exitCode: 1, interrupted: false },
        }],
      },
    },
  })
  const tool = state.turns.flatMap((turn) => turn.role === "assistant" ? turn.blocks : []).find((block) => block.kind === "tool")
  expect(tool).toMatchObject({ output: "1 failed", exitCode: 1, status: "error" })
})

test("live tool result metadata is read from the message envelope", () => {
  let state = reducer(initialState, { type: "user-sent", id: "command-task", text: "Run tests" })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "assistant",
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "bun test" } }] },
    },
  })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "user",
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_result", tool_use_id: "tool-1", content: "1 failed", is_error: true }] },
      tool_use_result: { stdout: "1 failed", stderr: "", exitCode: 1, interrupted: false },
    },
  })
  const tool = state.turns.flatMap((turn) => turn.role === "assistant" ? turn.blocks : []).find((block) => block.kind === "tool")
  expect(tool).toMatchObject({ output: "1 failed", exitCode: 1, status: "error" })
})

test("interrupted tool results become stopped instead of failed", () => {
  let state = reducer(initialState, { type: "user-sent", id: "command-task", text: "Run tests" })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "assistant",
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "bun test" } }] },
    },
  })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "user",
      parent_tool_use_id: null,
      message: {
        content: [{
          type: "tool_result",
          tool_use_id: "tool-1",
          content: "Interrupted",
          is_error: true,
          tool_use_result: { stdout: "", stderr: "", exitCode: 130, interrupted: true },
        }],
      },
    },
  })
  const tool = state.turns.flatMap((turn) => turn.role === "assistant" ? turn.blocks : []).find((block) => block.kind === "tool")
  expect(tool).toMatchObject({ status: "stopped", interrupted: true })
  if (tool?.kind === "tool") expect(typeof tool.endedAt).toBe("number")
})

test("history hides internal transcript envelopes and interruption markers", async () => {
  const cwd = "/private/tmp/hidden-envelope-project"
  const id = transcript(cwd, [
    { type: "user", message: { content: "<system-reminder>internal policy</system-reminder>" } },
    {
      type: "user",
      message: {
        content: "<task-notification>\n<task-id>task-1</task-id>\n<summary>background finished</summary>\n</task-notification>",
      },
    },
    { type: "user", message: { content: "[Request interrupted by user for tool use]" } },
    { type: "user", message: { content: "Visible request" } },
  ])
  const history = await loadHistory(cwd, id)
  expect(history).toEqual([{ kind: "user", id: `${id}:user:3`, text: "Visible request" }])
  expect(listSessions(cwd)[0]?.title).toBe("Visible request")
})

test("history restores turn duration and interruption state", async () => {
  const cwd = "/private/tmp/turn-duration-project"
  const id = transcript(cwd, [
    { type: "user", message: { content: "Run the checks" } },
    { type: "assistant", message: { id: "answer", content: [{ type: "text", text: "Checks finished" }] } },
    { type: "user", message: { content: "[Request interrupted by user]" } },
    { type: "system", subtype: "turn_duration", durationMs: 4321 },
  ])
  expect(await loadHistory(cwd, id)).toEqual([
    { kind: "user", id: `${id}:user:0`, text: "Run the checks", images: undefined },
    {
      kind: "agent",
      messageId: "answer",
      message: {
        type: "assistant",
        message: { content: [{ type: "text", text: "Checks finished" }] },
        parent_tool_use_id: null,
      },
    },
    { kind: "turn-duration", durationMs: 4321, interrupted: true },
  ])
})

test("live results stamp duration and completion onto the final assistant message", () => {
  let state = reducer(initialState, { type: "user-sent", id: "turn", text: "Run the checks" })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_start", content_block: { type: "text" } },
    },
  })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "Done" } },
    },
  })
  state = reducer(state, {
    type: "agent",
    message: {
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 4321,
      parent_tool_use_id: null,
    },
  })
  const assistant = state.turns.find((turn) => turn.role === "assistant")
  expect(assistant).toMatchObject({
    durationMs: 4321,
    blocks: [{ kind: "text", text: "Done", done: true }],
  })
})

test("a turn duration without an assistant does not overwrite the previous turn", () => {
  let state = reducer(initialState, { type: "user-sent", id: "first", text: "First" })
  state = reducer(state, {
    type: "agent",
    message: { type: "result", subtype: "success", is_error: false, duration_ms: 1000, parent_tool_use_id: null },
  })
  state = reducer(state, { type: "user-sent", id: "second", text: "Second" })
  state = reducer(state, { type: "turn-duration", durationMs: 2000, interrupted: true })
  expect(state.turns.map((turn) => turn.role)).toEqual(["user", "assistant", "user", "assistant"])
  expect(state.turns[1]).toMatchObject({ durationMs: 1000, interrupted: false })
  expect(state.turns[3]).toMatchObject({ durationMs: 2000, interrupted: true, blocks: [] })
})

test("assistant actions wait for completed text and completed turns show worked time", () => {
  const render = (turns: Parameters<typeof MessageList>[0]["turns"], busy: boolean) =>
    renderToStaticMarkup(createElement(MessageList, {
      turns,
      busy,
      readingWidth: 800,
      onChanges: () => {},
    }))
  const streaming = render([
    { role: "user", id: "user", text: "Work" },
    {
      role: "assistant",
      id: "assistant",
      streaming: true,
      blocks: [{ kind: "text", text: "Partial", done: false }],
    },
  ], true)
  expect(streaming).not.toContain('aria-label="Copy response"')
  expect(streaming).toContain('aria-label="Copy message"')

  const commentary = render([
    { role: "user", id: "user", text: "Work" },
    { role: "assistant", id: "assistant", streaming: false, blocks: [
      { kind: "text", text: "First check the workspace.", done: true },
      { kind: "tool", id: "tool", name: "Bash", input: { command: "git status" }, status: "running" },
    ] },
  ], true)
  expect(commentary).toContain("First check the workspace.")
  expect(commentary).not.toContain('aria-label="Copy response"')

  const completed = render([
    { role: "user", id: "user", text: "Work" },
    {
      role: "assistant",
      id: "assistant",
      streaming: false,
      durationMs: 4321,
      blocks: [{ kind: "text", text: "Complete", done: true }],
    },
  ], false)
  // A plain answer has no activity to fold, so it shows no worked-for divider.
  expect(completed).not.toContain("Worked for 4s")
  expect(completed).toContain('aria-label="Copy response"')
  expect(completed).not.toContain("Copy task output")

  const withActivity = render([
    { role: "user", id: "user", text: "Work" },
    {
      role: "assistant",
      id: "assistant",
      streaming: false,
      durationMs: 4321,
      blocks: [
        { kind: "tool", id: "tool", name: "Bash", input: { command: "bun test" }, partialJson: "", status: "done" },
        { kind: "text", text: "Complete", done: true },
      ],
    },
  ], false)
  expect(withActivity).toContain("Worked for 4s")
})

test("tool cards show elapsed time and shell controls", () => {
  const block = {
    kind: "tool" as const,
    id: "tool",
    name: "Bash",
    input: { command: "bun test" },
    partialJson: "",
    status: "done" as const,
    startedAt: 1_000,
    endedAt: 5_000,
    exitCode: 0,
  }
  const html = renderToStaticMarkup(createElement(ToolCard, { block, defaultOpen: true }))
  expect(html).toContain("in 4s")
  expect(html).toContain("Copy shell contents")
  expect(html).toContain("Collapse shell")
  expect(html).toContain("line-clamp-2")
  expect(html).toContain("Success")

  const stopped = renderToStaticMarkup(createElement(ToolCard, {
    block: { ...block, status: "stopped", interrupted: true },
    defaultOpen: true,
  }))
  expect(stopped).toContain("Stopped")
})

test("markdown renders nested lists, ordered starts, tasks, table alignment and images", () => {
  const html = renderToStaticMarkup(createElement(Markdown, {
    text: [
      "3. third",
      "4. fourth",
      "   - nested",
      "- [x] done",
      "- [ ] todo",
      "",
      "| left | right |",
      "| :--- | ---: |",
      "| a | b |",
      "",
      "~~gone~~ and ![shot](https://example.com/shot.png)",
    ].join("\n"),
  }))
  expect(html).toContain('<ol start="3">')
  expect(html).toContain("<ul>")
  expect(html).toContain('type="checkbox"')
  expect(html).toContain('checked=""')
  expect(html).toContain("text-align:left")
  expect(html).toContain("text-align:right")
  expect(html).toContain("<del>gone</del>")
  expect(html).toContain("Remote image blocked")
  expect(html).toContain('href="https://example.com/shot.png"')
})

test("streaming markdown fades live text and block decorations", () => {
  const text = ["- one", "- two", "  - nested", "", "> quote", "", "---"].join("\n")
  const streaming = renderToStaticMarkup(createElement(Markdown, { text, streaming: true, streamKey: "turn:0" }))
  const final = renderToStaticMarkup(createElement(Markdown, { text }))
  expect((streaming.match(/noa-stream-seg/g) ?? []).length).toBeGreaterThan(0)
  expect((streaming.match(/noa-stream-block/g) ?? []).length).toBeGreaterThanOrEqual(5)
  expect(final).not.toContain("noa-stream-seg")
  expect(final).not.toContain("noa-stream-block")
})

test("composer commands keep GUI actions, CLI commands and skills distinct", async () => {
  const { composerCommands, findComposerCommand, filterComposerCommands, slashAtCaret } = await import("../src/agent/commands")
  const commands = composerCommands([
    {
      name: "project-check",
      type: "prompt",
      source: "projectSettings",
      description: "Check the workspace",
      argumentHint: "<target>",
    },
    { name: "compact", type: "local", description: "Summarize context", argumentHint: "[instructions]" },
    { name: "model", type: "local-jsx", description: "Terminal picker", argumentHint: "" },
    { name: "agents", type: "local", hidden: true, description: "Removed wizard", argumentHint: "" },
  ])
  expect(findComposerCommand(commands, "clear")).toMatchObject({ name: "new", action: "new" })
  expect(findComposerCommand(commands, "settings")).toMatchObject({ name: "config", action: "settings" })
  expect(findComposerCommand(commands, "model")).toMatchObject({ action: "model" })
  expect(findComposerCommand(commands, "project-check")).toMatchObject({ group: "Skills", source: "projectSettings" })
  expect(findComposerCommand(commands, "compact")).toMatchObject({ group: "Commands", type: "local" })
  expect(findComposerCommand(commands, "agents")).toBeUndefined()
  expect(filterComposerCommands(commands, "target").length).toBe(0)
  expect(filterComposerCommands(commands, "workspace").map((command) => command.name)).not.toContain("project-check")
  expect(filterComposerCommands(commands, "prj-c").map((command) => command.name)).toContain("project-check")
  expect(commands.filter((command) => command.name === "model")).toHaveLength(1)
  expect(slashAtCaret("Please use /mo", 14)).toMatchObject({ query: "mo", start: 11, end: 14 })
  expect(slashAtCaret("foo@example.com", 15)).toBeUndefined()
})

test("Anthropic sign-in codes and account responses stay in sync", () => {
  expect(parseAuthorizationCode("https://localhost/callback?code=abc&state=xyz")).toEqual({
    authorizationCode: "abc",
    state: "xyz",
  })
  expect(parseAuthorizationCode("abc#xyz")).toEqual({ authorizationCode: "abc", state: "xyz" })
  expect(parseAuthorizationCode("invalid")).toBeUndefined()

  let state = reducer(initialState, { type: "auth-start" })
  state = reducer(state, {
    type: "auth-urls",
    automaticUrl: "http://localhost/callback",
    manualUrl: "https://example.invalid/login",
  })
  expect(state.auth?.status).toBe("waiting")
  state = reducer(state, {
    type: "auth-complete",
    account: { email: "person@example.invalid", apiProvider: "firstParty" },
  })
  expect(state.auth?.status).toBe("complete")
  expect(state.account?.email).toBe("person@example.invalid")
})

test("provider errors clear pending state and reset on success or disconnect", () => {
  let state = reducer(initialState, { type: "provider-pending", pending: true })
  expect(state.providerPending).toBe(true)

  state = reducer(state, { type: "provider-error", error: "Invalid API key" })
  expect(state.providerPending).toBe(false)
  expect(state.providerError).toBe("Invalid API key")

  state = reducer(state, { type: "provider-pending", pending: true })
  expect(state.providerError).toBeUndefined()

  state = reducer(state, { type: "connection", status: "closed" })
  expect(state.providerPending).toBe(false)
  expect(state.providerError).toBeUndefined()

  state = reducer(state, { type: "provider-error", error: "Temporary failure" })
  state = reducer(state, {
    type: "control",
    payload: { kind: "provider", models: [], providers: [] },
  })
  expect(state.providerPending).toBe(false)
  expect(state.providerError).toBeUndefined()
})

test("approval scope labels follow permission destinations", async () => {
  const { permissionRememberLabel } = await import("../src/components/PermissionCard")
  expect(permissionRememberLabel([{ destination: "session" }])).toBe("Allow this conversation")
  expect(permissionRememberLabel([{ destination: "localSettings" }])).toBe("Always allow")
  expect(permissionRememberLabel([{ destination: "session" }, { destination: "projectSettings" }])).toBe("Always allow")
})

test("local command input and output survive transcript restoration", async () => {
  const cwd = "/private/tmp/local-command-project"
  const id = transcript(cwd, [
    {
      type: "user",
      uuid: "command",
      parentUuid: null,
      timestamp: "2026-01-01T00:00:00Z",
      message: {
        content:
          "<command-name>/pause-memory</command-name>\n<command-message>pause-memory</command-message>\n<command-args>pause</command-args>",
      },
    },
    {
      type: "system",
      subtype: "local_command",
      uuid: "output",
      parentUuid: "command",
      timestamp: "2026-01-01T00:00:01Z",
      content: "<local-command-stdout>Auto-memory paused</local-command-stdout>",
    },
  ])
  const history = await loadHistory(cwd, id)
  expect(history?.[0]).toMatchObject({ kind: "user", text: "/pause-memory pause" })
  expect(JSON.stringify(history)).toContain("Auto-memory paused")
})

test("GUI command history hides its linked local output without hiding the next prompt", async () => {
  const cwd = "/private/tmp/gui-command-history"
  const id = transcript(cwd, [
    { type: "user", uuid: "model", parentUuid: null, message: { content: "<command-name>/model</command-name>" } },
    { type: "system", subtype: "local_command", uuid: "model-system", parentUuid: "model", content: "<command-name>/model</command-name>" },
    { type: "system", subtype: "local_command", uuid: "model-output", parentUuid: "model-system", content: "<local-command-stdout>Kept model as `Fable 5.2`</local-command-stdout>" },
    { type: "user", uuid: "next", parentUuid: "model-output", message: { content: "Continue the task" } },
  ])
  const history = await loadHistory(cwd, id)
  expect(history).toHaveLength(1)
  expect(history?.[0]).toMatchObject({ kind: "user", id: "next", text: "Continue the task" })
})

test("symlinked project paths restore the CLI’s canonical transcript", async () => {
  const folder = join(config, "canonical-project")
  mkdirSync(folder)
  const physical = realpathSync(folder)
  const link = join(config, "project-link")
  symlinkSync(physical, link)
  const id = transcript(physical, [{ type: "user", message: { content: "canonical task" } }])
  expect(listSessions(link).map((session) => session.id)).toContain(id)
  expect((await loadHistory(link, id))?.[0]).toMatchObject({ kind: "user", text: "canonical task" })
})

test("compaction markers and failed turn results survive history restoration", async () => {
  const { appendTurnResult } = await import("../server/sessions")
  const cwd = "/private/tmp/output-history"
  const id = transcript(cwd, [
    { type: "user", uuid: "u", message: { content: "task" } },
    { type: "assistant", uuid: "a", parentUuid: "u", message: { content: [{ type: "text", text: "partial" }] } },
    { type: "system", subtype: "compact_boundary", uuid: "compact", parentUuid: "a", compactMetadata: { trigger: "manual" } },
  ])
  appendTurnResult(cwd, id, { index: 1, userMessageId: "u", durationMs: 100, error: "Provider failed" })
  const history = await loadHistory(cwd, id)
  expect(history).toContainEqual({ kind: "compaction", trigger: "manual" })
  expect(history).toContainEqual({ kind: "turn-duration", durationMs: 100, error: "Provider failed" })
})

test("manual compact history shows the command before its completion", async () => {
  const id = transcript("/private/tmp/compact-command-order", [
    { type: "system", subtype: "compact_boundary", uuid: "b", parentUuid: null, compactMetadata: { trigger: "manual" } },
    { type: "user", uuid: "s", parentUuid: "b", isCompactSummary: true, message: { content: "summary" } },
    { type: "user", uuid: "c", parentUuid: "s", message: { content: "<command-name>/compact</command-name>" } },
  ])
  const history = await loadHistory("/private/tmp/compact-command-order", id)
  expect(history?.[0]).toMatchObject({ kind: "user", text: "/compact" })
  expect(history?.[1]).toMatchObject({ kind: "compaction", trigger: "manual" })
})

test("disk history restores Agent identity, terminal status and child tool results", async () => {
  const cwd = "/private/tmp/restored-agent"
  const id = transcript(cwd, [
    { type: "user", uuid: "u", parentUuid: null, message: { content: "Inspect" } },
    { type: "assistant", uuid: "a", parentUuid: "u", message: { id: "m", content: [{ type: "tool_use", id: "agent-tool", name: "Agent", input: { description: "Inspect files" } }] } },
    { type: "user", uuid: "r", parentUuid: "a", message: { content: [{ type: "tool_result", tool_use_id: "agent-tool", content: "Done" }] }, toolUseResult: { status: "completed", agentId: "child-1", totalDurationMs: 100, totalTokens: 20, totalToolUseCount: 1 } },
  ])
  const childDir = join(config, "projects", sanitizePath(cwd), id, "subagents")
  mkdirSync(childDir, { recursive: true })
  writeFileSync(join(childDir, "agent-child-1.jsonl"), [
    { type: "user", uuid: "cu", parentUuid: null, isSidechain: true, message: { content: "Inspect files" } },
    { type: "assistant", uuid: "ca", parentUuid: "cu", isSidechain: true, message: { id: "cm", content: [{ type: "tool_use", id: "read", name: "Read", input: { file_path: "a.ts" } }] } },
    { type: "user", uuid: "cr", parentUuid: "ca", isSidechain: true, message: { content: [{ type: "tool_result", tool_use_id: "read", content: "file contents" }] } },
  ].map(entry => JSON.stringify({ cwd, ...entry })).join("\n"))
  let state = initialState
  for (const item of (await loadHistory(cwd, id)) ?? []) {
    if (item.kind === "agent") state = reducer(state, { type: "agent", message: item.message })
  }
  expect(state.tasks[0]).toMatchObject({ id: "child-1", toolUseId: "agent-tool", status: "completed", description: "Inspect files", turns: [{ blocks: [{ name: "Read", status: "done", output: "file contents" }] }] })
})

test("hook timeline survives disk restoration at its transcript anchor", async () => {
  const { appendTimelineEvent } = await import("../server/sessions")
  const cwd = "/private/tmp/restored-hook-timeline"
  const id = transcript(cwd, [
    { type: "user", uuid: "u", parentUuid: null, message: { content: "Run" } },
    { type: "assistant", uuid: "a", parentUuid: "u", message: { id: "m1", content: [{ type: "text", text: "Before hook" }] } },
    { type: "assistant", uuid: "b", parentUuid: "a", message: { id: "m2", content: [{ type: "text", text: "After hook" }] } },
  ])
  appendTimelineEvent(cwd, id, { turn: 1, afterUuid: "a", message: { type: "system", subtype: "hook_started", hook_id: "h", hook_name: "Check", hook_event: "Stop" } })
  appendTimelineEvent(cwd, id, { turn: 1, afterUuid: "a", message: { type: "system", subtype: "hook_response", hook_id: "h", hook_name: "Check", hook_event: "Stop", output: "Check failed", outcome: "error", exit_code: 1 } })
  const state = reducer(initialState, { type: "history", items: (await loadHistory(cwd, id))! })
  const blocks = state.turns.flatMap(turn => turn.role === "assistant" ? turn.blocks : [])
  expect(blocks).toMatchObject([{ text: "Before hook" }, { kind: "tool", status: "error", output: "Check failed" }, { text: "After hook" }])
})

test("nested Agent disk transcripts restore as separately addressable tasks", async () => {
  const cwd = "/private/tmp/nested-restored-agent"
  const id = transcript(cwd, [
    { type: "user", message: { content: "Inspect" } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "outer", name: "Agent", input: { description: "Outer" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "outer", content: "Done" }] }, toolUseResult: { status: "completed", agentId: "child" } },
  ])
  const folder = join(config, "projects", sanitizePath(cwd), id, "subagents")
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "agent-child.jsonl"), [
    { type: "assistant", isSidechain: true, message: { content: [{ type: "tool_use", id: "inner", name: "Agent", input: { description: "Inner" } }] } },
    { type: "user", isSidechain: true, message: { content: [{ type: "tool_result", tool_use_id: "inner", content: "Nested done" }] }, toolUseResult: { status: "completed", agentId: "nested" } },
  ].map(entry => JSON.stringify({ cwd, ...entry })).join("\n"))
  writeFileSync(join(folder, "agent-nested.jsonl"), JSON.stringify({ cwd, type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "Nested child result" }] } }))
  const state = reducer(initialState, { type: "history", items: (await loadHistory(cwd, id))! })
  expect(state.tasks.map(task => [task.id, task.toolUseId])).toEqual([["child", "outer"], ["nested", "inner"]])
  expect(state.tasks[1]?.turns[0]).toMatchObject({ blocks: [{ text: "Nested child result" }] })
})

test("legacy timeline turn ordinals resolve through raw UUIDs after abandoned branches", async () => {
  const { appendTimelineEvent } = await import("../server/sessions")
  const cwd = "/private/tmp/timeline-branch-anchor"
  const id = transcript(cwd, [
    { type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-01-01T00:00:00Z", message: { content: "First" } },
    { type: "user", uuid: "old", parentUuid: "u1", timestamp: "2026-01-01T00:00:01Z", message: { content: "Abandoned" } },
    { type: "user", uuid: "u2", parentUuid: "u1", timestamp: "2026-01-01T00:00:02Z", message: { content: "Second" } },
    { type: "user", uuid: "u3", parentUuid: "u2", timestamp: "2026-01-01T00:00:03Z", message: { content: "Third" } },
  ])
  appendTimelineEvent(cwd, id, { turn: 4, message: { type: "system", subtype: "hook_started", hook_id: "h", hook_name: "Current hook", hook_event: "PreToolUse" } })
  const history = (await loadHistory(cwd, id))!
  expect(history.filter(item => item.kind === "user").map(item => item.text)).toEqual(["First", "Second", "Third"])
  expect(history.at(-1)).toMatchObject({ kind: "agent", message: { subtype: "hook_started", hook_name: "Current hook" } })
})

test("turn anchors ignore late background results before the next real prompt", () => {
  const cwd = "/private/tmp/strict-user-anchor"
  const id = transcript(cwd, [{ type: "user", uuid: "first", message: { content: "First" } }])
  const file = transcriptPath(cwd, id)
  const offset = statSync(file).size
  appendFileSync(file, JSON.stringify({ cwd, type: "user", uuid: "background-result", message: { content: [{ type: "tool_result", tool_use_id: "old-tool", content: "done" }] } }) + "\n")
  expect(findTurnUserMessage(cwd, id, offset, true)).toBeUndefined()
  appendFileSync(file, JSON.stringify({ cwd, type: "user", uuid: "next-prompt", message: { content: "Next" } }) + "\n")
  expect(findTurnUserMessage(cwd, id, offset, true)).toBe("next-prompt")
})

test("persisted Agent terminal state outranks async launch inference", async () => {
  const { appendTimelineEvent } = await import("../server/sessions")
  const cwd = "/private/tmp/completed-before-launch-result"
  const id = transcript(cwd, [
    { type: "user", uuid: "u", parentUuid: null, message: { content: "Inspect" } },
    { type: "assistant", uuid: "a", parentUuid: "u", message: { content: [{ type: "tool_use", id: "tool", name: "Agent", input: { description: "Inspect" } }] } },
    { type: "user", uuid: "r", parentUuid: "a", message: { content: [{ type: "tool_result", tool_use_id: "tool", content: "Launched" }] }, toolUseResult: { status: "async_launched", agentId: "child" } },
  ])
  appendTimelineEvent(cwd, id, { turn: 1, afterUuid: "a", message: { type: "system", subtype: "task_notification", task_id: "child", tool_use_id: "tool", status: "completed", summary: "Done" } })
  const state = reducer(initialState, { type: "history", items: (await loadHistory(cwd, id))! })
  expect(state.tasks[0]).toMatchObject({ status: "completed", summary: "Done" })
})

test("legacy user messages also retain bookmark identity across history reloads", async () => {
  const cwd = "/private/tmp/legacy-bookmark-identity"
  const id = transcript(cwd, [{ type: "user", message: { content: "Same prompt" } }, { type: "user", message: { content: "Same prompt" } }])
  const first = (await loadHistory(cwd, id))!.filter(item => item.kind === "user").map(item => item.id)
  const second = (await loadHistory(cwd, id))!.filter(item => item.kind === "user").map(item => item.id)
  expect(first.every(Boolean)).toBe(true)
  expect(new Set(first).size).toBe(2)
  expect(second).toEqual(first)
})

test("per-theme fonts migrate to one set shared by both themes, keeping the customised one", () => {
  const plain = { ui: SYSTEM_DEFAULT_FONT, content: CONTENT_SAME_AS_UI, code: SYSTEM_DEFAULT_FONT }
  const custom = { ui: "OpenAI Sans", content: CONTENT_SAME_AS_UI, code: "JetBrainsMono Nerd Font Mono" }
  expect(migrateAppearance({ fonts: { light: custom, dark: plain } }).fonts).toEqual(custom)
  expect(migrateAppearance({ fonts: { light: plain, dark: custom } }).fonts).toEqual(custom)
  expect(migrateAppearance({ fonts: { light: custom, dark: { ...plain, code: "Menlo" } } }).fonts).toEqual(custom)
  expect(migrateAppearance({ fonts: custom }).fonts).toEqual(custom)
  expect(migrateAppearance({ fontFamily: "Inter", codeFontFamily: "Menlo" }).fonts).toEqual({ ui: "Inter", content: CONTENT_SAME_AS_UI, code: "Menlo" })
  const chromeOverride = migrateAppearance({ fonts: plain, lightChromeTheme: { presetId: "noa", accent: "#112233" }, darkChromeTheme: { presetId: "noa", fonts: { code: "Menlo" } } })
  expect(chromeOverride.fonts).toEqual({ ...plain, code: "Menlo" })
  expect(chromeOverride.lightChromeTheme).toEqual({ presetId: "noa", accent: "#112233" })
  expect(chromeOverride.darkChromeTheme).toEqual({ presetId: "noa" })
  expect(migrateAppearance({ fonts: plain, lightChromeTheme: { presetId: "noa", fonts: { ui: "Inter" } }, darkChromeTheme: { presetId: "noa", fonts: { ui: "Menlo" } } }).fonts).toEqual({ ...plain, ui: "Inter" })
})

test("loadHistory invalidates its cache when gui-events.jsonl changes", async () => {
  const { appendTimelineEvent } = await import("../server/sessions")
  const cwd = "/private/tmp/history-cache-gui-events"
  const id = transcript(cwd, [
    { type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-01-01T00:00:00Z", message: { content: "Hello" } },
  ])
  const before = (await loadHistory(cwd, id))!
  expect(before.some(item => item.kind === "agent" && item.message.type === "system" && item.message.subtype === "hook_started")).toBe(false)
  appendTimelineEvent(cwd, id, { turn: 1, afterUuid: "u1", message: { type: "system", subtype: "hook_started", hook_id: "h1", hook_name: "PostHook", hook_event: "PostToolUse" } })
  const after = (await loadHistory(cwd, id))!
  expect(after.some(item => item.kind === "agent" && item.message.type === "system" && item.message.subtype === "hook_started" && item.message.hook_id === "h1")).toBe(true)
})

test("stopping a run marks only the cut-off reply incomplete", () => {
  let state = reducer(initialState, { type: "user-sent", id: "u1", text: "first" })
  state = reducer(state, { type: "agent", message: { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "First answer" }] } } as any })
  state = reducer(state, { type: "user-sent", id: "u2", text: "steer" })
  state = reducer(state, { type: "agent", message: { type: "assistant", message: { id: "m2", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "sleep 9" } }] } } as any })
  state = reducer(state, { type: "interrupt-requested" })
  state = reducer(state, { type: "agent", message: { type: "result", subtype: "success", is_error: false, duration_ms: 1, result: "" } as any })
  const replies = state.turns.filter(turn => turn.role === "assistant")
  expect(replies[0]?.incomplete).toBeFalsy()
  expect(replies[1]).toMatchObject({ interrupted: true })
})

test("synthetic user-sent starts a busy turn without appending a user bubble", () => {
  let state = reducer(initialState, { type: "user-sent", id: "s1", content: "Check inbox", synthetic: true })
  expect(state.busy).toBe(true)
  expect(state.activePromptId).toBe("s1")
  expect(state.turns).toHaveLength(0)
  state = reducer(state, { type: "agent", message: { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "All clear." }] } } as any })
  state = reducer(state, { type: "agent", message: { type: "result", subtype: "success", is_error: false, duration_ms: 10, result: "" } as any })
  expect(state.busy).toBe(false)
  expect(state.turns).toHaveLength(1)
  expect(state.turns[0]?.role).toBe("assistant")
})
