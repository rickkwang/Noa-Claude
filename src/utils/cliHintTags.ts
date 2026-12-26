/**
 * CLIs that detect CLAUDECODE=1 may print a self-closing `<claude-code-hint />`
 * line to stderr (merged into stdout by the shell tools). It is addressed to
 * the harness, so it is dropped before the output reaches the model.
 *
 * Anchored to whole lines so a tag quoted inside a longer line survives.
 */
const HINT_TAG_RE = /^[ \t]*<claude-code-hint\s+([^>]*?)\s*\/>[ \t]*$/gm

export function stripCliHintTags(output: string): string {
  if (!output.includes('<claude-code-hint')) return output
  const stripped = output.replace(HINT_TAG_RE, '')
  // Removing a line leaves its newlines behind; collapse the blank run.
  return stripped === output ? output : stripped.replace(/\n{3,}/g, '\n\n')
}
