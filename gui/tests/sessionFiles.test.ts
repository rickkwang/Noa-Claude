import { afterAll, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, lstatSync, readFileSync, writeFileSync, chmodSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const root = realpathSync(mkdtempSync(join(tmpdir(), "noa-session-files-")))
const previous = process.env.CLAUDE_CONFIG_DIR
process.env.CLAUDE_CONFIG_DIR = join(root, "config")
const { appendTurnDiff, countUserTurns, listSessions, readTurnDiffs, renameSession, transcriptPath } = await import("../server/sessions")
const { writeFileAtomic } = await import("../server/safeWrite")
afterAll(() => {
  if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previous
  rmSync(root, { recursive: true, force: true })
})

const user = (uuid: string, text: string) => `${JSON.stringify({ type: "user", uuid, cwd: root, timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: text } })}\n`
function transcript(id: string, content: string) {
  const file = transcriptPath(root, id)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

test("records appended after a crash-truncated line stay readable", () => {
  const id = "11111111-1111-4111-8111-111111111111"
  const file = transcript(id, `${user("a", "hello")}{"type":"assistant","uu`)
  renameSession(root, id, "Renamed")
  expect(listSessions(root).find((session) => session.id === id)?.title).toBe("Renamed")
  writeFileSync(file.replace(".jsonl", ".turn-diffs.jsonl"), `{"index":1,"di`)
  appendTurnDiff(root, id, { index: 2, diff: { files: [] } as never })
  expect(readTurnDiffs(root, id).map((record) => record.index)).toEqual([2])
})

test("turn counts follow a transcript that was rewritten or cut instead of appended to", () => {
  const id = "22222222-2222-4222-8222-222222222222"
  const file = transcript(id, user("a", "one") + user("b", "two") + user("c", "three"))
  expect(countUserTurns(root, id)).toBe(3)
  writeFileSync(`${file}.next`, user("a", "one") + user("d", "x".repeat(900)))
  renameSync(`${file}.next`, file)
  expect(countUserTurns(root, id)).toBe(2)
  writeFileSync(file, user("e", "y".repeat(3000)))
  expect(countUserTurns(root, id)).toBe(1)
  appendFileSync(file, user("f", "again"))
  expect(countUserTurns(root, id)).toBe(2)
})

test("same-inode title rewrites followed by growth invalidate the summary cache", () => {
  const id = "33333333-3333-4333-8333-333333333333"
  const file = transcript(id, user("a", "before"))
  expect(listSessions(root).find((session) => session.id === id)?.title).toBe("before")
  writeFileSync(file, user("a", "after!"))
  appendFileSync(file, user("b", "next"))
  expect(listSessions(root).find((session) => session.id === id)?.title).toBe("after!")
})

test("same-inode user-record rewrites followed by growth invalidate turn counts", () => {
  const id = "44444444-4444-4444-8444-444444444444"
  const original = user("a", "one")
  const replacement = `${JSON.stringify({ type: "assistant", uuid: "a", cwd: root, timestamp: "2026-01-01T00:00:00.000Z", message: { role: "assistant", content: [] } })}\n`
  const paddedOriginal = `${original.trimEnd()}${" ".repeat(replacement.length - original.length)}\n`
  expect(Buffer.byteLength(paddedOriginal)).toBe(Buffer.byteLength(replacement))
  const file = transcript(id, paddedOriginal)
  expect(countUserTurns(root, id)).toBe(1)
  writeFileSync(file, replacement)
  appendFileSync(file, user("b", "two"))
  expect(countUserTurns(root, id)).toBe(1)
})

test("atomic writes keep symlinks and permissions", () => {
  const target = join(root, "target.json"), link = join(root, "link.json")
  writeFileSync(target, "old")
  chmodSync(target, 0o640)
  symlinkSync(target, link)
  writeFileAtomic(link, "new")
  expect(lstatSync(link).isSymbolicLink()).toBe(true)
  expect(readFileSync(target, "utf8")).toBe("new")
  expect(statSync(target).mode & 0o777).toBe(0o640)
})
