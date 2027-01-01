// Side chats against the real CLI and a scripted provider: forked from a session, idle or mid-turn, they continue its
// conversation in the same folder, follow its permission mode down, and close, reopen and go away with it.
import assert from "node:assert/strict"
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Envelope, Outgoing } from "../src/agent/protocol"

const runtimeRoot = resolve(process.argv[2] ?? join(import.meta.dir, "../.."))
const bridgeEntry = existsSync(join(runtimeRoot, "gui/server/main.ts")) ? "server/main.ts" : "server/main.js"
const directory = realpathSync(mkdtempSync(join(tmpdir(), "noa-gui-side-chats-")))
const cwd = join(directory, "workspace")
const config = join(directory, "config")
mkdirSync(cwd)
mkdirSync(config)
writeFileSync(join(cwd, "seed.txt"), "seed\n")
mkdirSync(join(config, "skills/side-skill"), { recursive: true })
writeFileSync(join(config, "skills/side-skill/SKILL.md"), "---\nname: side-skill\ndescription: Fixture\n---\nSIDE_SKILL\n")
writeFileSync(join(config, "gui-projects.json"), JSON.stringify({ projects: [{ path: cwd }] }))

// The messages of each request, by the marker of its latest prompt.
const requests: { last: string; all: string; model: string; effort?: string; messages: any[]; system: string }[] = []
let releaseMain = () => {}
let calls = 0
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  async fetch(request) {
    if (request.method !== "POST") return Response.json({})
    const body = (await request.json()) as any
    if (request.url.includes("count_tokens")) return Response.json({ input_tokens: 100 })
    if (!request.url.includes("messages")) return Response.json({})
    const reply = (block: any) => {
      const message = { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: body.model, content: [block], stop_reason: block.type === "text" ? "end_turn" : "tool_use", stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 } }
      if (!body.stream) return Response.json(message)
      const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
      return new Response(
        event("message_start", { message: { ...message, content: [], stop_reason: null } }) +
          event("content_block_start", { index: 0, content_block: block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} } }) +
          event("content_block_delta", { index: 0, delta: block.type === "text" ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) } }) +
          event("content_block_stop", { index: 0 }) +
          event("message_delta", { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 20 } }) +
          event("message_stop", {}),
        { headers: { "content-type": "text/event-stream" } },
      )
    }
    if (JSON.stringify(body.system ?? "").includes("sentence-case title")) {
      return reply({ type: "text", text: JSON.stringify({ title: JSON.stringify(body.messages).includes("SIDE_") ? "Aside title" : "Main title" }) })
    }
    calls++
    const content = body.messages?.at(-1)?.content
    const last = JSON.stringify(content)
    // Asked mid-turn, a side question reaches the model together with the prompt or tool result it was forked after.
    const hasResult = Array.isArray(content) && content.some((b: any) => b.type === "tool_result") && !last.includes("SIDE_")
    requests.push({ last, all: JSON.stringify(body.messages), model: body.model, effort: body.output_config?.effort, messages: body.messages, system: JSON.stringify(body.system ?? "") })
    const tool = (name: string, input: object) => reply({ type: "tool_use", id: `tool_${calls}`, name, input })
    if (hasResult && JSON.stringify(body.messages).includes("MAIN_LONG") && !JSON.stringify(body.messages).includes("MAIN_TELLS") && !JSON.stringify(body.messages).includes("SIDE_")) {
      await new Promise<void>((done) => { releaseMain = done })
      return reply({ type: "text", text: "MAIN_LONG_DONE" })
    }
    if (hasResult) return reply({ type: "text", text: "TOOL_DONE" })
    if (last.includes("MAIN_LONG") && !last.includes("SIDE_")) return tool("Read", { file_path: join(cwd, "seed.txt") })
    if (last.includes("SIDE_TREE")) return tool("Read", { file_path: join(directory, "tree", "moved.txt") })
    if (last.includes("SIDE_SEARCH")) return tool("ToolSearch", { query: "select:SendMessage" })
    if (last.includes("SIDE_BACKGROUND")) return tool("Bash", { command: "sleep 6", description: "Wait", run_in_background: true })
    if (last.includes("SIDE_WRITE")) return tool("Write", { file_path: join(cwd, last.match(/SIDE_WRITE (\w+)/)![1]!), content: "from the side chat" })
    if (last.includes("MAIN_TELLS")) return tool("SendMessage", { to: last.match(/MAIN_TELLS (\S{36})/)![1], message: "PASSED_ON to the side chat" })
    if (last.includes("SIDE_PASS_LATE")) await Bun.sleep(2000)
    if (last.includes("SIDE_PASS")) return tool("SendMessage", { to: JSON.stringify(body.messages).match(/SendMessage to \\"([\w-]+)\\"/)![1], summary: "The port", message: `PASSED_ON the port is ${last.match(/port (\d+)/)?.[1] ?? 8080}` })
    if (last.includes("PASSED_ON")) return reply({ type: "text", text: "MAIN_HEARD" })
    if (last.includes("SIDE_FAIL") && !last.includes("SIDE_HANG")) return Response.json({ type: "error", error: { type: "invalid_request_error", message: "SCRIPTED_FAILURE" } }, { status: 400 })
    // An interrupted prompt with no answer reaches the model together with the next one.
    if (last.includes("SIDE_HANG") && !last.includes("SIDE_AGAIN")) await Bun.sleep(30000)
    return reply({ type: "text", text: `REPLY_TO ${last.match(/(MAIN|SIDE)_\w+/g)?.at(-1)}` })
  },
})
writeFileSync(join(config, "settings.json"), JSON.stringify({
  model: "claude-haiku-5-5",
  permissions: { defaultMode: "default", allow: ["Bash(sleep:*)"] },
  env: { ANTHROPIC_API_KEY: "local-fixture", ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.port}` },
}))

const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
const port = reservation.port!
reservation.stop(true)
const blank = Object.fromEntries(["CLAUDE_CODE_USE_OPENAI", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "NOA_CLAUDE_OPENAI_AUTH", "OPENAI_BASE_URL", "OPENAI_API_KEY", "OPENAI_MODEL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL", "NOA_CLAUDE_PROVIDER_MODELS", "NOA_CLAUDE_PROVIDER_CONTEXT_WINDOWS", "NOA_CLAUDE_PROVIDER_EFFORT_LEVELS", "NOA_CLAUDE_PROVIDER_MAX_OUTPUT_TOKENS", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "NOA_GUI_TOKEN"].map((key) => [key, ""]))
const bridge = Bun.spawn([process.execPath, "run", bridgeEntry], {
  cwd: join(runtimeRoot, "gui"),
  env: {
    ...process.env,
    ...blank,
    NOA_GUI_PORT: String(port),
    NOA_GUI_INSECURE: "1",
    NOA_GUI_DEFAULT_CWD: cwd,
    CLAUDE_CONFIG_DIR: join(directory, "unused-config"),
    CLAUDE_CODE_PRODUCT_DIR: config,
    CLAUDE_CODE_CACHE_DIR: join(directory, "cache"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_ALWAYS_ENABLE_EFFORT: "1",
  },
  stdout: "pipe",
  stderr: "pipe",
})
const call = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ cwd })}`, init)
const post = (body: object) => call("/api/side-chats", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
const sessions = () => call("/api/sessions").then((r) => r.json() as Promise<any[]>)
const wait = async (predicate: () => boolean | Promise<boolean>, label: string, timeout = 15000) => {
  const deadline = Date.now() + timeout
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`)
    await Bun.sleep(50)
  }
}
const sockets: WebSocket[] = []
// A window on one session, as the app opens it.
async function open(resume?: string) {
  const events: Envelope[] = []
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?${new URLSearchParams({ cwd, runtime: crypto.randomUUID(), ...(resume && { resume }) })}`)
  sockets.push(socket)
  socket.onmessage = (event) => events.push(JSON.parse(String(event.data)))
  await wait(() => socket.readyState === WebSocket.OPEN, "socket open")
  const send = (message: Outgoing) => socket.send(JSON.stringify(message))
  const control = async (request: any) => {
    const id = crypto.randomUUID()
    send({ type: "control_request", request_id: id, request })
    await wait(() => events.some((e) => e.kind === "agent" && e.message.type === "control_response" && e.message.response.request_id === id), request.subtype)
  }
  await control({ subtype: "initialize" })
  const messages = () => events.flatMap((e) => e.kind === "agent" ? [e.message as any] : [])
  return {
    events, socket, send, control, messages,
    say: (text: string) => send({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null }),
    replies: () => messages().flatMap((m) => m.type === "assistant" ? m.message.content.flatMap((b: any) => b.type === "text" ? [b.text] : []) : []),
    results: () => messages().filter((m) => m.type === "result").length,
    mode: () => messages().findLast((m) => m.type === "system" && m.permissionMode)?.permissionMode,
    sessionId: () => messages().find((m) => m.session_id)?.session_id as string,
    asks: () => messages().filter((m) => m.type === "control_request" && m.request.subtype === "can_use_tool"),
  }
}

try {
  await wait(async () => fetch(`http://127.0.0.1:${port}/api/info`).then(() => true, () => false), "bridge up")
  const main = await open()
  main.say("MAIN_FIRST remember the word heron")
  await wait(() => main.results() === 1, "first answer")
  const parent = main.sessionId()
  const row = async () => (await sessions()).find((s) => s.id === parent)

  const created = await post({ parent })
  const { id: sideId } = await created.json() as any
  assert.equal(created.status, 200)
  assert.deepEqual((await sessions()).map((s) => s.id), [parent], "a side chat is not a session of its own")
  assert.deepEqual((await row()).sideChats.map((c: any) => [c.id, c.title]), [[sideId, "Side chat"]])
  const side = await open(sideId)
  side.say("SIDE_ONE what was the word?")
  await wait(() => side.replies().some((t) => t.includes("REPLY_TO SIDE_ONE")), "side answer")
  const asked = requests.find((r) => r.last.includes("SIDE_ONE"))!
  assert.match(asked.all, /MAIN_FIRST remember the word heron/)
  assert.match(asked.all, /The user opened a side chat at this point/)
  assert.equal(asked.model, requests[0]!.model)
  await wait(async () => (await row()).sideChats[0].title === "Aside title", "side chat titled from its own question")
  const history = JSON.stringify(await fetch(`http://127.0.0.1:${port}/api/session-history?${new URLSearchParams({ cwd, id: sideId })}`).then((r) => r.json()))
  assert.ok(history.includes("SIDE_ONE") && !history.includes("MAIN_FIRST") && !history.includes("opened a side chat"), `its history is its own: ${history.slice(0, 600)}`)
  main.say("MAIN_SECOND")
  await wait(() => main.results() === 2, "main answer after the side chat")
  assert.ok(!requests.find((r) => r.last.includes("MAIN_SECOND"))!.all.includes("SIDE_ONE"), "nothing said aside reaches the main session")
  console.log("PASS a side chat continues the conversation unlisted, titled and shown on its own, and adds nothing to the session")

  main.say("MAIN_LONG")
  await wait(() => requests.some((r) => r.last.includes("tool_result")), "main turn holds after its tool")
  const { id: midId } = await (await post({ parent })).json() as any
  const mid = await open(midId)
  mid.say("SIDE_MID")
  await wait(() => mid.replies().some((t) => t.includes("REPLY_TO SIDE_MID")), "answer while the main turn runs")
  assert.match(requests.find((r) => r.last.includes("SIDE_MID"))!.all, /MAIN_LONG/)
  assert.equal(main.results(), 2, "the main turn is still running")
  releaseMain()
  await wait(() => main.results() === 3, "main turn finishes")
  assert.ok(main.replies().includes("MAIN_LONG_DONE"))
  const { id: siblingId } = await (await post({ parent: midId })).json() as any
  assert.deepEqual((await row()).sideChats.map((c: any) => c.id), [sideId, midId, siblingId], "opened from a side chat, it belongs to the same session")
  console.log("PASS a side chat opens and answers mid-turn, and one opened from a side chat is its sibling")

  await main.control({ subtype: "set_permission_mode", mode: "acceptEdits" })
  const { id: editId } = await (await post({ parent })).json() as any
  const edit = await open(editId)
  edit.say("SIDE_WRITE accepted")
  await wait(() => edit.results() === 1, "edit in the parent's mode")
  assert.equal(readFileSync(join(cwd, "accepted"), "utf8"), "from the side chat")
  assert.equal(edit.asks().length, 0)
  await main.control({ subtype: "set_permission_mode", mode: "default" })
  await wait(() => edit.mode() === "default", "lowered with its parent")
  await wait(() => edit.messages().some((m) => m.tag === "side_chat_mode" && m.content.includes("now uses Ask permissions")), "says so")
  edit.say("SIDE_WRITE gated")
  await wait(() => edit.asks().length === 1, "asks once lowered")
  assert.ok(!existsSync(join(cwd, "gated")))
  await edit.control({ subtype: "interrupt" })
  await wait(() => edit.results() === 2, "stopped")
  console.log("PASS a side chat edits the shared folder in its parent's mode and is lowered with it")

  side.say("SIDE_HANG")
  await wait(() => requests.some((r) => r.last.includes("SIDE_HANG")), "side chat busy")
  assert.equal((await post({ id: sideId, closed: true })).status, 200)
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/runs`).then((r) => r.json() as Promise<any[]>)).find((r) => r.sessionId === sideId)?.busy ?? false, false, "closing stops its work")
  assert.equal((await row()).sideChats.find((c: any) => c.id === sideId).closed, true)
  assert.equal((await post({ id: sideId, closed: false })).status, 200)
  assert.equal((await row()).sideChats.find((c: any) => c.id === sideId).closed, undefined)
  side.say("SIDE_AGAIN")
  await wait(() => side.replies().some((t) => t.includes("REPLY_TO SIDE_AGAIN")), "reopened side chat answers")
  // Listed by when their tabs were closed, whatever their CLIs write as they end.
  assert.equal((await post({ id: midId, closed: true })).status, 200)
  await Bun.sleep(5)
  assert.equal((await post({ id: sideId, closed: true })).status, 200)
  const closedAt = async (id: string) => (await row()).sideChats.find((c: any) => c.id === id).closedAt
  assert.ok(await closedAt(midId) < await closedAt(sideId))
  mid.socket.close()
  await Bun.sleep(1500)
  assert.ok(await closedAt(midId) < await closedAt(sideId))
  assert.equal((await post({ id: siblingId, closed: true })).status, 200)
  assert.ok(!(await row()).sideChats.some((c: any) => c.id === siblingId), "an unused side chat is deleted when closed")
  assert.equal((await post({ id: parent, closed: true })).status, 409, "a session is not a side chat")
  assert.equal((await post({ parent: crypto.randomUUID() })).status, 409)
  console.log("PASS closing stops and keeps a used side chat for reopening, and deletes an unused one")

  await main.control({ subtype: "apply_flag_settings", settings: { effortLevel: "low" } })
  await main.control({ subtype: "set_permission_mode", mode: "plan" })
  main.say("MAIN_PLAN")
  await wait(() => main.results() === 4, "plan mode answer")
  const planName = requests.find((r) => r.last.includes("MAIN_PLAN"))!.all.match(/plans\/([\w-]+\.md)/)![1]!
  writeFileSync(join(config, "plans", planName), "MAIN PLAN TEXT")
  const askedId = crypto.randomUUID()
  const ask = { parent, id: askedId, text: "SIDE_SENT without a window" }
  const answers = await Promise.all([post(ask), post(ask)])
  assert.deepEqual(answers.map((r) => r.status), [200, 200])
  await wait(() => requests.some((r) => r.last.includes("SIDE_SENT")), "its first message goes out with no window on it")
  assert.equal((await post(ask)).status, 200)
  assert.equal((await post({ parent: askedId, id: parent })).status, 409, "an id in use is refused")
  const sent = await open(askedId)
  await wait(() => JSON.stringify(sent.events).includes("REPLY_TO SIDE_SENT"), "a window opened later shows it")
  const first = requests.filter((r) => r.last.includes("SIDE_SENT"))
  assert.equal(first.length, 1, "asking again does not send it again")
  assert.equal(first[0]!.effort, "low", "starts at its parent's effort level")
  const ownPlan = `${askedId.slice(0, 8)}-${planName}`
  assert.ok(first[0]!.all.includes(`write yours to ${ownPlan} in the same folder`))
  assert.equal(readFileSync(join(config, "plans", ownPlan), "utf8"), "MAIN PLAN TEXT", "its plan file starts as a copy")
  // The reminder and the question make one user message, with nothing said in between.
  assert.ok(first[0]!.last.includes("SIDE_SENT") && first[0]!.last.includes("The user opened a side chat"), "the reminder goes out with the first message")
  const shown = async (id: string) => JSON.stringify(await fetch(`http://127.0.0.1:${port}/api/session-history?${new URLSearchParams({ cwd, id })}`).then((r) => r.json()))
  assert.ok(!(await shown(askedId)).includes("No response requested"))
  assert.ok(!(await shown(sideId)).includes("No response requested"), "nor after a prompt that was stopped")
  console.log("PASS a question starts a side chat once, without a window, at the same effort and with a plan file of its own")

  await main.control({ subtype: "set_permission_mode", mode: "default" })
  const goalMain = await open()
  goalMain.say("MAIN_BEFORE")
  await wait(() => goalMain.results() === 1, "answer before the goal")
  const goalId = goalMain.sessionId()
  // How a terminal session records /goal, which resuming it replays.
  const projects = join(config, "projects")
  const goalFile = join(projects, readdirSync(projects).find((dir) => existsSync(join(projects, dir, `${goalId}.jsonl`)))!, `${goalId}.jsonl`)
  const lastMessage = readFileSync(goalFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)).findLast((entry) => entry.type === "assistant")
  appendFileSync(goalFile, JSON.stringify({ type: "system", subtype: "local_command", content: "<command-name>/goal</command-name>\n<command-args>MAIN_GOAL objective</command-args>", level: "info", isMeta: false, isSidechain: false, uuid: crypto.randomUUID(), parentUuid: lastMessage.uuid, sessionId: goalId, timestamp: new Date().toISOString(), cwd, userType: "external", version: lastMessage.version }) + "\n")
  const goalSide = await open((await (await post({ parent: goalId })).json() as any).id)
  goalSide.say("SIDE_GOAL")
  await wait(() => goalSide.results() === 1, "side answer beside a goal")
  await Bun.sleep(2000)
  assert.equal(goalSide.results(), 1)
  assert.equal(requests.filter((r) => r.all.includes("SIDE_GOAL")).length, 1, "a side chat does not go on with its parent's goal")
  console.log("PASS a goal stays with the session that set it")

  const { id: passId } = await (await post({ parent })).json() as any
  const summary = async (id: string) => (await row()).sideChats.find((c: any) => c.id === id)
  assert.equal((await summary(passId)).lastReplyAt, undefined, "its parent's replies are not its own")
  const passer = await open(passId)
  const before = Date.now()
  passer.say("SIDE_PASS tell the main chat")
  await wait(() => passer.results() === 1, "message passed on")
  await wait(() => main.replies().includes("MAIN_HEARD"), "the main session answers it")
  const notices = (events: any[]) => JSON.stringify(events).split("From the side chat").length - 1
  assert.equal(notices(main.messages()), 1, "its window shows what came in")
  assert.ok(JSON.stringify(main.messages()).includes("PASSED_ON the port is 8080"))
  assert.equal((await shown(parent)).split("From the side chat").length - 1, 1, "and shows it when opened again")
  await wait(async () => (await summary(passId)).summary === "TOOLDONE", "its latest reply is listed")
  assert.ok((await summary(passId)).lastReplyAt >= before)
  // The inbox drops a repeat, though sending it succeeds.
  passer.say("SIDE_PASS the same again")
  await wait(() => requests.some((r) => r.last.includes("dropped at that session's inbox")), "a repeat is dropped")
  assert.equal(notices(main.messages()), 1, "what was not delivered is not shown")
  await main.control({ subtype: "set_permission_mode", mode: "bypassPermissions" })
  passer.say("SIDE_PASS tell it once more, port 9090")
  const card = () => main.messages().find((m) => m.type === "control_request" && m.request_id.startsWith("held-message:"))
  await wait(() => !!card(), "a held message asks the user")
  assert.equal(card().request.input.message, "PASSED_ON the port is 9090")
  assert.equal(notices(main.messages()), 1, "what is held is not shown as received")
  await wait(async () => (await fetch(`http://127.0.0.1:${port}/api/runs`).then((r) => r.json() as Promise<any[]>)).some((r) => r.sessionId === parent && r.waitingFor?.startsWith("Deliver a message from")), "and its row says it needs input")
  assert.equal(main.replies().filter((t) => t === "MAIN_HEARD").length, 1)
  main.say("MAIN_WHILE_HELD")
  await wait(() => main.replies().some((t) => t.includes("REPLY_TO MAIN_WHILE_HELD")), "the session goes on while a message is held")
  main.send({ type: "control_response", response: { subtype: "success", request_id: card().request_id, response: { behavior: "allow", updatedInput: {} } } } as Outgoing)
  await wait(() => main.replies().filter((t) => t === "MAIN_HEARD").length === 2, "approved, it is delivered")
  assert.equal(notices(main.messages()), 2)
  passer.say("SIDE_PASS and again, port 5050")
  const cards = () => main.messages().filter((m) => m.type === "control_request" && m.request_id.startsWith("held-message:"))
  await wait(() => cards().length === 2, "another is held")
  main.send({ type: "control_response", response: { subtype: "success", request_id: cards()[1].request_id, response: { behavior: "deny", message: "no" } } } as Outgoing)
  main.say("MAIN_AFTER_DECLINE")
  await wait(() => main.replies().some((t) => t.includes("REPLY_TO MAIN_AFTER_DECLINE")), "and after one is declined")
  assert.equal(notices(main.messages()), 2)
  const { id: holdingId } = await (await post({ parent: goalId })).json() as any
  const holding = await open(holdingId)
  main.say(`MAIN_TELLS ${holdingId}`)
  await wait(() => holding.messages().some((m) => m.type === "control_request" && m.request_id.startsWith("held-message:")), "a side chat holds one too")
  assert.equal((await post({ id: holdingId, closed: true, keep: true })).status, 200, "and closes all the same")
  await main.control({ subtype: "set_permission_mode", mode: "default" })
  await main.control({ subtype: "apply_flag_settings", settings: { crossSessionInbound: "hold" } })
  passer.say("SIDE_PASS to one that holds, port 5151")
  await wait(() => cards().length === 3, "a setting holds one")
  await main.control({ subtype: "apply_flag_settings", settings: { crossSessionInbound: null } })
  await wait(() => notices(main.messages()) === 3, "delivered once the setting is gone")
  assert.ok(main.messages().some((m) => m.type === "control_cancel_request" && m.request_id === cards()[2].request_id), "without leaving its card open")
  const refusals = () => requests.filter((r) => r.last.includes("is not accepting cross-session messages")).length
  await main.control({ subtype: "apply_flag_settings", settings: { crossSessionInbound: "refuse" } })
  passer.say("SIDE_PASS to one that refuses, port 6060")
  await wait(() => refusals() > 0, "refused")
  await main.control({ subtype: "apply_flag_settings", settings: { crossSessionInbound: null } })
  assert.equal(notices(main.messages()), 3, "nor is what is refused")
  await wait(async () => !(await fetch(`http://127.0.0.1:${port}/api/runs`).then((r) => r.json() as Promise<any[]>)).some((r) => r.sessionId === passId && r.busy), "side chat idle")
  passer.say("SIDE_FAIL")
  await wait(async () => (await summary(passId)).error?.includes("SCRIPTED_FAILURE"), "its failure is listed")
  assert.ok((await summary(passId)).errorAt >= before)
  const { id: skillId } = await (await post({ parent })).json() as any
  const skill = await open(skillId)
  skill.say("/side-skill")
  await wait(() => skill.results() === 1, "skill answered")
  await wait(async () => (await summary(skillId)).lastReplyAt >= before, "a reply to a command is listed too")
  console.log("PASS a side chat passes a message to its session, which shows it, and lists its latest reply or failure")

  const image = { type: "image" as const, source: { type: "base64" as const, media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" } }
  passer.say("SIDE_HANG again")
  await wait(() => requests.some((r) => r.last.includes("SIDE_HANG again")), "busy again")
  passer.say("SIDE_QUEUED one")
  passer.send({ type: "user", message: { role: "user", content: [{ type: "text", text: "SIDE_QUEUED two" }, image] }, parent_tool_use_id: null })
  await wait(() => passer.events.some((e) => e.kind === "queue" && e.messages.length === 2), "messages queued")
  const closing = await (await post({ id: passId, closed: true })).json() as any
  assert.deepEqual(closing, { deleted: false, unsent: ["SIDE_QUEUED one", [{ type: "text", text: "SIDE_QUEUED two" }, image]] })
  assert.ok(!requests.some((r) => r.last.includes("SIDE_QUEUED")))
  const { id: draftId } = await (await post({ parent })).json() as any
  assert.deepEqual(await (await post({ id: draftId, closed: true, keep: true })).json(), { deleted: false, unsent: [] })
  assert.equal((await summary(draftId)).closed, true, "one with a draft is kept")
  console.log("PASS closing returns the messages it never sent, and keeps a side chat with a draft")

  const detach = (id: string) => post({ id, detach: true })
  assert.equal((await post({ id: passId, closed: false })).status, 200)
  passer.say("SIDE_HANG once more")
  await wait(() => requests.some((r) => r.last.includes("SIDE_HANG once more")), "busy before moving")
  assert.equal((await detach(passId)).status, 409, "a working side chat is not moved")
  assert.equal((await detach(draftId)).status, 409, "nor an unused one")
  assert.equal((await detach(parent)).status, 409, "nor a session")
  const stopped = passer.results() + 1
  await passer.control({ subtype: "interrupt" })
  await wait(() => passer.results() === stopped, "stopped before moving")
  const moved = await detach(passId)
  assert.equal(moved.status, 200, await moved.text())
  passer.socket.close()
  assert.ok((await sessions()).some((s) => s.id === passId), "listed as a task")
  assert.equal(await summary(passId), undefined, "and no longer as a side chat")
  const whole = await shown(passId)
  assert.ok(whole.includes("MAIN_FIRST") && whole.includes("SIDE_PASS") && !whole.includes("opened a side chat"), "it shows the whole conversation")
  const task = await open(passId)
  task.say("SIDE_AGAIN_MOVED")
  await wait(() => task.replies().some((t) => t.includes("REPLY_TO SIDE_AGAIN_MOVED")), "it goes on as a task")
  assert.match(requests.find((r) => r.last.includes("SIDE_AGAIN_MOVED"))!.all, /MAIN_FIRST/)
  const movedRequest = requests.find((r) => r.last.includes("SIDE_AGAIN_MOVED"))!.all
  assert.ok(movedRequest.includes("split off from another one") && !movedRequest.includes("opened a side chat"), "it is no longer told that it is one")
  assert.ok(movedRequest.includes("leave that file as it is"), "but still which plan file is not its own")
  console.log("PASS a side chat moves out to a task with the whole conversation")

  await goalMain.control({ subtype: "set_permission_mode", mode: "acceptEdits" })
  const worktree = (session: object | null) => appendFileSync(goalFile, JSON.stringify({ type: "worktree-state", sessionId: goalId, worktreeSession: session }) + "\n")
  // Outside the project folder, as when that is a subfolder of its repository.
  mkdirSync(join(directory, "tree"))
  writeFileSync(join(directory, "tree", "moved.txt"), "WORKTREE_TEXT")
  worktree({ worktreePath: join(directory, "tree") })
  const { id: guardedId } = await (await post({ parent: goalId, effort: "medium" })).json() as any
  const readOnly = async (id: string) => (await sessions()).find((s) => s.id === goalId).sideChats.find((c: any) => c.id === id).readOnly
  assert.equal(await readOnly(guardedId), true)
  const guarded = await open(guardedId)
  guarded.say("SIDE_WRITE guarded")
  await wait(() => guarded.results() === 1, "answers beside a parent in a worktree")
  assert.ok(!existsSync(join(cwd, "guarded")) && !guarded.asks().length, "without changing anything or asking to")
  assert.ok(JSON.stringify(guarded.events).includes("can only read and search files"), "and is told why")
  assert.equal(requests.find((r) => r.last.includes("SIDE_WRITE guarded"))!.effort, "medium", "starts at the effort level asked for")
  guarded.say("SIDE_TREE")
  await wait(() => guarded.results() === 2, "reads the worktree")
  const treeRequest = requests.find((r) => r.last.includes("WORKTREE_TEXT"))
  assert.ok(treeRequest, "it can read the files its parent works on")
  assert.ok(!treeRequest.system.includes(join(directory, "tree")), "without a change to the prompt it shares with its parent")
  guarded.say("SIDE_SEARCH")
  await wait(() => guarded.results() === 3, "looks up how to pass something on")
  const search = JSON.stringify(guarded.messages().findLast((m) => m.type === "user" && JSON.stringify(m.message.content).includes("tool_result")))
  assert.ok(!search.includes("can only read and search files"), `it may load SendMessage: ${search}`)
  await guarded.control({ subtype: "apply_flag_settings", settings: { crossSessionInbound: "hold" } })
  goalMain.say(`MAIN_TELLS ${guardedId}`)
  const heldCard = () => guarded.messages().find((m) => m.type === "control_request" && m.request_id.startsWith("held-message:"))
  await wait(() => !!heldCard(), "it holds a message")
  worktree(null)
  assert.equal(await readOnly(guardedId), undefined, "no longer once it has left")
  guarded.say("SIDE_WHILE_HELD")
  await wait(() => guarded.replies().some((t) => t.includes("REPLY_TO SIDE_WHILE_HELD")), "goes on without a restart that would lose the message")
  guarded.send({ type: "control_response", response: { subtype: "success", request_id: heldCard().request_id, response: { behavior: "allow", updatedInput: {} } } } as Outgoing)
  await wait(() => guarded.replies().includes("MAIN_HEARD"), "which is delivered once approved")
  guarded.say("SIDE_WRITE released")
  await wait(() => existsSync(join(cwd, "released")), "and then it can change files")
  const now = Date.now()
  appendFileSync(goalFile, JSON.stringify({ type: "goal-state", sessionId: goalId, timestamp: new Date().toISOString(), goal: { objective: "x", status: "active", tokenBudget: null, verifyCommand: null, tokensUsed: 0, timeUsedSeconds: 0, autoContinueTurns: 0, maxAutoContinueTurns: 5, lastEvaluatorReason: null, completedAt: null, stopReason: null, createdAt: now, updatedAt: now } }) + "\n")
  const freeId = (await (await post({ parent: goalId })).json() as any).id
  const free = await open(freeId)
  free.say("SIDE_WRITE free")
  await wait(() => free.results() === 1, "one opened after it works in the parent's mode")
  assert.ok(existsSync(join(cwd, "free")) && !free.asks().length)
  const styled = () => requests.filter((r) => r.last.includes("SIDE_STYLE")).at(-1)
  free.say("SIDE_STYLE before")
  await wait(() => free.results() === 2, "answered")
  assert.ok(!styled()!.system.includes("Explanatory"))
  await goalMain.control({ subtype: "apply_flag_settings", settings: { outputStyle: "Explanatory" } })
  free.say("SIDE_STYLE after")
  await wait(() => free.results() === 3, "answered in the new style")
  assert.match(styled()!.last + styled()!.system, /Explanatory/, "it follows the parent's output style")
  const { id: imageId } = await (await post({ parent: goalId, text: "SIDE_IMAGE what is this", images: [image, { type: "text", text: "no" }] })).json() as any
  await wait(() => requests.some((r) => r.last.includes("SIDE_IMAGE")), "asked with an image")
  assert.ok(requests.find((r) => r.last.includes("SIDE_IMAGE"))!.last.includes(image.source.data))
  await wait(async () => (await sessions()).find((s) => s.id === goalId).sideChats.find((c: any) => c.id === imageId).lastReplyAt, "and answered")
  console.log("PASS a side chat only reads beside a worktree, can start at an effort level of its own, and takes images and the parent's output style")

  const { id: lateId } = await (await post({ parent })).json() as any
  const late = await open(lateId)
  late.say("SIDE_PASS_LATE port 7070")
  await wait(() => requests.some((r) => r.last.includes("SIDE_PASS_LATE")), "working when the windows close")
  for (const socket of sockets) socket.close()
  const live = () => fetch(`http://127.0.0.1:${port}/api/runs`).then((r) => r.json() as Promise<any[]>)
  await wait(async () => !(await live()).some((r) => r.sessionId === goalId), "windows closed")
  const reopened = await open(parent)
  assert.equal((await live()).filter((r) => r.sessionId === parent).length, 1, "opening it again joins the CLI kept for the side chat")
  reopened.socket.close()
  await wait(async () => (await shown(parent)).includes("the port is 7070"), "its session waits for what it passes on")
  await wait(async () => !(await live()).some((r) => [parent, lateId].includes(r.sessionId)), "and both end after it")
  console.log("PASS a session with no window stays while its side chat works")

  for (const socket of sockets) socket.close()
  assert.equal((await call(`/api/sessions/${passId}`, { method: "DELETE" })).status, 200)
  const goalChats = (await sessions()).find((s) => s.id === goalId).sideChats.filter((c: any) => c.lastReplyAt).map((c: any) => c.id)
  const { id: unusedId } = await (await post({ parent: goalId })).json() as any
  const background = await open(freeId)
  background.say("SIDE_BACKGROUND")
  await wait(() => background.results() === 1, "leaves a command running")
  const under = async () => (await sessions()).find((s) => s.id === goalId)?.sideChats.map((c: any) => c.id).sort()
  const listedBefore = await under()
  for (const query of ["", "?sideChats=keep"]) assert.equal((await call(`/api/sessions/${goalId}${query}`, { method: "DELETE" })).status, 409)
  assert.deepEqual(await under(), listedBefore, "a refused deletion moves and deletes nothing")
  background.say("SIDE_HANG while the command runs")
  await wait(() => requests.some((r) => r.last.includes("SIDE_HANG while the command runs")), "answering as its command runs")
  assert.equal((await call(`/api/sessions/${goalId}`, { method: "DELETE" })).status, 409)
  assert.ok((await live()).some((r) => r.sessionId === freeId && r.busy && !r.interrupted), "a refused deletion does not stop its turn")
  await background.control({ subtype: "interrupt" })
  let only!: Response
  await wait(async () => (only = await call(`/api/sessions/${goalId}?sideChats=keep`, { method: "DELETE" })).status !== 409, "and once its command ends it can go")
  assert.equal(only.status, 200, await only.text())
  const left = (await sessions()).map((s) => s.id)
  assert.ok(goalChats.length > 1 && goalChats.every((id: string) => left.includes(id)), "its side chats are tasks now")
  assert.ok(!left.includes(goalId) && !left.includes(unusedId), "but not one with nothing asked in it")
  const alone = await open(guardedId)
  alone.say("SIDE_ALONE")
  await wait(() => alone.results() === 1, "goes on by itself")
  const aloneRequest = requests.find((r) => r.last.includes("SIDE_ALONE"))!.all
  assert.ok(aloneRequest.includes("has since been deleted") && !aloneRequest.includes("may still be working"), "knowing the other task is gone")
  alone.socket.close()
  for (const id of goalChats) assert.equal((await call(`/api/sessions/${id}`, { method: "DELETE" })).status, 200)
  const deleted = await call(`/api/sessions/${parent}`, { method: "DELETE" })
  assert.equal(deleted.status, 200, await deleted.text())
  assert.deepEqual(await sessions(), [])
  console.log("PASS deleting a session deletes its side chats, or leaves them as tasks")
} catch (error) {
  bridge.kill("SIGTERM")
  console.error(await new Response(bridge.stderr).text().catch(() => ""))
  throw error
} finally {
  for (const socket of sockets) socket.close()
  bridge.kill("SIGTERM")
  await bridge.exited
  provider.stop(true)
  rmSync(directory, { recursive: true, force: true })
}
