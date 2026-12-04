# CLAUDE.md

Noa Claude — a local-first, multi-provider coding agent (React/Ink TUI + non-interactive `--print`). Toolchain is **Bun**, not npm/node. Privacy defaults are hardcoded: no telemetry, no remote policy or settings fetch.

- Verify behavior with E2E tests, not new unit tests, and add a permanent test only when it catches a regression an existing E2E misses. End each E2E run with a reproducible artifact: exact command, revision, inputs, observed output, exit status.
- Probe and E2E sessions that exercise harness behavior (tool calls, subagents, Monitor, compaction) run with `--model claude-haiku-5-5`.
- Assemble credential-shaped fixtures at runtime (join string fragments); push protection rejects a committed token-shaped literal even when obviously fake.
- `typecheck` proves little: ~85% of non-test source carries `@ts-nocheck`, and `bun run check:nocheck` only lets that baseline shrink.
- Comments and identifiers are in English and don't name another app that a design or asset was borrowed from; string literals used as examples may stay in their original language, and protocol tokens such as `codex-file-citation` are not comments.
- Resolve the user dir with `getClaudeConfigHomeDir()` (`src/utils/envUtils.ts`); never hardcode `~/.noa`.
- Path-scoped rules in `.claude/rules/` load when you touch matching files; `docs/product-governance.md` is authoritative for the command surface.

## Commit and push

- Commit only when the user says "commit" in the current request; commit on `master`, no feature branches, and never push unless asked.
- Commit messages must not describe work as an upstream port.
- Chain commit and push with `&&`; if the commit fails, stop and ask.
- Before pushing, check `git status` for an unexpected ahead state and that `git log origin/master..HEAD` holds only commits you were asked to push.
- Pushing to `master` bypasses the required `ci-ok` check: say so first, then check `ci-ok` on the pushed commit instead of calling the push CI-green.

**Why:** an unauthorized commit, an unwanted feature branch, and a push that carried another session's unreviewed commit.
