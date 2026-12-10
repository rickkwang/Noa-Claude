// Client-side detection and redaction for secrets/API keys rendered in chat messages.
// Keeps normal text on a single fast regex check with zero allocations when no secret is present.

export type SecretKind =
  | "private key"
  | "age secret key"
  | "Anthropic API key"
  | "OpenAI API key"
  | "Google API key"
  | "AWS access key"
  | "GitHub token"
  | "Slack token"
  | "Stripe API key"
  | "Stripe webhook secret"
  | "JWT"

export type MaskedSegment =
  | { type: "text"; value: string }
  | { type: "secret"; kind: SecretKind; value: string }

const FAST_SECRET_HINT =
  /(?:sk-ant-|sk-proj-|sk-svcacct-|sk-admin-|T3BlbkFJ|AIza|AKIA|ASIA|gh[pousr]_|github_pat_|xox[baprs]-|(?:sk|rk)_(?:live|test)_|whsec_|AGE-SECRET-KEY-1|eyJ[A-Za-z0-9_-]{10,}\.eyJ|PRIVATE KEY-----)/

const PATTERNS: { kind: SecretKind; pattern: RegExp }[] = [
  { kind: "private key", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { kind: "age secret key", pattern: /\bAGE-SECRET-KEY-1[0-9A-Z]{58}\b/g },
  { kind: "Anthropic API key", pattern: /\bsk-ant-(?:api\d{2}|oat\d{2}|admin\d{2})-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "OpenAI API key", pattern: /\b(?:sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}T3BlbkFJ[A-Za-z0-9]{20,})\b/g },
  { kind: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
  { kind: "Slack token", pattern: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g },
  { kind: "Stripe API key", pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g },
  { kind: "Stripe webhook secret", pattern: /\bwhsec_[0-9A-Za-z]{20,}\b/g },
  { kind: "JWT", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
]

// Returns null when no recognized secret is present so callers can keep plain strings untouched.
export function splitSensitiveText(text: string): MaskedSegment[] | null {
  if (!text || !FAST_SECRET_HINT.test(text)) return null

  const matches: { start: number; end: number; kind: SecretKind; value: string }[] = []
  for (const { kind, pattern } of PATTERNS) {
    pattern.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) {
      matches.push({ start: match.index, end: match.index + match[0].length, kind, value: match[0] })
    }
  }
  if (!matches.length) return null

  // Sort by earliest start, then longest match, and drop overlaps.
  matches.sort((a, b) => a.start - b.start || b.end - a.end)
  const segments: MaskedSegment[] = []
  let cursor = 0
  for (const m of matches) {
    if (m.start < cursor) continue
    if (m.start > cursor) segments.push({ type: "text", value: text.slice(cursor, m.start) })
    segments.push({ type: "secret", kind: m.kind, value: m.value })
    cursor = m.end
  }
  if (cursor < text.length) segments.push({ type: "text", value: text.slice(cursor) })
  return segments
}
