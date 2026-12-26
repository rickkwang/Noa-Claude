import { Database } from "bun:sqlite"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { appendPersonalUpdate, ensurePersonalWorkspace, listPersonalActivity, listPersonalUpdates, personalCliSettings, personalMcpConfigPath, recordPersonalActivity } from "../server/personal"
import { buildPersonalSystemPrompt, clearPersonalPromptCache, formatLocalTimeContext } from "../../src/utils/personalPrompt"
import { connectorsConfigPath, getPersonalConnectorsState, personalConnectorsAction, rememberMacApproval } from "../server/personalConnectors"
import { appleDateToIso, buildMacPrompt, buildMessagesSendScript, decodeAttributedBody, enabledMacTools, messagesListChats, messagesRead, messagesSearch, obsidianRead, obsidianSearch, obsidianWrite, parseIsoParts, parseIsoToEpochSec, resolveVaultNotePath, validateEmailAddress } from "../server/personalMac"
import { ensureMacHelperBinary, runMacHelper } from "../server/macNativeHelper"
import { matchesChatQuery, queuePersonalUpdate, scanTranscriptForMatches, searchPersonalChats } from "../server/personalAgent"
import { fileContainsText, projectDir } from "../server/sessions"
import { listSchedules, markPersonalSchedulesSeen, markScheduleSeen } from "../server/schedule"
import { checkPathSafetyForAutoEdit, patternWithRoot } from "../../src/utils/permissions/filesystem"
import { resolvePathPatternForSandbox } from "../../src/utils/sandbox/sandbox-adapter"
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

    // An unreadable config must not turn a read back on that the user had turned off.
    writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, "personal", "connectors.json"), "{broken")
    const broken = getPersonalConnectorsState()
    expect([broken.mac.calendar.read, broken.mac.reminders.read, broken.mac.notes.read, broken.mac.mail.read, broken.webRead]).toEqual(["ask", "ask", "ask", "off", "ask"])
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
        url: "https://mcp.notion.com/mcp?label=private-fixture-value",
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
        host: "mcp.notion.com",
      },
    ])
    expect(JSON.stringify(state)).not.toContain("super-secret-token")
    expect(JSON.stringify(state)).not.toContain("private-fixture-value")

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

  test("obsidian tools read/write/search and block path or symlink escapes", async () => {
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

    // Overwriting swaps the file, which must not reset the creation date or drop Finder tags.
    if (process.platform === "darwin") {
      const note = join(vault, "tagged.md"), created = new Date("2020-01-02T10:00:00Z")
      writeFileSync(note, "old")
      utimesSync(note, created, created)
      Bun.spawnSync(["/usr/bin/xattr", "-w", "com.example.tag", "kept", note])
      obsidianWrite(vault, { path: "tagged.md", content: "new", mode: "overwrite" })
      expect(readFileSync(note, "utf8")).toBe("new")
      expect(statSync(note).birthtime).toEqual(created)
      expect(statSync(note).mtimeMs).toBeGreaterThan(created.getTime())
      expect(Bun.spawnSync(["/usr/bin/xattr", "-p", "com.example.tag", note]).stdout.toString().trim()).toBe("kept")
    }

    // Appending must not rewrite bytes the bridge cannot decode, such as a Latin-1 note.
    writeFileSync(join(vault, "latin.md"), Buffer.from([0x63, 0x61, 0x66, 0xe9]))
    obsidianWrite(vault, { path: "latin.md", content: "new", mode: "append" })
    expect(readFileSync(join(vault, "latin.md")).toString("hex")).toBe("636166e90a6e6577")

    const search = await obsidianSearch(vault, { query: "More notes" })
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

  test("memory index backfill is visible in prompts without writing the index", () => {
    const dir = ensurePersonalWorkspace()
    const memory = join(dir, "memory")
    const indexPath = join(memory, "MEMORY.md")
    writeFileSync(join(memory, "topic.md"), "---\ndescription: Durable topic\n---\nBody\n")
    rmSync(indexPath, { force: true })
    clearPersonalPromptCache(dir)

    const first = buildPersonalSystemPrompt(dir, "claude-sonnet-5-5")
    const second = buildPersonalSystemPrompt(dir, "claude-sonnet-5-5")
    expect(first).toContain("[topic](topic.md) — Durable topic")
    expect(second).toContain("[topic](topic.md) — Durable topic")
    expect(existsSync(indexPath)).toBe(false)

    writeFileSync(indexPath, "# Custom index\n")
    clearPersonalPromptCache(dir)
    expect(buildPersonalSystemPrompt(dir, "claude-sonnet-5-5")).toContain("[topic](topic.md) — Durable topic")
    expect(readFileSync(indexPath, "utf8")).toBe("# Custom index\n")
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

  test("viewing Briefings marks Personal scheduled tasks seen without touching Coding tasks", () => {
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
    markPersonalSchedulesSeen()
    const after = Object.fromEntries(listSchedules().map((task) => [task.id, task.unreadRuns]))
    expect(after.p1).toBe(0)
    expect(after.c1).toBe(2)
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

  test("buildPersonalSystemPrompt preserves prefix when requested and refreshes otherwise", () => {
    const dir = ensurePersonalWorkspace()
    clearPersonalPromptCache(dir)
    writeFileSync(join(dir, "USER.md"), "# About You\nPreferred name: Alice\n")
    writeFileSync(join(dir, "memory", "MEMORY.md"), "- [Trip](trip.md) — Tokyo next Friday\n")
    const first = buildPersonalSystemPrompt(dir, "claude-sonnet-5-5")
    expect(first).toContain("Preferred name: Alice")
    expect(first).toContain("## memory/MEMORY.md (memory index)")
    expect(first).toContain("Tokyo next Friday")

    // When preservePrefix is true (signed-thinking models), mid-session edits keep the cached prefix.
    writeFileSync(join(dir, "USER.md"), "# About You\nPreferred name: Bob\n")
    writeFileSync(join(dir, "memory", "MEMORY.md"), "- [Trip](trip.md) — Kyoto next Monday\n")
    const preserved = buildPersonalSystemPrompt(dir, "claude-sonnet-5-5", () => true)
    expect(preserved).toBe(first)
    expect(preserved).not.toContain("Preferred name: Bob")
    expect(preserved).not.toContain("Kyoto next Monday")

    // When preservePrefix is false (default), file edits refresh on the next turn.
    const refreshed = buildPersonalSystemPrompt(dir, "claude-sonnet-5-5")
    expect(refreshed).toContain("Preferred name: Bob")
    expect(refreshed).toContain("Kyoto next Monday")

    // Clearing the cache (e.g., on compaction) also drops any preserved prefix.
    writeFileSync(join(dir, "USER.md"), "# About You\nPreferred name: Carol\n")
    expect(buildPersonalSystemPrompt(dir, "claude-sonnet-5-5", () => true)).toBe(refreshed)
    clearPersonalPromptCache(dir)
    const afterClear = buildPersonalSystemPrompt(dir, "claude-sonnet-5-5", () => true)
    expect(afterClear).toContain("Preferred name: Carol")
  })

  test("searchPersonalChats lists recent side chats when query is omitted", async () => {
    const dir = ensurePersonalWorkspace()
    const proj = projectDir(dir)
    mkdirSync(proj, { recursive: true })
    const sideId = "11111111-1111-4111-8111-111111111111"
    const currentId = crypto.randomUUID()
    writeFileSync(
      join(proj, `${sideId}.jsonl`),
      [
        JSON.stringify({ cwd: dir, type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-12-01T12:00:00Z", message: { content: "Plan weekend hike" } }),
        JSON.stringify({ cwd: dir, type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-12-01T12:01:00Z", message: { content: [{ type: "text", text: "Let's hike Mount Tam on Saturday morning." }] } }),
      ].join("\n") + "\n",
    )
    const listing = await searchPersonalChats(currentId, {})
    expect(listing).toContain("Plan weekend hike")
    expect(listing).toContain("Mount Tam")
  })

  test("personalCliSettings emits // absolute deny rules that resolve to filesystem root", () => {
    if (process.platform !== "darwin") return
    const settings = personalCliSettings() as { permissions: { deny: string[] } }
    const pathRules = settings.permissions.deny.filter((rule) => rule.startsWith("Read(") || rule.startsWith("Edit("))
    expect(pathRules.length).toBeGreaterThan(0)
    const home = homedir()
    for (const rule of pathRules) {
      const pattern = rule.slice(rule.indexOf("(") + 1, -1)
      expect(pattern.startsWith("//")).toBe(true)
      const parsed = patternWithRoot(pattern, "flagSettings")
      expect(parsed.root).toBe("/")
      expect(parsed.relativePattern.startsWith("/")).toBe(true)
      expect(parsed.relativePattern.startsWith("//")).toBe(false)
      expect(resolvePathPatternForSandbox(pattern, "flagSettings")).toBe(parsed.relativePattern)
    }
    expect(pathRules).toContain(`Read(/${join(home, "Library", "Messages")}/**)`)
  })

  test("scanTranscriptForMatches keeps snippet aligned across toLowerCase length changes and respects maxMatches", async () => {
    const file = join(tempRoot, "unicode.jsonl")
    const prefix = "İ".repeat(220)
    const lines = [
      JSON.stringify({ type: "user", timestamp: "2026-11-01T10:00:00Z", message: { content: `${prefix} first-target-token alpha` } }),
      JSON.stringify({ type: "user", timestamp: "2026-11-02T10:00:00Z", message: { content: `${prefix} second-target-token beta` } }),
      JSON.stringify({ type: "user", timestamp: "2026-11-03T10:00:00Z", message: { content: `${prefix} third-target-token gamma` } }),
    ]
    writeFileSync(file, `${lines.join("\n")}\n`)
    const hits = await scanTranscriptForMatches(file, {
      sessionId: "s1",
      title: "Main",
      query: "target-token",
      maxMatches: 2,
    })
    expect(hits).toHaveLength(2)
    expect(hits[0]?.snippet).toContain("second-target-token")
    expect(hits[1]?.snippet).toContain("third-target-token")
  })

  test("searchPersonalChats prunes stale files by mtime for daysBack and stops early once newer files fill limit", async () => {
    const dir = ensurePersonalWorkspace()
    const proj = projectDir(dir)
    mkdirSync(proj, { recursive: true })
    const currentId = crypto.randomUUID()
    const recentId = "22222222-2222-4222-8222-222222222222"
    const staleId = "33333333-3333-4333-8333-333333333333"
    const nowIso = new Date().toISOString()
    // Give the stale-mtime file a newer inner timestamp so a full-scan implementation would return it,
    // while mtime-based daysBack pruning and minTopMs early-stop skip reading it altogether.
    const futureIso = new Date(Date.now() + 86_400_000).toISOString()
    const staleDate = new Date(Date.now() - 40 * 86_400_000)
    const recentPath = join(proj, `${recentId}.jsonl`)
    const stalePath = join(proj, `${staleId}.jsonl`)
    writeFileSync(recentPath, `${JSON.stringify({ cwd: dir, type: "user", timestamp: nowIso, message: { content: "Recent Kyoto itinerary" } })}\n`)
    writeFileSync(stalePath, `${JSON.stringify({ cwd: dir, type: "user", timestamp: futureIso, message: { content: "Stale-mtime Kyoto itinerary" } })}\n`)
    utimesSync(stalePath, staleDate, staleDate)

    const recentOnly = await searchPersonalChats(currentId, { query: "Kyoto", daysBack: 7, limit: 5 })
    expect(recentOnly).toContain("Recent Kyoto itinerary")
    expect(recentOnly).not.toContain("Stale-mtime Kyoto itinerary")

    const topOne = await searchPersonalChats(currentId, { query: "Kyoto", limit: 1 })
    expect(topOne).toContain("Recent Kyoto itinerary")
    expect(topOne).not.toContain("Stale-mtime Kyoto itinerary")
  })

  test("messages connector defaults off and gates read/send tools cleanly", () => {
    const initial = getPersonalConnectorsState()
    expect(initial.mac.messages).toEqual({ read: "off", send: "off", allowedActions: [] })
    const initialTools = enabledMacTools(initial.mac, "darwin").map((t) => t.name)
    expect(initialTools).not.toContain("mac_messages_list_chats")
    expect(initialTools).not.toContain("mac_messages_send")

    expect(personalConnectorsAction({ action: "set-mac", connector: "messages", patch: { read: "allow", send: "ask" } }).status).toBe(200)
    const updated = getPersonalConnectorsState().mac
    expect(updated.messages).toEqual({ read: "allow", send: "ask", allowedActions: [] })

    const darwinTools = enabledMacTools(updated, "darwin").map((t) => t.name)
    expect(darwinTools).toContain("mac_messages_list_chats")
    expect(darwinTools).toContain("mac_messages_read")
    expect(darwinTools).toContain("mac_messages_search")
    expect(darwinTools).toContain("mac_messages_send")
    expect(enabledMacTools(updated, "linux").map((t) => t.name)).not.toContain("mac_messages_list_chats")

    const offPrompt = buildMacPrompt(initial.mac, "darwin")
    expect(offPrompt).toContain("Supported but currently off in Profile → Connectors:")
    expect(offPrompt).toContain("Apple Messages (iMessage/SMS)")
    expect(offPrompt).toContain("Full Disk Access")

    const onPrompt = buildMacPrompt(updated, "darwin")
    expect(onPrompt).toContain("- Apple Messages (iMessage/SMS) (read, send")
    expect(onPrompt).toContain("mac_contacts_search")
  })

  test("decodeAttributedBody and appleDateToIso decode Ventura+ typedstream blobs and timestamps", () => {
    const makeTypedStream = (text: string) => {
      const bytes = Buffer.from(text, "utf8")
      const header = Buffer.concat([Buffer.from("streamtyped\x00NSString\x01\x94\x84\x01+", "binary")])
      const lenBuf = bytes.length < 0x80
        ? Buffer.from([bytes.length])
        : Buffer.concat([Buffer.from([0x81]), Buffer.from([bytes.length & 0xff, (bytes.length >> 8) & 0xff])])
      return Buffer.concat([header, lenBuf, bytes, Buffer.from("\x86\x84\x02", "binary")])
    }

    expect(decodeAttributedBody(makeTypedStream("See you at 7pm!"))).toBe("See you at 7pm!")
    expect(decodeAttributedBody(makeTypedStream("晚上一起吃饭 🍜\uFFFC"))).toBe("晚上一起吃饭 🍜")
    const longText = "A".repeat(160)
    expect(decodeAttributedBody(makeTypedStream(longText))).toBe(longText)
    expect(decodeAttributedBody(Buffer.from("not-a-typedstream"))).toBe("")

    // 2026-01-01T00:00:00.000Z in Apple epoch seconds (25 years = 788918400s)
    expect(appleDateToIso(788_918_400)).toBe("2026-01-01T00:00:00.000Z")
    expect(appleDateToIso(788_918_400_000_000_000)).toBe("2026-01-01T00:00:00.000Z")
  })

  test("messagesListChats, messagesRead, and messagesSearch query chat.db including attributedBody", () => {
    const dbPath = join(tempRoot, "chat.db")
    const db = new Database(dbPath)
    db.exec(`
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, service TEXT);
      CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, chat_identifier TEXT, display_name TEXT, service_name TEXT);
      CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, text TEXT, attributedBody BLOB, handle_id INTEGER, date INTEGER, is_from_me INTEGER, associated_message_type INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, date_retracted INTEGER DEFAULT 0, balloon_bundle_id TEXT DEFAULT '');
      CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
      CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT);
      CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    `)

    const makeBlob = (text: string) => {
      const bytes = Buffer.from(text, "utf8")
      return Buffer.concat([Buffer.from("streamtyped\x00NSString\x01\x94\x84\x01+", "binary"), Buffer.from([bytes.length]), bytes])
    }

    const t1 = 788_918_400_000_000_000
    const t2 = 788_918_460_000_000_000
    const t3 = 788_918_520_000_000_000

    db.query("INSERT INTO handle (ROWID, id, service) VALUES (1, '+15551112222', 'iMessage'), (2, 'bob@example.com', 'iMessage')").run()
    db.query("INSERT INTO chat (ROWID, guid, chat_identifier, display_name, service_name) VALUES (1, 'iMessage;-;+15551112222', '+15551112222', '', 'iMessage'), (2, 'iMessage;+;chat99', 'chat99', 'Weekend Trip', 'iMessage')").run()
    db.query("INSERT INTO chat_handle_join VALUES (1, 1), (2, 1), (2, 2)").run()

    db.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me, associated_message_type) VALUES (1, 'm1', 'Hey, dinner tonight?', NULL, 1, ?, 0, 0)").run(t1)
    db.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me, associated_message_type) VALUES (2, 'm2', NULL, ?, 0, ?, 1, 0)").run(makeBlob("Sure, sushi at 7!"), t2)
    // Tapback reaction should be filtered out
    db.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me, associated_message_type) VALUES (3, 'm3', 'Liked \"Sure, sushi at 7!\"', NULL, 1, ?, 0, 2001)").run(t2 + 1_000_000_000)
    db.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me, associated_message_type) VALUES (4, 'm4', NULL, ?, 2, ?, 0, 0)").run(makeBlob("Booked the Tahoe cabin"), t3)
    db.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me, associated_message_type) VALUES (5, 'm5', 'Bringing ski gear', NULL, 0, ?, 1, 0)").run(t3 + 1_000_000_000)
    db.query("INSERT INTO chat_message_join VALUES (1, 1, ?), (1, 2, ?), (1, 3, ?), (2, 4, ?), (2, 5, ?)").run(t1, t2, t2 + 1_000_000_000, t3, t3 + 1_000_000_000)
    db.query("INSERT INTO attachment (ROWID, filename, mime_type, transfer_name) VALUES (1, '~/Library/Messages/Attachments/menu.png', 'image/png', 'menu.png')").run()
    db.query("INSERT INTO message_attachment_join VALUES (1, 1)").run()
    db.close()

    const chats = messagesListChats({}, dbPath)
    expect(chats.count).toBe(2)
    expect(chats.chats[0]?.chatId).toBe("iMessage;+;chat99")
    expect(chats.chats[0]?.isGroup).toBe(true)
    expect(chats.chats[0]?.lastMessage).toBe("Bringing ski gear")
    expect(chats.chats[1]?.lastMessage).toBe("Sure, sushi at 7!")

    const filtered = messagesListChats({ query: "weekend" }, dbPath)
    expect(filtered.count).toBe(1)
    expect(filtered.chats[0]?.displayName).toBe("Weekend Trip")

    const read = messagesRead({ chatId: "iMessage;-;+15551112222" }, dbPath)
    expect(read.count).toBe(2)
    expect(read.messages[0]).toMatchObject({ sender: "+15551112222", fromMe: false, text: "Hey, dinner tonight?", attachments: ["menu.png"] })
    expect(read.messages[1]).toMatchObject({ sender: "me", fromMe: true, text: "Sure, sushi at 7!" })

    // Reading by handle stays scoped to the 1:1 chat and does not mix in group chats.
    const readByHandle = messagesRead({ handle: "+15551112222" }, dbPath)
    expect(readByHandle.count).toBe(2)
    expect(readByHandle.messages.every((m) => m.chatId === "iMessage;-;+15551112222")).toBe(true)

    const search = messagesSearch({ query: "sushi" }, dbPath)
    expect(search.count).toBe(1)
    expect(search.matches[0]?.text).toBe("Sure, sushi at 7!")

    // Searching by handle includes messages you sent (handle_id = 0) in group chats with that participant.
    const searchSentInGroup = messagesSearch({ handle: "bob@example.com", query: "ski gear" }, dbPath)
    expect(searchSentInGroup.count).toBe(1)
    expect(searchSentInGroup.matches[0]).toMatchObject({ fromMe: true, chatId: "iMessage;+;chat99" })

    // A message that may hold a one-time code reaches the agent only as a placeholder, and search does not find it.
    const dbOtp = new Database(dbPath)
    dbOtp.query("INSERT INTO message (ROWID, guid, text, handle_id, date, is_from_me) VALUES (50, 'm50', '【银行】您的验证码为 482913，5分钟内有效', 2, ?, 0)").run(t3 + 500_000_000)
    dbOtp.query("INSERT INTO chat_message_join VALUES (2, 50, ?)").run(t3 + 500_000_000)
    const wordings = ["482 913 is your Instagram code", "Use 482913 to sign in to Slack", "Your verification code: 482-913", "Slack confirmation code: ABC-D3F", "Your Verification Code: 482-913", "Your Slack code: 482-913", "Click here to log in: https://x.example/a?t=8f3kq92mzx01ab7c", "【淘宝】482913，您正在登录",
      "Your hotel booking code ABC-123", "客服号码：400 820 8820", "Sign in to see your 2026 statement", "Your order 48291377 has shipped", "Call me at 415-555-0100", "Dinner on 2026-03-14 is your call", "2026 is your year", "Statement ready. Click here to log in to your account: https://bank.example/login"]
    const otpText = (text: string, index: number) => {
      dbOtp.query("INSERT INTO message (ROWID, guid, text, handle_id, date, is_from_me) VALUES (?, ?, ?, 2, ?, 0)").run(60 + index, `o${index}`, text, t3 + 500_000_000)
      dbOtp.query("INSERT INTO chat_message_join VALUES (2, ?, ?)").run(60 + index, t3 + 500_000_000)
      const shown = messagesRead({ chatId: "iMessage;+;chat99", limit: 50 }, dbPath).messages.find((m) => m.id === String(60 + index))?.text
      dbOtp.query("DELETE FROM message WHERE ROWID = ?").run(60 + index)
      dbOtp.query("DELETE FROM chat_message_join WHERE message_id = ?").run(60 + index)
      return shown?.startsWith("[Hidden: ")
    }
    expect(wordings.map(otpText)).toEqual([true, true, true, true, true, true, true, true, false, false, false, false, false, false, false, false])
    dbOtp.close()
    expect(messagesRead({ chatId: "iMessage;+;chat99" }, dbPath).messages.find((m) => m.id === "50")?.text).toMatch(/^\[Hidden: /)
    expect(messagesSearch({ query: "482913" }, dbPath).count).toBe(0)
    expect(messagesSearch({ query: "hidden" }, dbPath).count).toBe(0)

    // System events (item_type != 0) are filtered out; retracted & app-card messages are annotated.
    const db2 = new Database(dbPath)
    db2.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me, item_type) VALUES (6, 'm6', NULL, NULL, 1, ?, 0, 1)").run(t3 + 2_000_000_000)
    db2.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me, date_retracted) VALUES (7, 'm7', NULL, NULL, 1, ?, 0, ?)").run(t3 + 3_000_000_000, t3 + 3_500_000_000)
    db2.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me, balloon_bundle_id) VALUES (8, 'm8', NULL, NULL, 1, ?, 0, 'com.apple.findmy.FindMyMessagesApp')").run(t3 + 4_000_000_000)
    db2.query("INSERT INTO chat_message_join VALUES (1, 6, ?), (1, 7, ?), (1, 8, ?)").run(t3 + 2_000_000_000, t3 + 3_000_000_000, t3 + 4_000_000_000)
    db2.close()

    const readAnnotated = messagesRead({ chatId: "iMessage;-;+15551112222" }, dbPath)
    expect(readAnnotated.count).toBe(4) // m1, m2, m7, m8 (m3 tapback & m6 system event excluded)
    expect(readAnnotated.messages[2]).toMatchObject({ id: "7", retracted: true, note: "unsent/retracted message" })
    expect(readAnnotated.messages[3]).toMatchObject({ id: "8", app: "com.apple.findmy.FindMyMessagesApp", note: "app/card message (com.apple.findmy.FindMyMessagesApp)" })

    // Cursor pagination (beforeId / afterId), aroundId context expansion, and date range filtering.
    const page1 = messagesRead({ chatId: "iMessage;-;+15551112222", limit: 2 }, dbPath)
    expect(page1.messages.map((m) => m.id)).toEqual(["7", "8"])
    expect(page1.oldestId).toBe("7")
    expect(page1.newestId).toBe("8")
    expect(page1.hasMoreBefore).toBe(true)

    const page2 = messagesRead({ chatId: "iMessage;-;+15551112222", beforeId: page1.oldestId, limit: 2 }, dbPath)
    expect(page2.messages.map((m) => m.id)).toEqual(["1", "2"])
    expect(page2.hasMoreBefore).toBe(false)

    const forward = messagesRead({ chatId: "iMessage;-;+15551112222", afterId: "1", limit: 2 }, dbPath)
    expect(forward.messages.map((m) => m.id)).toEqual(["2", "7"])
    expect(forward.hasMoreAfter).toBe(true)

    const around = messagesRead({ chatId: "iMessage;-;+15551112222", aroundId: "2", limit: 3 }, dbPath)
    expect(around.messages.map((m) => m.id)).toEqual(["1", "2", "7"])
    expect(around.hasMoreBefore).toBe(false)
    expect(around.hasMoreAfter).toBe(true)

    const dateFiltered = messagesRead({ chatId: "iMessage;-;+15551112222", startIso: "2026-01-01T00:00:30Z", endIso: "2026-01-01T00:01:30Z" }, dbPath)
    expect(dateFiltered.messages.map((m) => m.id)).toEqual(["2"])

    const searchByDate = messagesSearch({ query: "dinner", startIso: "2026-01-01T00:00:00Z", endIso: "2026-01-01T00:00:30Z" }, dbPath)
    expect(searchByDate.count).toBe(1)
    expect(searchByDate.matches[0]?.id).toBe("1")

    expect(() => messagesRead({ chatId: "iMessage;-;+15551112222", beforeId: "7", afterId: "1" }, dbPath)).toThrow(/at most one/i)
    expect(() => messagesRead({ chatId: "iMessage;-;+15551112222", beforeId: "abc" }, dbPath)).toThrow(/numeric/i)
    expect(() => messagesRead({ chatId: "iMessage;-;+15551112222", beforeId: "999999" }, dbPath)).toThrow(/not found/i)

    // Backfilled older message with a higher ROWID is still paged cleanly via composite (date, ROWID) cursor.
    const db3 = new Database(dbPath)
    db3.query("INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me) VALUES (99, 'm99', 'Backfilled middle message', NULL, 1, ?, 0)").run(t1 + 30_000_000_000)
    db3.query("INSERT INTO chat_message_join VALUES (1, 99, ?)").run(t1 + 30_000_000_000)
    db3.close()

    const p1 = messagesRead({ chatId: "iMessage;-;+15551112222", limit: 2 }, dbPath)
    const p2 = messagesRead({ chatId: "iMessage;-;+15551112222", beforeId: p1.oldestId, limit: 3 }, dbPath)
    expect([...p2.messages.map((m) => m.id), ...p1.messages.map((m) => m.id)]).toEqual(["1", "99", "2", "7", "8"])
  })

  test("decodeAttributedBody decodes NSKeyedArchiver bplist00 payloads without subprocesses", () => {
    if (process.platform !== "darwin") return
    for (const sample of ["Short ASCII", "Hello from bplist 晚上见 🍜", "Long message ".repeat(20).trim()]) {
      const json = JSON.stringify({ $objects: ["$null", { "NS.string": `${sample}\uFFFC` }] })
      const proc = Bun.spawnSync(["plutil", "-convert", "binary1", "-o", "-", "-"], {
        stdin: Buffer.from(json, "utf8"),
        stdout: "pipe",
        stderr: "pipe",
      })
      expect(proc.exitCode).toBe(0)
      expect(decodeAttributedBody(proc.stdout)).toBe(sample)
    }
    expect(decodeAttributedBody(Buffer.from("bplist00corrupted"))).toBe("")
  })

  test("Apple Messages send AppleScripts compile cleanly with osacompile on macOS", () => {
    if (process.platform !== "darwin") return
    for (const byChatId of [true, false]) {
      const proc = Bun.spawnSync(["osacompile", "-o", "/dev/null", "-e", buildMessagesSendScript(byChatId)], {
        stdout: "pipe",
        stderr: "pipe",
      })
      expect(proc.exitCode, new TextDecoder().decode(proc.stderr)).toBe(0)
    }
  })

  test("parseIsoToEpochSec converts local date-only and ISO datetimes accurately", () => {
    const localMidnight = Math.floor(new Date(2026, 10, 30, 0, 0, 0).getTime() / 1000)
    expect(parseIsoToEpochSec("2026-11-30")).toBe(localMidnight)
    const localAfternoon = Math.floor(new Date(2026, 10, 30, 14, 35, 0).getTime() / 1000)
    expect(parseIsoToEpochSec("2026-11-30T14:35:00")).toBe(localAfternoon)
    expect(parseIsoToEpochSec("2026-11-01T08:30:00Z")).toBe(Math.floor(Date.UTC(2026, 10, 1, 8, 30, 0) / 1000))
    expect(() => parseIsoToEpochSec("2026-02-31")).toThrow(/invalid iso date/i)
  })

  test("a briefing the feed refuses stays queued, is not logged as sent, and lands once when the feed works again", async () => {
    const dir = ensurePersonalWorkspace()
    const feed = join(dir, "updates.jsonl")
    mkdirSync(feed) // The feed path cannot be appended to.
    await queuePersonalUpdate({ sessionId: "s1", title: "Scheduled run", message: "QUEUED_BRIEFING" })
    await Bun.sleep(50)
    expect(listPersonalUpdates(10)).toEqual([])
    expect(listPersonalActivity(10).some((entry) => entry.title === "Posted to Briefings")).toBe(false)
    expect(readFileSync(join(dir, "outbox.json"), "utf8")).toContain("QUEUED_BRIEFING")

    rmSync(feed, { recursive: true, force: true })
    await queuePersonalUpdate({ sessionId: "s2", title: "Scheduled run", message: "SECOND_BRIEFING" })
    await Bun.sleep(50)
    expect(listPersonalUpdates(10).map((update) => update.message)).toEqual(["QUEUED_BRIEFING", "SECOND_BRIEFING"])
    expect(JSON.parse(readFileSync(join(dir, "outbox.json"), "utf8")).updates).toEqual([])

    // A retried batch never duplicates an entry that already reached the feed.
    const delivered = listPersonalUpdates(10)[0]!
    expect(appendPersonalUpdate(delivered)).toBe(true)
    expect(listPersonalUpdates(10).filter((update) => update.id === delivered.id)).toHaveLength(1)
  })

  test("native macOS EventKit/Contacts helper compiles for macOS 13+ and speaks structured JSON errors", async () => {
    if (process.platform !== "darwin") return
    const bin = await ensureMacHelperBinary()
    expect(existsSync(bin)).toBe(true)
    const otool = Bun.spawnSync(["otool", "-l", bin], { stdout: "pipe", stderr: "pipe" })
    expect(otool.exitCode).toBe(0)
    expect(new TextDecoder().decode(otool.stdout)).toContain("minos 13.0")
    await expect(runMacHelper("contacts-search", { query: "" }, bin)).rejects.toThrow(/query is required/i)
    await expect(runMacHelper("calendar-delete", { uid: "" }, bin)).rejects.toThrow(/uid is required/i)
    await expect(runMacHelper("reminders-complete", { id: "", title: "" }, bin)).rejects.toThrow(/id or title is required/i)
  }, 60_000)
})
