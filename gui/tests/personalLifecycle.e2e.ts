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
const callBodies: string[] = []
const providers: any[] = []
let progress: number | undefined
let liveWaiting: string[] = []
const runHooks: any = {}
const mail = [{ id: "42", sender: "fixture", subject: "notice", date: "today" }]
mock.module("../server/personalMac", () => ({ checkInSnapshot: async () => "new", unreadInboxForTriggers: async () => mail }))
mock.module("../server/agents", () => ({
  scheduledProgressAt: () => progress,
  sessionMode: () => undefined, SPAWN_PERMISSION_MODES: new Set(), runHooks, listAgentRuns: () => liveWaiting.map(sessionId => ({ sessionId, waiting: true })), interruptSession: () => false,
  registerSessionToolProvider: (provider: unknown) => providers.push(provider),
  sendToSession: async (target: Parameters<typeof sendToSession>[0], content: string) => { calls.push(target); callBodies.push(content) },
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
  callBodies.length = 0
  try { await test(); console.log("PASS", name) } catch (e) { failures.push(name); console.error(name, e) }
}
try {
  const { briefingScheduleIds, initSchedule, listSchedules, markPersonalSchedulesSeen, markScheduleSeen, scheduleAction } = await import("../server/schedule")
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
  await check("Briefing choices survive restart with one stable user-message ID", async () => {
    const personal = await import("../server/personal")
    const { projectDir, transcriptPath } = await import("../server/sessions")
    const sessionId = crypto.randomUUID()
    mkdirSync(projectDir(cwd), { recursive: true })
    const transcript = transcriptPath(cwd, sessionId)
    writeFileSync(transcript, "")
    await pa.queuePersonalUpdate({ sessionId, title: "choice fixture", message: "Which one?", choices: ["first", "second"], immediate: true })
    const entry = personal.listPersonalUpdates().find(update => update.sessionId === sessionId)!
    const personalModule = new URL("../server/personal.ts", import.meta.url).href
    const child = Bun.spawnSync([process.execPath, "-e", `
      import { personalDir, savePersonalBriefingAnswer } from ${JSON.stringify(personalModule)}
      if (personalDir() !== ${JSON.stringify(cwd)}) process.exit(2)
      if (!savePersonalBriefingAnswer(${JSON.stringify({ id: entry.id, sessionId })}, "first")) process.exit(1)
      // Exit between persisting the choice and dispatching it.
    `], { env: { ...process.env, CLAUDE_CONFIG_DIR: root, CLAUDE_CODE_PRODUCT_DIR: root }, stdout: "pipe", stderr: "pipe" })
    assert.equal(child.exitCode, 0, child.stderr.toString())
    assert.equal(personal.personalBriefingAnswers()[entry.id], "first")
    assert.equal(personal.savePersonalBriefingAnswer(entry, "first"), true, "same-choice retry is idempotent")
    assert.equal(personal.savePersonalBriefingAnswer(entry, "second"), false, "a different choice does not overwrite the first")
    const dispatched: string[] = []
    await personal.dispatchPendingPersonalBriefingChoices(async receipt => { dispatched.push(receipt.messageId) })
    assert.equal(dispatched.length, 1)
    await personal.dispatchPendingPersonalBriefingChoices(async receipt => {
      dispatched.push(receipt.messageId)
      writeFileSync(transcript, JSON.stringify({ type: "user", uuid: receipt.messageId, message: { content: receipt.choice } }) + "\n")
    })
    assert.deepEqual(dispatched, [dispatched[0], dispatched[0]], "retry uses the same CLI deduplication ID")
    await personal.dispatchPendingPersonalBriefingChoices(async () => assert.fail("a persisted user message must not be resent"))

    await pa.queuePersonalUpdate({ sessionId, title: "second choice", message: "Another choice?", choices: ["yes", "no"], immediate: true })
    const next = personal.listPersonalUpdates().at(-1)!
    assert.equal(personal.savePersonalBriefingAnswer(next, "yes"), true)
    await personal.dispatchPendingPersonalBriefingChoices(async () => { throw new Error("This task is open in another Noa process.") })
    const claimedAfterFailure = Bun.spawnSync([process.execPath, "-e", `
      import { dispatchPendingPersonalBriefingChoices } from ${JSON.stringify(personalModule)}
      let seen = 0
      await dispatchPendingPersonalBriefingChoices(async () => { seen++ })
      process.exit(seen === 1 ? 0 : 1)
    `], { env: { ...process.env, CLAUDE_CONFIG_DIR: root, CLAUDE_CODE_PRODUCT_DIR: root }, stdout: "pipe", stderr: "pipe" })
    assert.equal(claimedAfterFailure.exitCode, 0, "failed send releases ownerPid so another process can deliver the choice")
    await personal.dispatchPendingPersonalBriefingChoices(async receipt => personal.settlePersonalBriefingChoice(receipt.messageId, "cancelled"))
    assert.equal(personal.personalBriefingAnswers()[next.id], undefined, "cancelled choice does not show as answered")
    await personal.dispatchPendingPersonalBriefingChoices(async () => assert.fail("a cancelled queued choice must not be resent"))
    assert.equal(personal.savePersonalBriefingAnswer(next, "no"), true, "a cancelled choice can be re-answered")
    assert.equal(personal.personalBriefingAnswers()[next.id], "no")
    await personal.dispatchPendingPersonalBriefingChoices(async receipt => personal.settlePersonalBriefingChoice(receipt.messageId, "done"))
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
  await check("cancelling a one-time run consumes and disables the task", async () => {
    const task = { ...base, id: "cancel-once", frequency: { kind: "once", at: new Date(now - 60_000).toISOString() }, runs: [] }
    save(task)
    await advance()
    assert.equal(calls.length, 1)
    settle("cancelled")
    assert.equal(first().enabled, false)
    assert.equal(listSchedules()[0]!.nextRunAt, undefined)
    await advance()
    assert.equal(calls.length, 1)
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
  await check("Briefings times are local, and send_to_user states its limit", async () => {
    const zone = process.env.TZ
    process.env.TZ = "Asia/Shanghai"
    try {
      const digest = pa.formatRecentBriefings([{ id: "a", sessionId: "s", title: "T", message: "M", at: Date.UTC(2026, 0, 1, 20, 5) }])
      assert.match(digest, /\[2026-01-02 04:05\]/)
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone }
    pa.initPersonalAgent()
    const server = providers.map(p => p(cwd, crypto.randomUUID())).find(s => s?.server === "personal_agent")
    const { tools } = (await server.mcp({ id: 1, method: "tools/list" })).result
    const send = tools.find((tool: { name: string }) => tool.name === "send_to_user")
    assert.match(send.description, /at most 2000 characters/)
    assert.equal(send.inputSchema.properties.message.maxLength, 2000)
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
    const recovered = await send()
    assert.ok(!recovered.result.isError)
    assert.equal(recovered.result.content[0].text, "Saved to Briefings.")
    assert.equal((await send()).result.isError, true)
    assert.equal(readFileSync(join(cwd, "updates.jsonl"), "utf8").split("retry fixture").length, 2)
  })
  await check("accepted Briefing stays queued until storage recovers, then is saved once", async () => {
    save({ ...base, id: "queued", frequency: { kind: "manual" } })
    const started = await scheduleAction({ action: "run", id: "queued" })
    assert.equal(started.status, 200)
    const { sessionId: session } = started.body as { sessionId: string }
    const server = providers.map(p => p(cwd, session)).find(s => s?.server === "personal_agent")
    const send = () => server.mcp({ id: 3, method: "tools/call", params: { name: "send_to_user", arguments: { message: "durable queue fixture", needs_decision: false } } })
    const feed = join(cwd, "updates.jsonl")
    const backup = readFileSync(feed, "utf8")
    rmSync(feed); mkdirSync(feed)
    try {
      const res = await send()
      assert.ok(!res.result.isError)
      assert.match(res.result.content[0].text, /^Queued for Briefings/)
      assert.equal((await send()).result.isError, true)
      settle("succeeded")
      assert.equal(first().runs[0].outcome, "queued")
    } finally {
      rmSync(feed, { recursive: true })
      writeFileSync(feed, backup)
    }
    await advance()
    await advance()
    assert.equal(first().runs[0].outcome, "notified")
    assert.equal(first().unreadRuns, 0, "manual runs do not count as unread")
    assert.equal((await send()).result.isError, true)
    assert.equal(readFileSync(feed, "utf8").split("durable queue fixture").length, 2)
  })
  await check("only persisted notices count toward auto-pause, once per automatic run", async () => {
    const feed = join(cwd, "updates.jsonl")
    const backup = readFileSync(feed, "utf8")
    rmSync(feed); mkdirSync(feed)
    save({ ...base, id: "automatic", unreadRuns: 0, frequency: { kind: "cron", cron: "* * * * *" } })
    try {
      for (let i = 0; i < 4; i++) {
        await advance()
        assert.equal(calls.length, i + 1, "an invisible notice cannot pause the next run")
        const session = calls.at(-1)!.sessionId!
        if (i === 0) {
          settle("failed")
          await Bun.sleep(5)
        } else {
          const server = providers.map(p => p(cwd, session)).find(s => s?.server === "personal_agent")
          const result = await server.mcp({ id: 5, method: "tools/call", params: { name: "send_to_user", arguments: { message: `unread fixture ${i}`, needs_decision: false } } })
          assert.match(result.result.content[0].text, /^Queued for Briefings/)
          settle("succeeded")
          assert.equal(first().runs[0].outcome, "queued")
        }
        assert.equal(first().unreadRuns, 0)
      }
    } finally {
      rmSync(feed, { recursive: true })
      writeFileSync(feed, backup)
    }
    // Another notice for the same run is not a second unread run.
    await pa.queuePersonalUpdate({ sessionId: calls.at(-1)!.sessionId!, scheduleId: "automatic", title: "fixture", message: "second notice in the same run" })
    await advance()
    assert.equal(first().unreadRuns, 4)
    assert.equal(first().autoPaused, true)
    assert.equal(calls.length, 4)
    await advance()
    assert.equal(first().unreadRuns, 4)
    const [view] = listSchedules()
    assert.ok(!("countedUnread" in view!.runs![0]!))
    markPersonalSchedulesSeen()
    await advance()
    assert.equal(first().unreadRuns, 0, "already-counted notices cannot become unread again")
  })
  await check("opening a schedule chat acknowledges only notices already delivered", async () => {
    const sessionId = crypto.randomUUID()
    save({ ...base, id: "opens", frequency: { kind: "manual" }, unreadRuns: 0, lastSessionId: sessionId,
      runs: [{ ...held(), sessionId, state: "succeeded", trigger: "schedule" }] })
    await pa.queuePersonalUpdate({ sessionId, scheduleId: "opens", title: "fixture", message: "first notice" })
    markScheduleSeen(sessionId)
    await advance()
    assert.equal(first().unreadRuns, 0, "open before reconciliation is still acknowledged")
    assert.ok(!("seenBriefingIds" in listSchedules()[0]!.runs![0]!))
    await pa.queuePersonalUpdate({ sessionId, scheduleId: "opens", title: "fixture", message: "new notice after open" })
    await advance()
    assert.equal(first().unreadRuns, 1, "a newly delivered notice after opening is still counted")
  })
  await check("resolved approval cards and missing choice sources never count", async () => {
    const waiting = crypto.randomUUID(), choice = crypto.randomUUID()
    save({ ...base, id: "resolved", frequency: { kind: "manual" }, unreadRuns: 0,
      runs: [waiting, choice].map(sessionId => ({ ...held(), sessionId, state: "succeeded", trigger: "schedule" })) })
    await pa.queuePersonalUpdate({ sessionId: waiting, scheduleId: "resolved", title: "fixture", waiting: true, message: "already resolved approval" })
    await pa.queuePersonalUpdate({ sessionId: choice, scheduleId: "resolved", title: "fixture", choices: ["first", "second"], message: "deleted source" })
    await advance()
    assert.equal(first().unreadRuns, 0, "history-only notices are not new work for the user")

    const active = crypto.randomUUID()
    const current = first()
    current.runs.push({ ...held(), sessionId: active, state: "waiting", trigger: "schedule" })
    save(current)
    liveWaiting = [active]
    try {
      await pa.queuePersonalUpdate({ sessionId: active, scheduleId: "resolved", title: "fixture", waiting: true, message: "live approval" })
      await advance()
      assert.equal(first().unreadRuns, 1, "a live approval still counts")
    } finally {
      liveWaiting = []
    }
  })
  await check("a second process can hold the outbox while the bridge handles other work", async () => {
    const outbox = join(cwd, "outbox.json")
    const lockModule = new URL("../../src/utils/settings/settingsLock.ts", import.meta.url).href
    const child = Bun.spawn([process.execPath, "-e", `
      import { acquireSettingsLock } from ${JSON.stringify(lockModule)}
      Date.now = () => ${clock}
      const release = acquireSettingsLock(${JSON.stringify(outbox)})
      console.log("ready")
      await Bun.sleep(800)
      release()
    `], { stdout: "pipe", stderr: "inherit" })
    try {
      const reader = child.stdout.getReader()
      const ready = await reader.read()
      assert.match(new TextDecoder().decode(ready.value), /ready/)
      reader.releaseLock()
      const sessionId = crypto.randomUUID()
      let completed = false
      const sending = pa.queuePersonalUpdate({ sessionId, title: "fixture", message: "contended fixture", immediate: true })
        .then(receipt => { completed = true; return receipt })
      await Bun.sleep(20)
      assert.equal(completed, false, "send is still waiting but the bridge timer runs")
      assert.ok(listSchedules().length > 0, "schedule listing remains responsive")
      assert.equal(pa.scheduledBriefingReceipt(sessionId), undefined)
      assert.equal(await sending, "saved")
      assert.equal(await child.exited, 0)
      assert.equal(readFileSync(join(cwd, "updates.jsonl"), "utf8").split("contended fixture").length, 2)
    } finally {
      if (child.exitCode === null) child.kill()
      await child.exited
    }
  })
  await check("quiet hours hold scheduled Briefings without blocking immediate ones", async () => {
    const personal = await import("../server/personal")
    const local = new Date()
    const minute = local.getHours() * 60 + local.getMinutes()
    const start = personal.formatClockMinutes((minute + 1435) % 1440)
    const end = personal.formatClockMinutes((minute + 115) % 1440)
    assert.equal(personal.setPersonalQuietHours({ enabled: true, start, end }).status, 200)
    try {
      save({ ...base, id: "quiet-hours", frequency: { kind: "manual" } })
      const started = await scheduleAction({ action: "run", id: "quiet-hours" })
      const session = (started.body as { sessionId: string }).sessionId
      const server = providers.map(p => p(cwd, session)).find(s => s?.server === "personal_agent")
      const res = await server.mcp({ id: 4, method: "tools/call", params: { name: "send_to_user", arguments: { message: "held", needs_decision: false } } })
      assert.match(res.result.content[0].text, /Quiet hours are active/)
      settle("succeeded")
      assert.equal(first().runs[0].outcome, "queued")
      assert.equal(await pa.queuePersonalUpdate({ sessionId: crypto.randomUUID(), title: "fixture", message: "immediate", immediate: true }), "saved")
      assert.ok(!personal.listPersonalUpdates().some(update => update.sessionId === session))
      personal.markPersonalUpdatesSeen(clock)
      assert.equal(first().unreadRuns, 0)
    } finally {
      personal.setPersonalQuietHours({ enabled: false })
    }
    clock += 1_000
    await pa.flushPersonalUpdates()
    await advance()
    assert.equal(first().runs[0].outcome, "notified")
    const saved = personal.listPersonalUpdates().find(update => update.sessionId === first().lastSessionId)
    assert.ok(saved && saved.at > personal.personalBriefingView().lastSeenAt, "quiet-hour delivery appears as new")
  })
  await check("recover a persisted queued receipt and keep genuine quiet distinct", async () => {
    save({ ...base, id: "persisted", frequency: { kind: "manual" } })
    const started = await scheduleAction({ action: "run", id: "persisted" })
    assert.equal(started.status, 200)
    const { sessionId: session } = started.body as { sessionId: string }
    const receipt = { id: crypto.randomUUID(), sessionId: session, scheduleId: "persisted", title: "fixture", message: "restart fixture", at: clock, result: "reported" }
    writeFileSync(join(cwd, "outbox.json"), JSON.stringify({ updates: [receipt] }))
    settle("succeeded")
    assert.equal(first().runs[0].outcome, "queued")
    await pa.flushPersonalUpdates()
    // Simulate the bridge stopping after feed append but before outbox acknowledgement.
    writeFileSync(join(cwd, "outbox.json"), JSON.stringify({ updates: [receipt] }))
    await advance()
    assert.equal(first().runs[0].outcome, "notified")
    assert.equal(readFileSync(join(cwd, "updates.jsonl"), "utf8").split("restart fixture").length, 2)

    const next = await scheduleAction({ action: "run", id: "persisted" })
    const { sessionId: quiet } = next.body as { sessionId: string }
    const { projectDir, transcriptPath } = await import("../server/sessions")
    mkdirSync(projectDir(cwd), { recursive: true })
    writeFileSync(transcriptPath(cwd, quiet), JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Quiet: no relevant change." }] } }) + "\n")
    settle("succeeded")
    assert.equal(first().runs[0].outcome, "quiet")
    assert.equal(first().runs[0].note, "no relevant change.")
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
    await Bun.sleep(0)
    assert.equal(coding.readDispatchedThreads().has(child), false)
    coding.retryDispatchedCallbacks()
    assert.equal(calls.length, 1)
    assert.equal(calls.at(-1)?.sessionId, parent)
    assert.equal(calls.at(-1)?.synthetic, true)
    const callback = coding.frameCodingResultMessage({ project: "fixture", title: "result", sessionId: child, failed: false, reply: "fixture child" })
    const file = join(root, "history.jsonl")
    writeFileSync(file, [callback, "fixture human"].map(content => JSON.stringify({ type: "user", message: { content } })).join("\n"))
    const hits = await pa.scanTranscriptForMatches(file, { sessionId: parent, title: "", query: "fixture" })
    assert.deepEqual(hits.map(hit => hit.snippet), ["fixture human"])

    // Deferred retry preserves failed status even without a turn-results error file.
    const failedChild = crypto.randomUUID(), missingParent = crypto.randomUUID()
    coding.trackDispatchedThread(failedChild, { cwd, project: "fixture", originSessionId: missingParent, notifySession: true })
    runHooks.settled({ sessionId: failedChild, cwd, waitingKinds: [], failed: true })
    assert.equal(coding.readDispatchedThreads().get(failedChild)?.completionPending, true)
    assert.equal(coding.readDispatchedThreads().get(failedChild)?.completionFailed, true)
    writeFileSync(transcriptPath(cwd, missingParent), "")
    coding.retryDispatchedCallbacks()
    await Bun.sleep(0)
    assert.equal(coding.readDispatchedThreads().has(failedChild), false)
    assert.match(callBodies.at(-1) ?? "", /status="failed"/)

    // A follow-up tracked while an earlier callback is in flight is not wiped when that callback resolves.
    const raceChild = crypto.randomUUID()
    coding.trackDispatchedThread(raceChild, { cwd, project: "fixture", originSessionId: parent, notifySession: true })
    runHooks.settled({ sessionId: raceChild, cwd, waitingKinds: [], failed: false })
    clock += 1
    coding.trackDispatchedThread(raceChild, { cwd, project: "fixture" })
    await Bun.sleep(0)
    const afterRace = coding.readDispatchedThreads().get(raceChild)
    assert.ok(afterRace)
    assert.equal(afterRace.completionPending, undefined)
    coding.untrackDispatchedThread(raceChild)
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
