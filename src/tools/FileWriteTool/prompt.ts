// @ts-nocheck
import { FILE_READ_TOOL_NAME } from '../FileReadTool/prompt.js'
import {
  allowsWriteWithoutPriorRead,
  shouldUseCompactSystemPrompt,
} from '../../constants/systemPromptCompact.js'

export const FILE_WRITE_TOOL_NAME = 'Write'
export const DESCRIPTION = 'Write a file to the local filesystem.'

// Matches canSkipPreRead (shared/preReadGuard.ts): say the call fails only
// where the guard still fires.
const UNREAD_WRITE_NOTE = `Overwriting an existing file you haven't ${FILE_READ_TOOL_NAME} replaces it without a warning, so ${FILE_READ_TOOL_NAME} it first unless you know what it holds. The call fails if reading the file would need the user's permission, or if it changed after you read it.`

function getPreReadInstruction(model?: string): string {
  if (allowsWriteWithoutPriorRead(model)) return `\n- ${UNREAD_WRITE_NOTE}`
  return `\n- If this is an existing file, you MUST use the ${FILE_READ_TOOL_NAME} tool first to read the file's contents. This tool will fail if you did not read the file first.`
}

export function getWriteToolDescription(model?: string): string {
  if (shouldUseCompactSystemPrompt(model)) {
    return `Writes a file to the local filesystem, overwriting if one exists.

When to use: ${
      allowsWriteWithoutPriorRead(model)
        ? `creating a new file, or fully replacing one. ${UNREAD_WRITE_NOTE}`
        : `creating a new file, or fully replacing one you've already ${FILE_READ_TOOL_NAME}. Overwriting an existing file you haven't ${FILE_READ_TOOL_NAME} will fail.`
    } For partial changes, use Edit instead.`
  }

  return `Writes a file to the local filesystem.

Usage:
- This tool will overwrite the existing file if there is one at the provided path.${getPreReadInstruction(model)}
- Prefer the Edit tool for modifying existing files \u2014 it only sends the diff. Only use this tool to create new files or for complete rewrites.
- NEVER create documentation files (*.md) or README files unless explicitly requested by the User.
- Only use emojis if the user explicitly requests it. Avoid writing emojis to files unless asked.`
}
