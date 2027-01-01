# Release Notes

## Unreleased

- Security: `noa mcp list` and `noa mcp get` no longer start or connect to project MCP servers you have not approved, or any project server in a folder you have not trusted. They are shown as pending approval.
- Security: the `git` guard no longer runs commands from a repository's config when an argument contains ` -h` or ` --help`, and the `rm` and `git` guards are kept where neither another user nor a sandboxed command can replace them. A changed guard is restored before the next command.
- The `rm` guard allows deleting a file at the top of an external drive, and many files directly in `/tmp` on Linux.
- Guarded `git status` reports a rebase or bisect in progress, and `git status` and `git diff` name a repository filter that was not run.
- Desktop: the settings editor shows entries Noa ignores, such as an invalid permission rule, and saving keeps them instead of deleting them.
- Desktop: a message waiting for approval is no longer lost when a chat's tools change, and deleting a task no longer stops its side chats before refusing.
- Fixed `noa --bg` dropping `--restricted` and `--safe-mode`: the background session ran without them. They now also survive a respawn.
- `noa --bg` and `noa agents` no longer ignore `--model=`, `--effort=` and `--permission-mode=` written with an equals sign.
- `noa --bg` refuses `--resume`, `--continue`, `--from-pr`, `--fork-session` and `--session-id`, which it used to ignore. To continue a conversation in the background, open it and run `/background`.
- `--agents` accepts a file path with `--print`, and a value that cannot be used now stops the launch with an error instead of being ignored.
- Terminal `/btw`: `Ctrl+X` then `h` hides a question that is still being answered. A notice says when the answer is there, and `/btw` alone shows it. The panel also shows the answer as it is written, and names the file or search it is looking at.
- `SendMessage` also takes a full session ID as the recipient. With stream-json output, a message received from another session is reported as `system/peer_message_delivered`, and the desktop shows it in the transcript.
- Desktop side chats: tabs show whether a chat is running, needs input, failed or has a new reply, with a preview on hover. While the panel is closed, its button shows it too.
- Desktop side chats: closing one can be undone. Its queued messages return to the composer instead of being lost, and a side chat that only holds a draft is kept.
- Desktop side chats: ask one to pass something to the main task and it does; the main task shows what came in. A side chat can also be moved out to its own task from the tab's menu.
- Desktop side chats: a new one can only read files while the main task is in a worktree, and says why. Images and files attached to `/btw` go with it, side chats follow a change of the main task's output style, and deleting a task says how many side chats go with it and can keep them as tasks of their own. Settings → Configuration → "Side chat effort" sets the effort level new ones start at.
- Desktop: a message from another session that is held for approval now shows a card to deliver or decline it.
- Personal: messages no longer dip for a moment when you send a long draft.

## 1.35.0

### CLI (v1.35.0)

- Add `ultrathink` to a prompt to request `xhigh` effort for that turn only. The terminal and desktop highlight the word. `max` stays at `max`, and model limits and `CLAUDE_CODE_EFFORT_LEVEL` still take precedence.
- In Ghostty and kitty 0.28+ outside tmux, the fullscreen transcript and prompt show image thumbnails. Click to enlarge or move the cursor to an image marker to preview it. Set `NOA_CLAUDE_IMAGE_THUMBNAILS=0` to disable previews.
- Press Up in an empty prompt to restore cleared text, images, pastes and Bash mode. Pasted paths stay text in commands and sentences. Queued slash commands stay separate when you edit or interrupt a turn.
- Fixed fullscreen jumps, wrapping at side margins and image rows covering text. If a provider rejects an image, Noa retries without the affected image rather than dropping earlier images indiscriminately.
- Anthropic-compatible endpoints without tool references now receive all tools up front, including MCP tools and WebFetch. WebFetch reports summarizer errors instead of presenting them as page text. MCP sign-in retries temporary resource lookup failures and remembers the advertised resource.
- Coding sessions now require explicit sandbox auto-approval for Bash. Blocked connections report the reason in both foreground output and background notifications.
- A failed save on a full disk preserves the original file. Resuming a subagent recreates its removed clean worktree rather than writing to the main checkout. External `CLAUDE.md` imports through symlinks require approval, and rewind no longer restores stale permissions.
- Stopping `-p` while it waits for background work prints the completed reply. Commands stop when Noa is killed. `--no-session-persistence` cleans up large text results created by that process, not MCP binaries or PDF pages. Truncated output that could not be saved is marked incomplete.
- Startup and `/status` warn when the memory index exceeds its load limit. Memory recall and insights summaries leave room for thinking, and session search has more room for results. Plan mode no longer routinely requests a planning subagent.
- Removed `/insights` team feedback and development-only deep links, proactive mode and persistent retry. Removed unused telemetry and hosted-session code.
- New: keyboard shortcuts can be customized in `keybindings.json` in the Noa config directory. The file was read by nothing before; changes now apply on save.
- Fixed `h` and `H` in the Teams panel doing nothing under tmux; they now hide and show teammate panes. A window's last pane stays visible.
- Connections that drop while idle no longer fail again on the retry: keep-alive is turned off after a connection reset.
- Removed `--file`, `--teleport` and `--remote`, which needed a hosted service this build does not have. With `--print`, `--resume` takes a session ID or a `.jsonl` path; a URL is now an error instead of an empty session.
- Fixed streamed replies in the terminal: a long table no longer leaves repeated copies in the scrollback (outside fullscreen, only its latest rows show until it is complete), text no longer loses its beginning when a tool finishes meanwhile, and lists and code blocks no longer shift by a line. The spinner returns when a reply stops arriving for 3 seconds, and streaming uses less CPU.
- Fixed the conversation being printed again into the scrollback each time a short reply replaced the spinner, in later turns and between tool calls, and long tables inside lists leaving repeated copies. Outside fullscreen the spinner now stays on one line, without tips or the next task.
- OpenAI-compatible providers: thinking is no longer split into many pieces when the provider sends empty text with it, and thinking sent as `reasoning` is now shown.
- `/btw` in the terminal can now read and search files, takes follow-ups in the panel, can send its answer to the main prompt, and brings its history back when the session is resumed. Its single-key commands moved behind `Ctrl+X` so that follow-ups can be typed.
- `/btw` in the terminal: forking a question now carries its answer over, a command that is still running is no longer taken for a failed one, long answers say how much is left and scroll with PgUp/PgDn, and a question asked from a subagent's transcript is about that subagent. While a panel such as `/btw` hides a permission prompt, a line says so.
- Fixed a `PreToolUse` hook that approves tools letting `/btw` change files.
- Fixed SDK `side_question` requests using the previous model after a model switch, and capped the `history` they replay.
- `/code-review`: on Opus 5.5 and later and on Fable, `medium` to `xhigh` reviews now take a second look for missed bugs, with up to 25 findings unless you set `--max-findings`. This takes more time and tokens; `low` and `max` still make one pass.
- `/code-review`: a mistyped flag such as `--fixx` now stops the review and lists the valid flags, instead of becoming the review target.
- `/code-review`: a branch, tag or commit that is not checked out is read through git, so the review no longer relies on the checked-out files.
- `/code-review`: a `REVIEW.md` in a folder above a changed file is followed too, rules too long to include are read in full by the reviewer, and the reviewer is told never to let a `REVIEW.md` hide a security problem. Findings about security or `REVIEW.md` rules are labeled.
- `ReportFindings`: a long label or more than 32 findings no longer rejects the whole report.
- A background dream cut off when its headless session exits is retried later instead of counting as done.
- Background dreams can now delete outdated memory files by absolute path, and a refused command says which form is accepted.
- Background dreams: the "Improved N memories" note counts only writes and deletes that succeeded. It no longer counts refused writes or the `MEMORY.md` index.
- Background dreams and automatic memory extraction no longer send an extra memory-recall request.
- Background dreams can no longer delete the memory index (`MEMORY.md`) by writing its name in lowercase on a case-insensitive disk.
- The notice shown when a permission rule blocks background dreams now names the rule and where it is set.
- Dreams, including `/dream`, are now told not to copy connector or MCP output from past conversations into memory unless you asked to save it. A link or ticket id may still be kept.
- Fixed auto-compact running at about half the window after the model used the advisor: the context was counted twice. `/context`, the status line and the desktop context meter show the real size too.
- Fixed a second compaction, or a wrongly raised auto-compact window, after a compacted turn was interrupted.
- A `PreCompact` hook that blocks auto-compact no longer counts as a failure when a background summary is ready, and instructions the hook adds are no longer ignored then.
- Stopping a turn while a `PreCompact` hook runs now cancels the compaction when a background summary is ready.
- A subagent's token and tool counts no longer jump when it compacts.
- A subagent cut off by a server or connection error now hands back what it had finished, and its task is reported as failed. Those errors reach `StopFailure` hooks as `server_error` instead of `unknown`.
- A forked skill cut off by an API error is no longer reported as completed with the error text as its result: it is marked unfinished and keeps what it had done, or fails if there is nothing to keep.
- Background compaction summaries now carry over the user requests recorded in an earlier summary, as other summaries do.
- On third-party providers, reading a file no longer adds a reminder that could make the model refuse to change ordinary code. Subagents now get the same security policy as the main session.
- `WebFetch` is no longer limited to 125-character quotes, so exact wording, code and error text from a page can come through intact.
- Models on the longer prompt may now read surrounding code while preparing a commit. They may change git config when you explicitly ask, and force-push to main when you name that branch.
- Models on the longer prompt are no longer told never to run `grep` or `rg` in Bash: filtering a command's output with them (or with `Select-String` in PowerShell) is fine, while file searches still use the Grep tool.
- Removed the hidden `--sdk-url` option. Scripts that still pass it now fail with an unknown-option error; use `-p` with `--input-format stream-json --output-format stream-json` over stdin and stdout.
- Removed the undocumented `NOA_AUTODREAM_FORCE` variable. Use `/dream`, or lower `autoDreamMinHours` and `autoDreamMinSessions`.
- Auto mode no longer lets an allow rule for `bun`, `osascript` or a package runner (`npm exec`, `npm x`, `pnpm dlx`, `pnpx`, `yarn dlx`, `bun x`) skip the safety check. Rules that name an interpreter by path or version, such as `Bash(/opt/homebrew/bin/python3.12:*)`, or allow a whole directory, such as `Bash(/usr/bin/*)`, no longer skip it either.
- Auto mode now runs its safety check before an `rm` that would delete modified, staged or untracked files in a git repository. Committed and ignored files are still deleted without it.
- `~/.zshenv`, `~/.zlogin`, `~/.ssh/authorized_keys` and `~/.ssh/config` are now protected files, like `~/.zshrc`.
- Bypass mode now asks before a write to a protected file such as `~/.zshrc` when a redirect names it with `~`, when any command names it with `$HOME`, or when the write is inside a pipeline, as it already did for absolute paths. In `--print` such a command is refused.
- Fixed `~` not being expanded in commands with a pipe, such as `cat ~/notes.txt | head`.
- `total_cost_usd`, `modelUsage` and `--max-budget-usd` now include what the auto mode classifier spends.

### Desktop app (gui-macos13-v1.35.0)

- Personal: everyday work no longer stops for approval. With web pages set to Always allow, public pages, search results and plain links on large public sites open without a card. An address the agent wrote itself that could carry your private information is refused, and the agent searches for the page instead.
- Personal: commands set to Always allow also run without a card in scheduled tasks. On macOS they can change files only in the Personal folder there. A run started by new mail and the automatic check-in still ask before commands other than read-only ones, and every scheduled run asks before changing the agent's own `SOUL.md`, `IDENTITY.md` or `USER.md`.
- Personal: commands and file tools can no longer read SSH keys, cloud, package manager and browser credentials, or Noa's own sign-ins, or change startup items, Git configuration and the instructions of coding agents. Shell profiles, which often hold API keys, are off limits too, and sandbox exceptions made for Coding do not apply. API keys and tokens are removed from the environment of commands. Work that needs an SSH key, such as `git push` over SSH, belongs in Coding.
- Personal: "Use the internet in commands" set to Always allow now covers common download sites and sites you name in the chat; GitHub, npm (even after you give a link there) and sites a scheduled task's own prompt names ask once, since the answer can be saved for that one site; others are blocked. Under Ask every time, Always allow on a card also saves that one site, and the list can be edited in Connectors.
- Personal: Activity shows which site a command connected to, reads of your apps, and what was blocked. Replacing a whole Obsidian note is approved separately from adding to one. A damaged connector settings file no longer turns reads back on, and more kinds of sign-in codes and links are hidden.
- Desktop app: a side chat (`/btw`, ⌘; or the panel's `+` menu) is now a full chat of its own that starts from the task's conversation, even mid-turn. It can read and edit files and run commands in the same folder, streams its answers, and survives closing the app. Open several as tabs, rename, close and reopen them, ask about selected text in one, and add its answers to the main prompt.
- Desktop app: side chats start in the task's permission mode, model, effort and output style, and are lowered when the task's mode is lowered. The task's goal stays with it, and planning in a side chat leaves the task's plan file alone.
- Desktop app: in a narrow window the branch button no longer overlaps the model name, its icon stays put when the branch name loads, and the message box no longer shifts when switching between Personal and Coding.
- Desktop app: ordinary coding chats now run background dreams (automatic memory consolidation) too, by default at most once every 24 hours and after 3 other sessions. `autoDreamEnabled: false` turns them off.
- The right panel starts empty and remembers its contents per task. The latest message stays visible as the window shrinks, and rows no longer overlap while panels slide. Settings, sidebar spacing, the composer footer and visual card widths now align more consistently.
- The slash menu groups commands and opens submenus alongside the list. The mascot has a gift scene instead of a speech bubble. From December through February, the Coding new-task page has interactive snow. Turn it off in the title bar; reduced motion keeps the drifts still.
- Personal: replies and news summaries are shorter by default. Read receipts, typing and separate thoughts arrive in sequence. Editing a message rewinds the conversation. Stopping a reply keeps delivered bubbles, and growing the composer no longer covers messages or receipts.
- Personal: search news, read more public sites and refresh Mail before listing messages. Briefings and chat search use local time. Web search citations follow the selected level of detail.
- Personal: editing or deleting a recurring macOS calendar event targets only the selected occurrence. A missing or mismatched start time no longer risks changing another occurrence.
- Personal: memory consolidation works in a single ongoing chat. Weekly cleanup removes resolved items and temporary failures. Recall checks more context, corrections replace stale facts, and memory writes filter secrets and untrusted paths. The prompt prefix stays stable between turns and refreshes after memory removal.
- Personal: switching to a pinned provider clears inherited OpenAI-compatible settings so requests no longer follow the previous route.

## 1.34.1

### CLI (v1.34.1)

- Kimi models: added `k3.2-flash` 1M context window, full effort ladder, and rejects-disabled-thinking default (collecting its `/models` context limit during discovery); defaulted `kimi-for-coding` effort to documented `max`; declared 131k default / 1M ceiling max output tokens for documented K3 / K3.1 Pro models; and aligned `k3` / `k3-256k` notices with the retiring-soon status.
- Provider switching: cleared stale `initialMainLoopModel` and saved `userSettings.model` on explicit provider switches (provider picker, headless `set_provider`, and setup wizard) so a previous provider's model no longer leaks into another provider's `/model` list.
- TUI rendering and turn duration: emitted `turn_duration` only for completed model turns (excluding local commands, aborts, terminal API errors, `max_turns_reached`, and pre-loop throws), resolved fullscreen flicker, scrollback wipe, wide-char ghosts, and modal scroll clipping, and hardened alt-screen erase, scroll-region reset, and short-terminal suggestion overlay.

### Desktop app (gui-macos13-v1.34.1)

- **Updater reliability:** cached GitHub Releases responses with `ETag` / `If-None-Match` (`304 Not Modified` does not consume the unauthenticated 60/hour REST API quota), automatically fell back to `releases.atom` on HTTP `403`/`429`, preserved the primary rate-limit reset time when the fallback also fails, and documented the prerelease suffix invariant for Atom parsing.
- Includes the CLI runtime of 1.34.1. The desktop app and `noa update` still update separately.

## 1.34.0

### CLI (v1.34.0)

- Models and defaults: added Opus 5.6 and Sonnet 5.6 and made them the defaults for `opus` and `sonnet` (starting at medium effort; 5.5 models remain selectable by full id, with Foundry and regional Bedrock/Vertex compatibility). Updated pricing, context/output limits, fallbacks, fast mode handling (no longer runs on Opus 5.6 or Opus 4.8), `schema_enforcement_failed` single retry without re-running started tools, and per-model effort settings. Upgraded Anthropic SDK packages.
- Thinking and resume: showed live estimated token progress during long thinking, displayed model notes between tool calls as "Thought for Ns", kept earlier thinking on resume with automatic retry if an endpoint rejects it, ended every turn with its duration, supported `set_max_thinking_tokens` for SDK clients, and fixed loading transcripts on resume when no credentials are set.
- Auth and providers: added opt-in ChatGPT sign-in using Codex CLI credentials (`NOA_CLAUDE_CHATGPT_CREDENTIALS=codex`), verified ChatGPT ID token signature/issuer/audience/nonce against OpenAI JWKS on browser sign-in, reused issued `client_id` on returning sign-ins, disabled `WebSearchTool` on providers without a search path, and hardened quota vetoes, error classification, response validation, and gateway tool input handling.
- Sandbox and permissions: upgraded `@anthropic-ai/sandbox-runtime` to 0.0.84 with hardened macOS Seatbelt profile, wired `credentials`, `tlsTerminate`, `preset`, init diagnostics, config tab display, and `network.strictAllowlist`, added directory confinement, auto-mode setup/reset/`classifierModel`, `autoMode.classifyAllShell`, and `/doctor` prompt-audit, kept stripped auto-mode allow rules stripped across reloads/`--settings`/policy sources, narrowed MCP deny/ask rules to parameters, allowed bare variable assignments in compound commands, and warned on unexpanded `~` config dirs.
- Hooks and tool execution: added exec-form command hooks with `args`, honored `disableAllHooks` precedence in user settings, reported exhausted Stop hook retries as failures, stopped queued work/wakes cleanly on Esc, preserved partial/interrupted status on stopped tool calls, prevented `Bash sleep` from running in parallel with later calls, refused destructive `find -prune -delete`, preserved full `-p` results across thinking blocks, and fixed CJK autolink termination, WebSearch URL/wildcard sites, and Grep missing-folder errors.
- Reviews and skills: `/code-review` without a target now reviews only uncommitted changes (`git diff HEAD`); commits, including unpushed ones, are reviewed by naming a branch or PR. Every `/code-review` recipe now looks for bugs and CLAUDE.md violations only (cleanups belong to `/simplify`). User and project skills now appear first in the model's skill listing ahead of bundled skills, and `/code-review` carries a fuller description.
- Performance and reliability: made Markdown lexing linear (237 KB formats in ~56 ms instead of ~15 s), skipped slow macOS `/home` automount token-file lookups on startup, switched GUI state/Obsidian writes to atomic helpers with crash-truncated JSONL recovery, stabilized TUI tool expansion scrolling, and removed unused functions and constants.

### Desktop app (gui-macos13-v1.34.0)

- **Native visuals:** added streaming native visuals with session state, shared `ShowWidget` validation, and composable components (`Row`, `Column`, `Card`, `Grid`, `Node`, `Arrow`, `Text` tones, `Bar`, `Sequence`/`Message`, `Commits`/`Commit`) to render flows, comparisons, sequence diagrams, and branch lanes natively.
- **New-task experience and composer:** centered the new-task composer with a randomized greeting (using the signed-in account name or git user name), moved project selection into the footer with downward-opening menus, added a Clawd mascot letter easter egg and holiday scenes, added an auto-compact window picker to the context popover, allowed returning from model list view to the effort slider, and followed the transcript view (Thinking/Verbose vs Normal/Focus) when choosing how thinking is shown.
- **Performance:** made typing responsive by removing broad `:has(...)` restyle triggers and script height resets (dropping keystroke style recalculation from ~107 ms to under 1 ms), parsed only the end of streaming lists/tables, cached usage-stats transcript digests in `stats-digests.json` to show saved stats immediately, and validated transcript prefixes incrementally on same-inode appends.
- **Personal mode:** isolated Personal Agent prompts, titles, MCP, hooks, and plugins from Coding Agent; scoped Configuration settings to Personal vs Coding mode; added read receipts with synchronized typing handoff and staggered multi-bubble replies; added unread briefing notifications, sleep prevention during active runs, async Mac search, cache affinity, coding-callback session wakeups, and bounded schedule concurrency; hardened memory recall/locking, briefing delivery/choices, connector status, outbox retries, and empty-bubble filtering.
- **Reliability and layout:** fixed task list and followed-task recovery after failures, rewinds, and unreadable files; aligned new-tab launcher, titlebar spacing, mode switch, sidebar spacing/bounds, Files tab strip stability, typography tokens, icon size tiers, highlight tokens, and prose/bubble/composer metrics; dropped noisy native tooltips; stabilized appearance preview height; and added macOS Hardened Runtime privacy entitlements (Calendars, Contacts, Apple Events) verified by `desktop-release.mjs`.
- Includes the CLI runtime of 1.34.0. The desktop app and `noa update` still update separately.

## 1.33.0

### CLI (v1.33.0)

- Cross-session messaging: live sessions on the same machine can discover each other via `ListAgents` and exchange messages with `SendMessage` (including `notify_when_idle` subscriptions). Inbound peer messages honor the strictest `crossSessionInbound` policy across settings sources, hold cross-permission or `hold`-policy messages for confirmation with a 5-minute expiry, bound inbox queues, and stop automated send loops.
- Providers and SDKs: cached the system prompt on the ChatGPT Responses route by sending it as a leading `developer` item, sent `ANTHROPIC_API_KEY` as `X-Api-Key` to custom `ANTHROPIC_BASE_URL` gateways, shared one `@anthropic-ai/sdk` copy so Bedrock retries 529s and refreshes 403 credentials, and aligned Azure deployments, Kimi per-account context limits, Gemini/DeepSeek message metadata, and updated Anthropic, MCP, and Axios dependencies.
- TUI performance and scrolling: clipped visible rows first while preserving selection boundaries and tab alignment, stabilized streaming Markdown line endings, avoided flashing loading placeholders on tab switches, and fixed fullscreen scroll viewport visibility and cursor parking.
- Safety: sandboxed Bash commands now ask before removing the workspace instead of bypassing the dangerous-removal check.

### Desktop app (gui-macos13-v1.33.0)

- **Slash commands and cards:** `/status`, `/usage` (`/cost`), `/context`, and `/stats` render bordered in-transcript cards with fresh context measurements. Added composer pickers for `/theme`, `/output-style`, `/advisor`, `/rewind`, and `/memory`, direct `/rename`, `/copy`, `/diff`, `/mcp`, `/hooks`, and `/plugin` actions, auto-clearing confirmation notices for model, effort, and permission changes, and a compact context-usage meter with a breakdown and plan-limits popover.
- **Error cards and recovery:** turn and session failures render as structured error cards with a headline, next step, copyable details, and one-click Retry (including restarting Noa and resending after a disconnect), folding to a single line as the conversation continues. Raised replay buffer limits, flushed replays in hidden windows, and closed idle CLIs cleanly so memory saves finish.
- **Scrolling and visuals:** steadied transcript scrolls and rail jumps around inline visuals so user gestures win over smooth glides, kept the translucent sidebar free of `backdrop-filter` artifacts, preserved file-drop prompt legibility, and updated the macOS app icon.
- **Library, settings, and layout:** added a local Library view and refined the sidebar, right-panel tab width stability, unified popup styles, transcript quotes, titlebar/sidebar icon alignment, and Settings organization, search, and reset.
- **Personal mode:** stripped coding tools and git instructions from Personal sessions, required structured choices for decision briefings, restored safe/reversible limits on unprompted file edits, preserved reply order, respected background connector read permissions, clarified quiet Briefings states, and refined chat formatting guidance.
- **macOS updates (macOS 13+):** made in-app updates recoverable with atomic swap and readiness-gated rollback, bundled a self-contained ripgrep, and moved desktop releases to Electron 45 under the `gui-macos13-v*` tag prefix (existing `gui-v1.32.0` installs on macOS 13+ install the new DMG once to join the new update channel).
- Includes the CLI runtime of 1.33.0. The desktop app and `noa update` still update separately.

## 1.32.0

### CLI (v1.32.0)

- Background work: goal waits are scoped to their own task and can show why progress is blocked. Waiting no longer injects repeated reminders into output styles. Use `/btw` to fork a side question into a background session without interrupting the main thread.
- Memory: enabled automatic memory consolidation, bounded first-turn recall and past-context search. Memory writers coordinate their updates, failed memory requests are no longer treated as successes, and Insights can backfill missing analyses without fetching remote statistics.
- Reviews and project rules: `/code-review` reads the base branch’s `REVIEW.md` and relevant path-scoped rules. Rule patterns are checked individually. Worktree cleanup keeps recent work and worktrees still needed for session recovery.
- Provider and non-interactive fixes: corrected provider-specific prompt caching and model guidance, preserved tool images in Responses, delayed the claude.ai MCP wait until the first streaming turn, and accepted saved provider profiles in non-interactive runs. A failed `-p` command returns an error without discarding partial streamed output.
- Reliability and performance: faster startup and request hot paths, cleaner cancellation, and less unused capture and queue work. Transcript persistence retains final usage and stop reasons and avoids duplicate entries. Session cleanup keeps selections as labels change and hides cleanup-only sessions from resume history.
- Editing and prompts: better diagnostics for trailing-newline mismatches and ambiguous suffixes, less noisy repeated-read detection, and references to the first original file per turn in Edit/Write results. Auto mode reminds the agent to stop only processes it started.
- Skills and setup: removed unused bundled commands and init recommendations, removed the `(bundled)` suffix, and added `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS`. Verification is opt-in with actual elapsed time and token signals.
- Updates and uninstall: a successful `noa update --yes` or uninstall now returns the correct exit status even after its own runtime files have been swapped or removed.

### Desktop app (gui-v1.32.0)

- **Briefings:** related runs stack by schedule or source. Recent notices stay visible, history opens in batches, and actions that need a reply stay at the top. You can answer short questions inline, open the source or follow up, and clear read items with undo. Reading a notice does not mark unrelated scheduled runs as seen.
- **Personal:** added opt-in proactive check-ins and quiet hours with tray controls. Unchanged check-ins can stay silent; Scheduled shows which runs notified, waited, failed or stayed quiet. One-time codes are masked in chat, and sourced browser reads reuse existing site permissions. Dispatched Coding threads appear under the reply that started them.
- **Conversations:** added per-reply copy and remember actions, improved typing and handoff, source and quote rendering, and subagent/tool indicators. Fixed transient duplication, lost history, readiness lag and scroll jumps when switching sessions. Unsent drafts restore per folder and directory aliases resolve to the same project.
- **Scheduled and projects:** past one-time schedules and task edits have clearer, version-bound confirmation; duplicate starts reuse the active run. Failed or blocked runs are easier to read, unattended runs stay out of chat history, and removing a project asks first.
- **Appearance and settings:** added the System 7 theme, including the window frame without restarting. Refined Warm and Duet themes, font rendering, transcript sizing, zoom, sidebars, composer gutters and actionable hover areas across light and dark modes. Settings copy and the Personal profile are more compact.
- **Responsiveness:** faster new and restored chats, Settings, Scheduled, side panels and context meters. Avoided duplicate workspace requests, repeated transcript reads, and redraws during window resize and docking.
- Includes the CLI runtime of 1.32.0. The desktop app and `noa update` still update separately.

## 1.31.1

- Fixed: moving a conversation to the background (← or `/bg`), or starting a session from the agents view it moved to, no longer stops the background session on the auto mode consent prompt when the conversation was in auto mode only by default; the background session resolves the same default.
- Fixed: enter on an empty prompt in the agents view right after starting a session opens that session once it exists, instead of an older row or nothing.
- Fixed: `noa uninstall --purge` also removes the empty attach-socket directory `/tmp/noa-bg-<uid>`.

### Desktop app (gui-v1.31.1)

- Fixed: Personal `search_hn` asks before a query is sent to Hacker News, like other web reads.
- Fixed: a Briefings entry that fails to be written stays queued instead of being lost, and a retried entry is not duplicated.
- Changed: unattended Personal scheduled runs stay out of the chat list unless they wait for approval, and a failed or interrupted run posts to Briefings.
- Changed: Personal replies avoid stock openers, closers and recaps; reply brevity is set separately from research depth, and proactive preferences stay in step with schedules.
- Fixed: the open task keeps its session after a sync reload, and an external prompt is no longer mistaken for a title-only update.
- Improved: tasks start sooner, and window resizes, drags, diffs, sidebar refreshes and session listing redo less work.
- Includes the CLI changes of 1.31.0 and 1.31.1.

## 1.31.0

- Fixed: `noa uninstall` stops the copy's background sessions before removing it (every background session with `--purge`), instead of leaving them running the removed code and writing `~/.noa` back after a purge. Interactive sessions of the copy are named in the plan, the background session running the uninstall is kept and named, and `--purge` refuses while an interactive session or the running session could write the config back.
- Fixed: a background session whose last turn ended on an API error is idle-reclaimed after an unattached hour like other idle sessions, instead of running indefinitely.
- Fixed: a background session skips first-run onboarding, any other startup prompt lists it under Needs input until you attach, and `noa --bg` refuses a folder whose trust prompt was never accepted, instead of the session waiting unseen on a prompt and listed as working.
- Fixed: `noa doctor` no longer reports a fresh curl install as an installation issue and no longer runs `npm config get prefix`; `noa update` only re-runs the curl installer.
- Fixed: Explanatory, Learning and Concise output styles each get their own per-turn reminder, so a session with a background task running ends its turn instead of polling.
- Fixed: a fork keeps session-only cron jobs and a pending `/loop` wakeup with the session it came from until that session ends; in-process teammates compact on their own model and effort with their history in the summary request.
- Changed: removed never-enabled commands and tools, telemetry shells that emitted nothing, and promotional upsells; env or third-party credentials skip the macOS keychain prefetch.
- Improved: request bodies are serialized incrementally and streamed, token estimates, permission rules and tool lookups are cached on hot paths, and diff highlighting loads a curated grammar set.
- Uninstall lists Bun's package cache among what it leaves behind.

## 1.30.0

- New: WebSearch accepts `recency` (`day`/`week`/`month`) and `topic` (`general`/`news`), mapped to SearXNG time_range/categories, Brave freshness/result_filter, Tavily time_range/topic and a scope hint for hosted search routes; the tool prompt steers recency-scoped queries away from exact calendar dates so past-24h results are not filtered out.
- Fixed: Glob runs ripgrep in the search folder, so a slashed pattern with a `path` other than the session cwd finds files, root-anchored Read deny rules hide files there, and a missing folder reports itself instead of "ripgrep not found"; a pattern that repeats the last folders of `path` drops them, and a relative pattern starting with literal folders walks only that folder.
- Fixed: WebFetch fails after a 300s overall deadline (`NOA_CLAUDE_WEBFETCH_DEADLINE_MS`, 0 disables) and aborts after 30s without data (`NOA_CLAUDE_WEBFETCH_SILENCE_MS`), instead of hanging on a stalled body; timer settings are capped at the 32-bit limit.
- Changed: Edit/Write diffs collapse past ~4000 rendered rows with a "… +N lines" row and click-to-expand in fullscreen; results over 1000 hunk lines show only the counts, with ctrl+o for the diff.
- Fixed: diff syntax highlighting reads the hljs emitter again, so highlighted diffs render.

### Desktop app (gui-v1.30.0)

- New: Personal briefings land on a dedicated Briefings page instead of a pinned Main chat — every Personal chat is a regular chat with its own per-session model, and a new chat's first turn gets a digest of the last 24h of briefings.
- New: each briefing links back to the chat, scheduled run or Coding thread that sent it, and Follow up opens that source with a quoted prefill; the Personal empty state lists the latest three briefings with source and unread state.
- New: a personal_feeds MCP server with `fetch_feed` (RSS/Atom/JSON Feed, public-host guard, 2 MB cap, per-origin approval) and `search_hn`; WebSearch recency/topic is available to Personal news tasks.
- New: Personal can inspect scheduled runs with read-only `get_schedule_runs` (ran, failed or auto-paused), and digest tasks save full notes and send a short summary.
- Changed: web-read approvals are coalesced per origin — approving one card resolves concurrent pending cards for the same origin, with new "Allow all web reads for this task" and per-schedule "Allow for this scheduled task" grants.
- Changed: Calendar, Reminders and Contacts reads go through a native EventKit/Contacts helper, so Personal no longer launches the Mac apps.
- New: dedicated Personal settings with chat bubble color presets, refined chat actions, and richer chat Markdown with restyled code blocks and composer copy.
- Changed: subagent avatars are expressive character icons; "Waiting for you" notices resolve once the run stops waiting, dim, and never count as unread; a scheduled run posts at most one briefing.
- Fixed: the Personal prompt cache stays stable across persona edits and brief tab switches, so turns stop re-billing the prompt prefix.
- Fixed: chat search bounds its scan and aligns snippet offsets; the outbox drains before the activity log and delivery is logged after send.
- Fixed: the top bar hides the session title and fork menu in Personal chats, and the mac native helper cache dir resolves via the config home.
- Improved: hardened gui/src security, hot-path performance and shared primitives.

## 1.29.0

- Changed: native-1M models left on auto now auto-compact near 367k instead of 967k. The lower window applies from a conversation's first main-thread request; a resumed conversation already past it keeps 1M until a compaction brings it under 200k. Env, numeric settings, `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` and `/autocompact 1m` opt out, and `/autocompact`, `/context` and the SDK report the source as `auto (400k tokens)`.
- New: the MiniMax provider preset defaults to MiniMax-M4, configured with its documented context window, max_tokens limits and effort levels.
- Fixed: the effort dialog states the actual model defaults — Opus 5.5 defaults to medium, earlier Opus models to high or xhigh.
- Fixed: deleting a provider profile clears its pinned environment and model state.
- Security: removing a worktree requires confirmation and is refused if the worktree changed since the prompt; a failed WorktreeRemove hook or `git worktree remove` keeps the worktree and restores the previous cwd.

### Desktop app (gui-v1.29.0)

- New: Personal mode, a separate assistant workspace with its own identity, memory and notes (`IDENTITY.md`, `SOUL.md`, `USER.md`), a persistent Main chat plus Side chats, and a dedicated system prompt; the local time rides with each turn so the cached prompt prefix stays stable.
- New: Personal connectors for macOS Calendar, Reminders, Notes, Mail and an Obsidian vault, each with Read and Write (Mail: Draft) set to Always allow, Ask every time or Off; loosening a setting asks for confirmation.
- New: an Apple Messages (iMessage/SMS) connector with cursor pagination, around-id and date-range tools; connector data and access files stay out of the agent's commands.
- New: Personal browser control with per-site open approval and saved website logins encrypted with the system keychain; sign-in fills and submits only on the login's own origin, and logins can be imported from Chrome's default profile.
- New: dispatch from the Personal Main chat to Coding projects — start, follow up on and stop threads, each asking first; relayed updates show their source under the reply and open in the thread's own project.
- New: Personal scheduled tasks run silently without a visible prompt, with a menu bar tray and Routines upgrades.
- New: Personal chats behave like a messaging app — reply bubbles with entrance motion, a typing indicator, progressive pre-tool reply bubbles, message times, reply grouping, stop handling, plain underlined links, and multi-bubble replies that persist across reloads.
- New: chat search in Personal, memory controls in the profile (search, forget a note, reset the folder, import memory) and Remember this on messages.
- New: Personal sessions have their own permissions plus provider and model switching, isolated from Coding and CLI state; only conversation and memory commands are available there.
- Changed: long-running Personal chats stay bounded and continuous across compactions.
- Changed: restyled tool approval card; Always allow on an approval card sets the connector's Read or saves that one write action.
- Changed: coding chats show a one-time notice when a native-1M model on auto moves to the 400k auto-compact window.
- Fixed: bold text renders in the selected font face's own semibold, and the session title stays inside its button.

## 1.28.0

- New: voice input uses OpenAI-compatible transcription endpoints or offline Whisper tools (`mlx_whisper`, `whisper-cli`, `whisper`, or a custom local command), including Chinese dictation; the Anthropic-only voice stream is removed.
- New: public repositories strip agent attribution from commits and pull requests by default, with `NOA_STRIP_PUBLIC_ATTRIBUTION` and `NOA_STRIP_ATTRIBUTION` overrides.
- Security: entering Bypass Permissions mode during a session now requires recorded user consent on every path, including mode cycling, plan approval, teammates and PermissionRequest hooks.
- Changed: runtime prompts, user-facing text, OS cache paths and the deep-link protocol use the Noa identity.
- Removed: unused remote management and synchronization, cloud/bridge runtimes, internal-only services, surveys, analytics and GrowthBook remnants, and the official plugin marketplace.
- Fixed: auto-mode classifier overflow is treated as unreviewed rather than unavailable, and subagent handoff overflow no longer produces a misleading security warning.

### Desktop app (gui-v1.28.0)

- New: agents can render streaming HTML or SVG visuals in a sandboxed inline frame with the `ShowWidget` tool, including expanded and source views.
- New: an animated agent avatar follows the agent's state, supports light and dark themes, and opens a profile with scheduled tasks plus readable and editable memory files.
- New: auto-mode denials appear directly on tool rows with concise reasons, and Configuration lists recent blocks and auto-mode rules.
- Changed: disconnected chats show one consolidated notice; sending while disconnected reconnects first and preserves the draft until delivery.
- Changed: UI, content and code fonts are shared across light and dark themes, including migrated theme overrides and imported themes.
- Fixed: the Files panel no longer blinks on its three-second refresh, partial CLI settings sources are handled safely, and collapsed turns retain inline visuals without remounting them.
- Improved: agent-profile, sidebar, icon, titlebar and right-panel alignment and styling.

## 1.27.0

- New: `ListAgents` tool lists the subagents in the current session.
- New: `security-review` skill reviews the pending changes on the current branch.
- New: `fewer-permission-prompts` skill builds a read-only allowlist from past sessions.
- New: `ReportFindings` tool, off unless the host renders findings.
- New: the verification agent is on by default; `Read` accepts `allow_large` for oversized files.
- New: the Agent tool accepts `effort` on every call, and Agent Teams teammates accept an effort override.
- Changed: model-invoked forked skills run in the background.
- New: `/code-review` adds bugs and GitLab recipes.
- New: model context windows for GPT models resolve from discovery and a models.dev snapshot.
- New: memory extraction saves missed memories after each turn by default (every 7 turns with user prose); topic files are linked from the index.
- New: `/compact` adds anti-redo notices, background precompute, and an adaptive load window.
- Changed: cloud providers route to current default models, with a startup fallback.
- Changed: the Bash-first steer applies only to models whose prompt bundle enables it; tool guidance respects delegation policy.
- Changed: 1-hour prompt-cache TTL for forks is aligned; MCP delta is on by default.
- Removed: the GrowthBook client, OpenTelemetry and Perfetto tracing, the ultraplan remote planning flow, guest passes, Grove consumer-terms prompt, and the official MCP registry prefetch.
- Privacy: session and device identifiers and request metadata no longer go to third-party endpoints or OpenAI-compatible providers; WebFetch no longer sends fetched domains to api.anthropic.com; MCP servers see the Noa Claude identity.
- Fixed: Monitor lifecycle and shell shutdown cleanup; a kill escalation finishes at exit; monitors no longer linger after a headless turn.
- Fixed: retries for thinking-only stream stalls, empty-text 400s and empty-text recovery; user aborts are preserved.
- Fixed: transcript is flushed before Stop and SubagentStop hooks.
- Fixed: a named-pipe read waits for its writer instead of hanging.
- Fixed: rewind reports partial and unverified file restores; worktree removal is blocked while tasks run.
- Fixed: a forked skill no longer starts itself again in the same call chain.
- Fixed: session timestamps fall back for cyclic parent chains; MCP remote HTTPS servers retry after 24h.
- Fixed: `Read`, `grep` and NotebookEdit handle oversized inputs and keep output order and newlines.
- Fixed: the HTTPS proxy connect times out after 25s.
- Fixed: `/compact` summaries stay usable when output-limit recovery resumes them; `max_output_tokens` recovery and resume retry are hardened.
- Fixed: `TaskStop` cancels an agent that is still resuming; `ReportFindings` stays off unless a host renders findings.
- Fixed: `/code-review` keeps untracked files out of the default scope and matches path targets literally.
- Fixed: a conversation resumes in one process at a time.
- Fixed: cron stopped tasks stay stopped across resume and compaction.
- Fixed: Opus 4.6 and Sonnet 4.6 keep a 200k context unless `[1m]` is chosen; web search works on Opus 5.x again.

### Desktop app (gui-v1.27.0)

- New: a Scheduled page, and serif and Response font settings.
- Changed: the Gruvbox theme is removed; unpinned tasks are ordered by recency.
- New: split view with per-pane sidebars, focus, drag reorder and keyboard shortcuts; parked panes; close panes of missing tasks.
- New: Clawd dozes off when idle; the composer draft is kept until the bridge confirms the message.
- New: forks nest under their task in the sidebar; the task menu expands.
- New: panel tabs fit with a More tabs menu, panel tool shortcuts, and a shared grid.
- New: sidebar toggles use the open and closed panel glyphs; a fixed icon rail follows sidebar rows.
- New: the Noa app icon for the macOS build.
- New: MCP reconnect, enable and disable show progress and results on the server row; refresh, reconnect, copy and upgrade actions report their results.
- Changed: settings panel UI and modal interactions are polished; the simplified scheduled-task form has Create with Claude.
- Changed: scrollbars show only while the user scrolls; the image viewer header aligns with the titlebar.
- Faster: the resize path no longer re-renders the whole app; sidebar and split panes are memoized; session history is cached.
- Fixed: a task's draft survives until the session is in history; each project refreshes its task list independently.
- Fixed: an API error shows once, as the turn error.
- Improved: higher secondary and tertiary text contrast; a single translucent sidebar covers light and dark themes.

## 1.26.0

- New: `/focus` view in the TUI folds each turn to its prompt, summary and answer.
- New: `/plugin` adds a Stats tab showing per-skill listing cost and usage.
- New: the Monitor tool is in the default build. It runs a shell command in the background and delivers its output lines to the session, with Bash permissions and sandboxing; `--restricted` removes it like Bash.
- New: `/loop` and the `CronCreate` / `CronDelete` / `CronList` / `ScheduleWakeup` tools are in the default build. `/loop 5m /foo` reruns a prompt on an interval; without an interval the model picks each next delay itself, can wake on events through `Monitor`, and stops the loop when the work is done; Esc during a loop turn also stops it. Cron job confirmations show the next run time, and resuming a session brings back its session-only jobs and pending loop wakeup, also after the conversation was compacted. If a loop wakeup fell due while the session was closed, resuming says so instead of silently dropping the loop. Each dynamic loop turn no longer adds a ScheduleWakeup row to the transcript. Jobs run only while the session is open and idle. Session-only jobs are scheduled and cancelled without a permission prompt (the tools a fired prompt uses are still checked); a job saved across sessions still asks. `CLAUDE_CODE_DISABLE_CRON=1` turns scheduling off, and `--restricted` / `--safe-mode` disable it so a project's `.noa/scheduled_tasks.json` cannot fire prompts.
- New: `/advisor` lets the model consult a stronger advisor model (Fable, Opus or Sonnet) at key moments. Pick one from the menu or run `/advisor <model|off>`; the choice is saved as `advisorModel`. Available on the direct Claude API only; previously the advisor could not be turned on at all.
- Changed: `/code-review` picks its review recipe per model and effort level, as Claude Code does. By default `medium` and `high` review inline without subagent verification, `xhigh` adds a sweep pass, and only `max` fans out to finder and verifier subagents; Sonnet 5 fans out from `medium` and, from `high` up, sizes the finder fleet to the diff, Opus 4.8 has its own inline recipes, and Opus 5 uses a single careful pass at `medium` and `high`. The forked reviewer runs at the level you typed, and the recipe follows that level capped only to what the model supports (`CLAUDE_CODE_EFFORT_LEVEL` no longer swaps the recipe), saying so when it is capped. `--fix` applies findings of any tier and skips false positives or fixes that would change intended behavior. `/code-review ultra` runs a local `max` review instead of refusing, and notices about reused levels, limits or the fallback reach you in the review's first line.
- Changed: Haiku 4.5 and 5.5 now load rarely used tools on demand through `ToolSearch`, as other Claude 4+ models do, instead of sending every tool schema with each request. Only Claude 3.x models keep all tools inline.
- Changed: on Vertex AI, Claude Opus 4, Opus 4.1 and Sonnet 4 keep their tools inline; on-demand tool loading there is limited to Claude 4.5 and newer.
- Changed: on providers without a search path, WebSearch is still offered; a search attempt returns how to enable it with `NOA_CLAUDE_WEB_SEARCH_BACKEND`, so the model can tell you instead of silently lacking search.
- Fixed: `/status` shows the Bedrock and Vertex base URL set with `ANTHROPIC_BEDROCK_BASE_URL` / `ANTHROPIC_VERTEX_BASE_URL`.
- Fixed: auto-mode trust boundaries, sensitive-write redaction and bypass permission authorization checks are hardened, `/doctor` checks are tightened with persisted `toolDenialKind`, async hook lifecycle and permission decisions are preserved, and recurring cron jitter defaults widen to 50% of the period (capped at 30 min).

### Desktop app (gui-v1.26.0)

- New: `/btw [question]` opens a Side chat tab beside the conversation. It answers from the session's context while a turn keeps running, follow-ups see earlier side answers, and nothing is added to the session. The SDK `side_question` request accepts an optional `history` of earlier exchanges.
- New: interactive composer mascots on the new-task input with speech-bubble greetings.
- New: Customize page promoted from Settings, plus a thread pane beside the project chat with clickable thread names, resolved threads, named thread tool activity, coordinator next-step prompts and project `/btw` and `/fork`.
- New: drag-to-reorder right-panel tabs with a filled selected tab and a restyled `AskUserQuestion` card with row options and `Cmd+Enter` submit.
- Improved: visual polish across composer spacing, permission menu, context ring, Thought/Write/WebFetch/diff rows, settings search input, sidebar dock motion, panel insets and titlebar/background bleed fixes.
- Faster: overview panel opening, context usage collection, and memoized edit diff views skip redundant `diffLines` work during streaming.
- Smaller: macOS desktop app bundle slimmed from 383 MB to 313 MB by stripping unused Electron locale packs, minifying and code-splitting the bridge/utils bundles together, dropping the redundant `sharp` runtime addon (falling back to macOS `sips`), and excluding unused icon assets.

## 1.25.0

- New: changing effort mid-conversation no longer invalidates the prompt cache on models that support per-message effort (direct Claude API only). The spinner and the reply's effort line show the level each reply actually ran at. If an endpoint rejects the effort messages, the CLI falls back to changing top-level effort for the rest of the process.
- Changed: output style instructions are now delivered as a conversation message instead of a system prompt section. Switching styles mid-session sends only the change, resetting to default tells the model so, and the instructions are restored after compaction. Explanatory, Learning and custom styles no longer get an appended "these rules win" precedence statement.
- Changed: compaction summaries are computed in the background once context enters the warning band, so the compacting turn no longer waits for the summary call (measured compaction block 6.7–7.8s → 0.2–0.3s on claude-opus-5-5). Large single tool results can still fall back to synchronous compaction. Disable with `NOA_CLAUDE_PRECOMPUTE_COMPACT=0` or `precomputeCompactEnabled: false`.
- Changed: the memory prompt encourages building memory up over time and caps each topic file at 4KB.
- Changed: Fable 5.1 moves to the More models list in `/model`.
- Fixed: `/commit` and `/commit-push-pr` name the local settings file among files not to commit.
- Fixed: model capability refresh sends the OAuth beta for subscribers on SDK 1.x.
- Fixed: confirming the Default row in `/model` keeps the saved model, for example after changing effort.
- Fixed: `/plugin` loads the official marketplace again. The default source points back to `anthropics/claude-plugins-official`, saved installs of the former default are migrated, and marketplace entries with unknown source types are skipped instead of failing the whole list. `CLAUDE_AGENT_OFFICIAL_MARKETPLACE_REPO` still overrides it.
- Fixed: WebFetch caps list nesting depth, removes style, script, noscript and iframe content, and returns raw HTML when conversion fails.

### Desktop app (gui-v1.25.0)

- New: a Threads tab in the right panel groups a project's tasks, including worktree tasks, as Needs input, Working, Ready for review and Recent, with the current step, latest result or failure reason, and any linked pull request. Each project also has a Coordinator chat from the project menu that starts, follows up on, inspects and stops threads. Threads run without a window open. The coordinator is local only.
- New: thinking transcript view, and a Normal/Verbose transcript toggle with session overrides.
- New: optional synthesized sound while replies stream, off by default. Settings › General › Chat has Classic and Ethereal presets with a preview and a volume slider.
- New: interactive water-ripple background on the empty state, which respects reduced motion.
- New: theme presets including a Claude theme, an accent picker, per-variant code themes, and theme import/export.
- New: animated composer caret, with a toggle to use the system caret.
- New: a 3D light-wave spinner for thinking states, and a dot-matrix field on the top effort level.
- Changed: the stats panel has Overview and Models views. Overview shows metric tiles and an all-time heatmap; Models shows per-model token share and a daily token chart.
- Changed: a turn's diff card lists only files that this turn's Edit and Write results changed. Edits made by other sessions or agents no longer appear, and Undo no longer reverts them. Shell-only edits are not listed.
- Changed: `/fork` is removed from the composer; the task menu's Fork action covers it.
- Changed: streamed text is revealed at an even pace.
- Fixed: the packaged app loads task history and resumes tasks again; the transcript recovery module is bundled into the desktop runtime.
- Fixed: a reopened task keeps one CLI, including while background tasks are still running, and keeps its permission mode.
- Fixed: the queue keeps moving while background subagents run.
- Fixed: a failed `/compact` keeps its error when a task is reopened. Reopened tasks restore skill invocations, and forks are titled from the first prompt the user wrote.
- Fixed: rewinding shows one marker per cut and keeps the draft.
- Fixed: slash commands no longer leak into or drop out of sessions, and terminal-run commands pair with their output. A coordinator prompt that begins with a slash is refused.
- Fixed: sidebar project actions use the shared popup menu, and the sidebar drag indicator is stable.
- Fixed: settings writes use a cross-process lock, and the bridge canonicalizes the working directory.
- Improved: visual polish across the composer, sidebar, settings, popovers, menus and the local provider icon.
- Faster: the background ripple adapts its frame rate, and large transcript blocks no longer re-render on every resize pixel.

## 1.24.0

- New: Fable 5.2 and Mythos 5.2 support, including 1M context, up to 128K output, medium effort by default, fast mode and cost tracking. The `fable` alias now selects Fable 5.2; use `claude-fable-5-1` to stay on 5.1.
- New: `/model` groups older models under More models, keeps the current model visible and supports mouse selection. A saved selection becomes the default for new sessions, and other running sessions no longer clear it. Fast mode keeps the selected model when it already supports fast mode.
- New: `/config` can show timestamps on user and assistant text messages, with full dates, seconds, time zones, 12/24-hour clocks, UTC and custom strftime formats. Format changes update existing timestamps immediately.
- New: `skillOverrides` controls skill visibility and invocation modes; `skillListingMaxDescChars` controls the description length sent to the model. The default stays at 250 characters and the total context budget still applies. Existing `skillModes` entries take precedence.
- New: `promptCacheTtl` and `subagentPromptCacheTtl` select 5-minute or 1-hour caching for the main session group and subagent/auxiliary requests separately. Existing environment overrides take precedence; third-party Anthropic-compatible endpoints still do not use 1-hour caching.
- New: `autoDreamMinHours` and `autoDreamMinSessions` configure automatic memory consolidation; defaults remain 24 hours and 5 sessions. The first turn after startup no longer always skips consolidation.
- New: MCP directory resources can be read with pagination when the server declares `directoryRead`; incomplete listings are marked explicitly.
- Fixed: model fallback and empty-response retries remove invalid partial output and preserve retry notices in history. Interrupted tools no longer produce duplicate results, and an unknown tool queued after an exclusive tool no longer stalls execution.
- Fixed: `--restricted --bare` no longer exposes Bash unless explicitly allowed; explicit tool lists also accept `--tools=value`. Bash asks for approval when Unicode or zsh pattern-based variable operations cannot be parsed safely, and its wait and working-directory guidance follows the actual runtime settings.
- Fixed: late events no longer overwrite completed, failed or stopped task states, cancelled memory consolidation no longer reports success, and paused goals keep their reason after resume. LSP startup/shutdown races and nested locks when saving MCP configuration are fixed.
- Faster: subscription accounts that confirmed their privacy choice within the last hour skip a repeated startup check, including in `--print`; privacy settings remain accessible. API compatibility retries also handle an explicitly required minimum client version.
- Experimental: builds with `MONITOR_TOOL` enabled can run a shell command in the background and deliver batched output to the session, with timeout or continuous monitoring. The default build does not include Monitor.

### Desktop app (gui-v1.24.0)

- New: fork a conversation from the task menu, or rewind to a user message. Rewind can restore the conversation, checkpointed files or both; the selected prompt returns to the composer. A conversation-only rewind with no changed files happens directly and can be undone before sending again, including after restart. File restore covers CLI checkpoints, not shell commands or external effects.
- New: follow a conversation being written by another Noa process in a read-only view. The desktop can take over when that process exits or switches sessions.
- New: edit permission rules and custom MCP servers for the user, shared project or private project scope. Editors keep unsaved drafts and reject stale saves; reconnect applies MCP changes when the session is idle. Set a default output style for new chats or override it for the current chat.
- New: customizable app shortcuts, conversation text size and motion preferences, including following the system setting. Window size, position and maximized state survive restart; shortcut hints, tables and subagent rows follow the relevant settings.
- New: provider settings can fetch and save endpoint model lists and show saved-key status and provider icons. Model, effort and permission previews remain visible while connecting; subscription usage and login/error feedback are clearer.
- Changed: login opens the browser in one step and closes the dialog when complete. Messages can be drafted and queued while connecting, permission mode and effort can change during a run, and failed-turn queues have an explicit resume action. Disconnecting no longer leaves the chat stuck stopping.
- Improved: conversation/input alignment, user bubbles, folding, Markdown paragraphs/lists/tables, shell output and sidebar transitions. Wide tables scroll horizontally and can expand; input menus include skills, settings are simpler to navigate, and usage views switch faster with keyboard navigation.
- Faster: the packaged app includes fewer runtime files, reducing download size and first-launch scanning after an update. Local release builds use a fixed self-signed certificate for a stable app identity; they are still not Apple Developer ID signed or notarized.

## 1.23.0

- New: the `autoMemoryExtractEnabled` setting turns turn-end memory extraction on or off.
- Changed: `/goal` is a text command and also works in non-interactive mode. The model no longer creates or completes goals through a tool; an independent evaluator decides when a goal is done.
- Changed: the MultiEdit tool is removed; edits go through Edit. SendMessage no longer requires a summary and uses the message's first line.
- Fixed: `/dream` reads and writes `MEMORY.md`, not `CLAUDE.md`, and every dream follows your permission rules.
- Fixed: Glob says when a search timed out and how many files matched in total.
- Fixed: a slash command's result (such as `/effort`) no longer disappears when a background notice arrives right after it.

### Desktop app (gui-v1.23.0)

- New: drop files anywhere on the conversation. Images become attachments; other files and folders become cards with a preview and are sent as their paths.
- New: updates download in the background, with progress next to Settings, and an Update button installs them after you confirm. A downloaded update is kept across restarts, and the app checks every 15 minutes. Updating from 1.22.1 still uses the old prompt; the new flow applies from 1.23.0 on.
- Changed: the title bar no longer has a bottom-panel button; ⌘J still opens and closes it. Removing an image attachment no longer shows an Undo bar.
- Faster: resizing the window on the new-task page no longer stutters.

## 1.22.1

No CLI changes; this version is released with the desktop app so the two stay in step.

### Desktop app (gui-v1.22.1)

- New: the app installs updates itself. The update prompt downloads the release zip, checks its SHA-512 against the release metadata (`latest-mac.yml`), replaces the app and reopens it. A failed install keeps the current app and opens the release page.
- Changed: the release must include `latest-mac.yml`; 1.22.0 and earlier have no in-app install, so install 1.22.1 once by hand to get it.

## 1.22.0

- New: in fullscreen, clicking the "to send now" hint under a queued message sends it right away, exactly as its keyboard shortcut does.
- Changed: task-tracking tools follow upstream gating. Third-party and untrusted model identities no longer get them by default, and agent swarms no longer enable them on their own, so swarm teammates on Claude 5 models lose the task-list tools unless `--tools`/`--allowedTools` names them or `NOA_CLAUDE_ENABLE_TODO_TOOLS=1` is set. `NOA_CLAUDE_ENABLE_TODO_TOOLS=0` no longer forces them off.
- New: DeepSeek exposes its thinking effort. The DeepSeek preset and an Anthropic-compatible profile at `api.deepseek.com` declare the documented `low`/`medium`/`high`/`xhigh`/`max` ladder, `/effort` offers those levels, and the request sends `reasoning_effort` (DeepSeek maps medium and xhigh to high itself). `max` now reaches the endpoint as `max` instead of being clamped to `xhigh`. Reasoning from OpenAI-compatible endpoints is now sent back on tool-call turns, as DeepSeek requires, including after resume and compaction, and `/effort` no longer warns that the effort may not be sent on routes that do send it.
- New: WebSearch works beyond Anthropic. With Sign in with ChatGPT it uses OpenAI's hosted web search, and on a Gemini endpoint it uses Google Search grounding. On any provider, `NOA_CLAUDE_WEB_SEARCH_BACKEND=searxng|brave|tavily` sends searches to that service instead (`NOA_CLAUDE_WEB_SEARCH_URL` for SearXNG, `NOA_CLAUDE_WEB_SEARCH_API_KEY` for Brave and Tavily). Off these paths, WebSearch stays unavailable as before.
- Changed: API requests use Messages API version `2026-10-21`, and the Anthropic SDKs are on 1.x. Requests no longer send `temperature`, because the new version rejects sampling parameters even at their default. `CLAUDE_CODE_AUTO_MODE_TEMPERATURE` no longer has any effect; the auto mode classifier always uses the default temperature of 1. The `tengu_api_query` analytics event no longer carries a `temperature` field. Bedrock keeps the previous SDK line, so Bedrock calls stay on `2023-06-01`.
- Fixed: `Read` returns the file content on every call.
- Fixed: a subagent's effort is resolved against its own model.
- Fixed: a resume is refused while another process is writing the same session. Session titles are shared between the desktop app and the CLI.
- Fixed: compaction keeps earlier summaries when the head of the transcript is truncated, and recovers from Bedrock context overflow.
- Fixed: unusable small-model labels count as failures.
- Faster: background agent labels are written from short notes.

### Desktop app (gui-v1.22.0)

- New: macOS app for Apple silicon, distributed as a dmg and zip from `gui-v*` releases. It is not code-signed; the README explains how to open it. It checks GitHub Releases for updates and never installs them on its own.
- New: integrated terminal with bottom and right panes, rendered with WebGL.
- New: isolated local browser previews; web addresses open in the Browser tab.
- New: command-style search dialog, a pinned task section, and a usage-limit banner.
- New: usage stats on the new-task page.
- New: task deletion, with safeguards for running tasks and their history.
- New: subagent activity panel; subagents and background tasks move into the Overview.
- New: the file tree stays beside the open file.
- New: plugins page with a marketplace and skill management; provider settings page with provider switching and a provider picker.
- New: branch and commit review sources, git-apply export, and Codex-style diff separators.
- New: icon wrap toggle and language names in code block headers; desktop notifications.
- Changed: the bridge requires a per-launch token, and its routes are limited to listed projects.
- Changed: the packaged app starts in your home folder with the right panel closed.
- Fixed: queued messages keep their order and no longer flash; background task navigation and activity replay; streaming keeps following the newest output; conversation rendering and scrolling; sidebar row alignment; dark-mode scrollbars.

## 1.21.0

- New: `/code-review` (alias `/review`) reviews the local diff, a PR number or URL, a branch, or a path. Effort tiers `low` to `max` set how many candidates are checked, and each finding is verified before it is reported. `--fix` applies confirmed findings to local changes or a local path, `--comment` posts to a PR, and `--max-findings` caps the count; the last effort and cap are reused.
- New: `--restricted` removes code-running tools (Bash, PowerShell, REPL, WebFetch) unless they are named in `--tools`, ignores user, project and local settings, refuses bypassPermissions, and confines writes to the working directory and `--add-dir`.
- New: `--safe-mode` starts without CLAUDE.md, skills, plugins, hooks, user and project MCP servers, custom agents, output styles, keybindings and themes. Policy settings and authentication still apply.
- New: the `MultiEdit` tool applies an ordered list of replacements to one file and writes nothing unless every edit applies.
- New: fork subagents (`subagent_type: "fork"`) are on by default in interactive sessions; `NOA_CLAUDE_FORK_SUBAGENT` overrides this. Bash in an isolated worktree subagent refuses to run against the shared checkout.
- New: the Agent tool accepts a JSON Schema in `schema`. The subagent must finish with output that passes validation, returned as `structured_output`; a run that ends without it fails.
- New: background agents report results to the agent that started them, a subagent waits for the agents it started before stopping, and stopping an agent also stops them. Background agents can message each other with `SendMessage`, and foreground, background and resumed subagents share one concurrency limit (`NOA_CLAUDE_MAX_CONCURRENT_AGENTS`).
- New: on macOS, provider API keys are stored in the keychain instead of `provider-profiles.json`, and existing keys move there on first load. `NOA_CLAUDE_PROVIDER_KEYCHAIN=0` keeps them in the file.
- New: `maxEffortLevel` caps effort per model. `fallbackModel` accepts an ordered list (the first three entries are used) and fallback steps through it. `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` fixes the subagent model, and `ANTHROPIC_DEFAULT_MODEL` sets the default for new sessions when nothing else selects a model.
- New: pin a background session with ctrl+t in the agents view. Unpinned sessions left unattached for an hour, finished or waiting for a prompt, are stopped; a session never sent a prompt is removed after five minutes; sessions holding scheduled tasks are kept.
- New: the `maxProseWidth` setting wraps prose at a column limit while code and tables keep the full width.
- New: `owner/repo#N` references link to the repository's own git host; hosts without an issue URL scheme keep plain text.
- New: `noa doctor` reports skills whose frontmatter fails to parse.
- New: the startup banner shows the NOA logo beside the version, model and path. In fullscreen mode, clicking the logo plays an animation; Esc or another click returns.
- Markdown rendering: wrapped list lines hang under the item text, list numbers stay on one line, tables show at most 200 rows, fenced code without a language is tinted, links are clickable only for plain web URLs on terminals that support it (otherwise shown as "text (url)"), and strikethrough needs double tildes.
- Default effort is high for Sonnet 5, Opus 5, Fable 5.x, Mythos 5.1 and Opus 4.8. A top-level `effortLevel` in user settings is ignored for Opus 5.5 and later.
- `/skills` lists every skill source together: Enter or Space cycles the mode, `t` sorts by tokens, and Esc saves.
- `CLAUDE_CODE_AUTO_COMPACT_WINDOW` accepts `k` and `M` suffixes (`200k`, `1M`). Larger-window compaction uses the requested model rather than the one a gateway names in its response.
- `rm -r` on a mounted drive or its top level (`/Volumes/X`, `/media/...`, `/mnt/c`) asks for approval; `CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT` turns this off.
- MCP tool descriptions and server instructions are cut at 4096 characters (`CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`).
- In auto mode, the classifier also reviews `SendMessage` calls.
- Fixed hook `updatedInput` being applied without checks: a rewrite is now schema-checked and validated by the tool, keys outside the schema are dropped, and an invalid rewrite denies the call. At most 12 hooks of one event run at the same time.
- Fixed MCP server-level permission rules matching a different server whose name contains `__` or shares a prefix.
- Fixed processes left behind by a foreground Bash command (`cmd &`, daemons, `setsid` children) running on after it returned or was killed, including jobs in separate process groups on Linux.
- Fixed Edit, MultiEdit and Write rewriting non-UTF-8, NUL-containing or UTF-16BE files with replacement characters; they now refuse such files.
- Fixed a failed permission check granting access, and unexpected ripgrep errors being reported as empty results.
- Fixed diffs losing every hunk when a file was replaced by a symlink or the reverse.
- Fixed Read decoding HEIC and AVIF images, archives (zst, lz4, whl, dmg, apk) and macro or template Office files as text. Image sources over 128 MB and pipes or devices that never end are refused before buffering.
- Fixed thinking being dropped for the rest of a session after one invalid thinking signature.
- Fixed the skill list going missing or repeating unchanged descriptions after rewind, resume, reload or compaction.
- Fixed custom and plugin output styles getting no per-turn reminder, and styles added mid-session not appearing in the picker.
- Fixed messages added while a dialog covered the transcript showing blank after a resize.
- Fixed skill hooks leaking to other agents or outliving the agent that registered them. Transcript edits are now atomic and keep history when a write fails.
- Fixed the curl installer losing configuration kept inside the install directory or leaving a broken launcher; an unconfirmed non-interactive update now fails.
- Fixed settings and keybindings file watching hanging under Bun; both files are now polled.
- Fixed `--print` exiting before a finished background agent delivered its result.
- Fixed the exit resume hint printing the session title, which could carry text a user might paste and run; it now prints the session ID.
- Fixed bridge debug logs leaking Basic and Digest credentials, Bearer tokens, unquoted key/value secrets and several more token formats.
- `egrep` and `fgrep` are treated like `grep` in read-only checks, and `getconf` is no longer auto-allowed.

## 1.20.1

- Fixed the curl installer replacing unrelated directories: it now refuses HOME, its ancestors, Git checkouts and non-Noa install targets before downloading or building.
- Fixed `noa uninstall`, `uninstall --help` and `--version` failing on broken configuration or incomplete model credentials; reinstall health checks also work with broken configuration.
- Non-interactive uninstall without `--yes` now exits with an error, and uninstall explains which credentials, caches and terminal settings are preserved after `--purge`.
- `noa update` now fetches the installer from the selected release and leaves the current install untouched when the latest release cannot be determined.
- Fixed standalone `install.sh` downloads running in an unrelated directory, and installed copies now rebuild through the download and rollback path.
- Installation uses the frozen dependency lockfile and prints an install hint when ripgrep is missing.
- Fixed model and effort names not being highlighted in `/model` confirmations.
- Fixed example prompts keeping a placeholder after the project's frequently modified files become available.
- Worktree and tmux status messages now go to stderr so stdout remains usable for streamed JSON.
- Fixed Bash and PowerShell running a command outside the sandbox with `dangerouslyDisableSandbox` without asking: such a call now gets an explicit "Run outside of the sandbox" prompt that a whole-tool `Bash` allow rule does not skip, and auto mode never auto-approves it; bypassPermissions mode still runs it without asking. A hook-allowed call whose permission check throws is now denied instead of running.
- Fixed newly launched background sessions missing from `noa agents --json`: `noa --bg` now waits up to five seconds for its host to register before reporting success, and a host that exits early or misses that deadline makes the launch fail and leaves a failed job record for inspection.

## 1.20.0

- New: nested subagents — a subagent can start its own subagents up to a spawn depth of 2 (`NOA_CLAUDE_MAX_SUBAGENT_SPAWN_DEPTH` or `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`; `0` turns Agent spawns off)
- New: `bashOutputMaxChars` setting sets the persistence threshold for Bash and PowerShell results (default 30K, clamped to 4K–128K); `BASH_MAX_OUTPUT_LENGTH` sizes only the inline cap, or both when the setting is set
- New: `Grep` accepts `-o` (only-matching) in content mode
- New: curl installs check for a newer release at most once a day and show a one-line notice; nothing installs automatically. Disabled by `DISABLE_UPDATES`, `DISABLE_AUTOUPDATER` or `autoUpdates: false`
- New: the transcript footer shows "dialog waiting" while a dialog is awaiting input
- Removed: the `SendFeedback` and `TaskOutput` tools; `/feedback` stays, gated by its existing kill switches
- `/agents` prints guidance for creating and editing subagent files instead of opening the management wizard
- `WebFetch` and `WebSearch` load through `ToolSearch`; `AskUserQuestion` loads eagerly
- Scheduling, cancelling, and team-creation tools ask for permission before running; bypass mode still allows them
- Auto-compact no longer keeps a verbatim recent tail for proactive compaction. `CLAUDE_CODE_AUTOCOMPACT_KEEP_TAIL` is ignored, and a notice says so once per session when it is set.
- `/autocompact` opens a dialog: ←/→ adjusts the window in 100K steps (`auto` at the ends), Enter applies, Esc cancels. The dialog and `/autocompact <value>` both save per model under `modelSettings.<model>.autoCompactWindow` in user settings; a top-level `autoCompactWindow` sets the default for all models.
- `CLAUDE_CODE_AUTO_COMPACT_WINDOW` accepts `1e5` and digit-grouped numbers like `1,000,000`, and is clamped to 100K–1M. Values that are not positive numbers fall back to the settings. The clamp is logged at debug level; `50000` now means 100K and `600k` no longer disables auto-compact.
- Compaction for any window source other than `auto` (a configured window, the default for 1M-window models, and unrecognized model ids) goes through the reactive compactor, which keeps the most recent rounds when they fit.
- When the current window would block and the last served model has a larger window, the summary is written by that larger-window model.
- Auto-compact window follows upstream more closely: subagents can set `autoCompactWindow` in their frontmatter as a ceiling, SDK sessions can pass a session window, credits-blocked accounts get a 200k default for models that would bill past it, and `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` turns off unknown-model labelling. An empty `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is treated as unset.
- Auto mode: when the classifier's transcript is too long, the call is denied without a permission prompt, and the next turn compacts the conversation and tells the model which calls did not run. Headless sessions with no pending compaction still abort as before.
- Fixed `/model` and `/effort` results disappearing from the transcript
- Fixed deferred-tool announcements shifting the request prefix on every pool change; they are now saved as history, returning tools are announced as available again, and removals wait while an MCP server reconnects
- Fixed message-thread recovery on the direct first-party endpoint: a rejected thread falls back to stateless requests for that session and model, and a rejected beta header turns threads off for the session
- Fixed OpenAI-compatible responses dropping cached input usage
- Fixed `--bare` reading `settings.json` env; under `--bare` only the caller's env and `--settings` apply, and missing-credential messages no longer point at `/login`
- Removed the built-in MiniMax base URL and model defaults from provider routing, which now comes only from the configured base URL and model; the login picker still offers MiniMax as a preset
- Fixed curl `update` and `uninstall` acting on the global symlink instead of the running copy; uninstall never removes `HOME`, `--purge` removes only the default `~/.noa`, and update fails on download errors
- Fixed the `Grep` count mode on a single file returning zero matches; the output keeps the path
- Fixed `Grep` content mode splitting paths at colons or dashes in matched text, and `-C` context lines keeping absolute paths
- Fixed `Grep` single-file output keeping line numbers when `-n` is false
- Fixed interrupted tool results rendering as errors; verbose tool groups show errors and running state, and the loader follows the matching background task
- Fixed clicks in fullscreen lists confirming an option during the first 300ms after mount or when they only re-focus the window
- Fixed the permission dialog layout: the Bash prompt offers "Yes, and switch to auto mode" when auto mode is available, and the permission explainer is off by default
- Fixed the stale-read error naming the two causes (a user or linter edit) and telling the model to read the file again
- Tool descriptions for Agent, Bash, Read, Write, Edit, TaskUpdate and LSP match the reference wording; Write and Edit always state the read-first rule
- Developers: the coding eval records trace grades, a run manifest and per-task summaries; `bun run e2e:install` covers the install lifecycle and `bun run e2e:deferred` covers deferred-tool announcements

## 1.19.0

- New: Claude Haiku 5.5 (`claude-haiku-5-5`) with 1M native context, 128K output and effort from low to max (default medium); the `haiku` alias resolves to it on first party, and Bedrock, Vertex and Foundry stay on Haiku 4.5
- Native 1M context no longer depends on the provider, and Mythos 5 and 5.1 get 1M context at Fable-tier pricing; Opus 4.6 and Sonnet 4.6 still send the context-1m beta header; Opus 5.5, Sonnet 5.5 and Haiku 5.5 send medium as the default effort
- Haiku 5.5 accepts disabled thinking at high effort or below, so turning thinking off sends it as disabled instead of adaptive
- New: PostToolUse hooks can return `hookSpecificOutput.updatedToolOutput` to replace a tool's output for any tool, including falsy values; when several hooks replace output, this field takes precedence over `updatedMCPToolOutput`, which still works for every tool
- Removed: `/vim` (editor mode is set with `/config` → `editorMode`), `/cache-probe`, `/init-verifiers`, `/bridge-kick`, `/pr-comments`, `/install-github-app`, `/share`, `/summary`, `/heapdump`, `/wiki`, `/workflows`, `/chrome`, `/buddy`, `/ultrareview` and the `--chrome` flag
- `/cost` and `/stats` are now aliases of `/usage`; the Usage tab shows the session cost summary that `/cost` printed, and `/usage` shows the prompt-cache read share and any detected cache breaks with their cause
- `/usage` lists active compatibility fallbacks (omitted request fields) for the current endpoint, so a session-long degradation is visible
- A 400 that names an optional request field (effort, structured output, thinking settings, a beta header, `cache_control`, or an optional top-level field on third-party endpoints) is remembered per provider, base URL and model; requests leave that field out and retry at once, including the API key check at startup
- A `cache_control.ttl` rejection now drops only the TTL and keeps the ephemeral cache marker
- Goals: the evaluator's verdict is accepted only as whole-text JSON or a single fenced block, so quoted JSON in evidence is not mistaken for it; the evaluator sees the newest rounds up to half its window and must quote evidence in its verdict
- Goals: a turn counts as progress only when some tool result is not an error, so failed or denied calls no longer reset the no-progress counter; a pause names the cause
- Goal turns that end with `blocking_limit`, `image_error` or a stop hook are classified correctly; an unparseable verdict retries with backoff in interactive sessions and pauses with a notice otherwise
- Compaction drops the verbatim tail when the endpoint's window cannot hold it and summarizes everything instead; a kept tail is flagged to the model as possibly having already acted on the summary
- autoFix runs through the shell in the session's directory, returns lint failures without pointless retries, kills the whole process group on timeout, and never turns a successful edit into a failure
- Background sessions: `←` and `/background` are refused while messages are queued, and a pending `←` handoff is cancelled with a reason when a question is waiting or the prompt has unsent text
- Prompt: placeholder chips (`[Image #N]`, `[Pasted text #N]`, `[...Truncated text #N]`) are one unit for cursor movement and backspace; the selected slash command shows a leading pointer
- Recalled history entries bring back the suggestions once edited again
- Agent and MCP instruction listings put pure-ASCII names first
- Subagent notifications no longer claim Esc or Ctrl+C when the main session is idle
- On iTerm2, fullscreen clears and Ctrl+L no longer push stale pages into scrollback, and main-screen resets keep existing scrollback
- Long streaming lists stop re-parsing on every delta
- `update-config` sends simple settings such as theme, model and language to `/config`
- Developers: opt-in real-model coding acceptance checks (`scripts/evals/coding`) grade finished code with an independent checker

## 1.18.0

- New: `noa reply <id> <message>`, and Space / Ctrl+S in the agents view, send a reply to a background session without attaching; the reply survives a restart or an Esc that clears the queue
- Agents now run in the background by default and keep their working directory and isolation across continuation; `EnterWorktree` can enter an existing worktree, and WebFetch pages through long documents
- New: goals complete only after the independent evaluator agrees, which waits for unfinished shells and subagents and can return impossible; long background work gets check-ins after 30 minutes, then 1 and 2 hours
- Goals pause with a reason on auth, credit, context, model or rate-limit failures and resume with the next prompt when the failure was recoverable; retries back off about 1, 5 and 15 minutes, and goal usage now includes cache tokens and child agents
- In `--print` and SDK sessions, a backgrounded shell stops at its time limit (its `timeout`, 30 minutes by default, 2 hours at most) and the model is told; `NOA_CLAUDE_DISABLE_BACKGROUND_DEADLINE=1` turns this off. Finished background shells are reported between tool calls in the same turn
- New: `NOA_CLAUDE_TETHER_LIVE=1` sends only the new messages on a direct first-party endpoint (message threads beta); the default stays stateless
- A stream cut off mid-response is reported as "Connection lost mid-response" instead of passing as complete, and subagents and print mode ask the model to resume; a rejected thinking signature resends the turn without thinking blocks
- Context overflow on Bedrock and OpenAI-compatible providers now triggers automatic compaction instead of ending the turn, including gateways that answer with a non-JSON body or a bare 413
- API errors show the API's own message ("API Error: 400 messages: …") instead of the raw JSON body
- `AskUserQuestion`, `EnterPlanMode` and `ExitPlanMode` are offered only when someone can answer them, so `--print` runs no longer pay for tools that are always denied
- Lean-prompt models get a shorter system prompt (about 6.4K characters, was 10.3K); verbose-prompt models get the full long-form guidance; memories use one frontmatter format everywhere, and older files still load
- The Read malware reminder is no longer added on direct first-party requests
- Fixed `rm -rf` of a critical path running unprompted in bypass mode when the same command also needed another approval, and removals whose target becomes dangerous on expansion (`rm -rf $HOME`, an unset `$DIR/*`, `$(...)`) now prompt
- Fixed hook denials being overridden, cancellation being lost across restart, and tools running with an input the hook or permission prompt had already rewritten
- Fixed project MCP `headersHelper` running without that repository's trust; project config and trust now follow `/cd`
- Fixed task files getting out of sync under concurrent updates, and transcripts stalling after one failed write
- Fixed a nested `CLAUDE.md` being attached twice after resume or compaction
- Fixed the spinner, Esc and goal wake-ups treating an idle main session as busy while a background agent had a queued notification
- Fixed What's new never showing when the config held a Claude Code version marker
- Corrected the NotebookEdit, Read, WebFetch, EnterWorktree and Bash tool descriptions

## 1.17.0

- New: Claude Sonnet 5.5 (`claude-sonnet-5-5`); the `sonnet` alias now resolves to it on first party (Bedrock, Vertex and Foundry stay on Sonnet 4.5), and Sonnet 5 remains selectable by its full id
- Sonnet 5.5 requests follow its API surface: thinking is never sent as `disabled`, forced `tool_choice` falls back to `auto`, preserved-thinking controls apply, and the status bar shows its default effort as `medium`; it uses the lean system prompt, 128K default max output and 1M context, and bills at $2/$10 per Mtok
- New: background sessions. `←` on an empty prompt (or `/background`, `/bg`) moves the conversation into a background session that keeps running; `noa agents` lists sessions by needs input / working / completed, and `noa --bg <task>`, `noa attach|logs|stop|kill|respawn|rm <id>` manage them from the shell
- Background sessions edit files in their own worktree by default (`worktree.bgIsolation`); `disableAgentView` and `leftArrowOpensAgents` control the agents view
- New: `--bare` requests are about 4KB on every model and provider (previously 8-19KB): tools carry one-line descriptions, the system prompt is the identity line plus working directory and date, and no reminder is added ahead of the prompt
- `--bare` with `--add-dir` now loads `CLAUDE.md` from the added directories and nowhere else; previously it loaded the working directory's file instead
- `--bare` no longer offers `run_in_background` on Bash, and an unknown slash command in print mode is passed through as typed
- Print mode with text output no longer requests thinking summaries that were never shown
- Large tool inputs now stream on the first-party API instead of arriving in one burst; `CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING=0` turns this off
- A successful Edit or Write tells the model the file state is current, saving a read-back turn; calling a tool the session does not have now lists the tools it does have when the list is short
- `--output-format json` and stream-json results include `terminal_reason` (why the turn ended) and `ttft_ms`
- New: `/effort` and the model picker save the effort level per model, so a level picked for one model no longer applies to the others; `--effort auto` and `/effort auto` return to the model default
- The `/model` picker uses versioned names and catalog descriptions, lists previous generations as pinned rows, and adds `s` to pick a model for the current session only
- Task-tracking tools are offered only to models that need them: the Claude 5 family and Opus 4.8 on first party no longer receive them, while older models and third-party providers keep them; `NOA_CLAUDE_ENABLE_TODO_TOOLS=1|0` forces either way
- A model with a native 1M context window now gets it behind a custom `ANTHROPIC_BASE_URL`; cap a gateway that stops at 200k with `/autocompact 200k`
- An unknown slash command shows a warning with a "Did you mean" suggestion; in print mode the message goes to the model as a plain request with a note that the command did not run
- Permission prompts show their position ("2 of 5") when several are waiting, and "N more" rows in lists are clickable
- Startup is faster: `noa --version` returns in about 11ms (was about 75ms) and the first interactive paint is about 20ms sooner
- Fixed recovery retries that could alternate without limit after a malformed tool call or an empty response; the fallback model is now tried once per request
- Fixed tools that kept running after a budget or structured-output limit ended the turn, and print-mode output truncated when stdout was slow to drain
- A refusal is retried once on the same model, keeping the partial response; `NOA_CLAUDE_DISABLE_REFUSAL_RETRY=1` turns this off
- Fixed `ctrl+o` freezing on long transcripts; a tool still running when the transcript opens now shows its result when it finishes
- Fixed the compaction spinner showing no token count on providers that do not stream usage
- Fixed the API rejecting Opus 4.7/4.8 or Sonnet 5 as an advisor for a Sonnet 5.5 executor; these pairings are now refused locally
- Fixed `/startup-banner` writing a confirmation into the conversation
- The mascot has ten new animations and holds a wand at `xhigh`/`max` effort; the startup banner gets a light sweep

## 1.16.1

- Fixed `/release-notes` showing an old Claude Code changelog instead of Noa's bundled release notes when a stale cache file exists

## 1.16.0

- New: Claude Opus 5.5 (`claude-opus-5-5`); the `opus` alias now resolves to it on first party, Bedrock and Vertex (Foundry stays on Opus 4.6), and Opus 5 remains selectable by id
- Opus 5.5 requests follow its API surface: thinking is never sent as `disabled`, forced `tool_choice` falls back to `auto`, preserved-thinking controls are sent, and the default max output is 128K
- Opus 5.5 is billed at $4/$20 per Mtok ($0.20 cache reads), $8/$40 in fast mode; the status bar shows its API default effort as `medium`
- Knowledge cutoffs added for Fable 5/5.1 and Mythos 5/5.1; Fable 5's third-party fallback suggestion is now Opus 5.5
- Fixed Vertex (all models) and Bedrock (Sonnet 5, Sonnet/Opus 4.6) sending `budget_tokens` to adaptive-only models, which the API rejects with a 400; effort is now also sent on Bedrock/Vertex for every model where it is GA (Opus 4.5 excepted)
- Fixed cost reporting: Opus 4.8 fast mode is $10/$50 (was priced at $30/$150), 1-hour cache writes bill at 2x input (were priced as 5-minute writes), `/fast` shows the model fast mode will run on and its price instead of Opus 5 at the retired $30/$150 rate, and the Opus 4.8 picker rows show Opus 4.8's own fast-mode price
- Bedrock/Vertex now get `eager_input_streaming` on models whose deployments accept it, so large tool inputs stream instead of arriving in one burst
- Dynamic-filtering web search is limited to first party; Foundry Hosted-on-Azure only serves the basic tool
- Claude Opus 4 and Sonnet 4 now show their retirement dates, and past dates read as "was retired"
- Fixed Vertex per-model region overrides for Opus 4.5 through 5.5, Sonnet 5 and Fable (`VERTEX_REGION_CLAUDE_*`); Opus 4.5+ previously fell through to the Opus 4.0 variable
- New: `/feedback` lets you review, edit, open, or discard reports drafted by Noa after a session goes wrong; drafts stay local until you choose to open an issue
- New: `ctrl+enter` or `ctrl+x ctrl+s` sends a queued message during a running turn and moves that turn's tools to the background; `ctrl+enter` needs terminal support
- New: tools begin running while the model response is still streaming, instead of waiting for the complete response
- New: `SendMessage` can continue a subagent without enabling agent teams; completed hand-backs wait for the subagent's actual result
- When a project has both `CLAUDE.md` and `AGENTS.md`, Noa now follows `CLAUDE.md` first
- New: `/plugin` groups installed plugins into clearer sections, supports favorites, and accepts add flags for marketplaces; long plugin lists scroll under the mouse
- New: provider profiles can pin Opus, Sonnet, Haiku, and subagent models per profile or endpoint; DeepSeek's Anthropic endpoint gets tier defaults that can be overridden
- Switching `/model` during a task now takes effect on the next API call; provider profiles no longer show cached bootstrap model choices from another endpoint
- The `max` effort setting persists when the provider declares `max_effort` support
- The startup header is more compact and shows a random greeting; extra notices collapse into a count, and the mascot entrance plays once
- Spinner output now shows compaction time and streamed summary tokens, keeps timing and tips aligned with the active task, and animates smoothly across themes
- The streaming response shows its in-progress line while hiding incomplete internal prompt tags
- `/skills` shows names first with clearer on/off markers; its pointer dims while search has focus
- Fullscreen option lists support mouse-wheel scrolling, long rows truncate in narrow terminals, and hover follows the row after a scroll or filter
- Stashing input with `ctrl+s` keeps shell mode; pressing `ctrl+c` or `ctrl+d` twice closes an open dialog without quitting Noa
- Long diff file lists have a scrollbar and keep long paths on one line
- Vim editing fixes cover linewise deletes, `cw`, counts, dot-repeat, insert-mode commands, and Indic word motions
- `/stats` and `/insights` no longer double-count API usage, including responses replayed into forked transcripts
- An oversized opening prompt is summarized during compaction instead of being dropped; resumed sessions restore the file-read cache as the model last saw it
- A turn ending with a broken tool call or no visible output gets one retry; an empty close after structured output finishes cleanly
- Network-path permissions now cover macOS redirected paths, `/net` and `/Network` mounts, symlinks, and absolute Glob patterns without probing protected paths before approval; deny rules still win
- Bash catches catastrophic removals hidden in compound commands, and spawned shells keep a usable `TMPDIR` when the parent has none
- PDF whole-file reads avoid an unnecessary page render, and interrupted renders stop `pdftoppm`
- A temporarily locked macOS login keychain no longer causes stored credentials to be replaced; timed-out AWS and GCP auth refreshes stop their child processes
- File tools report a NUL byte in a path as a failed call instead of ending the turn
- Third-party API calls avoid compressed response bodies, the OpenAI-compatible shim uses the shared fetch path, and unrecoverable rate limits stop retrying sooner
- One-hour prompt caching stays off for Anthropic-compatible third-party providers
- Voice mode is disabled in every build profile

## 1.15.0

- New: mouse support in the settings panel (fullscreen) — wheel scrolls, click selects or changes a value, hovered row shows a pointer
- New: `/btw` side-question history — browse past answers, copy with `c`, clear with `x`; bare `/btw` reopens the last answer
- New commands: `/output-style`, `/reload-skills`, `/pause-memory`; `/stats` is now its own command opening the Stats tab instead of a `/usage` alias
- New: auto mode's classifier gets a real `git status` line for destructive commands, instead of guessing whether the tree is dirty (disable with `NOA_CLAUDE_AUTO_MODE_GIT_STATUS=0`)
- New: the turn duration line shows when the turn finished ("Churned for 3m 15s · done 9:44 PM"), with weekday/date for older resumed turns
- Collapsed teammate messages are now clickable in fullscreen to expand the body
- `kimi-for-coding` updated to K2.8 Preview capabilities (effort levels, 1M context); `kimi-for-coding-highspeed` remains K2.7 Code HighSpeed
- Fixed a security issue where bypass permissions mode silently ran catastrophic removals (`rm -rf /`, `~`, or the working directory), including ones hidden in subshells and substitutions
- Fixed read-only Bash commands bypassing path validation via file options: `grep -f`, `jq --slurpfile`, `git diff` on outside paths, and input files of `fmt`/`tac`/`comm`/`man -l` and similar readers now validate their inputs
- Fixed Bash allow rules not approving in-workspace writes (`tee out.txt`, `mkdir build`) outside acceptEdits mode; `rm`/`rmdir` on a working directory or its parent now ask first
- Fixed silently-dropped connections freezing the spinner — the stream idle watchdog is now on by default (5-minute floor, `CLAUDE_STREAM_IDLE_TIMEOUT_MS` raises it)
- Fixed aborting a hung stream not waking reads stalled on OpenAI-compatible response bodies
- Fixed reactive compaction not re-arming across stop-hook turn boundaries, ending a session after its second context overflow
- Fixed a leading `!` being swallowed when typed in shell mode or restored from history
- Fixed Japanese, Chinese, and Korean sessions getting no prompt suggestions — word counting, meta filters, and label stripping are now CJK-aware
- Fixed large image pastes hanging the prompt: compiled binaries fall back to `sips`, oversized images become text notes, and clipboard reads are hardened
- Fixed failing `apiKeyHelper` scripts surfacing as a misleading "Invalid API key" — output is now shown in `/status` and 401/403 errors point there
- Fixed `/btw` answers fabricating tool calls without any indication nothing ran
- Fixed PDF attachments showing a page-count guess from file size when `pdfinfo` fails — now shows "page count unknown"
- Fixed `ctrl+o` transcript only rendering the latest thinking block; click-to-expand now also covers older bash output and folded errors
- Fixed auto mode checking inline `!`cmd` commands from skills against the classifier instead of permission rules
- Fixed auto mode not reviewing the report text background agents hand back
- Fixed auto mode safeguard-refusal messages suggesting workaround attempts that can never succeed
- Fixed spinner rendering a double space between glyph and message, and removed 7 tips whose triggers don't exist in this fork
- `/release-notes` now matches upstream: a single-column version picker that appends the selected notes to the transcript
- Improved progress-tick performance at 25k messages from 6.2ms to 0.68ms by not re-deriving the whole conversation per tick
- Improved terminal rendering: ASCII line painting fast path and clip caching cut cold paint from ~1.31ms to ~0.58ms per frame

## 1.14.0

- `/diff` now opens a live-updating diff sidebar in fullscreen instead of a modal, with three bases (`session`, `uncommitted`, `branch`) cycled via `ctrl+x b`
- The `/plugin` menu now applies plugin changes automatically by queuing `/reload-plugins` when the menu closes, instead of requiring a manual reload
- The statusline command's JSON input gains `workspace.repo`, `workspace.git_worktree`, `thinking`, `fast_mode`, and `pr` fields, and refresh is now event-driven via `statusLine.refreshInterval`
- File writes are now verified against the on-disk file size after writing, so silently truncated writes on network/cloud-sync drives are detected instead of reported as success
- Fixed sandboxed commands ignoring permission rules whose paths contain parentheses
- Fixed backgrounding a foreground agent restarting it from scratch instead of continuing the in-flight run
- Fixed a race where releasing one agent's run could free a different agent's reserved id and delete its worktree
- Fixed foreground agents not releasing their personality name on exit, eventually exhausting the name pool
- Fixed the thread goal being silently dropped on resume after a compaction boundary
- Fixed a failed or vetoed `/summarize` throwing an unhandled rejection instead of reporting the error
- Fixed a plugin declaring `outputStyles` failing to suppress the default `output-styles/` directory
- Fixed a previewed `sed -i` edit being able to overwrite changes made after the preview was computed
- Fixed scroll boxes losing their viewport height when a sibling above them re-rendered
- Fixed restored trailing notes coming back in an unstable order when resuming a conversation that ended in compaction
- Fixed a compaction summary leaking the model's drafting scratchpad when it mentioned `<summary>` tags
- Fixed the hard context limit following the `/autocompact` window instead of the model's real context window
- Compaction now retries on `--fallback-model` when the primary model is overloaded
- Fixed the startup banner rendering a trailing overflow character on logo lines
- Reactive compaction (compact-and-retry on prompt-too-long or media-too-large errors) now ships in the baseline build and is on by default
- Compaction summaries now include an "All User Messages" section listing every user message in order
- Post-compact file restores, plans, invoked skills, and delta announcements are now written to the transcript so resume can replay them
- A PreCompact hook returning `{"decision": "block"}` now actually stops the compaction instead of being treated as guidance
- Keystrokes now get a temporary 4ms frame interval instead of waiting on the normal 16ms render throttle
- Transcripts with many Bash calls render faster due to memoized search/read classification
- Agent progress updates are now throttled to one store write per 100ms per task

## 1.13.0

- Registered Fable 5.1 as its own model (`claude-fable-5-1`), taking over the `fable` alias, with forced tool use disabled, a cheaper $0.25/Mtok cache-read tier, and updated display names.
- Added `NOA_CLAUDE_PROMPT_CACHE_1H` to opt into the 1-hour prompt-cache TTL locally, since GrowthBook's allowlist for it is permanently empty in this fork (off by default; `/doctor` reports which branch fired).
- Replaced the hardcoded per-provider model defaults with an `ALIAS_DEFAULTS` table matching upstream's alias table (Bedrock/Vertex now default to current Opus, Foundry pins Opus 4.6, cloud Sonnet defaults to 4.5, Fable defaults to 5.1).
- Fixed Fable 5's third-party fallback suggestion to point at Opus 5 instead of Opus 4.8.
- Restored Opus 5 as an option in the third-party `/model` picker alongside Opus 4.1/4.8/4.8-1M.
- Corrected the internal justification for Opus 5's third-party context window (native `[1m]` opt-in only, unlike Sonnet 5).
- Fixed Noa reporting its own fork version to the Anthropic API, which caused `claude_code_version_too_old` errors on new models; added a separate `CLAUDE_CODE_COMPAT_VERSION` and `NOA_CLAUDE_API_CLIENT_VERSION` override.
- Gave Fable 5.1 and Mythos 5.1 their own prompt bundle (`fable_5_1_prompt_bundle`) instead of serving them Fable 5's prompt.
- Safeguard refusals on Fable 5.1 / Opus 5 now suggest falling back to Opus 4.8 instead of Sonnet.
- Fixed canonicalization incorrectly collapsing `claude-fable-5-1` into `claude-fable-5`.
- Fable 5.1 / Mythos 5.1 requests now set `prefix_mismatch_behavior: drop_block` so an edited conversation prefix degrades instead of 400ing on preserved thinking blocks.
- `/provider` can now switch back to the Anthropic subscription directly from a stored OAuth account, without requiring `/login`.
- Output styles without their own precedence clause now get an appended "these rules win" statement over the general tone section.
- Data-retention 400s on Fable/Mythos now name the actual workspace setting to change instead of falling through to the generic bug-report flow.
- Redesigned the startup banner with a compact 3-line ASCII logo, reducing vertical space used.
- The prompt caret now renders as the terminal's native cursor instead of a reverse-video block (`NOA_CLAUDE_NATIVE_CURSOR=0` restores the old behavior).
- The animation clock now backs off its tick rate under sustained rendering load instead of stuttering.
- Synchronized-output terminal support is now probed live via DECRQM instead of guessed from `TERM`/`TMUX`.
- Added an offline usage/cost profiler for past sessions under `scripts/`.
- Fixed side queries 400ing on the Fable family when thinking is turned off, by omitting the `thinking` parameter instead of sending `{type: 'disabled'}`.
- Fixed the auto-mode classifier exhausting its token budget on always-on-thinking models, causing safe commands to be misclassified as unparseable.
- Fixed Bedrock inference-profile matching incorrectly matching a `.1` release via substring (e.g. `claude-fable-5` matching `claude-fable-5-1`).
- Reverted a 1.12.0 change that serialized write-capable subagents; parallel subagents now run concurrently again.
- Added an enforced worktree isolation boundary: `Write`, `Edit`, and `NotebookEdit` now refuse absolute paths that resolve out of an isolated agent's `cwd` override back into the shared checkout.
- Fixed resumed agents not reporting when their custom system prompt fell back to the default.
- Fixed `/provider`'s Anthropic row being hidden whenever a third-party profile was active, the exact state it's meant to let you exit.
- Fixed a 400 caused by checking prompt-cache scope against the pre-merge tool set instead of the final merged set (e.g. with WebSearch enabled).
- Non-interactive (`--print`) sessions now get an explicit note that a denied `ask` permission can never be approved, instead of a bare "requires approval" message.
- Fixed AutoFix timeout feedback reporting the literal string "true" instead of the real configured timeout.
- Hook errors (bad matcher patterns, PreToolUse execution failures) are now logged instead of failing silently.
- Fixed long tool-heavy turns leaving blank space in the viewport by budgeting the visible range by rendered-item count instead of message index.
- Corrected six transcription errors in upstream-ported prompt sections that had been digest-pinned but never byte-verified.
- Refreshed the PowerShell tool description port to fix outdated encoding claims and restore dropped sections.
- Fixed `sideQuery` sending `temperature` to models that reject sampling params (Opus 4.7+, Opus 5, Fable, Mythos, Sonnet 5).
- Hardened stdin handling for terminal edge cases: unterminated paste buffers, slow-link SGR mouse reports, and runaway CSI/escape/OSC sequences.
- Fixed several third-party/OpenAI-compatible provider issues: streaming id handling, `reasoning_content` conversion, model id catalogue lookup for separator-carrying ids, env restoration on profile deactivation, `settings.json` permission hardening, tool-choice translation, request timeouts, and haiku-tier side-query model pinning across all 15 provider types.
- Aligned the task-list surface with upstream 2.1.251: `TaskListV2` now caps `maxDisplay` at 5, and `TaskUpdate`'s prompt wording is restored.
- Fixed failed agent spawn reservations leaking a slot instead of being rolled back.
- Fixed a "Maximum update depth exceeded" crash from oscillating viewport visibility.
- Replaced the "unclear request" guidance that invited guessing a target from the current directory with a definition of an identifiable target and an instruction to ask instead.
- Dropped several dated or self-contradicting prompting patterns (TeamCreate's "use proactively" language, a contradictory autonomous-work narration instruction, redundant PowerShell preamble text, and a redundant EnterPlanMode example block).

## 1.12.0

- Third-party provider profiles (Kimi, MiniMax, etc.) now expose the endpoint's own model catalogue in the `/model` picker instead of four Claude-shaped rows pinned to one default, with per-model effort levels, context window, and output limits declared from platform docs.
- A profile-written `ANTHROPIC_MODEL` no longer outranks a `/model` choice on restart.
- Write-capable subagents (general-purpose, custom, unknown types) no longer run concurrently in the same directory, preventing them from overwriting each other's edits; read-only built-ins (Explore, Plan), worktree-isolated agents, and background spawns remain concurrent.
- A custom agent named "Explore" or "Plan" no longer bypasses the write-serialization check by shadowing the built-in name.
- A subagent that errors mid-run now marks its result `[PARTIAL]` instead of returning partial output as if complete.
- An agent whose custom system prompt fails to build now marks its result `[WARN]` instead of silently falling back to the generic prompt.
- Effort is now clamped whenever thinking is explicitly disabled on any model (previously only Opus 5), fixing 400 errors on Sonnet 5 at `xhigh`/`max` effort.
- A carried-over `effort` value from `CLAUDE_CODE_EXTRA_BODY` no longer 400s models that don't accept the `effort` parameter.
- Advisor now supports current models (Opus 4.7/4.8/5, Sonnet 5, Fable 5) via a capability-rank table instead of a frozen two-entry allowlist, and rejects an advisor weaker than its advisee.
- Sonnet 4.6's output ceiling is corrected to 128k (was incorrectly capped at 64k).
- Sonnet 5's $2/$10 rate is now recorded with no expiry (was set to revert to $3/$15 on 2026-09-01).
- `--task-budget` now validates client-side against the API's 20,000 minimum and reports invalid values with `InvalidArgumentError` instead of a fatal stack trace.
- Fast mode no longer offers Opus 4.7, matching its removal from the API.
- WebSearch now sends the `web_search_20260209` tool type on models that support dynamic filtering.

## 1.11.0

- `spinnerTipsOverride` tips entries can now be objects (`{id, text, cooldownSessions?, priority?}`) in addition to plain strings, plus a `tipsFile` path and a `label` prefix, aligned with upstream 2.1.247.
- Clawd now plays a skip entrance animation (hop in, land with a poof) on startup; reduced-motion and non-fullscreen environments still get the static Clawd.
- `noa login` over SSH or in a container now offers a paste-back URL and prompt instead of hanging until the 15-minute timeout.
- `noa auth status` no longer mislabels third-party provider sessions (Anthropic-compatible Bearer tokens, OpenAI-profile sessions) as OAuth or claude.ai subscriptions.
- OAuth credential mutations across processes are now serialized on a dedicated lockfile instead of sharing the config-directory lock.
- Provider profile files are now written with `0600` permissions, and updating a profile no longer erases stored `apiKeys` or leaves a stale key after an endpoint change.
- Non-printable-ASCII characters are now rejected from stored credentials.
- The OpenAI-compatible shim now sends `store: false` (configurable via `CLAUDE_CODE_OPENAI_DISABLE_STORE`), and no longer forwards an Anthropic Bearer token to OpenAI-compatible routes.
- A malformed provider profile no longer crashes startup as an unhandled rejection.
- `noa doctor` now prints a plain-text report in piped/non-TTY contexts instead of throwing "Raw mode is not supported"; checks that fail to run are now listed instead of silently omitted.
- `noa doctor`'s piped path no longer prunes stale update locks as a side effect of a read-only report.
- The curl installer and `noa update` now resolve the newest published GitHub Release at runtime instead of installing from `master`, with `NOA_INSTALL_REF` to pin a version, `NOA_INSTALL_REPO_TARBALL_URL` as a mirror, and `NOA_INSTALL_EXPECTED_SHA256` to verify the tarball.
- The installer refuses to overwrite a `noa` binary it doesn't own and smoke-tests the new build before deleting the backup, restoring the previous install on failure.
- `noa update` now checks the latest published release first and warns instead of blindly reinstalling when the current version is non-semver or GitHub is unreachable.

## 1.10.0

- Proactive and Concise output styles ported from upstream 2.1.237, including per-style one-line reminders attached to the `output_style` system-prompt section.
- The launcher now routes providers based on an explicit `launcherProvider` marker in global config instead of unconditionally overwriting `ANTHROPIC_BASE_URL`/`ANTHROPIC_MODEL` with this fork's MiniMax default; `ANTHROPIC_AUTH_TOKEN` without an explicit `ANTHROPIC_BASE_URL` is now a config error.
- `bun run compile` produces working binaries again; a minification ordering bug previously caused "Cannot access 'X' before initialization" on first use.
- `ANTHROPIC_AUTH_TOKEN` is now accepted as a valid CI credential alongside `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN`.
- Caller-supplied `ANTHROPIC_API_KEY` and related env vars are no longer deleted when no provider profile is active.
- Mid-session output-style switches via `/config` now take effect immediately instead of continuing to serve the first turn's cached prompt section.
- The compact spinner no longer gets recolored amber during compaction, matching upstream's blue spinner color.
- Clawd's glyphs are realigned with upstream 2.1.241 (eye field, look-right animation, arm and feet rendering).
- Startup is about 100ms faster (0.39s → 0.28s) via a second identifier-minifying pass on the production bundle, a static top-level import, and removing a recursive `src/` stat on every launch.
- `/rewind` and `/goal` are now registered as implemented non-baseline commands in governance docs and the command surface.

## 1.9.1

- The Bash tool's output size watchdog now arms from process construction instead of only in background mode, capping foreground runaway output.
- `BashTool` timeouts are now clamped through a shared resolver, rejecting `0`, `NaN`, and negative values instead of passing a model-supplied value straight through.
- `BashTool` now surfaces `ShellCommand`'s synthetic stderr messages (timeouts, size-cap kills, spawn failures) instead of showing a bare exit code.
- Output from a failed command is now persisted before the throw instead of being lost.
- `sleep <n>` commands are now correctly detected for auto-backgrounding on timeout (previously only a bare `sleep` matched); as a result, `sleep 300` is now killed at the timeout instead of silently backgrounded.
- Compaction that itself overflows now retries as a partial compaction with a computed pivot instead of failing outright, with a last-resort head-truncation fallback.
- `shouldAutoCompact` now detects and logs when the fixed prompt prefix alone exceeds the threshold, since summarizing messages can't shrink that part.
- Restored four upstream loop-safety mechanisms: a cap on consecutive blocking stop-hook continues (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`, default 8), a turn cap for interactive sessions (`CLAUDE_CODE_MAX_TURNS`), an end-of-turn thrashing guard for repeated autocompact-threshold refills, and a fix for duplicate tool re-execution on a failed-stream fallback.
- Removed a false claim that context is unlimited when compaction is disabled; session guidance now supersedes it correctly.
- Fixed cache staleness bugs where `resolveSystemPromptSections()`/`toolToAPISchema()` could write stale values back after `clearAllCaches()`, and where model-dependent prompt sections weren't keyed by model, both causing stale text to persist after a reload or `/model` switch.
- `/loop` self-rescheduling is now capped at 24 iterations/24 hours via a single-use token, preventing a forged or replayed chain.
- Tool results can no longer plant instructions that get swept into the compacted summary and re-attributed as genuine user constraints.
- `RemoteTrigger` actions are now reachable by the auto-mode classifier instead of falling through to an unconditional allow.
- A discarded streaming tool executor no longer leaves the "tools running" state stuck for the rest of the session.

## 1.9.0

- Auto mode now uses upstream 2.1.233's unified XML classifier template with `hard_deny` rules, settings-deny sanitization, and session-identity blocks.
- `/cost` now reports session auto-mode classifier counters (calls, latency, outcome breakdown, escalation rate, token totals).
- `/login` now repeats the `CLAUDE_CODE_OAUTH_TOKEN` override warning after a successful login.
- MCP OAuth adds a `MCP_OAUTH_REDIRECT_HOST` setting to opt into `127.0.0.1` redirects for strict authorization servers (default remains `localhost`).
- Sandbox approved-domain rules now correctly bracket IPv6 hosts (`[::1]:443`); `noa doctor` and `/sandbox` flag existing unbracketed entries. Bumps `@anthropic-ai/sandbox-runtime` to 0.0.71.
- Clipboard and dragged-in image pastes no longer stall the event loop (async file reads instead of sync).
- Re-pasting the same text as a collapsed `[Pasted text #N]` now expands it inline, with a footer hint.
- Fullscreen mode now deletes a fully-selected input span with a single Backspace/Delete.
- WebFetch now rejects private-range and link-local addresses (e.g. `169.254.169.254`) even when `settings.skipWebFetchPreflight` is enabled.
- Background agents are now capped by `NOA_CLAUDE_MAX_CONCURRENT_AGENTS` (default 20, 0 disables), enforced at spawn and auto-backgrounding.
- Foreground-to-background agent continuation no longer re-runs `SubagentStart` hooks and skill preload a second time.
- The copy toast now counts grapheme clusters instead of UTF-16 code units, fixing incorrect character counts for emoji.
- Copying via OSC 52 now warns on VS Code 1.123/1.124, which corrupt non-ASCII text on that path.
- The auto-mode classifier transcript is now sanitized against injection (tag defanging, control-character stripping) so a user message can no longer forge a turn or escape its wrapper.
- `AskUserQuestion` answers now reach the classifier as user turns instead of being dropped.
- Unparseable classifier responses are now re-sampled (bounded by attempt count and timeout) instead of denying on one bad sample.
- A safeguard content refusal is now distinguished from a malformed response and excluded from the consecutive-denial counter.
- Safeguard refusal denials now include actionable guidance instead of a bare, unhelpful reason.

## 1.8.0

- Write and Edit may now overwrite a file the session never read, matching upstream 2.1.228 (first-party known models only; `NOA_CLAUDE_WRITE_REQUIRE_READ` restores the guard, and it stays on for untrusted model identities).
- Slash-menu fuzzy-match highlighting now uses grapheme-aware ranges instead of a raw UTF-16 slice, fixing incorrect highlights on emoji and accented characters; matches are now shown in bold instead of by recoloring.
- Non-interactive sessions now receive upstream's autonomy guidance telling the model to stop asking permission for reversible work and finish the turn rather than promise it.
- A failed macOS `security` (keychain) call is no longer cached as an empty keychain, which previously made all MCP servers' OAuth tokens appear to fail authentication at once.
- `security` invocations are now time-bounded (10s), and the keychain account now resolves consistently through `getUsername()` everywhere.
- `/clean-sessions` bulk delete no longer removes the running session's transcript or anything modified in the last 10 minutes; unknown flags and invalid `--max-bytes` values are now rejected instead of silently falling back to defaults.
- `cleanup-data` no longer wipes an entire custom memory directory; only files the memory system actually manages (`MEMORY.md`, `logs/`, `team/`, typed `.md` files) are removed.
- Two ported prompt sections (`AUTONOMY_SECTION`, `anti_verbosity` fable branch) had their collapsed paragraph breaks restored to match upstream 2.1.226 byte-for-byte.
- The always-on individual-memory prompt section is reduced from 7216 to 914 characters, matching upstream 2.1.226's more compact wording without dropping any eval-backed instruction.

## 1.7.1

- Fullscreen scrollback now retains the full pre-compaction history across repeated compactions instead of trimming to the most recent interval, matching upstream 2.1.224.
- Edits and writes to a file whose mtime moved (Windows sync/AV, linter rewrites) no longer force a re-read when the content still matches, matching upstream 2.1.224's stale-read fallback.
- Diffs (`/diff`, single-file diffs, `/issue`, `/share`, ultrareview) are now taken against raw git blobs with `--no-ext-diff --no-textconv`, so a configured external diff or textconv filter can no longer corrupt them.
- The Stats panel now counts cache read/write tokens in addition to input/output, matching upstream 2.1.221 and correcting a severe undercount on cache-heavy sessions.
- Sandbox network-outbound denials are now recorded and reach the model in `<sandbox_violations>`; bumps `@anthropic-ai/sandbox-runtime` to 0.0.70 and adds a Linux violation monitor.
- Auto mode permission checks now reuse one cached conversation prefix by default (`NOA_CLAUDE_AUTO_MODE_CLASSIFIER_QUEUE=0` disables), matching upstream 2.1.221; permission mode is now re-checked after every classifier call instead of only queued ones.
- Emoji autocomplete aliases are aligned with upstream 2.1.221 via a shared apply path.
- The lean prompt's output-visibility bullet ("Command output is displayed to you, not reliably to the user.") is now shown for every lean-prompt model instead of being gated, matching upstream 2.1.224.

## 1.7.0

- Custom themes: user themes from `<config>/themes/*.json`, plugin-provided themes, `/theme` picker rows, ctrl+e edit, and a theme editor, ported from upstream 2.1.220.
- Lean system prompt and tool descriptions for newer lean-trained models, cutting default tool descriptions from 33.4k to 6.6k characters and the static prompt head from 13.9k to 2.1k; older models keep the verbose text.
- `/init` interview realigned with upstream 2.1.220, including a Phase 0 check for an existing project instruction file and a "Let Noa Claude decide" fast path (behind `NOA_CLAUDE_NEW_INIT`, default off).
- The launcher now resolves config directories at run time instead of baking the build machine's home path into `dist/main.js`.
- `--bare` mode no longer deletes a caller-supplied `ANTHROPIC_API_KEY`, correctly reports a Bearer `ANTHROPIC_AUTH_TOKEN` as logged in, and strips provider-routing keys from settings.json's `env` block.
- Concurrent sessions writing `settings.json` at the same time no longer clobber each other's changes (cross-process lock); migrates the legacy `tuiMode` key to `tui`.
- Selecting Auto permission mode in Default mode no longer snaps back to Manual.
- Customer-run Bedrock, Vertex, and Foundry model identities are no longer treated as trusted for the lean prompt and keep the verbose prompt unless a capability override opts in.
- `cache-probe` now uses a per-run nonce so it can't hit a long-TTL provider cache, and correctly normalizes `[1m]`-suffixed model ids.
- Settings panel alignment fixes: weekly-limit bars show a reset date, Stats/Status spacing and footer hints track focus, and the Config Model row renders through `modelDisplayString`.
- Default permission mode is renamed to Manual, matching upstream 2.1.220; `manual` is accepted as an alias for `default` in settings.json and `--permission-mode`.
- `/extra-usage` is renamed to `/usage-credits` (old command stays registered as a hidden alias; `DISABLE_EXTRA_USAGE_COMMAND` env var keeps its name).

## 1.6.1

- Added Claude Opus 5 as the first-party Opus default: 1M native context (default and max), 128K max output, thinking on by default; fast mode pricing is model-aware ($5/$25 standard, $10/$50 fast). Third-party backends still default to Opus 4.8.
- Added an opt-in auto-mode classifier queue (`NOA_CLAUDE_AUTO_MODE_CLASSIFIER_QUEUE`) that serializes concurrent tool-permission classifier calls per agent instead of firing them in parallel.
- Fixed a resume crash on transcripts with missing or malformed attachment payloads; they are now dropped with a warning instead of throwing.
- Fixed prompt history loss on write failure: `immediateFlushHistory` now removes entries only after a successful disk write and keeps failed entries queued for retry.
- Fixed the third-party Opus fallback chain skipping Opus 4.5; it now falls through 5 → 4.8 → 4.7 → 4.6 → 4.5 → 4.1.
- Fixed model migration notifications hardcoding version numbers ("Opus 4.6"/"Sonnet 4.6") instead of resolving the actual migrated family at notification time.
- Fixed `/model` 1M-unavailable messages and default-model descriptions to drop hardcoded version strings and match current upstream wording.

## 1.6.0

- Added auto permission mode (`shift+tab`) behind the `AUTO_MODE` flag, replacing the always-off `TRANSCRIPT_CLASSIFIER` gate, with its own classifier prompt/permissions template and model gating.
- Added a probe-once classifier fallback that determines once per session whether the default-Sonnet route works for non-Sonnet/Haiku main models, instead of re-probing every call.
- Made Sonnet 5 the recommended default model across pickers and refusal-message suggestions, with introductory pricing through 2026-08-31.
- Converted `/doctor` into a prompt-driven agentic health check that runs read-only diagnostics and proposes gated fixes.
- Added a persisted `/autocompact` command for setting `autoCompactWindow` (`auto | 500k | 1m | 200000 | 200`).
- Added opt-in precomputed and reactive compaction that can skip the compact API round-trip and retry in place when a turn comes back prompt-too-long.
- Added session-wide caps of 200 subagent spawns and 200 WebSearch calls per session, resetting on `/clear`.
- Fixed forged `<system-reminder>` tag injection from untrusted content (memory files, hook stdout, cloned repo CLAUDE.md) by escaping such tags.
- Fixed Mythos 5 missing thinking/context/structured-output capabilities that caused silent degradation.
- Fixed `StreamingToolExecutor` concurrency to match `runTools`' concurrency limit instead of starting all safe tool calls at once.
- Fixed the request-too-large message to reference the actual 32MB API request ceiling and suggest `/compact`.
- Fixed provider-switch cache invalidation to clear the model-string cache and classifier probe state.
- Hardened the compact chain: precompute restricted to the main conversation, lifecycle/cleanup gaps closed, and reactive-compact outcome messages mapped to distinct reasons.
- Removed the bundled `claude-api` skill.

## 1.5.0

- Added Claude Sonnet 5 model support, including cost tracking and thinking/context handling.
- Added live file-path autocomplete in bash mode.
- Added a `/cd` command to change the session's working directory without restarting the session.
- Added programmatic animation sequences and particle effects to the startup logo.
- Fixed effort slider theming to use semantic theme tokens instead of hardcoded colors; `xhigh` now gets a shimmer effect; Speed/Intelligence labels renamed to Faster/Smarter.
- Fixed hook matcher to require an exact match on hyphenated identifiers instead of a prefix match.
- Fixed the logo banner to match terminal width and fixed dim-color bleed in feed titles.
- Fixed Ghostty spinner alignment to match upstream behavior.
- Fixed diff/code tab rendering to convert leading tabs to spaces.
- Fixed daily stats to bucket and display by local day instead of UTC.
- Fixed the structured-outputs model allowlist to align with Opus 4.7/4.8; Opus now defaults to a 1M context window.
- Removed the native `ComputerTool` and computer-use feature surface.

## 1.4.0

- Added keep-tail auto-compact: auto-compaction now preserves a verbatim recent tail (including in-flight tool chains) instead of replacing the whole conversation with a summary, controlled via `CLAUDE_CODE_AUTOCOMPACT_KEEP_TAIL` (default on).
- Added compact safety-constraint preservation so the compact prompt instructs the model to keep user-set safety/destructive-action constraints verbatim through summarization.
- Fixed query loop recovery: stop-hook output-style suffix matching, duplicate goal-continuation prompt injection, double withheld errors on prompt-too-long, `max_output_tokens` cap reset on retry, and `QueryDeps` merge overwriting production deps with `undefined`.
- Fixed microcompact to also clear large Write/Edit input strings (≥1000 chars), preventing write-heavy sessions from retaining duplicate on-disk content.
- Fixed `--feature=REACTIVE_COMPACT` builds failing to resolve by adding a `services/compact/reactiveCompact.ts` stub.
- Fixed provider profile API keys to pass CJK/whitespace denylist normalization before becoming Bearer tokens.
- Fixed `countTokensWithBedrock` silently degrading to rough estimation on adaptive-thinking-only models (Opus 4.7/4.8, Fable 5).
- Fixed fire-and-forget promise rejections in `recordTranscript` and stop-hook executions to log with context via `.catch(logError)`.
- Fixed an unhandled rejection in `useLogMessages.ts`'s enqueueWrite promise.
- Fixed `remoteSkillState.ts` to match the stub contract expected by `query/transitions.ts`.
- Removed dead `kimi-for-coding` display branches from `model.ts`; Kimi model ids now render as-is.

## 1.3.7

- Added Fable 5 model support, including cost tracking, thinking configuration, and context-window upgrade logic.
- Added size-triggered microcompact with configurable thresholds and a "tokens freed" notice.
- Added a reactive `/config` toggle for away-summary return recaps, persisted across sessions.
- Added stable historical-figure display names and consistent colors for Explore/Plan worker subagents.
- Fixed the streaming tool execution gate being unconditionally off; it can now be enabled with `NOA_CLAUDE_STREAMING_TOOL_EXECUTION=1`.
- Fixed `StreamingToolExecutor.discard()` to abort in-flight tools on fallback, preventing double-execution; context modifiers from concurrency-safe tools are now applied in block order.
- Fixed query loop handling: warns on withheld `max_output_tokens` errors, consumes `pendingToolUseSummary` before early returns, avoids mutating shared options on model fallback, and injects the goal prompt before the messages snapshot.
- Fixed WebSearch/WebFetch to load unconditionally instead of being deferred, removing a silent-unavailability race.
- Fixed WebFetch permissions so deny/ask rules take priority over preapproved hosts, matching is case-insensitive, and Windows `~\` paths resolve correctly.
- Fixed `.noa/project.md` and `.noa/CLAUDE.md` to load consistently across all onboarding and query paths; removed the legacy `.claude-agent/project.md` fallback.
- Fixed the OpenAI-compatible shim to stop assuming first-party Anthropic endpoints.
- Fixed away-summary recap behavior to align with official Claude Code 2.1.165 semantics.

## 1.3.6

- Fixed OpenAI-compatible streaming requests to send `stream_options: { include_usage: true }`, restoring cost/token tracking that previously reported zero for streamed responses (opt out via `CLAUDE_CODE_OPENAI_DISABLE_STREAM_USAGE`).
- Fixed OpenAI-compatible tool schemas 400ing under strict mode by defaulting tools to non-strict; strict mode is now opt-in via `CLAUDE_CODE_OPENAI_STRICT_TOOLS` with fully recursive schema normalization.

## 1.3.5

- Fixed the 3P Opus default fallback (Bedrock/Vertex/Foundry → previous-gen Opus) that 1.3.4 had dropped, restoring upstream behavior; Bedrock Opus 4.7/4.8 ids also picked up the missing `us.` CRIS prefix.
- Fixed the bundled `claude-api` skill shipping empty doc files; all 41 reference docs are now populated, and a Bun `.md` loader bug in `build.ts`/`bunfig.toml` is fixed so skill imports receive raw markdown.
- Fixed compact summary `direction` labeling: full-compact paths now stamp `direction: 'up_to'`, and the inverted display label is corrected.
- Fixed partial compaction to scope summarization to the recent tail via a `targetMessageCount` parameter.
- Fixed direct resume handling: removed a fall-through to custom-title search after a UUID-lookup miss, dropped the count from the `multipleMatches` error, added `stopAfterDistinctMatches` short-circuiting, wrapped `shouldShowResumeSummaryGate` in `try/catch`, and populated `fileSize` for the session picker.

## 1.3.4

- Added `--max-turns N` and `--verify "<cmd>"` flags to `/goal` and `/goal replace`; the verify command runs automatically after each eligible turn and a non-zero exit blocks completion.
- Enabled built-in Explore/Plan subagents by default for all build profiles.
- Redesigned the startup banner with a new 8-line block-font ASCII logo, rounded corners, content-driven width, and an inline `/provider` hint.
- Fixed single-file `grep`/`egrep`/`fgrep` targets to register as "read", so a follow-up `Edit`/`Write` no longer needs an explicit `Read` first.
- Fixed background agent tasks permanently occupying the coordinator panel when the worktree probe threw, by adding safe worktree helpers and a fallback `failed` notification.
- Fixed `/compact` session recovery to better handle malformed snapshots and interrupted streams.
- Fixed empty compact summary blocks appearing in transcript output.
- Fixed stale thinking-block signatures causing 400s on replay: `/compact` strips thinking before summarization, `/resume` strips thinking during deserialization, and empty-signature blocks are dropped during API normalization.
- Fixed provider switching hardening across beta flag handling, model remapping, and WebSearch provider checks.
- Fixed Opus 4.7+ thinking defaults (`display: 'summarized'`) to avoid streaming empty thinking blocks; Opus 4.8 now defaults to `high` effort; Sonnet 4.6 max output corrected from 128k to 64k.
- Fixed redundant `getUserContext.cache.clear` calls, since `postCompactCleanup()` already handles it.

## 1.3.3

- Added Claude Opus 4.8 model support.
- Added opt-in OpenAI-compatible `reasoning_effort` translation via `CLAUDE_CODE_OPENAI_REASONING_EFFORT` (clamped to `xhigh`); added Bedrock 4.7/4.8 effort allowlist.
- Hid the pre-compact preserved tail from the main view after full-compact; `ctrl+o` transcript still shows everything.
- Removed the incremental full-compact checkpointing path added in 1.3.2 in favor of a simpler single-pass full-history rewrite.
- Fixed Opus 4.7+ 400 errors on `temperature`/`top_p`/`top_k` by skipping sampling params for `opus-4-7` and `opus-4-8`.
- Fixed `/provider` success messages and dismissed-modal transcript entries leaking into model context by using `display: 'skip'` with a transient notification.
- Fixed a partial-compact duplicate-UUID collision in fullscreen rendering via per-base-key dedup counters.
- Fixed MCP tool input schemas with top-level `oneOf`/`anyOf`/`allOf` or missing `type` being rejected by the API; `normalizeToolInputSchema` now flattens composition keywords and defaults the type to `object`.
- Fixed `scope: "global"` system-prompt cache gating to cover any non-deferred tool, not just MCP tools.
- Fixed compact summary ordering to place `summaryMessages` after `boundaryMarker` and before preserved content.
- Fixed subagent worktree creation leaking the personality name on failure, and corrected `daVinci` to `DaVinci` in the worker name pool.
- Updated the default model health check to Opus 4.8; Bedrock 3P effort now defaults to `xhigh`.

## 1.3.2

- Full compaction now preserves a recent original-message tail and incrementally updates the prior checkpoint instead of re-summarizing the same history each time.
- Fixed compact cancel UX so manual compact, auto-compact, and message-selector summarize flows treat `Esc`/abort as cancellation instead of surfacing generic error states.
- Fixed highlight loading and session title fallback paths that could trigger hook-order issues or malformed titles.
- Fixed compact progress UI cues so compaction is visibly distinct from regular request activity.
- Fixed launcher version display so `noa` shows a stable user-facing version instead of a stale dev bundle suffix.
- Fixed session-memory compaction to run `PreCompact` and `PostCompact` hooks and label the boundary marker with the actual trigger (`manual` vs `auto`) instead of always writing `auto`.

## 1.3.1

- Generic worker subagents now get stable display names from a deterministic historical-figure pool, with consistent color assignment across the UI.
- Fixed `bun run dev` and bundled startup from trying to resolve a missing `@ant/claude-for-chrome-mcp` package as if it were required.
- Fixed `Claude in Chrome` auto-enable logic so the feature is not advertised or wired up when the optional MCP package is absent.

## 1.3.0

- Added a curl-installer distribution pipeline (`curl -fsSL https://noa.ai/install.sh | bash`) with atomic swap and rollback, compatible with Homebrew, WinGet, and apt/dnf.
- Added an `xhigh` speed/intelligence effort level for Opus 4.7.
- Auto-dream lock stamp now moves to post-success and adds model downshift and a session cap for resource-bound environments.
- Fixed Windows cross-project resume producing a PowerShell-incompatible `cd` command.
- Fixed spinner and elapsed-time disappearing after terminal resize or window refocus.
- Fixed skill list overflowing tab bounds inside the margin box.
- Fixed prompt suggestions not responding to mouse hover/click.
- Fixed a provider command race condition and a missing error message for third-party users.
- Fixed computer-use chat workflows taking routine screenshots; now prefers keyboard-driven search-selection in WeChat and similar apps.
- Fixed auto-compact entering an infinite loop when the collapse threshold reaches zero.
- Fixed prompt-cache attaching a dynamic attribution header to `systemHash`.
- Fixed subagent resume losing cwd context and compact rollback leaving orphaned state.
- Fixed a sync/async write race in sessionStorage transcript writes.
- Fixed release notes sidebar layout rebalancing.

## 1.2.0

- Replaced the Anthropic MCP-based desktop control path with a native macOS Computer Use implementation built on `open`, AppleScript, `cliclick`, `screencapture`, `pbcopy`, and `pbpaste`.
- GUI actions now require the intended app to be opened or activated first, with frontmost-app guards to keep follow-up actions anchored to the right window.
- Search-driven interactions now treat contact/item selection and message entry as separate phases, requiring `Return` after search results before typing the next payload.
- Common app names, localized names, and bundle ids are normalized so WeChat, Weixin, 微信, and similar variants resolve consistently.
- Fixed focus drift after app switching by reactivating the target app before foreground actions when needed.
- Fixed `menu_click` so real menu-path failures are no longer hidden by alias retries.
- Fixed retry behavior so a failed GUI flow restarts from app activation instead of assuming the previous app state is still valid.
- Fixed log path matching for normalized project paths, including Windows drive letters.

## 1.1.0

- Goals now automatically continue up to 5 turns when the evaluator determines work remains, scoring progress each turn.
- Goal state now tracks `autoContinueTurns`, `maxAutoContinueTurns`, `lastEvaluatorReason`, `completedAt`, and `stopReason`.
- Added a Haiku-based goal evaluator that scores goal progress from conversation context via a JSON schema output.
- Fixed coordinator task panel visibility filtering.
- Fixed `decideGoalEvaluatorAction` to return `exhausted` when the auto-continue turn limit is reached instead of incorrectly calling the evaluator.
- Fixed context truncation in `buildGoalEvaluatorContext` to be tail-first (preserving latest evidence) instead of head-last.

## 1.0.9

- Added a Sessions view to view, select, and kill active agent sessions from the agents menu.
- The `agents` command now displays active sessions alongside configured agents.
- Added an `xhigh` effort level option for Opus 4.7+ models.
- Fixed emoji highlighting using incorrect UTF-16 code unit boundaries — now uses grapheme boundaries for proper multi-grapheme emoji handling.
- Fixed multi-image paste so each image correctly captures its own undo state.
- Fixed dark theme hyperlink color (blue → cyan) for better accessibility on dark terminals.
- Fixed symlink path resolution with a fallback for broken symlinks in settings detection.
- Fixed marketplace key resolution to match by source when the settings key differs from the manifest name.

## 1.0.8

- Increased the slash-command overlay's visible items from 5 to 12 for a more browsable fullscreen experience.
- Refactored system prompt generation to extract core execution guards into a dedicated section, ensuring these constraints are always present regardless of output style configuration.
- Removed the automatic scroll repin behavior when typing into an empty prompt, reducing interruption while reading long output.
- Fixed ink viewport resize behavior to preserve scrollback in default (non-alt-screen) mode.

## 1.0.7

- Fixed MCP tool results that return both `content` and `structuredContent` so visible blocks are preserved instead of being replaced by JSON.
- Fixed normal worktree creation to base new worktrees on local `HEAD`, preserving unpushed commits.
- Fixed npm plugin cache updates so unpinned packages refresh on explicit update and semver ranges compare correctly against cached versions.
- Fixed `/context` output so the transcript stays visible without being added to model-visible message history.
- Fixed MCP URL policy matching for mixed-case schemes and hosts.
- Fixed parallel Bash execution so read-only Bash failures no longer cancel unrelated read-only siblings.

## 1.0.6

- Fixed the release notes panel sometimes not appearing after upgrade because `lastReleaseNotesSeen` was written before the async changelog cache had loaded.
- Fixed release notes panel flicker on startup by reading `hasReleaseNotes` once via lazy initialization instead of re-evaluating each render.
- Fixed `/release-notes` so Enter expands the selected entry instead of immediately dismissing the panel.
- Fixed `/release-notes` expanded view to stay within a fixed viewport and scroll instead of overflowing the terminal.

## 1.0.5

- Exposed `bypass permissions` to local users.
- Improved trust handling so the home directory can be trusted without leaking that trust to child directories.
- Fixed fullscreen exit cleanup so residual screen artifacts no longer linger after leaving `/tui fullscreen`.
- Fixed onboarding and trust dialogs so setup screens render and dismiss more consistently.
- Fixed Bedrock `application-inference-profile` requests for Opus 4.7 by resolving the backing model before thinking/effort capability checks.
- Fixed `thinking.type.enabled is not supported` 400 errors on Bedrock Opus 4.7 inference profiles.

## 1.0.4

- Added an `xhigh` effort level for Opus 4.7+ models.
- Added support for GitLab and Bitbucket PR URLs in addition to GitHub.
- Added `CLAUDE_CODE_HIDE_CWD` and `DISABLE_UPDATES` environment variables.
- Added a `duration_ms` field to PostToolUse hooks with a corrected timeout default.
- Exposed effort level and thinking state to the statusline.
- Added vim visual and visual-line modes.
- Added automatic terminal theme detection (light/dark).
- Improved the skills menu with better invocation guidance.
- Fixed branch fork copying dangling `tool_use` entries from compacted/snip-removed transcript entries.
- Fixed malformed hooks in `settings.json` causing the entire config to be rejected — invalid hooks are now filtered out gracefully.
- Fixed `is_error` flag being lost when PostToolUse hooks replace non-MCP tool output.
- Fixed PostToolUse hooks' `updatedMCPToolOutput` field to work for all tools instead of only MCP tools.
- Fixed a resume race condition, UI lock, and fragile error classification.
- Fixed compact to distinguish exhaustion, error, and `media_unstrippable` failure messages.
- Fixed a wiki infinite loop by removing message state from a `useEffect` dependency array.
- Fixed C++ and C# file extension aliases in the Write tool.
- Fixed rename error logging and memory error messages.
- Fixed session atomic branch writes and tag cleanup.
- Fixed feedback submission routing to GitHub Issues instead of the Anthropic API.
- Fixed the export dialog using deprecated `writeFileSync` — now uses async `writeFile`.
- Fixed the startup banner using sync FS calls — now uses `fs/promises`.
- Fixed the feedback survey transcript sharing to no longer POST to Anthropic.
- Fixed startup prefetches to be gated on `isFirstPartyAnthropicBaseUrl`.
- Fixed privacy by removing Anthropic URLs and internal-only references.
- Fixed effort slider `Ctrl+C` handling to properly exit through the global exit path.
- Fixed `noa claude` prompt and model chain alignment.
- Fixed Opus 4.7 compatibility issues and updated hardcoded models.
- Fixed the fullscreen pill and teammate snapshot.

## 1.0.3

- Fixed plan mode state inconsistency: `/plan open` and `/plan <description>` now work regardless of current mode.
- Fixed MCP OAuth error handling when the auth server returns non-JSON (captive portals, proxy auth pages).
- Fixed Windows CRLF paste handling in prompt input.
- Improved command suggestion highlighting in autocomplete.

## 1.0.2

- Unified `/status`, `/config`, `/usage`, and `/stats` onto a new status panel, with corrected tab navigation and layout.
- Fixed banner/provider refresh so gradient banner content updates correctly after `/login` and provider switches in default TUI mode.
- Improved model resolution after auth changes so provider-backed defaults are picked up consistently.

## 1.0.1

- Added a `/tui` command to toggle between default and fullscreen (no-flicker) terminal UI mode.
- Fixed `CondensedLogo` never showing — the simplified mascot layout now correctly displays after onboarding and release notes are complete.
- Fixed `/tui` env var priority — `NOA_CLAUDE_NO_FLICKER` now correctly overrides persistent `tuiMode` settings.
- Rebranded user-facing strings from Claude Code to Noa Claude.

## 1.0.0

- Unified the standalone build and compile chain.
- Added global startup banner modes and removed project-level overrides.
- Switched default release notes to a local bundled source.
