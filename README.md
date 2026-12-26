# Noa Claude

A local-first coding agent for software work — in your terminal or as a desktop app. Long sessions, resumable forks, any model provider, and privacy defaults that don't require configuration.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/desktop-dark.png">
  <img alt="Noa Agent desktop app: the agent explains the root cause of a failing test and reports the two files it fixed" src="docs/images/desktop-light.png">
</picture>

Noa is a productized reconstruction based on publicly exposed Claude Code source, independently maintained for developers who want local control, provider flexibility, and continuity features that hold up under real daily use.

## See It Work

Every screenshot here is a real run: the same prompt — *"`bun test` is failing on the invoice totals. Find the root cause, fix it, and make sure all tests pass."* — against a small demo repository with two floating-point bugs.

### Desktop app

Describe the task, watch the agent run commands, and review what it changed without leaving the window. The right panel holds the file tree, a working-tree diff with per-hunk stage/revert and a local browser preview; a terminal opens in the bottom panel. Conversations fork and rewind from the task menu, and settings, permission rules and MCP servers are edited in the app. The app runs on this computer and shares `~/.noa` with the CLI — see [Desktop App](#desktop-app-macos-apple-silicon).

<img alt="The Changes panel with the applied diff beside the conversation that explains the fix" src="docs/images/desktop-review.png">

### Terminal

The same agent as an interactive TUI, or non-interactive with `noa -p`. Sessions resume after compaction, fork into background sessions (`/background`, `noa agents`) and rewind code and conversation together (`/rewind`).

<img alt="Noa Claude in a terminal: the agent finds the floating-point root cause, fixes two files and reports all three tests passing" src="docs/images/cli-fix.png">

### Any provider

Switch between saved provider profiles with `/provider`: Anthropic, OpenAI-compatible endpoints, a ChatGPT plan, Bedrock, Vertex, Foundry, and Anthropic-compatible services such as Kimi, MiniMax and DeepSeek. Different sub-agents can run on different models. See [Multi-Provider Support](#multi-provider-support).

<img alt="The /provider picker listing Anthropic, MiniMax, Kimi Code, DeepSeek and ChatGPT profiles" src="docs/images/cli-providers.png">

## Quick Start

Prerequisites: [Bun](https://bun.sh) (CI tests 1.3.9) and [ripgrep](https://github.com/BurntSushi/ripgrep) (`brew install ripgrep` / `apt install ripgrep`) — file search is built on the system `rg` and fails with an install hint when it is missing.

Install with `curl`:

```bash
curl -fsSL https://raw.githubusercontent.com/rickkwang/Noa-Claude/v1.35.0/install.sh | bash
```

Install from a repository checkout:

```bash
git clone https://github.com/rickkwang/Noa-Claude.git && cd Noa-Claude
./install.sh
```

Run from source without installing:

```bash
bun run dev:source
```

Typical first session:

```bash
noa
/login
/doctor
/help
```

Then open a project and ask for real work: fix a bug, explain a subsystem, review a diff, or fork a branch of investigation with `/fork`.

## Update & Uninstall

Update (checks the latest release tag first, then re-runs the curl installer; the new build is smoke-tested and the previous install is restored if it fails):

```bash
noa update          # prompts before re-running the installer
noa update --yes    # non-interactive
```

Uninstall (stops this copy's background sessions, removes `~/.local/bin/noa` symlink and `~/.noa/install/`, scrubs installer-created shell aliases; config is preserved; interactive sessions of this copy and the background session running the uninstall are named, not stopped):

```bash
noa uninstall
noa uninstall --purge   # ALSO removes ~/.noa (settings, plugins, history) and stops every background session; refuses while an interactive session, or the session running it, could write ~/.noa back; a custom CLAUDE_CONFIG_DIR is never removed automatically
noa uninstall --yes     # non-interactive
```

If `~/.local/bin` is not on your `PATH`, the installer prints the line to add — `noa uninstall` will not remove it automatically. Uninstall works even with broken settings or missing model credentials. `--purge` removes the default user config directory; shared Keychain credentials, external caches (including Bun's package cache from the install), project `.noa/` files, and editor/terminal settings are preserved.

Keep your config directory outside the installation directory. Install, update, and ordinary uninstall refuse a config directory inside the installation directory; move it outside first to preserve your settings and history.

## Desktop App (macOS 13+, Apple silicon)

Download `Noa-Agent-<version>-arm64.dmg` from the latest `gui-macos13-v*` release on [GitHub Releases](https://github.com/rickkwang/Noa-Claude/releases), open it, and drag **Noa Agent** into Applications.

The app is signed with a self-signed certificate, not an Apple Developer ID, and is not notarized. On first launch macOS may say it cannot be opened: go to System Settings → Privacy & Security and click **Open Anyway**, or run `xattr -dr com.apple.quarantine "/Applications/Noa Agent.app"` once.

Updates: the app checks GitHub Releases shortly after launch and every 15 minutes. A newer compatible desktop release downloads in the background, with its progress next to **Settings** at the bottom of the sidebar; the download's SHA-512 is checked against the release metadata, and a verified download is kept across restarts. **Update** then asks to confirm, quits (stopping running tasks), replaces the app and reopens it. Nothing installs until you confirm. The previous app is kept until the new workspace confirms startup. If the update cannot launch, crashes during startup, or does not become ready, the updater restores and reopens the previous app. If you quit during the startup check, it restores the previous app without reopening it. The app is exchanged atomically, and the next launch can recover an interrupted update. **Noa Agent → Check for Updates…** runs the check on demand. Set `DISABLE_UPDATES=1` to turn checks off.

The desktop app supports conversation forks, confirmed conversation/file rewind, and scoped permission-rule and MCP-server editing through the CLI.

On macOS 12, keep the last compatible build from the legacy `gui-v*` releases. If your installed app cannot see newer releases after you upgrade macOS, install the latest desktop DMG once.

Development notes for the desktop app are in [docs/desktop-gui.md](docs/desktop-gui.md).

The app bundles its own copy of the CLI runtime, so the app and `noa update` update separately. Each version is published as both `vX.Y.Z` (CLI) and `gui-macos13-vX.Y.Z` (desktop) with the same number, so the two stay in step when both are updated.

Uninstall: quit the app and drag it from Applications to the Trash. To also remove its window state and browser profile, delete `~/Library/Application Support/Noa Agent`. Your CLI configuration and credentials in `~/.noa` are shared with the `noa` CLI and are not removed.

## Core Features

The session-fork workflow (`/fork`) is smoke-checked. Other listed commands are non-baseline — see [docs/product-governance.md](docs/product-governance.md).

**Sessions**
- `/fork` — Create a resumable fork of the current conversation
- `/background` (alias `/bg`) — Fork the conversation into a background session and free the terminal; ← on an empty prompt moves it and opens the agents view. `noa agents` opens the view directly (enter or → opens a session, ← returns to the list, ctrl+x stops then deletes, ctrl+r renames, ctrl+t pins, ? lists the keys; a session left finished, waiting for a prompt or stopped on an API error, and unattached for an hour, is stopped; one never sent a prompt is removed after five minutes; pinned ones are kept); `noa --bg '<task>'` starts one from the shell (in a folder whose trust prompt you have accepted; a background session skips first-run onboarding, and any other startup prompt lists it under Needs input until you attach) and `noa attach|logs|stop|kill|respawn|rm <id>` and `noa reply <id> <message>` manage them. `/resume` marks conversations a background session is running (`bg:<id>`) and won't open them twice
- `/resume` — Resume a previous conversation
- `/compact` — Summarize long conversations to preserve context
- `/clear` — Clear the current conversation and start fresh
- `/export` — Export conversation to a file
- `/rename` — Rename the current session
- `/rewind` (aliases `/checkpoint`, `/undo`) — Restore the code and/or conversation to a previous point
- `/code-review` (alias `/review`) — Review the local diff, a PR, a branch, or a path at effort tiers `low` through `max`; `--fix` applies findings, `--comment` posts them to a PR, `--max-findings` caps the count
- `/goal` — Set a long-running objective that survives turns: auto-continues with turn/token limits and an optional verify command (details in [docs/operating-guide.md](docs/operating-guide.md))

**Provider routing**
- `/provider` — Switch between saved provider profiles (JSON-based, stored in `~/.noa/provider-profiles.json`)
- `/model` — Switch model or list available models
- `/advisor` — Let the model consult a stronger advisor model at key moments (direct Anthropic API only)
- `/login` / `/logout` — Authenticate with your Anthropic account via OAuth (Anthropic-specific)

**Verification and diagnostics**
- `/doctor` (alias `/checkup`) — Agentic health check: runs read-only diagnostics
  (install health, unused skills/MCP servers/plugins, bloated or duplicated memory
  files, slow hooks, permission tuning) and proposes fixes behind a confirmation
  gate. Costs tokens and needs a working model. For the static install-diagnostics
  screen — zero tokens, no model, no network, plain text in a terminal or a pipe —
  run `noa doctor` in a terminal.
- `/status` — Inspect runtime state, MCP, plugins, and agents
- `/usage` (aliases `/cost`, `/stats`) — View session cost, plan usage, and stats

**Configuration**
- `/config` — View and edit settings
- `/output-style` — Pick how Noa communicates in its responses (same picker as `/config` → Output style)
- `/skills` — View skills from all sources together; Enter/Space cycles modes, `/` searches, `t` sorts by token usage, and Esc saves and closes
- `/reload-skills` — Re-scan skill directories after editing `SKILL.md` files mid-session
- `/pause-memory` — Pause auto-memory reads and writes for this session only
- `AGENTS.md` / `CLAUDE.md` — Project-level context files

## Keyboard Shortcuts

Default bindings from `src/keybindings/defaultBindings.ts`. Some bindings (e.g. `ctrl+shift+b`) are feature-gated and absent from the default build.

To change them, add a `keybindings.json` to the Noa config directory (`~/.noa` by default), or ask Noa to rebind a key. Your entries override the defaults, `null` unbinds a key, and saved changes apply without a restart. `/doctor` lists invalid entries. `--safe-mode` ignores the file.

```json
{ "bindings": [{ "context": "Chat", "bindings": { "ctrl+t": "chat:stash" } }] }
```

| Shortcut | Action |
|----------|--------|
| `ctrl+t` | Toggle todo list |
| `ctrl+o` | Toggle transcript mode |
| `ctrl+shift+b` | Toggle brief-only view (feature-gated) |
| `ctrl+l` | Clear screen and force full redraw (recovery path) |
| `ctrl+x ctrl+e` / `ctrl+g` | Open external editor |
| `ctrl+s` | Stash chat input |
| `ctrl+enter` / `ctrl+x ctrl+s` | Send queued input now: moves running shells and subagents to the background instead of cancelling the turn (`ctrl+enter` needs a terminal that reports it). In fullscreen, the hint under a queued message is clickable too |
| `ctrl+r` | History search |
| `escape` | Abort current operation |
| `ctrl+c` | Interrupt the running turn; press twice when idle to exit |
| `shift+enter` | Multi-line input |
| `shift+tab` | Cycle through chat modes (default / auto-accept / plan) |

## Multi-Provider Support

Noa ships first-party support for multiple backends:

| Provider | Environment | Enable |
|----------|-------------|--------|
| Anthropic (default) | `ANTHROPIC_API_KEY` | default |
| OpenAI-compatible | `OPENAI_BASE_URL` + `OPENAI_API_KEY` | `CLAUDE_CODE_USE_OPENAI=1` |
| AWS Bedrock | `ANTHROPIC_BEDROCK_BASE_URL` + AWS credentials | `CLAUDE_CODE_USE_BEDROCK=1` |
| Google Vertex | `ANTHROPIC_VERTEX_PROJECT_ID` + region vars | `CLAUDE_CODE_USE_VERTEX=1` |
| Microsoft Foundry | `ANTHROPIC_FOUNDRY_RESOURCE` + `ANTHROPIC_FOUNDRY_API_KEY` | `CLAUDE_CODE_USE_FOUNDRY=1` |

Provider profiles enable saved configurations for providers like Kimi, MiniMax, DeepSeek, and other Anthropic-compatible endpoints using Bearer token auth (`ANTHROPIC_AUTH_TOKEN`). With a custom `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY` is sent as `X-Api-Key` and `ANTHROPIC_AUTH_TOKEN` as `Authorization: Bearer`; set the one your gateway expects.

To use a ChatGPT plan instead of an API key, run `/login` → provider setup → **ChatGPT**. It signs in through the browser ([Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)), stores the tokens in `~/.noa/chatgpt-auth.json`, and sends requests to the OpenAI Responses API (`store: false`, encrypted reasoning replayed across tool calls).

Optional per-profile fields in `~/.noa/provider-profiles.json` declare what the endpoint serves; each merges over the built-in defaults for that provider:
- `contextWindows` — `{ "<model>": <tokens> }`
- `effortLevels` — `{ "<model>": ["low", "high", "max"] }` (`[]` declares none)
- `maxOutputTokens` — `{ "<model>": { "default": <n>, "upperLimit": <n> } }`
- `tierModels` — `{ "opus": "<model>", "sonnet": "<model>", "haiku": "<model>", "subagent": "<model>" }`: the model each Claude tier alias and subagents resolve to. `api.deepseek.com` gets DeepSeek's documented split by default (Opus/Sonnet → the profile's model, Haiku/subagent → `deepseek-flash`); set it explicitly when the endpoint sits behind a gateway, otherwise DeepSeek maps an unpinned Opus alias to `deepseek-v4-pro` server-side.

Changing a profile's `baseUrl` clears these fields.

**Web search:** WebSearch uses Anthropic's server-side search on the Anthropic API, Vertex and Foundry, OpenAI's hosted web search with a ChatGPT sign-in, and Google Search grounding on a Gemini endpoint. Elsewhere (Bedrock, other OpenAI-compatible or Anthropic-compatible endpoints) searching needs a search API you configure, which then serves every provider; until then a WebSearch call returns these setup steps for the model to pass on:
- `NOA_CLAUDE_WEB_SEARCH_BACKEND` — `searxng`, `brave` or `tavily`
- `NOA_CLAUDE_WEB_SEARCH_URL` — SearXNG instance URL (`searxng` only)
- `NOA_CLAUDE_WEB_SEARCH_API_KEY` — Brave or Tavily key

Queries go to the configured service. SearXNG needs its JSON output format enabled.

**OpenAI-compatible configuration:**
- `OPENAI_BASE_URL` — API endpoint (default: `https://api.openai.com/v1`)
- `OPENAI_API_KEY` — API key
- `OPENAI_MODEL` — Model override (default: `gpt-4o`)

**AWS Bedrock:**
- `ANTHROPIC_BEDROCK_BASE_URL` — Optional custom endpoint
- `AWS_REGION` or `AWS_DEFAULT_REGION` — Region (default: `us-east-1`)
- `AWS_BEARER_TOKEN_BEDROCK` — API key auth (bypasses AWS SDK auth)

**Google Vertex:**
- `ANTHROPIC_VERTEX_PROJECT_ID` — GCP project ID
- `VERTEX_REGION_CLAUDE_*` — Per-model region override
- Auth: `GOOGLE_APPLICATION_CREDENTIALS` or ADC

**Microsoft Foundry:**
- `ANTHROPIC_FOUNDRY_RESOURCE` — Azure resource name
- `ANTHROPIC_FOUNDRY_BASE_URL` — Optional full endpoint override
- `ANTHROPIC_FOUNDRY_API_KEY` — API key auth
- Auth without key: Azure AD via `DefaultAzureCredential`

## Capability Highlights

- **Multi-Provider Support** — OpenAI-compatible, AWS Bedrock, Google Vertex, Microsoft Foundry, and Anthropic's first-party API.
- **Sub-Agent Orchestration** — Assign different models to different agents via `settings.json` (`agentModels`, `agentRouting`).
- **Checkpoints** — `/rewind` restores both code and conversation state to a previous point, not just the chat transcript.
- **Long-running Goals** — `/goal` keeps an objective alive across turns with an evaluator loop, auto-continue limits, token budgets, and an optional shell verify command.
- **MCP Tool Compaction** — MCP tool results (`mcp__<server>__<tool>`) are always compactable, often cutting token use on MCP-heavy sessions.
- **128k Fallback** — Unknown OpenAI-compatible models use a conservative 128k context window to prevent compact threshold underestimation.
- **Auto-fix Hook** — After file edits, automatically run configurable lint/test commands (configured in `settings.json` under `autoFix`).
- **SSRF Protection** — URL resolution validated against IPv4/IPv6 private ranges before outbound HTTP requests.
- **TUI Mode** — `/tui` switches between default and fullscreen (no-flicker) terminal layout.
- **Focus View** — `/focus [on|off]` (fullscreen only) folds each turn to your prompt, one summary row for the tool work, and the final response; the model is told to put everything in that final message. `"viewMode": "focus"` in settings pins it on.
- **PR Intent Scan** — CI checks PR added lines for suspicious links/download patterns and fails on high-severity findings.
- **Privacy** — see the [Privacy](#privacy) section below.

## Architecture

```
Entry → QueryEngine → Agent Loop → Tools / Services / State
```

| Subsystem | Path | Purpose |
|-----------|------|---------|
| Commands | `src/commands/` | Slash commands (see `docs/product-governance.md` for baseline / non-baseline split) |
| Tools | `src/tools/` | Tool implementations (file, shell, web, tasks, MCP, computer) |
| Components | `src/components/` | React TUI components |
| Hooks | `src/hooks/` | React state and side-effect hooks |
| Structured I/O | `src/cli/structuredIO.ts` | SDK bidirectional streaming and session tracking |
| Services | `src/services/` | Backend services (API, MCP, OAuth, LSP, autoFix) |
| Utils | `src/utils/` | Shared utilities (git, auth, file, session, ssrf) |

## Build Commands

| Command | Output |
|---------|--------|
| `bun run dev` | Build dev bundle and run `dist/main-dev.js` |
| `bun run dev:source` | Run directly from source |
| `bun run build` | Production JS bundle to `dist/main.js` |
| `bun run build:dev` | Dev build |
| `bun run build:dev:full` | Dev build + expanded experimental feature set |
| `bun run compile` | Standalone binary at `dist/cli` |

All builds require [Bun](https://bun.sh).

## Runtime Toggles

- `NOA_CLAUDE_NO_FLICKER=1` — Enable fullscreen anti-flicker layout
- `NOA_CLAUDE_DISABLE_MOUSE=1` — Fullscreen layout with mouse tracking off
- `NOA_CLAUDE_DISABLE_MOUSE_CLICKS=1` — Mouse tracking on, clicks ignored
- `NOA_CLAUDE_IMAGE_THUMBNAILS=0` — No image thumbnails in the fullscreen transcript and prompt (Ghostty and kitty 0.28+, outside tmux; click one to enlarge it)
- `CLAUDE_CODE_HIDE_CWD=1` — Hide cwd from status bar
- `DISABLE_UPDATES=1` — Disable automatic update checks
- `NOA_CLAUDE_STREAMING_TOOL_EXECUTION=0` — Wait for the full model response before running tools (by default tools start while the response is still streaming)
- `NOA_CLAUDE_MAX_CONCURRENT_AGENTS=N` — Cap concurrent foreground and background ordinary local subagents together (default 20; `0` disables the cap; `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` is also read). A parent waiting for a child retains its slot; a full budget rejects new spawns or resumes. Moving a running agent to the background keeps its slot.
- `NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT=1|0` — Force the compact (`1`) or long (`0`) system prompt instead of letting the model decide. See [System prompt length](docs/system-prompt.md)
- `NOA_CLAUDE_BASH_FIRST=1|0` — Enable or disable the Auto/Bypass bash-first tool reminder. By default it is on only for first-party Opus 5.5, Fable 5.1 and Mythos 5.1 (models whose prompt bundle enables it); other models, including untrusted third-party identities, get none. It applies only when Bash and Edit or Write are available
- `NOA_CLAUDE_BASH_FIRST_VARIANT=strict|relaxed` — Override the bash-first wording. By default Opus 5.5 gets `relaxed` (dedicated tools remain preferred for fragile edits); other models get `strict`
- `NOA_CLAUDE_NEW_INIT=1` — Opt `/init` in to the interview-style setup flow (existing-file branch, proposal review, optional skills/hooks) instead of the single-shot prompt
- `NOA_CLAUDE_PROMPT_CACHE_1H=1|0|<patterns>` — Opt in to the 1-hour prompt-cache TTL. Off by default, and it should stay off unless your rhythm is genuinely interrupted. See [1-hour prompt cache](docs/prompt-cache.md)
- `CLAUDE_CODE_DISABLE_CRON=1` — Turn off `/loop` and the `CronCreate` / `CronDelete` / `CronList` / `ScheduleWakeup` tools, and stop already scheduled jobs from firing. `--restricted` and `--safe-mode` also turn them off
- `DISABLE_FEEDBACK_COMMAND=1` or `DISABLE_BUG_COMMAND=1` — Turn off `/feedback`
- `--restricted` / `NOA_CLAUDE_RESTRICTED=1` — Restricted mode. Removes Bash, Monitor, PowerShell, REPL and WebFetch unless `--tools` names them, turns off scheduled prompts (`/loop` and the Cron tools), ignores user/project/local settings files (managed settings and `--settings` still apply; add `--strict-mcp-config` to skip MCP too), keeps writes inside the working directories (`--add-dir` included), and refuses bypassPermissions. Read confinement and the approval gate for settings/git/tool-config writes are not yet enforced beyond the existing permission checks
- `--safe-mode` / `NOA_CLAUDE_SAFE_MODE=1` — Start with customizations disabled (CLAUDE.md, skills, plugins, hooks, MCP, custom commands and agents, output styles, keybindings, custom themes, scheduled prompts) for troubleshooting. Policy-managed settings still apply, and auth, model selection, built-in tools other than the Cron tools, and permissions work normally. Unlike `--bare`, keychain and OAuth reads are not disabled
- `NOA_CLAUDE_REPORT_FINDINGS=1` — Offer the `ReportFindings` tool, which hands code-review findings to a host UI as a typed list. Only set it from a host that renders that list: the TUI shows just `level · N findings`, so off by default the model reports findings as text
- `NOA_CLAUDE_DISABLE_BACKGROUND_DEADLINE=1` — In `--print`/SDK sessions, let background Bash commands run without a time limit. By default a background command is stopped after 30 minutes, or after its `timeout` when started with `run_in_background` (at most 2 hours), and the model is notified; interactive sessions never apply a limit

Legacy `CLAUDE_CODE_*` names are still accepted for compatibility; `NOA_CLAUDE_*` is preferred.

## Privacy

Hardcoded privacy defaults — no configuration needed:

- All telemetry paths hard-disabled
- No remote feature-flag fetch
- Remote policy overlays hard-disabled
- Remote managed-settings overlay hard-disabled
- OpenAI-compatible requests send `store: false` to opt out of provider-side retention; Bedrock/Vertex/Foundry and Anthropic-compatible endpoints have no such field (the Anthropic Messages API does not define `store`)
- In-product help / docs links point to the project's own docs repo (e.g. `PRODUCT_MCP_URL`); not fetched by telemetry.

## Verification

```bash
bun run compile && ./dist/cli --version  # Compile and verify binary
bun run typecheck                        # Type check
bun test                                # Run all tests
bun test <path>                          # Run a single test file
```

Default local maintenance checks:

```bash
bun run check:runtime                    # Runtime health check
bun run smoke:features                   # Feature surface smoke
bun run smoke:engine                     # Engine smoke (no live API)
bun run scan:pr-intent                   # Block suspicious PR links
bun run e2e:web-search                   # WebSearch on ChatGPT, Gemini and a configured search API (needs compile)
```

Release candidate provider check:

```bash
bun run smoke:engine:live                # Live provider smoke (needs ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN)
```

Cost and cache review (reads local transcripts only, no API calls):

```bash
bun run profile:usage                    # Token/cost profile of past sessions
bun run profile:usage -- --days 14       # Restrict to a window; --project <substr>, --json
```

## Engineering Bar

Core stability signals treated as non-negotiable:

- Interactive startup stays alive
- `--print` stays usable for non-interactive coding
- Resume/continue survive compaction and transcript recovery
- MCP startup degrades gracefully instead of blocking
- Tool orchestration preserves permission boundaries and retry safety
- Remote/session plumbing keeps trust, auth, and reconnect explicit
- SSRF protection validates all outbound URLs against private address ranges

See [docs/operating-guide.md](docs/operating-guide.md) for runtime, session, worktree, and agent documentation. See [docs/product-governance.md](docs/product-governance.md) for command surface governance.

## License

This repository is a reconstruction based on publicly exposed source code. The original Claude Code source is the property of Anthropic.

- Not an official Anthropic release or supported product
- Independently maintained — this project does not actively track or sync upstream Claude Code source changes
- Anthropic, Claude, and Claude Code are trademarks of their respective owners
