# Noa desktop app

## Acceptance

Match verification to the affected behavior. For UI changes, inspect the rendered result and exercise affected interactions, preferably headlessly. For server or protocol changes without UI impact, use targeted integration or bridge E2E checks. Report any native behavior left unverified.

Electron steals focus. Ask before starting or restarting it, including Electron E2E. After approval, restart only the relevant Noa instance and any affected GUI server; `bun run desktop` in `gui/` serves current source. Identify the window by this project's Electron PID (`pgrep -f 'gui/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'`), not the shared app name. Never interact with another app's windows.

## Visual references

Use the reference the user names. List the target components before editing, match the requested components and measurements against the reference, and verify the rendered result. A visual reference alone does not authorize new interactions, structural changes or adjacent redesigns. Follow explicit scope expansions.

When requested, Claude desktop assets are in `/Applications/Claude.app/Contents/Resources/ion-dist.asar`. Extract them into an isolated directory with `node gui/node_modules/@electron/asar/bin/asar.js extract <asar> <dir>` (avoid `bunx`, which fails on sandbox tempdir). Look up strings in `i18n/en-US.json` and trace their IDs to `assets/v1/*.js`.
