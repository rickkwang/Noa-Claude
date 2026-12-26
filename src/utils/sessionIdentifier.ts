import { randomUUID, type UUID } from 'crypto'
import { validateUuid } from './uuid.js'

export type ParsedSessionIdentifier = {
  sessionId: UUID
  jsonlFile: string | null
}

/** Parses a `--resume` value: a session UUID or a path to a .jsonl transcript. */
export function parseSessionIdentifier(
  resumeIdentifier: string,
): ParsedSessionIdentifier | null {
  if (resumeIdentifier.toLowerCase().endsWith('.jsonl')) {
    return { sessionId: randomUUID(), jsonlFile: resumeIdentifier }
  }
  const sessionId = validateUuid(resumeIdentifier)
  return sessionId ? { sessionId, jsonlFile: null } : null
}
