# Feature flags

Read before editing code gated by `feature(...)`.


`feature('FLAG')` from `bun:bundle` is not a runtime module: `build.ts` rewrites `src/**.ts(x)` in place before bundling, replacing each call with a `true`/`false` literal for DCE (restored in a `finally`).

- Keep `feature('X')` an inline literal call, directly as an `if` or ternary condition (Bun rejects `feature('X') && …` when running from source) — never alias, wrap, or compute the name.
- Baseline enables `DEFAULT_FEATURES` (`launcher-config.js`), which `bun run dev:source` also passes as `--feature=` flags; `--feature-set=dev-full` adds `fullExperimentalFeatures`; unknown flags → `false`.
- Some flags gate modules absent from this fork. A green `build:dev:full` only proves the bundle resolves — placeholder modules must still export every name their call sites read, or the binary dies at startup/first turn (CI runs `e2e-agent-loop.mjs --entry dist/main-dev.js` for this). `FEATURES.md` is the authoritative audit.

