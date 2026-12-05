/**
 * File operation analytics compatibility no-op.
 *
 * The open build ships without product telemetry, so file-path and content
 * hashing are skipped rather than computing SHA-256 digests and discarding them.
 */
export function logFileOperation(_params: {
  operation: 'read' | 'write' | 'edit'
  tool: 'FileReadTool' | 'FileWriteTool' | 'FileEditTool'
  filePath: string
  content?: string
  type?: 'create' | 'update'
}): void {}
