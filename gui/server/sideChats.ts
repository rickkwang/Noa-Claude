// Side chats: sessions forked from another one at some point of its conversation, which work beside it in the same folder.
import type { UUID } from "node:crypto"
import { existsSync } from "node:fs"
import { sideChatPlanPrefix } from "../../src/utils/sideChatPlan"
import { releaseSessionRuns, sendToSession, stopSideChat } from "./agents"
import { isPersonalCwd } from "./personal"
import { SESSION_ID, deleteSession, setSideChatClosed, sideChatParent, sideChatUsed, transcriptPath } from "./sessions"

const REMINDER = `The user opened a side chat at this point, and you are talking to them in it. Continue from here on whatever they ask. The main conversation may still be working on its task, and a tool call that looks interrupted or unfinished here may still be running there: don't run that call again or carry on that task unless the user asks you to here. Its goal, loops and scheduled jobs stay with it. Nothing you say here is reported to it.`
const CODING_REMINDER = ` You share its working folders, and it may be editing too: commit only files you changed, and only if the user asks; never stash, reset or switch branches.`

function planReminder(id: string, planSlug: string | undefined): string {
  const own = planSlug
    ? ` In plan mode, write yours to ${sideChatPlanPrefix(id)}${planSlug}.md in the same folder, which starts as a copy of it; changing that one leaves the main conversation's plan as it is.`
    : ""
  return `\n\nThe plan file named earlier in this conversation, if any, and its approval are the main conversation's: leave that file as it is.${own}`
}

// A new session's first message reaches its transcript a moment after the session gets its id.
const FIRST_MESSAGE_WAIT_MS = 5000

interface NewSideChat {
  // Chosen by the window that asked, so asking again after a lost answer finds the same side chat.
  id?: string
  // Its first message, sent here so that it goes out whether or not a window shows the side chat.
  text?: string
  // Whether the window shows chats in focus view, which the CLI must know before the first turn.
  focusView?: boolean
}
const creating = new Map<string, Promise<void>>()

/** Forks a session as it stands, mid-turn included. A side chat's own side chat is opened from its parent. */
export async function createSideChat(cwd: string, from: string, root: string, { id = crypto.randomUUID(), text, focusView }: NewSideChat = {}): Promise<{ id: string }> {
  if (!SESSION_ID.test(from) || !SESSION_ID.test(id)) throw new Error("Invalid task id")
  const parent = sideChatParent(cwd, from) ?? from
  let work = creating.get(id)
  if (!work) {
    if (existsSync(transcriptPath(cwd, id))) {
      if (sideChatParent(cwd, id) !== parent) throw new Error("This id belongs to another task")
      return { id }
    }
    work = forkAndSend(cwd, parent, root, id, text, focusView).finally(() => creating.delete(id))
    creating.set(id, work)
  }
  await work
  return { id }
}

async function forkAndSend(cwd: string, parent: string, root: string, id: string, text?: string, focusView?: boolean): Promise<void> {
  await fork(cwd, parent, id)
  if (!text) return
  try {
    await sendToSession({ cwd, sessionId: id, title: text.slice(0, 80), focusView: focusView && !isPersonalCwd(cwd) }, text, root)
  } catch (error) {
    // The question stays with the window, which can ask again from the start.
    if (await releaseSessionRuns(cwd, id)) deleteSession(cwd, id)
    throw error
  }
}

async function fork(cwd: string, parent: string, id: string): Promise<void> {
  const sourcePath = transcriptPath(cwd, parent)
  // Not a literal path: the desktop bundle ships this module on its own, and the type check stays out of the CLI.
  const modulePath = "../../src/utils/forkTranscript"
  const { forkTranscript } = await import(modulePath)
  const personal = isPersonalCwd(cwd)
  const deadline = Date.now() + FIRST_MESSAGE_WAIT_MS
  while (true) {
    try {
      if (!existsSync(sourcePath)) throw new Error("Task not found")
      await forkTranscript({
        sourcePath,
        sourceSessionId: parent as UUID,
        forkPath: transcriptPath(cwd, id),
        forkSessionId: id,
        header: { type: "side-chat", sessionId: id, parentSessionId: parent },
        // Appended to the conversation rather than the system prompt, which keeps the parent's cached prefix.
        trailer: (last: Record<string, unknown>, { worktree, planSlug }: { worktree?: { worktreePath: string }; planSlug?: string }) => ({
          type: "user",
          uuid: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          cwd: last.cwd,
          userType: last.userType,
          version: last.version,
          gitBranch: last.gitBranch,
          isMeta: true,
          sideChatStart: true,
          message: {
            role: "user",
            content: `<system-reminder>${REMINDER}${personal ? "" : CODING_REMINDER + planReminder(id, planSlug)}${worktree ? `\n\nThe main conversation works in the worktree ${worktree.worktreePath}, but your commands start in ${last.cwd}. Use the worktree's path for its files.` : ""}</system-reminder>`,
          },
        }),
      })
      return
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await Bun.sleep(100)
    }
  }
}

/** Closes a side chat's tab, stopping its work first. One that was never used is deleted instead of kept for reopening. */
export async function closeSideChat(cwd: string, id: string): Promise<{ deleted: boolean }> {
  if (!sideChatParent(cwd, id)) throw new Error("Side chat not found")
  await stopSideChat(id)
  if (sideChatUsed(cwd, id)) {
    setSideChatClosed(cwd, id, true)
    return { deleted: false }
  }
  if (!await releaseSessionRuns(cwd, id)) throw new Error("Couldn’t close the side chat. Try closing it again.")
  deleteSession(cwd, id)
  return { deleted: true }
}
