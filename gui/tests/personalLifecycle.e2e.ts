// Run in a separate process so the fake Mail source and CLI transport never reach other suites.
import assert from "node:assert/strict"
import { mock } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ScheduledRunEvent, sendToSession } from "../server/agents"

const root = mkdtempSync(join(tmpdir(), "noa-pa-lifecycle-"))
process.env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CODE_PRODUCT_DIR = root
const cwd = join(root, "personal")
mkdirSync(cwd)
const store = join(root, "gui-schedules.json")
const save = (...tasks: any[]) => writeFileSync(store, JSON.stringify({ tasks }))
const first = () => JSON.parse(readFileSync(store, "utf8")).tasks[0]
const calls: Parameters<typeof sendToSession>[0][] = []
const providers: any[] = []
let progress: number | undefined
const runHooks: any = {}
const mail = [{ id: "42", sender: "fixture", subject: "notice", date: "today" }]
mock.module("../server/personalMac", () => ({ checkInSnapshot: async () => "new", unreadInboxForTriggers: async () => mail }))
mock.module("../server/agents", () => ({
  scheduledProgressAt: () => progress,
  sessionMode: () => undefined, SPAWN_PERMISSION_MODES: new Set(), runHooks, listAgentRuns: () => [], interruptSession: () => false,
  registerSessionToolProvider: (provider: unknown) => providers.push(provider),
  sendToSession: async (target: Parameters<typeof sendToSession>[0]) => { calls.push(target) },
}))
const now = Date.now()
let clock = now
Date.now = () => clock
let tick!: () => void
const originalInterval = globalThis.setInterval
globalThis.setInterval = ((fn: () => void, ms: number) => {
  if (ms !== 30_000) return originalInterval(fn, ms)
  tick = fn
  return { unref() {} }
}) as typeof setInterval
const advance = async () => { clock += 125_000; tick(); await Bun.sleep(5) }
const base = { name: "fixture", cwd, enabled: true, createdAt: now - 86_400_000, prompt: "fixture", mode: "default" }
const held = () => ({ id: crypto.randomUUID(), sessionId: crypto.randomUUID(), state: "running", trigger: "manual", ownerPid: process.pid, startedAt: now })
const settle = (state: ScheduledRunEvent["state"]) => calls.at(-1)!.scheduledRun!({ state })
const failures: string[] = []
async function check(name: string, test: () => Promise<void>) {
  calls.length = 0
  try { await test(); console.log("PASS", name) } catch (e) { failures.push(name); console.error(name, e) }
}
try {
  const { briefingScheduleIds, initSchedule, listSchedules, scheduleAction } = await import("../server/schedule")
  const pa = await import("../server/personalAgent")
  const coding = await import("../server/personalCoding")
  initSchedule(root, () => true)
  globalThis.setInterval = originalInterval
  await check("busy check-in keeps change pending until success", async () => {
    const task = { ...base, id: "personal-proactive-check-in", frequency: { kind: "cron", cron: "* * * * *" }, checkInSnapshot: "old", runs: [{ ...held(), state: "succeeded", trigger: "schedule" }] }
    save(task, { ...task, enabled: false, id: "other", runs: [held(), held()] })
    await advance()
    assert.equal(calls.length, 0)
    assert.equal(first().checkInSnapshot, "old")
    save(first())
    await advance()
    assert.equal(calls.length, 1)
    settle("failed")
    assert.equal(first().checkInSnapshot, "old")
    await advance()
    settle("succeeded")
    assert.equal(first().checkInSnapshot, "new")
    await advance()
    assert.equal(first().runs[0].state, "skipped")
    assert.equal(calls.length, 2)
  })
  await check("overlapping manual run defers a one-time occurrence", async () => {
    const task = { ...base, id: "once", frequency: { kind: "once", at: new Date(now - 60_000).toISOString() }, runs: [held()] }
    save(task)
    await advance()
    assert.equal(calls.length, 0)
    const deferred = first()
    deferred.runs.at(-1).state = "succeeded"
    save(deferred)
    assert.ok(listSchedules()[0]!.nextRunAt)
    await advance()
    assert.equal(calls.length, 1)
    settle("succeeded")
    assert.equal(first().enabled, false)
  })
  await check("legacy skipped once recovers without changing a replacement schedule", async () => {
    save({ ...base, id: "legacy", frequency: { kind: "once", at: new Date(now - 60_000).toISOString() }, lastFiredAt: now,
      runs: [{ startedAt: now, state: "skipped", trigger: "schedule", error: "A previous run is still active." }] })
    await advance()
    assert.equal(calls.length, 1)
    const replacement = first()
    replacement.createdAt = clock + 1
    replacement.frequency.at = new Date(clock + 3_600_000).toISOString()
    delete replacement.lastFiredAt
    save(replacement)
    settle("succeeded")
    assert.equal(first().enabled, true)
    assert.ok(listSchedules()[0]!.nextRunAt)
  })
  await check("mail acknowledgement follows success and survives a failed attempt", async () => {
    save({ ...base, id: "mail", frequency: { kind: "mail", match: "" }, mailSeen: [] })
    await advance()
    assert.equal(calls.length, 1)
    assert.deepEqual(first().mailSeen, [])
    assert.equal(first().pendingMail[0].id, "42")
    assert.ok(!("pendingMail" in listSchedules()[0]!))
    const message = mail.pop()!
    await advance()
    assert.equal(calls.length, 1)
    settle("failed")
    await advance()
    assert.equal(calls.length, 2)
    settle("succeeded")
    assert.deepEqual(first().mailSeen, ["42"])
    assert.equal(first().pendingMail, undefined)
    mail.push(message)
    await advance()
    assert.equal(calls.length, 2)
  })
  await check("failed outbox write permits one successful retry", async () => {
    pa.initPersonalAgent()
    const session = crypto.randomUUID()
    save({ ...base, id: "report", frequency: { kind: "manual" }, runs: [{ ...held(), sessionId: session }] })
    const server = providers.map(p => p(cwd, session)).find(s => s?.server === "personal_agent")
    const send = () => server.mcp({ id: 1, method: "tools/call", params: { name: "send_to_user", arguments: { message: "retry fixture", needs_decision: false } } })
    const outbox = join(cwd, "outbox.json")
    rmSync(outbox, { force: true }); mkdirSync(outbox)
    assert.equal((await send()).result.isError, true)
    rmSync(outbox, { recursive: true })
    assert.ok(!(await send()).result.isError)
    assert.equal((await send()).result.isError, true)
    assert.equal(readFileSync(join(cwd, "updates.jsonl"), "utf8").split("retry fixture").length, 2)
  })
  await check("follow-up preserves callback and historical search excludes child output", async () => {
    const child = crypto.randomUUID(), parent = crypto.randomUUID()
    coding.trackDispatchedThread(child, { cwd, project: "fixture", originSessionId: parent, notifySession: true })
    coding.trackDispatchedThread(child, { cwd, project: "fixture" })
    assert.equal(coding.readDispatchedThreads().get(child)?.originSessionId, parent)
    assert.equal(coding.readDispatchedThreads().get(child)?.notifySession, true)
    const { projectDir, transcriptPath } = await import("../server/sessions")
    mkdirSync(projectDir(cwd), { recursive: true })
    writeFileSync(transcriptPath(cwd, parent), "")
    coding.initPersonalCoding(root)
    runHooks.settled({ sessionId: child, cwd, waitingKinds: [], failed: false })
    assert.equal(calls.at(-1)?.sessionId, parent)
    assert.equal(calls.at(-1)?.synthetic, true)
    const callback = coding.frameCodingResultMessage({ project: "fixture", title: "result", sessionId: child, failed: false, reply: "fixture child" })
    const file = join(root, "history.jsonl")
    writeFileSync(file, [callback, "fixture human"].map(content => JSON.stringify({ type: "user", message: { content } })).join("\n"))
    const hits = await pa.scanTranscriptForMatches(file, { sessionId: parent, title: "", query: "fixture" })
    assert.deepEqual(hits.map(hit => hit.snippet), ["fixture human"])
  })
  await check("stalled run alerts once, resumes and never times out an approval", async () => {
    const run = { ...held(), startedAt: clock, trigger: "schedule" }
    const waiting = { ...held(), state: "waiting" }
    save({ ...base, id: "slow", frequency: { kind: "manual" }, lastSessionId: run.sessionId, runs: [run, waiting] })
    clock += 31 * 60_000
    await advance()
    await advance()
    assert.match(first().lastError, /No progress/)
    assert.equal(first().runs[1].error, undefined)
    assert.equal(readFileSync(join(cwd, "updates.jsonl"), "utf8").split("No progress").length, 2)
    progress = clock
    await advance()
    assert.equal(first().lastError, undefined)
    assert.equal(first().runs[0].state, "running")
    assert.equal(calls.length, 0)
  })
  await check("interrupted once recovery respects disabled and rescheduled tasks", async () => {
    const deadRun = { ...held(), trigger: "schedule", ownerPid: 0, startedAt: clock - 10_000 }
    save(
      { ...base, id: "disabled-once", enabled: false, frequency: { kind: "once", at: new Date(clock - 60_000).toISOString() }, lastFiredAt: clock - 10_000, runs: [deadRun] },
      { ...base, id: "replaced-once", enabled: true, createdAt: clock, frequency: { kind: "once", at: new Date(clock + 3_600_000).toISOString() }, runs: [deadRun, { ...deadRun, id: crypto.randomUUID(), state: "failed" }] },
    )
    await advance()
    const tasks = JSON.parse(readFileSync(store, "utf8")).tasks
    assert.equal(tasks[0].enabled, false)
    assert.equal(tasks[0].runs[0].state, "interrupted")
    assert.equal(tasks[1].enabled, true)
    assert.equal(tasks[1].runs[0].state, "interrupted")
    assert.equal(calls.length, 0)
  })
  await check("invalid schedule data is diagnosed and preserved", async () => {
    const errors: string[] = []
    const original = console.error
    writeFileSync(store, "invalid")
    console.error = message => { errors.push(String(message)) }
    try {
      await advance()
      assert.equal(briefingScheduleIds().size, 0)
      assert.equal((await scheduleAction({ action: "run", id: "missing" })).status, 500)
      const session = crypto.randomUUID()
      const server = providers.map(p => p(cwd, session)).find(s => s?.server === "personal_agent")
      const res = await server.mcp({ id: 2, method: "tools/call", params: { name: "send_to_user", arguments: { message: "corrupt store fallback", needs_decision: false } } })
      assert.ok(!res.result.isError)
    } finally { console.error = original }
    assert.ok(errors.some(error => error.includes("scheduled runs")))
    assert.equal(readFileSync(store, "utf8"), "invalid")
    save()
  })
  assert.deepEqual(failures, [])
} finally {
  rmSync(root, { recursive: true, force: true })
}
