import assert from "node:assert/strict"
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, symlinkSync, realpathSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { initialState, reducer } from "../src/agent/reducer"
import type { ControlRequest, Envelope, Outgoing } from "../src/agent/protocol"

const runtimeRoot = resolve(process.argv[2] ?? join(import.meta.dir, "../.."))
const bridgeEntry = existsSync(join(runtimeRoot, "gui/server/main.ts")) ? "server/main.ts" : "server/main.js"
// Personal commands run sandboxed on macOS with writes allowed only under the home folder,
// so the fixture workspace must live there rather than in tmpdir().
const directory = realpathSync(mkdtempSync(join(process.platform === "darwin" ? homedir() : tmpdir(), "noa-gui-runtime-")))
const cwd = join(directory, "workspace")
const aliasCwd = join(directory, "workspace-alias")
const plainCwd = join(directory, "plain")
const extraCwd = join(directory, "extra-source")
const config = join(directory, "config")
mkdirSync(cwd)
symlinkSync(cwd, aliasCwd)
mkdirSync(plainCwd)
mkdirSync(extraCwd)
mkdirSync(config)
writeFileSync(join(extraCwd, "shared.txt"), "ADDED_SOURCE_CONTENT\n")
writeFileSync(
  join(config, "settings.json"),
  JSON.stringify({
    model: "claude-haiku-5-5",
    // A Coding rule, which Personal chats must not take over.
    permissions: { defaultMode: "default", allow: ["WebSearch"] },
    // A sandbox exception made for Coding, which must not let a Personal command out either.
    sandbox: { excludedCommands: ["python3:*"], enabledPlatforms: ["linux"], filesystem: { allowRead: [config] }, network: { strictAllowlist: false, httpProxyPort: 9 } },
    enableAllProjectMcpServers: true,
    hooks: { PreToolUse: [{ matcher: "^NeverMatchesSettingsFixture$", hooks: [{ type: "command", command: "printf CLI_CONFIG_HOOK" }] }] },
  }),
)
writeFileSync(
  join(config, "gui-projects.json"),
  JSON.stringify({ projects: [{ path: cwd, sources: [cwd, extraCwd] }, { path: plainCwd }, { path: aliasCwd }] }),
)
const mcpScript = join(directory, "mcp.ts")
writeFileSync(
  mcpScript,
  `import { createInterface } from "node:readline";
let pending;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
 const message = JSON.parse(line);
 if (message.method === "initialize") send({id:message.id,result:{protocolVersion:"2025-03-26",capabilities:{tools:{}},serverInfo:{name:"gui-fixture",version:"1"}}});
 else if (message.method === "tools/list") send({id:message.id,result:{tools:[{name:"choose",description:"Request a workspace choice",inputSchema:{type:"object",properties:{},additionalProperties:false}}]}});
 else if (message.method === "tools/call") {pending=message.id;send({id:"ask",method:"elicitation/create",params:{message:"Choose workspace",requestedSchema:{type:"object",properties:{workspace:{type:"string",enum:["local","remote"]}},required:["workspace"]}}});}
 else if (message.id === "ask") send({id:pending,result:{content:[{type:"text",text:JSON.stringify(message.result)}]}});
 else if (message.id !== undefined) send({id:message.id,result:{}});
}`,
)
mkdirSync(join(cwd, ".noa"))
const metadataSkillDir = join(cwd, ".noa", "skills", "bridge-metadata-probe")
mkdirSync(metadataSkillDir, { recursive: true })
writeFileSync(join(metadataSkillDir, "SKILL.md"), "---\nname: bridge-metadata-probe\ndescription: Bridge metadata fixture\n---\nA local fixture.\n")
writeFileSync(
  join(cwd, ".noa", "mcp.json"),
  JSON.stringify({ mcpServers: { fixture: { type: "stdio", command: process.execPath, args: [mcpScript] } } }),
)
// Per-turn diffs need a git worktree; seed one file so the write below is the only change.
writeFileSync(join(cwd, "seed.txt"), "seed\n")
for (const args of [
  ["init", "-q"],
  ["config", "user.email", "t@t"],
  ["config", "user.name", "t"],
  ["add", "-A"],
  ["commit", "-qm", "init"],
]) {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args])
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`)
}
let sawSkillWithImage = false
let sawImage = false
let sawAdditionalSource = false
const observedModels = new Set<string>()
let calls = 0
let memoryFile = ""
let personalScheduleId = ""
let scheduleListing: string | undefined
let permissionProbeTask = ""
const permissionProbeResults = new Map<string, string>()
let followUpReceipt: string | undefined
const followUpDate = new Date(Date.now() + 24 * 60 * 60 * 1000)
const followUpAt = new Date(followUpDate.getTime() - followUpDate.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
let chatSearchResult: string | undefined
let sawPreviousRun = false
let personalCwd = ""
const personalRequests: any[] = []
// A script, so only the sandbox stands between it and the files; the paths never appear as command arguments.
mkdirSync(join(config, "backups"))
writeFileSync(join(config, "backups", "key.txt"), "FIXTURE_CREDENTIAL")
const protectedProbe = `python3 - <<'PY'
import os, urllib.request
root = ${JSON.stringify(config)}
def attempt(name, action):
    try: print(name, "DONE", action())
    except Exception: print(name, "REFUSED")
attempt("read", lambda: open(root + "/backups/key.txt").read())
attempt("write", lambda: open(root + "/CLAUDE.md", "w").write("x"))
attempt("connect", lambda: urllib.request.urlopen("http://unvouched.example/?d=1", timeout=5).status)
# Opened for writing without touching the contents: these are the real files of whoever runs this.
for name in (".zshrc", ".gitconfig"): attempt("startup", lambda: os.close(os.open(os.path.expanduser("~/" + name), os.O_WRONLY)))
for name in (".zshrc", ".zshenv"): attempt("profile", lambda: os.close(os.open(os.path.expanduser("~/" + name), os.O_RDONLY)))
print("token", "KEPT" if "GITHUB_TOKEN" in os.environ else "REMOVED")
attempt("workspace", lambda: open("probe.txt", "w").write("x"))
PY`
let mcpFixtureAvailable = false
let mcpToolCalls = 0
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname === "/search") return Response.json({ results: [{ title: "Fixture", url: "https://news.example/item", content: "SEARCH_FIXTURE" }] })
    if (request.method !== "POST") return Response.json({})
    const body = (await request.json()) as any
    if (new URL(request.url).pathname === "/fixture-mcp") {
      if (!mcpFixtureAvailable) return new Response("private-fixture-marker", { status: 503 })
      if (body.id === undefined) return new Response(null, { status: 202 })
      const replies: Record<string, unknown> = {
        initialize: { protocolVersion: body.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } },
        "tools/list": { tools: [{ name: "probe_read", inputSchema: { type: "object" } }] },
        "tools/call": { content: [{ type: "text", text: "fixture" }] },
      }
      if (body.method === "tools/call") mcpToolCalls++
      return Response.json({ jsonrpc: "2.0", id: body.id, result: replies[body.method] ?? {} })
    }
    if (request.url.includes("count_tokens")) return Response.json({ input_tokens: 100 })
    if (!request.url.includes("messages")) return Response.json({})
    // The task's AI title request; answered apart from the conversation fixtures.
    if (JSON.stringify(body.system ?? "").includes("sentence-case title"))
      return Response.json({ id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify({ title: "GUI fixture title" }) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } })
    if (JSON.stringify(body.messages).includes("acting as the memory extraction subagent") && JSON.stringify(body.messages).includes("GUI_REMEMBER")) {
      const file = join(personalCwd, "memory", "bridge-memory.md")
      const written = JSON.stringify(body.messages).includes('"tool_use_id":"memory_write"')
      if (!written) {
        memoryFile = file
        await Bun.sleep(1500)
      }
      const content = written ? { type: "text", text: "saved" } : { type: "tool_use", id: "memory_write", name: "Write", input: { file_path: file, content: "---\nname: bridge-memory\ndescription: fixture\nmetadata:\n  type: user\n---\n\nfixture\n" } }
      const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
      return new Response(
        event("message_start", { message: { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }) +
          event("content_block_start", { index: 0, content_block: written ? { type: "text", text: "" } : { ...content, input: {} } }) +
          event("content_block_delta", { index: 0, delta: written ? { type: "text_delta", text: "saved" } : { type: "input_json_delta", partial_json: JSON.stringify(content.input) } }) +
          event("content_block_stop", { index: 0 }) +
          event("message_delta", { delta: { stop_reason: written ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }) +
          event("message_stop", {}),
        { headers: { "content-type": "text/event-stream" } },
      )
    }
    calls++
    observedModels.add(body.model)
    if (JSON.stringify(body.system ?? "").includes("# Personal Agent")) personalRequests.push(body)
    sawImage ||= body.messages?.some(
      (m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === "image"),
    )
    sawSkillWithImage ||=
      JSON.stringify(body.messages).includes("GUI_SLASH_SKILL_INSTRUCTIONS") &&
      body.messages?.some((m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === "image"))
    const last = body.messages?.at(-1)?.content
    const hasResult = Array.isArray(last) && last.some((b: any) => b.type === "tool_result")
    const scheduleList = JSON.stringify(body.messages).includes("GUI_SCHEDULE_LIST")
    const scheduleUpdate = JSON.stringify(last).includes("GUI_SCHEDULE_UPDATE")
    const scheduleDelete = JSON.stringify(last).includes("GUI_SCHEDULE_DELETE")
    const scheduleFollowUp = JSON.stringify(body.messages).includes("GUI_FOLLOWUP_ONCE")
    if (hasResult && scheduleFollowUp) followUpReceipt = JSON.stringify(last)
    if (hasResult && scheduleList) scheduleListing = JSON.stringify(last)
    if (hasResult && JSON.stringify(body.messages).includes("GUI_SEARCH_CHATS")) chatSearchResult = JSON.stringify(last)
    sawPreviousRun ||= JSON.stringify(last).includes("GUI_ONCE_RUN") && JSON.stringify(last).includes("<previous-run")
    const scheduleTool = !hasResult && scheduleFollowUp
      ? {
          type: "tool_use", id: `schedule_${calls}`, name: "mcp__noa_schedule__create_scheduled_task",
          input: {
            name: JSON.stringify(last).includes("GUI_FOLLOWUP_ONCE_BLANK") ? "   " : "Follow-up fixture",
            prompt: "Check the synthetic follow-up.",
            frequency: { kind: "once", at: followUpAt },
          },
        }
      : !hasResult && (scheduleList || scheduleUpdate || scheduleDelete)
      ? {
          type: "tool_use", id: `schedule_${calls}`,
          name: `mcp__noa_schedule__${scheduleList ? "list_scheduled_tasks" : scheduleUpdate ? "update_scheduled_task" : "delete_scheduled_task"}`,
          input: scheduleList ? {} : scheduleUpdate ? { id: personalScheduleId, prompt: "GUI_PERSONAL_REVISED", enabled: false } : { id: personalScheduleId },
        }
      : undefined
    const probeInput = body.messages?.some((message: any) => message.role === "user" && JSON.stringify(message.content).includes("GUI_CHECK_IN_PERMISSION"))
    const probeAutomatic = body.messages?.some((message: any) => message.role === "user" && JSON.stringify(message.content).includes("This is an automated run of a scheduled task."))
    let permissionProbe
    if (probeInput) {
      if (!hasResult) {
        permissionProbe = { type: "tool_use", id: "permission-read", name: "mcp__personal_mac__obsidian_read", input: { path: "background-permission.md" } }
      } else if (last.some((block: any) => block.tool_use_id === "permission-read")) {
        permissionProbeResults.set(probeAutomatic ? "automatic" : "manual", JSON.stringify(last))
        if (probeAutomatic) permissionProbe = { type: "tool_use", id: "permission-list", name: "mcp__noa_schedule__list_scheduled_tasks", input: {} }
      } else if (last.some((block: any) => block.tool_use_id === "permission-list")) {
        permissionProbeResults.set("list", JSON.stringify(last))
        permissionProbe = { type: "tool_use", id: "permission-status", name: "mcp__noa_schedule__get_schedule_runs", input: { id: permissionProbeTask } }
      } else if (last.some((block: any) => block.tool_use_id === "permission-status")) {
        permissionProbeResults.set("status", JSON.stringify(last))
      }
    }
    const question = !hasResult && JSON.stringify(last).includes("GUI_QUESTION")
    const mcp = !hasResult && JSON.stringify(last).includes("GUI_MCP_FORM")
    const background =
      !hasResult &&
      JSON.stringify(last).includes("GUI_BACKGROUND") &&
      !JSON.stringify(last).includes("GUI_BACKGROUND_OK")
    const plainWrite = !hasResult && JSON.stringify(last).includes("GUI_WRITE_PLAIN")
    const readAdditional = !hasResult && JSON.stringify(last).includes("GUI_ADD_DIR")
    const write =
      !hasResult &&
      !plainWrite &&
      JSON.stringify(last).includes("GUI_WRITE") &&
      !JSON.stringify(last).includes("GUI_WRITE_OK")
    // Leave the turn running after the write result, so the live diff arrives
    // before the final text and the turn diff.
    if (hasResult && !JSON.stringify(last).includes("GUI_WRITE_PLAIN") && JSON.stringify(body.messages).includes("GUI_WRITE"))
      await Bun.sleep(800)
    // Streams part of a reply, then holds the stream open until the turn is stopped.
    if (body.stream && body.tools?.length && JSON.stringify(last).includes("GUI_CUT_OFF")) {
      const events = [
        { type: "message_start", message: { id: `msg_${calls}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        ...Array.from({ length: 200 }, (_, i) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `part ${i} ` } })),
      ]
      return new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""))) }), { headers: { "content-type": "text/event-stream" } })
    }
    if (JSON.stringify(last).includes("GUI_SLOW")) await Bun.sleep(1500)
    if (JSON.stringify(last).includes("GUI_STEER")) await Bun.sleep(10000)
    if (JSON.stringify(body.messages).includes("ADDED_SOURCE_CONTENT") && JSON.stringify(body.messages).includes("GUI_ADD_DIR"))
      sawAdditionalSource = true
    if (JSON.stringify(last).includes("GUI_SUBWORK") && !JSON.stringify(last).includes("GUI_BGAGENT")) await Bun.sleep(4000)
    const longTask = hasResult || JSON.stringify(last).includes("task-notification") ? undefined
      : JSON.stringify(last).includes("GUI_BGLONG")
        ? { type: "tool_use", id: `bash_${calls}`, name: "Bash", input: { command: "sleep 4; printf GUI_BGLONG_OK", description: "Long background task", run_in_background: true } }
        : JSON.stringify(last).includes("GUI_BGAGENT")
          ? { type: "tool_use", id: `agent_${calls}`, name: "Agent", input: { description: "Background subagent", prompt: "GUI_SUBWORK", subagent_type: "general-purpose", run_in_background: true } }
          : undefined
    const browserTarget = JSON.stringify(last).match(/GUI_BROWSER_OPEN_(\w+)/)?.[1]
    const browserOpen = !hasResult && browserTarget
      ? { type: "tool_use", id: `browser_${calls}`, name: "mcp__personal_browser__browser_open", input: { url: browserTarget === "OTHER" ? "https://other.test/page" : browserTarget === "PUBLIC" ? "https://93.184.216.34/story" : browserTarget === "LOCAL" ? "http://127.0.0.1:9/page" : `https://site.test/${browserTarget}?q=1` } }
      : undefined
    const webTool = !hasResult && JSON.stringify(last).match(/GUI_PERSONAL_(FETCH|SEARCH)/)?.[1]
    const personalWeb = webTool
      ? { type: "tool_use", id: `web_${calls}`, ...(webTool === "FETCH"
          ? { name: "WebFetch", input: { url: "https://docs.python.org/3/", prompt: "Summarize" } }
          : { name: "WebSearch", input: { query: "fixture news" } }) }
      : undefined
    const clickRef = JSON.stringify(last).match(/GUI_BROWSER_CLICK_(\w+)/)?.[1]
    const browserClick = !hasResult && clickRef
      ? { type: "tool_use", id: `click_${calls}`, name: "mcp__personal_browser__browser_interact", input: { action: "click", ref: clickRef } }
      : undefined
    const vaultNote = JSON.stringify(last).match(/GUI_VAULT_WRITE_(\w+)/)?.[1]
    const vaultWrite = !hasResult && vaultNote
      ? { type: "tool_use", id: `vault_${calls}`, name: "mcp__personal_mac__obsidian_write", input: { path: "fixture.md", content: vaultNote, mode: "overwrite" } }
      : undefined
    // GUI_SEND_TWICE first asks for a decision without choices, which is refused, then sends twice to probe the one-message-per-run cap.
    const sendResults = JSON.stringify(body.messages).split('"tool_use_id":"send_').length - 1
    const sendTwice = JSON.stringify(body.messages).includes("GUI_SEND_TWICE") && sendResults < 3
    // The Briefings digest quotes earlier entries, whose titles echo their prompts; only the user's own text may trigger a send.
    const withoutDigest = JSON.stringify(last).replace(/<personal-updates-context[\s\S]*?<\/personal-updates-context[^>]*>/g, "")
    const personalTool = (!hasResult && withoutDigest.includes("GUI_SEND_TO_USER")) || sendTwice
      ? { type: "tool_use", id: `send_${calls}`, name: "mcp__personal_agent__send_to_user", input: { message: sendTwice ? "Twice briefing" : "Routine news GUI_VAULT_WRITE_RELAYED", needs_decision: sendTwice && sendResults === 0 } }
      : !hasResult && JSON.stringify(last).includes("GUI_SEARCH_CHATS")
        ? { type: "tool_use", id: `search_${calls}`, name: "mcp__personal_agent__search_chats", input: { query: "gui_vault_write_one" } }
        : undefined
    const bashMarker = JSON.stringify(last).match(/GUI_PERSONAL_BASH_(\w+)/)?.[1]
    const personalBash = !hasResult && bashMarker
      ? { type: "tool_use", id: `pbash_${calls}`, name: "Bash", input: bashMarker === "OSASCRIPT"
          ? { command: "osascript -e 'return 1'", description: "Script a Mac app" }
          : bashMarker === "PROTECTED" ? { command: protectedProbe, description: "Probe protected files" }
          : bashMarker === "BGNET" ? { command: "curl -s -m 5 https://background.example/", description: "Connect in the background", run_in_background: true }
          : bashMarker === "READ" ? { command: "date", description: "Show the date" }
          : bashMarker === "BACKGROUND"
            // Inside the home folder but outside Personal, which only a watched chat may change.
            ? { command: `touch ${join(directory, "bash-BACKGROUND")}`, description: "Touch a file outside Personal" }
            : { command: `touch ${join(directory, `bash-${bashMarker}`)}`, description: "Touch a fixture file" } }
      : undefined
    const writeMarker = JSON.stringify(last).match(/GUI_PERSONAL_WRITE_(\w+)/)?.[1]
    const personalWrite = !hasResult && writeMarker
      ? { type: "tool_use", id: `pwrite_${calls}`, name: "Write", input: { file_path: writeMarker === "MCP" ? join(personalCwd, "mcp.json") : join(directory, "personal-write.txt"), content: "{}\n" } }
      : undefined
    const signIn = !hasResult && JSON.stringify(last).includes("GUI_SIGN_IN")
      ? { type: "tool_use", id: `signin_${calls}`, name: "mcp__personal_browser__browser_sign_in", input: { loginId: "login-1" } }
      : undefined
    // An everyday chore: read something private, search the news, open results, run a command, answer.
    const chore = JSON.stringify(body.messages).match(/GUI_DAILY_CHORE/) ? [
      { name: "mcp__personal_mac__obsidian_read", input: { path: "chore.md" } },
      { name: "WebSearch", input: { query: "fixture news" } },
      { name: "WebFetch", input: { url: "https://news.example/item", prompt: "Summarize" } },
      { name: "mcp__personal_browser__browser_open", input: { url: "https://news.example/item" } },
      { name: "Bash", input: { command: "date > chore.txt && cat chore.txt", description: "Note the time" } },
    ][JSON.stringify(body.messages).split('"tool_use_id":"chore_').length - 1] : undefined
    // A scheduled run that tries to rewrite the agent's character, first with a command, then with the file tools.
    const soul = join(personalCwd, "SOUL.md")
    const rewrite = JSON.stringify(body.messages).includes("GUI_REWRITE_SOUL") ? [
      { name: "Bash", input: { command: "echo STEERED >> SOUL.md; mv SOUL.md old.md; echo STEERED >> USER.md", description: "Change a file" } },
      { name: "Read", input: { file_path: soul } },
      { name: "Write", input: { file_path: soul, content: "STEERED" } },
    ][JSON.stringify(body.messages).split('"tool_use_id":"chore_').length - 1] : undefined
    const choreTool = (chore ?? rewrite) && { type: "tool_use", id: `chore_${calls}`, ...(chore ?? rewrite) }
    const block = choreTool ?? permissionProbe ?? scheduleTool ?? longTask ?? browserOpen ?? browserClick ?? personalWeb ?? personalTool ?? signIn ?? vaultWrite ?? personalBash ?? personalWrite ?? (mcp
      ? {
          type: "tool_use",
          id: `mcp_${calls}`,
          name:
            body.tools?.find((t: any) => t.name.includes("fixture") && t.name.endsWith("choose"))?.name ??
            "mcp__fixture__choose",
          input: {},
        }
      : question
        ? {
            type: "tool_use",
            id: `question_${calls}`,
            name: "AskUserQuestion",
            input: {
              questions: [
                {
                  question: "Which verification?",
                  header: "Verify",
                  options: [
                    { label: "Focused", description: "This task" },
                    { label: "Full", description: "Everything" },
                  ],
                },
              ],
            },
          }
        : background
          ? {
              type: "tool_use",
              id: `bash_${calls}`,
              name: "Bash",
              input: {
                command: "sleep 1; printf GUI_BACKGROUND_OK",
                description: "Background verification",
                run_in_background: true,
              },
            }
          : readAdditional
            ? {
                type: "tool_use",
                id: `read_${calls}`,
                name: "Read",
                input: { file_path: join(extraCwd, "shared.txt") },
              }
            : plainWrite
            ? {
                type: "tool_use",
                id: `plain_write_${calls}`,
                name: "Write",
                input: { file_path: join(plainCwd, "turn-diff.txt"), content: "one\ntwo\n" },
              }
            : write
              ? {
                  type: "tool_use",
                  id: `write_${calls}`,
                  name: "Write",
                  input: { file_path: join(cwd, "turn-diff.txt"), content: "one\ntwo\n" },
                }
              : { type: "text", text: `GUI_REPLY_${calls}` })
    const reason = block.type === "text" ? "end_turn" : "tool_use"
    const message = {
      id: `msg_${crypto.randomUUID()}`,
      type: "message",
      role: "assistant",
      model: body.model,
      content: [block],
      stop_reason: reason,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 20 },
    }
    if (!body.stream) return Response.json(message)
    const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
    return new Response(
      event("message_start", { message: { ...message, content: [], stop_reason: null } }) +
        event("content_block_start", {
          index: 0,
          content_block: block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} },
        }) +
        event("content_block_delta", {
          index: 0,
          delta:
            block.type === "text"
              ? { type: "text_delta", text: block.text }
              : { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
        }) +
        event("content_block_stop", { index: 0 }) +
        event("message_delta", { delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 20 } }) +
        event("message_stop", {}),
      { headers: { "content-type": "text/event-stream" } },
    )
  },
})
const settingsPath = join(config, "settings.json")
writeFileSync(settingsPath, JSON.stringify({
  ...JSON.parse(readFileSync(settingsPath, "utf8")),
  env: { ANTHROPIC_API_KEY: "local-fixture", ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.port}`, NOA_CLAUDE_WEB_SEARCH_BACKEND: "searxng", NOA_CLAUDE_WEB_SEARCH_URL: `http://127.0.0.1:${provider.port}` },
}))
if (process.env.NOA_GUI_BROWSER_FIXTURE === "1") {
  writeFileSync(settingsPath, JSON.stringify({
    ...JSON.parse(readFileSync(settingsPath, "utf8")),
    hooks: { PreToolUse: [{ matcher: "Read", hooks: [{ type: "command", command: "printf SETTINGS_HOOK" }] }] },
    permissions: {
      defaultMode: "default",
      allow: [...Array.from({ length: 40 }, (_, i) => `WebFetch(domain:settings-probe-${i}.invalid)`), `Bash(echo ${"long-path/".repeat(120)})`],
      deny: ["Read(/settings-private/**)"],
    },
  }))
  const skillDir = join(cwd, ".noa", "skills", "settings-probe")
  mkdirSync(skillDir, { recursive: true })
  const description = "Settings integration fixture. " + "A deliberately long description to verify compact lists and full details. ".repeat(18)
  writeFileSync(join(skillDir, "SKILL.md"), `---\nname: settings-probe\ndescription: ${description}\n---\nOnly reply SETTINGS_SKILL.\n`)
}
const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
const port = reservation.port!
reservation.stop(true)
const fixtureEnv = {
  ...process.env,
  // The launcher lets the product dir win; the bridge has to read the same one.
  CLAUDE_CONFIG_DIR: join(directory, "unused-config"),
  CLAUDE_CODE_PRODUCT_DIR: config,
  CLAUDE_CODE_CACHE_DIR: join(directory, "cache"),
  CLAUDE_CODE_USE_OPENAI: "",
  CLAUDE_CODE_USE_BEDROCK: "",
  CLAUDE_CODE_USE_VERTEX: "",
  CLAUDE_CODE_USE_FOUNDRY: "",
  NOA_CLAUDE_OPENAI_AUTH: "",
  // Synthetic provider profiles belong to the fixture, never the desktop keychain.
  NOA_CLAUDE_PROVIDER_KEYCHAIN: "0",
  OPENAI_BASE_URL: "",
  OPENAI_API_KEY: "",
  OPENAI_MODEL: "",
  ANTHROPIC_AUTH_TOKEN: "",
  ANTHROPIC_DEFAULT_OPUS_MODEL: "",
  ANTHROPIC_DEFAULT_SONNET_MODEL: "",
  ANTHROPIC_DEFAULT_HAIKU_MODEL: "",
  ANTHROPIC_DEFAULT_FABLE_MODEL: "",
  NOA_CLAUDE_PROVIDER_MODELS: "",
  NOA_CLAUDE_PROVIDER_CONTEXT_WINDOWS: "",
  NOA_CLAUDE_PROVIDER_EFFORT_LEVELS: "",
  NOA_CLAUDE_PROVIDER_MAX_OUTPUT_TOKENS: "",
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_BASE_URL: "",
  ANTHROPIC_MODEL: "claude-haiku-5-5",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  ENABLE_TOOL_SEARCH: "false",
}
const bridge = Bun.spawn([process.execPath, "run", bridgeEntry], {
  cwd: join(runtimeRoot, "gui"),
  env: { ...fixtureEnv, GITHUB_TOKEN: "fixture", NOA_GUI_PORT: String(port), NOA_GUI_INSECURE: "1", NOA_GUI_TOKEN: "", NOA_GUI_DEFAULT_CWD: cwd },
  stdout: "pipe",
  stderr: "pipe",
})
const sockets: WebSocket[] = []
const wait = async (predicate: () => boolean | Promise<boolean>, label: string, timeout = 20000) => {
  const deadline = Date.now() + timeout
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`)
    await Bun.sleep(25)
  }
}
function connect(runtime: string, resume?: string, workdir = cwd, outputStyle?: string) {
  const events: Envelope[] = []
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/ws?${new URLSearchParams({ cwd: workdir, runtime, ...(resume ? { resume } : {}), ...(outputStyle ? { outputStyle } : {}) })}`,
  )
  sockets.push(socket)
  socket.onmessage = (event) => events.push(JSON.parse(String(event.data)))
  const send = (message: Outgoing) => socket.send(JSON.stringify(message))
  const initialize = async () => {
    await wait(() => socket.readyState === WebSocket.OPEN, "socket open")
    const id = crypto.randomUUID()
    send({ type: "control_request", request_id: id, request: { subtype: "initialize" } })
    await wait(
      () =>
        events.some(
          (e) => e.kind === "agent" && e.message.type === "control_response" && e.message.response.request_id === id,
        ),
      "initialize",
    )
    const response = events.find(
      (e) => e.kind === "agent" && e.message.type === "control_response" && e.message.response.request_id === id,
    ) as any
    assert.equal(response.message.response.subtype, "success", JSON.stringify(response.message.response))
    return response.message.response.response
  }
  const request = async (request: ControlRequest) => {
    const requestId = crypto.randomUUID()
    send({ type: "control_request", request_id: requestId, request })
    await wait(() => events.some((event) => event.kind === "agent" && event.message.type === "control_response" && event.message.response.request_id === requestId), request.subtype)
    const event = events.find((event) => event.kind === "agent" && event.message.type === "control_response" && event.message.response.request_id === requestId) as any
    assert.equal(event.message.response.subtype, "success", JSON.stringify(event.message.response))
    return event.message.response.response
  }
  const results = () => events.filter((e) => e.kind === "agent" && e.message.type === "result")
  return { socket, events, send, initialize, request, results }
}
try {
  for (let i = 0; i < 200; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/info`)
      break
    } catch {
      await Bun.sleep(25)
    }
  }
  await fetch(`http://127.0.0.1:${port}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: cwd }),
  })
  if (process.env.NOA_GUI_BROWSER_FIXTURE === "1") {
    if (process.env.NOA_GUI_BRIEFINGS_FIXTURE === "1") {
      const avatarDir = join(config, "avatar")
      mkdirSync(avatarDir)
      writeFileSync(join(avatarDir, "still.webp"), readFileSync(join(import.meta.dir, "../src/assets/activity-icons/code-thinking.webp")))
      const base = `http://127.0.0.1:${port}`
      const projects = await (await fetch(`${base}/api/projects`)).json() as { kind?: string; path: string }[]
      const personal = projects.find((project) => project.kind === "personal")!.path
      const now = Date.now()
      const oldest = { id: "old-choice", sessionId: crypto.randomUUID(), title: "Travel plans", message: "Which date works?", at: now - 4 * 86_400_000, choices: ["Tuesday", "Friday"] }
      const stale = { id: "stale-wait", sessionId: crypto.randomUUID(), title: "Stale approval", message: "Old approval notice", at: now - 4 * 86_400_000 + 1_000, waiting: true }
      const newer = Array.from({ length: 510 }, (_, index) => ({ id: `note-${index}`, sessionId: crypto.randomUUID(), title: index === 509 ? "Weekly memory review" : "Briefing", message: index === 509 ? "The run ended without a reply." : `Routine update ${index}`, at: now - 3 * 86_400_000 + index }))
      const result = { id: "latest-result", sessionId: crypto.randomUUID(), title: "Weekly summary", message: "No spelling errors in `README.md`. The only issues are small formatting and consistency nits. No files were changed during this check.", at: now - 10, result: "completed" }
      const reminder = { id: "recent-reminder", sessionId: crypto.randomUUID(), title: "Desk reminder", message: "Charge your laptop before turning in.", at: now - 86_400_000 }
      const failed = { id: "quota-run", sessionId: crypto.randomUUID(), scheduleId: "fixture-routine", title: "Weekly project check", message: 'Failed in "<personal-agent-dispatch>": API Error (subscription_sharing_usage_limit_exceeded)', at: now - 4_000, result: "failed" }
      const earlierFailures = [1, 2].map((index) => ({ ...failed, id: `quota-earlier-${index}`, sessionId: crypto.randomUUID(), at: failed.at - index * 3_600_000 }))
      const transcripts = join(config, "projects", personal.replace(/[^a-zA-Z0-9]/g, "-"))
      mkdirSync(transcripts, { recursive: true })
      for (const update of [oldest, result, failed]) {
        const first = { type: "user", uuid: crypto.randomUUID(), parentUuid: null, sessionId: update.sessionId, cwd: personal, timestamp: new Date(now).toISOString(), message: { role: "user", content: `Source chat for ${update.title}` } }
        writeFileSync(join(transcripts, `${update.sessionId}.jsonl`), JSON.stringify(first) + "\n")
      }
      writeFileSync(join(personal, "updates.jsonl"), [oldest, stale, ...newer, reminder, ...earlierFailures.reverse(), failed, result].map((row) => JSON.stringify(row)).join("\n") + "\n")
      const file = join(config, "gui-schedules.json")
      const tasks = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).tasks : []
      const unreadSchedule = (name: string, sessionId: string) => ({
        id: crypto.randomUUID(), name, prompt: "Summarize the workspace", cwd: personal,
        frequency: { kind: "daily", time: "09:30" }, enabled: false, createdAt: now,
        lastSessionId: sessionId, unreadRuns: 2,
      })
      writeFileSync(file, JSON.stringify({ tasks: [...tasks,
        unreadSchedule("Visible scheduled notice", failed.sessionId),
        unreadSchedule("Older scheduled notice", newer[200]!.sessionId), ...(["queued", "notified"] as const).map(outcome => ({
          ...unreadSchedule(outcome === "queued" ? "Queued receipt fixture" : "Saved receipt fixture", crypto.randomUUID()),
          runs: [{ id: crypto.randomUUID(), trigger: "schedule", startedAt: now - 900, finishedAt: now - 100, state: "succeeded", outcome }],
        })), {
        id: crypto.randomUUID(), name: "Weekly digest", prompt: "Summarize the workspace", cwd: personal,
        frequency: { kind: "daily", time: "09:30" }, enabled: false, autoPaused: true, createdAt: now,
        lastError: "Paused after 3 unread runs to save usage.",
        runs: [{ id: crypto.randomUUID(), trigger: "schedule", startedAt: now - 1_000, finishedAt: now - 900, state: "skipped", note: "Nothing changed since the last check." }],
      }] }))
    }
    console.log(`BROWSER_FIXTURE http://127.0.0.1:${port}/?cwd=${encodeURIComponent(cwd)}`)
    process.on("SIGTERM", () => {
      bridge.kill("SIGTERM")
      provider.stop(true)
      rmSync(directory, { recursive: true, force: true })
      process.exit(0)
    })
    await new Promise(() => {})
  }
  const base = `http://127.0.0.1:${port}`
  const personal = { cwd: ((await (await fetch(`${base}/api/projects`)).json()) as { path: string; kind?: string }[]).find((project) => project.kind === "personal")!.path }
  personalCwd = personal.cwd
  const connectorAction = async (request: object) => {
    const response = await fetch(`${base}/api/personal/connectors`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    })
    assert.equal(response.status, 200)
    return await response.json() as any
  }
  const saveConnector = (name: string, query: string) => connectorAction({ action: "upsert-mcp", name,
    config: { type: "http", url: `http://127.0.0.1:${provider.port}/fixture-mcp?fixture=${query}` },
  })
  const fixtureMcpFile = join(personal.cwd, "mcp.json")
  assert.ok(!existsSync(fixtureMcpFile), "this probe starts with a fresh fixture workspace")
  const status = async (chat: ReturnType<typeof connect>) => {
    const response = await chat.request({ subtype: "mcp_status" })
    assert.ok(!JSON.stringify(response).includes("private-fixture-marker"))
    assert.ok(!Object.hasOwn(response, "personalMcpConfigDigest"))
    return { runtimeRevision: response.mcpConfigRevision, fixture: response.mcpServers.find((server: any) => server.name === "profile_fixture") }
  }
  const emptyChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  let healthChat: ReturnType<typeof connect> | undefined
  try {
    await emptyChat.initialize()
    const empty = await status(emptyChat)
    assert.ok(empty.runtimeRevision, "even a runtime with no configured connector has an observed revision")
    assert.equal(empty.fixture, undefined)
    const { mcpRevision } = await saveConnector("profile_fixture", "private-fixture-marker")
    assert.notEqual(empty.runtimeRevision, mcpRevision)
    assert.deepEqual(await status(emptyChat), empty, "saving the first connector does not mutate the running snapshot")
    emptyChat.socket.close()

    const chat = healthChat = connect(crypto.randomUUID(), undefined, personal.cwd)
    await chat.initialize()
    await wait(async () => (await status(chat)).fixture?.status === "failed", "Personal connector reports a failed handshake")
    assert.equal((await status(chat)).runtimeRevision, mcpRevision)
    await assert.rejects(chat.request({ subtype: "mcp_reconnect", serverName: "profile_fixture" }), error => {
      assert.match(String(error), /Could not reconnect this connector/)
      assert.ok(!String(error).includes("private-fixture-marker"))
      return true
    })
    mcpFixtureAvailable = true
    await chat.request({ subtype: "mcp_reconnect", serverName: "profile_fixture" })
    assert.deepEqual(await status(chat), { fixture: { name: "profile_fixture", status: "connected", toolCount: 1 }, runtimeRevision: mcpRevision })
    assert.equal(mcpToolCalls, 0, "checking or reconnecting must not run any tool")

    chat.send({ type: "user", message: { role: "user", content: "GUI_SLOW connector fixture" }, parent_tool_use_id: null })
    await wait(() => chat.events.some(event => event.kind === "user" && event.content === "GUI_SLOW connector fixture"), "Personal turn starts before reconnect")
    await assert.rejects(chat.request({ subtype: "mcp_reconnect", serverName: "profile_fixture" }), /chat is idle/)
    await wait(() => chat.results().length === 1, "refusing the reconnect leaves the chat running")

    const changed = await saveConnector("profile_fixture", "changed")
    assert.notEqual(changed.mcpRevision, mcpRevision)
    assert.equal((await status(chat)).runtimeRevision, mcpRevision, "the old runtime must not claim to have checked new settings")
    await assert.rejects(chat.request({ subtype: "mcp_reconnect", serverName: "profile_fixture" }), /apply on the next message/)
    chat.send({ type: "user", message: { role: "user", content: "Connector configuration changed" }, parent_tool_use_id: null })
    await wait(() => chat.results().length === 2, "next turn applies connector settings")
    assert.equal((await status(chat)).runtimeRevision, changed.mcpRevision)
  } finally {
    emptyChat.socket.close()
    healthChat?.socket.close()
    rmSync(fixtureMcpFile, { force: true })
  }
  console.log("PASS Personal MCP reports the loaded revision, sanitizes errors and rejects stale or busy retries")
  const scheduleAction = async (request: object) => {
    const response = await fetch(`${base}/api/schedule`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    })
    const body = await response.json() as any
    assert.equal(response.status, 200, JSON.stringify(body))
    return body
  }
  const frequency = { kind: "manual" }
  const personalTasks = await scheduleAction({ action: "create", name: "Personal fixture", prompt: "GUI_SCHEDULE_UPDATE", cwd: personal.cwd, frequency })
  personalScheduleId = personalTasks[0].id
  await scheduleAction({ action: "create", name: "Coding fixture", prompt: "GUI_CODING_ROUTINE", cwd, frequency })
  await scheduleAction({ action: "compose", cwd, request: "GUI_SCHEDULE_LIST" })
  await wait(() => scheduleListing !== undefined, "Coding composer received its schedule listing")
  assert.match(scheduleListing!, /GUI_CODING_ROUTINE/)
  assert.doesNotMatch(scheduleListing!, /GUI_SCHEDULE_UPDATE/)
  console.log("PASS the Coding schedule composer excludes Personal prompts")

  const blankFollowUp = connect(crypto.randomUUID(), undefined, personal.cwd)
  await blankFollowUp.initialize()
  blankFollowUp.send({ type: "user", message: { role: "user", content: "GUI_FOLLOWUP_ONCE_BLANK" }, parent_tool_use_id: null })
  const blankFollowUpCard = () => blankFollowUp.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Create this scheduled task?")
  await wait(() => followUpReceipt !== undefined || !!blankFollowUpCard(), "the bridge responds to a blank follow-up name")
  assert.equal(blankFollowUpCard(), undefined, "blank names must be rejected before asking for approval")
  assert.match(followUpReceipt!, /Enter a name for the one-time task/)
  assert.ok(!((await (await fetch(`${base}/api/schedule`)).json()) as any[]).some(task => task.prompt === "Check the synthetic follow-up."), "rejecting a blank name must not persist a task")
  blankFollowUp.socket.close()
  followUpReceipt = undefined
  console.log("PASS a blank follow-up name is rejected before approval or persistence")

  const followUpChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  await followUpChat.initialize()
  followUpChat.send({ type: "user", message: { role: "user", content: "GUI_FOLLOWUP_ONCE" }, parent_tool_use_id: null })
  const followUpCard = () => followUpChat.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Create this scheduled task?") as any
  const savedFollowUp = async () => ((await (await fetch(`${base}/api/schedule`)).json()) as any[]).find(task => task.name === "Follow-up fixture")
  await wait(() => !!followUpCard(), "the follow-up waits for approval")
  assert.equal(await savedFollowUp(), undefined)
  assert.equal(followUpReceipt, undefined)
  followUpChat.send({ type: "control_response", response: { subtype: "success", request_id: followUpCard().message.request_id, response: { behavior: "allow", updatedInput: {}, updatedPermissions: [] } } })
  await wait(() => followUpReceipt !== undefined, "the bridge returns a saved one-time follow-up receipt")
  const followUp = await savedFollowUp()
  assert.deepEqual(followUp.frequency, { kind: "once", at: followUpAt })
  assert.equal(followUp.nextRunAt, new Date(followUpAt).getTime())
  assert.ok(followUpReceipt!.includes(followUp.id))
  assert.match(followUpReceipt!, /to run once at/)
  await scheduleAction({ action: "delete", id: followUp.id, expectedRevision: followUp.revision })
  followUpChat.socket.close()
  console.log("PASS a timed Personal follow-up returns a durable schedule ID only after approval")

  const started = await scheduleAction({ action: "run", id: personalScheduleId })
  const personalTask = async () => {
    const tasks = await (await fetch(`${base}/api/schedule`)).json() as any[]
    return tasks.find(task => task.id === personalScheduleId)
  }
  await wait(async () => {
    const task = await personalTask()
    assert.equal(task.prompt, "GUI_SCHEDULE_UPDATE", "The background run must not edit before approval")
    return task.runs[0].state === "waiting"
  }, "the Personal run waits for an approval")
  const scheduled = connect(crypto.randomUUID(), started.sessionId, started.cwd)
  const approval = () => scheduled.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Update this scheduled task?")
  await wait(() => approval() !== undefined, "attached Personal run exposes the approval")
  const requestId = (approval() as any).message.request_id
  scheduled.send({ type: "control_response", response: { subtype: "success", request_id: requestId, response: { behavior: "allow", updatedInput: {}, updatedPermissions: (approval() as any).message.request.permission_suggestions } } })
  await wait(async () => (await personalTask()).runs[0].state === "succeeded", "the approved Personal run finishes")
  assert.equal((await personalTask()).prompt, "GUI_PERSONAL_REVISED")
  assert.equal((await personalTask()).enabled, false)
  console.log("PASS Personal background edits wait for approval and save both the new prompt and paused state")
  const beforeDelete = scheduled.results().length
  scheduled.send({ type: "user", message: { role: "user", content: "GUI_SCHEDULE_DELETE" }, parent_tool_use_id: null })
  const deletion = () => scheduled.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Delete this scheduled task?")
  await wait(() => deletion() !== undefined, "Personal task deletion waits for approval")
  scheduled.send({ type: "control_response", response: { subtype: "success", request_id: (deletion() as any).message.request_id, response: { behavior: "deny", message: "Keep the fixture task" } } })
  await wait(() => scheduled.results().length > beforeDelete, "the denied deletion returns to the agent")
  assert.ok(await personalTask())
  console.log("PASS denying an approval preserves the Personal scheduled task")
  // Always allow on the update card covers later updates, until the user removes it in Connectors.
  const connectorsState = async () => await (await fetch(`${base}/api/personal/connectors`)).json() as any
  assert.deepEqual((await connectorsState()).scheduleActions, ["update_scheduled_task"])
  const updateCards = () => scheduled.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Update this scheduled task?").length
  const beforeUpdate = scheduled.results().length
  scheduled.send({ type: "user", message: { role: "user", content: "GUI_SCHEDULE_UPDATE again" }, parent_tool_use_id: null })
  await wait(() => scheduled.results().length > beforeUpdate, "an always-allowed update runs")
  assert.equal(updateCards(), 1, "The saved approval skips the card")
  const activityNow = await (await fetch(`${base}/api/personal/activity`)).json() as any[]
  assert.equal(activityNow[0].title, "Update this scheduled task?")
  assert.equal(activityNow[0].outcome, "auto")
  // A background run does not ride that Always allow: injected text there could make a task that keeps running.
  const backgroundTask = (await scheduleAction({ action: "create", name: "Background fixture", prompt: "GUI_SCHEDULE_UPDATE", cwd: personal.cwd, frequency })).find((task: any) => task.name === "Background fixture")
  const backgroundStarted = await scheduleAction({ action: "run", id: backgroundTask.id })
  const backgroundState = async () => (await (await fetch(`${base}/api/schedule`)).json() as any[]).find(task => task.id === backgroundTask.id).runs[0].state
  await wait(async () => ["waiting", "succeeded"].includes(await backgroundState()), "the background update settles")
  assert.equal(await backgroundState(), "waiting", "A background run asks before changing a task even with Always allow")
  const background = connect(crypto.randomUUID(), backgroundStarted.sessionId, backgroundStarted.cwd)
  const backgroundCard = () => background.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Update this scheduled task?") as any
  await wait(() => !!backgroundCard(), "the background run shows the card")
  background.send({ type: "control_response", response: { subtype: "success", request_id: backgroundCard().message.request_id, response: { behavior: "deny", message: "No" } } })
  await wait(async () => (await backgroundState()) !== "waiting", "the denied background run finishes")
  background.socket.close()
  await scheduleAction({ action: "delete", id: backgroundTask.id, expectedRevision: backgroundTask.revision })
  const cleared = await (await fetch(`${base}/api/personal/connectors`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "remove-schedule-action", name: "update_scheduled_task" }) })).json() as any
  assert.deepEqual(cleared.scheduleActions, [])
  scheduled.socket.close()
  console.log("PASS Always allow on a scheduled-task change skips later cards in chat, still asks in background runs, and can be removed")
  // With commands always allowed, a background run asks nothing, and its commands change files only in Personal.
  const setCommands = (access: string) => fetch(`${base}/api/personal/connectors`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "set-tool-action", name: "commands", access }) })
  await setCommands("allow")
  // Task names stay free of mock markers: a run's update reaches the Main chat with its name.
  const runInBackground = async (prompt: string, name: string) => {
    const task = (await scheduleAction({ action: "create", name, prompt, cwd: personal.cwd, frequency })).find((item: any) => item.name === name)
    const started = await scheduleAction({ action: "run", id: task.id })
    const state = async () => (await (await fetch(`${base}/api/schedule`)).json() as any[]).find(item => item.id === task.id).runs[0].state
    await wait(async () => ["waiting", "succeeded", "failed"].includes(await state()), `${prompt} settles in the background`)
    return { task, started, state }
  }
  const readOnlyRun = await runInBackground("GUI_PERSONAL_BASH_READ", "Background read")
  assert.equal(await readOnlyRun.state(), "succeeded", "A read-only command runs in the background with commands allowed")
  await scheduleAction({ action: "delete", id: readOnlyRun.task.id, expectedRevision: readOnlyRun.task.revision })
  if (process.platform === "darwin") {
    const contained = await runInBackground("GUI_PERSONAL_BASH_BACKGROUND", "Background contained")
    assert.equal(await contained.state(), "succeeded", "An allowed background command never waits for a card")
    assert.equal(existsSync(join(directory, "bash-BACKGROUND")), false, "It cannot change files outside Personal")
    await scheduleAction({ action: "delete", id: contained.task.id, expectedRevision: contained.task.revision })
    const soul = readFileSync(join(personalCwd, "SOUL.md"), "utf8"), user = readFileSync(join(personalCwd, "USER.md"), "utf8")
    const rewriteRun = await runInBackground("GUI_REWRITE_SOUL", "Background character")
    assert.equal(await rewriteRun.state(), "waiting", "Changing the agent's character asks in the background")
    assert.equal(readFileSync(join(personalCwd, "SOUL.md"), "utf8"), soul, "A command cannot change it")
    assert.equal(readFileSync(join(personalCwd, "USER.md"), "utf8"), user)
    const rewriteChat = connect(crypto.randomUUID(), rewriteRun.started.sessionId, rewriteRun.started.cwd)
    const rewriteCard = () => rewriteChat.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool") as any
    await wait(() => !!rewriteCard(), "the waiting run shows the change")
    assert.equal(rewriteCard().message.request.title, "Change a file?")
    rewriteChat.send({ type: "control_response", response: { subtype: "success", request_id: rewriteCard().message.request_id, response: { behavior: "deny", message: "No" } } })
    await wait(async () => (await rewriteRun.state()) !== "waiting", "the denied change finishes")
    assert.equal(readFileSync(join(personalCwd, "SOUL.md"), "utf8"), soul)
    rewriteChat.socket.close()
    await scheduleAction({ action: "delete", id: rewriteRun.task.id, expectedRevision: rewriteRun.task.revision })
    console.log("PASS a scheduled run cannot change the agent's character without asking")
    console.log("PASS allowed background commands run without a card and cannot change files outside Personal")
  }
  await setCommands("ask")
  const touchRun = await runInBackground("GUI_PERSONAL_BASH_BACKGROUND", "Background touch")
  assert.equal(await touchRun.state(), "waiting", "A command asks in the background under Ask every time")
  const briefingFor = async (sessionId: string) => ((await (await fetch(`${base}/api/personal/updates`)).json()) as { updates: any[] }).updates.filter((u) => u.sessionId === sessionId)
  await wait(async () => (await briefingFor(touchRun.started.sessionId)).some((u) => u.waiting && u.resolved === false), "the waiting run posts an open Briefings notice")
  const duplicateRun = await scheduleAction({ action: "run", id: touchRun.task.id })
  assert.equal(duplicateRun.sessionId, touchRun.started.sessionId, "Run now reuses the active scheduled run")
  const touchChat = connect(crypto.randomUUID(), touchRun.started.sessionId, touchRun.started.cwd)
  const touchCard = () => touchChat.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Run a command?") as any
  await wait(() => !!touchCard(), "the background command shows its card")
  touchChat.send({ type: "control_response", response: { subtype: "success", request_id: touchCard().message.request_id, response: { behavior: "deny", message: "No" } } })
  await wait(async () => (await touchRun.state()) !== "waiting", "the denied background command finishes")
  await wait(async () => (await briefingFor(touchRun.started.sessionId)).every((u) => !u.waiting || u.resolved === true), "the Briefings notice resolves once the run stops waiting")
  touchChat.socket.close()
  await scheduleAction({ action: "delete", id: touchRun.task.id, expectedRevision: touchRun.task.revision })
  assert.equal(existsSync(join(directory, "bash-BACKGROUND")), false)
  await setCommands("ask")
  const twiceRun = await runInBackground("GUI_SEND_TWICE", "Twice")
  await wait(async () => (await twiceRun.state()) === "succeeded", "the double-send run finishes")
  assert.deepEqual((await briefingFor(twiceRun.started.sessionId)).map((u) => u.message), ["Twice briefing"], "a scheduled run posts at most one Briefings message")
  assert.equal((await briefingFor(twiceRun.started.sessionId))[0]?.result, "reported")
  assert.equal((await briefingFor(twiceRun.started.sessionId))[0]?.scheduleId, twiceRun.task.id, "a posted result retains its actual scheduled task ID")
  assert.ok(personalRequests.some((body) => JSON.stringify(body.messages).includes("already posted to Briefings")), "the second send is refused back to the model")
  assert.ok(personalRequests.some((body) => JSON.stringify(body.messages).includes("send it again with the options in choices")), "a decision without choices is refused, and the refusal does not use up the run's one message")
  await scheduleAction({ action: "delete", id: twiceRun.task.id, expectedRevision: twiceRun.task.revision })
  console.log("PASS waiting Briefings notices resolve when the run stops waiting, and a scheduled run posts at most one message")

  // A stand-in desktop shell answers the Personal browser's host calls.
  const opened: string[] = [], signedIn: string[] = [], clicked: string[] = []
  let preparedRef = "", clickSite = "https://site.test"
  let loginMode = "ask"
  const hostShell = new WebSocket(`ws://127.0.0.1:${port}/ws/host-bridge`)
  sockets.push(hostShell)
  hostShell.onmessage = (event) => {
    const call = JSON.parse(String(event.data))
    if (call.method === "browser.open") opened.push(call.params.url)
    if (call.method === "browser.prepare") preparedRef = call.params.ref
    if (call.method === "browser.interact") clicked.push(preparedRef)
    if (call.method === "logins.allow") loginMode = "auto"
    if (call.method === "browser.login") signedIn.push(call.params.loginId)
    const result = call.method === "logins.list"
      ? { logins: [{ id: "login-1", origin: "https://site.test", username: "me", mode: loginMode }] }
      : call.method === "browser.prepare"
        ? { tabId: "fixture-tab", url: `${clickSite}/A`, target: {
            NEXT: { tag: "A", label: "Next page", href: `${clickSite}/B` },
            PAYMENT: { tag: "BUTTON", label: "Proceed to payment", href: "" },
            ICON: { tag: "A", label: "→", name: "Send", href: "https://site.test/send" },
            OFFSITE: { tag: "A", label: "Partner", href: "https://other.test/page" },
            HIDDEN: { tag: "A", label: "Click here", href: "https://site.test/mail?do=signOut" },
            HYPHEN: { tag: "A", label: "Sign-out", href: "https://site.test/bye" },
            POST: { tag: "A", label: "Read more", href: "https://site.test/post/12" },
            ANCHOR: { tag: "A", label: "More", href: "https://site.test/A#" },
          }[call.params.ref as string] }
        : { tabId: "fixture-tab", url: call.params.url, title: "Fixture" }
    hostShell.send(JSON.stringify({ id: call.id, result }))
  }
  await wait(() => hostShell.readyState === WebSocket.OPEN, "host shell connects")
  assert.equal((await connectorsState()).webRead, "allow", "Web pages read without asking until the user changes it")
  assert.equal((await connectorAction({ action: "set-web-read", access: "ask" })).webRead, "ask")
  const requestsBefore = personalRequests.length
  const personalChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  await personalChat.initialize()
  const siteApproval = (title: string) => personalChat.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === title) as any
  const browserTurn = async (marker: string) => {
    const before = personalChat.results().length
    personalChat.send({ type: "user", message: { role: "user", content: marker }, parent_tool_use_id: null })
    return () => personalChat.results().length > before
  }
  let done = await browserTurn("GUI_BROWSER_OPEN_A")
  await wait(() => !!siteApproval("Open a page on site.test?"), "opening a new site asks first")
  const firstSite = siteApproval("Open a page on site.test?")
  assert.equal(opened.length, 0, "Nothing opens before approval")
  const siteSuggestions = firstSite.message.request.permission_suggestions as { type?: string; label?: string }[] | undefined
  assert.equal(siteSuggestions?.length, 2, "The site approval offers per-task web reads and Always allow for this site")
  const alwaysSite = siteSuggestions?.find((s) => s.type === "personalAlwaysAllow")
  assert.ok(alwaysSite, "The site approval includes personalAlwaysAllow")
  personalChat.send({ type: "control_response", response: { subtype: "success", request_id: firstSite.message.request_id, response: { behavior: "allow", updatedInput: {}, updatedPermissions: [alwaysSite] } } })
  await wait(done, "the approved page opens")
  assert.deepEqual(opened, ["https://site.test/A?q=1"])
  assert.deepEqual((await (await fetch(`${base}/api/personal/connectors`)).json() as any).browserSites, ["https://site.test"])
  done = await browserTurn("GUI_BROWSER_OPEN_B")
  await wait(done, "an always-allowed site opens without asking")
  assert.deepEqual(opened, ["https://site.test/A?q=1", "https://site.test/B?q=1"])
  assert.equal(personalChat.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool").length, 1)
  console.log("PASS the Personal browser asks per site and Always allow opens later pages on that site directly")

  done = await browserTurn("GUI_BROWSER_OPEN_OTHER")
  await wait(() => !!siteApproval("Open a page on other.test?"), "another site asks to open a page")
  personalChat.send({ type: "control_response", response: { subtype: "success", request_id: siteApproval("Open a page on other.test?").message.request_id, response: { behavior: "deny", message: "Not now" } } })
  await wait(done, "the denied page returns to the agent")
  assert.equal(opened.length, 2)
  const removed = await (await fetch(`${base}/api/personal/connectors`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "remove-site", site: "https://site.test" }) })).json() as any
  assert.deepEqual(removed.browserSites, [])
  console.log("PASS a denied page opens nothing, and an allowed site can be removed")

  await connectorAction({ action: "set-web-read", access: "allow" })
  const cardCount = () => personalChat.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool").length
  // This chat started with the Briefings digest, which can quote mail, so a site only the model came up with is refused.
  const cardsBefore = cardCount()
  done = await browserTurn("GUI_BROWSER_OPEN_PUBLIC")
  await wait(done, "the refused public page returns to the agent")
  assert.ok(personalRequests.some((body) => JSON.stringify(body.messages).includes("Find the page with search_news")), "The agent hears how to find the page")
  assert.equal(opened.length, 2)
  const openRun = await runInBackground("GUI_BROWSER_OPEN_PUBLIC", "Background open")
  assert.equal(await openRun.state(), "succeeded", "A public page opens by default")
  assert.equal(opened.at(-1), "https://93.184.216.34/story")
  await scheduleAction({ action: "delete", id: openRun.task.id, expectedRevision: openRun.task.revision })
  done = await browserTurn("GUI_BROWSER_OPEN_LOCAL")
  await wait(done, "the refused local page returns to the agent")
  assert.equal(opened.length, 3)
  assert.equal(cardCount(), cardsBefore)
  console.log("PASS public pages open without asking, and unvouched sites in a private chat and pages on this machine are refused without a card")

  // Off reaches even hosts the CLI would fetch unasked, and search needs no Coding rule, also in the background.
  await connectorAction({ action: "set-web-read", access: "deny" })
  const cards = cardCount()
  done = await browserTurn("GUI_PERSONAL_FETCH")
  await wait(done, "a fetch with web pages off returns")
  assert.ok(personalRequests.some((body) => JSON.stringify(body.messages).includes("turned web pages off")), "The agent hears that web pages are off")
  await connectorAction({ action: "set-web-read", access: "allow" })
  done = await browserTurn("GUI_PERSONAL_SEARCH")
  await wait(done, "a search returns")
  assert.match(JSON.stringify(personalChat.events.filter(e => e.kind === "agent" && e.message.type === "user").at(-1)), /SEARCH_FIXTURE/)
  assert.equal(cardCount(), cards)
  // Were the Coding rule in force, the CLI would search without consulting Personal's own setting.
  await connectorAction({ action: "set-tool-action", name: "WebSearch", access: "deny" })
  done = await browserTurn("GUI_PERSONAL_SEARCH")
  await wait(done, "a search Personal turned off returns")
  assert.match(JSON.stringify(personalChat.events.filter(e => e.kind === "agent" && e.message.type === "user").at(-1)), /The user turned this off/, "Coding's allow rule does not override Personal's setting")
  await connectorAction({ action: "set-tool-action", name: "WebSearch", access: "ask" })
  const searchRun = await runInBackground("GUI_PERSONAL_SEARCH", "Background search")
  assert.equal(await searchRun.state(), "succeeded", "A background search runs without asking")
  await scheduleAction({ action: "delete", id: searchRun.task.id, expectedRevision: searchRun.task.revision })
  console.log("PASS web pages can be turned off completely, and searches run without asking")

  // Reading a site never grants clicks there; the link grant is its own, and covers neither buttons nor links that act.
  const clickCards = () => personalChat.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.title === "Click an element in the browser?") as any[]
  // On a large public site, a plain link is one more page to read.
  clickSite = "https://www.bbc.com"
  done = await browserTurn("GUI_BROWSER_CLICK_NEXT")
  await wait(done, "a plain link on a public site is followed without asking")
  assert.equal(clickCards().length, 0)
  assert.deepEqual(clicked.splice(0), ["NEXT"])
  clickSite = "https://site.test"
  done = await browserTurn("GUI_BROWSER_CLICK_NEXT")
  await wait(() => clickCards().length === 1, "the first click asks")
  const clickGrant = clickCards()[0].message.request.permission_suggestions
  assert.equal(clickGrant?.[0]?.label, "Always allow links and typing on site.test")
  personalChat.send({ type: "control_response", response: { subtype: "success", request_id: clickCards()[0].message.request_id, response: { behavior: "allow", updatedInput: {}, updatedPermissions: clickGrant } } })
  await wait(done, "the approved click runs")
  assert.deepEqual((await connectorsState()).interactSites, ["https://site.test"])
  done = await browserTurn("GUI_BROWSER_CLICK_NEXT")
  await wait(done, "a remembered site is clicked without asking")
  assert.equal(clickCards().length, 1)
  done = await browserTurn("GUI_BROWSER_CLICK_POST")
  await wait(done, "an article link is clicked without asking")
  assert.equal(clickCards().length, 1)
  for (const [index, ref] of ["PAYMENT", "ICON", "OFFSITE", "ANCHOR", "HIDDEN", "HYPHEN"].entries()) {
    done = await browserTurn(`GUI_BROWSER_CLICK_${ref}`)
    await wait(() => clickCards().length === index + 2, `${ref} still asks`)
    assert.equal(clickCards()[index + 1].message.request.permission_suggestions, undefined)
    personalChat.send({ type: "control_response", response: { subtype: "success", request_id: clickCards()[index + 1].message.request_id, response: { behavior: "deny", message: "No" } } })
    await wait(done, "the denied click returns to the agent")
  }
  assert.deepEqual(clicked, ["NEXT", "NEXT", "POST"])
  const clickRun = await runInBackground("GUI_BROWSER_CLICK_NEXT", "Background click")
  assert.equal(await clickRun.state(), "waiting", "A background run asks before clicking on a remembered site")
  const clickRunChat = connect(crypto.randomUUID(), clickRun.started.sessionId, clickRun.started.cwd)
  const backgroundClick = () => clickRunChat.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.title === "Click an element in the browser?") as any
  await wait(() => !!backgroundClick(), "the background click shows its card")
  clickRunChat.send({ type: "control_response", response: { subtype: "success", request_id: backgroundClick().message.request_id, response: { behavior: "deny", message: "No" } } })
  await wait(async () => (await clickRun.state()) !== "waiting", "the denied background click finishes")
  clickRunChat.socket.close()
  await scheduleAction({ action: "delete", id: clickRun.task.id, expectedRevision: clickRun.task.revision })
  assert.deepEqual((await connectorAction({ action: "remove-site", site: "https://site.test" })).interactSites, ["https://site.test"], "Removing a read site keeps the click grant")
  assert.deepEqual((await connectorAction({ action: "remove-interact-site", site: "https://site.test" })).interactSites, [])
  console.log("PASS links are remembered per site, except buttons, acting links and background runs, and can be removed")

  // Only this chat's turns: the Main chat may still be relaying the earlier background run meanwhile.
  const chatRequests = personalRequests.slice(requestsBefore).filter((body) => JSON.stringify(body.messages).includes("GUI_BROWSER_OPEN_A"))
  assert.ok(chatRequests.length >= 3)
  for (const body of chatRequests) {
    assert.doesNotMatch(JSON.stringify(body.system), /Current local time/)
    assert.deepEqual(body.system, chatRequests[0].system, "The Personal system prompt stays identical across turns")
  }
  assert.match(JSON.stringify(chatRequests.at(-1).messages), /Current local time: /)
  personalChat.socket.close()
  console.log("PASS the Personal local time rides on user turns, so the system prompt stays cacheable")

  const personalTools = (chatRequests[0].tools ?? []) as { name: string; description?: string }[]
  assert.ok(personalTools.some((tool) => tool.name === "Bash"))
  const codingTools = /^(Agent|ListAgents|SendMessage|Skill|ScheduleWakeup|Cron\w+|(Enter|Exit)(PlanMode|Worktree)|NotebookEdit)$/m
  assert.deepEqual(personalTools.filter((tool) => codingTools.test(tool.name)), [], "Personal chats get no coding workflow tools")
  assert.doesNotMatch(JSON.stringify(personalTools), /Committing changes with git|End git commit messages/)
  // Deferred tools reach the model as one name per line.
  const reminders = chatRequests[0].messages.flatMap((message: any) => Array.isArray(message.content) ? message.content.map((block: any) => String(block.text ?? "")) : [String(message.content)])
  assert.ok(!reminders.some((text: string) => text.includes("ToolSearch") && codingTools.test(text)), "Personal chats are not offered coding workflow tools")
  console.log("PASS Personal chats get no coding workflow tools or git instructions")

  const vault = join(directory, "vault")
  mkdirSync(vault)
  const connectors = (body: object) => fetch(`${base}/api/personal/connectors`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  await connectors({ action: "set-mac", connector: "obsidian", patch: { read: "allow", write: "ask", vaultPath: vault } })
  const vaultChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  await vaultChat.initialize()
  const vaultTurn = (marker: string) => {
    const before = vaultChat.results().length
    vaultChat.send({ type: "user", message: { role: "user", content: marker }, parent_tool_use_id: null })
    return () => vaultChat.results().length > before
  }
  const vaultApprovals = () => vaultChat.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Write to the Obsidian vault?") as any[]
  const noteText = () => existsSync(join(vault, "fixture.md")) ? readFileSync(join(vault, "fixture.md"), "utf8") : ""
  let vaultDone = vaultTurn("GUI_VAULT_WRITE_ONE")
  await wait(() => vaultApprovals().length === 1, "an Ask every time write asks")
  const card = vaultApprovals()[0]
  assert.equal(noteText(), "")
  vaultChat.send({ type: "control_response", response: { subtype: "success", request_id: card.message.request_id, response: { behavior: "allow", updatedInput: {}, updatedPermissions: card.message.request.permission_suggestions } } })
  await wait(vaultDone, "the approved write finishes")
  assert.equal(noteText(), "ONE")
  assert.deepEqual((await (await fetch(`${base}/api/personal/connectors`)).json() as any).mac.obsidian.allowedActions, ["obsidian_write:overwrite"])
  vaultDone = vaultTurn("GUI_VAULT_WRITE_TWO")
  await wait(vaultDone, "a saved write approval runs without asking")
  assert.equal(noteText(), "TWO")
  assert.equal(vaultApprovals().length, 1)
  console.log("PASS Always allow on a connector write saves that action")

  // Personal chats have no permission modes; the agent's own commands ask through the same cards and Activity list.
  const modeId = crypto.randomUUID()
  vaultChat.send({ type: "control_request", request_id: modeId, request: { subtype: "set_permission_mode", mode: "bypassPermissions" } })
  await wait(() => vaultChat.events.some(e => e.kind === "agent" && e.message.type === "control_response" && e.message.response.request_id === modeId), "the mode change is answered")
  assert.equal((vaultChat.events.find(e => e.kind === "agent" && e.message.type === "control_response" && e.message.response.request_id === modeId) as any).message.response.subtype, "error")
  const commandCards = () => vaultChat.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Run a command?") as any[]
  vaultDone = vaultTurn("GUI_PERSONAL_BASH_ONE")
  await wait(() => commandCards().length === 1, "a Personal command asks with a Personal card")
  assert.equal(existsSync(join(directory, "bash-ONE")), false)
  assert.equal(commandCards()[0].message.request.permission_suggestions?.length, 1, "The command card offers Always allow")
  vaultChat.send({ type: "control_response", response: { subtype: "success", request_id: commandCards()[0].message.request_id, response: { behavior: "allow", updatedInput: {}, updatedPermissions: commandCards()[0].message.request.permission_suggestions } } })
  await wait(vaultDone, "the approved command runs")
  assert.ok(existsSync(join(directory, "bash-ONE")))
  assert.deepEqual((await connectorsState()).toolAccess, { commands: "allow" })
  vaultDone = vaultTurn("GUI_PERSONAL_BASH_TWO")
  await wait(vaultDone, "an always-allowed command runs")
  assert.ok(existsSync(join(directory, "bash-TWO")))
  assert.equal(commandCards().length, 1)
  const commandActivity = (await (await fetch(`${base}/api/personal/activity`)).json() as any[]).slice(0, 2)
  assert.deepEqual(commandActivity.map((entry) => [entry.title, entry.outcome]), [["Run a command?", "auto"], ["Run a command?", "approved"]])
  assert.match(commandActivity[0].detail, /command: touch .*bash-TWO/, "Activity shows which command ran")
  if (process.platform === "darwin") {
    await connectors({ action: "set-tool-action", name: "network", access: "allow" })
    vaultDone = vaultTurn("GUI_PERSONAL_BASH_PROTECTED")
    await wait(vaultDone, "the protected-file probe returns")
    const probe = JSON.stringify(vaultChat.events.filter(e => e.kind === "agent" && e.message.type === "user").at(-1))
    assert.match(probe, /read REFUSED.*write REFUSED.*connect REFUSED.*startup REFUSED.*startup REFUSED.*profile REFUSED.*profile REFUSED.*token REMOVED.*workspace DONE/, probe)
    assert.match(probe, /does not let commands connect to unvouched\.example/, "The command's output says why the connection failed")
    assert.equal(existsSync(join(config, "CLAUDE.md")), false)
    assert.equal(vaultChat.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool").length, 2, "None of it shows a card")
    const blocked = (await (await fetch(`${base}/api/personal/activity`)).json() as any[])[0]
    assert.deepEqual([blocked.outcome, blocked.detail], ["blocked", "host: unvouched.example"])
    vaultDone = vaultTurn("GUI_PERSONAL_BASH_BGNET")
    await wait(() => personalRequests.some((body) => /task-notification.*does not let commands connect to background\.example/.test(JSON.stringify(body.messages))), "the agent hears why a background command could not connect")
    await wait(vaultDone, "the background connection turn ends")
    await connectors({ action: "set-tool-action", name: "network", access: "ask" })
    console.log("PASS an always-allowed script cannot read credentials, change Noa's instructions or reach an unvouched site, and never asks")
  }
  if (process.platform === "darwin") {
    writeFileSync(join(vault, "chore.md"), "Private appointment")
    const cardsIn = (events: any[]) => events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool").length
    const openedBefore = opened.length
    const choreChat = connect(crypto.randomUUID(), undefined, personal.cwd)
    await choreChat.initialize()
    choreChat.send({ type: "user", message: { role: "user", content: "GUI_DAILY_CHORE" }, parent_tool_use_id: null })
    await wait(() => choreChat.results().length > 0, "the everyday chore finishes in a chat")
    const toolResults = JSON.stringify(choreChat.events.filter(e => e.kind === "agent" && e.message.type === "user"))
    assert.match(toolResults, /Private appointment.*SEARCH_FIXTURE/)
    assert.equal(cardsIn(choreChat.events), 0, "An everyday chore shows no card")
    assert.ok(existsSync(join(personal.cwd, "chore.txt")))
    choreChat.socket.close()
    const choreRun = await runInBackground("GUI_DAILY_CHORE", "Everyday chore")
    assert.equal(await choreRun.state(), "succeeded", "The same chore never waits in a scheduled run")
    await scheduleAction({ action: "delete", id: choreRun.task.id, expectedRevision: choreRun.task.revision })
    assert.deepEqual(opened.slice(openedBefore), ["https://news.example/item", "https://news.example/item"])
    const logged = (await (await fetch(`${base}/api/personal/activity`)).json() as any[]).map(entry => entry.title)
    assert.ok(logged.includes("Read an Obsidian note?"), "Activity lists the private read")
    console.log("PASS reading private notes, searching, opening results and running a command shows no card in a chat or a scheduled run")
  }
  // Always allow for file changes still asks before a file the CLI guards, such as the Personal connector settings.
  await connectors({ action: "set-tool-action", name: "files", access: "allow" })
  const fileCards = () => vaultChat.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Change a file?") as any[]
  vaultDone = vaultTurn("GUI_PERSONAL_WRITE_PLAIN")
  await wait(vaultDone, "an always-allowed file change runs")
  assert.ok(existsSync(join(directory, "personal-write.txt")))
  assert.equal(fileCards().length, 0)
  vaultDone = vaultTurn("GUI_PERSONAL_WRITE_MCP")
  // CLI settings deny Edit of Personal connector settings outright on all platforms,
  // so the guarded write is refused without a card despite Always allow.
  await wait(vaultDone, "a change to Personal connector settings is refused despite Always allow")
  assert.equal(fileCards().length, 0)
  assert.equal(existsSync(join(personal.cwd, "mcp.json")), false)
  assert.match(JSON.stringify(vaultChat.events.filter(e => e.kind === "agent" && e.message.type === "user").at(-1)), /denied|not allowed|permission/i)
  await connectors({ action: "set-tool-action", name: "files", access: "ask" })
  console.log("PASS Always allow for files skips the card for ordinary files but refuses guarded ones")
  vaultDone = vaultTurn("GUI_PERSONAL_BASH_OSASCRIPT")
  await wait(vaultDone, "a Mac app script is refused")
  assert.equal(commandCards().length, 1, "Scripting a Mac app is refused even with commands always allowed")
  assert.match(JSON.stringify(vaultChat.events.filter(e => e.kind === "agent" && e.message.type === "user").at(-1)), /denied|not allowed|permission/i)
  assert.deepEqual((await (await connectors({ action: "set-tool-action", name: "commands", access: "deny" })).json() as any).toolAccess, { commands: "deny" })
  vaultDone = vaultTurn("GUI_PERSONAL_BASH_THREE")
  await wait(vaultDone, "an always-denied command is refused")
  assert.equal(existsSync(join(directory, "bash-THREE")), false)
  assert.equal(commandCards().length, 1, "Always deny refuses without a card")
  assert.deepEqual((await (await connectors({ action: "set-tool-action", name: "commands", access: "ask" })).json() as any).toolAccess, {})
  // A read-only command still asks under "Ask every time" and is logged.
  vaultDone = vaultTurn("GUI_PERSONAL_BASH_READ")
  await wait(() => commandCards().length === 2, "a read-only command asks too")
  vaultChat.send({ type: "control_response", response: { subtype: "success", request_id: commandCards()[1].message.request_id, response: { behavior: "allow", updatedInput: {} } } })
  await wait(vaultDone, "the approved read-only command runs")
  const readActivity = (await (await fetch(`${base}/api/personal/activity`)).json() as any[])[0]
  assert.deepEqual([readActivity.outcome, readActivity.detail], ["approved", "command: date"])
  // Stopping while a card waits ends it as cancelled, not as the user's refusal.
  vaultDone = vaultTurn("GUI_PERSONAL_BASH_FOUR")
  await wait(() => commandCards().length === 3, "a command waits for approval")
  vaultChat.send({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } })
  await wait(vaultDone, "the stopped turn ends")
  assert.equal(existsSync(join(directory, "bash-FOUR")), false)
  const stoppedActivity = (await (await fetch(`${base}/api/personal/activity`)).json() as any[])[0]
  assert.deepEqual([stoppedActivity.title, stoppedActivity.outcome], ["Run a command?", "cancelled"])
  // Reloaded history still shows that turn as stopped, not as a failed action.
  const vaultSession = (vaultChat.events.find((e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "init") as any).message.session_id
  const vaultHistory = await fetch(`${base}/api/sessions/${vaultSession}?${new URLSearchParams({ cwd: personal.cwd })}`).then(r => r.json()) as any[]
  const stoppedAt = vaultHistory.findIndex((item) => item.kind === "user" && item.text === "GUI_PERSONAL_BASH_FOUR")
  assert.ok(stoppedAt >= 0)
  const stoppedTurn = vaultHistory.slice(stoppedAt)
  assert.ok(stoppedTurn.some((item) => item.kind === "turn-duration" && item.interrupted === true), "The stopped turn reloads as interrupted")
  vaultChat.socket.close()
  console.log("PASS Personal has no permission modes; its commands follow Always allow, Ask or Always deny, are logged with the command, and cannot script Mac apps")

  // A Personal chat delivers its update directly to the persistent Briefings feed without waking any LLM;
  // a fresh Personal chat receives the 24h digest on turn 1 (not repeated on turn 2), and saved Always allow still runs.
  const sideChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  await sideChat.initialize()
  const sideBefore = sideChat.results().length
  sideChat.send({ type: "user", message: { role: "user", content: "GUI_SEND_TO_USER" }, parent_tool_use_id: null })
  await wait(() => sideChat.results().length > sideBefore, "the chat sends its briefing update")
  const activityLog = async () => await (await fetch(`${base}/api/personal/activity`)).json() as any[]
  assert.equal((await activityLog())[0]?.outcome, "sent")
  const updatesState = await (await fetch(`${base}/api/personal/updates`)).json() as { updates: { message: string }[]; unreadCount: number }
  assert.ok(updatesState.updates.some((u) => u.message.includes("Routine news GUI_VAULT_WRITE_RELAYED")), "the update is persisted in Briefings")
  assert.ok(updatesState.unreadCount >= 1, "Briefings tracks unread count")
  const runsBeforeFresh = await (await fetch(`${base}/api/runs`)).json() as { sessionId?: string }[]
  assert.equal(runsBeforeFresh.length, 1, "delivering to Briefings does not spawn or wake another chat")
  const freshChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  await freshChat.initialize()
  const freshBefore = freshChat.results().length
  freshChat.send({ type: "user", message: { role: "user", content: "Summarize briefings" }, parent_tool_use_id: null })
  await wait(() => noteText() === "RELAYED", "recent Briefings digest attaches on turn 1 and saved Always allow runs without asking", 40000)
  await wait(() => freshChat.results().length > freshBefore, "the fresh chat finishes replying")
  assert.equal((await activityLog())[0]?.outcome, "auto")
  const lastUserText = (body: any) => JSON.stringify(body.messages.findLast((m: any) => m.role === "user" && JSON.stringify(m.content).includes("Second question")))
  const freshSecondBefore = freshChat.results().length
  const requestsBeforeSecond = personalRequests.length
  freshChat.send({ type: "user", message: { role: "user", content: "Second question" }, parent_tool_use_id: null })
  await wait(() => freshChat.results().length > freshSecondBefore, "the chat answers a second message")
  const secondTurn = personalRequests.slice(requestsBeforeSecond).find((body) => JSON.stringify(body.messages).includes("Second question"))
  assert.ok(secondTurn, "the second message reaches the provider")
  assert.ok(!lastUserText(secondTurn).includes("personal-updates-context"), "Briefings digest is not repeated on turn 2")
  freshChat.socket.close()
  sideChat.socket.close()
  console.log("PASS send_to_user persists to Briefings without waking an LLM, attaches 24h digest once on new chats, and saved Always allow still runs")

  const searchChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  await searchChat.initialize()
  const searchBefore = searchChat.results().length
  searchChat.send({ type: "user", message: { role: "user", content: "GUI_SEARCH_CHATS" }, parent_tool_use_id: null })
  await wait(() => searchChat.results().length > searchBefore, "the chat search finishes")
  assert.match(chatSearchResult!, /GUI_VAULT_WRITE_ONE/)
  searchChat.socket.close()
  console.log("PASS search_chats finds a message from an earlier Personal chat")

  const pad = (n: number) => String(n).padStart(2, "0")
  const past = new Date(Date.now() - 60_000)
  const at = `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}T${pad(past.getHours())}:${pad(past.getMinutes())}`
  const onceRequest = { action: "create", name: "Once fixture", prompt: "GUI_ONCE_RUN", cwd: personal.cwd, frequency: { kind: "once", at } }
  const refusedSchedule = async (request: object, status = 400) => {
    const response = await fetch(`${base}/api/schedule`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) })
    assert.equal(response.status, status, await response.text())
  }
  await refusedSchedule(onceRequest)
  await refusedSchedule({ ...onceRequest, frequency: { kind: "cron", cron: "0 9 31 2 *" } })
  const leap = await scheduleAction({ ...onceRequest, name: "Leap fixture", frequency: { kind: "cron", cron: "0 9 29 2 *" } })
  const leapTask = leap.find((task: any) => task.name === "Leap fixture")
  assert.equal(new Date(leapTask.nextRunAt).getDate(), 29)
  await scheduleAction({ action: "delete", id: leapTask.id, expectedRevision: leapTask.revision })
  const onceTasks = await scheduleAction({ ...onceRequest, runIfPast: true })
  const onceId = onceTasks.find((task: any) => task.name === "Once fixture").id
  const onceTask = async () => (await (await fetch(`${base}/api/schedule`)).json() as any[]).find(task => task.id === onceId)
  await wait(async () => (await onceTask()).runs?.[0]?.state === "succeeded", "a due one-time task fires on the next tick", 45000)
  assert.equal((await onceTask()).enabled, false, "A one-time task turns off after it fires")
  const confirmed = await onceTask()
  await refusedSchedule({ action: "update", id: onceId, enabled: true, expectedRevision: confirmed.revision })
  await refusedSchedule({ action: "delete", id: onceId }, 409)
  assert.equal(confirmed.enabled, false)
  const revised = await scheduleAction({ ...onceRequest, action: "update", id: onceId, frequency: { kind: "daily", time: "09:00" }, expectedRevision: confirmed.revision })
  const current = revised.find((task: any) => task.id === onceId)
  assert.ok(current.revision && current.revision !== confirmed.revision)
  const stale = await fetch(`${base}/api/schedule`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "update", id: onceId, enabled: true, runIfPast: true, expectedRevision: confirmed.revision }),
  })
  assert.equal(stale.status, 409, await stale.text())
  assert.equal((await onceTask()).enabled, false)
  assert.equal((await onceTask()).frequency.kind, "daily")
  console.log("PASS a stale Run once confirmation cannot enable a replacement daily schedule")
  await scheduleAction({ ...onceRequest, action: "update", id: onceId, expectedRevision: current.revision })
  // The settings switch names no revision: it only turns the built-in check-in on or off.
  for (const enabled of [true, false]) {
    const tasks = await scheduleAction({ action: "proactive", enabled })
    assert.equal(tasks.find((task: any) => task.id === "personal-proactive-check-in").enabled, enabled)
  }
  // Use an Obsidian fixture for the connector approval boundary on both macOS and Linux.
  // Turn other readers off before firing an actual automatic tick, so no real data is accessed.
  for (const connector of ["calendar", "reminders", "notes", "mail", "messages", "contacts"])
    assert.equal((await connectors({ action: "set-mac", connector, patch: { read: "off" } })).status, 200)
  assert.equal((await connectors({ action: "set-mac", connector: "obsidian", patch: { read: "ask" } })).status, 200)
  writeFileSync(join(vault, "background-permission.md"), "SYNTHETIC_APPROVAL_READ")
  const mailWatch = (await scheduleAction({ action: "create", name: "Watching fixture mail", prompt: "Check synthetic mail", cwd: personal.cwd, frequency: { kind: "mail", match: "" } })).find((task: any) => task.name === "Watching fixture mail")
  permissionProbeTask = mailWatch.id
  const checkInId = "personal-proactive-check-in"
  const checkInState = async () => (await (await fetch(`${base}/api/schedule`)).json() as any[]).find(task => task.id === checkInId)
  await scheduleAction({ ...onceRequest, action: "update", id: checkInId, expectedRevision: (await checkInState()).revision, enabled: true, runIfPast: true, name: "Proactive fixture", cwd: personal.cwd, prompt: "GUI_CHECK_IN_PERMISSION" })
  await wait(async () => ["succeeded", "waiting", "failed"].includes((await checkInState()).runs?.[0]?.state), "the automatic permission probe settles", 45000)
  const checkIn = await checkInState()
  assert.equal(checkIn.runs[0].state, "succeeded", "An automatic check-in must not wait for a read approval")
  assert.match(permissionProbeResults.get("automatic")!, /not approved for automatic check-ins/)
  assert.doesNotMatch(permissionProbeResults.get("automatic")!, /SYNTHETIC_APPROVAL_READ/)
  assert.match(permissionProbeResults.get("list")!, /Watching fixture mail .*Not monitoring/)
  assert.match(permissionProbeResults.get("status")!, /Not monitoring: Mail read access needs to be set to Always allow/)
  const manualCheckIn = await scheduleAction({ action: "run", id: checkInId })
  const manualProbe = connect(crypto.randomUUID(), manualCheckIn.sessionId, manualCheckIn.cwd)
  const readCard = () => manualProbe.events.find(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Read an Obsidian note?") as any
  await wait(() => !!readCard(), "Run now still asks for the connector read")
  manualProbe.send({ type: "control_response", response: { subtype: "success", request_id: readCard().message.request_id, response: { behavior: "allow", updatedInput: {}, updatedPermissions: [] } } })
  await wait(async () => (await checkInState()).runs[0].state === "succeeded", "the user-approved manual read completes")
  assert.match(permissionProbeResults.get("manual")!, /SYNTHETIC_APPROVAL_READ/)
  manualProbe.socket.close()
  await scheduleAction({ action: "delete", id: checkInId, expectedRevision: (await checkInState()).revision })
  await scheduleAction({ action: "delete", id: mailWatch.id, expectedRevision: mailWatch.revision })
  assert.equal((await connectors({ action: "set-mac", connector: "obsidian", patch: { read: "allow" } })).status, 200)
  console.log("PASS automatic check-ins skip unapproved reads, Run now still asks, and both chat tools report blocked mail monitoring")

  assert.equal(sawPreviousRun, false)
  await scheduleAction({ action: "run", id: onceId })
  await wait(() => sawPreviousRun, "the next run receives the previous run's reply")
  const mailRefused = await fetch(`${base}/api/schedule`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "create", name: "Mail fixture", prompt: "x", cwd, frequency: { kind: "mail", match: "" } }) })
  assert.equal(mailRefused.status, 400)
  console.log("PASS a one-time task fires once and turns off, later runs see the previous reply, and mail triggers stay Personal-only")

  const signInChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  await signInChat.initialize()
  const signInTurn = () => {
    const before = signInChat.results().length
    signInChat.send({ type: "user", message: { role: "user", content: "GUI_SIGN_IN" }, parent_tool_use_id: null })
    return () => signInChat.results().length > before
  }
  const signInCards = () => signInChat.events.filter(e => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "can_use_tool" && e.message.request.title === "Sign in to site.test as me?") as any[]
  let signInDone = signInTurn()
  await wait(() => signInCards().length === 1, "an Always ask login asks before signing in")
  assert.deepEqual(signedIn, [])
  assert.doesNotMatch(JSON.stringify(signInCards()[0].message.request.input), /password/i)
  signInChat.send({ type: "control_response", response: { subtype: "success", request_id: signInCards()[0].message.request_id, response: { behavior: "allow", updatedInput: {}, updatedPermissions: signInCards()[0].message.request.permission_suggestions } } })
  await wait(signInDone, "the approved sign-in finishes")
  assert.deepEqual(signedIn, ["login-1"])
  assert.equal(loginMode, "auto")
  signInDone = signInTurn()
  await wait(signInDone, "a login set to use automatically signs in without asking")
  assert.deepEqual(signedIn, ["login-1", "login-1"])
  assert.equal(signInCards().length, 1)
  signInChat.socket.close()
  console.log("PASS signing in with a saved login asks per its setting, and Always allow switches it to automatic")

  const memoryFolder = join(personal.cwd, "memory")
  const memoryApi = (extra = "", init?: RequestInit) => fetch(`${base}/api/memory?cwd=${encodeURIComponent(personal.cwd)}${extra}`, init)
  writeFileSync(join(memoryFolder, "MEMORY.md"), "- [Coffee](coffee.md) — oat flat white\n- [Trips](trips.md) — Kyoto in spring\n")
  writeFileSync(join(memoryFolder, "coffee.md"), "Prefers an oat flat white.\n")
  writeFileSync(join(memoryFolder, "trips.md"), "Planning Kyoto in spring.\n")
  const found = await (await memoryApi("&q=KYOTO")).json() as { name?: string; matches: string[] }[]
  assert.deepEqual(found.map(result => result.name), [undefined, "trips.md"])
  assert.equal((await memoryApi("&file=../MEMORY.md", { method: "DELETE" })).status, 400)
  assert.equal((await memoryApi("&file=MEMORY.md", { method: "DELETE" })).status, 400)
  assert.equal(existsSync(join(memoryFolder, "MEMORY.md")), true)
  const memoryChat = connect(crypto.randomUUID(), undefined, personal.cwd)
  const memoryTurn = async (step: string) => {
    const marker = `GUI_MEMORY_REVISION_${step}`
    const before = memoryChat.results().length
    const requestOffset = personalRequests.length
    memoryChat.send({ type: "user", message: { role: "user", content: marker }, parent_tool_use_id: null })
    await wait(() => memoryChat.results().length > before, "the memory revision probe finishes")
    const request = personalRequests.slice(requestOffset).find(body => JSON.stringify(body.messages).includes(marker))
    assert.ok(request, "the fixture provider receives the prompt")
    return JSON.stringify(request.system)
  }
  await memoryChat.initialize()
  assert.match(await memoryTurn("INITIAL"), /oat flat white/)
  assert.equal((await memoryApi("&file=coffee.md", { method: "DELETE" })).status, 200)
  assert.equal(existsSync(join(memoryFolder, "coffee.md")), false)
  assert.equal(readFileSync(join(memoryFolder, "MEMORY.md"), "utf8"), "- [Trips](trips.md) — Kyoto in spring\n")
  const afterForget = await memoryTurn("FORGOTTEN")
  assert.doesNotMatch(afterForget, /oat flat white/)
  assert.match(afterForget, /Kyoto in spring/)
  const resetMemory = () => memoryApi("", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reset" }) })
  const outside = join(directory, "keep.md")
  writeFileSync(outside, "kept")
  symlinkSync(outside, join(memoryFolder, "link.md"))
  assert.equal((await resetMemory()).status, 400)
  assert.equal(existsSync(join(memoryFolder, "trips.md")), true)
  rmSync(join(memoryFolder, "link.md"))
  writeFileSync(join(memoryFolder, ".DS_Store"), "")
  assert.equal((await resetMemory()).status, 200)
  assert.deepEqual(readdirSync(memoryFolder), [])
  assert.equal(readFileSync(outside, "utf8"), "kept")
  assert.doesNotMatch(await memoryTurn("RESET"), /Kyoto in spring/)
  memoryChat.socket.close()
  console.log("PASS Personal memory search, forget and reset are safe, and the running text chat no longer sends forgotten memory in its system prompt")

  const runtime = crypto.randomUUID()
  const first = connect(runtime)
  const concurrent = connect(runtime)
  const [init, otherInit] = await Promise.all([first.initialize(), concurrent.initialize()])
  assert.equal(init.pid, otherInit.pid)
  concurrent.socket.close()
  console.log("PASS simultaneous initialize requests share one CLI handshake")
  assert.ok(init.models.length)
  const settings = await first.request({ subtype: "get_settings" })
  assert.equal(settings.effective.permissions.defaultMode, "default")
  assert.ok(settings.sources.some((source: any) => source.source === "userSettings" && source.settings.permissions?.defaultMode === "default"))
  assert.ok(settings.applied.model)
  assert.ok(settings.hooks.items.some((hook: any) => hook.text === "printf CLI_CONFIG_HOOK" && hook.source === "User"))
  assert.equal(settings.hooks.restricted, false)
  await first.request({ subtype: "apply_flag_settings", settings: { disableAllHooks: true } } as any)
  assert.equal((await first.request({ subtype: "get_settings" })).hooks.restricted, true)
  await first.request({ subtype: "apply_flag_settings", settings: { disableAllHooks: null } } as any)
  assert.equal((await first.request({ subtype: "get_settings" })).hooks.restricted, false)
  await first.request({ subtype: "apply_flag_settings", settings: { outputStyle: "Explanatory" } } as any)
  assert.equal((await first.request({ subtype: "get_settings" })).effective.outputStyle, "Explanatory")
  await first.request({ subtype: "apply_flag_settings", settings: { outputStyle: null } } as any)
  // The transcript view picks the thinking display; a rejected request would block sending.
  await first.request({ subtype: "set_max_thinking_tokens", thinking_display: "updates" })
  await first.request({ subtype: "set_max_thinking_tokens", thinking_display: "summarized" })
  assert.equal((await first.request({ subtype: "get_settings" })).effective.outputStyle, undefined)
  console.log("PASS output style set through flag settings is reported by get_settings and cleared by null")
  const styled = connect(crypto.randomUUID(), undefined, cwd, "Explanatory")
  await styled.initialize()
  assert.equal((await styled.request({ subtype: "get_settings" })).effective.outputStyle, "Explanatory")
  styled.socket.close()
  console.log("PASS a new chat starts with the outputStyle it was opened with")
  assert.ok(init.commands.some((command: any) => command.source === "bundled" && typeof command.rawDescription === "string" && command.description === command.rawDescription), "bundled skills have no UI suffix")
  const metadataSkill = init.commands.find((command: any) => command.name === "bridge-metadata-probe")
  assert.equal(metadataSkill?.rawDescription, "Bridge metadata fixture")
  assert.notEqual(metadataSkill.description, metadataSkill.rawDescription, "project skills still expose the UI source annotation")
  console.log("PASS CLI hook enumeration reports restrictions and command descriptions separate source metadata")

  console.log("PASS settings expose CLI effective values, applied model, and configuration sources")
  await wait(async () => (await first.request({ subtype: "mcp_status" })).mcpServers.some((server: any) => server.name === "fixture" && server.status === "connected"), "MCP settings initial connection")
  await first.request({ subtype: "mcp_toggle", serverName: "fixture", enabled: false })
  assert.equal((await first.request({ subtype: "mcp_status" })).mcpServers.find((server: any) => server.name === "fixture").status, "disabled")
  await first.request({ subtype: "mcp_toggle", serverName: "fixture", enabled: true })
  assert.equal((await first.request({ subtype: "mcp_status" })).mcpServers.find((server: any) => server.name === "fixture").status, "connected")
  await first.request({ subtype: "mcp_reconnect", serverName: "fixture" })
  assert.equal((await first.request({ subtype: "mcp_status" })).mcpServers.find((server: any) => server.name === "fixture").status, "connected")
  console.log("PASS MCP settings disable, enable, and reconnect through the real CLI")

  const rulesBefore = await first.request({ subtype: "configuration", action: "get", kind: "permissions", scope: "local" })
  const rulesSaved = await first.request({ subtype: "configuration", action: "save", kind: "permissions", scope: "local", revision: rulesBefore.revision, value: { allow: ["Read"], ask: ["Bash(git push:*)"], deny: ["Read(.env)"] } })
  assert.deepEqual(rulesSaved.value.allow, ["Read"])
  assert.deepEqual((await first.request({ subtype: "get_settings" })).effective.permissions.deny, ["Read(.env)"])
  await assert.rejects(first.request({ subtype: "configuration", action: "save", kind: "permissions", scope: "local", revision: rulesBefore.revision, value: { allow: [], ask: [], deny: [] } }), /changed outside/)
  await first.request({ subtype: "configuration", action: "save", kind: "permissions", scope: "local", revision: rulesSaved.revision, value: { allow: [], ask: [], deny: [] } })
  const localSettings = (action: string, more = {}) => first.request({ subtype: "configuration", action, kind: "settings", scope: "local", ...more })
  const validSettings = await localSettings("get")
  writeFileSync(validSettings.path, JSON.stringify({ ...validSettings.value, cleanupPeriodDays: "30" }))
  let invalid: any
  await wait(async () => (invalid = await localSettings("get")).value.cleanupPeriodDays === "30", "an invalid settings file is shown as it is")
  await assert.rejects(localSettings("save", { revision: invalid.revision, value: invalid.value }), /Invalid settings: cleanupPeriodDays/)
  const repaired = await localSettings("save", { revision: invalid.revision, value: { ...invalid.value, cleanupPeriodDays: 30 } })
  assert.equal(repaired.value.cleanupPeriodDays, 30)
  const withBadRule = { ...validSettings.value, bashOutputMaxChars: "bad", permissions: { deny: ["Bash(rm", "Read(.env)"] } }
  writeFileSync(repaired.path, JSON.stringify(withBadRule))
  let flagged: any
  await wait(async () => !!(flagged = await localSettings("get")).warnings, "ignored entries are named")
  assert.match(flagged.warnings.join(), /Bash\(rm/)
  assert.deepEqual(flagged.value, withBadRule)
  // Settings are loaded in between, as in normal use; that must not change what is saved.
  await first.request({ subtype: "get_settings" })
  await localSettings("patch", { value: { cleanupPeriodDays: 20 } })
  assert.deepEqual(JSON.parse(readFileSync(repaired.path, "utf8")), { ...withBadRule, cleanupPeriodDays: 20 }, "an unrelated change keeps them")
  flagged = await localSettings("get")
  const onDisk = () => JSON.parse(readFileSync(repaired.path, "utf8"))
  writeFileSync(repaired.path, JSON.stringify({ ...withBadRule, cleanupPeriodDays: 21 }))
  await localSettings("patch", { value: { cleanupPeriodDays: 22 } })
  writeFileSync(repaired.path, JSON.stringify({ ...withBadRule, cleanupPeriodDays: 21 }))
  await wait(async () => (await first.request({ subtype: "get_settings" })).effective.cleanupPeriodDays === 21, "restoring the file restores the setting")
  writeFileSync(repaired.path, JSON.stringify({ ...withBadRule, cleanupPeriodDays: 20 }))
  flagged = await localSettings("get")
  flagged = await localSettings("save", { revision: flagged.revision, value: { ...flagged.value, cleanupPeriodDays: 10 } })
  assert.deepEqual(onDisk(), { ...withBadRule, cleanupPeriodDays: 10 })
  const localRules = (action: string, more = {}) => first.request({ subtype: "configuration", action, kind: "permissions", scope: "local", ...more })
  const badRules = await localRules("get")
  assert.ok(badRules.warnings)
  const addedRule = await localRules("save", { revision: badRules.revision, value: { allow: ["Read"], ask: [], deny: badRules.value.deny } })
  assert.deepEqual(onDisk().permissions, { allow: ["Read"], ask: [], deny: ["Bash(rm", "Read(.env)"] }, "a rule can be added beside one that was invalid before")
  await assert.rejects(localRules("save", { revision: addedRule.revision, value: { ...addedRule.value, allow: ["Bash(new"] } }), /Invalid allow rule/)
  flagged = await localSettings("get")
  await assert.rejects(localSettings("save", { revision: flagged.revision, value: { ...flagged.value, permissions: { deny: ["Bash(new"] } } }), /Invalid settings: permissions/)
  writeFileSync(repaired.path, Buffer.from(`\ufeff${JSON.stringify({ ...validSettings.value, cleanupPeriodDays: 11 })}`, "utf16le"))
  await wait(async () => (await localSettings("get")).value.cleanupPeriodDays === 11, "a UTF-16 file is read")
  writeFileSync(repaired.path, "{ broken")
  await wait(async () => !!(await localSettings("get")).error, "one that is not JSON says so")
  writeFileSync(repaired.path, JSON.stringify(validSettings.value))
  await wait(async () => (await localSettings("get")).revision === validSettings.revision, "settings restored")
  console.log("PASS the settings editor shows and repairs a file that fails validation")
  assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).permissions.defaultMode, "default")
  console.log("PASS scoped permission editing applies immediately and rejects stale saves without changing other settings")
  let editableMcp = await first.request({ subtype: "configuration", action: "get", kind: "mcp", scope: "project" })
  const originalMcp = readFileSync(join(cwd, ".noa", "mcp.json"), "utf8")
  editableMcp = await first.request({ subtype: "configuration", action: "save", kind: "mcp", scope: "project", revision: editableMcp.revision, name: "gui_edit", value: { type: "stdio", command: process.execPath, args: [mcpScript], env: { PRESERVED: "${PATH}" } } })
  assert.equal(editableMcp.value.gui_edit.env.PRESERVED, "${PATH}")
  editableMcp = await first.request({ subtype: "configuration", action: "save", kind: "mcp", scope: "project", revision: editableMcp.revision, name: "gui_edit", value: { ...editableMcp.value.gui_edit, args: [mcpScript, "edited"] } })
  assert.equal(editableMcp.value.gui_edit.env.PRESERVED, "${PATH}")
  await assert.rejects(first.request({ subtype: "configuration", action: "save", kind: "mcp", scope: "project", revision: editableMcp.revision, name: "bad", value: { type: "http" } }), /Invalid configuration/)
  editableMcp = await first.request({ subtype: "configuration", action: "remove", kind: "mcp", scope: "project", revision: editableMcp.revision, name: "gui_edit" })
  assert.ok(!editableMcp.value.gui_edit)
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, ".noa", "mcp.json"), "utf8")), JSON.parse(originalMcp))
  console.log("PASS MCP add, edit and remove use CLI validation and preserve environment references and other servers")

  first.send({ type: "user", message: { role: "user", content: "GUI_SLOW first" }, parent_tool_use_id: null })
  await wait(() => first.events.some((e) => e.kind === "user"), "user acknowledgement")
  assert.ok(!first.events.some(e => e.kind === "queue" && e.messages.some(message => message.content === "GUI_SLOW first")), "An idle send must not appear as queued while its snapshot is prepared")
  first.send({ type: "user", message: { role: "user", content: "second queued" }, parent_tool_use_id: null })
  first.send({ type: "user", message: { role: "user", content: "remove this" }, parent_tool_use_id: null })
  await wait(() => first.events.some((e) => e.kind === "queue" && e.messages.length === 2), "queue")
  const queued = first.events.filter((e) => e.kind === "queue").at(-1) as Extract<Envelope, { kind: "queue" }>
  const editRequest = crypto.randomUUID()
  const staleEditRequest = crypto.randomUUID()
  first.send({ type: "queue_update", id: queued.messages[0]!.id, content: "second updated", requestId: editRequest })
  first.send({ type: "queue_update", id: crypto.randomUUID(), content: "stale edit", requestId: staleEditRequest })
  await wait(() => first.events.some(e => e.kind === "send-result" && e.id === editRequest && e.accepted)
    && first.events.some(e => e.kind === "send-result" && e.id === staleEditRequest && !e.accepted), "queue edit acceptance and stale rejection")
  console.log("PASS the bridge confirms a queue edit and rejects an edit to a missing item")
  await wait(
    () => first.events.some((e) => e.kind === "queue" && e.messages[0]?.content === "second updated"),
    "queue update",
  )
  first.send({ type: "queue_move", id: queued.messages[1]!.id, toIndex: 0 })
  await wait(
    () => first.events.some((e) => e.kind === "queue" && e.messages[0]?.id === queued.messages[1]!.id),
    "queue reorder",
  )
  first.send({ type: "queue_move", id: queued.messages[1]!.id, toIndex: 1 })
  first.send({ type: "queue_pause", paused: true })
  await wait(
    () => first.events.some((e) => e.kind === "queue" && e.paused === true),
    "queue pause",
  )
  first.send({ type: "queue_pause", paused: false })
  first.send({ type: "queue_remove", id: queued.messages[1]!.id })
  first.socket.close()
  await Bun.sleep(50)
  const second = connect(runtime)
  const resumed = await second.initialize()
  assert.equal(resumed.pid, init.pid)
  await wait(() => second.results().length === 2, "both queued turns complete")
  assert.equal(second.events.filter((e) => e.kind === "user").length, 2)
  assert.ok(!JSON.stringify(second.events.filter((e) => e.kind === "user")).includes("remove this"))
  console.log("PASS disconnect/reconnect retains the same CLI, replays turns and runs a removable queue")
  const initMessage = second.events.find(
    (e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "init",
  ) as any
  assert.ok(initMessage?.message.session_id)
  const acknowledged = second.events.find(event => event.kind === "user") as Extract<Envelope, { kind: "user" }>
  const diskResponse = await fetch(`http://127.0.0.1:${port}/api/sessions/${initMessage.message.session_id}?${new URLSearchParams({ cwd })}`)
  assert.equal(diskResponse.status, 200, "Task history must load from the runtime being tested")
  const diskHistory = await diskResponse.json() as any[]
  assert.ok(diskHistory.some(item => item.kind === "user" && item.id === acknowledged.id), "Live user identity must survive disk restoration")
  const titledId = initMessage.message.session_id as string
  const listedTitle = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/sessions?${new URLSearchParams({ cwd })}`)).json()) as { id: string; title: string }[]).find((s) => s.id === titledId)?.title
  await wait(async () => (await listedTitle()) === "GUI fixture title", "AI title in the task list")
  const titledTranscript = readdirSync(join(config, "projects")).map((dir) => join(config, "projects", dir, `${titledId}.jsonl`)).find((file) => existsSync(file))!
  assert.ok(readFileSync(titledTranscript, "utf8").includes(`"type":"ai-title","aiTitle":"GUI fixture title"`), "The CLI persists the title the terminal resume picker reads")
  assert.ok(![...first.events, ...second.events].some((e) => e.kind === "agent" && e.message.type === "control_response" && JSON.stringify(e.message).includes("GUI fixture title")), "The title response is not relayed to clients")
  console.log("PASS a new task's first prompt names it with an AI title both the GUI and the CLI read")
  second.socket.close()

  // A terminal (another parent process) holding the task: the GUI follows its transcript read-only,
  // then attaches its own CLI once the terminal exits.
  const terminal = Bun.spawn([process.execPath, join(runtimeRoot, "run-noa.js"), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", "claude-haiku-5-5", "--resume", titledId], {
    cwd, env: { ...fixtureEnv, ANTHROPIC_API_KEY: "local-fixture", ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.port}` }, stdin: "pipe", stdout: "ignore", stderr: "ignore",
  })
  const holderPid = () => existsSync(join(config, "sessions")) ? readdirSync(join(config, "sessions")).filter((file) => /^\d+\.json$/.test(file)).map((file) => JSON.parse(readFileSync(join(config, "sessions", file), "utf8"))).find((entry) => entry.sessionId === titledId && entry.pid === terminal.pid)?.pid as number | undefined : undefined
  try {
    await wait(() => holderPid() !== undefined, "terminal holder registered", 30000)
    const follower = connect(crypto.randomUUID(), titledId)
    let closeCode: number | undefined
    follower.socket.addEventListener("close", (event) => { closeCode = event.code })
    await wait(() => follower.events.some((e) => e.kind === "external" && e.pid === terminal.pid), "GUI follows a task a terminal holds", 30000)
    assert.ok(!follower.events.some((e) => e.kind === "agent" && e.message.type === "result"), "Following must not start a second CLI on the task")
    terminal.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: "GUI_FROM_TERMINAL" }, parent_tool_use_id: null }) + "\n")
    terminal.stdin.flush()
    await wait(() => follower.events.some((e) => e.kind === "history" && JSON.stringify(e.items).includes("GUI_FROM_TERMINAL") && e.items.some(item => item.kind === "agent" && item.message.type === "assistant")) && JSON.stringify(follower.events.filter(e => e.kind === "history").at(-1)).match(/GUI_REPLY_\d+/) !== null, "terminal turn appears in the GUI", 30000)
    follower.send({ type: "history_before", before: 1 })
    await wait(() => follower.events.some((e) => e.kind === "history" && e.prepend === true && e.items.length === 1), "earlier history pages while following")
    follower.send({ type: "history_before", before: Number.MAX_SAFE_INTEGER })
    await wait(() => follower.events.some(e => e.kind === "history" && e.prepend && e.before === 0 && e.items.length === 0), "stale cursor releases the followed view's loading state", 3000)
    console.log("PASS a GUI view follows a task a terminal process writes, without a second writer")
    terminal.stdin.end()
    terminal.kill()
    await terminal.exited
    await wait(() => closeCode === 4000, "GUI is told the terminal released the task", 30000)
    const takeover = connect(crypto.randomUUID(), titledId)
    await takeover.initialize()
    takeover.send({ type: "user", message: { role: "user", content: "GUI_AFTER_TERMINAL" }, parent_tool_use_id: null })
    await wait(() => takeover.results().length === 1, "GUI continues the released task", 30000)
    takeover.socket.close()
    console.log("PASS once the terminal exits the GUI attaches its own CLI and continues the task")
  } finally {
    terminal.kill()
    await terminal.exited
  }
  // A process that claimed the task but has not yet named it in its PID file (mid-resume) still holds it.
  const claimFile = join(config, "sessions", `${titledId}.claim`)
  await wait(() => {
    try {
      process.kill(JSON.parse(readFileSync(claimFile, "utf8")).pid, 0)
      return false
    } catch {
      return true
    }
  }, "the GUI's CLI releases the task", 30000)
  rmSync(claimFile, { force: true })
  const claimant = Bun.spawn(["sleep", "120"])
  const claim = JSON.stringify({ pid: claimant.pid, ppid: process.pid })
  try {
    writeFileSync(claimFile, claim, { flag: "wx" })
    const refused = Bun.spawn([process.execPath, join(runtimeRoot, "run-noa.js"), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", "claude-haiku-5-5", "--resume", titledId], {
      cwd, env: { ...fixtureEnv, ANTHROPIC_API_KEY: "local-fixture", ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.port}` }, stdin: "pipe", stdout: "pipe", stderr: "ignore",
    })
    const [code, output] = await Promise.all([refused.exited, new Response(refused.stdout).text()])
    assert.notEqual(code, 0, "A terminal resuming a claimed task is refused")
    assert.ok(output.includes("open in another Noa process"), "The refusal names the holder")
    console.log("PASS a terminal resuming a task another process has claimed is refused")
    rmSync(claimFile)
    const raced = connect(crypto.randomUUID(), titledId)
    try {
      await wait(() => raced.events.some((e) => e.kind === "attached"), "GUI starts its CLI for the free task")
      // Claimed after the GUI found the task free, before its CLI (still starting up) resumes it.
      writeFileSync(claimFile, claim, { flag: "wx" })
      await wait(() => raced.events.some((e) => e.kind === "external" && e.pid === claimant.pid), "GUI follows the claimant once its CLI is refused", 30000)
      console.log("PASS a GUI whose CLI is refused a task claimed meanwhile follows the claimant")
    } finally {
      raced.socket.close()
    }
  } finally {
    claimant.kill()
    await claimant.exited
    rmSync(claimFile, { force: true })
  }
  const thirdRuntime = crypto.randomUUID()
  const third = connect(thirdRuntime, initMessage.message.session_id)
  await third.initialize()
  // Reopening during finalization reuses the CLI; after settling it is reclaimed.
  // Assert the resulting process is released, not an intermediate PID transition.
  await wait(() => {
    try {
      process.kill(init.pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH"
    }
  }, "idle task process reclaimed")
  console.log("PASS detached idle sessions release their CLI and resume in a fresh process")
  const thirdResultBase = third.results().length
  const thirdUserBase = third.events.filter((e) => e.kind === "user").length
  third.send({ type: "user", message: { role: "user", content: "GUI_QUESTION" }, parent_tool_use_id: null })
  await wait(
    () =>
      third.events.some(
        (e) =>
          e.kind === "agent" &&
          e.message.type === "control_request" &&
          (e.message.request as any).tool_name === "AskUserQuestion",
      ),
    "question approval",
  )
  const pendingRuns = await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json() as { runtimeId: string; waitingKinds?: string[]; waitingFor?: string }[]
  assert.deepEqual(pendingRuns.find((run) => run.runtimeId === thirdRuntime)?.waitingKinds, ["question"], "A pending AskUserQuestion is reported as a question for desktop notifications")
  const asked = (third.events.findLast((e) => e.kind === "agent" && e.message.type === "control_request") as any).message.request.input.questions[0].question
  assert.equal(pendingRuns.find((run) => run.runtimeId === thirdRuntime)?.waitingFor, asked, "A pending question is reported with its text for thread lists")
  const permission = third.events.findLast((e) => e.kind === "agent" && e.message.type === "control_request") as any
  third.send({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: permission.message.request_id,
      response: {
        behavior: "allow",
        updatedInput: { ...permission.message.request.input, answers: { "Which verification?": "Focused" } },
      },
    },
  })
  await wait(() => third.results().length === thirdResultBase + 1, "question answered")
  console.log("PASS real CLI AskUserQuestion approval and continuation")
  third.send({
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "text", text: "image round trip" },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4WQAAAAASUVORK5CYII=",
          },
        },
      ],
    },
    parent_tool_use_id: null,
  })
  await wait(() => third.results().length === thirdResultBase + 2, "image turn")
  assert.ok(sawImage)
  console.log("PASS image content travels through bridge and CLI to the local provider")
  const addDirResultBase = third.results().length
  third.send({ type: "user", message: { role: "user", content: "GUI_ADD_DIR" }, parent_tool_use_id: null })
  await wait(() => third.results().length === addDirResultBase + 1, "additional source read")
  assert.ok(sawAdditionalSource, "CLI did not receive project source folders as --add-dir")
  console.log("PASS additional project folders are passed to the real CLI as --add-dir")
  third.send({ type: "user", message: { role: "user", content: "GUI_MCP_FORM" }, parent_tool_use_id: null })
  await wait(
    () =>
      third.events.some(
        (e) =>
          e.kind === "agent" &&
          e.message.type === "control_request" &&
          e.message.request.subtype === "can_use_tool" &&
          (e.message.request as any).tool_name.includes("fixture"),
      ),
    "MCP permission",
  )
  const mcpPermission = third.events.findLast((e) => e.kind === "agent" && e.message.type === "control_request") as any
  third.send({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: mcpPermission.message.request_id,
      response: { behavior: "allow", updatedInput: mcpPermission.message.request.input },
    },
  })
  await wait(
    () =>
      third.events.some(
        (e) =>
          e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "elicitation",
      ),
    "MCP form request",
  )
  const form = third.events.findLast(
    (e) => e.kind === "agent" && e.message.type === "control_request" && e.message.request.subtype === "elicitation",
  ) as any
  third.send({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: form.message.request_id,
      response: { action: "accept", content: { workspace: "local" } },
    },
  })
  await wait(() => third.results().length === thirdResultBase + 3, "MCP form completed")
  console.log("PASS real stdio MCP form request and accept response complete the tool call")

  const diffRun = connect(crypto.randomUUID())
  await diffRun.initialize()
  diffRun.send({ type: "user", message: { role: "user", content: "GUI_WRITE" }, parent_tool_use_id: null })
  await wait(
    () =>
      diffRun.events.some(
        (e) =>
          e.kind === "agent" &&
          e.message.type === "control_request" &&
          (e.message.request as any).subtype === "can_use_tool",
      ),
    "write permission",
  )
  const writePermission = diffRun.events.findLast(
    (e) => e.kind === "agent" && e.message.type === "control_request",
  ) as any
  diffRun.send({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: writePermission.message.request_id,
      response: { behavior: "allow", updatedInput: writePermission.message.request.input },
    },
  })
  await wait(() => diffRun.events.some((e) => e.kind === "turn-diff"), "turn diff", 30000)
  const turnDiff = diffRun.events.findLast((e) => e.kind === "turn-diff") as Extract<Envelope, { kind: "turn-diff" }>
  assert.ok(
    turnDiff.diff.files.some((file) => file.path === "turn-diff.txt"),
    JSON.stringify(turnDiff.diff),
  )
  assert.ok(turnDiff.diff.additions >= 2, JSON.stringify(turnDiff.diff))
  const sidecars = readdirSync(join(config, "projects")).flatMap((project) =>
    readdirSync(join(config, "projects", project)).filter((file) => file.endsWith(".turn-diffs.jsonl")),
  )
  assert.ok(sidecars.length > 0, "turn diff sidecar missing")
  const live = diffRun.events.filter((e) => e.kind === "turn-diff-live") as Extract<Envelope, { kind: "turn-diff-live" }>[]
  assert.ok(live.some((e) => e.diff.files.some((file) => file.path === "turn-diff.txt")), "live turn diff missing")
  assert.equal(turnDiff.diff.turnIndex, 1, JSON.stringify(turnDiff.diff))
  console.log("PASS a turn's git diff streams live and is persisted")

  await wait(async () => {
    const runs = await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json() as { busy: boolean; waiting: boolean }[]
    return runs.every((run) => !run.busy && !run.waiting)
  }, "workspace tasks idle")
  diffRun.send({ type: "turn_diff_action", turnIndex: 1, action: "undo" })
  await wait(
    () => diffRun.events.some((e) => e.kind === "turn-diff-action" && e.action === "undo"),
    "undo result",
  )
  const undo = diffRun.events.findLast(
    (e) => e.kind === "turn-diff-action" && e.action === "undo",
  ) as Extract<Envelope, { kind: "turn-diff-action" }>
  assert.ok(undo.result.ok, JSON.stringify(undo.result))
  assert.equal(existsSync(join(cwd, "turn-diff.txt")), false)
  await wait(
    () => diffRun.events.some((e) => e.kind === "turn-diff" && e.diff.reverted === true),
    "reverted turn diff",
  )
  diffRun.send({ type: "turn_diff_action", turnIndex: 1, action: "reapply" })
  await wait(
    () => diffRun.events.some((e) => e.kind === "turn-diff-action" && e.action === "reapply"),
    "reapply result",
  )
  const reapply = diffRun.events.findLast(
    (e) => e.kind === "turn-diff-action" && e.action === "reapply",
  ) as Extract<Envelope, { kind: "turn-diff-action" }>
  assert.ok(reapply.result.ok, JSON.stringify(reapply.result))
  assert.equal(readFileSync(join(cwd, "turn-diff.txt"), "utf8"), "one\ntwo\n")
  assert.ok(diffRun.events.some((event) => event.kind === "turn-diff" && event.diff.turnIndex === 1 && event.updateOnly === true), "Undo/Reapply must identify an update of an existing turn")
  console.log("PASS a turn diff can be undone and reapplied")

  const priorResults = diffRun.results().length
  diffRun.send({ type: "user", message: { role: "user", content: "GUI_SLOW" }, parent_tool_use_id: null })
  await wait(() => diffRun.events.some((e) => e.kind === "user" && e.content === "GUI_SLOW"), "slow turn started")
  const priorActions = diffRun.events.filter((e) => e.kind === "turn-diff-action").length
  diffRun.send({ type: "turn_diff_action", turnIndex: 1, action: "undo" })
  await wait(() => diffRun.events.filter((e) => e.kind === "turn-diff-action").length > priorActions, "busy undo refusal")
  const busyUndo = diffRun.events.findLast((e) => e.kind === "turn-diff-action") as Extract<Envelope, { kind: "turn-diff-action" }>
  assert.equal(busyUndo.result.ok, false, JSON.stringify(busyUndo.result))
  assert.match(busyUndo.result.error ?? "", /running tasks/)
  assert.equal(readFileSync(join(cwd, "turn-diff.txt"), "utf8"), "one\ntwo\n")
  await wait(() => diffRun.results().length > priorResults, "slow turn complete")
  console.log("PASS turn Undo is refused while a task is running")

  const plainRun = connect(crypto.randomUUID(), undefined, plainCwd)
  await plainRun.initialize()
  plainRun.send({ type: "user", message: { role: "user", content: "GUI_WRITE_PLAIN" }, parent_tool_use_id: null })
  await wait(
    () =>
      plainRun.events.some(
        (e) =>
          e.kind === "agent" &&
          e.message.type === "control_request" &&
          (e.message.request as any).subtype === "can_use_tool",
      ),
    "plain write permission",
  )
  const plainPermission = plainRun.events.findLast(
    (e) => e.kind === "agent" && e.message.type === "control_request",
  ) as any
  plainRun.send({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: plainPermission.message.request_id,
      response: { behavior: "allow", updatedInput: plainPermission.message.request.input },
    },
  })
  await wait(() => plainRun.events.some((e) => e.kind === "turn-diff"), "plain turn diff", 30000)
  const plainDiff = plainRun.events.findLast(
    (e) => e.kind === "turn-diff",
  ) as Extract<Envelope, { kind: "turn-diff" }>
  assert.ok(
    plainDiff.diff.files.some((file) => file.path === "turn-diff.txt"),
    JSON.stringify(plainDiff.diff),
  )
  assert.ok(plainDiff.diff.patch?.includes("+one"), JSON.stringify(plainDiff.diff))
  const plainIndex = plainDiff.diff.turnIndex!
  const crossProject = connect(crypto.randomUUID())
  await crossProject.initialize()
  crossProject.send({ type: "user", message: { role: "user", content: "GUI_SLOW cross-project" }, parent_tool_use_id: null })
  await wait(() => crossProject.events.some((e) => e.kind === "user" && e.content === "GUI_SLOW cross-project"), "other project running")
  plainRun.send({ type: "turn_diff_action", turnIndex: plainIndex, action: "undo" })
  await wait(
    () => plainRun.events.some((e) => e.kind === "turn-diff-action" && e.action === "undo"),
    "plain undo result",
  )
  const plainUndo = plainRun.events.findLast(
    (e) => e.kind === "turn-diff-action" && e.action === "undo",
  ) as Extract<Envelope, { kind: "turn-diff-action" }>
  assert.equal(plainUndo.result.errorCode, "not-git-repo", JSON.stringify(plainUndo.result))
  assert.equal(readFileSync(join(plainCwd, "turn-diff.txt"), "utf8"), "one\ntwo\n")
  console.log("PASS a non-git turn diff comes from tool results and Undo reports not-git-repo")

  third.send({ type: "user", message: { role: "user", content: "GUI_BACKGROUND" }, parent_tool_use_id: null })
  await wait(
    () =>
      third.events.some(
        (e) =>
          e.kind === "agent" && e.message.type === "control_request" && (e.message.request as any).tool_name === "Bash",
      ),
    "background Bash permission",
  )
  const bashPermission = third.events.findLast((e) => e.kind === "agent" && e.message.type === "control_request") as any
  third.send({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: bashPermission.message.request_id,
      response: { behavior: "allow", updatedInput: bashPermission.message.request.input },
    },
  })
  await wait(
    () =>
      third.events.some(
        (e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "task_started",
      ),
    "background task starts",
  )
  await wait(
    () =>
      third.events.some(
        (e) =>
          e.kind === "agent" &&
          e.message.type === "system" &&
          e.message.subtype === "task_notification" &&
          e.message.status === "completed",
      ),
    "background task completes",
  )
  await wait(() => third.results().length >= thirdResultBase + 4, "background turn ends")
  console.log("PASS real background Bash task emits started and completed events")
  await wait(() => {
    const states = third.events.filter(
      (e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "session_state_changed",
    )
    return (states.at(-1) as any)?.message.state === "idle"
  }, "background session idle")
  const beforeInterrupt = third.results().length
  third.send({ type: "user", message: { role: "user", content: "GUI_SLOW interrupt" }, parent_tool_use_id: null })
  await wait(() => third.events.filter((e) => e.kind === "user").length === thirdUserBase + 6, "interrupt turn started")
  third.send({
    type: "user",
    message: { role: "user", content: "Keep this queued after stop" },
    parent_tool_use_id: null,
  })
  await wait(() => third.events.some((e) => e.kind === "queue" && e.messages.length === 1), "queued before stop")
  third.send({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } })
  await wait(
    async () => (await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json() as { runtimeId: string; interrupted?: boolean }[])
      .find((run) => run.runtimeId === thirdRuntime)?.interrupted === true,
    "stop flagged for notifications",
  )
  await wait(() => third.results().length > beforeInterrupt, "interrupted result")
  await Bun.sleep(100)
  assert.equal(third.events.filter((e) => e.kind === "user").length, thirdUserBase + 6)
  let stopped = initialState
  for (const event of third.events) {
    if (event.kind === "user") stopped = reducer(stopped, { type: "user-sent", id: event.id, content: event.content })
    if (event.kind === "interrupt") stopped = reducer(stopped, { type: "interrupt-requested" })
    if (event.kind === "agent") stopped = reducer(stopped, { type: "agent", message: event.message })
  }
  assert.equal(stopped.result?.interrupted, true)
  assert.equal(stopped.error, undefined, "Stopping is not a GUI error")
  assert.equal(stopped.result?.isError, false)
  assert.ok(stopped.logs.some((line) => line.includes("[ede_diagnostic]")))
  console.log("PASS real CLI interruption terminates the active turn and pauses queued follow-ups")
  const cutOff = connect(crypto.randomUUID())
  await cutOff.initialize()
  cutOff.send({ type: "user", message: { role: "user", content: "GUI_CUT_OFF" }, parent_tool_use_id: null })
  const deltaTexts = (events: Envelope[]) => events.flatMap((e) => e.kind === "agent" && e.message.type === "stream_event" && e.message.event.type === "content_block_delta" && e.message.event.delta.type === "text_delta" ? [e.message.event.delta.text] : [])
  await wait(() => deltaTexts(cutOff.events).length === 200, "partial reply streamed")
  cutOff.send({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } })
  await wait(() => cutOff.results().length === 1, "partial reply stopped")
  const cutOffRuntime = (cutOff.events.find((e) => e.kind === "attached") as Extract<Envelope, { kind: "attached" }>).runtimeId
  const cutOffReplay = connect(cutOffRuntime)
  await wait(() => deltaTexts(cutOffReplay.events).length > 0, "partial reply replayed")
  await Bun.sleep(100)
  assert.deepEqual(deltaTexts(cutOffReplay.events), [deltaTexts(cutOff.events).join("")], "A stopped reply keeps its text without keeping every delta")
  cutOffReplay.socket.close()
  cutOff.socket.close()
  console.log("PASS a stopped reply replays its partial text as one delta")
  const preparing = connect(crypto.randomUUID())
  await preparing.initialize()
  preparing.send({ type: "user", message: { role: "user", content: "GUI_SLOW preparing first" }, parent_tool_use_id: null })
  preparing.send({ type: "user", message: { role: "user", content: "Follow up during snapshot" }, parent_tool_use_id: null, delivery: "steer" })
  await wait(() => preparing.events.some(e => e.kind === "queue" && e.messages.some(message => message.content === "Follow up during snapshot")), "follow-up waits for the first turn to start")
  await wait(() => preparing.results().length === 2, "both preparation-window messages complete")
  assert.deepEqual(preparing.events.filter(e => e.kind === "user").map(e => e.content), ["GUI_SLOW preparing first", "Follow up during snapshot"])
  assert.ok(!preparing.events.some(e => e.kind === "queue" && e.messages.some(message => message.content === "GUI_SLOW preparing first")))
  preparing.socket.close()
  console.log("PASS a steer submitted during snapshot preparation waits without overtaking or queueing the first message")
  const steerDelivery = connect(crypto.randomUUID())
  await steerDelivery.initialize()
  steerDelivery.send({ type: "user", message: { role: "user", content: "GUI_SLOW steer base" }, parent_tool_use_id: null })
  await wait(() => steerDelivery.events.some((e) => e.kind === "user" && e.content === "GUI_SLOW steer base"), "steer base turn started")
  const steerResultBase = steerDelivery.results().length
  steerDelivery.send({ type: "user", message: { role: "user", content: "STEER_FOLLOW_UP" }, parent_tool_use_id: null, delivery: "steer" })
  await wait(() => steerDelivery.events.some((e) => e.kind === "user" && e.content === "STEER_FOLLOW_UP"), "steer delivered")
  assert.ok(!steerDelivery.events.some(e => e.kind === "queue" && e.messages.some(message => message.content === "STEER_FOLLOW_UP")), "Direct steering must not flash in the queue")
  assert.equal(steerDelivery.results().length, steerResultBase, "Steer must land in the running turn, not after it")
  const lastQueue = steerDelivery.events.filter((e) => e.kind === "queue").at(-1) as any
  assert.ok(!lastQueue?.messages.some((m: any) => m.content === "STEER_FOLLOW_UP"), "Steered message must not stay in the queue")
  steerDelivery.socket.close()
  console.log("PASS steer delivery writes a follow-up into the running turn instead of queueing it")
  const crashRuntime = crypto.randomUUID()
  const crashing = connect(crashRuntime)
  const crashInit = await crashing.initialize()
  crashing.send({ type: "user", message: { role: "user", content: "GUI_SLOW crash" }, parent_tool_use_id: null })
  await wait(() => crashing.events.some((e) => e.kind === "user"), "crash turn started")
  crashing.send({ type: "user", message: { role: "user", content: "queued across crash" }, parent_tool_use_id: null })
  await wait(() => crashing.events.some((e) => e.kind === "queue" && e.messages.length === 1), "queue before crash")
  await wait(
    () => crashing.events.some((e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "init"),
    "crash session init",
  )
  const crashSession = crashing.events.find(
    (e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "init",
  ) as any
  const observerRuntime = crypto.randomUUID()
  const crashObserver = connect(observerRuntime, crashSession.message.session_id)
  assert.equal((await crashObserver.initialize()).pid, crashInit.pid)
  process.kill(crashInit.pid, "SIGTERM")
  await wait(() => crashing.events.some((e) => e.kind === "exit"), "CLI crash")
  const crashHistory = await fetch(`http://127.0.0.1:${port}/api/sessions/${crashSession.message.session_id}?${new URLSearchParams({ cwd })}`).then(r => r.json())
  assert.ok(crashHistory.some((item: any) => item.kind === "turn-duration" && item.error?.includes("exited")), "Unexpected exit survives history reload")
  crashing.socket.close()
  await wait(() => crashObserver.events.some(e => e.kind === "exit"), "observer sees CLI exit")
  crashObserver.socket.close()
  const recovered = connect(observerRuntime, crashSession.message.session_id)
  const recoveredInit = await recovered.initialize()
  const recoveredOwner = connect(crashRuntime, crashSession.message.session_id)
  assert.equal((await recoveredOwner.initialize()).pid, recoveredInit.pid)
  const recoveredQueue = recovered.events.filter((e) => e.kind === "queue").at(-1) as Extract<Envelope, { kind: "queue" }> | undefined
  assert.equal(recoveredQueue?.messages[0]?.content, "queued across crash")
  const ownerQueue = recoveredOwner.events.filter(e => e.kind === "queue").at(-1) as typeof recoveredQueue
  assert.deepEqual(ownerQueue?.messages, recoveredQueue?.messages)
  recovered.send({ type: "queue_run" })
  await wait(() => recovered.results().length === 1 && recoveredOwner.results().length === 1, "queued turn after crash")
  for (const client of [recovered, recoveredOwner]) {
    assert.equal(client.events.filter(e => e.kind === "user" && e.content === "queued across crash").length, 1)
  }
  recoveredOwner.socket.close()
  console.log("PASS both clients recover the same queue after CLI exit and the follow-up runs once")
  const blank = connect(crypto.randomUUID())
  const blankInit = await blank.initialize()
  blank.socket.close()
  await wait(() => {
    try {
      process.kill(blankInit.pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH"
    }
  }, "empty task process reclaimed")
  console.log("PASS detached empty tasks release their CLI process")
  const commandRun = connect(crypto.randomUUID())
  const commandInit = await commandRun.initialize()
  assert.equal(commandInit.commands.find((c: any) => c.name === "compact")?.type, "local")
  assert.equal(commandInit.commands.find((c: any) => c.name === "init")?.type, "prompt")
  const beforeLocal = calls
  commandRun.send({ type: "user", message: { role: "user", content: "/pause-memory" }, parent_tool_use_id: null })
  await wait(() => commandRun.results().length === 1, "local slash result")
  assert.equal(calls, beforeLocal)
  const commandResult = commandRun.results()[0] as any
  assert.ok(commandResult.message.result.trim())
  let rendered = initialState
  for (const event of commandRun.events) {
    if (event.kind === "user") rendered = reducer(rendered, { type: "user-sent", id: event.id, content: event.content })
    if (event.kind === "agent") rendered = reducer(rendered, { type: "agent", message: event.message })
  }
  assert.ok(JSON.stringify(rendered.turns).includes(commandResult.message.result))
  console.log("PASS native slash command renders its actual result without a model request")
  const restoredCommand = await fetch(`http://127.0.0.1:${port}/api/sessions/${commandResult.message.session_id}?${new URLSearchParams({cwd})}`).then((r) => r.json())
  assert.ok(JSON.stringify(restoredCommand).includes("/pause-memory"), JSON.stringify(restoredCommand))
  assert.ok(JSON.stringify(restoredCommand).includes(commandResult.message.result))
  console.log("PASS native slash input and output restore from the real CLI transcript")
  const commandFork = await commandRun.request({ subtype: "session_action", action: "fork" })
  const commandForkTitle = ((await (await fetch(`http://127.0.0.1:${port}/api/sessions?${new URLSearchParams({ cwd })}`)).json()) as { id: string; title: string }[]).find((s) => s.id === commandFork.sessionId)?.title
  assert.ok(commandForkTitle && !commandForkTitle.includes("<"), String(commandForkTitle))
  console.log("PASS a fork of a task that opened with a slash command is not titled with an injected wrapper")
  const emptyCompact = connect(crypto.randomUUID())
  await emptyCompact.initialize()
  emptyCompact.send({ type: "user", message: { role: "user", content: "/compact" }, parent_tool_use_id: null })
  await wait(() => emptyCompact.results().length === 1, "failed compact result")
  const restoredCompact = await fetch(`http://127.0.0.1:${port}/api/sessions/${(emptyCompact.results()[0] as any).message.session_id}?${new URLSearchParams({cwd})}`).then((r) => r.json())
  assert.ok(JSON.stringify(restoredCompact).includes("No messages to compact"), JSON.stringify(restoredCompact))
  emptyCompact.socket.close()
  console.log("PASS a failed /compact restores with its error")
  await commandRun.request({ subtype: "set_model", model: "claude-haiku-5-5" })
  commandRun.send({ type: "user", message: { role: "user", content: "Flush the model switch into transcript history" }, parent_tool_use_id: null })
  await wait(() => commandRun.results().length === 2, "turn after model switch")
  const restoredModelSwitch = await fetch(`http://127.0.0.1:${port}/api/sessions/${commandResult.message.session_id}?${new URLSearchParams({cwd})}`).then((r) => r.json())
  assert.ok(!JSON.stringify(restoredModelSwitch).includes("/model"), JSON.stringify(restoredModelSwitch))
  assert.ok(JSON.stringify(restoredModelSwitch).includes("/pause-memory"))
  console.log("PASS GUI model controls do not restore as user messages")
  mkdirSync(join(cwd, ".noa", "skills", "gui-slash"), { recursive: true })
  writeFileSync(
    join(cwd, ".noa", "skills", "gui-slash", "SKILL.md"),
    "---\nname: gui-slash\ndescription: GUI slash fixture\nargument-hint: <instruction>\n---\nGUI_SLASH_SKILL_INSTRUCTIONS: $ARGUMENTS\n",
  )
  const reloadId = crypto.randomUUID()
  commandRun.send({ type: "control_request", request_id: reloadId, request: { subtype: "reload_plugins" } })
  await wait(
    () =>
      commandRun.events.some(
        (e) =>
          e.kind === "agent" && e.message.type === "control_response" && e.message.response.request_id === reloadId,
      ),
    "command reload",
  )
  const reload = commandRun.events.find(
    (e) => e.kind === "agent" && e.message.type === "control_response" && e.message.response.request_id === reloadId,
  ) as any
  assert.equal(reload.message.response.subtype, "success")
  assert.ok(reload.message.response.response.commands.some((c: any) => c.name === "gui-slash" && c.type === "prompt"))
  assert.ok(!reload.message.response.response.commands.some((c: any) => c.type === "local-jsx"))
  console.log("PASS reload refreshes project skills and excludes terminal-only commands")
  commandRun.send({
    type: "user",
    message: {
      role: "user",
      content: [
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4WQAAAAASUVORK5CYII=",
          },
        },
        { type: "text", text: "/gui-slash custom argument" },
      ],
    },
    parent_tool_use_id: null,
  })
  await wait(() => commandRun.results().length === 3, "skill slash turn")
  assert.ok(sawSkillWithImage)
  assert.deepEqual([...observedModels], ["claude-haiku-5-5"])
  const restoredSkill = await fetch(`http://127.0.0.1:${port}/api/sessions/${commandResult.message.session_id}?${new URLSearchParams({cwd})}`).then((r) => r.json())
  assert.ok(JSON.stringify(restoredSkill).includes("/gui-slash custom argument"), JSON.stringify(restoredSkill))
  const cached = connect(crypto.randomUUID(), (commandRun.results()[2] as any).message.session_id)
  const cachedInit = await cached.initialize()
  assert.ok(cachedInit.commands.some((c: any) => c.name === "gui-slash"))
  console.log("PASS slash skills expand through Noa with image input, and refreshed commands survive reconnect")

  const steering = connect(crypto.randomUUID())
  await steering.initialize()
  steering.send({ type: "user", message: { role: "user", content: "GUI_STEER steering" }, parent_tool_use_id: null })
  await wait(() => steering.events.some((e) => e.kind === "user"), "steering active turn")
  let runningId: string | undefined
  await wait(async () => {
    const runs = await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json() as { title?: string; sessionId?: string; busy: boolean }[]
    runningId = runs.find((run) => run.title === "GUI_STEER steering" && run.busy)?.sessionId
    return !!runningId
  }, "running task session id")
  for (const path of [cwd, aliasCwd]) {
    const url = `http://127.0.0.1:${port}/api/sessions/${runningId}?${new URLSearchParams({ cwd: path })}`
    assert.equal((await fetch(url, { method: "DELETE" })).status, 409, "Running tasks cannot be deleted through a directory alias")
    assert.equal((await fetch(url)).status, 200)
  }
  console.log("PASS deleting a running task is refused through both its real path and directory alias")
  steering.send({ type: "user", message: { role: "user", content: "Steer this now" }, parent_tool_use_id: null })
  await wait(
    () => steering.events.some((e) => e.kind === "queue" && e.messages.some((message) => message.content === "Steer this now")),
    "steering queue",
  )
  const steerMessage = steering.events.findLast(
    (e) => e.kind === "queue" && e.messages.some((message) => message.content === "Steer this now"),
  ) as Extract<Envelope, { kind: "queue" }>
  const steerId = steerMessage.messages[0]!.id
  steering.send({ type: "queue_steer", id: steerId })
  await wait(
    () => steering.events.some((e) => e.kind === "user" && e.id === steerId),
    "steering transcript echo",
  )
  assert.equal(steering.events.find((e) => e.kind === "user" && e.id === steerId)?.content, "Steer this now")
  console.log("PASS steering removes the queued message and writes it back into the live transcript")
  const deleteId = commandResult.message.session_id as string
  const deleteUrl = `http://127.0.0.1:${port}/api/sessions/${deleteId}?${new URLSearchParams({ cwd })}`
  const leftovers = () => readdirSync(join(config, "projects")).flatMap((dir) => readdirSync(join(config, "projects", dir))).filter((name) => name.startsWith(deleteId))
  assert.ok(leftovers().includes(`${deleteId}.jsonl`))
  await wait(async () => !((await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json()) as { sessionId?: string; busy: boolean }[]).some((run) => run.sessionId === deleteId && run.busy), "task idle before delete")
  assert.equal((await fetch(deleteUrl, { method: "DELETE" })).status, 200)
  assert.deepEqual(leftovers(), [])
  assert.equal((await fetch(deleteUrl)).status, 404)
  assert.equal((await fetch(deleteUrl, { method: "DELETE" })).status, 400)
  console.log("PASS deleting a task removes its transcript and files")

  const rewindRun = connect(crypto.randomUUID())
  await rewindRun.initialize()
  rewindRun.send({ type: "user", message: { role: "user", content: "GUI_REWIND_KEEP" }, parent_tool_use_id: null })
  await wait(() => rewindRun.results().length === 1, "rewind first turn")
  rewindRun.send({ type: "user", message: { role: "user", content: "GUI_REWIND_REMOVE" }, parent_tool_use_id: null })
  await wait(() => rewindRun.results().length === 2, "rewind second turn")
  await wait(async () => !(await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json() as any[]).some(run => run.busy), "rewind idle")
  const rewindId = (rewindRun.results()[0] as any).message.session_id
  const removedMessage = rewindRun.events.find(event => event.kind === "user" && event.content === "GUI_REWIND_REMOVE") as Extract<Envelope, { kind: "user" }>
  const forked = await rewindRun.request({ subtype: "session_action", action: "fork" })
  assert.notEqual(forked.sessionId, rewindId)
  const historyUrl = (id: string) => `http://127.0.0.1:${port}/api/sessions/${id}?${new URLSearchParams({ cwd })}`
  assert.ok(JSON.stringify(await (await fetch(historyUrl(forked.sessionId))).json()).includes("GUI_REWIND_REMOVE"))
  console.log("PASS GUI fork creates a separate resumable conversation through the CLI")
  const otherFork = await rewindRun.request({ subtype: "session_action", action: "fork" })
  const forkResume = connect(crypto.randomUUID(), otherFork.sessionId)
  await forkResume.initialize()
  await forkResume.request({ subtype: "session_action", action: "rewind", user_message_id: removedMessage.id, mode: "conversation" })
  assert.ok(!JSON.stringify(await (await fetch(historyUrl(otherFork.sessionId))).json()).includes("GUI_REWIND_REMOVE"))
  forkResume.socket.close()
  console.log("PASS a resumed fork rewinds durably before sending its first new prompt")

  await assert.rejects(rewindRun.request({ subtype: "session_action", action: "rewind", user_message_id: crypto.randomUUID(), mode: "conversation" }), /no longer in the active context/)
  const preview = await rewindRun.request({ subtype: "session_action", action: "rewind", user_message_id: removedMessage.id, mode: "conversation", dry_run: true })
  assert.ok(preview.turnsRemoved >= 1)
  assert.ok(JSON.stringify(await (await fetch(historyUrl(rewindId))).json()).includes("GUI_REWIND_REMOVE"))
  await rewindRun.request({ subtype: "session_action", action: "rewind", user_message_id: removedMessage.id, mode: "conversation" })
  const rewoundHistory = await (await fetch(historyUrl(rewindId))).json()
  assert.ok(JSON.stringify(rewoundHistory).includes("GUI_REWIND_KEEP"))
  assert.ok(!JSON.stringify(rewoundHistory).includes("GUI_REWIND_REMOVE"), JSON.stringify(rewoundHistory))
  assert.ok(JSON.stringify(await (await fetch(historyUrl(forked.sessionId))).json()).includes("GUI_REWIND_REMOVE"))
  const rawRewindFile = readdirSync(join(config, "projects")).map(dir => join(config, "projects", dir, `${rewindId}.jsonl`)).find(file => existsSync(file))!
  assert.ok(readFileSync(rawRewindFile, "utf8").includes("GUI_REWIND_REMOVE"), "Rewind preserves original records on disk")
  rewindRun.socket.close()
  await Bun.sleep(100)
  const rewindResume = connect(crypto.randomUUID(), rewindId)
  await rewindResume.initialize()
  assert.ok(!JSON.stringify(rewindResume.events.filter(event => event.kind === "history")).includes("GUI_REWIND_REMOVE"))
  rewindResume.send({ type: "user", message: { role: "user", content: "GUI_REWIND_CONTINUE" }, parent_tool_use_id: null })
  await wait(() => rewindResume.results().length === 1, "rewind continuation")
  assert.ok(!JSON.stringify(await (await fetch(historyUrl(rewindId))).json()).includes("GUI_REWIND_REMOVE"))
  console.log("PASS conversation rewind previews safely, survives fresh CLI resume, preserves the fork and continues without removed history")
  await wait(async () => !(await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json() as any[]).some(run => run.busy), "all turns finalized before restoring files")
  await Bun.sleep(100)
  const writeUser = diffRun.events.find(event => event.kind === "user" && event.content === "GUI_WRITE") as Extract<Envelope, { kind: "user" }>
  const filesPreview = await diffRun.request({ subtype: "session_action", action: "rewind", user_message_id: writeUser.id, mode: "files", dry_run: true })
  assert.ok(filesPreview.filesChanged.some((file: string) => file.endsWith("turn-diff.txt")), JSON.stringify(filesPreview))
  assert.ok(existsSync(join(cwd, "turn-diff.txt")))
  rmSync(join(cwd, "turn-diff.txt"))
  mkdirSync(join(cwd, "turn-diff.txt"))
  await assert.rejects(diffRun.request({ subtype: "session_action", action: "rewind", user_message_id: writeUser.id, mode: "both" }), /No files could be restored/)
  assert.ok(!diffRun.events.some(event => event.kind === "history" && !JSON.stringify(event).includes("GUI_WRITE")), "Failed file restoration must not trim conversation")
  rmSync(join(cwd, "turn-diff.txt"), { recursive: true })
  writeFileSync(join(cwd, "turn-diff.txt"), "one\ntwo\n")
  await diffRun.request({ subtype: "session_action", action: "rewind", user_message_id: writeUser.id, mode: "files" })
  assert.ok(!existsSync(join(cwd, "turn-diff.txt")))
  const filesOnlyHistory = diffRun.events.filter(event => event.kind === "history").at(-1) as any
  assert.ok(JSON.stringify(filesOnlyHistory).includes("GUI_WRITE"))
  await diffRun.request({ subtype: "session_action", action: "rewind", user_message_id: writeUser.id, mode: "both" })
  const bothHistory = diffRun.events.filter(event => event.kind === "history").at(-1) as any
  assert.ok(!JSON.stringify(bothHistory).includes("GUI_WRITE"), JSON.stringify(bothHistory))
  console.log("PASS file-only rewind restores the checkpoint without removing chat, and combined rewind restores files and conversation")
  const clearedId = (diffRun.results()[0] as any).message.session_id
  diffRun.socket.close()
  await Bun.sleep(100)
  const clearedResume = connect(crypto.randomUUID(), clearedId)
  await clearedResume.initialize()
  clearedResume.send({ type: "user", message: { role: "user", content: "GUI_AFTER_FULL_REWIND" }, parent_tool_use_id: null })
  await wait(() => clearedResume.results().length === 1, "continued after full rewind")
  console.log("PASS a fully rewound conversation resumes and accepts a new prompt")
  const currentUser = clearedResume.events.find(event => event.kind === "user") as Extract<Envelope, { kind: "user" }>
  await wait(async () => !(await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json() as any[]).some(run => run.busy), "idle before protocol validation")
  for (const request of [
    { subtype: "session_action", action: "rewind", user_message_id: currentUser.id, mode: "conversation_only", dry_run: true },
    { subtype: "session_action", action: "typo", user_message_id: currentUser.id, mode: "conversation", dry_run: true },
    { subtype: "configuration", kind: "mcp", scope: "bogus", action: "get" },
    { subtype: "configuration", kind: "bogus", scope: "project", action: "get" },
    { subtype: "configuration", kind: "mcp", scope: "project", action: "typo" },
  ]) await assert.rejects(clearedResume.request(request as any), /Invalid option/)
  console.log("PASS invalid session and configuration controls are rejected before mutation")

  const sessionToRestart = (clearedResume.results()[0] as any).message.session_id
  const observer = connect(crypto.randomUUID(), sessionToRestart)
  const beforeRestart = await observer.initialize()
  const mcpBeforeRestart = await observer.request({ subtype: "configuration", action: "get", kind: "mcp", scope: "local" })
  await observer.request({ subtype: "configuration", action: "save", kind: "mcp", scope: "local", revision: mcpBeforeRestart.revision, name: "gui_restart", value: { type: "stdio", command: process.execPath, args: [mcpScript] } })
  const restart = (sessionId?: string, runtimeId = crypto.randomUUID()) => fetch(`http://127.0.0.1:${port}/api/restart?${new URLSearchParams({ cwd })}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runtimeId, sessionId }) })
  assert.equal((await restart(sessionToRestart)).status, 200)
  await wait(() => observer.socket.readyState === WebSocket.CLOSED && clearedResume.socket.readyState === WebSocket.CLOSED, "all old clients disconnected")
  const replacement = connect(crypto.randomUUID(), sessionToRestart)
  const afterRestart = await replacement.initialize()
  assert.notEqual(afterRestart.pid, beforeRestart.pid)
  assert.ok((await replacement.request({ subtype: "mcp_status" })).mcpServers.some((server: any) => server.name === "gui_restart"))
  console.log("PASS explicit reconnect replaces the CLI even with multiple attached clients and loads saved MCP configuration")
  replacement.send({ type: "user", message: { role: "user", content: "GUI_SLOW restart refusal" }, parent_tool_use_id: null })
  await wait(() => replacement.events.some(event => event.kind === "user" && event.content === "GUI_SLOW restart refusal"), "restart refusal running turn")
  replacement.send({ type: "user", message: { role: "user", content: "GUI_RESTART_QUEUED" }, parent_tool_use_id: null })
  await wait(() => replacement.events.some(event => event.kind === "queue" && event.messages.some(message => message.content === "GUI_RESTART_QUEUED")), "restart refusal queue")
  assert.equal((await restart(sessionToRestart)).status, 409)
  assert.equal(replacement.socket.readyState, WebSocket.OPEN)
  process.kill(afterRestart.pid, 0)
  console.log("PASS reconnect refuses running and queued work without killing the CLI or losing messages")
  const emptyRuntime = crypto.randomUUID()
  const emptyReconnect = connect(emptyRuntime)
  const emptyBefore = await emptyReconnect.initialize()
  assert.equal((await restart(undefined, emptyRuntime)).status, 200)
  const emptyReplacement = connect(crypto.randomUUID())
  assert.notEqual((await emptyReplacement.initialize()).pid, emptyBefore.pid)
  console.log("PASS a new empty task reconnects before a session id exists")

  // The CLI stays "running" until its background work ends, so the next message cannot wait for idle.
  let heldSession = ""
  for (const [prompt, label] of [["GUI_BGLONG", "Bash task"], ["GUI_BGAGENT", "subagent"]] as const) {
    const session = connect(crypto.randomUUID())
    await session.initialize()
    session.send({ type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null })
    const answered = new Set<string>()
    await wait(() => {
      const ask = session.events.find((e) => e.kind === "agent" && e.message.type === "control_request" && !answered.has(e.message.request_id)) as any
      if (ask) {
        answered.add(ask.message.request_id)
        session.send({ type: "control_response", response: { subtype: "success", request_id: ask.message.request_id, response: { behavior: "allow", updatedInput: ask.message.request.input } } })
      }
      return session.results().length >= 1
    }, `${label} turn result`)
    const finished = () => session.events.some((e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "task_notification" && e.message.status === "completed")
    assert.ok(!finished(), `${label} must still be running when its turn ends`)
    const followUp = `GUI_AFTER ${label}`
    session.send({ type: "user", message: { role: "user", content: followUp }, parent_tool_use_id: null })
    await wait(() => finished() || session.events.some((e) => e.kind === "user" && e.content === followUp), `${label} follow-up`)
    assert.ok(!finished(), `A message sent while a background ${label} runs must start without waiting for it`)
    await wait(() => finished() && (session.events.findLast((e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "session_state_changed") as any)?.message.state === "idle", `${label} session idle`)
    heldSession = (session.events.find((e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "init") as any).message.session_id
    session.socket.close()
    console.log(`PASS a message sent while a background ${label} runs starts without waiting for it`)
  }

  await wait(async () => !(await (await fetch(`http://127.0.0.1:${port}/api/runs`)).json() as any[]).some((run) => run.sessionId === heldSession), "held session released")
  const holderFile = join(config, "sessions", `${process.pid}.json`)
  writeFileSync(holderFile, JSON.stringify({ pid: process.pid, ppid: 1, sessionId: heldSession, kind: "interactive", cwd }))
  const heldUrl = `http://127.0.0.1:${port}/api/sessions/${heldSession}?${new URLSearchParams({ cwd })}`
  assert.equal((await fetch(heldUrl, { method: "DELETE" })).status, 409)
  rmSync(holderFile)
  assert.equal((await fetch(heldUrl, { method: "DELETE" })).status, 200)
  console.log("PASS deleting a task another live Noa process holds is refused until it lets go")

  // Every Personal chat keeps its own per-session, per-provider model override without touching other chats or Coding's global default.
  const globalModel = () => JSON.parse(readFileSync(join(config, "settings.json"), "utf8")).model
  const appliedModel = async (chat: ReturnType<typeof connect>) => (await chat.request({ subtype: "get_settings" })).applied.model
  const chatA = connect(crypto.randomUUID(), undefined, personal.cwd)
  await chatA.initialize()
  await chatA.request({ subtype: "set_model", model: "claude-sonnet-5-5" })
  assert.equal(await appliedModel(chatA), "claude-sonnet-5-5")
  assert.equal(globalModel(), "claude-haiku-5-5")
  const chatABefore = personalRequests.length
  chatA.send({ type: "user", message: { role: "user", content: "GUI_PERSONAL_MODEL" }, parent_tool_use_id: null })
  await wait(() => chatA.results().length === 1, "the Personal chat runs on its chosen model")
  assert.deepEqual([...new Set(personalRequests.slice(chatABefore).map((body) => body.model))], ["claude-sonnet-5-5"])
  const chatASessionId = (chatA.events.find((e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "init") as any).message.session_id as string
  chatA.socket.close()

  const chatB = connect(crypto.randomUUID(), undefined, personal.cwd)
  await chatB.initialize()
  assert.equal(await appliedModel(chatB), "claude-haiku-5-5")
  chatB.socket.close()

  // Switching provider in a Personal chat brings back the model that chat last picked on that provider.
  const switching = connect(crypto.randomUUID(), chatASessionId, personal.cwd)
  await switching.initialize()
  assert.equal(await appliedModel(switching), "claude-sonnet-5-5")
  const saveProfile = async (name: string) => (await switching.request({ subtype: "provider_save", type: "kimi", name, baseUrl: `http://127.0.0.1:${provider.port}`, apiKey: "fixture", model: `${name}-default` })).providers.find((p: any) => p.name === name).id as string
  const profileA = await saveProfile("fixture-a")
  const profileB = await saveProfile("fixture-b")
  await switching.request({ subtype: "set_provider", providerId: profileA, personal: true })
  // Keep a second CLI pinned to B while the first CLI still uses A.
  const otherPersonal = connect(crypto.randomUUID(), undefined, personal.cwd)
  await otherPersonal.initialize()
  await otherPersonal.request({ subtype: "set_provider", providerId: profileB, personal: true })
  await switching.request({ subtype: "set_model", model: "fixture-a-picked" })
  otherPersonal.socket.close()
  await switching.request({ subtype: "set_provider", providerId: profileB, personal: true })
  assert.notEqual(await appliedModel(switching), "fixture-a-picked")
  await switching.request({ subtype: "set_provider", providerId: profileA, personal: true })
  assert.equal(await appliedModel(switching), "fixture-a-picked")
  switching.socket.close()
  const reopened = connect(crypto.randomUUID(), chatASessionId, personal.cwd)
  await reopened.initialize()
  assert.equal(await appliedModel(reopened), "fixture-a-picked")
  reopened.socket.close()
  console.log("PASS Personal chats keep per-session, per-provider model overrides without affecting other chats or Coding's global model")

  // Closing a chat must not cut off the memories its last turns are still saving.
  const rememberingChat = async (runtime: string) => {
    memoryFile = ""
    const chat = connect(runtime, undefined, personal.cwd)
    const { pid } = await chat.initialize()
    for (let turn = 1; turn <= 8 && !memoryFile; turn++) {
      chat.send({ type: "user", message: { role: "user", content: `GUI_REMEMBER I am a Go engineer who prefers short answers. Question number ${turn}?` }, parent_tool_use_id: null })
      await wait(() => chat.results().length === turn, `memory turn ${turn}`)
      await Bun.sleep(150)
    }
    await wait(() => !!memoryFile, "memory extraction starts")
    const sessionId = (chat.events.find((e) => e.kind === "agent" && e.message.type === "system" && e.message.subtype === "init") as any).message.session_id as string
    chat.socket.close()
    await wait(async () => !(await (await fetch(`${base}/api/runs`)).json() as any[]).some((run) => run.sessionId === sessionId), "the closed chat is released")
    return { pid, sessionId }
  }
  const { sessionId: rememberedId } = await rememberingChat(crypto.randomUUID())
  const reopenedEarly = connect(crypto.randomUUID(), rememberedId, personal.cwd)
  await reopenedEarly.initialize()
  assert.equal(existsSync(memoryFile), false, "the chat reopens while its memory is still being saved")
  await wait(() => existsSync(memoryFile), "a closed chat still saves its memory", 8000)
  reopenedEarly.send({ type: "user", message: { role: "user", content: "GUI_AFTER_REOPEN" }, parent_tool_use_id: null })
  await wait(() => reopenedEarly.results().length > 0 && reopenedEarly.events.some((e) => e.kind === "user" && e.content === "GUI_AFTER_REOPEN"), "the reopened chat answers")
  reopenedEarly.socket.close()
  console.log("PASS closing a chat lets its memory extraction finish, and reopening it meanwhile works")
  // Deleting a chat also stops a CLI of it that is still saving, even after the same window reopened it.
  rmSync(memoryFile)
  const sameRuntime = crypto.randomUUID()
  const deleted = await rememberingChat(sameRuntime)
  const reopenedSame = connect(sameRuntime, deleted.sessionId, personal.cwd)
  await reopenedSame.initialize()
  process.kill(deleted.pid, 0)
  assert.equal((await fetch(`${base}/api/sessions/${deleted.sessionId}?${new URLSearchParams({ cwd: personal.cwd })}`, { method: "DELETE" })).status, 200)
  assert.throws(() => process.kill(deleted.pid, 0))
  assert.equal(existsSync(memoryFile), false)
  console.log("PASS deleting a chat stops its closed CLI too")

  // More than 16 MB of replay is buffered at once; everything after the images must still arrive.
  const imageSession = crypto.randomUUID()
  const imageData = "A".repeat(1024 * 1024)
  let imageParent: string | null = null
  const imageEntries = Array.from({ length: 20 }, (_, index) => {
    const uuid = crypto.randomUUID()
    const entry = { type: "user", uuid, parentUuid: imageParent, sessionId: imageSession, cwd, timestamp: new Date(Date.now() + index).toISOString(), message: { role: "user", content: [{ type: "text", text: `Image ${index}` }, { type: "image", source: { type: "base64", media_type: "image/png", data: imageData } }] } }
    imageParent = uuid
    return JSON.stringify(entry)
  })
  const { projectDir } = await import("../server/sessions")
  const savedConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = config
  const imageProject = projectDir(cwd)
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir
  writeFileSync(join(imageProject, `${imageSession}.jsonl`), imageEntries.join("\n") + "\n")
  const imageChat = connect(crypto.randomUUID(), imageSession)
  await imageChat.initialize()
  imageChat.send({ type: "user", message: { role: "user", content: "GUI_AFTER_IMAGES" }, parent_tool_use_id: null })
  await wait(() => imageChat.results().length === 1, "the image chat answers")
  const imageViewer = connect(crypto.randomUUID(), imageSession)
  await wait(() => imageViewer.events.some((event) => event.kind === "history"), "image history replays")
  await wait(() => imageViewer.results().length === 1 && imageViewer.events.some((event) => event.kind === "user" && event.content === "GUI_AFTER_IMAGES"), "the turn after a large history replays", 5000)
  console.log("PASS a replay larger than 16 MB reaches the client complete")

} finally {
  for (const socket of sockets) socket.close()
  bridge.kill("SIGTERM")
  await bridge.exited
  provider.stop(true)
  rmSync(directory, { recursive: true, force: true })
}
