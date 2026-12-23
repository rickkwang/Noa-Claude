import type { AutoCompactTrackingState } from '../services/compact/autoCompact.js'
import type { ToolUseContext } from '../Tool.js'
import type { ApiFailureCategory, Message, ToolUseSummaryMessage } from '../types/message.js'

// -- query loop transitions
//
// Every queryLoop iteration ends in exactly one of two ways: a Terminal
// return (the turn is over) or a Continue transition (state is rebuilt and
// the loop re-enters). These discriminated unions enumerate both sets so
// tests can assert which path fired without inspecting message contents,
// and so a new exit/continue site can't invent an unchecked reason string.

// Why the previous iteration continued. Stored on State.transition;
// undefined on the first iteration.
export type Continue =
  // A withheld prompt-too-long was recovered by draining staged
  // context-collapses; retry with the drained view.
  | { reason: 'collapse_drain_retry'; committed: number }
  // A withheld prompt-too-long (or media-size error) was recovered by
  // reactive compaction; retry with the post-compact messages.
  | { reason: 'reactive_compact_retry' }
  // max_output_tokens hit at the capped default; retry the SAME request
  // with the escalated cap before falling back to multi-turn recovery.
  | { reason: 'max_output_tokens_escalate' }
  // max_output_tokens recovery: inject a meta resume prompt and continue.
  | { reason: 'max_output_tokens_recovery'; attempt: number }
  // A Stop hook returned blocking errors; feed them back to the model.
  | { reason: 'stop_hook_blocking' }
  // Token-budget auto-continue nudged the model to keep working.
  | { reason: 'token_budget_continuation' }
  // Goal evaluator judged the goal unmet and asked for another turn.
  | { reason: 'goal_auto_continue' }
  // stop_reason was tool_use but no tool call parsed; retry without the
  // broken response (bounded by MAX_MALFORMED_TOOL_USE_RETRIES).
  | { reason: 'malformed_tool_use_retry' }
  // The response was stopped by a refusal before any tool call was
  // dispatched; retry once on the same model with that noted.
  | { reason: 'refusal_retry' }
  // Structured output ended with stop_reason schema_enforcement_failed;
  // discard it and resend the same request once.
  | { reason: 'schema_enforcement_failed_retry' }
  // The stream was cut after output (subagent / non-interactive): ask to resume.
  | { reason: 'truncated_response_recovery'; attempt: number }
  // A thinking signature was rejected: resend without thinking blocks.
  | { reason: 'thinking_signature_retry' }
  // The provider rejected images: resend once without them.
  | { reason: 'rejected_images_retry' }
  // An empty/whitespace text content block triggered a 400: strip and retry once.
  | { reason: 'empty_text_retry' }
  // The response had no visible output (thinking only, or nothing); nudge
  // the model once to answer.
  | { reason: 'empty_response_retry' }
  // A forked skill asked for one more user turn after its first reply.
  | { reason: 'fork_follow_up' }
  // A subagent about to stop received results from agents it spawned.
  | { reason: 'owned_agent_results' }
  // A message arrived during the subagent's final response or Stop hooks.
  | { reason: 'agent_pending_messages' }
  // Normal turn boundary: tool results collected, recurse.
  | { reason: 'next_turn' }

// Why queryLoop returned. Reached via `yield* queryLoop(...)` in query().
export type Terminal =
  // failure: the turn ended without a usable result (goal pause/retry input).
  | { reason: 'completed'; failure?: ApiFailureCategory }
  | { reason: 'goal_waiting'; taskId: string }
  | { reason: 'goal_blocked' }
  | { reason: 'api_error'; failure: ApiFailureCategory }
  // Preempted before the API call: context over the hard blocking limit
  // with automatic compaction disabled.
  | { reason: 'blocking_limit' }
  // Image/PDF validation or media-size rejection with no recovery left.
  | { reason: 'image_error' }
  // Prompt-too-long with all recovery stages (collapse drain, reactive
  // compact) exhausted or unavailable.
  | { reason: 'prompt_too_long' }
  // queryModelWithStreaming threw (it normally yields synthetic error
  // messages instead — this path is a runtime bug surfacing).
  | { reason: 'model_error'; error: unknown }
  // stop_reason was tool_use with no parseable call, and the retries failed
  // the same way.
  | { reason: 'malformed_tool_use_exhausted' }
  | { reason: 'aborted_streaming' }
  | { reason: 'aborted_tools' }
  // Autocompact rapid-refill breaker tripped: context refilled past the
  // threshold within RAPID_REFILL_TURN_WINDOW turns of the previous compact,
  // rapidRefillLimit() times in a row. Compaction can't win
  // against whatever is re-inflating context — stop instead of paying a
  // summary call every few turns forever.
  | { reason: 'rapid_refill_breaker' }
  // A Stop hook set preventContinuation.
  | { reason: 'stop_hook_prevented' }
  | { reason: 'stop_hook_block_limit' }
  // A tool-phase hook emitted hook_stopped_continuation.
  | { reason: 'hook_stopped' }
  | { reason: 'max_turns'; turnCount: number }

// Mutable state carried between loop iterations. The loop body destructures
// this at the top of each iteration; continue sites rebuild it via
// nextState() instead of writing all fields by hand.
export type State = {
  messages: Message[]
  toolUseContext: ToolUseContext
  autoCompactTracking: AutoCompactTrackingState | undefined
  maxOutputTokensRecoveryCount: number
  malformedToolUseRetryCount: number
  hasRetriedEmptyResponse: boolean
  // Spent once per query() call, not per turn: a second refusal surfaces.
  hasRetriedRefusal: boolean
  // Spent once per query() call: a second schema failure surfaces as an error.
  hasRetriedSchemaFailure: boolean
  // Reset at each turn boundary, so a later bad image can recover too.
  hasRetriedRejectedImages: boolean
  hasAttemptedReactiveCompact: boolean
  maxOutputTokensOverride: number | undefined
  pendingToolUseSummary: Promise<ToolUseSummaryMessage | null> | undefined
  stopHookActive: boolean | undefined
  // Consecutive stop-hook blocking continues. Loop-safety counter — carried
  // by nextState like maxOutputTokensRecoveryCount, explicitly reset on real
  // progress (next_turn / token_budget / goal continuations). Capped at
  // CLAUDE_CODE_STOP_HOOK_BLOCK_CAP (default 8) in query.ts.
  stopHookBlockingCount: number
  turnCount: number
  // Why the previous iteration continued. Undefined on first iteration.
  // Lets tests assert recovery paths fired without inspecting message contents.
  transition: Continue | undefined
}

// Fields every continue site must decide afresh: messages and
// autoCompactTracking are recomputed within the iteration (prev's values are
// stale), toolUseContext gains queryTracking/fallback-model updates, and
// transition names the path taken.
type RequiredNextFields = Pick<
  State,
  'messages' | 'toolUseContext' | 'autoCompactTracking' | 'transition'
>

/**
 * Build the next iteration's State. Defaults are chosen so that FORGETTING
 * an override fails benign, never as an infinite loop:
 *
 * - Carry forward: maxOutputTokensRecoveryCount, hasAttemptedReactiveCompact,
 *   stopHookBlockingCount, turnCount. These are loop-safety counters/guards — resetting one by
 *   accident re-arms a retry path. Turn-boundary continues (next_turn,
 *   token_budget, goal, stop_hook_blocking) reset the recovery counters
 *   explicitly; stopHookBlockingCount itself survives stop_hook_blocking
 *   (it IS the cap), and the rapid-refill breaker bounds re-armed
 *   compactions.
 * - Reset to undefined: maxOutputTokensOverride, pendingToolUseSummary,
 *   stopHookActive. These are consumed within a single iteration by default.
 *   The max-output recovery path may opt back into carrying the internally
 *   escalated 64k cap so recovery retries do not waste an extra capped call;
 *   caller-supplied overrides still reset.
 */
export function nextState(
  prev: State,
  next: Partial<State> & RequiredNextFields,
): State {
  return {
    maxOutputTokensRecoveryCount: prev.maxOutputTokensRecoveryCount,
    malformedToolUseRetryCount: prev.malformedToolUseRetryCount,
    hasRetriedEmptyResponse: prev.hasRetriedEmptyResponse,
    hasRetriedRefusal: prev.hasRetriedRefusal,
    hasRetriedSchemaFailure: prev.hasRetriedSchemaFailure,
    hasRetriedRejectedImages: prev.hasRetriedRejectedImages,
    hasAttemptedReactiveCompact: prev.hasAttemptedReactiveCompact,
    stopHookBlockingCount: prev.stopHookBlockingCount,
    turnCount: prev.turnCount,
    maxOutputTokensOverride: undefined,
    pendingToolUseSummary: undefined,
    stopHookActive: undefined,
    ...next,
  }
}
