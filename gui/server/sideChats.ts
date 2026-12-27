// Side chats: sessions forked from another one at some point of its conversation, which work beside it in the same folder.
import type { UUID } from "node:crypto"
import { existsSync } from "node:fs"
import type { ImageBlock, UserContent } from "../src/agent/protocol"
import { sideChatPlanPrefix } from "../../src/utils/sideChatPlan"
import { externalHolder, forgetSideChat, releaseSessionRuns, sendToSession, setSideChatEffort, stopSideChat } from "./agents"
import { isPersonalCwd } from "./personal"
import { SESSION_ID, deleteSession, detachSideChat, sessionWorktree, setSideChatClosed, sideChatParent, sideChatUsed, transcriptPath } from "./sessions"

const REMINDER = `The user opened a side chat at this point, and you are talking to them in it. Continue from here on whatever they ask. The main conversation may still be working on its task, and a tool call that looks interrupted or unfinished here may still be running there: don't run that call again or carry on that task unless the user asks you to here. Its goal, loops and scheduled jobs stay with it. Nothing you say here reaches it by itself.`
const messageReminder = (parent: string) => ` When the user asks you to pass something on to it, and only then, send it with SendMessage to "${parent}"; if that fails, they can use “Add to main prompt” under your answer.`
const FOLDER_REMINDER = ` You share its working folders, and it may be editing too: commit only files you changed, and only if the user asks; never stash, reset or switch branches.`

// Takes the place of what a side chat was told once it is moved out to a task, up to what is said about its files:
// the plan file and the worktree stay the main conversation's.
const MOVED_REMINDER = `This task was split off from another one, the main conversation, at this point. That one may still be working on what is described above, and has its own goal, loops and scheduled jobs. Work on whatever the user asks here, which may include any of it.${FOLDER_REMINDER}`
// The same once the main conversation is deleted: nothing works beside this one, and its worktree and plan file are nobody else's.
const LEFT_REMINDER = `This task was split off from another one at this point, and that one has since been deleted, along with its goal, loops and scheduled jobs. A tool call above that looks unfinished is not running. Work on whatever the user asks here, which may include what is described above.`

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
  images?: ImageBlock[]
  // Whether the window shows chats in focus view, which the CLI must know before the first turn.
  focusView?: boolean
  // The effort level to start at instead of the parent's.
  effort?: string
}
const creating = new Map<string, Promise<void>>()

/** Forks a session as it stands, mid-turn included. A side chat's own side chat is opened from its parent. */
export async function createSideChat(cwd: string, from: string, root: string, { id = crypto.randomUUID(), text, images = [], focusView, effort }: NewSideChat = {}): Promise<{ id: string }> {
  if (!SESSION_ID.test(from) || !SESSION_ID.test(id)) throw new Error("Invalid task id")
  const parent = sideChatParent(cwd, from) ?? from
  let work = creating.get(id)
  if (!work) {
    if (existsSync(transcriptPath(cwd, id))) {
      if (sideChatParent(cwd, id) !== parent) throw new Error("This id belongs to another task")
      return { id }
    }
    if (effort && !isPersonalCwd(cwd)) setSideChatEffort(id, effort)
    work = forkAndSend(cwd, parent, root, id, text, images, focusView).finally(() => creating.delete(id))
    creating.set(id, work)
  }
  await work
  return { id }
}

async function forkAndSend(cwd: string, parent: string, root: string, id: string, text: string | undefined, images: ImageBlock[], focusView?: boolean): Promise<void> {
  await fork(cwd, parent, id)
  if (!text) return
  try {
    await sendToSession({ cwd, sessionId: id, title: text.slice(0, 80), focusView: focusView && !isPersonalCwd(cwd) }, images.length ? [...images, { type: "text", text }] : text, root)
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
        header: { type: "side-chat", sessionId: id, parentSessionId: parent, ...(sessionWorktree(cwd, parent) && { readOnly: true }) },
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
            content: `<system-reminder>${REMINDER}${personal ? "" : messageReminder(parent) + FOLDER_REMINDER + planReminder(id, planSlug)}${worktree ? `\n\nThe main conversation works in the worktree ${worktree.worktreePath}, but your commands start in ${last.cwd}. Use the worktree's path for its files.` : ""}</system-reminder>`,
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

/**
 * Closes a side chat's tab, stopping its work first, and returns the queued messages that were never sent. One that was
 * never used is deleted instead of kept for reopening, unless `keep` says that something is typed in it.
 */
export async function closeSideChat(cwd: string, id: string, keep = false): Promise<{ deleted: boolean; unsent: UserContent[] }> {
  if (!sideChatParent(cwd, id)) throw new Error("Side chat not found")
  const unsent = await stopSideChat(id)
  if (keep || unsent.length || sideChatUsed(cwd, id)) {
    setSideChatClosed(cwd, id, true)
    return { deleted: false, unsent }
  }
  if (!await releaseSessionRuns(cwd, id)) throw new Error("Couldn’t close the side chat. Try closing it again.")
  deleteSession(cwd, id)
  return { deleted: true, unsent }
}

/** Turns a side chat into a task of its own, listed in the sidebar; `alone` when the session it was opened from is being deleted. */
export async function moveSideChatOut(cwd: string, id: string, alone = false): Promise<void> {
  if (!sideChatParent(cwd, id)) throw new Error("Side chat not found")
  if (!sideChatUsed(cwd, id)) throw new Error("Ask something in the side chat before moving it.")
  if (externalHolder(id)) throw new Error("This side chat is open in another Noa process.")
  if (!await releaseSessionRuns(cwd, id)) throw new Error("Wait for the side chat to finish, or stop it, before moving it.")
  detachSideChat(cwd, id, (reminder) => {
    if (alone) {
      const worktree = reminder.match(/the worktree (.+), but your commands start in/)?.[1]
      return `<system-reminder>${LEFT_REMINDER}${worktree ? `\n\nIt worked in the worktree ${worktree}; use that path for its files if it is still there.` : ""}</system-reminder>`
    }
    const files = reminder.indexOf("\n\n")
    return `<system-reminder>${MOVED_REMINDER}${files === -1 ? "</system-reminder>" : reminder.slice(files)}`
  })
  forgetSideChat(id)
}
