// In-process SDK MCP server giving Personal Agent gated access to local macOS apps and an Obsidian vault.
import { Database } from "bun:sqlite"
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import { registerSessionToolProvider, type ApproveAction } from "./agents"
import { isPersonalCwd } from "./personal"
import { expandHomePath, readMacConnectors, rememberMacApproval, type MacConnectorConfig } from "./personalConnectors"

const SERVER = "personal_mac"
const OSASCRIPT_TIMEOUT_MS = 30_000
const MAX_TEXT_CHARS = 8_000
const MAX_VAULT_FILES = 2_000
const US = "\x1f"
const RS = "\x1e"

interface ToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const TOOL_DEFS: Record<string, ToolDef> = {
  mac_calendar_list_events: {
    name: "mac_calendar_list_events",
    description: "List events from Apple Calendar within a relative day window around today.",
    inputSchema: {
      type: "object",
      properties: {
        daysBack: { type: "number", description: "Days before today to include (default 0, max 30)" },
        daysAhead: { type: "number", description: "Days after today to include (default 7, max 60)" },
        calendar: { type: "string", description: "Optional calendar name filter" },
      },
    },
  },
  mac_calendar_create_event: {
    name: "mac_calendar_create_event",
    description: "Create a new event in Apple Calendar. Always confirm details with the user before creating.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Event title" },
        startIso: { type: "string", description: "Start date/time in ISO-8601 format (e.g. 2026-11-30T14:00:00)" },
        endIso: { type: "string", description: "End date/time in ISO-8601 format" },
        calendar: { type: "string", description: "Optional target calendar name (defaults to first writable calendar)" },
        location: { type: "string", description: "Optional location" },
        notes: { type: "string", description: "Optional event description/notes" },
      },
      required: ["title", "startIso", "endIso"],
    },
  },
  mac_calendar_update_event: {
    name: "mac_calendar_update_event",
    description: "Update an existing event in Apple Calendar by uid (from mac_calendar_list_events).",
    inputSchema: {
      type: "object",
      properties: {
        uid: { type: "string", description: "Event uid returned by mac_calendar_list_events" },
        calendar: { type: "string", description: "Optional calendar name hint" },
        title: { type: "string", description: "New event title (optional)" },
        startIso: { type: "string", description: "New start date/time in ISO-8601 format (optional)" },
        endIso: { type: "string", description: "New end date/time in ISO-8601 format (optional)" },
        location: { type: "string", description: "New location (optional)" },
        notes: { type: "string", description: "New event description/notes (optional)" },
      },
      required: ["uid"],
    },
  },
  mac_calendar_delete_event: {
    name: "mac_calendar_delete_event",
    description: "Delete an event in Apple Calendar by uid (from mac_calendar_list_events).",
    inputSchema: {
      type: "object",
      properties: {
        uid: { type: "string", description: "Event uid returned by mac_calendar_list_events" },
        calendar: { type: "string", description: "Optional calendar name hint" },
      },
      required: ["uid"],
    },
  },
  mac_reminders_list: {
    name: "mac_reminders_list",
    description: "List incomplete reminders from Apple Reminders.",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", description: "Optional reminder list name filter" },
        limit: { type: "number", description: "Maximum reminders to return (default 50, max 100)" },
      },
    },
  },
  mac_reminders_create: {
    name: "mac_reminders_create",
    description: "Create a new reminder in Apple Reminders.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Reminder title" },
        list: { type: "string", description: "Optional target reminder list name" },
        dueIso: { type: "string", description: "Optional due date/time in ISO-8601 format" },
        notes: { type: "string", description: "Optional reminder body/notes" },
      },
      required: ["title"],
    },
  },
  mac_reminders_complete: {
    name: "mac_reminders_complete",
    description: "Mark an incomplete reminder in Apple Reminders as completed by id (preferred, from mac_reminders_list) or exact title.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Reminder id returned by mac_reminders_list (preferred)" },
        title: { type: "string", description: "Exact title of the incomplete reminder (fallback when id is omitted)" },
        list: { type: "string", description: "Optional reminder list name" },
      },
    },
  },
  mac_reminders_update: {
    name: "mac_reminders_update",
    description: "Update an incomplete reminder's title, due date, or notes in Apple Reminders by id or exact title.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Reminder id returned by mac_reminders_list (preferred)" },
        title: { type: "string", description: "Current exact title (fallback when id is omitted)" },
        newTitle: { type: "string", description: "New reminder title (optional)" },
        dueIso: { type: "string", description: "New due date/time in ISO-8601 format (optional)" },
        notes: { type: "string", description: "New reminder notes/body (optional)" },
        list: { type: "string", description: "Optional reminder list name" },
      },
    },
  },
  mac_notes_search: {
    name: "mac_notes_search",
    description: "Search or list recent notes in Apple Notes.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional case-insensitive text to match in title or body" },
        limit: { type: "number", description: "Maximum notes to return (default 20, max 50)" },
      },
    },
  },
  mac_notes_read: {
    name: "mac_notes_read",
    description: "Read the plaintext contents of a note in Apple Notes by id (preferred, from mac_notes_search) or exact title.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Note id returned by mac_notes_search (preferred)" },
        title: { type: "string", description: "Exact note title (fallback when id is omitted)" },
        folder: { type: "string", description: "Optional folder name" },
      },
    },
  },
  mac_notes_create: {
    name: "mac_notes_create",
    description: "Create a new note in Apple Notes.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Note title" },
        body: { type: "string", description: "Plaintext note body" },
        folder: { type: "string", description: "Optional folder name (defaults to default Notes folder)" },
      },
      required: ["title", "body"],
    },
  },
  mac_notes_append: {
    name: "mac_notes_append",
    description: "Append plaintext to an existing note in Apple Notes by id (preferred, from mac_notes_search) or exact title.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Note id returned by mac_notes_search (preferred)" },
        title: { type: "string", description: "Exact title of the existing note (fallback when id is omitted)" },
        content: { type: "string", description: "Plaintext to append to the note" },
        folder: { type: "string", description: "Optional folder name" },
      },
      required: ["content"],
    },
  },
  mac_mail_accounts: {
    name: "mac_mail_accounts",
    description: "List configured email accounts and addresses in Apple Mail.",
    inputSchema: { type: "object", properties: {} },
  },
  mac_mail_list: {
    name: "mac_mail_list",
    description: "List recent messages from Apple Mail's inbox.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional text to match in subject or sender" },
        unreadOnly: { type: "boolean", description: "Only return unread messages" },
        limit: { type: "number", description: "Maximum messages to return (default 20, max 50)" },
      },
    },
  },
  mac_mail_read: {
    name: "mac_mail_read",
    description: "Read the body of a message in Apple Mail's inbox by messageId (from mac_mail_list) or exact subject.",
    inputSchema: {
      type: "object",
      properties: {
        messageId: { type: "string", description: "Numeric message id returned by mac_mail_list" },
        subject: { type: "string", description: "Exact subject fallback if messageId is omitted" },
      },
    },
  },
  mac_mail_draft: {
    name: "mac_mail_draft",
    description: "Create and open an unsent email draft (or threaded reply when replyToMessageId is given) in Apple Mail for the user to review and send manually.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email address (required unless replyToMessageId is set)" },
        subject: { type: "string", description: "Email subject line (required unless replyToMessageId is set)" },
        body: { type: "string", description: "Email plaintext body" },
        cc: { type: "string", description: "Optional CC email address" },
        from: { type: "string", description: "Optional sender email address from mac_mail_accounts" },
        replyToMessageId: { type: "string", description: "Optional numeric inbox messageId to open a threaded reply draft" },
      },
      required: ["body"],
    },
  },
  mac_messages_list_chats: {
    name: "mac_messages_list_chats",
    description: "List recent Apple Messages (iMessage/SMS) conversations with chatId, display name, participants, and latest message snippet. Requires Full Disk Access.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional case-insensitive filter matching display name, chat identifier, or participant phone/email" },
        limit: { type: "number", description: "Maximum chats to return (default 20, max 50)" },
      },
    },
  },
  mac_messages_read: {
    name: "mac_messages_read",
    description: "Read messages from an Apple Messages (iMessage/SMS) conversation by chatId (preferred, from mac_messages_list_chats) or participant handle. Supports full-history pagination via beforeId/afterId, expanding context around a search hit via aroundId, and date-range filtering via startIso/endIso.",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string", description: "Chat guid returned by mac_messages_list_chats (preferred; works for both 1:1 and group chats)" },
        handle: { type: "string", description: "Participant phone number or Apple ID email for a 1:1 chat (fallback when chatId is omitted)" },
        beforeId: { type: "string", description: "Optional message id cursor (e.g. previous oldestId) to page backwards to older messages" },
        afterId: { type: "string", description: "Optional message id cursor (e.g. previous newestId) to page forwards to newer messages" },
        aroundId: { type: "string", description: "Optional message id (e.g. from mac_messages_search) to read surrounding messages before and after it" },
        startIso: { type: "string", description: "Optional inclusive start date/time in ISO-8601 format (e.g. 2025-07-01)" },
        endIso: { type: "string", description: "Optional inclusive end date/time in ISO-8601 format (e.g. 2025-07-31)" },
        daysBack: { type: "number", description: "Optional number of recent days to include (max 365; ignored if startIso is set)" },
        limit: { type: "number", description: "Maximum messages to return (default 30, max 100)" },
      },
    },
  },
  mac_messages_search: {
    name: "mac_messages_search",
    description: "Search Apple Messages (iMessage/SMS) history by keyword across conversations (including macOS Ventura+ attributedBody text). Use mac_messages_read with aroundId on a returned id to view full surrounding context.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive keyword or phrase to search for" },
        chatId: { type: "string", description: "Optional chat guid to restrict search to one conversation" },
        handle: { type: "string", description: "Optional participant phone/email to restrict search to" },
        startIso: { type: "string", description: "Optional inclusive start date/time in ISO-8601 format (e.g. 2025-07-01)" },
        endIso: { type: "string", description: "Optional inclusive end date/time in ISO-8601 format (e.g. 2025-07-31)" },
        daysBack: { type: "number", description: "Optional number of recent days to search (max 365; ignored if startIso is set)" },
        limit: { type: "number", description: "Maximum matching messages to return (default 20, max 50)" },
      },
      required: ["query"],
    },
  },
  mac_messages_send: {
    name: "mac_messages_send",
    description: "Send an iMessage or SMS via Apple Messages. Always confirm the recipient and exact message text with the user before sending.",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string", description: "Existing chat guid from mac_messages_list_chats (preferred; supports both 1:1 and group chats)" },
        to: { type: "string", description: "Recipient phone number or Apple ID email for a 1:1 chat (used when chatId is omitted)" },
        text: { type: "string", description: "Plaintext message body to send" },
        service: { enum: ["iMessage", "SMS"], description: "Service type when sending by 'to' without chatId (default iMessage)" },
      },
      required: ["text"],
    },
  },
  mac_contacts_search: {
    name: "mac_contacts_search",
    description: "Search people in Apple Contacts by name, email, phone number, or organization.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive text to match in name, organization, email, or phone" },
        limit: { type: "number", description: "Maximum contacts to return (default 20, max 50)" },
      },
      required: ["query"],
    },
  },
  obsidian_search: {
    name: "obsidian_search",
    description: "Search markdown notes in the user's configured Obsidian vault.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional case-insensitive query matching path or content" },
        limit: { type: "number", description: "Maximum notes to return (default 20, max 50)" },
      },
    },
  },
  obsidian_read: {
    name: "obsidian_read",
    description: "Read a markdown note from the user's Obsidian vault by vault-relative path.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path inside the vault (e.g. Daily/2026-11-29.md)" },
      },
      required: ["path"],
    },
  },
  obsidian_write: {
    name: "obsidian_write",
    description: "Create, append to, or overwrite a markdown note in the user's Obsidian vault.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative .md path inside the vault" },
        content: { type: "string", description: "Markdown content to write" },
        mode: { enum: ["create", "append", "overwrite"], description: "Write mode (default create)" },
      },
      required: ["path", "content"],
    },
  },
}

// Each tool's connector and whether it reads or writes; mail drafting is that connector's write.
const TOOL_ACCESS: Record<string, [keyof MacConnectorConfig, "read" | "write", string]> = {
  mac_calendar_list_events: ["calendar", "read", "Read your calendar?"],
  mac_calendar_create_event: ["calendar", "write", "Create a calendar event?"],
  mac_calendar_update_event: ["calendar", "write", "Update a calendar event?"],
  mac_calendar_delete_event: ["calendar", "write", "Delete a calendar event?"],
  mac_reminders_list: ["reminders", "read", "Read your reminders?"],
  mac_reminders_create: ["reminders", "write", "Create a reminder?"],
  mac_reminders_complete: ["reminders", "write", "Complete a reminder?"],
  mac_reminders_update: ["reminders", "write", "Update a reminder?"],
  mac_notes_search: ["notes", "read", "Search your notes?"],
  mac_notes_read: ["notes", "read", "Read a note?"],
  mac_notes_create: ["notes", "write", "Create an Apple Notes note?"],
  mac_notes_append: ["notes", "write", "Append to an Apple Notes note?"],
  mac_mail_accounts: ["mail", "read", "List your Mail accounts?"],
  mac_mail_list: ["mail", "read", "Read your mail?"],
  mac_mail_read: ["mail", "read", "Read an email?"],
  mac_mail_draft: ["mail", "write", "Create an unsent Apple Mail draft?"],
  mac_messages_list_chats: ["messages", "read", "List your Messages chats?"],
  mac_messages_read: ["messages", "read", "Read your Messages?"],
  mac_messages_search: ["messages", "read", "Search your Messages?"],
  mac_messages_send: ["messages", "write", "Send a message via Apple Messages?"],
  mac_contacts_search: ["contacts", "read", "Search your contacts?"],
  obsidian_search: ["obsidian", "read", "Search your Obsidian vault?"],
  obsidian_read: ["obsidian", "read", "Read an Obsidian note?"],
  obsidian_write: ["obsidian", "write", "Write to the Obsidian vault?"],
}

function toolAccess(cfg: MacConnectorConfig, name: string) {
  const [connector, kind] = TOOL_ACCESS[name]!
  const entry = cfg[connector]
  return kind === "read"
    ? entry.read
    : "draft" in entry ? entry.draft
    : "send" in entry ? entry.send
    : "write" in entry ? entry.write
    : "off"
}

export function enabledMacTools(cfg: MacConnectorConfig, platform = process.platform): ToolDef[] {
  return Object.keys(TOOL_ACCESS).filter((name) => {
    const connector = TOOL_ACCESS[name]![0]
    if (connector === "obsidian" ? !cfg.obsidian.vaultPath : platform !== "darwin") return false
    return toolAccess(cfg, name) !== "off"
  }).map((name) => TOOL_DEFS[name]!)
}

export function buildMacPrompt(cfg: MacConnectorConfig, platform = process.platform): string {
  const names = new Set(enabledMacTools(cfg, platform).map((tool) => tool.name))
  const apps: [string, boolean, string[], [string, string][]][] = [
    ["Apple Calendar", platform === "darwin", ["mac_calendar_list_events"], [["mac_calendar_create_event", "create/update/delete"]]],
    ["Apple Reminders", platform === "darwin", ["mac_reminders_list"], [["mac_reminders_create", "create/update/complete"]]],
    ["Apple Notes", platform === "darwin", ["mac_notes_search"], [["mac_notes_create", "create/append"]]],
    ["Apple Mail", platform === "darwin", ["mac_mail_list"], [["mac_mail_draft", "draft/reply only — never auto-send"]]],
    ["Apple Messages (iMessage/SMS)", platform === "darwin", ["mac_messages_list_chats"], [["mac_messages_send", "send — always confirm recipient and exact message first"]]],
    ["Apple Contacts", platform === "darwin", ["mac_contacts_search"], []],
    ["Obsidian Vault", true, ["obsidian_search"], [["obsidian_write", "write"]]],
  ]
  const lines = ["# Connected Local Apps (personal_mac)"]
  const offApps: string[] = []
  for (const [title, supported, reads, writes] of apps) {
    if (!supported) continue
    const parts = [...(reads.some((name) => names.has(name)) ? ["read"] : []), ...writes.filter(([name]) => names.has(name)).map(([, label]) => label)]
    if (parts.length) lines.push(`- ${title} (${parts.join(", ")})`)
    else offApps.push(title)
  }
  if (offApps.length) {
    lines.push(`Supported but currently off in Profile → Connectors: ${offApps.join(", ")}.`)
  }
  if (names.has("mac_messages_list_chats")) {
    lines.push("For Apple Messages, 1:1 chats store phone numbers or emails rather than contact names — if looking up a person by name finds no chat, check mac_contacts_search (if enabled) or ask for their phone/email.")
  }
  lines.push("The app asks the user for approval itself when a setting requires it. Still confirm details in chat before creating or changing anything the user did not clearly ask for.")
  lines.push("Reach these apps only through these tools, never with shell commands or scripts. If the user asks for an app or action that is currently off (such as Apple Messages / iMessage, Mail, Contacts, or Obsidian), do not say you cannot access it — concisely tell them which connector and permission to turn on in Profile → Connectors (and for Messages reading, note that Full Disk Access is also needed in macOS System Settings); don't look for another way in.")
  return lines.join("\n")
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback
  return Math.max(min, Math.min(max, n))
}

function truncate(text: string, max = MAX_TEXT_CHARS): string {
  const clean = text.trim()
  return clean.length > max ? `${clean.slice(0, max)}\n… (truncated)` : clean
}

export function parseIsoParts(iso: string): [string, string, string, string, string, string] {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (dateOnly) {
    const year = Number(dateOnly[1])
    const month = Number(dateOnly[2])
    const day = Number(dateOnly[3])
    const check = new Date(year, month - 1, day)
    if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) {
      throw new Error(`Invalid ISO date: ${iso}`)
    }
    return [String(year), String(month), String(day), "0", "0", "0"]
  }
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid ISO date: ${iso}`)
  return [
    String(date.getFullYear()),
    String(date.getMonth() + 1),
    String(date.getDate()),
    String(date.getHours()),
    String(date.getMinutes()),
    String(date.getSeconds()),
  ]
}

async function runAppleScript(script: string, argv: string[] = []): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error("Apple app connectors are only available on macOS.")
  }
  // Pass the script via `-e` with `stdin: "ignore"` instead of `stdin: new Response(script)`,
  // which triggers a Bun 1.3.9 libpas use-after-free crash when GC runs during concurrent spawns.
  const proc = Bun.spawn(["osascript", "-e", script, "--", ...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try { proc.kill() } catch { /* Already exited. */ }
  }, OSASCRIPT_TIMEOUT_MS)
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (timedOut) {
      throw new Error("macOS app timed out. If a permission prompt appeared, allow Automation access in System Settings → Privacy & Security → Automation.")
    }
    if (code !== 0) {
      const msg = stderr.trim() || `osascript exited with code ${code}`
      if (msg.includes("-1743") || /not authorized to send apple events/i.test(msg)) {
        throw new Error("macOS denied Automation access. Enable permission in System Settings → Privacy & Security → Automation for Noa Agent, then retry.")
      }
      throw new Error(msg)
    }
    return stdout.trim()
  } finally {
    clearTimeout(timer)
  }
}

const APPLESCRIPT_DATE_HELPER = `
on dateFromParts(y, m, d, hh, mm, ss)
  set dt to current date
  set day of dt to 1
  set year of dt to (y as integer)
  set month of dt to (m as integer)
  set day of dt to (d as integer)
  set hours of dt to (hh as integer)
  set minutes of dt to (mm as integer)
  set seconds of dt to (ss as integer)
  return dt
end dateFromParts
on pad2(n)
  if n < 10 then return "0" & (n as string)
  return n as string
end pad2
on isoFromDate(dt)
  set y to year of dt as integer
  set m to month of dt as integer
  set d to day of dt as integer
  set hh to hours of dt as integer
  set mm to minutes of dt as integer
  set ss to seconds of dt as integer
  return (y as string) & "-" & my pad2(m) & "-" & my pad2(d) & "T" & my pad2(hh) & ":" & my pad2(mm) & ":" & my pad2(ss)
end isoFromDate
`

function splitRecords(raw: string): string[][] {
  if (!raw) return []
  return raw.split(RS).filter(Boolean).map((row) => row.split(US))
}

async function calendarListEvents(args: Record<string, unknown>) {
  const daysBack = clampInt(args.daysBack, 0, 0, 30)
  const daysAhead = clampInt(args.daysAhead, 7, 1, 60)
  const calendarFilter = typeof args.calendar === "string" ? args.calendar.trim() : ""
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - daysBack)
  const end = new Date()
  end.setHours(23, 59, 59, 0)
  end.setDate(end.getDate() + daysAhead)

  const script = `${APPLESCRIPT_DATE_HELPER}
on run argv
  set startDt to my dateFromParts(item 1 of argv, item 2 of argv, item 3 of argv, item 4 of argv, item 5 of argv, item 6 of argv)
  set endDt to my dateFromParts(item 7 of argv, item 8 of argv, item 9 of argv, item 10 of argv, item 11 of argv, item 12 of argv)
  set calFilter to item 13 of argv
  set us to character id 31
  set rs to character id 30
  set out to ""
  tell application "Calendar"
    repeat with c in calendars
      set calName to name of c
      if calFilter is "" or calName is calFilter then
        set evs to (every event of c whose end date ≥ startDt and start date ≤ endDt)
        repeat with e in evs
          set sUid to ""
          try
            set sUid to uid of e
          end try
          set sTitle to ""
          try
            set sTitle to summary of e
          end try
          set sStart to my isoFromDate(start date of e)
          set sEnd to my isoFromDate(end date of e)
          set sLoc to ""
          try
            if location of e is not missing value then set sLoc to location of e
          end try
          set sDesc to ""
          try
            if description of e is not missing value then set sDesc to description of e
          end try
          set out to out & sUid & us & calName & us & sTitle & us & sStart & us & sEnd & us & sLoc & us & sDesc & rs
        end repeat
      end if
    end repeat
  end tell
  return out
end run`

  const raw = await runAppleScript(script, [
    ...parseIsoParts(start.toISOString()),
    ...parseIsoParts(end.toISOString()),
    calendarFilter,
  ])
  const events = splitRecords(raw).map(([uid, calendar, title, startDate, endDate, location, notes]) => ({
    ...(uid ? { uid } : {}),
    calendar,
    title,
    start: startDate,
    end: endDate,
    ...(location ? { location } : {}),
    ...(notes ? { notes: truncate(notes, 500) } : {}),
  }))
  return { count: events.length, events }
}

async function calendarCreateEvent(args: Record<string, unknown>) {
  const title = typeof args.title === "string" ? args.title.trim() : ""
  const startIso = typeof args.startIso === "string" ? args.startIso.trim() : ""
  const endIso = typeof args.endIso === "string" ? args.endIso.trim() : ""
  if (!title || !startIso || !endIso) throw new Error("title, startIso, and endIso are required.")
  const calendar = typeof args.calendar === "string" ? args.calendar.trim() : ""
  const location = typeof args.location === "string" ? args.location.trim() : ""
  const notes = typeof args.notes === "string" ? args.notes.trim() : ""

  const script = `${APPLESCRIPT_DATE_HELPER}
on run argv
  set evTitle to item 1 of argv
  set startDt to my dateFromParts(item 2 of argv, item 3 of argv, item 4 of argv, item 5 of argv, item 6 of argv, item 7 of argv)
  set endDt to my dateFromParts(item 8 of argv, item 9 of argv, item 10 of argv, item 11 of argv, item 12 of argv, item 13 of argv)
  set calName to item 14 of argv
  set evLoc to item 15 of argv
  set evNotes to item 16 of argv
  tell application "Calendar"
    if calName is not "" then
      set targetCal to first calendar whose name is calName
    else
      set targetCal to first calendar whose writable is true
    end if
    set props to {summary:evTitle, start date:startDt, end date:endDt}
    if evLoc is not "" then set props to props & {location:evLoc}
    if evNotes is not "" then set props to props & {description:evNotes}
    make new event at end of events of targetCal with properties props
    return name of targetCal
  end tell
end run`

  const targetCal = await runAppleScript(script, [
    title,
    ...parseIsoParts(startIso),
    ...parseIsoParts(endIso),
    calendar,
    location,
    notes,
  ])
  return { ok: true, calendar: targetCal, title, startIso, endIso }
}

async function calendarUpdateEvent(args: Record<string, unknown>) {
  const uid = typeof args.uid === "string" ? args.uid.trim() : ""
  if (!uid) throw new Error("uid is required.")
  const calendar = typeof args.calendar === "string" ? args.calendar.trim() : ""
  const hasTitle = typeof args.title === "string" && args.title.trim().length > 0 ? "1" : "0"
  const title = typeof args.title === "string" ? args.title.trim() : ""
  const startIso = typeof args.startIso === "string" ? args.startIso.trim() : ""
  const endIso = typeof args.endIso === "string" ? args.endIso.trim() : ""
  const hasStart = startIso ? "1" : "0"
  const hasEnd = endIso ? "1" : "0"
  const startParts = startIso ? parseIsoParts(startIso) : ["2000", "1", "1", "0", "0", "0"]
  const endParts = endIso ? parseIsoParts(endIso) : ["2000", "1", "1", "0", "0", "0"]
  if (startIso && endIso) {
    const startMs = new Date(Number(startParts[0]), Number(startParts[1]) - 1, Number(startParts[2]), Number(startParts[3]), Number(startParts[4]), Number(startParts[5])).getTime()
    const endMs = new Date(Number(endParts[0]), Number(endParts[1]) - 1, Number(endParts[2]), Number(endParts[3]), Number(endParts[4]), Number(endParts[5])).getTime()
    if (startMs > endMs) throw new Error("startIso must be earlier than or equal to endIso.")
  }
  const hasLoc = typeof args.location === "string" ? "1" : "0"
  const location = typeof args.location === "string" ? args.location.trim() : ""
  const hasNotes = typeof args.notes === "string" ? "1" : "0"
  const notes = typeof args.notes === "string" ? args.notes.trim() : ""

  const script = `${APPLESCRIPT_DATE_HELPER}
on run argv
  set targetUid to item 1 of argv
  set calFilter to item 2 of argv
  set hasTitle to item 3 of argv
  set evTitle to item 4 of argv
  set hasStart to item 5 of argv
  set startDt to my dateFromParts(item 6 of argv, item 7 of argv, item 8 of argv, item 9 of argv, item 10 of argv, item 11 of argv)
  set hasEnd to item 12 of argv
  set endDt to my dateFromParts(item 13 of argv, item 14 of argv, item 15 of argv, item 16 of argv, item 17 of argv, item 18 of argv)
  set hasLoc to item 19 of argv
  set evLoc to item 20 of argv
  set hasNotes to item 21 of argv
  set evNotes to item 22 of argv
  tell application "Calendar"
    repeat with c in calendars
      if calFilter is "" or name of c is calFilter then
        set matches to (every event of c whose uid is targetUid)
        if (count of matches) > 0 then
          set e to item 1 of matches
          if hasTitle is "1" then set summary of e to evTitle
          if hasStart is "1" then set start date of e to startDt
          if hasEnd is "1" then set end date of e to endDt
          if hasLoc is "1" then set location of e to evLoc
          if hasNotes is "1" then set description of e to evNotes
          return name of c
        end if
      end if
    end repeat
  end tell
  error "Calendar event not found."
end run`

  const targetCal = await runAppleScript(script, [
    uid, calendar, hasTitle, title, hasStart, ...startParts, hasEnd, ...endParts, hasLoc, location, hasNotes, notes,
  ])
  return { ok: true, uid, calendar: targetCal }
}

async function calendarDeleteEvent(args: Record<string, unknown>) {
  const uid = typeof args.uid === "string" ? args.uid.trim() : ""
  if (!uid) throw new Error("uid is required.")
  const calendar = typeof args.calendar === "string" ? args.calendar.trim() : ""
  const script = `
on run argv
  set targetUid to item 1 of argv
  set calFilter to item 2 of argv
  tell application "Calendar"
    repeat with c in calendars
      if calFilter is "" or name of c is calFilter then
        set matches to (every event of c whose uid is targetUid)
        if (count of matches) > 0 then
          set calName to name of c
          delete (item 1 of matches)
          return calName
        end if
      end if
    end repeat
  end tell
  error "Calendar event not found."
end run`

  const targetCal = await runAppleScript(script, [uid, calendar])
  return { ok: true, uid, calendar: targetCal, deleted: true }
}

async function remindersList(args: Record<string, unknown>) {
  const listFilter = typeof args.list === "string" ? args.list.trim() : ""
  const limit = clampInt(args.limit, 50, 1, 100)
  const script = `${APPLESCRIPT_DATE_HELPER}
on run argv
  set listFilter to item 1 of argv
  set maxItems to (item 2 of argv) as integer
  set us to character id 31
  set rs to character id 30
  set out to ""
  set n to 0
  tell application "Reminders"
    repeat with l in lists
      set lName to name of l
      if listFilter is "" or lName is listFilter then
        set rems to (every reminder of l whose completed is false)
        repeat with r in rems
          if n ≥ maxItems then exit repeat
          set rId to ""
          try
            set rId to (id of r) as string
          end try
          set rName to name of r
          set rDue to ""
          try
            if due date of r is not missing value then set rDue to my isoFromDate(due date of r)
          end try
          set rBody to ""
          try
            if body of r is not missing value then set rBody to body of r
          end try
          set out to out & rId & us & lName & us & rName & us & rDue & us & rBody & rs
          set n to n + 1
        end repeat
      end if
      if n ≥ maxItems then exit repeat
    end repeat
  end tell
  return out
end run`

  const raw = await runAppleScript(script, [listFilter, String(limit)])
  const reminders = splitRecords(raw).map(([id, list, title, due, notes]) => ({
    ...(id ? { id } : {}),
    list,
    title,
    ...(due ? { due } : {}),
    ...(notes ? { notes: truncate(notes, 400) } : {}),
  }))
  return { count: reminders.length, reminders }
}

async function remindersCreate(args: Record<string, unknown>) {
  const title = typeof args.title === "string" ? args.title.trim() : ""
  if (!title) throw new Error("title is required.")
  const list = typeof args.list === "string" ? args.list.trim() : ""
  const notes = typeof args.notes === "string" ? args.notes.trim() : ""
  const dueIso = typeof args.dueIso === "string" ? args.dueIso.trim() : ""
  const hasDue = dueIso ? "1" : "0"
  const dueParts = dueIso ? parseIsoParts(dueIso) : ["2000", "1", "1", "0", "0", "0"]

  const script = `${APPLESCRIPT_DATE_HELPER}
on run argv
  set rTitle to item 1 of argv
  set listName to item 2 of argv
  set rNotes to item 3 of argv
  set hasDue to item 4 of argv
  set dueDt to my dateFromParts(item 5 of argv, item 6 of argv, item 7 of argv, item 8 of argv, item 9 of argv, item 10 of argv)
  tell application "Reminders"
    if listName is not "" then
      set targetList to first list whose name is listName
    else
      set targetList to default list
    end if
    set props to {name:rTitle}
    if rNotes is not "" then set props to props & {body:rNotes}
    if hasDue is "1" then set props to props & {due date:dueDt}
    make new reminder at end of reminders of targetList with properties props
    return name of targetList
  end tell
end run`

  const targetList = await runAppleScript(script, [title, list, notes, hasDue, ...dueParts])
  return { ok: true, list: targetList, title, ...(dueIso ? { dueIso } : {}) }
}

async function remindersComplete(args: Record<string, unknown>) {
  const id = typeof args.id === "string" ? args.id.trim() : ""
  const title = typeof args.title === "string" ? args.title.trim() : ""
  if (!id && !title) throw new Error("id or title is required.")
  const list = typeof args.list === "string" ? args.list.trim() : ""
  const script = `
on run argv
  set targetId to item 1 of argv
  set rTitle to item 2 of argv
  set listName to item 3 of argv
  tell application "Reminders"
    repeat with l in lists
      if listName is "" or name of l is listName then
        if targetId is not "" then
          set matches to (every reminder of l whose completed is false and id is targetId)
        else
          set matches to (every reminder of l whose completed is false and name is rTitle)
        end if
        if (count of matches) > 0 then
          set completed of (item 1 of matches) to true
          return name of l
        end if
      end if
    end repeat
  end tell
  error "No matching incomplete reminder found."
end run`

  const targetList = await runAppleScript(script, [id, title, list])
  return { ok: true, list: targetList, ...(id ? { id } : {}), ...(title ? { title } : {}), completed: true }
}

async function remindersUpdate(args: Record<string, unknown>) {
  const id = typeof args.id === "string" ? args.id.trim() : ""
  const title = typeof args.title === "string" ? args.title.trim() : ""
  if (!id && !title) throw new Error("id or title is required.")
  const list = typeof args.list === "string" ? args.list.trim() : ""
  const hasNewTitle = typeof args.newTitle === "string" && args.newTitle.trim().length > 0 ? "1" : "0"
  const newTitle = typeof args.newTitle === "string" ? args.newTitle.trim() : ""
  const dueIso = typeof args.dueIso === "string" ? args.dueIso.trim() : ""
  const hasDue = dueIso ? "1" : "0"
  const dueParts = dueIso ? parseIsoParts(dueIso) : ["2000", "1", "1", "0", "0", "0"]
  const hasNotes = typeof args.notes === "string" ? "1" : "0"
  const notes = typeof args.notes === "string" ? args.notes.trim() : ""

  const script = `${APPLESCRIPT_DATE_HELPER}
on run argv
  set targetId to item 1 of argv
  set rTitle to item 2 of argv
  set listName to item 3 of argv
  set hasNewTitle to item 4 of argv
  set nextTitle to item 5 of argv
  set hasDue to item 6 of argv
  set dueDt to my dateFromParts(item 7 of argv, item 8 of argv, item 9 of argv, item 10 of argv, item 11 of argv, item 12 of argv)
  set hasNotes to item 13 of argv
  set rNotes to item 14 of argv
  tell application "Reminders"
    repeat with l in lists
      if listName is "" or name of l is listName then
        if targetId is not "" then
          set matches to (every reminder of l whose completed is false and id is targetId)
        else
          set matches to (every reminder of l whose completed is false and name is rTitle)
        end if
        if (count of matches) > 0 then
          set r to item 1 of matches
          if hasNewTitle is "1" then set name of r to nextTitle
          if hasDue is "1" then set due date of r to dueDt
          if hasNotes is "1" then set body of r to rNotes
          return name of l
        end if
      end if
    end repeat
  end tell
  error "No matching incomplete reminder found."
end run`

  const targetList = await runAppleScript(script, [id, title, list, hasNewTitle, newTitle, hasDue, ...dueParts, hasNotes, notes])
  return { ok: true, list: targetList, ...(id ? { id } : {}), ...(newTitle ? { title: newTitle } : title ? { title } : {}) }
}

async function notesSearch(args: Record<string, unknown>) {
  const query = typeof args.query === "string" ? args.query.trim() : ""
  const limit = clampInt(args.limit, 20, 1, 50)
  const script = `
on run argv
  set q to item 1 of argv
  set maxItems to (item 2 of argv) as integer
  set us to character id 31
  set rs to character id 30
  set out to ""
  set n to 0
  tell application "Notes"
    repeat with f in folders
      set fName to name of f
      if fName is not "Recently Deleted" then
        if q is "" then
          set folderNotes to notes of f
        else
          set folderNotes to (every note of f whose name contains q or plaintext contains q)
        end if
        repeat with nt in folderNotes
          if n ≥ maxItems then exit repeat
          set nId to ""
          try
            set nId to (id of nt) as string
          end try
          set nTitle to name of nt
          set nMod to (modification date of nt) as string
          set snippet to plaintext of nt
          if (length of snippet) > 220 then set snippet to text 1 thru 220 of snippet
          set out to out & nId & us & fName & us & nTitle & us & nMod & us & snippet & rs
          set n to n + 1
        end repeat
      end if
      if n ≥ maxItems then exit repeat
    end repeat
  end tell
  return out
end run`

  const raw = await runAppleScript(script, [query, String(limit)])
  const notes = splitRecords(raw).map(([id, folder, title, modifiedAt, snippet]) => ({
    ...(id ? { id } : {}),
    folder,
    title,
    modifiedAt,
    snippet: snippet?.trim() ?? "",
  }))
  return { count: notes.length, notes }
}

async function notesRead(args: Record<string, unknown>) {
  const id = typeof args.id === "string" ? args.id.trim() : ""
  const title = typeof args.title === "string" ? args.title.trim() : ""
  if (!id && !title) throw new Error("id or title is required.")
  const folder = typeof args.folder === "string" ? args.folder.trim() : ""
  const script = `
on run argv
  set targetId to item 1 of argv
  set nTitle to item 2 of argv
  set folderName to item 3 of argv
  set us to character id 31
  tell application "Notes"
    repeat with f in folders
      if name of f is not "Recently Deleted" and (folderName is "" or name of f is folderName) then
        if targetId is not "" then
          set matches to (every note of f whose id is targetId)
        else
          set matches to (every note of f whose name is nTitle)
        end if
        if (count of matches) > 0 then
          set nt to item 1 of matches
          set nId to ""
          try
            set nId to (id of nt) as string
          end try
          return nId & us & (name of f) & us & (name of nt) & us & ((modification date of nt) as string) & us & (plaintext of nt)
        end if
      end if
    end repeat
  end tell
  error "Note not found."
end run`

  const raw = await runAppleScript(script, [id, title, folder])
  const [nId, fName, nTitle, modifiedAt, body = ""] = raw.split(US)
  return { ...(nId ? { id: nId } : {}), folder: fName, title: nTitle, modifiedAt, content: truncate(body) }
}

async function notesCreate(args: Record<string, unknown>) {
  const title = typeof args.title === "string" ? args.title.trim() : ""
  const body = typeof args.body === "string" ? args.body : ""
  if (!title) throw new Error("title is required.")
  const folder = typeof args.folder === "string" ? args.folder.trim() : ""
  const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  const html = `<h1>${escapeHtml(title)}</h1><div>${escapeHtml(body).replace(/\r?\n/g, "<br>")}</div>`

  const script = `
on run argv
  set folderName to item 1 of argv
  set htmlBody to item 2 of argv
  tell application "Notes"
    if folderName is not "" then
      set targetFolder to first folder whose name is folderName
      make new note at targetFolder with properties {body:htmlBody}
      return name of targetFolder
    else
      make new note with properties {body:htmlBody}
      return "Notes"
    end if
  end tell
end run`

  const targetFolder = await runAppleScript(script, [folder, html])
  return { ok: true, folder: targetFolder, title }
}

async function notesAppend(args: Record<string, unknown>) {
  const id = typeof args.id === "string" ? args.id.trim() : ""
  const title = typeof args.title === "string" ? args.title.trim() : ""
  const content = typeof args.content === "string" ? args.content : ""
  if ((!id && !title) || !content.trim()) throw new Error("id or title, and content, are required.")
  const folder = typeof args.folder === "string" ? args.folder.trim() : ""
  const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  const htmlChunk = `<div><br>${escapeHtml(content).replace(/\r?\n/g, "<br>")}</div>`

  const script = `
on run argv
  set targetId to item 1 of argv
  set nTitle to item 2 of argv
  set folderName to item 3 of argv
  set chunk to item 4 of argv
  set us to character id 31
  tell application "Notes"
    repeat with f in folders
      if name of f is not "Recently Deleted" and (folderName is "" or name of f is folderName) then
        if targetId is not "" then
          set matches to (every note of f whose id is targetId)
        else
          set matches to (every note of f whose name is nTitle)
        end if
        if (count of matches) > 0 then
          set nt to item 1 of matches
          set body of nt to (body of nt) & chunk
          return (name of f) & us & (name of nt)
        end if
      end if
    end repeat
  end tell
  error "Note not found."
end run`

  const raw = await runAppleScript(script, [id, title, folder, htmlChunk])
  const [targetFolder, resolvedTitle] = raw.split(US)
  return { ok: true, ...(id ? { id } : {}), folder: targetFolder, title: resolvedTitle || title, appended: true }
}

const EMAIL_ADDR_RE = /^[^\s<>@,;:"()[\]\\]+@[^\s<>@,;:"()[\]\\]+$/
const HEADER_CTRL_RE = /[\p{Cc}\u2028\u2029]/u

export function validateEmailAddress(value: string, field: string): string {
  const trimmed = value.trim()
  if (!trimmed || HEADER_CTRL_RE.test(trimmed) || !EMAIL_ADDR_RE.test(trimmed)) {
    throw new Error(`Invalid ${field} email address.`)
  }
  return trimmed
}

async function mailAccounts() {
  const script = `
on run argv
  set us to character id 31
  set rs to character id 30
  set out to ""
  tell application "Mail"
    repeat with a in accounts
      if enabled of a is true then
        set aName to name of a
        set addrs to email addresses of a
        set addrList to ""
        repeat with addr in addrs
          if addrList is not "" then set addrList to addrList & ","
          set addrList to addrList & (addr as string)
        end repeat
        set out to out & aName & us & addrList & rs
      end if
    end repeat
  end tell
  return out
end run`

  const raw = await runAppleScript(script)
  const accounts = splitRecords(raw).map(([name, addrs = ""]) => ({
    name,
    emails: addrs.split(",").map((item) => item.trim()).filter(Boolean),
  }))
  return { count: accounts.length, accounts }
}

async function mailList(args: Record<string, unknown>) {
  const query = typeof args.query === "string" ? args.query.trim() : ""
  const unreadOnly = args.unreadOnly === true ? "1" : "0"
  const limit = clampInt(args.limit, 20, 1, 50)
  const script = `
on run argv
  set q to item 1 of argv
  set unreadOnly to item 2 of argv
  set maxItems to (item 3 of argv) as integer
  set us to character id 31
  set rs to character id 30
  set out to ""
  set n to 0
  tell application "Mail"
    if unreadOnly is "1" then
      set msgs to (every message of inbox whose read status is false)
    else
      set msgs to messages of inbox
    end if
    set totalCount to count of msgs
    if totalCount > 200 then set totalCount to 200
    repeat with i from 1 to totalCount
      if n ≥ maxItems then exit repeat
      set m to item i of msgs
      set mSubj to subject of m
      set mSender to sender of m
      set matched to (q is "")
      if not matched then
        ignoring case
          if mSubj contains q or mSender contains q then set matched to true
        end ignoring
      end if
      if matched then
        set isRead to read status of m
        set mId to (id of m) as string
        set mDate to (date received of m) as string
        set out to out & mId & us & mSubj & us & mSender & us & mDate & us & (isRead as string) & rs
        set n to n + 1
      end if
    end repeat
  end tell
  return out
end run`

  const raw = await runAppleScript(script, [query, unreadOnly, String(limit)])
  const messages = splitRecords(raw).map(([id, subject, sender, date, read]) => ({
    id,
    subject,
    sender,
    date,
    unread: read === "false",
  }))
  return { count: messages.length, messages }
}

// Unread inbox messages for mail-triggered tasks; undefined when Mail reading is off or Mail is not open,
// so polling never launches Mail.
export async function unreadInboxForTriggers(): Promise<{ id: string; subject: string; sender: string; date: string }[] | undefined> {
  if (process.platform !== "darwin" || readMacConnectors().mail.read === "off") return undefined
  if ((await runAppleScript(`return application "Mail" is running`)).trim() !== "true") return undefined
  return (await mailList({ unreadOnly: true, limit: 50 })).messages.flatMap(({ id, subject, sender, date }) => id ? [{ id, subject: subject ?? "", sender: sender ?? "", date: date ?? "" }] : [])
}

async function mailRead(args: Record<string, unknown>) {
  const messageId = typeof args.messageId === "string" ? args.messageId.trim() : ""
  const subject = typeof args.subject === "string" ? args.subject.trim() : ""
  if (!messageId && !subject) throw new Error("messageId or subject is required.")
  if (messageId && !/^\d+$/.test(messageId)) throw new Error("messageId must be a numeric id.")
  const script = `
on run argv
  set targetId to item 1 of argv
  set targetSubj to item 2 of argv
  set us to character id 31
  tell application "Mail"
    if targetId is not "" then
      set matches to (every message of inbox whose id is (targetId as integer))
    else
      set matches to (every message of inbox whose subject is targetSubj)
    end if
    if (count of matches) is 0 then error "Message not found in inbox."
    set m to item 1 of matches
    return ((id of m) as string) & us & (subject of m) & us & (sender of m) & us & ((date received of m) as string) & us & (content of m)
  end tell
end run`

  const raw = await runAppleScript(script, [messageId, subject])
  const [id, mSubj, sender, date, body = ""] = raw.split(US)
  return { id, subject: mSubj, sender, date, content: truncate(body) }
}

async function mailDraft(args: Record<string, unknown>) {
  const replyToMessageId = typeof args.replyToMessageId === "string" ? args.replyToMessageId.trim() : ""
  const rawTo = typeof args.to === "string" ? args.to.trim() : ""
  const subject = typeof args.subject === "string" ? args.subject.trim() : ""
  const body = typeof args.body === "string" ? args.body : ""
  const rawCc = typeof args.cc === "string" ? args.cc.trim() : ""
  const rawFrom = typeof args.from === "string" ? args.from.trim() : ""

  if (replyToMessageId && !/^\d+$/.test(replyToMessageId)) {
    throw new Error("replyToMessageId must be a numeric id.")
  }
  if (!replyToMessageId && (!rawTo || !subject)) {
    throw new Error("to and subject are required unless replyToMessageId is set.")
  }
  if (HEADER_CTRL_RE.test(subject)) throw new Error("subject contains invalid control characters.")
  const to = rawTo ? validateEmailAddress(rawTo, "to") : ""
  const cc = rawCc ? validateEmailAddress(rawCc, "cc") : ""
  const from = rawFrom ? validateEmailAddress(rawFrom, "from") : ""

  const script = replyToMessageId
    ? `
on run argv
  set targetId to item 1 of argv
  set msgBody to item 2 of argv
  set ccAddr to item 3 of argv
  set fromAddr to item 4 of argv
  tell application "Mail"
    if (count of accounts) is 0 then error "No email accounts are configured in Apple Mail."
    set matches to (every message of inbox whose id is (targetId as integer))
    if (count of matches) is 0 then error "Message not found in inbox."
    set orig to item 1 of matches
    set newMsg to reply orig with opening window
    if fromAddr is not "" then set sender of newMsg to fromAddr
    if ccAddr is not "" then
      tell newMsg to make new cc recipient at end of cc recipients with properties {address:ccAddr}
    end if
    if msgBody is not "" then
      set existingBody to ""
      try
        set existingBody to content of newMsg
      end try
      set content of newMsg to msgBody & linefeed & linefeed & existingBody
      set written to ""
      try
        set written to content of newMsg
      end try
      if written is "" or (length of written) ≤ (length of existingBody) then error "Apple Mail did not keep the reply draft body. Offer to create a fresh draft instead."
    end if
    activate
    return subject of newMsg
  end tell
end run`
    : `
on run argv
  set toAddr to item 1 of argv
  set subj to item 2 of argv
  set msgBody to item 3 of argv
  set ccAddr to item 4 of argv
  set fromAddr to item 5 of argv
  tell application "Mail"
    if (count of accounts) is 0 then error "No email accounts are configured in Apple Mail."
    set newMsg to make new outgoing message with properties {subject:subj, content:msgBody, visible:true}
    if fromAddr is not "" then set sender of newMsg to fromAddr
    tell newMsg
      make new to recipient at end of to recipients with properties {address:toAddr}
      if ccAddr is not "" then
        make new cc recipient at end of cc recipients with properties {address:ccAddr}
      end if
    end tell
    if msgBody is not "" then
      set written to ""
      try
        set written to content of newMsg
      end try
      if written is "" then error "Apple Mail did not keep the draft body. Tell the user so they can paste the text manually."
    end if
    activate
    return subj
  end tell
end run`

  const finalSubject = replyToMessageId
    ? await runAppleScript(script, [replyToMessageId, body, cc, from])
    : await runAppleScript(script, [to, subject, body, cc, from])
  return {
    ok: true,
    status: "draft_opened",
    ...(replyToMessageId ? { replyToMessageId } : { to }),
    subject: finalSubject || subject,
    ...(from ? { from } : {}),
    note: "Draft opened in Apple Mail. It has NOT been sent.",
  }
}

const APPLE_EPOCH_OFFSET_SEC = 978_307_200
const MAX_MESSAGE_SEND_CHARS = 4_000
const MAX_MESSAGES_SEARCH_SCAN = 5_000
const NS_STRING_MARKERS = [Buffer.from("NSString"), Buffer.from("NSMutableString")]
const BPLIST_HEADER = Buffer.from("bplist00")
const TYPEDSTREAM_END = Buffer.from([0x86, 0x84])
const NON_TAPBACK_FILTER = "(m.associated_message_type IS NULL OR m.associated_message_type < 2000 OR m.associated_message_type > 3006)"

export function appleDateToIso(raw: number | bigint | null | undefined): string {
  const n = typeof raw === "bigint" ? Number(raw) : typeof raw === "number" ? raw : 0
  if (!Number.isFinite(n) || n <= 0) return ""
  const seconds = n > 1e12 ? n / 1e9 : n
  return new Date((seconds + APPLE_EPOCH_OFFSET_SEC) * 1000).toISOString()
}

function readUIntBE(buf: Buffer, offset: number, size: number): number {
  let value = 0
  for (let i = 0; i < size; i++) value = value * 256 + buf[offset + i]!
  return value
}

// Pure-JS binary plist (bplist00) extractor for NSKeyedArchiver NS.string entries — zero subprocesses.
function decodeKeyedArchiverPlist(buf: Buffer): string {
  if (buf.length < 40) return ""
  const trailer = buf.length - 32
  const offsetSize = buf[trailer + 6]!
  const refSize = buf[trailer + 7]!
  if (![1, 2, 4, 8].includes(offsetSize) || ![1, 2, 4, 8].includes(refSize)) return ""
  const numObjects = readUIntBE(buf, trailer + 8, 8)
  const offsetTableStart = readUIntBE(buf, trailer + 24, 8)
  if (!Number.isSafeInteger(numObjects) || numObjects <= 0 || numObjects > 100_000) return ""
  if (offsetTableStart < 8 || offsetTableStart + numObjects * offsetSize > trailer) return ""

  const offsetOf = (idx: number): number => {
    if (idx < 0 || idx >= numObjects) return -1
    const off = readUIntBE(buf, offsetTableStart + idx * offsetSize, offsetSize)
    return off >= 8 && off < offsetTableStart ? off : -1
  }

  const readCount = (off: number, info: number): { count: number; dataStart: number } | null => {
    if (info < 0x0f) return { count: info, dataStart: off + 1 }
    if (off + 2 > offsetTableStart) return null
    const sizeMarker = buf[off + 1]!
    if ((sizeMarker >> 4) !== 0x1) return null
    const intBytes = 1 << (sizeMarker & 0x0f)
    if (intBytes > 8 || off + 2 + intBytes > offsetTableStart) return null
    return { count: readUIntBE(buf, off + 2, intBytes), dataStart: off + 2 + intBytes }
  }

  const readStringAt = (idx: number): string | null => {
    const off = offsetOf(idx)
    if (off === -1) return null
    const marker = buf[off]!
    const type = marker >> 4
    if (type !== 0x5 && type !== 0x6) return null
    const lenInfo = readCount(off, marker & 0x0f)
    if (!lenInfo) return null
    const byteLen = type === 0x6 ? lenInfo.count * 2 : lenInfo.count
    if (lenInfo.dataStart + byteLen > offsetTableStart) return null
    if (type === 0x5) return buf.subarray(lenInfo.dataStart, lenInfo.dataStart + byteLen).toString("latin1")
    // UTF-16BE -> swap pairs to decode via Node/Bun utf16le
    const swapped = Buffer.allocUnsafe(byteLen)
    for (let i = 0; i < byteLen; i += 2) {
      swapped[i] = buf[lenInfo.dataStart + i + 1]!
      swapped[i + 1] = buf[lenInfo.dataStart + i]!
    }
    return swapped.toString("utf16le")
  }

  for (let i = 0; i < numObjects; i++) {
    const off = offsetOf(i)
    if (off === -1) continue
    const marker = buf[off]!
    if ((marker >> 4) !== 0xd) continue // Dictionary
    const countInfo = readCount(off, marker & 0x0f)
    if (!countInfo) continue
    const { count, dataStart } = countInfo
    if (dataStart + count * 2 * refSize > offsetTableStart) continue
    for (let k = 0; k < count; k++) {
      const keyRef = readUIntBE(buf, dataStart + k * refSize, refSize)
      if (readStringAt(keyRef) !== "NS.string") continue
      const valRef = readUIntBE(buf, dataStart + (count + k) * refSize, refSize)
      const val = readStringAt(valRef)
      if (val) {
        const clean = val.replace(/\uFFFC/g, "").trim()
        if (clean) return clean
      }
    }
  }
  return ""
}

// macOS Ventura+ stores many message bodies as an NSAttributedString typedstream (or NSKeyedArchiver bplist) in attributedBody.
export function decodeAttributedBody(blob: Uint8Array | Buffer | null | undefined): string {
  if (!blob || !blob.length) return ""
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob)
  if (buf.length >= BPLIST_HEADER.length && buf.subarray(0, BPLIST_HEADER.length).equals(BPLIST_HEADER)) {
    return decodeKeyedArchiverPlist(buf)
  }
  for (const marker of NS_STRING_MARKERS) {
    let searchFrom = 0
    while (searchFrom < buf.length) {
      const idx = buf.indexOf(marker, searchFrom)
      if (idx === -1) break
      const markerEnd = idx + marker.length
      searchFrom = markerEnd
      const plusIdx = buf.indexOf(0x2b, markerEnd)
      if (plusIdx === -1 || plusIdx - markerEnd > 16 || plusIdx + 1 >= buf.length) continue
      const lenByte = buf[plusIdx + 1]!
      let length = 0
      let start = plusIdx + 2
      if (lenByte < 0x80) {
        length = lenByte
      } else if (lenByte === 0x81 && plusIdx + 3 < buf.length) {
        length = buf.readUInt16LE(plusIdx + 2)
        start = plusIdx + 4
      } else if (lenByte === 0x82 && plusIdx + 5 < buf.length) {
        length = buf.readUInt32LE(plusIdx + 2)
        start = plusIdx + 6
      }
      if (length > 0 && start + length <= buf.length) {
        const decoded = buf.subarray(start, start + length).toString("utf8").replace(/\uFFFC/g, "").trim()
        if (decoded) return decoded
      }
      // Fallback: scan up to the typedstream object end marker (0x86 0x84) when length encoding differs.
      const endIdx = buf.indexOf(TYPEDSTREAM_END, plusIdx + 2)
      if (endIdx !== -1 && endIdx > plusIdx + 2) {
        const fallback = buf.subarray(plusIdx + 2, endIdx).toString("utf8").replace(/\uFFFC/g, "").trim()
        if (fallback) return fallback
      }
    }
  }
  return ""
}

interface MessagesDbSchema {
  hasDateRetracted: boolean
  hasItemType: boolean
  hasBalloon: boolean
  hasRecoverable: boolean
}

function inspectMessagesSchema(db: Database): MessagesDbSchema {
  const cols = new Set(
    (db.query("PRAGMA table_info(message)").all() as Array<{ name: string }>).map((row) => row.name),
  )
  const recoverable = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_recoverable_message_join'").get()
  return {
    hasDateRetracted: cols.has("date_retracted"),
    hasItemType: cols.has("item_type"),
    hasBalloon: cols.has("balloon_bundle_id"),
    hasRecoverable: Boolean(recoverable),
  }
}

function baseMessageConditions(schema: MessagesDbSchema): string[] {
  const conditions = [NON_TAPBACK_FILTER]
  if (schema.hasItemType) conditions.push("COALESCE(m.item_type, 0) = 0")
  if (schema.hasRecoverable) {
    conditions.push("(NOT EXISTS (SELECT 1 FROM chat_recoverable_message_join r WHERE r.message_id = m.ROWID) OR EXISTS (SELECT 1 FROM chat_message_join a WHERE a.message_id = m.ROWID))")
  }
  return conditions
}

function defaultMessagesDbPath(): string {
  return join(homedir(), "Library", "Messages", "chat.db")
}

function openMessagesDb(dbPath = defaultMessagesDbPath()): Database {
  if (!existsSync(dbPath)) {
    throw new Error("Apple Messages database not found at ~/Library/Messages/chat.db.")
  }
  try {
    return new Database(dbPath, { readonly: true })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (/EPERM|EACCES|unable to open|authorization denied|operation not permitted/i.test(msg)) {
      throw new Error("macOS denied access to ~/Library/Messages/chat.db. Grant Full Disk Access to Noa Agent in System Settings → Privacy & Security → Full Disk Access, then restart Noa and retry.")
    }
    throw error
  }
}

function messageBodyOf(text: string | null, attributedBody: Uint8Array | Buffer | null): string {
  const plain = typeof text === "string" ? text.replace(/\uFFFC/g, "").trim() : ""
  return plain || decodeAttributedBody(attributedBody)
}

const NORM_APPLE_DATE_EXPR = "(CASE WHEN m.date > 1000000000000 THEN m.date ELSE m.date * 1000000000 END)"
const MAX_MESSAGES_SCOPED_SEARCH_SCAN = 20_000

function appleCutoffNs(daysBack: unknown): number | undefined {
  if (typeof daysBack !== "number" || !Number.isFinite(daysBack) || daysBack <= 0) return undefined
  const clamped = Math.min(365, daysBack)
  return Math.floor((Date.now() / 1000 - clamped * 86_400 - APPLE_EPOCH_OFFSET_SEC) * 1e9)
}

function parseIsoToAppleNs(raw: unknown, endOfDay: boolean): number | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined
  const trimmed = raw.trim()
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
  let ms: number
  if (dateOnly) {
    const [y, m, d] = parseIsoParts(trimmed).map(Number)
    ms = endOfDay
      ? new Date(y!, m! - 1, d!, 23, 59, 59, 999).getTime()
      : new Date(y!, m! - 1, d!, 0, 0, 0, 0).getTime()
  } else {
    ms = new Date(trimmed).getTime()
    if (Number.isNaN(ms)) throw new Error(`Invalid ISO date: ${trimmed}`)
  }
  return Math.floor((ms / 1000 - APPLE_EPOCH_OFFSET_SEC) * 1e9)
}

function parseMessageIdCursor(raw: unknown, field: string): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined
  const str = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : ""
  if (!/^\d+$/.test(str)) throw new Error(`${field} must be a numeric message id.`)
  const n = Number(str)
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${field} must be a positive integer.`)
  return n
}

export function messagesListChats(args: Record<string, unknown>, dbPath = defaultMessagesDbPath()) {
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : ""
  const limit = clampInt(args.limit, 20, 1, 50)
  const db = openMessagesDb(dbPath)
  try {
    const schema = inspectMessagesSchema(db)
    const msgFilter = baseMessageConditions(schema).join(" AND ")
    const rows = db.query(`
      SELECT
        c.ROWID AS rowId,
        c.guid AS chatId,
        COALESCE(c.display_name, '') AS displayName,
        COALESCE(c.chat_identifier, '') AS identifier,
        COALESCE(c.service_name, '') AS service,
        (
          SELECT GROUP_CONCAT(h.id, ',')
          FROM chat_handle_join chj
          JOIN handle h ON h.ROWID = chj.handle_id
          WHERE chj.chat_id = c.ROWID
        ) AS participants,
        (
          SELECT MAX(CASE WHEN m.date > 1000000000000 THEN m.date ELSE m.date * 1000000000 END)
          FROM chat_message_join cmj
          JOIN message m ON m.ROWID = cmj.message_id
          WHERE cmj.chat_id = c.ROWID AND ${msgFilter}
        ) AS lastDate,
        (
          SELECT m.text
          FROM chat_message_join cmj
          JOIN message m ON m.ROWID = cmj.message_id
          WHERE cmj.chat_id = c.ROWID AND ${msgFilter}
          ORDER BY m.date DESC, m.ROWID DESC
          LIMIT 1
        ) AS lastText,
        (
          SELECT m.attributedBody
          FROM chat_message_join cmj
          JOIN message m ON m.ROWID = cmj.message_id
          WHERE cmj.chat_id = c.ROWID AND ${msgFilter}
          ORDER BY m.date DESC, m.ROWID DESC
          LIMIT 1
        ) AS lastAttributedBody
      FROM chat c
      ORDER BY lastDate DESC NULLS LAST, c.ROWID DESC
      LIMIT 300
    `).all() as Array<{
      rowId: number
      chatId: string
      displayName: string
      identifier: string
      service: string
      participants: string | null
      lastDate: number | null
      lastText: string | null
      lastAttributedBody: Uint8Array | null
    }>

    const chats = []
    for (const row of rows) {
      const participants = (row.participants ?? "").split(",").map((p) => p.trim()).filter(Boolean)
      const haystack = `${row.displayName}\n${row.identifier}\n${participants.join("\n")}`.toLowerCase()
      if (query && !haystack.includes(query)) continue
      const snippet = truncate(messageBodyOf(row.lastText, row.lastAttributedBody).replace(/\s+/g, " "), 200)
      chats.push({
        chatId: row.chatId,
        ...(row.displayName ? { displayName: row.displayName } : {}),
        identifier: row.identifier,
        service: row.service || "iMessage",
        participants,
        isGroup: participants.length > 1 || row.chatId.includes(";+;"),
        ...(row.lastDate ? { lastMessageAt: appleDateToIso(row.lastDate) } : {}),
        ...(snippet ? { lastMessage: snippet } : {}),
      })
      if (chats.length >= limit) break
    }
    return { count: chats.length, chats }
  } finally {
    db.close()
  }
}

export function messagesRead(args: Record<string, unknown>, dbPath = defaultMessagesDbPath()) {
  const chatId = typeof args.chatId === "string" ? args.chatId.trim() : ""
  const handle = typeof args.handle === "string" ? args.handle.trim() : ""
  if (!chatId && !handle) throw new Error("chatId or handle is required.")
  const beforeId = parseMessageIdCursor(args.beforeId, "beforeId")
  const afterId = parseMessageIdCursor(args.afterId, "afterId")
  const aroundId = parseMessageIdCursor(args.aroundId, "aroundId")
  if ([beforeId, afterId, aroundId].filter((v) => v !== undefined).length > 1) {
    throw new Error("Specify at most one of beforeId, afterId, or aroundId.")
  }
  const limit = clampInt(args.limit, 30, 1, 100)
  const startNs = parseIsoToAppleNs(args.startIso, false) ?? appleCutoffNs(args.daysBack)
  const endNs = parseIsoToAppleNs(args.endIso, true)
  const db = openMessagesDb(dbPath)
  try {
    const schema = inspectMessagesSchema(db)
    const baseConditions = baseMessageConditions(schema)
    const baseParams: Array<string | number> = []
    if (chatId) {
      baseConditions.push("c.guid = ?")
      baseParams.push(chatId)
    } else {
      baseConditions.push("LOWER(c.chat_identifier) = LOWER(?)")
      baseParams.push(handle)
    }
    if (startNs !== undefined) {
      baseConditions.push(`${NORM_APPLE_DATE_EXPR} >= ?`)
      baseParams.push(startNs)
    }
    if (endNs !== undefined) {
      baseConditions.push(`${NORM_APPLE_DATE_EXPR} <= ?`)
      baseParams.push(endNs)
    }

    const retractedExpr = schema.hasDateRetracted ? "COALESCE(m.date_retracted, 0) AS dateRetracted" : "0 AS dateRetracted"
    const balloonExpr = schema.hasBalloon ? "COALESCE(m.balloon_bundle_id, '') AS balloonBundleId" : "'' AS balloonBundleId"

    type ReadRow = {
      id: number
      chatId: string
      displayName: string
      date: number | null
      isFromMe: number
      sender: string
      text: string | null
      attributedBody: Uint8Array | null
      dateRetracted: number
      balloonBundleId: string
      attachments: string | null
    }

    const runQuery = (extraCondition: string | undefined, extraParams: number[], order: "ASC" | "DESC", rowLimit: number): ReadRow[] => {
      const conds = extraCondition ? [...baseConditions, extraCondition] : baseConditions
      const params = [...baseParams, ...extraParams, rowLimit]
      return db.query(`
        SELECT
          m.ROWID AS id,
          c.guid AS chatId,
          COALESCE(c.display_name, '') AS displayName,
          m.date AS date,
          m.is_from_me AS isFromMe,
          COALESCE(h.id, '') AS sender,
          m.text AS text,
          m.attributedBody AS attributedBody,
          ${retractedExpr},
          ${balloonExpr},
          (
            SELECT GROUP_CONCAT(COALESCE(a.transfer_name, a.filename, a.mime_type, 'attachment'), ', ')
            FROM message_attachment_join maj
            JOIN attachment a ON a.ROWID = maj.attachment_id
            WHERE maj.message_id = m.ROWID
          ) AS attachments
        FROM message m
        JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
        JOIN chat c ON c.ROWID = cmj.chat_id
        LEFT JOIN handle h ON h.ROWID = m.handle_id
        WHERE ${conds.join(" AND ")}
        ORDER BY ${NORM_APPLE_DATE_EXPR} ${order}, m.ROWID ${order}
        LIMIT ?
      `).all(...params) as ReadRow[]
    }

    const cursorId = aroundId ?? afterId ?? beforeId
    const anchorRow = cursorId !== undefined
      ? (db.query(`SELECT ${NORM_APPLE_DATE_EXPR} AS normDate FROM message m WHERE m.ROWID = ?`).get(cursorId) as { normDate: number } | null)
      : null
    if (cursorId !== undefined && !anchorRow) {
      throw new Error(`Message id ${cursorId} not found.`)
    }
    const anchorDate = anchorRow?.normDate ?? 0

    let orderedRows: ReadRow[]
    let hasMoreBefore: boolean | undefined
    let hasMoreAfter: boolean | undefined

    if (aroundId !== undefined) {
      const beforeTarget = Math.floor((limit - 1) / 2) + 1 // includes anchor itself
      const afterTarget = limit - beforeTarget
      const beforeRaw = runQuery(`(${NORM_APPLE_DATE_EXPR} < ? OR (${NORM_APPLE_DATE_EXPR} = ? AND m.ROWID <= ?))`, [anchorDate, anchorDate, aroundId], "DESC", beforeTarget + 1)
      hasMoreBefore = beforeRaw.length > beforeTarget
      const beforeSlice = beforeRaw.slice(0, beforeTarget).reverse()
      const afterRaw = afterTarget > 0
        ? runQuery(`(${NORM_APPLE_DATE_EXPR} > ? OR (${NORM_APPLE_DATE_EXPR} = ? AND m.ROWID > ?))`, [anchorDate, anchorDate, aroundId], "ASC", afterTarget + 1)
        : []
      hasMoreAfter = afterTarget > 0 ? afterRaw.length > afterTarget : undefined
      const afterSlice = afterRaw.slice(0, afterTarget)
      orderedRows = [...beforeSlice, ...afterSlice]
    } else if (afterId !== undefined) {
      const raw = runQuery(`(${NORM_APPLE_DATE_EXPR} > ? OR (${NORM_APPLE_DATE_EXPR} = ? AND m.ROWID > ?))`, [anchorDate, anchorDate, afterId], "ASC", limit + 1)
      hasMoreAfter = raw.length > limit
      orderedRows = raw.slice(0, limit)
    } else {
      const raw = beforeId !== undefined
        ? runQuery(`(${NORM_APPLE_DATE_EXPR} < ? OR (${NORM_APPLE_DATE_EXPR} = ? AND m.ROWID < ?))`, [anchorDate, anchorDate, beforeId], "DESC", limit + 1)
        : runQuery(undefined, [], "DESC", limit + 1)
      hasMoreBefore = raw.length > limit
      orderedRows = raw.slice(0, limit).reverse()
    }

    const messages = orderedRows.map((row) => {
      const body = truncate(messageBodyOf(row.text, row.attributedBody), 2_000)
      const attachments = row.attachments ? row.attachments.split(", ").filter(Boolean) : []
      const retracted = row.dateRetracted > 0
      const note = !body
        ? retracted
          ? "unsent/retracted message"
          : row.balloonBundleId
            ? `app/card message (${row.balloonBundleId})`
            : attachments.length
              ? undefined
              : row.attributedBody && row.attributedBody.length > 0
                ? "non-text or undecoded attributedBody"
                : "no text stored in chat.db (may be iCloud undownloaded or non-text event)"
        : undefined
      return {
        id: String(row.id),
        chatId: row.chatId,
        ...(row.displayName ? { chatName: row.displayName } : {}),
        date: appleDateToIso(row.date),
        fromMe: row.isFromMe === 1,
        sender: row.isFromMe === 1 ? "me" : row.sender || "unknown",
        text: body,
        ...(retracted ? { retracted: true } : {}),
        ...(row.balloonBundleId ? { app: row.balloonBundleId } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(note ? { note } : {}),
      }
    })
    return {
      count: messages.length,
      ...(messages.length ? { oldestId: messages[0]!.id, newestId: messages[messages.length - 1]!.id } : {}),
      ...(hasMoreBefore !== undefined ? { hasMoreBefore } : {}),
      ...(hasMoreAfter !== undefined ? { hasMoreAfter } : {}),
      messages,
    }
  } finally {
    db.close()
  }
}

export function messagesSearch(args: Record<string, unknown>, dbPath = defaultMessagesDbPath()) {
  const query = typeof args.query === "string" ? args.query.trim() : ""
  if (!query) throw new Error("query is required.")
  const lowerQuery = query.toLowerCase()
  const chatId = typeof args.chatId === "string" ? args.chatId.trim() : ""
  const handle = typeof args.handle === "string" ? args.handle.trim() : ""
  const limit = clampInt(args.limit, 20, 1, 50)
  const startNs = parseIsoToAppleNs(args.startIso, false) ?? appleCutoffNs(args.daysBack)
  const endNs = parseIsoToAppleNs(args.endIso, true)
  const db = openMessagesDb(dbPath)
  try {
    const schema = inspectMessagesSchema(db)
    const conditions = baseMessageConditions(schema)
    const params: Array<string | number> = []
    if (chatId) {
      conditions.push("c.guid = ?")
      params.push(chatId)
    }
    if (handle) {
      conditions.push("(LOWER(c.chat_identifier) = LOWER(?) OR EXISTS (SELECT 1 FROM chat_handle_join chj JOIN handle hh ON hh.ROWID = chj.handle_id WHERE chj.chat_id = c.ROWID AND LOWER(hh.id) = LOWER(?)))")
      params.push(handle, handle)
    }
    if (startNs !== undefined) {
      conditions.push(`${NORM_APPLE_DATE_EXPR} >= ?`)
      params.push(startNs)
    }
    if (endNs !== undefined) {
      conditions.push(`${NORM_APPLE_DATE_EXPR} <= ?`)
      params.push(endNs)
    }
    params.push(chatId || handle ? MAX_MESSAGES_SCOPED_SEARCH_SCAN : MAX_MESSAGES_SEARCH_SCAN)

    const rows = db.query(`
      SELECT
        m.ROWID AS id,
        c.guid AS chatId,
        COALESCE(c.display_name, '') AS displayName,
        m.date AS date,
        m.is_from_me AS isFromMe,
        COALESCE(h.id, '') AS sender,
        m.text AS text,
        m.attributedBody AS attributedBody
      FROM message m
      JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      JOIN chat c ON c.ROWID = cmj.chat_id
      LEFT JOIN handle h ON h.ROWID = m.handle_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY m.date DESC, m.ROWID DESC
      LIMIT ?
    `).all(...params) as Array<{
      id: number
      chatId: string
      displayName: string
      date: number | null
      isFromMe: number
      sender: string
      text: string | null
      attributedBody: Uint8Array | null
    }>

    const matches = []
    for (const row of rows) {
      const body = messageBodyOf(row.text, row.attributedBody)
      if (!body || !body.toLowerCase().includes(lowerQuery)) continue
      matches.push({
        id: String(row.id),
        chatId: row.chatId,
        ...(row.displayName ? { chatName: row.displayName } : {}),
        date: appleDateToIso(row.date),
        fromMe: row.isFromMe === 1,
        sender: row.isFromMe === 1 ? "me" : row.sender || "unknown",
        text: truncate(body, 600),
      })
      if (matches.length >= limit) break
    }
    return { count: matches.length, matches }
  } finally {
    db.close()
  }
}

export function buildMessagesSendScript(byChatId: boolean): string {
  return byChatId
    ? `
on run argv
  set targetChatId to item 1 of argv
  set msgText to item 2 of argv
  tell application "Messages"
    set targetChat to first chat whose id is targetChatId
    send msgText to targetChat
    return id of targetChat
  end tell
end run`
    : `
on run argv
  set recipientHandle to item 1 of argv
  set msgText to item 2 of argv
  set svcName to item 3 of argv
  tell application "Messages"
    if svcName is "SMS" then
      set targetAccount to 1st account whose service type = SMS and enabled is true
    else
      set targetAccount to 1st account whose service type = iMessage and enabled is true
    end if
    set targetBuddy to participant recipientHandle of targetAccount
    send msgText to targetBuddy
    return recipientHandle
  end tell
end run`
}

async function messagesSend(args: Record<string, unknown>) {
  const chatId = typeof args.chatId === "string" ? args.chatId.trim() : ""
  const to = typeof args.to === "string" ? args.to.trim() : ""
  const text = typeof args.text === "string" ? args.text.trim() : ""
  const service = args.service === "SMS" ? "SMS" : "iMessage"

  if (!text) throw new Error("text is required.")
  if (text.length > MAX_MESSAGE_SEND_CHARS) {
    throw new Error(`Message text must be under ${MAX_MESSAGE_SEND_CHARS} characters.`)
  }
  if (!chatId && !to) throw new Error("chatId or to is required.")
  if (HEADER_CTRL_RE.test(chatId) || HEADER_CTRL_RE.test(to)) {
    throw new Error("Recipient contains invalid control characters.")
  }

  const script = buildMessagesSendScript(Boolean(chatId))

  const target = chatId
    ? await runAppleScript(script, [chatId, text])
    : await runAppleScript(script, [to, text, service])
  return {
    ok: true,
    sent: true,
    ...(chatId ? { chatId: target || chatId } : { to: target || to, service }),
  }
}

async function contactsSearch(args: Record<string, unknown>) {
  const query = typeof args.query === "string" ? args.query.trim() : ""
  if (!query) throw new Error("query is required.")
  const limit = clampInt(args.limit, 20, 1, 50)
  const script = `
on joinList(itemsList)
  if itemsList is missing value then return ""
  if class of itemsList is not list then return itemsList as string
  set joined to ""
  repeat with v in itemsList
    try
      if v is not missing value then
        if joined is not "" then set joined to joined & ","
        set joined to joined & (v as string)
      end if
    end try
  end repeat
  return joined
end joinList
on run argv
  set q to item 1 of argv
  set maxItems to (item 2 of argv) as integer
  set us to character id 31
  set rs to character id 30
  set out to ""
  set n to 0
  tell application "Contacts"
    -- Fetch all fields in 4 bulk Apple Events instead of 4 per contact, which avoids 30s timeouts on large address books.
    set usedBulk to false
    try
      set allNames to name of people
      set allOrgs to organization of people
      set allEmails to value of emails of people
      set allPhones to value of phones of people
      set totalPeople to count of allNames
      set usedBulk to true
      repeat with i from 1 to totalPeople
        if n ≥ maxItems then exit repeat
        set pName to ""
        try
          set rawName to item i of allNames
          if rawName is not missing value then set pName to rawName as string
        end try
        set pOrg to ""
        try
          set rawOrg to item i of allOrgs
          if rawOrg is not missing value then set pOrg to rawOrg as string
        end try
        set emailList to ""
        try
          set emailList to my joinList(item i of allEmails)
        end try
        set phoneList to ""
        try
          set phoneList to my joinList(item i of allPhones)
        end try
        set matched to false
        ignoring case
          if pName contains q or pOrg contains q or emailList contains q or phoneList contains q then set matched to true
        end ignoring
        if matched then
          set out to out & pName & us & pOrg & us & emailList & us & phoneList & rs
          set n to n + 1
        end if
      end repeat
    end try
    if not usedBulk then
      repeat with p in people
        if n ≥ maxItems then exit repeat
        set pName to ""
        try
          set pName to name of p
        end try
        set pOrg to ""
        try
          if organization of p is not missing value then set pOrg to organization of p
        end try
        set emailList to ""
        try
          repeat with em in emails of p
            if emailList is not "" then set emailList to emailList & ","
            set emailList to emailList & (value of em as string)
          end repeat
        end try
        set phoneList to ""
        try
          repeat with ph in phones of p
            if phoneList is not "" then set phoneList to phoneList & ","
            set phoneList to phoneList & (value of ph as string)
          end repeat
        end try
        set matched to false
        ignoring case
          if pName contains q or pOrg contains q or emailList contains q or phoneList contains q then set matched to true
        end ignoring
        if matched then
          set out to out & pName & us & pOrg & us & emailList & us & phoneList & rs
          set n to n + 1
        end if
      end repeat
    end if
  end tell
  return out
end run`

  const raw = await runAppleScript(script, [query, String(limit)])
  const contacts = splitRecords(raw).map(([name, organization, emails = "", phones = ""]) => ({
    name,
    ...(organization ? { organization } : {}),
    emails: emails.split(",").map((item) => item.trim()).filter(Boolean),
    phones: phones.split(",").map((item) => item.trim()).filter(Boolean),
  }))
  return { count: contacts.length, contacts }
}

export function resolveObsidianVault(rawPath: string): string {
  const expanded = expandHomePath(rawPath)
  if (!expanded || !existsSync(expanded) || !statSync(expanded).isDirectory()) {
    throw new Error("Obsidian vault path is not configured or does not exist.")
  }
  return realpathSync(expanded)
}

export function resolveVaultNotePath(vaultReal: string, relPath: string, forWrite: boolean): string {
  const clean = relPath.trim().replace(/^\/+/, "")
  if (!clean || clean.includes("\0")) throw new Error("Invalid note path.")
  const withExt = clean.endsWith(".md") ? clean : `${clean}.md`
  const full = resolve(vaultReal, withExt)
  if (full !== vaultReal && !full.startsWith(vaultReal + sep)) {
    throw new Error("Path escapes the configured Obsidian vault.")
  }
  if (existsSync(full)) {
    const real = realpathSync(full)
    if (!real.startsWith(vaultReal + sep)) throw new Error("Symlink escapes the configured Obsidian vault.")
    return real
  }
  if (lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("Note path is a dangling symlink.")
  }
  if (!forWrite) throw new Error(`Note not found: ${withExt}`)
  // Walk up to the nearest existing ancestor and verify it does not escape via symlink.
  let ancestor = dirname(full)
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor)
    if (parent === ancestor) break
    ancestor = parent
  }
  const ancestorReal = realpathSync(ancestor)
  if (ancestorReal !== vaultReal && !ancestorReal.startsWith(vaultReal + sep)) {
    throw new Error("Target folder escapes the configured Obsidian vault.")
  }
  return full
}

function collectMarkdownFiles(vaultReal: string): string[] {
  const results: string[] = []
  const stack = [vaultReal]
  while (stack.length && results.length < MAX_VAULT_FILES) {
    const dir = stack.pop()!
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        results.push(full)
        if (results.length >= MAX_VAULT_FILES) break
      }
    }
  }
  return results
}

export function obsidianSearch(vaultPath: string, args: Record<string, unknown>) {
  const vaultReal = resolveObsidianVault(vaultPath)
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : ""
  const limit = clampInt(args.limit, 20, 1, 50)
  const files = collectMarkdownFiles(vaultReal)
  const matches: Array<{ path: string; modifiedAt: string; snippet: string }> = []
  const withStats = files
    .map((file) => {
      try { return { file, mtime: statSync(file).mtimeMs } } catch { return null }
    })
    .filter((item): item is { file: string; mtime: number } => item !== null)
    .sort((a, b) => b.mtime - a.mtime)

  for (const item of withStats) {
    if (matches.length >= limit) break
    const rel = relative(vaultReal, item.file)
    let text = ""
    try { text = readFileSync(item.file, "utf8") } catch { continue }
    if (!query || rel.toLowerCase().includes(query) || text.toLowerCase().includes(query)) {
      matches.push({
        path: rel,
        modifiedAt: new Date(item.mtime).toISOString(),
        snippet: truncate(text.replace(/\s+/g, " "), 220),
      })
    }
  }
  return { count: matches.length, notes: matches }
}

export function obsidianRead(vaultPath: string, args: Record<string, unknown>) {
  const vaultReal = resolveObsidianVault(vaultPath)
  const rel = typeof args.path === "string" ? args.path : ""
  const full = resolveVaultNotePath(vaultReal, rel, false)
  const content = readFileSync(full, "utf8")
  return { path: relative(vaultReal, full), content: truncate(content) }
}

export function obsidianWrite(vaultPath: string, args: Record<string, unknown>) {
  const vaultReal = resolveObsidianVault(vaultPath)
  const rel = typeof args.path === "string" ? args.path : ""
  const content = typeof args.content === "string" ? args.content : ""
  const mode = args.mode === "append" || args.mode === "overwrite" ? args.mode : "create"
  const full = resolveVaultNotePath(vaultReal, rel, true)
  const exists = existsSync(full)
  if (mode === "create" && exists) {
    throw new Error(`Note already exists: ${relative(vaultReal, full)}. Use mode="append" or "overwrite".`)
  }
  mkdirSync(dirname(full), { recursive: true })
  if (mode === "append" && exists) {
    const existing = readFileSync(full, "utf8")
    const separator = existing.endsWith("\n") || !existing ? "" : "\n"
    writeFileSync(full, `${existing}${separator}${content}`)
  } else {
    writeFileSync(full, content, { flag: exists ? "w" : "wx" })
  }
  return { ok: true, path: relative(vaultReal, full), mode }
}

async function callMacTool(name: string, args: Record<string, unknown>, approve: ApproveAction) {
  const cfg = readMacConnectors()
  const enabledNames = new Set(enabledMacTools(cfg).map((t) => t.name))
  if (!enabledNames.has(name)) {
    return {
      content: [{ type: "text", text: `Tool "${name}" is disabled in Personal Connectors. Ask the user to enable it in Profile → Connectors.` }],
      isError: true,
    }
  }
  const [connector, kind, approvalTitle] = TOOL_ACCESS[name]!
  // "Always allow" on a Messages send covers only that chat or address, never every recipient.
  const sendTo = name === "mac_messages_send"
    ? (typeof args.chatId === "string" && args.chatId.trim() ? `chat:${args.chatId.trim()}` : `to:${String(args.to ?? "").trim().toLowerCase()}`)
    : undefined
  const action = sendTo ? `${name}:${sendTo}` : name
  const preapproved = toolAccess(cfg, name) === "allow" || cfg[connector].allowedActions.includes(action)
  // A preapproved write still goes through the gate, which refuses it in Plan mode or after the turn ended.
  if (!preapproved || kind === "write") {
    const target = name === "obsidian_write"
      ? resolveVaultNotePath(resolveObsidianVault(cfg.obsidian.vaultPath), String(args.path ?? ""), true)
      : undefined
    const allowRemember = !preapproved
    const { remember } = await approve(approvalTitle, { ...args, ...(target && { destination: target }) }, { readOnly: kind === "read", remember: allowRemember, ...(sendTo && { rememberLabel: "Always allow this recipient" }), preapproved, askInBackground: kind === "write" })
    const latest = readMacConnectors()
    if (!enabledMacTools(latest).some(tool => tool.name === name)) throw new Error("This connector operation has been disabled.")
    if (target && resolveVaultNotePath(resolveObsidianVault(latest.obsidian.vaultPath), String(args.path ?? ""), true) !== target)
      throw new Error("The Obsidian destination changed. Request approval again.")
    if (remember && allowRemember) rememberMacApproval(connector, kind, action)
  }
  let result: unknown
  switch (name) {
    case "mac_calendar_list_events": result = await calendarListEvents(args); break
    case "mac_calendar_create_event": result = await calendarCreateEvent(args); break
    case "mac_calendar_update_event": result = await calendarUpdateEvent(args); break
    case "mac_calendar_delete_event": result = await calendarDeleteEvent(args); break
    case "mac_reminders_list": result = await remindersList(args); break
    case "mac_reminders_create": result = await remindersCreate(args); break
    case "mac_reminders_complete": result = await remindersComplete(args); break
    case "mac_reminders_update": result = await remindersUpdate(args); break
    case "mac_notes_search": result = await notesSearch(args); break
    case "mac_notes_read": result = await notesRead(args); break
    case "mac_notes_create": result = await notesCreate(args); break
    case "mac_notes_append": result = await notesAppend(args); break
    case "mac_mail_accounts": result = await mailAccounts(); break
    case "mac_mail_list": result = await mailList(args); break
    case "mac_mail_read": result = await mailRead(args); break
    case "mac_mail_draft": result = await mailDraft(args); break
    case "mac_messages_list_chats": result = messagesListChats(args); break
    case "mac_messages_read": result = messagesRead(args); break
    case "mac_messages_search": result = messagesSearch(args); break
    case "mac_messages_send": result = await messagesSend(args); break
    case "mac_contacts_search": result = await contactsSearch(args); break
    case "obsidian_search": result = obsidianSearch(cfg.obsidian.vaultPath, args); break
    case "obsidian_read": result = obsidianRead(cfg.obsidian.vaultPath, args); break
    case "obsidian_write": result = obsidianWrite(cfg.obsidian.vaultPath, args); break
    default:
      return { content: [{ type: "text", text: `Unknown connector tool: ${name}` }], isError: true }
  }
  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] }
}

export function initPersonalMac(): void {
  registerSessionToolProvider((cwd) => {
    if (!isPersonalCwd(cwd)) return undefined
    const cfg = readMacConnectors()
    const tools = enabledMacTools(cfg)
    if (!tools.length) return undefined
    return {
      server: SERVER,
      appendSystemPrompt: buildMacPrompt(cfg),
      mcp: async (message, approve) => {
        const id = message.id ?? 0
        if (message.id === undefined) return { jsonrpc: "2.0", id: 0, result: {} }
        if (message.method === "initialize") {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: SERVER, version: "1.0.0" },
            },
          }
        }
        if (message.method === "tools/list") {
          // Re-read config live so disabling a toggle takes effect immediately.
          return { jsonrpc: "2.0", id, result: { tools: enabledMacTools(readMacConnectors()) } }
        }
        if (message.method === "tools/call") {
          try {
            const result = await callMacTool(String(message.params?.name), (message.params?.arguments ?? {}) as Record<string, unknown>, approve)
            return { jsonrpc: "2.0", id, result }
          } catch (error) {
            return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: (error as Error).message }], isError: true } }
          }
        }
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${message.method}` } }
      },
    }
  })
}
