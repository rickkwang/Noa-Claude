// The side chats of each open session. They are sessions the bridge forks from it; this keeps which tab is shown, and
// what was changed or typed before the next session list confirms it.
import { loadImageDraft, saveImageDraft } from "../agent/imageDrafts"
import { createSideChat, moveSideChatOut, renameSession, setSideChatClosed, type SideChatSummary } from "../api"
import type { AppSettings } from "../types"
import { removeSessionBrowserState } from "../hooks/useSessionSync"
import type { ImageAttachment, ImageBlock, UserContent } from "../agent/protocol"
import { readStorage, writeStorage } from "./storage"

// Until a new session has an id, its side chat waits under the runtime's.
export interface SideChatHost { cwd: string; sessionId?: string; runtimeId: string; effort?: AppSettings["agent"]["sideChatEffort"] }

// A side chat whose session is not there yet: it waits for its parent to start, or for the bridge to fork it.
export interface StartingSideChat {
  // Its first message, which the bridge sends as it starts.
  text?: string
  images?: ImageBlock[]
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
  // Those being closed; reopening one waits until what it did not send is back in its composer.
  closing: Map<string, Promise<unknown>>
  // The side chat closed last, while closing it can be undone.
  closedLast?: SideChatSummary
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
  if (!host) { host = { listed: [], created: [], starting: new Map(), changes: new Map(), errors: new Map(), closing: new Map(), focus: 0 }; hosts.set(key, host) }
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
  return { open, closed, active, errors: host.errors, reopenError: host.reopenError, closedLast: host.closedLast, focus: host.focus }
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
    await createSideChat(target.cwd, target.sessionId, { id, text: chat.text, ...(chat.images?.length && { images: chat.images }), focusView: chat.focusView, ...(target.effort && target.effort !== "inherit" && { effort: target.effort }) })
    // Its tab was closed while it started.
    if (host.starting.get(id) !== chat) return void setSideChatClosed(target.cwd, id, true).catch(() => {})
    host.starting.delete(id)
  } catch (error) {
    chat.requested = false
    chat.error = (error as Error).message
  }
  changed()
}

export interface AttachmentDraft { images: ImageAttachment[]; files: string[]; references: string[] }
/** Opens a side chat, a new one with `draft` in its composer when there is one; false when that could not be put there. */
export async function openSideChatWith(target: SideChatHost, draft: AttachmentDraft | undefined, options: Parameters<typeof openSideChat>[1]): Promise<boolean> {
  if (!draft) { openSideChat(target, options); return true }
  const id = crypto.randomUUID(), key = draftKey(target.cwd, id)
  // Its composer reads these as it appears.
  try { await saveImageDraft(key, draft.images) } catch { return false }
  if (draft.files.length) writeStorage(`${key}:files`, JSON.stringify(draft.files))
  if (draft.references.length) writeStorage(`${key}:references`, JSON.stringify(draft.references))
  openSideChat(target, { ...options, id })
  return true
}

/** Shows a side chat: a new one for a question or when `fresh`, otherwise the one last shown. */
export function openSideChat(target: SideChatHost, { text, images, quote, fresh = false, focusView, id: newId }: { text?: string; images?: ImageBlock[]; quote?: string; fresh?: boolean; focusView?: boolean; id?: string } = {}) {
  const host = hostOf(target)
  let id = sideChats(target).active
  host.focus++
  host.reopenError = undefined
  if (!id || text || fresh || newId) {
    // One that has not started takes the question instead of opening another beside it.
    id = newId ? undefined : [...host.starting].find(([, chat]) => !chat.requested)?.[0]
    if (!id) {
      id = newId ?? crypto.randomUUID()
      host.created.push({ id, title: SIDE_CHAT_TITLE, createdAt: Date.now() })
      host.starting.set(id, {})
    }
    const chat = host.starting.get(id)!
    if (text) chat.text = [chat.text, text].filter(Boolean).join("\n\n")
    if (images?.length) chat.images = [...chat.images ?? [], ...images]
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
  const chat = sideChats(target).open.find((item) => item.id === id)
  const closing = update(target, id, { closed: true }, async () => {
    // Its composer saves what is typed in it as it goes.
    await new Promise((resolve) => setTimeout(resolve))
    const { deleted, unsent } = await setSideChatClosed(target.cwd, id, true, await hasDraft(target.cwd, id))
    if (deleted) {
      // One that was never used is gone rather than closed.
      host.created = host.created.filter((item) => item.id !== id)
      forgetChat(target.cwd, id)
      return
    }
    // Queued messages go back to the composer, for when it is reopened.
    if (unsent.length) await addToDraft(target.cwd, id, unsent)
    host.closedLast = chat
    setTimeout(() => { if (host.closedLast === chat) { host.closedLast = undefined; changed() } }, UNDO_MS)
  }).then((ok) => { host.closing.delete(id); if (!ok) host.active = id; changed() })
  host.closing.set(id, closing)
}

const UNDO_MS = 10_000
const draftKey = (cwd: string, id: string) => `noa-agent.draft:${cwd}:${id}`
async function addToDraft(cwd: string, id: string, unsent: UserContent[]) {
  const key = draftKey(cwd, id)
  const blocks = unsent.flatMap((content) => typeof content === "string" ? [{ type: "text" as const, text: content }] : content)
  const texts = blocks.flatMap((block) => block.type === "text" && block.text.trim() ? [block.text] : [])
  if (texts.length) writeStorage(key, [...texts, readStorage(key)].filter(Boolean).join("\n\n"))
  const images = blocks.flatMap((block, index) => block.type === "image" ? [{ id: crypto.randomUUID(), name: `Image ${index + 1}`, dataUrl: `data:${block.source.media_type};base64,${block.source.data}` }] : [])
  if (images.length) await loadImageDraft(key).then((saved) => saveImageDraft(key, [...images, ...saved])).catch(() => {})
}
async function hasDraft(cwd: string, id: string): Promise<boolean> {
  const key = draftKey(cwd, id)
  return !!readStorage(key)?.trim() || !!readStorage(`${key}:references`) || !!readStorage(`${key}:files`) || (await loadImageDraft(key).catch(() => [])).length > 0
}

const seenKey = (id: string) => `noa-agent.side-chat-seen:${id}`
/** Notes that the user has seen a side chat as it is now. */
export function markSideChatSeen(id: string) {
  writeStorage(seenKey(id), String(Date.now()))
  changed()
}
/** What a side chat's tab says about it while the user is elsewhere. */
export function sideChatState(chat: SideChatSummary): "waiting" | "running" | "failed" | "unread" | undefined {
  if (chat.status) return chat.status === "waiting" ? "waiting" : "running"
  // One never shown in this window has nothing to compare with.
  const seen = Number(readStorage(seenKey(chat.id)) ?? Infinity)
  if (chat.error) return chat.errorAt && chat.errorAt > seen ? "failed" : undefined
  return chat.lastReplyAt && chat.lastReplyAt > seen ? "unread" : undefined
}

/** Moves a side chat out of its session, to the sidebar. */
export async function moveSideChatToTask(target: SideChatHost, id: string): Promise<boolean> {
  const host = hostOf(target)
  host.errors.delete(id)
  try {
    await moveSideChatOut(target.cwd, id)
  } catch (error) {
    host.errors.set(id, (error as Error).message)
    changed()
    return false
  }
  host.listed = host.listed.filter((chat) => chat.id !== id)
  host.created = host.created.filter((chat) => chat.id !== id)
  changed()
  return true
}

export async function reopenSideChat(target: SideChatHost, { id, title }: SideChatSummary) {
  const host = hostOf(target)
  await host.closing.get(id)
  // It could not be closed, or turned out to be unused and is gone.
  if (!sideChats(target).closed.some((chat) => chat.id === id)) return
  host.active = id
  host.focus++
  host.reopenError = undefined
  host.closedLast = undefined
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

/** Forgets the side chats of a deleted session, and what is typed in them, except in those `kept` as tasks. */
export function forgetSideChats(cwd: string, sessionId: string, kept: string[] = []) {
  const host = hosts.get(sessionId)
  if (!host) return
  for (const chat of [...host.listed, ...host.created]) if (!kept.includes(chat.id)) forgetChat(cwd, chat.id)
  hosts.delete(sessionId)
}
