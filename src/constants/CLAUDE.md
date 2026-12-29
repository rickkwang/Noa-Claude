# Lean vs verbose prompt

- Most lean-branch text is a verbatim port of the upstream binary. The integrity tests pin the registered prompt text in `src/test/constants/portedPromptRegistry.ts`. For intentional changes to ported text, review against the reference before refreshing digests.
- Intentional deviations are commented at their definition (`src/constants/systemPromptDynamicSections.ts`, `src/tools/AgentTool/prompt.ts`, `src/constants/systemPromptCompact.ts`) — keep them.
- Only `firstParty` is a trusted model identity. Bedrock/Vertex/Foundry and Anthropic-compatible third parties keep the verbose prompt and other first-party-only relaxations (e.g. `NOA_CLAUDE_WRITE_REQUIRE_READ`), since a configured id (inference profile, ARN, alias, proxy) proves nothing about the model. Opt in via `lean_prompt` in `ANTHROPIC_DEFAULT_*_MODEL_SUPPORTED_CAPABILITIES`.
- `NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT=1|0` forces either mode without a rebuild (bisect lean-prompt regressions).

## Deliberate deviations from upstream

The lean and verbose prompts are intended to match the reference except for these deliberate differences:

- Environment section: no "most recent Claude models" / fast-mode lines, and "available as a CLI in the terminal" only. Third-party models must not be told they are Claude (`src/test/constants/prompts.test.ts` asserts this).
- `user_privacy` is ported (emitted in both tiers after the pronoun guidance and action caution). The `<pasted_content>` Harness bullet is not ported: Noa does not wrap pasted text in `<pasted_content>` tags, so the instruction would describe markup the model never sees. `task_continuity` is dead upstream (its predicate returns false) and `leanRewrite` is off for every catalog model.
- `original_games` stays on the Fable 5.2 / Mythos 5.2 bundle only; Opus 5.5's prompt bundle does not include it in Noa.
- Edit and Write descriptions say when an unread file can be changed on models that `allowsWriteWithoutPriorRead`, instead of saying the call always fails; other models keep the reference text.
- `finishing_work` states directly that Edit works without a prior Read, instead of correcting an Edit description Noa words differently.
- Opus 5.6 and Sonnet 5.6 get the shorter action-caution paragraph. Their research-limit notes, and Sonnet 5.6's original-games/characters and legitimate-work paragraphs, are left out on purpose: Noa does not add prompt text that narrows what a model can do or how it executes.
- `ScheduleWakeup` and the dynamic `/loop` prompt: no `noop` parameter (Noa does not collapse quiet ticks), no autonomous-loop sentinel (a bare `/loop` passes `/loop`), no cloud/brief/PR-label sections, and only the 5-minute and 1-hour cache-TTL variants.
- Noa-only tools and parameters, so their descriptions have no upstream text: `SendMessage` (continues subagents without agent teams), `ListAgents`, `EnterWorktree` `path`, `ExitWorktree`.
- `Read` results carry no malware reminder on any provider. The security policy covers malicious use instead: it is in the main prompt head, and Noa also adds it to subagent prompts.
- `WebFetch` page summaries have no 125-character quote limit; whole articles and song lyrics stay excluded.
- Verbose `Bash` git section: reading surrounding code is allowed when the diff is not enough, and task tools and agents are not banned. Git config edits need an explicit request; a force push to main needs the user to name that branch.
- Verbose `Grep` and `Bash`, and `PowerShell`: `grep`/`rg`/`Select-String` may filter another command's output in a pipeline; file searches still go to `Grep`. Upstream's native macOS build drops `Grep`/`Glob` by default because it embeds `ugrep` and `bfs`; Noa embeds neither, so it keeps both tools.
- Verbose `WebSearch`: softer Sources rule, and "US-only" only when Anthropic's search backs the call.
- Fable identity is limited to the known `claude-fable-5` / `-5-1` / `-5-2`; upstream also skips models whose catalog status is "described", which Noa cannot read.
- Brand and path renames (`Noa Claude`, `.noa/`).

