// @ts-nocheck
// Preserve DOM lib reference relied on by SSETransport, mcp/client, ssh, dumpPrompts.
/// <reference lib="dom" />

import { extname } from 'path'

export type CliHighlight = {
  highlight: (code: string, options?: { language?: string; ignoreIllegals?: boolean }) => string
  supportsLanguage: (language: string) => boolean
}

// cli-highlight is not installed in this build, so this always returns null and
// markdown code blocks render unhighlighted; file views and diffs are colored by
// native-ts/color-diff. Kept so the markdown renderers' `highlight` slot stays.
export function useCliHighlight(_enabled: boolean = true): CliHighlight | null {
  return null
}

const EXT_LANGUAGE_NAMES: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  py: 'Python',
  rs: 'Rust',
  go: 'Go',
  java: 'Java',
  kt: 'Kotlin',
  c: 'C',
  h: 'C',
  cpp: 'C++',
  cc: 'C++',
  hpp: 'C++',
  cs: 'C#',
  rb: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  sh: 'Bash',
  bash: 'Bash',
  zsh: 'Bash',
  ps1: 'PowerShell',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  md: 'Markdown',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  sql: 'SQL',
  xml: 'XML',
}

export async function getLanguageName(file_path: string): Promise<string> {
  const ext = extname(file_path).slice(1).toLowerCase()
  if (!ext) return 'unknown'
  return EXT_LANGUAGE_NAMES[ext] ?? 'unknown'
}
