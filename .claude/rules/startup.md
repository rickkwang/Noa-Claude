---
paths:
  - "src/main.tsx"
  - "src/entrypoints/**"
  - "run-noa.js"
  - "bin/noa.js"
  - "launcher-config.js"
  - "build.ts"
---

# Startup and bundling

**Both `dist/main.js` (with `dist/chunks/`) and the compiled binary are code-split** per `import()`, so fast paths load only the bootstrap chunk (`dist/main.js --version` ~10ms, `dist/cli --version` ~10ms). Every static import in `main.tsx` loads on every launch. Keep `gui/scripts/prepare-desktop-runtime.mjs` copying `dist/chunks/` alongside `dist/main.js`.

- `run-noa.js` — validates `launcher-config.js`, lockfile-guarded auto-rebuild of `dist/main.js` when source is newer (`CLAUDE_CODE_LAUNCHER_AUTO_REBUILD`), then imports it. It, `bin/noa.js`, `launcher-config.js`, and `build.ts` are plain JS run by Bun and must work with `dist/` stale or missing.
- `src/entrypoints/cli.tsx` — `bootstrapCli()` (exported as `main`): fast paths (`--version`, MCP subservers), then lazy-imports `main.tsx`. Keep its imports dynamic (`check:runtime` asserts `--version` never evaluates `main.tsx`). The appended bootstrap calls `bootstrapCli()` as a bare identifier, so the name must stay unique in bundle scope. `dev:source` uses the same bootstrap.
