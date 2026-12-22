// Runs the real bridge against a disposable config dir and checks /api/stats for each range.
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const gui = resolve(import.meta.dir, "..")
const config = mkdtempSync(join(tmpdir(), "noa-stats-e2e-"))
const project = join(config, "projects", "-tmp-stats-fixture")
mkdirSync(project, { recursive: true })

// Noon local time keeps each session inside one calendar day.
function daysAgo(days: number, minutes = 0): string {
  const date = new Date()
  date.setHours(12, minutes, 0, 0)
  date.setDate(date.getDate() - days)
  return date.toISOString()
}
function session(days: number, model: string, outputTokens: number, messages: number) {
  const id = crypto.randomUUID()
  const lines = Array.from({ length: messages }, (_, i) => JSON.stringify(i % 2
    ? { type: "assistant", uuid: crypto.randomUUID(), sessionId: id, timestamp: daysAgo(days, i), message: { id: `msg_${id}_${i}`, role: "assistant", model, content: [{ type: "text", text: "ok" }], usage: { input_tokens: 10, output_tokens: outputTokens } } }
    : { type: "user", uuid: crypto.randomUUID(), sessionId: id, timestamp: daysAgo(days, i), message: { role: "user", content: "hi" } }))
  const file = join(project, `${id}.jsonl`)
  writeFileSync(file, `${lines.join("\n")}\n`)
  return { id, file }
}
const current = session(0, "claude-opus-5-6", 100, 3)
const older = session(20, "claude-sonnet-5-5", 5000, 2)
session(60, "claude-sonnet-5-5", 5000, 2)

const port = 20000 + Math.floor(Math.random() * 20000)
const start = () => Bun.spawn(["bun", "run", "server/main.ts"], {
  cwd: gui,
  env: { ...process.env, NOA_GUI_INSECURE: "1", NOA_GUI_TOKEN: "", NOA_GUI_PORT: String(port), CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config },
  stdout: "ignore",
  stderr: "pipe",
})
let bridge = start()
const base = `http://127.0.0.1:${port}`
const stats = async (range: string) => {
  const response = await fetch(`${base}/api/stats?range=${range}`)
  assert.equal(response.status, 200, `range ${range}`)
  return await response.json() as Record<string, unknown>
}

async function ready() {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/api/runs`).then(r => r.ok, () => false)) break
    if (i > 100) throw new Error(`bridge did not start: ${await new Response(bridge.stderr).text()}`)
    await Bun.sleep(100)
  }
}

try {
  await ready()
  const week = await stats("7d")
  assert.equal(week.range, "7d")
  assert.equal(week.totalSessions, "1")
  assert.equal(week.favoriteModel, "Opus 5.6")
  assert.equal(week.activeDays, 1)
  assert.equal((week.days as unknown[]).length, 1)
  // The title summary stays all-time whatever the range.
  assert.equal(week.allTimeMessages, "7")
  assert.equal(week.currentStreak, 1)
  console.log("PASS 7d range counts only this week but keeps the all-time summary")

  const month = await stats("30d")
  assert.equal(month.totalSessions, "2")
  assert.equal(month.favoriteModel, "Sonnet 5.5")
  assert.equal(month.allTimeMessages, "7")
  console.log("PASS 30d range picks the model with the most tokens")

  const all = await stats("all")
  assert.equal(all.totalSessions, "3")
  assert.equal(all.activeDays, 3)
  assert.equal(all.longestStreak, 1)
  console.log("PASS all-time range covers every session")

  // A changed, a copied and a deleted transcript show up at once, although unchanged ones are not read again.
  appendFileSync(current.file, `${JSON.stringify({ type: "assistant", uuid: crypto.randomUUID(), sessionId: current.id, timestamp: daysAgo(0, 5), message: { id: "msg_added", role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 10, output_tokens: 700 } } })}\n`)
  const grown = await stats("7d")
  assert.equal(grown.totalMessages, "4")
  assert.equal((grown.usage as { output: number }).output, 800)
  // A fork replays the same responses: one more session, no more tokens.
  const fork = join(project, `${crypto.randomUUID()}.jsonl`)
  writeFileSync(fork, readFileSync(current.file))
  const forked = await stats("7d")
  assert.equal(forked.totalSessions, "2")
  assert.equal((forked.usage as { output: number }).output, 800)
  rmSync(fork)
  rmSync(older.file)
  assert.equal((await stats("30d")).totalSessions, "1")
  console.log("PASS changed, forked and deleted transcripts are counted on the next request")

  // A new process starts from the saved digests, and must notice what changed since they were written.
  assert.ok(!readFileSync(join(config, "stats-digests.json"), "utf8").includes('"hi"'))
  bridge.kill()
  await bridge.exited
  bridge = start()
  await ready()
  assert.deepEqual((await stats("7d")).usage, grown.usage)
  console.log("PASS a restarted bridge reports the same usage")

  assert.equal((await stats("bogus")).range, "all")
  assert.equal((await fetch(`${base}/api/stats`, { method: "POST" })).status, 405)
  console.log("PASS unknown ranges fall back to all-time and writes are refused")
} finally {
  bridge.kill()
  await bridge.exited
  rmSync(config, { recursive: true, force: true })
}
