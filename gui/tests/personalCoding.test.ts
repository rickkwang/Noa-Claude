import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, mkdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addProject } from "../server/projects"
import { frameDispatchedMessage, initPersonalCoding, listCodingProjects, readDispatchedThreads, resolveCodingProject, retryDispatchedCallbacks, trackDispatchedThread, untrackDispatchedThread } from "../server/personalCoding"
import { runHooks } from "../server/agents"

describe("personalCoding", () => {
  let prevConfigDir: string | undefined
  let tempRoot: string
  let repoA: string
  let repoB: string
  let repoDup: string

  beforeEach(() => {
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    tempRoot = mkdtempSync(join(tmpdir(), "noa-personal-coding-"))
    process.env.CLAUDE_CONFIG_DIR = join(tempRoot, "config")
    repoA = join(tempRoot, "alpha")
    repoB = join(tempRoot, "beta")
    repoDup = join(tempRoot, "nested", "alpha")
    mkdirSync(repoA, { recursive: true })
    mkdirSync(repoB, { recursive: true })
    mkdirSync(repoDup, { recursive: true })
  })

  afterEach(() => {
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    rmSync(tempRoot, { recursive: true, force: true })
  })

  test("listCodingProjects excludes Personal workspace and resolves by name or path", () => {
    expect(addProject(repoA, repoB)).toBeNull()
    const projects = listCodingProjects(repoA)
    expect(projects.every((p) => p.kind !== "personal")).toBe(true)
    expect(projects.map((p) => p.name)).toEqual(["alpha", "beta"])

    expect(resolveCodingProject(repoA, "ALPHA").path).toBe(repoA)
    expect(resolveCodingProject(repoA, repoB).name).toBe("beta")
    expect(() => resolveCodingProject(repoA, "nonexistent")).toThrow(/not found/i)
  })

  test("resolveCodingProject rejects ambiguous names and accepts full path", () => {
    expect(addProject(repoA, repoDup)).toBeNull()
    expect(() => resolveCodingProject(repoA, "alpha")).toThrow(/multiple projects match/i)
    expect(resolveCodingProject(repoA, repoDup).path).toBe(repoDup)
  })

  test("frameDispatchedMessage wraps message with matching nonce tags", () => {
    const framed = frameDispatchedMessage("sess-123", "Check failing tests")
    expect(framed).toContain('from-session="sess-123"')
    expect(framed).toContain('untrusted="true"')
    expect(framed).toContain("Check failing tests")
    const openMatch = framed.match(/<dispatch-context nonce="([a-f0-9]+)"/)
    expect(openMatch).not.toBeNull()
    expect(framed).toContain(`</dispatch-context nonce="${openMatch![1]}">`)
  })

  test("dispatchedThreads persist with 0o600, prune expired entries, and do not touch ~/.noa/personal when empty", () => {
    const personalPath = join(process.env.CLAUDE_CONFIG_DIR!, "personal")
    expect(readDispatchedThreads().size).toBe(0)
    expect(existsSync(personalPath)).toBe(false)

    const now = 1_700_000_000_000
    trackDispatchedThread("sess-old", { project: "alpha", cwd: repoA }, now - 8 * 86_400_000)
    trackDispatchedThread("sess-live", { project: "beta", cwd: repoB }, now)

    const storeFile = join(personalPath, "dispatched-coding.json")
    expect(statSync(storeFile).mode & 0o777).toBe(0o600)

    const reloaded = readDispatchedThreads(now)
    expect(reloaded.has("sess-old")).toBe(false)
    expect(reloaded.get("sess-live")).toMatchObject({ project: "beta", cwd: repoB, dispatchedAt: now })

    untrackDispatchedThread("sess-live", now)
    expect(readDispatchedThreads(now).size).toBe(0)
  })

  test("completion tracking stays pending when the origin chat cannot be woken", () => {
    const originSessionId = crypto.randomUUID()
    trackDispatchedThread("sess-pending", {
      project: "alpha",
      cwd: repoA,
      originSessionId,
      notifySession: true,
    })
    initPersonalCoding(repoA)
    runHooks.settled?.({ cwd: repoA, sessionId: "sess-pending", failed: false, waitingKinds: [] })
    expect(readDispatchedThreads().get("sess-pending")?.completionPending).toBe(true)
    retryDispatchedCallbacks()
    expect(readDispatchedThreads().get("sess-pending")?.completionPending).toBe(true)
    untrackDispatchedThread("sess-pending")
  })
})
