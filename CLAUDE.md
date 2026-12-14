# CLAUDE.md

Noa Claude — a local-first, multi-provider coding agent (React/Ink TUI + non-interactive `--print`). Toolchain is **Bun**, not npm/node. Privacy defaults are hardcoded: no telemetry, no remote policy or settings fetch.

- Verify behavior with E2E tests, not new unit tests, and add a permanent test only when it catches a regression an existing E2E misses. End each E2E run with a reproducible artifact: exact command, revision, inputs, observed output, exit status.
- Probe and E2E sessions that exercise harness behavior (tool calls, subagents, Monitor, compaction) run with `--model claude-haiku-5-5`.
- Assemble credential-shaped fixtures at runtime (join string fragments); push protection rejects a committed token-shaped literal even when obviously fake.
- `typecheck` proves little: ~85% of non-test source carries `@ts-nocheck`, and `bun run check:nocheck` only lets that baseline shrink.
- Comments and identifiers are in English and don't name another app that a design or asset was borrowed from; string literals used as examples may stay in their original language, and protocol tokens such as `codex-file-citation` are not comments.
- Resolve the user dir with `getClaudeConfigHomeDir()` (`src/utils/envUtils.ts`); never hardcode `~/.noa`.
- Path-scoped rules in `.claude/rules/` load when you touch matching files; `docs/product-governance.md` is authoritative for the command surface.

For tasks touching `gui/`, read and follow `gui/CLAUDE.md` before editing or verifying GUI code.

## Path-scoped rules

If your client does not load `.claude/rules/` automatically, check each rule's `paths` frontmatter against the files you plan to change. Read and apply every matching rule before editing; recheck if the file list changes. The frontmatter is the source of truth for which paths match.

- Startup and launchers: [startup](.claude/rules/startup.md).
- Model requests and compaction: [preserved thinking](.claude/rules/preserved-thinking.md), [prompt cache](.claude/rules/prompt-cache.md).
- Skills and hooks: [skill hooks](.claude/rules/skill-hooks.md).
- Task lifecycle and session storage: [task status](.claude/rules/task-status.md), [transcripts](.claude/rules/transcripts.md).
- Test changes: [testing](.claude/rules/testing.md).

## Commit and push

- Commit only when the user requests a commit in the current task. Do not push or open a pull request unless asked.
- Changes to `master` go through a pull request and the required `ci-ok` check; do not push directly to `master`. Use a scoped branch when preparing an authorized pull request. A solo maintainer does not need a second reviewer.
- Commit messages must not describe work as an upstream port. If a commit fails, stop before pushing.
- Before pushing, inspect the working tree and the commits relative to the target branch. Push only the changes authorized for that pull request.
- Release only from the merged commit after verifying `ci-ok` for that exact revision.

**Why:** avoid carrying unrelated work or shipping a revision that did not pass CI.
