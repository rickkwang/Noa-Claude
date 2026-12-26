import { afterAll, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, lstatSync, readFileSync, writeFileSync, chmodSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const root = realpathSync(mkdtempSync(join(tmpdir(), "noa-session-files-")))
const previous = process.env.CLAUDE_CONFIG_DIR
const previousProduct = process.env.CLAUDE_CODE_PRODUCT_DIR
process.env.CLAUDE_CONFIG_DIR = join(root, "config")
// It wins over CLAUDE_CONFIG_DIR, so a run started from inside Noa would write these fixtures to the real user directory.
delete process.env.CLAUDE_CODE_PRODUCT_DIR
const { appendTurnDiff, countUserTurns, listSessions, loadHistory, readTurnDiffs, renameSession, transcriptPath } = await import("../server/sessions")
const { writeFileAtomic } = await import("../server/safeWrite")
afterAll(() => {
  if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previous
  if (previousProduct !== undefined) process.env.CLAUDE_CODE_PRODUCT_DIR = previousProduct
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

const reply = (uuid: string, text: string) => `${JSON.stringify({ type: "assistant", uuid, cwd: root, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text }] } })}\n`

test("a growing transcript keeps the same summary a fresh read gives", () => {
  const id = "55555555-5555-4555-8555-555555555555", fresh = "66666666-6666-4666-8666-666666666666"
  const line = (entry: object) => `${JSON.stringify(entry)}\n`
  const steps = [
    [user("u1", "one"), undefined],
    [reply("a1", "First answer."), "First answer."],
    [line({ type: "ai-title", aiTitle: "Title" }), "First answer."],
    [user("u2", "two"), undefined],
    [line({ type: "ai-title", aiTitle: "Later" }), undefined],
    [reply("a2", "Second answer."), "Second answer."],
    [reply("a3", "# Heading only"), undefined],
    [reply("a4", "Third answer."), "Third answer."],
    [line({ type: "system", uuid: "r1", rewindMetadata: {} }), undefined],
    [line({ type: "system", uuid: "r2", rewindUndoMetadata: { rewindUuids: ["r1"] } }), "Third answer."],
  ] as const
  const summary = (session: string) => listSessions(root).find((item) => item.id === session)?.summary
  const file = transcript(id, "")
  let content = ""
  for (const [added, expected] of steps) {
    content += added
    appendFileSync(file, added)
    rmSync(transcript(fresh, ""))
    listSessions(root)
    transcript(fresh, content)
    expect(summary(fresh)).toBe(expected)
    expect(summary(id)).toBe(expected)
  }
})

test("one unreadable transcript does not hide the other tasks", () => {
  const id = "77777777-7777-4777-8777-777777777777"
  const gone = transcriptPath(root, "88888888-8888-4888-8888-888888888888")
  const locked = transcript("99999999-9999-4999-8999-999999999999", user("b", "locked"))
  transcript(id, user("a", "still listed"))
  symlinkSync(join(root, "missing"), gone)
  chmodSync(locked, 0)
  try {
    expect(listSessions(root).some((session) => session.id === id)).toBe(true)
  } finally {
    rmSync(gone)
    rmSync(locked)
  }
})

test("a listed task stays while its files cannot be read, and leaves once deleted", () => {
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const listed = () => listSessions(root).find((session) => session.id === id)
  const file = transcript(id, user("a", "known"))
  const results = file.replace(".jsonl", ".turn-results.jsonl")
  writeFileSync(results, "")
  const known = listed()
  appendFileSync(file, user("b", "unseen"))
  chmodSync(file, 0)
  chmodSync(results, 0)
  try {
    // Root reads the file anyway, and then lists the new prompt.
    if (process.getuid?.() !== 0) expect(listed()).toEqual(known)
  } finally {
    chmodSync(file, 0o600)
  }
  expect(listed()?.lastPromptId).toBe("b")
  rmSync(file)
  rmSync(results)
  expect(listed()).toBeUndefined()
})

test("rewinding a failed turn clears its error until the rewind is undone", () => {
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
  const line = (entry: object) => `${JSON.stringify(entry)}\n`
  const state = () => {
    const { lastPromptId, lastReplyId, error } = listSessions(root).find((session) => session.id === id)!
    return { lastPromptId, lastReplyId, error }
  }
  const file = transcript(id, user("p1", "one") + reply("a1", "Fine.") + user("p2", "two"))
  writeFileSync(file.replace(".jsonl", ".turn-results.jsonl"), line({ index: 2, userMessageId: "p2", durationMs: 1, error: "boom" }))
  expect(state()).toEqual({ lastPromptId: "p2", lastReplyId: undefined, error: "boom" })
  appendFileSync(file, line({ type: "system", uuid: "r1", rewindMetadata: { removedUuids: ["p2"] } }))
  expect(state()).toEqual({ lastPromptId: "p1", lastReplyId: undefined, error: undefined })
  appendFileSync(file, line({ type: "system", uuid: "r2", rewindUndoMetadata: { rewindUuids: ["r1"] } }))
  expect(state()).toEqual({ lastPromptId: "p2", lastReplyId: undefined, error: "boom" })
})

test("loadHistory omits rewound first-turn messages immediately after rewind", async () => {
  const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
  const file = transcript(id, user("p1", "柯基犬") + `${JSON.stringify({ type: "assistant", uuid: "a1", parentUuid: "p1", cwd: root, timestamp: "2026-01-01T00:00:01.000Z", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "柯基回复" }] } })}\n`)
  appendFileSync(file, `${JSON.stringify({ type: "system", uuid: "r1", parentUuid: null, cwd: root, timestamp: "2026-01-01T00:00:02.000Z", rewindMetadata: { removedUuids: ["p1", "a1"] } })}\n`)
  const items = await loadHistory(root, id)
  expect(items).toEqual([expect.objectContaining({ kind: "rewind", filesRestored: false })])
})
