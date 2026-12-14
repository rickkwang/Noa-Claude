# CLAUDE.md

Noa Claude — a local-first, multi-provider coding agent (React/Ink TUI + non-interactive `--print`). Toolchain is **Bun**, not npm/node. Privacy defaults are hardcoded: no telemetry, no remote policy or settings fetch.

- Verify behavior with E2E tests, not new unit tests, and add a permanent test only when it catches a regression an existing E2E misses. End each E2E run with a reproducible artifact: exact command, revision, inputs, observed output, exit status.
- Probe and E2E sessions that exercise harness behavior (tool calls, subagents, Monitor, compaction) run with `--model claude-haiku-5-5`.
- Assemble credential-shaped fixtures at runtime (join string fragments); push protection rejects a committed token-shaped literal even when obviously fake.
- `typecheck` proves little: ~85% of non-test source carries `@ts-nocheck`, and `bun run check:nocheck` only lets that baseline shrink.
- Comments and identifiers are in English and don't name another app that a design or asset was borrowed from; string literals used as examples may stay in their original language, and protocol tokens such as `codex-file-citation` are not comments.
- Resolve the user dir with `getClaudeConfigHomeDir()` (`src/utils/envUtils.ts`); never hardcode `~/.noa`.
- Path-scoped rules in `.claude/rules/` and `gui/CLAUDE.md` load when you touch matching files; `docs/product-governance.md` is authoritative for the command surface.

## Commit and push

- Commit only when the user requests a commit in the current task. Do not push unless asked.
- Commit only your own changes. When a file also holds uncommitted edits you did not make, stage only your hunks and leave the rest uncommitted.
- Work goes straight to `master`, without pull requests. GitHub accepts a push there only for a commit whose `ci-ok` is green, so run CI first with `git push origin master:develop`, push `master` once it passes, then delete the remote `develop`. Before pushing, check that the outgoing commits carry only the authorized changes.
- Commit messages must not describe work as an upstream port. If a commit fails, stop before pushing.
- Release only from a commit on `origin/master` after verifying `ci-ok` for that exact revision.
