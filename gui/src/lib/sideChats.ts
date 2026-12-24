// The side chats of each open session. They are sessions the bridge forks from it; this keeps which tab is shown, and
// what was changed or typed before the next session list confirms it.
import { createSideChat, renameSession, setSideChatClosed, type SideChatSummary } from "../api"
import { removeSessionBrowserState } from "../hooks/useSessionSync"

// Until a new session has an id, its side chat waits under the runtime's.
export interface SideChatHost { cwd: string; sessionId?: string; runtimeId: string }

// A side chat whose session is not there yet: it waits for its parent to start, or for the bridge to fork it.
export interface StartingSideChat {
  // Its first message, which the bridge sends as it starts.
  text?: string
  focusView?: boolean
  requested?: boolean
  error?: string
}
interface SideChats {
  listed: SideChatSummary[]
  created: SideChatSummary[]
  starting: Map<string, StartingSideChat>
  changes: Map<string, Partial<Pick<SideChatSummary, "title" | "closed">>>
  errors: Map<string, string>
  // Why a side chat could not be reopened; it has no tab to say so in.
  reopenError?: string
  active?: string
  // Changes when the shown side chat should take the keyboard.
  focus: number
}

export const SIDE_CHAT_TITLE = "Side chat"

const hosts = new Map<string, SideChats>()
// Selections waiting to be quoted in a side chat's composer.
const quotes = new Map<string, { text: string; key: number }>()
const listeners = new Set<() => void>()
let version = 0

function changed() { version++; for (const listener of listeners) listener() }
export function subscribeSideChats(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export function sideChatsVersion() { return version }

function hostOf({ sessionId, runtimeId }: SideChatHost): SideChats {
  const key = sessionId ?? runtimeId
  let host = hosts.get(key)
  if (!host) { host = { listed: [], created: [], starting: new Map(), changes: new Map(), errors: new Map(), focus: 0 }; hosts.set(key, host) }
  return host
}

export function sideChats(target: SideChatHost) {
  const host = hostOf(target)
  const listed = new Set(host.listed.map((chat) => chat.id))
  const all = [...host.listed, ...host.created.filter((chat) => !listed.has(chat.id))].map((chat) => ({ ...chat, ...host.changes.get(chat.id) }))
  const open = all.filter((chat) => !chat.closed).map((chat) => ({ ...chat, starting: host.starting.get(chat.id) }))
  // Last closed first; one closed just now has no time yet.
  const closed = all.filter((chat) => chat.closed).sort((a, b) => (b.closedAt ?? Infinity) - (a.closedAt ?? Infinity) || b.createdAt - a.createdAt)
  const active = (open.find((chat) => chat.id === host.active) ?? open.at(-1))?.id
  return { open, closed, active, errors: host.errors, reopenError: host.reopenError, focus: host.focus }
}

/** Takes in what the session list says, and drops the local changes it confirms. */
export function syncSideChats(target: SideChatHost, listed: SideChatSummary[] = []) {
  const host = hostOf(target)
  if (host.listed === listed || (!listed.length && !host.listed.length)) return
  const gone = new Set(host.listed.map((chat) => chat.id))
  for (const chat of listed) gone.delete(chat.id)
  host.listed = listed
  const ids = new Set(listed.map((chat) => chat.id))
  host.created = host.created.filter((chat) => !ids.has(chat.id))
  for (const id of gone) host.changes.delete(id)
  for (const chat of listed) {
    const change = host.changes.get(chat.id)
    if (!change) continue
    if (change.title === chat.title) delete change.title
    if (change.closed === !!chat.closed) delete change.closed
    if (!Object.keys(change).length) host.changes.delete(chat.id)
  }
  changed()
}

async function start(target: SideChatHost & { sessionId: string }, id: string) {
  const host = hostOf(target)
  const chat = host.starting.get(id)
  if (!chat || chat.requested) return
  chat.requested = true
  chat.error = undefined
  changed()
  try {
    await createSideChat(target.cwd, target.sessionId, { id, text: chat.text, focusView: chat.focusView })
    // Its tab was closed while it started.
    if (host.starting.get(id) !== chat) return void setSideChatClosed(target.cwd, id, true).catch(() => {})
    host.starting.delete(id)
  } catch (error) {
    chat.requested = false
    chat.error = (error as Error).message
  }
  changed()
}

/** Shows a side chat: a new one for a question or when `fresh`, otherwise the one last shown. */
export function openSideChat(target: SideChatHost, { text, quote, fresh = false, focusView }: { text?: string; quote?: string; fresh?: boolean; focusView?: boolean } = {}) {
  const host = hostOf(target)
  let id = sideChats(target).active
  host.focus++
  host.reopenError = undefined
  if (!id || text || fresh) {
    // One that has not started takes the question instead of opening another beside it.
    id = [...host.starting].find(([, chat]) => !chat.requested)?.[0]
    if (!id) {
      id = crypto.randomUUID()
      host.created.push({ id, title: SIDE_CHAT_TITLE, createdAt: Date.now() })
      host.starting.set(id, {})
    }
    const chat = host.starting.get(id)!
    if (text) chat.text = [chat.text, text].filter(Boolean).join("\n\n")
    chat.focusView = focusView
  }
  if (quote) quotes.set(id, { text: quote, key: Date.now() })
  host.active = id
  changed()
  if (target.sessionId) void start({ ...target, sessionId: target.sessionId }, id)
}

export function retrySideChat(target: SideChatHost, id: string) {
  if (target.sessionId) void start({ ...target, sessionId: target.sessionId }, id)
}

/** A new session got its id: start the side chat that was waiting for it. */
export function sessionStarted(target: SideChatHost & { sessionId: string }) {
  const waiting = hosts.get(target.runtimeId)
  if (!waiting) return
  hosts.delete(target.runtimeId)
  if (!waiting.starting.size) return
  const host = hostOf(target)
  host.created.push(...waiting.created)
  host.active = waiting.active
  host.focus = waiting.focus
  for (const [id, chat] of waiting.starting) {
    host.starting.set(id, chat)
    void start(target, id)
  }
}

export function selectSideChat(target: SideChatHost, id: string) {
  hostOf(target).active = id
  changed()
}

export function closeSideChat(target: SideChatHost, id: string) {
  const host = hostOf(target)
  const starting = host.starting.get(id)
  if (starting) {
    host.starting.delete(id)
    host.created = host.created.filter((chat) => chat.id !== id)
    // The session list may already have it.
    if (starting.requested) host.changes.set(id, { closed: true })
    forgetChat(target.cwd, id)
    return changed()
  }
  void update(target, id, { closed: true }, async () => {
    // One that was never used is gone rather than closed.
    if ((await setSideChatClosed(target.cwd, id, true)).deleted) host.created = host.created.filter((chat) => chat.id !== id)
  }).then((ok) => { if (!ok) host.active = id; changed() })
}

export async function reopenSideChat(target: SideChatHost, { id, title }: SideChatSummary) {
  const host = hostOf(target)
  host.active = id
  host.focus++
  host.reopenError = undefined
  if (await update(target, id, { closed: false }, () => setSideChatClosed(target.cwd, id, false))) return
  host.reopenError = `Couldn’t reopen “${title}”. ${host.errors.get(id)}`
  host.errors.delete(id)
  changed()
}

export function dismissReopenError(target: SideChatHost) {
  hostOf(target).reopenError = undefined
  changed()
}

export function renameSideChat(target: SideChatHost, id: string, title: string) {
  void update(target, id, { title }, () => renameSession(target.cwd, id, title))
}

async function update(target: SideChatHost, id: string, change: Partial<Pick<SideChatSummary, "title" | "closed">>, save: () => Promise<unknown>): Promise<boolean> {
  const { changes, errors } = hostOf(target)
  const previous = changes.get(id)
  changes.set(id, { ...previous, ...change })
  errors.delete(id)
  changed()
  try {
    await save()
    return true
  } catch (error) {
    if (previous) changes.set(id, previous)
    else changes.delete(id)
    errors.set(id, (error as Error).message)
    changed()
    return false
  }
}

export function sideChatQuote(id: string) { return quotes.get(id) }
export function takeSideChatQuote(id: string) {
  if (quotes.delete(id)) changed()
}

function forgetChat(cwd: string, id: string) {
  quotes.delete(id)
  removeSessionBrowserState(cwd, id)
}

/** Forgets the side chats of a deleted session. */
export function forgetSideChats(cwd: string, sessionId: string) {
  const host = hosts.get(sessionId)
  if (!host) return
  for (const chat of [...host.listed, ...host.created]) forgetChat(cwd, chat.id)
  hosts.delete(sessionId)
}
