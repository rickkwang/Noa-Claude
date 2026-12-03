import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensurePersonalWorkspace, listPersonalActivity, personalMainSessionId, personalMcpConfigPath, recordPersonalActivity, resetPersonalMainSession } from "../server/personal"
import { buildPersonalSystemPrompt, formatLocalTimeContext } from "../../src/utils/personalPrompt"
import { connectorsConfigPath, getPersonalConnectorsState, personalConnectorsAction, rememberMacApproval } from "../server/personalConnectors"
import { enabledMacTools, obsidianRead, obsidianSearch, obsidianWrite, parseIsoParts, resolveVaultNotePath, validateEmailAddress } from "../server/personalMac"
import { matchesChatQuery, scanTranscriptForMatches, searchPersonalChats } from "../server/personalAgent"
import { fileContainsText, projectDir } from "../server/sessions"
import { listSchedules, markPersonalRunUnread, markScheduleSeen } from "../server/schedule"
import { checkPathSafetyForAutoEdit } from "../../src/utils/permissions/filesystem"
import { splitShellArgs } from "../src/components/PersonalConnectorsSection"

describe("personalConnectors & personalMac", () => {
  let prevConfigDir: string | undefined
  let tempRoot: string

  beforeEach(() => {
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    tempRoot = mkdtempSync(join(tmpdir(), "noa-personal-connectors-"))
    process.env.CLAUDE_CONFIG_DIR = join(tempRoot, "config")
  })

  afterEach(() => {
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    rmSync(tempRoot, { recursive: true, force: true })
  })

  test("connector access defaults, legacy booleans, and saved action approvals", () => {
    const initial = getPersonalConnectorsState()
    expect(initial.mac.calendar).toEqual({ read: "allow", write: "ask", allowedActions: [] })
    expect(initial.mac.mail).toEqual({ read: "off", draft: "ask", allowedActions: [] })
    expect(initial.mcpServers).toEqual([])
    expect(personalMcpConfigPath()).toBeUndefined()

    // Booleans from earlier configs: an enabled read ran freely, and any write asks.
    ensurePersonalWorkspace()
    writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, "personal", "connectors.json"), JSON.stringify({ mac: { reminders: { read: true, write: false } } }))
    expect(getPersonalConnectorsState().mac.reminders).toEqual({ read: "allow", write: "ask", allowedActions: [] })
    expect(personalConnectorsAction({ action: "set-mac", connector: "mail", patch: { read: true, draft: true } }).status).toBe(200)
    expect(getPersonalConnectorsState().mac.mail).toEqual({ read: "allow", draft: "ask", allowedActions: [] })
    expect(personalConnectorsAction({ action: "set-mac", connector: "constructor", patch: { read: "allow" } }).status).toBe(400)

    personalConnectorsAction({ action: "set-mac", connector: "reminders", patch: { write: "ask" } })
    rememberMacApproval("reminders", "write", "mac_reminders_create")
    rememberMacApproval("notes", "read", "mac_notes_search")
    const saved = getPersonalConnectorsState().mac
    expect(saved.reminders).toEqual({ read: "allow", write: "ask", allowedActions: ["mac_reminders_create"] })
    expect(saved.notes.read).toBe("allow")
    // Re-sending the same write setting keeps saved approvals; changing it clears them.
    personalConnectorsAction({ action: "set-mac", connector: "reminders", patch: { write: "ask" } })
    expect(getPersonalConnectorsState().mac.reminders.allowedActions).toEqual(["mac_reminders_create"])
    personalConnectorsAction({ action: "set-mac", connector: "reminders", patch: { write: "allow" } })
    expect(getPersonalConnectorsState().mac.reminders).toEqual({ read: "allow", write: "allow", allowedActions: [] })
  })

  test("upsert-mcp and remove-mcp manage mcp.json and redact secrets in summaries", () => {
    const badName = personalConnectorsAction({
      action: "upsert-mcp",
      name: "bad name!",
      config: { type: "http", url: "https://mcp.notion.com/mcp" },
    })
    expect(badName.status).toBe(400)

    const badUrl = personalConnectorsAction({
      action: "upsert-mcp",
      name: "notion",
      config: { type: "http", url: "file:///etc/passwd" },
    })
    expect(badUrl.status).toBe(400)

    const added = personalConnectorsAction({
      action: "upsert-mcp",
      name: "notion",
      config: {
        type: "http",
        url: "https://mcp.notion.com/mcp",
        headers: { Authorization: "Bearer super-secret-token" },
      },
    })
    expect(added.status).toBe(200)
    expect(personalMcpConfigPath()).toBeTruthy()

    const state = getPersonalConnectorsState()
    expect(state.mcpServers).toEqual([
      {
        name: "notion",
        type: "http",
        url: "https://mcp.notion.com/mcp",
        headerKeys: ["Authorization"],
      },
    ])
    expect(JSON.stringify(state)).not.toContain("super-secret-token")

    const removed = personalConnectorsAction({ action: "remove-mcp", name: "notion" })
    expect(removed.status).toBe(200)
    expect(getPersonalConnectorsState().mcpServers).toEqual([])
    expect(personalMcpConfigPath()).toBeUndefined()
  })

  test("enabledMacTools gates tools by platform, access, and obsidian vaultPath", () => {
    const cfg = getPersonalConnectorsState().mac
    const darwinNames = enabledMacTools(cfg, "darwin").map((t) => t.name)
    expect(darwinNames).toContain("mac_calendar_list_events")
    expect(darwinNames).toContain("mac_calendar_create_event")
    expect(darwinNames).not.toContain("mac_mail_list")
    expect(darwinNames).not.toContain("obsidian_search")

    const linuxNames = enabledMacTools({
      ...cfg,
      obsidian: { read: "ask", write: "off", vaultPath: tempRoot, allowedActions: [] },
    }, "linux").map((t) => t.name)
    expect(linuxNames).toEqual(["obsidian_search", "obsidian_read"])
  })

  test("obsidian tools read/write/search and block path or symlink escapes", () => {
    const vault = join(tempRoot, "vault")
    const outside = join(tempRoot, "outside.md")
    mkdirSync(join(vault, "Daily"), { recursive: true })
    writeFileSync(outside, "TOP SECRET")
    symlinkSync(outside, join(vault, "leak.md"))

    const created = obsidianWrite(vault, { path: "Daily/2026-11-29", content: "# Today\nHello", mode: "create" })
    expect(created.path).toBe("Daily/2026-11-29.md")

    expect(() => obsidianWrite(vault, { path: "Daily/2026-11-29.md", content: "dup", mode: "create" })).toThrow()

    obsidianWrite(vault, { path: "Daily/2026-11-29.md", content: "More notes", mode: "append" })
    const read = obsidianRead(vault, { path: "Daily/2026-11-29.md" })
    expect(read.content).toBe("# Today\nHello\nMore notes")

    const search = obsidianSearch(vault, { query: "More notes" })
    expect(search.count).toBe(1)
    expect(search.notes[0]?.path).toBe("Daily/2026-11-29.md")

    expect(() => obsidianRead(vault, { path: "../outside.md" })).toThrow(/escapes/i)
    expect(() => obsidianRead(vault, { path: "leak.md" })).toThrow(/escapes/i)
  })

  test("a dangling note symlink is rejected before approval", () => {
    const vault = join(tempRoot, "vault")
    mkdirSync(vault)
    symlinkSync(join(tempRoot, "missing.md"), join(vault, "link.md"))
    expect(() => resolveVaultNotePath(realpathSync(vault), "link.md", true)).toThrow(/symlink/i)
  })

  test("Personal notes and connector settings keep their write boundaries", () => {
    const custom = ensurePersonalWorkspace()
    expect(checkPathSafetyForAutoEdit(join(custom, "notes", "meeting.md")).safe).toBe(true)
    expect(checkPathSafetyForAutoEdit(join(custom, "connectors.json"))).toMatchObject({ safe: false, classifierApprovable: false })
    expect(checkPathSafetyForAutoEdit(join(custom, "mcp.json"))).toMatchObject({ safe: false, classifierApprovable: false })

    process.env.CLAUDE_CONFIG_DIR = join(tempRoot, ".noa")
    const standard = ensurePersonalWorkspace()
    expect(checkPathSafetyForAutoEdit(join(standard, "notes", "meeting.md")).safe).toBe(true)
    expect(checkPathSafetyForAutoEdit(join(standard, "notes", ".git", "config")).safe).toBe(false)
    expect(checkPathSafetyForAutoEdit(join(standard, "mcp.json")).safe).toBe(false)
  })

  test("parseIsoParts keeps date-only strings in local calendar date without UTC shift", () => {
    expect(parseIsoParts("2026-11-30")).toEqual(["2026", "11", "30", "0", "0", "0"])
    expect(parseIsoParts("2026-11-30T14:35:00")).toEqual(["2026", "11", "30", "14", "35", "0"])
    expect(() => parseIsoParts("2026-02-31")).toThrow(/invalid iso date/i)
    expect(() => parseIsoParts("not-a-date")).toThrow(/invalid iso date/i)
  })

  test("splitShellArgs preserves quoted paths and escaped spaces", () => {
    expect(splitShellArgs(`-y @scope/mcp "/Users/me/My Documents" 'a b' foo\\ bar`)).toEqual([
      "-y",
      "@scope/mcp",
      "/Users/me/My Documents",
      "a b",
      "foo bar",
    ])
  })

  test("formatLocalTimeContext formats the local time and buildPersonalSystemPrompt keeps discretion boundaries", () => {
    const sample = new Date("2026-11-29T15:17:00Z")
    const timeLine = formatLocalTimeContext(sample)
    expect(timeLine).toMatch(/^[A-Z][a-z]+, \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(.+, UTC[+-]\d{2}:\d{2}\)$/)

    const prompt = buildPersonalSystemPrompt(ensurePersonalWorkspace(), "claude-sonnet-5-5")
    expect(prompt).toContain("You are powered by the model")
    expect(prompt).toContain("claude-sonnet-5-5")
    expect(prompt).toContain("## Discretion & Privacy Boundaries")
    expect(prompt).toContain("Never leak private personal context into Coding project threads")
    expect(prompt).toContain("one-time `once`")
    expect(prompt).not.toContain("no one-time option")
    expect(prompt).toContain("## IDENTITY.md")
    expect(prompt).toContain("## SOUL.md")
    expect(prompt).toContain("## USER.md")
  })

  test("connectors.json is written with 0o600 permissions and activity omits message bodies", () => {
    expect(personalConnectorsAction({ action: "set-tool-action", name: "commands", access: "allow" }).status).toBe(200)
    expect(statSync(connectorsConfigPath()).mode & 0o777).toBe(0o600)

    recordPersonalActivity({
      title: "Create an unsent Apple Mail draft?",
      outcome: "approved",
      input: { to: "alice@example.com", subject: "Flight", body: "Secret booking code 123456", content: "private", message: "private", text: "private" },
    })
    const [latest] = listPersonalActivity(1)
    expect(latest?.detail).toContain("to: alice@example.com")
    expect(latest?.detail).toContain("subject: Flight")
    expect(latest?.detail).not.toContain("Secret booking code")
    expect(latest?.detail).not.toContain("private")
  })

  test("viewing Personal Main chat marks Personal scheduled tasks seen without touching Coding tasks", () => {
    const personal = ensurePersonalWorkspace()
    const coding = join(tempRoot, "repo")
    mkdirSync(coding, { recursive: true })
    const storePath = join(process.env.CLAUDE_CONFIG_DIR!, "gui-schedules.json")
    writeFileSync(storePath, JSON.stringify({
      tasks: [
        { id: "p1", name: "Daily check", prompt: "check", cwd: personal, frequency: { kind: "daily", time: "09:00" }, mode: "acceptEdits", enabled: true, createdAt: 1, lastSessionId: "bg-1", unreadRuns: 2 },
        { id: "c1", name: "Repo check", prompt: "test", cwd: coding, frequency: { kind: "daily", time: "09:00" }, mode: "acceptEdits", enabled: true, createdAt: 1, lastSessionId: "bg-2", unreadRuns: 2 },
      ],
    }))
    markScheduleSeen(personalMainSessionId())
    const after = Object.fromEntries(listSchedules().map((task) => [task.id, task.unreadRuns]))
    expect(after.p1).toBe(0)
    expect(after.c1).toBe(2)
  })

  test("Personal scheduled runs only count toward unreadRuns once when notified, and manual runs never count", () => {
    const personal = ensurePersonalWorkspace()
    const storePath = join(process.env.CLAUDE_CONFIG_DIR!, "gui-schedules.json")
    writeFileSync(storePath, JSON.stringify({
      tasks: [
        {
          id: "p-quiet",
          name: "Inbox watch",
          prompt: "check inbox",
          cwd: personal,
          frequency: { kind: "hourly" },
          mode: "acceptEdits",
          enabled: true,
          createdAt: 1,
          lastSessionId: "run-sched-1",
          unreadRuns: 0,
          runs: [
            { id: "r1", sessionId: "run-sched-1", cwd: personal, trigger: "schedule", startedAt: 10, state: "running" },
            { id: "r0", sessionId: "run-manual-0", cwd: personal, trigger: "manual", startedAt: 5, state: "succeeded" },
          ],
        },
      ],
    }))
    // Manual runs never increment unreadRuns.
    markPersonalRunUnread("run-manual-0")
    expect(listSchedules()[0]?.unreadRuns).toBe(0)

    // Multiple notifications in the same scheduled run only count once.
    markPersonalRunUnread("run-sched-1")
    markPersonalRunUnread("run-sched-1")
    const [view] = listSchedules()
    expect(view?.unreadRuns).toBe(1)
    expect("countedUnread" in (view?.runs?.[0] ?? {})).toBe(false)

    // Viewing Personal Main chat clears it back to 0.
    markScheduleSeen(personalMainSessionId())
    expect(listSchedules()[0]?.unreadRuns).toBe(0)
  })

  test("new Mac connectors: Contacts read-only, Calendar/Reminders/Notes/Mail tools, and email validation", () => {
    const initial = getPersonalConnectorsState().mac
    expect(initial.contacts).toEqual({ read: "off", allowedActions: [] })
    const initialNames = enabledMacTools(initial, "darwin").map((t) => t.name)
    expect(initialNames).toContain("mac_calendar_update_event")
    expect(initialNames).toContain("mac_calendar_delete_event")
    expect(initialNames).toContain("mac_reminders_update")
    expect(initialNames).toContain("mac_notes_append")
    expect(initialNames).not.toContain("mac_contacts_search")
    expect(initialNames).not.toContain("mac_mail_accounts")

    expect(personalConnectorsAction({ action: "set-mac", connector: "contacts", patch: { read: "allow" } }).status).toBe(200)
    expect(personalConnectorsAction({ action: "set-mac", connector: "mail", patch: { read: "allow" } }).status).toBe(200)
    const updatedNames = enabledMacTools(getPersonalConnectorsState().mac, "darwin").map((t) => t.name)
    expect(updatedNames).toContain("mac_contacts_search")
    expect(updatedNames).toContain("mac_mail_accounts")

    expect(validateEmailAddress(" alice@example.com ", "to")).toBe("alice@example.com")
    expect(() => validateEmailAddress("alice@example.com\r\nBcc: evil@x.com", "to")).toThrow(/invalid to email/i)
    expect(() => validateEmailAddress("not-an-email", "cc")).toThrow(/invalid cc email/i)

    const toolsByName = Object.fromEntries(enabledMacTools(getPersonalConnectorsState().mac, "darwin").map((t) => [t.name, t]))
    const notesReadProps = (toolsByName.mac_notes_read?.inputSchema as { properties?: Record<string, unknown>; required?: string[] })
    expect(notesReadProps?.properties).toHaveProperty("id")
    expect(notesReadProps?.properties).toHaveProperty("title")
    expect(notesReadProps?.required).toBeUndefined()
    const notesAppendProps = (toolsByName.mac_notes_append?.inputSchema as { properties?: Record<string, unknown>; required?: string[] })
    expect(notesAppendProps?.properties).toHaveProperty("id")
    expect(notesAppendProps?.required).toEqual(["content"])
  })

  test("markScheduleSeen does not create ~/.noa/personal when there are no unread Personal tasks", () => {
    const personalPath = join(process.env.CLAUDE_CONFIG_DIR!, "personal")
    expect(existsSync(personalPath)).toBe(false)
    markScheduleSeen("coding-session-only")
    expect(existsSync(personalPath)).toBe(false)
  })

  test("matchesChatQuery supports English keywords and unsegmented Chinese phrases", () => {
    expect(matchesChatQuery("we booked a flight to tokyo", "flight tokyo").matched).toBe(true)
    expect(matchesChatQuery("we booked a flight to tokyo", "flight london").matched).toBe(false)
    expect(matchesChatQuery("我订了周三去北京的航班和机票", "去北京的机票").matched).toBe(true)
    expect(matchesChatQuery("我订了周三去北京的航班和机票", "北京，机票").matched).toBe(true)
    expect(matchesChatQuery("明天下午三点开会", "去北京的机票").matched).toBe(false)
    expect(matchesChatQuery("周五下午牙医预约改到四点", "牙医预约").matched).toBe(true)
  })

  test("personalMainSessionId persists across reads and rotates on reset", () => {
    const first = personalMainSessionId()
    expect(personalMainSessionId()).toBe(first)
    const rotated = resetPersonalMainSession()
    expect(rotated).not.toBe(first)
    expect(personalMainSessionId()).toBe(rotated)
  })

  test("fileContainsText scans chunked transcripts across chunk boundaries", async () => {
    const file = join(tempRoot, "chunked.jsonl")
    const prefix = "a".repeat(60)
    writeFileSync(file, `${prefix}rewindUndoMetadata${"b".repeat(80)}`)
    expect(await fileContainsText(file, "rewindUndoMetadata", 64)).toBe(true)
    expect(await fileContainsText(file, "notPresentMarker", 64)).toBe(false)
    expect(await fileContainsText(join(tempRoot, "missing.jsonl"), "rewindUndoMetadata", 64)).toBe(false)
  })

  test("scanTranscriptForMatches streams lines, filters compact summaries, and honors cutoffIso", async () => {
    const file = join(tempRoot, "stream.jsonl")
    const lines = [
      JSON.stringify({ type: "user", timestamp: "2026-10-01T10:00:00Z", message: { content: "Old Tokyo flight note" } }),
      JSON.stringify({ type: "assistant", isCompactSummary: true, timestamp: "2026-11-28T10:00:00Z", message: { content: "Summary mentioning Tokyo flight" } }),
      JSON.stringify({ type: "user", timestamp: "2026-11-29T10:00:00Z", message: { content: "我订了去东京的机票" } }),
      JSON.stringify({ type: "assistant", timestamp: "2026-11-30T10:00:00Z", message: { content: "Booked your Tokyo flight confirmation #42" } }),
    ]
    writeFileSync(file, `${lines.join("\n")}\n`)

    const enHits = await scanTranscriptForMatches(file, {
      sessionId: "s1",
      title: "Main",
      query: "tokyo flight",
      cutoffIso: "2026-11-01T00:00:00Z",
    })
    expect(enHits).toHaveLength(1)
    expect(enHits[0]?.snippet).toContain("#42")

    const zhHits = await scanTranscriptForMatches(file, {
      sessionId: "s1",
      title: "Main",
      query: "去东京的机票",
    })
    expect(zhHits).toHaveLength(1)
    expect(zhHits[0]?.role).toBe("user")
  })

  test("scanTranscriptForMatches with compactedOnly returns only matches before the last compact boundary", async () => {
    const file = join(tempRoot, "compacted.jsonl")
    const lines = [
      JSON.stringify({ type: "user", timestamp: "2026-11-01T10:00:00Z", message: { content: "Tokyo hotel booked" } }),
      JSON.stringify({ type: "system", subtype: "compact_boundary", timestamp: "2026-11-02T10:00:00Z" }),
      JSON.stringify({ type: "user", timestamp: "2026-11-03T10:00:00Z", message: { content: "Tokyo hotel checkout time" } }),
    ]
    writeFileSync(file, `${lines.join("\n")}\n`)
    const compacted = await scanTranscriptForMatches(file, { sessionId: "s1", title: "Main", query: "tokyo hotel", compactedOnly: true })
    expect(compacted.map((match) => match.snippet)).toEqual(["Tokyo hotel booked"])
    expect(await scanTranscriptForMatches(file, { sessionId: "s1", title: "Main", query: "tokyo hotel" })).toHaveLength(2)
  })

  test("personal system prompt guides post-compaction memory consolidation", () => {
    const dir = ensurePersonalWorkspace()
    const prompt = buildPersonalSystemPrompt(dir, "deepseek-chat")
    expect(prompt).toContain("You are powered by the model deepseek-chat;")
    expect(prompt).toContain("summarize the conversation for compaction")
    expect(prompt).toContain("memory/")
  })

  test("searchPersonalChats lists recent side chats when query is omitted", async () => {
    const dir = ensurePersonalWorkspace()
    const proj = projectDir(dir)
    mkdirSync(proj, { recursive: true })
    const sideId = "11111111-1111-4111-8111-111111111111"
    const mainId = personalMainSessionId()
    writeFileSync(
      join(proj, `${sideId}.jsonl`),
      [
        JSON.stringify({ cwd: dir, type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-12-01T12:00:00Z", message: { content: "Plan weekend hike" } }),
        JSON.stringify({ cwd: dir, type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-12-01T12:01:00Z", message: { content: [{ type: "text", text: "Let's hike Mount Tam on Saturday morning." }] } }),
      ].join("\n") + "\n",
    )
    const listing = await searchPersonalChats(mainId, {})
    expect(listing).toContain("Plan weekend hike")
    expect(listing).toContain("Mount Tam")
  })
})
