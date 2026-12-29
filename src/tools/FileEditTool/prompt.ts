// @ts-nocheck
import { FILE_READ_TOOL_NAME } from '../FileReadTool/prompt.js'
import {
  allowsWriteWithoutPriorRead,
  shouldUseCompactSystemPrompt,
} from '../../constants/systemPromptCompact.js'

// Matches canSkipPreRead (shared/preReadGuard.ts): say the call fails only
// where the guard still fires.
const UNREAD_EDIT_NOTE = `${FILE_READ_TOOL_NAME} the file first unless you know its exact current text. An unread file can still be edited; the call fails if reading it would need the user's permission, or if it changed after you read it and the edit no longer applies cleanly.`

function getPreReadInstruction(model?: string): string {
  if (allowsWriteWithoutPriorRead(model)) return `\n- ${UNREAD_EDIT_NOTE}`
  return `\n- You must use your \`${FILE_READ_TOOL_NAME}\` tool at least once in the conversation before editing. This tool will error if you attempt an edit without reading the file.`
}

export function getEditToolDescription(model?: string): string {
  if (shouldUseCompactSystemPrompt(model)) {
    const prefixFormat = 'line number + tab'
    return `Performs exact string replacement in a file.

- ${
      allowsWriteWithoutPriorRead(model)
        ? UNREAD_EDIT_NOTE
        : `You must ${FILE_READ_TOOL_NAME} the file in this conversation before editing, or the call will fail.`
    }
- \`old_string\` must match the file exactly, including indentation, and be unique — the edit fails otherwise. Strip the ${FILE_READ_TOOL_NAME} line prefix (${prefixFormat}) before matching.
- \`replace_all: true\` replaces every occurrence instead.`
  }
  return getDefaultEditDescription(model)
}

function getDefaultEditDescription(model?: string): string {
  const prefixFormat = 'line number + tab'
  const minimalUniquenessHint =
    ''
  return `Performs exact string replacements in files.

Usage:${getPreReadInstruction(model)}
- When editing text from Read tool output, ensure you preserve the exact indentation (tabs/spaces) as it appears AFTER the line number prefix. The line number prefix format is: ${prefixFormat}. Everything after that is the actual file content to match. Never include any part of the line number prefix in the old_string or new_string.
- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.
- Only use emojis if the user explicitly requests it. Avoid adding emojis to files unless asked.
- The edit will FAIL if \`old_string\` is not unique in the file. Either provide a larger string with more surrounding context to make it unique or use \`replace_all\` to change every instance of \`old_string\`.${minimalUniquenessHint}
- Use \`replace_all\` for replacing and renaming strings across the file. This parameter is useful if you want to rename a variable for instance.`
}
