// @ts-nocheck
import { randomUUID, type UUID } from 'crypto'
import { mkdir } from 'fs/promises'
import { getOriginalCwd, getSessionId } from '../../bootstrap/state.js'
import type { LocalJSXCommandContext } from '../../commands.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import type {
  ContentReplacementEntry,
  LogOption,
  SerializedMessage,
} from '../../types/logs.js'
import { getPreferredCliCommandName } from '../../utils/commandName.js'
import { forkTranscript } from '../../utils/forkTranscript.js'
import {
  getFirstMeaningfulUserMessageTextContent,
  getProjectDir,
  getTranscriptPath,
  getTranscriptPathForSession,
  saveCustomTitle,
  searchSessionsByCustomTitle,
} from '../../utils/sessionStorage.js'
import { escapeRegExp } from '../../utils/stringUtils.js'

/**
 * Derive a single-line title base from the first prompt the user wrote,
 * skipping injected caveats and built-in command breadcrumbs.
 * Collapses whitespace — multiline first messages (pasted stacks, code)
 * otherwise flow into the saved title and break the resume hint.
 */
export function deriveFirstPrompt(messages: SerializedMessage[]): string {
  const raw = getFirstMeaningfulUserMessageTextContent(messages)
  return (
    raw?.replace(/\s+/g, ' ').trim().slice(0, 100) || 'Branched conversation'
  )
}

async function createFork(customTitle?: string): Promise<{
  sessionId: UUID
  title: string | undefined
  forkPath: string
  serializedMessages: SerializedMessage[]
  contentReplacementRecords: ContentReplacementEntry['replacements']
}> {
  const sessionId = randomUUID() as UUID
  // Ensure project directory exists
  await mkdir(getProjectDir(getOriginalCwd()), { recursive: true, mode: 0o700 })
  const forkPath = getTranscriptPathForSession(sessionId)
  return {
    sessionId,
    title: customTitle,
    forkPath,
    ...(await forkTranscript({
      sourcePath: getTranscriptPath(),
      sourceSessionId: getSessionId() as UUID,
      forkPath,
      forkSessionId: sessionId,
    })),
  }
}

export type ConversationForkResult = {
  sessionId: UUID
  originalSessionId: string
  title: string | undefined
  effectiveTitle: string
  forkPath: string
  serializedMessages: SerializedMessage[]
  contentReplacementRecords: ContentReplacementEntry['replacements']
  forkLog: LogOption
}

// `exactTitle` names the fork as given; otherwise the name gets a unique " (Branch)" suffix.
export async function createConversationFork(
  customTitle?: string,
  exactTitle?: string,
): Promise<ConversationForkResult> {
  const originalSessionId = getSessionId()
  const {
    sessionId,
    title,
    forkPath,
    serializedMessages,
    contentReplacementRecords,
  } = await createFork(customTitle)

  const now = new Date()
  const firstPrompt = deriveFirstPrompt(serializedMessages)
  const baseName = title ?? firstPrompt
  const effectiveTitle = exactTitle ?? (await getUniqueForkName(baseName))
  await saveCustomTitle(sessionId, effectiveTitle, forkPath)

  const forkLog: LogOption = {
    date: now.toISOString().split('T')[0]!,
    messages: serializedMessages,
    fullPath: forkPath,
    value: now.getTime(),
    created: now,
    modified: now,
    firstPrompt,
    messageCount: serializedMessages.length,
    isSidechain: false,
    sessionId,
    customTitle: effectiveTitle,
    contentReplacements: contentReplacementRecords,
  }

  return {
    sessionId,
    originalSessionId,
    title,
    effectiveTitle,
    forkPath,
    serializedMessages,
    contentReplacementRecords,
    forkLog,
  }
}

/**
 * Generates a unique fork name by checking for collisions with existing session names.
 * If "baseName (Branch)" already exists, tries "baseName (Branch 2)", "baseName (Branch 3)", etc.
 */
async function getUniqueForkName(baseName: string): Promise<string> {
  const candidateName = `${baseName} (Branch)`

  // Check if this exact name already exists
  const existingWithExactName = await searchSessionsByCustomTitle(
    candidateName,
    { exact: true },
  )

  if (existingWithExactName.length === 0) {
    return candidateName
  }

  // Name collision - find a unique numbered suffix
  // Search for all sessions that start with the base pattern
  const existingForks = await searchSessionsByCustomTitle(`${baseName} (Branch`)

  // Extract existing fork numbers to find the next available
  const usedNumbers = new Set<number>([1]) // Consider " (Branch)" as number 1
  const forkNumberPattern = new RegExp(
    `^${escapeRegExp(baseName)} \\(Branch(?: (\\d+))?\\)$`,
  )

  for (const session of existingForks) {
    const match = session.customTitle?.match(forkNumberPattern)
    if (match) {
      if (match[1]) {
        usedNumbers.add(parseInt(match[1], 10))
      } else {
        usedNumbers.add(1) // " (Branch)" without number is treated as 1
      }
    }
  }

  // Find the next available number
  let nextNumber = 2
  while (usedNumbers.has(nextNumber)) {
    nextNumber++
  }

  return `${baseName} (Branch ${nextNumber})`
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  context: LocalJSXCommandContext,
  args: string,
): Promise<React.ReactNode> {
  const customTitle = args?.trim() || undefined

  try {
    const {
      sessionId,
      title,
      originalSessionId,
      serializedMessages,
      forkLog,
    } = await createConversationFork(customTitle)


    // Resume into the fork
    const titleInfo = title ? ` "${title}"` : ''
    const cliCommand = getPreferredCliCommandName()
    const resumeHint = `\nTo resume the original: ${cliCommand} --resume ${originalSessionId}`
    const successMessage = `Branched conversation${titleInfo}. You are now in the branch.${resumeHint}`

    if (context.resume) {
      await context.resume(sessionId, forkLog, 'fork')
      onDone(successMessage, { display: 'system' })
    } else {
      // Fallback if resume not available
      onDone(
        `Branched conversation${titleInfo}. Resume with: /resume ${sessionId}`,
      )
    }

    return null
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown error occurred'
    onDone(`Failed to branch conversation: ${message}`)
    return null
  }
}
