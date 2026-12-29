# Product Governance

Last updated: 2026-10-13

This document replaces the separate command surface and feature gap notes with one product-facing control surface.

## Scope

This page covers two related concerns:

- command visibility and status
- current capability gaps

## Command Surface

### Product-Available

These are the baseline workflows that must remain discoverable and meaningful:

- `/fork`

### Implemented but Non-Baseline

These commands are callable, but they are not core product workflows:

- `/cleanup-data`
- `/clean-sessions`
- `/output-style`
- `/rate-limit-options`
- `/provider`
- `/rewind`
- `/goal`
- `/reload-skills`
- `/pause-memory`
- `/background`
- `/code-review` (alias `/review`)
- `/loop`
- `/advisor`
- `/auto-mode-setup`

Policy:

- keep behavior stable
- `/code-review` replaces the former `/review` prompt. The model may also start it through the Skill tool (asking permission unless a rule allows it, and choosing `max` only when explicitly asked); like other model-started forked skills it then runs as a background agent task named `@<skill>` (`@<skill>-2`… while an earlier run still has a task) that SendMessage can address, and reports back through a task notification, except in `--print` runs, with `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`, for a skill whose frontmatter sets `background: false`, when the concurrent subagent limit is reached, or while the same skill is already running in the background; only levels and limits the user types in an interactive session are remembered. It is not exposed through the MCP server. Only exact effort names are parsed as levels; an unrecognized `--flag` stops the review and names the valid flags, and other tokens remain review targets. With no target, reviews cover only uncommitted changes (`git diff HEAD`), never commits, including unpushed ones, and not untracked files, and the report says how many untracked files it left out; a branch or PR target covers commits; a path target also reads the non-ignored untracked files under it. `--fix` accepts an existing path inside the current working directory, including untracked paths, and confines its instructions to that target; PRs and targets outside that directory remain report-only. The review recipe follows Claude Code's per-model table. Models without their own entry get bug-and-conventions recipes: inline at `medium`–`xhigh`, subagent fan-out and verification only at `max`, each finding labeled `important`, `pre_existing` or `nit`. Every recipe runs only the correctness angles plus a conventions angle; reuse, simplification, efficiency and altitude review belongs to `/simplify`. On Opus 5.5 and later and on Fable, `medium`–`xhigh` add one second-look turn after the first list, capped at 25 findings unless the user set a limit; if it fails, the first list is still returned. The root `REVIEW.md` and those in folders above changed files are read from the base branch; only the root one may lower or leave out findings, never security ones. A PR number or URL, or a GitLab merge request (`!N`, an MR URL, or a number in a gitlab.com checkout), is read with an explicit `gh`/`glab` command and a stated fallback when it cannot be read; `--comment` on a GitLab target posts one MR note via `glab`. Outside `--print` text and JSON output, the JSON findings are shown as a numbered list. `--post` is ignored with a notice; `ultra` falls back to a local `max` review.
- do not claim full product parity
- promotion to baseline requires smoke coverage and user-value justification
- `/skills` shows all skill sources in one list. Enter/Space cycles modes, `/` searches, `t` sorts by token usage, and Esc saves and closes. Author-disabled model invocation is locked in the picker. `scripts/e2e-permission-lists.mjs --skills-only` covers the rendered controls, persistence, scrolling and narrow terminals.
- `/output-style` is a direct entry to the picker that `/config` hosts; both write `outputStyle` to local settings, so the two entry points must stay interchangeable
- Auto and Bypass permission modes use upstream-style mode attachments without periodic duplicates. Auto no longer duplicates the independent Proactive output style. Bash-first guidance is on by default only for first-party Opus 5.5, Opus 5.6, Fable 5.1 and Mythos 5.1 (the models whose prompt bundle enables it; Opus 5.5 and Opus 5.6 get the relaxed variant), and only when Bash and Edit or Write are available; `NOA_CLAUDE_BASH_FIRST=1|0` forces it on or off and `NOA_CLAUDE_BASH_FIRST_VARIANT=strict|relaxed` overrides the model-dependent variant. Legacy `CLAUDE_CODE_THRIFTY_SONIC` / `CLAUDE_CODE_COZY_TEAPOT` remain accepted; no remote rollout service is required. `scripts/e2e-agent-loop.mjs --case mode-auto`, `--case mode-bypass`, `--case mode-bypass-off`, `--case mode-bypass-opus55`, `--case mode-bypass-opus56`, and `scripts/e2e-startup-boundaries.mjs --case bypass-mode-prompt` cover the behavior
- `/background` (alias `/bg`), ← on an empty prompt, `noa agents`, `noa --bg`, `noa reply` and `noa attach|logs|stop|kill|respawn|rm` are one surface: background sessions run in detached PTY hosts with no daemon. `scripts/e2e-background.mjs` covers compiled terminal replies, permission dialogs and Fleet controls with a scripted local API; `scripts/e2e-agents-view.mjs` covers the broader live workflow in a throwaway config dir (needs tmux and a working model; provider env comes from the user's settings). Not covered: prewarmed spares, groups/pins, cloud sessions, and carrying running shells/subagents into the fork (the move asks first and stops them). Background sessions are isolated like upstream: Edit/Write/NotebookEdit into the shared checkout is rejected until the session calls EnterWorktree — `worktree.bgIsolation: "none"` (or `NOA_CLAUDE_BG_ISOLATION=none` / `CLAUDE_BG_ISOLATION=none`) works in place
- `/loop` and the `CronCreate` / `CronDelete` / `CronList` / `ScheduleWakeup` tools ship in the default build (`AGENT_TRIGGERS`). `/loop 5m <prompt>` schedules a recurring session job; without an interval the model self-paces with `ScheduleWakeup` (one pending wakeup, 60–3600 s, stopped with `stop: true` or Esc during a tick; a loop ends after 7 days) and can arm a `Monitor` to wake on events. Jobs fire only while the session is idle; resuming a session restores its session-only jobs and pending `/loop` wakeup, including across compaction (a `session_cron_carry` transcript record); a fork of a session that another process still runs leaves those jobs to it, and takes them only if that session ends within 15 s (the `/background` handover); a wakeup that fell due while the session was closed does not fire, and the resumed session gets a warning plus a reminder telling the model to reschedule only if the loop is still wanted; durable jobs live in `.noa/scheduled_tasks.json`. `CLAUDE_CODE_DISABLE_CRON=1`, `--restricted` and `--safe-mode` turn the scheduler and tools off. Session-only jobs are scheduled and cancelled without a permission prompt, since each tool call a fired prompt makes is checked as usual; a durable job still asks, and auto mode sends `CronCreate` to the classifier. `scripts/e2e-agent-loop.mjs` covers create/fire/list/delete without a prompt, a wakeup firing back into `/loop` with replace and stop, session jobs and the pending wakeup restored on `--resume` with and without compaction, left to a source that still runs on `--fork-session` and taken over from one that ends, a wakeup missed while closed, the `/loop`-wrapper refusal, a refused durable job, and the disable switch; `scripts/e2e-restricted-safe.mjs` covers the two modes
- Turn-end memory extraction ships in the default build (`EXTRACT_MEMORIES`): after each turn of an interactive or desktop-app session, a background agent saves memories the main model did not write. `autoMemoryExtractEnabled: false` turns it off; other `--print` runs need `autoMemoryExtractEnabled: true`; the desktop app opts in with `NOA_CLAUDE_HOST_MEMORY_EXTRACT=1`, which also allows background dreams (memory consolidation) there. `scripts/e2e-extract-memories.mjs` covers interactive default-on, the setting turning it off, and `--print` with and without the host opt-in, for dreams too
- The desktop app renders inline visuals: it starts agents with `NOA_CLAUDE_SHOW_WIDGET=1`, which enables the `ShowWidget` tool (HTML or SVG drawn in a sandboxed frame while the call streams). The TUI and other `--print` hosts leave it off, since they cannot draw it

- `/advisor [fable|opus|sonnet|off]` attaches the server-side advisor tool: the main model can consult a stronger model mid-turn. With no argument it opens a picker; a choice applies to the session and is saved as `advisorModel` in user settings (`--advisor <model>` sets it for one launch). It is available only on direct first-party Anthropic API requests (not Bedrock, Vertex, Foundry or a custom `ANTHROPIC_BASE_URL`; `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` turns it off), and an advisor weaker than the main model is not attached. The beta header is sent only while an advisor is configured or the history holds advisor blocks. When the API refuses the advisor, the request is retried once without it, and the advisor stays off for the conversation until `/clear` or compaction (for the whole process when the organization lacks it or the beta header is refused). Not ported: keeping the declared advisor fixed until `/clear` or `/compact`; changing it re-caches the prompt

Ordinary local subagents share a foreground/background concurrency budget (`NOA_CLAUDE_MAX_CONCURRENT_AGENTS`, default 20; `0` disables the cap). Spawns and resumes are refused when full, including when backgrounding is disabled; a waiting parent retains its slot and backgrounding keeps the same slot. Ordinary background subagents may use `SendMessage` for peer communication within inherited permissions and their configured tool restrictions. Explicit names address foreground and background subagents alike; reserved recipient names and names shaped like agent IDs are refused. Pending messages are checked again before normal completion, including after the final text response and SubagentStop hooks, within the existing turn limit. Consumed collaboration messages and model-visible hook/compaction attachments are recorded in the subagent transcript and retained on resume. If the turn limit prevents consumption, accepted inbox messages are saved as unanswered continuation context without another model call. Message identity and origin survive delivery and resume; peer messages identify their sender and transcript input remains human input. Sidechain tool results retain intervening context in their parent chain. The final inbox check and closing message admission happen synchronously. Both `SendMessage` and transcript input refuse messages during cleanup; transcript input retains the unsent draft for retry. `scripts/e2e-agent-coordination.mjs` covers name routing, final-response and hook-time delivery, collaboration history and fresh-process resume, parallel tool hook context, denied messaging, mixed capacity, slot reuse, nested refusal and resume capacity. `scripts/e2e-harness-state.ts` covers atomic inbox closure and rejection through the shared queue used by transcript input.

Sessions on the same machine can message each other (interactive, `--print` and background sessions; not `--bare` or `--restricted`). Each session listens on `<CLAUDE_CODE_TMPDIR, XDG_RUNTIME_DIR or /tmp>/noa-socks/<pid>.sock` (when that cannot start, for example because the path is longer than a Unix socket allows, the REPL transcript or stderr says why and messaging stays off) and publishes the socket and a token in `<config>/sessions/`; frames follow the peer protocol v1 (an auth line, then `user` messages wrapped in `<cross-session-message>` and `control` frames for `notify_when_idle`, `peer_idle_notice` and `peer_message_status`). A session's name is its `--name` or `/rename` title, else the generated session title, else `<directory>-<id prefix>`. `ListAgents` is always loaded; it names this session and lists live peers; `SendMessage` reaches a peer by name, `name [ref]` or the `uds:` address in a message's `from=` (a name that only prefixes a peer's returns the candidates with their refs), and `notify_when_idle` asks for one notice when the peer next goes idle or exits, at once if it is idle already; the notice reaches the model only when this session would accept that peer's messages, else only the transcript. A peer that refuses messages answers a subscription at once that no notice will come, a session that refuses messages itself does not subscribe, and a subscription unanswered for a day expires with a notice. A message whose serialized envelope passes the inbox's 1 MiB line limit is refused before sending. The inbox drops more than 20 messages a minute from one sender, a repeat of that sender's previous message within the same minute, and a message that would be held while 20 are held already, and tells the sender once a minute with a `dropped` delivery notice. A delivered message shows one line in the transcript; clicking it in fullscreen, or the transcript view, shows the whole body. A message reaches the model at the next tool round, or starts a turn when the session is idle. A message from a session in the other permission class (bypassing prompts or not) is held for the user and dropped after 5 minutes unanswered: the REPL asks once no command such as `/config` is open (`ctrl+x a` there delivers without review for the rest of the session, paused while the session bypasses permission prompts, or through user settings in every session, which also releases what other open sessions hold), while `--print` reports it as `system/peer_message_hold` events with stream-json output (on stderr otherwise) and drops it once its input closes; each message that gets in is reported as `system/peer_message_delivered`; the sender gets a delivery notice for held, delivered, declined, expired, refused and dropped messages. `crossSessionInbound` (`/config` → "Messages from your other sessions"): `"hold"` holds every message; `"accept"` delivers without review and is honored only in user or managed settings; `"refuse"` declines messages and idle-notice requests and drops what is held; the strictest `"refuse"` or `"hold"` of any enabled source wins, so a project cannot loosen the user's choice, and an unrecognized value holds like `"hold"`. Under a `"hold"` or unrecognized value the REPL does not offer always-deliver. More than 20 sends without a new user prompt (typed in the REPL, or a non-synthetic `--print` input) are refused as a likely loop. Remote Control, cloud sessions and file transfer are not part of this build, and `/peers` stays hidden. `scripts/e2e-cross-session.mjs` covers a question and answer with an idle notice, a held message that expires, a project `"accept"` that cannot override a user `"hold"`, a user `"accept"` that `--setting-sources` leaves out, an unrecognized value that holds, `"refuse"` dropping a held message, a subscription to an idle peer and to one that has not run a turn yet, two subscriptions to a busy peer that each get a notice, the loop limit, prefix resolution, a subscription to a peer that refuses, an oversized message, a flood of forged messages, and a sockets directory too long for a socket.

Tracked surfaces:

- `/cleanup-data`
- `/clean-sessions`
- `/output-style`
- `/rate-limit-options`
- `/provider`
- `/rewind`
- `/goal`
- `/reload-skills`
- `/pause-memory`
- `/background`
- `/code-review`
- `/loop`
- `/advisor`
- `/auto-mode-setup`

### Build-Excluded

These commands are intentionally not available in this build and must remain hidden:

- `/proactive`
- `/peers`
- `/remote-control`
- `/force-snip`
- `/subscribe-pr`

Policy:

- not registered in the runtime command loader; the loader's "unknown command" path is the user-visible failure mode
- `BUILD_EXCLUDED_ERROR_CONTRACTS` in `src/commands/buildExcluded.ts` retains a stable `E_BUILD_EXCLUDED_*` error ID per surface for governance/CI assertions only
- `/remote-control` here refers to the slash command surface; bridge/remote runtime code may exist but must remain unavailable in this build

Tracked surfaces:

- `/proactive`
- `/peers`
- `/remote-control`
- `/force-snip`
- `/subscribe-pr`

### Stub

These commands remain governance-only placeholders until implementation.

Policy:

- keep out of baseline docs
- keep them out of runtime command registration until implementation exists
- track implementation status in `FEATURES.md`

Tracked surfaces:

- `/autofix-pr`
- `/bughunter`
- `/good-claude`
- `/mock-limits`
- `/reset-limits`
- `/issue`

## Feature Gaps

The current gap inventory is split into three buckets:

- directly activatable but non-baseline
- build-excluded
- stubbed

The authoritative table lives in this document.

Startup modes are not slash commands and are tracked under "Runtime Modes Outside Slash Commands" in `FEATURES.md`. `--restricted` enforces:

- tool removal (Bash/Monitor/PowerShell/REPL/WebFetch unless named by `--tools`), refusal of `bypassPermissions`, ignoring user/project/local settings files, and disabling plugin language servers (`src/services/lsp/manager.ts`)
- read and write confinement to the working directories (also independently configurable via `permissions.blockFileToolReadsOutsideWorkingDirectories` and `permissions.blockWritesOutsideWorkingDirectories` in `src/utils/permissions/filesystem.ts`)
- a dedicated restricted-mode approval gate (`isRestrictedProtectedWriteTarget` in `src/utils/permissions/filesystem.ts`) for writes to settings, git, and tool-configuration files, immune to session allow rules, `acceptEdits`, `auto` classifier, `--allowedTools`, and `PreToolUse` allow hooks

`--safe-mode` is a troubleshooting profile, not a command surface, and does not change the buckets above.

## Operating Principles

- Treat `/fork` as the supported product baseline.
- Treat implemented-but-non-baseline commands as stable-but-not-core.
- Treat build-excluded commands as deliberate build scope; do not describe them as regressions in this build.
- Treat stubs as implementation gaps and keep them out of baseline claims.
- When in doubt, verify behavior with smoke coverage before promoting a surface.

## Verification Targets

Use these checks when changing product surface area:

- `bun run check:docs`
- `bun run smoke:features`
- `bun run smoke:engine`
- `bun run smoke:engine:live` for endpoint-verified changes
- `bun run scan:pr-intent` for PR safety review

## Promotion Checklist

Before moving any command to baseline:

1. Implement runtime semantics end-to-end.
2. Add smoke checks for discoverability and execution boundaries.
3. Update `README.md`, `FEATURES.md`, and this document in the same change.
4. Ensure `bun run check:docs` and `bun run smoke:features` pass.

## Release Checklist

Before tagging a release:

1. Bump `version` in `package.json` and add the `docs/release-notes.md` entry.
2. Update the install URL in `README.md` to the new tag — it is pinned (e.g. `.../Noa-Claude/v1.10.0/install.sh`), not a moving `master` ref. The installer itself resolves the newest **published GitHub Release** at runtime (semver max over strict release tags — not the tags list, which also carries imported upstream Claude Code refs like `v2.1.x` that were never Noa releases; overridable via `NOA_INSTALL_REF` / `NOA_INSTALL_REPO_TARBALL_URL`), so both fresh installs and `noa update` land on released snapshots rather than arbitrary `master` commits.
3. Bump `FALLBACK_REF` in `install.sh` to the new tag — it is the offline/rate-limited default when the GitHub API is unreachable. `src/test/installScript.test.ts` reads this value from the script, so no test edit is needed.
4. Commit the release changes, create the tag, and verify `git show <tag>:install.sh` resolves.
5. Publish the GitHub Release for that existing tag — an unpublished tag is invisible to the installer, which reads `/releases`, not `/tags`.

For a desktop release, before publishing the signed candidate ZIP, run
`bun gui/scripts/e2e-mac-update.mjs <previous-app> <candidate-zip> <candidate-version> <release-tag>`
on macOS. The check copies the previous app to a temporary location, verifies a normal
replacement and the minimum supported macOS version, rejects a corrupt download,
and checks that failure to launch, an early crash, a startup timeout, and a stale
readiness signal all restore and relaunch the old signed bundle without touching
settings. The macOS 12-compatible swap helper exchanges complete app bundles
in one filesystem operation. Its persistent journal distinguishes interruption
before the swap, before readiness, and after committing the update. If the main
app cannot launch after an interruption, opening the adjacent Previous Version
bundle starts the same recovery. Test deliberate
quit (restore without reopening) and copy failure (reopen the untouched app).
The installer retains the backup until the running candidate confirms
that the local bridge and workspace have started. The test uses simulated
candidates for those failures; also smoke-test the signed candidate with an
isolated profile. Rollback restores the app bundle, not user data or settings.

Use `gui-macos13-v<version>` for releases requiring macOS 13; never publish them as
`gui-v<version>`. Existing updaters only read the legacy prefix and cannot protect
against a higher OS floor. Keep the last macOS 12 release available. To make the
transition fully in-app, ship one final signed Electron 43 bridge under the legacy
prefix (macOS 12 floor, with the new release selector), then publish the Electron 45
build under the new prefix with a higher version. From the matching release
revision, run `bun run build` at the repository root to rebuild the bundled CLI,
then build the signed packages with `bun run --cwd gui desktop:release <release-tag>`. On a branch, the desktop
workflow can build either profile; on a tag it selects the profile from the tag.
Both use the same build script and verify the packaged app's version, macOS
floor, and Electron binary before making artifacts available. Use a distinct output
directory as the second argument when staging both builds locally so their
`latest-mac.yml` files do not overwrite each other. The bridge's manual update check
explains the new OS requirement without removing or replacing the installed app.
The hop into this bridge is still installed by the original updater; the
readiness-gated rollback protects updates initiated from the bridge onward.
Without a bridge, users on an older app install the new DMG once after upgrading macOS.

## Desktop GUI development surface

The new-task environment row shows “This computer” as a static label. Cloud execution is unavailable in Noa Claude, so there is no “Work in” menu.

Subagent creation is grouped into a collapsed summary with named activity rows. The Subagents panel separates Active and Done tasks, opens the selected agent, and keeps its stop action and transcript. Verify with `bun run --cwd gui scripts/e2e-subagents.ts`. The Overview's Tasks card lists subagents and background processes together and opens a subagent's transcript in the Subagents tab; Diagnostics is an Overview card hidden until shown from the Overview card menu. Slash commands the app answers itself add a bordered card to the transcript (`/status` session info, `/usage` and `/cost` plan limits, `/context` context window, `/stats` activity); these card turns are not saved to the session and cannot be rewound to. Cards that report context or plan usage wait for a fresh full measurement. `/theme`, `/output-style`, `/advisor` (listed only when the CLI offers it, with the models it accepts), `/rewind` and `/memory` (this project's memory files) open a picker in the composer menu; `/rename` without a title opens the title for editing. Model, effort and permission changes confirm below the composer in a notice that clears itself after a few seconds. Subagent lifecycle rows follow SDK event order and survive history replay. Returned thinking text has a disclosure, multi-question input supports previous/next navigation, and file-write previews detect syntax from the extension.

The Electron shell in `gui/` is implemented but non-baseline; the default product build remains the CLI. The Files/Changes panel provides recursive file search, text/image previews, explicit text saves with revision conflict checks, working-tree/staged/unstaged unified or split diffs, read-only branch-comparison and single-commit reviews, a copyable `git apply` patch of the chosen source, and per-file or individual staged/unstaged-hunk stage, unstage, and confirmed revert (working-tree sources only). The Overview shows Noa SDK context analysis and local task lifecycle data. Git actions require a current file snapshot; no GUI action commits, pushes, or publishes. Text/image file previews stop at 512 KiB and code rendering at 3,000 lines; local audio/video uses workspace-scoped range responses. Conversation rendering supports local math/diagrams, sandboxed code previews, rich copying, citations/comments, structured results, Hook and subagent history, and earlier-turn paging. This preserves the existing CLI permission and execution model. Native rendering checks are in `gui/scripts/e2e-conversation.ts` and the HTTP/CSP fixture `gui/scripts/e2e-conversation-remaining.ts`; real CLI transport is checked separately by `gui/tests/bridge.e2e.ts`. This is not a claim of complete Codex desktop parity. `scripts/e2e-gui-workspace.mjs` verifies workspace behavior against disposable Git repositories.

Settings support search with control navigation, appearance reset, send-shortcut and context-display preferences, and current-chat model, effort, and permission controls. Configuration sources, permission rules, Hooks, skills, and plugin states come from Noa CLI; Hooks remain read-only; plugin management uses CLI plugin commands. Permission rules and custom MCP configurations support scoped editing through CLI controls. MCP configuration changes require reconnecting the chat. Rules and long descriptions use collapsed, bounded details; Hook visibility and restriction metadata come from the CLI hooks UI logic. MCP status, enable/disable, and reconnect use CLI control requests. Run `bun run --cwd gui scripts/e2e-settings.ts` for isolated Electron checks against the real CLI.

The desktop right panel includes a Browser tab and Suggested website cards discovered from terminal output and completed assistant replies. The address bar opens any HTTP/HTTPS address (bare hosts use https://, this machine and the private network http://); local links in the conversation and terminal open in the panel; Cmd/Ctrl-click keeps the external-browser path. Browser tabs survive panel hiding and project switches, and closing a browser tab does not stop the terminal server. Preview pages use an isolated Electron session per project, persisted so the HTTP cache and sign-ins survive restarts, without the app authentication cookie or preload. Downloads and browser permissions are blocked, and a public page cannot navigate, redirect, frame or send requests to this machine or the private network; only an address the user enters can. Verify with `bun run --cwd gui test:browser`.

The right panel's Threads tab lists a project's tasks, including those in its managed worktrees, grouped as Needs input, Working, Ready for review (an open pull request the task linked) and Recent, with the step in progress, the latest result or the failure reason. Each project also has a Coordinator chat, opened from the project menu. It starts parallel threads (optionally each in a new worktree), sends them follow-ups framed as coordinator context, lists and inspects them, and stops them, through session tools the bridge serves only to that chat. Threads run without a window open. When a thread finishes a turn, waits for approval or fails, the bridge relays the change to an idle coordinator as untrusted activity data, and the coordinator posts a short status update. It is local only: no shared projects, members, notifications or cloud sessions, and no pause or separate coordinator model setting. Verify with `bun run --cwd gui test:coordinator`.

The desktop new-task page shows usage stats under its title, computed by the same aggregation as the CLI's `/stats` across every project: an all-time message count and current streak line that expands into an activity heatmap with sessions, tokens, longest streak and favorite model for All time, 30 days or 7 days. The expanded state and range are remembered per device. Verify with `bun run --cwd gui test:stats`.

Personal mode is a separate assistant workspace in `<config>/personal` with its own `IDENTITY.md`, `SOUL.md`, `USER.md`, memory and notes, a persistent Briefings feed, and a dedicated system prompt. Subagents, skills, plan mode, worktrees, notebook editing, the CLI's session timers and the git instructions are kept out of it. The local time is sent with each user turn as a system reminder rather than in the system prompt, so the cached prompt prefix stays stable. Session tools serve only Personal chats: macOS Calendar, Reminders, Notes, Mail and an Obsidian vault, the built-in browser, Personal scheduled tasks, and dispatch to Coding projects (starting, following up and stopping threads ask first). Each connector's Read and Write (Mail: Draft) is Always allow, Ask every time or Off (default: Calendar, Reminders and Notes reads allowed, writes and Mail off; older on/off settings map to Always allow for reads and Ask every time for writes). Loosening a setting asks for confirmation. Always allow on an approval card sets that connector's Read to Always allow, or saves that one write action until the connector's Write setting changes; every write, saved or not, is refused in Plan mode. In the browser, opening a page asks first unless its site was set to Always allow (listed and removable under Connectors, also covering scheduled runs; opening works in Plan mode); clicking and typing always ask, and forms are submitted by the user. Website logins are stored by the desktop app, encrypted with the system keychain; the agent lists sites and usernames and signs in with `browser_sign_in`, which fills and submits only on the login's own origin and returns no page address or title, asks first for Always ask logins (Always allow switches the login to Use automatically) and is refused in Plan mode. Logins can be added, deleted or imported from Chrome's default profile (Chrome quits first; the user picks the sites and may also copy Chrome's cookies, which replace the built-in browser's); Clear browser cookies signs the built-in browser out. A message or mail that may hold a one-time code or a sign-in link reaches the agent only as a placeholder and is not found by search; the user reads it in Messages or Mail. The Proactive check-in runs the model only when the events, reminders, unread mail and messages it watches or `memory/open-loops.md` changed since its last successful run, and at least once a day; other firings are recorded as skipped. A Briefings entry can offer 2 to 4 choices with one marked Recommended; picking one sends it to the chat that posted the entry as the user's message, opens that chat and marks the entry handled. Memory in the Personal profile can be searched, a note forgotten (its index line goes with it; the index itself cannot be) or the whole folder reset (hidden files such as .DS_Store go too; a link or folder there refuses the reset); Import memory and a message's Remember this ask the agent to store facts. There is no automatic expiry. Connectors and extra MCP servers are configured in the Personal profile. A Personal chat exposes only the conversation and memory commands (`/compact`, `/context`, `/autocompact`, `/pause-memory`, `/dream`); coding skills, user and project skills and harness maintenance commands are not available there. Checks: `bun test gui/tests/personalConnectors.test.ts gui/tests/personalCoding.test.ts`, the Personal cases in `bun run --cwd gui test:bridge`, and the login cases in `bun run --cwd gui test:browser`.

The desktop `/btw [question]` opens a side chat: a tab in the right panel backed by its own session, forked from the task at that point. It can read, edit and run commands in the task's folder, starts in the task's permission mode and is lowered with it, and adds nothing to the task. While the task has moved to a worktree, a side chat opened then can only read and search files and send the task messages, whatever its mode, until the task leaves it. Beside a task that bypasses permissions, what such a side chat passes on needs the user's approval, because only one of the two asks. A task can have several; they are listed only under it, and can be renamed, closed, reopened, moved out to a task of their own, and deleted with it or kept as tasks. When the user asks, a side chat passes a message to the task, which acts on it and shows it; a message the task's session holds is delivered only when the user approves it on a card. Verify with `bun run --cwd gui test:side-chats` and `bun run --cwd gui test:side-chat-tabs`.

The terminal `/btw [question]` answers in a panel without interrupting the conversation. It can read and search files the session may already read, and refuses every other tool call without prompting, also when a `PreToolUse` hook approves it. Each question sees the conversation as it is when asked, with commands that are still running marked as such; asked from a subagent's transcript, it is about that subagent. Follow-ups are typed in the panel; `Ctrl+X` then `c`, `s`, `f` or `x` copies the answer, sends it to the main prompt, forks the question with its answer into a background session, or clears the history; `h` hides the panel while a question is still being answered, a notice says when it is done, and a bare `/btw` returns to it. The panel shows the answer as it is written and names what is being looked up. The exchanges come back when the session is resumed. The SDK `side_question` control request answers the same way and replays at most the last 20 exchanges of the `history` it is given.

GUI session actions use CLI control requests: the title menu forks and opens a separate session; user-message actions preview and confirm conversation, checkpointed-file, or combined rewind. Conversation removals persist across resume without deleting the original records. Running tasks and queued messages block these actions. File restore covers checkpointed files only and may overwrite later edits; it does not undo shell commands or external effects. Checks: `bun run --cwd gui test:bridge`, `bun run --cwd gui scripts/e2e-session-actions.ts`, and `bun run --cwd gui scripts/e2e-settings.ts`.

Configuration editors retain unsaved drafts across settings pages and connection/busy state changes. Leaving with unsaved changes requires confirmation. MCP writes recheck the displayed revision while holding a cross-process lock; a concurrent stale save is refused. Reconnecting explicitly replaces the idle CLI, disconnects other attached clients, and waits for exit before resuming; running or queued work blocks this action. Rewind scope controls remain disabled while the preview loads. Regression checks: `bun run --cwd gui scripts/e2e-configuration-editing.ts` and `bun run --cwd gui scripts/e2e-mcp-configuration.ts`.
