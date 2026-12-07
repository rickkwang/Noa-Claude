import { expect, test } from "bun:test"
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { listSessions, projectDir, renameSession } from "../server/sessions"
import { parseSessionInfoFromLite } from "../../src/utils/listSessionsImpl"
import { reloadSessionTarget, shouldReloadForSessionUpdate } from "../src/hooks/useSessionSync"

test("GUI and CLI agree on AI titles and externally updated manual titles", () => {
  const directory = mkdtempSync(join(tmpdir(), "noa-session-sync-"))
  const originalConfig = process.env.CLAUDE_CONFIG_DIR
  try {
    process.env.CLAUDE_CONFIG_DIR = join(directory, "config")
    const cwd = join(directory, "workspace")
    mkdirSync(cwd)
    mkdirSync(projectDir(cwd), { recursive: true })
    const id = crypto.randomUUID()
    const file = join(projectDir(cwd), `${id}.jsonl`)
    const transcript = [
      { type: "user", uuid: crypto.randomUUID(), cwd, timestamp: new Date().toISOString(), message: { content: "Original prompt" } },
      { type: "ai-title", sessionId: id, aiTitle: "CLI generated title" },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n"
    writeFileSync(file, transcript)
    const cli = parseSessionInfoFromLite(id, { head: transcript, tail: transcript, mtime: Date.now(), size: transcript.length })
    expect(cli?.summary).toBe("CLI generated title")
    expect(listSessions(cwd)[0]?.title).toBe(cli?.summary)
    renameSession(cwd, id, "Manual title")
    expect(listSessions(cwd)[0]?.title).toBe("Manual title")
    appendFileSync(file, JSON.stringify({ type: "ai-title", sessionId: id, aiTitle: "Later AI title" }) + "\n")
    expect(listSessions(cwd)[0]?.title).toBe("Manual title")
    appendFileSync(file, JSON.stringify({ type: "custom-title", sessionId: id, customTitle: "External rename" }) + "\n")
    expect(listSessions(cwd)[0]?.title).toBe("External rename")
    rmSync(file)
    expect(listSessions(cwd)).toEqual([])
  } finally {
    if (originalConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = originalConfig
    rmSync(directory, { recursive: true, force: true })
  }
})

test("reloadSessionTarget promotes active.id into resume so reloading a new chat never jumps to New Chat", () => {
  const freshChat = { cwd: "/personal", resume: undefined, runtimeId: "rt-1", key: 1 }
  expect(reloadSessionTarget(freshChat, { id: "sess-1", runtimeId: "rt-1" })).toEqual({
    cwd: "/personal",
    resume: "sess-1",
    runtimeId: "rt-1",
    key: 2,
  })

  // Stale poll from a previous runtime is ignored.
  expect(reloadSessionTarget(freshChat, { id: "sess-1", runtimeId: "rt-old" })).toBe(freshChat)

  // Unassigned session (no resume and no active id) is never reset.
  expect(reloadSessionTarget(freshChat, { id: undefined, runtimeId: "rt-1" })).toBe(freshChat)

  // Already-resumed session keeps its resume id and bumps key.
  const resumed = { cwd: "/personal", resume: "sess-2", runtimeId: "rt-2", key: 5 }
  expect(reloadSessionTarget(resumed, { id: "sess-2", runtimeId: "rt-2" })).toEqual({
    cwd: "/personal",
    resume: "sess-2",
    runtimeId: "rt-2",
    key: 6,
  })
})

test("shouldReloadForSessionUpdate ignores async ai-title writes and delayed post-turn flushes, while reloading genuine external edits", () => {
  const base = { updatedAt: 1000, title: "First prompt", summary: "Assistant reply", lastPromptId: "u-1" }

  // Immediate refreshTick poll before disk flush must not consume expectedUntil.
  expect(
    shouldReloadForSessionUpdate({
      previous: base,
      next: base,
      expectedUntil: 6000,
      now: 1100,
      locallyBusy: false,
    }),
  ).toEqual({ reload: false, clearExpected: false })

  // Delayed post-result flush landing within expectedUntil is consumed without reloading.
  expect(
    shouldReloadForSessionUpdate({
      previous: base,
      next: { ...base, updatedAt: 2500 },
      expectedUntil: 6000,
      now: 3000,
      locallyBusy: false,
    }),
  ).toEqual({ reload: false, clearExpected: true })

  // Async ai-title landing after expectedUntil expired only changes title, not summary or lastPromptId -> no reload.
  expect(
    shouldReloadForSessionUpdate({
      previous: base,
      next: { updatedAt: 9000, title: "Generated AI Title", summary: "Assistant reply", lastPromptId: "u-1" },
      expectedUntil: undefined,
      now: 9500,
      locallyBusy: false,
    }),
  ).toEqual({ reload: false, clearExpected: true })

  // New external prompt (lastPromptId changed) with unchanged summary still reloads even when title falls back to lastPrompt.
  expect(
    shouldReloadForSessionUpdate({
      previous: base,
      next: { updatedAt: 10000, title: "Second prompt", summary: "Assistant reply", lastPromptId: "u-2" },
      expectedUntil: undefined,
      now: 10500,
      locallyBusy: false,
    }),
  ).toEqual({ reload: true, clearExpected: true })

  // Genuine external edit (summary changed or same title with new turn) after idle -> reload.
  expect(
    shouldReloadForSessionUpdate({
      previous: base,
      next: { updatedAt: 12000, title: "First prompt", summary: "New reply from CLI" },
      expectedUntil: undefined,
      now: 12500,
      locallyBusy: false,
    }),
  ).toEqual({ reload: true, clearExpected: true })

  // Locally busy session never reloads.
  expect(
    shouldReloadForSessionUpdate({
      previous: base,
      next: { updatedAt: 12000, title: "First prompt", summary: "Streaming reply" },
      expectedUntil: undefined,
      now: 12500,
      locallyBusy: true,
    }),
  ).toEqual({ reload: false, clearExpected: true })
})
