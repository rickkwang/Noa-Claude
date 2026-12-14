import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkInSnapshot, unreadInboxForTriggers } from "../server/personalMac"
import { readMacConnectors, writeMacConnectors } from "../server/personalConnectors"
import { initSchedule, listSchedules } from "../server/schedule"

const root = mkdtempSync(join(tmpdir(), "noa-background-permissions-"))
const cwd = join(root, "personal")
const store = join(root, "gui-schedules.json")
mkdirSync(cwd)
process.env.CLAUDE_CONFIG_DIR = root

const platform = Object.getOwnPropertyDescriptor(process, "platform")!
const spawn = Bun.spawn
const setIntervalOriginal = globalThis.setInterval
const nowOriginal = Date.now
let tick: (() => void) | undefined
let now = Date.now()
let reads = 0
let mailId = "41"
let revokeWhileReading = false

function setMailAccess(read: "off" | "ask" | "allow") {
  const config = readMacConnectors()
  config.calendar.read = "off"
  config.reminders.read = "off"
  config.messages.read = "off"
  config.mail.read = read
  writeMacConnectors(config)
}

function savedTask() {
  return JSON.parse(readFileSync(store, "utf8")).tasks[0]
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return
    await Bun.sleep(10)
  }
  assert.fail("The scheduler did not persist the expected mailbox baseline")
}

try {
  // Exercise the real Apple Mail command boundary without launching or reaching any local application.
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" })
  Bun.spawn = ((command: string[]) => {
    assert.equal(command[0], "osascript", "Only the fake Mail subprocess may run")
    const isStatus = command[2] === 'return application "Mail" is running'
    if (!isStatus) reads++
    const data = isStatus ? "true" : [mailId, "Synthetic test mail", "fixture@example.invalid", "Today", "false"].join("\x1f") + "\x1e"
    return {
      stdout: new Blob([data]).stream(),
      stderr: new Blob([]).stream(),
      exited: Promise.resolve().then(() => {
        if (!isStatus && revokeWhileReading) setMailAccess("ask")
        return 0
      }),
    }
  }) as typeof Bun.spawn

  setMailAccess("off")
  const withoutMail = await checkInSnapshot()
  setMailAccess("ask")
  assert.equal(await unreadInboxForTriggers(), undefined, "Ask is not an unattended permission")
  assert.equal(await checkInSnapshot(), withoutMail, "A check-in does not inspect unapproved mail")
  assert.equal(reads, 0)
  console.log("PASS neither background path reads off/ask mail")

  writeFileSync(store, JSON.stringify({ tasks: [{
    id: "mail-fixture", name: "Mail fixture", cwd, prompt: "Check fixture mail",
    frequency: { kind: "mail", match: "" }, mode: "default", enabled: true, createdAt: now,
  }] }))
  Date.now = () => now
  globalThis.setInterval = ((callback: () => void) => {
    tick = callback
    return { unref() {} }
  }) as typeof setInterval
  initSchedule(root, (folder) => folder === cwd)
  globalThis.setInterval = setIntervalOriginal
  await Bun.sleep(20)
  assert.equal(listSchedules()[0]?.mailWatchBlocked, true, "The Scheduled view exposes the missing permission")
  assert.equal(savedTask().mailSeen, undefined, "A blocked poll cannot establish a seen-mail baseline")
  assert.equal(reads, 0)

  setMailAccess("allow")
  assert.equal(listSchedules()[0]?.mailWatchBlocked, undefined, "Granting access clears the blocker without editing the task")
  now += 120_001
  assert.ok(tick)
  tick()
  await waitFor(() => savedTask().mailSeen?.includes("41"))
  assert.equal(reads, 1, "The live scheduler can read allowed mail")
  const before = await checkInSnapshot()
  mailId = "42"
  assert.notEqual(await checkInSnapshot(), before, "Allowed mail changes still wake the check-in")
  assert.equal(reads, 3)
  console.log("PASS an allowed mailbox still feeds both background paths")

  revokeWhileReading = true
  assert.equal(await unreadInboxForTriggers(), undefined, "A response arriving after revocation is discarded")
  revokeWhileReading = false
  now += 120_001
  tick()
  await Bun.sleep(20)
  assert.equal(reads, 4, "Revocation prevents the next scheduled read")
  assert.deepEqual(savedTask().mailSeen, ["41"])
  assert.equal(listSchedules()[0]?.mailWatchBlocked, true)
  console.log("PASS revocation blocks polling and restores the visible status")
} finally {
  Object.defineProperty(process, "platform", platform)
  Bun.spawn = spawn
  Date.now = nowOriginal
  globalThis.setInterval = setIntervalOriginal
  rmSync(root, { recursive: true, force: true })
}
