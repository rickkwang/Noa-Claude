// Single source of truth for code-block display names, highlight.js language aliases, and file extensions.

const LANGUAGE_NAMES: Record<string, string> = {
  arduino: "Arduino", bash: "Bash", c: "C", cpp: "C++", csharp: "C#", css: "CSS", diff: "Diff", go: "Go", graphql: "GraphQL",
  ini: "INI", java: "Java", javascript: "JavaScript", json: "JSON", kotlin: "Kotlin", latex: "LaTeX", less: "Less", lua: "Lua",
  makefile: "Makefile", markdown: "Markdown", mermaid: "Mermaid", objectivec: "Objective-C", perl: "Perl", php: "PHP",
  "php-template": "PHP template", plaintext: "Plain text", python: "Python", "python-repl": "Python REPL", r: "R", ruby: "Ruby",
  rust: "Rust", scss: "SCSS", shell: "Shell", sql: "SQL", swift: "Swift", typescript: "TypeScript", vbnet: "Visual Basic .NET",
  wasm: "WebAssembly", xml: "XML", yaml: "YAML",
}

const LANGUAGE_ALIASES: Record<string, string> = {
  "c#": "csharp", "c++": "cpp", cjs: "javascript", cs: "csharp", gql: "graphql", h: "c", html: "xml", js: "javascript",
  jsx: "javascript", math: "latex", md: "markdown", mjs: "javascript", objc: "objectivec", patch: "diff", py: "python",
  rb: "ruby", rs: "rust", sh: "bash", svg: "xml", tex: "latex", text: "plaintext", ts: "typescript", tsx: "typescript",
  vb: "vbnet", yml: "yaml", zsh: "bash",
}

export function resolveHighlightLanguage(tagOrExt: string): string {
  const key = tagOrExt.trim().toLowerCase()
  return LANGUAGE_ALIASES[key] ?? key
}

export function highlightLanguageForPath(path: string): string | undefined {
  const base = path.split(/[/\\]/).pop() ?? ""
  if (!base) return undefined
  if (base.toLowerCase() === "makefile") return "makefile"
  const dot = base.lastIndexOf(".")
  if (dot <= 0 || dot === base.length - 1) return undefined
  const ext = base.slice(dot + 1).toLowerCase()
  const resolved = LANGUAGE_ALIASES[ext] ?? ext
  return LANGUAGE_NAMES[resolved] ? resolved : undefined
}

export function codeLanguageName(lang: string): string {
  const trimmed = lang.trim()
  const key = trimmed.toLowerCase() || "plaintext"
  return LANGUAGE_NAMES[LANGUAGE_ALIASES[key] ?? key] ?? trimmed
}
