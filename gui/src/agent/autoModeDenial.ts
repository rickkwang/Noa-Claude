import type { ToolBlock, Turn } from "./reducer"

export type AutoModeDenialKind = "blocked" | "refused" | "unavailable" | "overflow"

export interface AutoModeDenialInfo {
  kind: AutoModeDenialKind
  // Short outcome shown after the tool row's label.
  label: string
  category?: string
  // Classifier reason for blocked/refused; a full explanation sentence otherwise.
  reason: string
}

export interface AutoModeSessionDenial extends AutoModeDenialInfo {
  id: string
  toolName: string
  target?: string
}

const VERDICT_PREFIX =
  "Permission for this action was denied by the Noa Claude auto mode classifier. Reason: "
const REFUSAL_PREFIX =
  "Permission for this action has been denied. Reason: "
const OVERFLOW_MARKER =
  "the conversation is too long for auto mode's classifier"
const OVERFLOW_ALT_MARKER =
  "the auto mode classifier transcript exceeded its context window"
const UNAVAILABLE_RE =
  /^([^\n]+?) is temporarily unavailable([^,\n]*), so auto mode cannot determine the safety of ([^\n.]+?)\./

const AGENT_GUIDANCE_CUTS = [
  ". If you have other tasks that don't depend on this action,",
  ". This is not a judgment that the action is unsafe:",
  ". Continue with other tasks that don't require this action.",
]

function extractReasonBody(rest: string): { category?: string; reason: string } {
  let clean = rest.trim()
  for (const marker of AGENT_GUIDANCE_CUTS) {
    const idx = clean.indexOf(marker)
    if (idx !== -1) {
      clean = clean.slice(0, idx).trim()
      break
    }
  }
  const catMatch = /^\[([^\]]+)\]\s*(.*)$/s.exec(clean)
  if (catMatch) {
    const category = (catMatch[1] ?? "").trim()
    const body = (catMatch[2] ?? "").trim()
    return { category, reason: body || category }
  }
  return { reason: clean }
}

/**
 * Detect whether an errored ToolBlock was stopped by Noa's auto mode classifier
 * (verdict block, safeguard refusal, temporary unavailability, or context overflow)
 * and extract a concise user-facing summary.
 */
export function parseAutoModeDenial(
  block: Pick<ToolBlock, "status" | "output">,
): AutoModeDenialInfo | undefined {
  if (block.status !== "error" || !block.output) return undefined
  const text = block.output.trim()
  if (!text) return undefined

  if (text.startsWith(VERDICT_PREFIX)) {
    const { category, reason } = extractReasonBody(text.slice(VERDICT_PREFIX.length))
    return {
      kind: "blocked",
      label: "Blocked by auto mode",
      category,
      reason,
    }
  }

  if (text.startsWith(REFUSAL_PREFIX)) {
    const { category, reason } = extractReasonBody(text.slice(REFUSAL_PREFIX.length))
    return {
      kind: "refused",
      label: "Blocked by auto mode",
      category,
      reason,
    }
  }

  const unavailable = UNAVAILABLE_RE.exec(text)
  if (unavailable) {
    const model = (unavailable[1] ?? "").trim()
    const detail = (unavailable[2] ?? "").trim()
    return {
      kind: "unavailable",
      label: "Not checked by auto mode",
      reason: `This did not run because ${model} was temporarily unavailable${detail ? ` ${detail}` : ""} for auto mode’s check, not because anything was found unsafe.`,
    }
  }

  if (text.includes(OVERFLOW_MARKER) || text.includes(OVERFLOW_ALT_MARKER)) {
    return {
      kind: "overflow",
      label: "Not checked by auto mode",
      reason: "This did not run because the conversation is too long for auto mode’s check. Noa compacts the conversation before the next request.",
    }
  }

  return undefined
}

function summarizeToolTarget(block: ToolBlock): string | undefined {
  const input = block.input
  const str = (key: string) =>
    typeof input[key] === "string" && input[key].trim() ? input[key].trim() : undefined
  return str("command") ?? str("file_path") ?? str("path") ?? str("url") ?? str("description")
}

const MAX_RECENT_DENIALS = 20

/**
 * Collect recent auto mode classifier blocks from the conversation turns,
 * newest first, capped at 20 entries.
 */
export function collectAutoModeDenials(turns: Turn[]): AutoModeSessionDenial[] {
  const denials: AutoModeSessionDenial[] = []
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (!turn || turn.role !== "assistant") continue
    for (let j = turn.blocks.length - 1; j >= 0; j--) {
      const block = turn.blocks[j]
      if (!block || block.kind !== "tool") continue
      const parsed = parseAutoModeDenial(block)
      if (!parsed) continue
      denials.push({
        ...parsed,
        id: block.id,
        toolName: block.name,
        target: summarizeToolTarget(block),
      })
      if (denials.length >= MAX_RECENT_DENIALS) return denials
    }
  }
  return denials
}
