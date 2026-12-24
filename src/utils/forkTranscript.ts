import type { UUID } from 'crypto'
import { rename, writeFile } from 'fs/promises'
import type {
  ContentReplacementEntry,
  PersistedWorktreeSession,
  SerializedMessage,
  TranscriptMessage,
} from '../types/logs.js'
import { isTranscriptMessage, loadTranscriptFile } from './sessionStorage.js'
import { jsonStringify } from './slowOperations.js'

type ForkedEntry = TranscriptMessage & {
  forkedFrom: { sessionId: string; messageUuid: UUID }
}

/**
 * Writes a copy of a transcript's main conversation as a new session. Entries keep their metadata
 * (timestamps, gitBranch, …), take the new session id and record in `forkedFrom` where they came from.
 *
 * `header` goes above the copied messages. `trailer` builds one more message after the last of them,
 * told which worktree the source session has entered and the slug of its plan file, if any.
 */
export async function forkTranscript({
  sourcePath,
  sourceSessionId,
  forkPath,
  forkSessionId,
  header,
  trailer,
}: {
  sourcePath: string
  sourceSessionId: UUID
  forkPath: string
  forkSessionId: UUID
  header?: object
  trailer?: (
    last: TranscriptMessage,
    source: { worktree?: PersistedWorktreeSession | null; planSlug?: string },
  ) => object
}): Promise<{
  serializedMessages: SerializedMessage[]
  contentReplacementRecords: ContentReplacementEntry['replacements']
}> {
  // Load through loadTranscriptFile so that compact boundaries and snip removals are applied. Without
  // this, forks copy entries that have been compacted or snipped away, which can leave dangling
  // tool_use blocks without matching tool_result blocks on resume.
  const { messages, contentReplacements, worktreeStates } =
    await loadTranscriptFile(sourcePath)
  if (messages.size === 0) throw new Error('No conversation to branch')

  // Only main conversation messages (exclude sidechains).
  const entries = [...messages.values()].filter(
    entry => isTranscriptMessage(entry) && !entry.isSidechain,
  )
  if (entries.length === 0) throw new Error('No messages to branch')

  // Which tool_result blocks the per-message budget replaced with previews. Without them the resumed
  // fork would send those results in full (prompt cache miss + permanent overage).
  const contentReplacementRecords =
    contentReplacements.get(sourceSessionId) ?? []

  let parentUuid: UUID | null = null
  const lines: string[] = header ? [jsonStringify(header)] : []
  const serializedMessages: SerializedMessage[] = []
  for (const entry of entries) {
    const forked: ForkedEntry = {
      ...entry,
      sessionId: forkSessionId,
      parentUuid,
      isSidechain: false,
      forkedFrom: { sessionId: sourceSessionId, messageUuid: entry.uuid },
    }
    serializedMessages.push({ ...entry, sessionId: forkSessionId })
    lines.push(jsonStringify(forked))
    if ((entry.type as string) !== 'progress') parentUuid = entry.uuid
  }
  if (trailer) {
    lines.push(
      jsonStringify({
        ...trailer(entries.at(-1)!, {
          worktree: worktreeStates.get(sourceSessionId),
          planSlug: entries.find(entry => entry.slug)?.slug,
        }),
        sessionId: forkSessionId,
        parentUuid,
        isSidechain: false,
      }),
    )
  }

  // A single entry, the shape insertContentReplacement writes.
  if (contentReplacementRecords.length > 0) {
    lines.push(
      jsonStringify({
        type: 'content-replacement',
        sessionId: forkSessionId,
        replacements: contentReplacementRecords,
      }),
    )
  }

  // Atomic via tmp + rename.
  const tmpPath = `${forkPath}.tmp`
  await writeFile(tmpPath, `${lines.join('\n')}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  await rename(tmpPath, forkPath)
  return { serializedMessages, contentReplacementRecords }
}
