#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile, spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pins restricted/safe-mode behavior and bypass authorization boundaries with real tool calls.
// Only the model transport is scripted (a localhost Anthropic SSE fixture).
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifacts = resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-restricted-safe-e2e-')));
mkdirSync(artifacts, { recursive: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const PROJECT_RULE = 'PROJECT_RULE_SAFE_77';
const HOOK_MARKER = 'SAFE_HOOK_RAN_77';

// By default the fixture returns a plain text reply; the requests are what is under test.
// A case may script the first reply as tool calls (toolUses) to exercise a tool path.
let active = { requests: [], toolUses: null };
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":100}'); return;
  }
  const body = JSON.parse(raw || '{}');
  const classifier = JSON.stringify(body.system).includes('cc_automode_permissions');
  active.requests.push({ path: req.url, headers: req.headers, body, classifier });
  res.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
  const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  if (!classifier) active.mainTurns = (active.mainTurns ?? 0) + 1;
  const scripted = !classifier ? active.toolSteps?.[active.mainTurns - 1] ?? (active.toolUses && active.mainTurns === 1 ? active.toolUses : null) : null;
  if (!body.stream) {
    const content = scripted ?? [{ type: 'text', text: classifier ? '<block>no</block>' : 'SAFE_OK' }];
    res.end(JSON.stringify({ id: `msg_${active.requests.length}`, type: 'message', role: 'assistant', model: body.model, content, stop_reason: scripted ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } }));
    return;
  }
  emit('message_start', { message: { id: `msg_${active.requests.length}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } } });
  if (scripted) {
    scripted.forEach((call, index) => {
      emit('content_block_start', { index, content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } });
      emit('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } });
      emit('content_block_stop', { index });
    });
    emit('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 10 } });
  } else {
    emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text: classifier ? '<block>no</block>' : 'SAFE_OK' } });
    emit('content_block_stop', { index: 0 });
    emit('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } });
  }
  emit('message_stop', {});
  res.end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const local = `http://127.0.0.1:${server.address().port}`;

// Each case: extra flags, optional project fixture, and the expected outcome.
const cases = {
  // --restricted removes Bash (and WebFetch) from the tool list sent to the provider.
  'restricted-drops-bash': {
    flags: ['--restricted'],
    expect: 'completed',
  },
  // --bare builds its own short tool list; --restricted must still remove Bash from it.
  'restricted-bare-drops-bash': {
    flags: ['--restricted', '--bare'],
    expect: 'completed',
  },
  // --tools re-enables a dropped tool in either spelling; --tools=value used to be ignored.
  'restricted-tools-equals-keeps-bash': {
    flags: ['--restricted', '--tools=Bash,Read'],
    expect: 'completed',
  },
  // --restricted combined with bypassPermissions must refuse to start.
  'restricted-refuses-bypass': {
    flags: ['--restricted', '--dangerously-skip-permissions'],
    expect: 'refused',
  },
  // A background session keeps the mode it was launched with, also after a respawn from another shell.
  'restricted-background-drops-bash': { args: ['--bg', '--restricted', 'Say SAFE_OK.'], background: 'restricted' },
  'restricted-env-background-drops-bash': { args: ['--bg', 'Say SAFE_OK.'], env: { NOA_CLAUDE_RESTRICTED: '1' }, background: 'restricted' },
  'safe-background-skips-project-rules': { project: true, args: ['--bg', '--safe-mode', 'Say SAFE_OK.'], background: 'safe' },
  // --flag=value reaches the background session like --flag value.
  'background-keeps-equals-flags': { args: ['--bg', '--permission-mode=plan', '--effort=low', '--model=claude-sonnet-5-6', 'Say SAFE_OK.'], env: { CLAUDE_CODE_ALWAYS_ENABLE_EFFORT: '1' }, background: 'equals' },
  // What a background launch cannot honor is refused, not dropped.
  'background-refuses-restricted-bypass': { args: ['--bg', '--restricted', '--dangerously-skip-permissions', 'x'], refusal: /--restricted cannot be combined with bypassPermissions/ },
  'background-refuses-resume': { args: ['--bg', '--resume', '11111111-1111-4111-8111-111111111111', 'x'], refusal: /can't be combined with --resume/ },
  'background-refuses-continue': { args: ['--bg', '--continue', 'x'], refusal: /can't be combined with --continue/ },
  'background-refuses-agents-file': { args: ['--bg', '--agents', 'agents.json', 'x'], refusal: /a file path only works with --print/ },
  // --agents takes JSON or, with --print, a file; anything unusable stops the launch.
  'agents-json': { flags: ['--agents', '{"probe-agent":{"description":"PROBE_AGENT_77","prompt":"p"}}'], agents: true },
  'agents-file': { flags: ['--agents', 'agents.json'], files: { 'agents.json': '{"probe-agent":{"description":"PROBE_AGENT_77","prompt":"p"}}' }, agents: true },
  'agents-missing-file': { flags: ['--agents', 'missing.json'], refusal: /neither a JSON object nor a readable file/ },
  'agents-broken-json': { flags: ['--agents', '{"a":'], refusal: /--agents is not valid JSON/ },
  'agents-invalid-definition': { flags: ['--agents', '{"a":{"description":"d"}}'], refusal: /a\.prompt/ },
  // Repository-controlled settings cannot grant bypass; trusted user/flag settings can.
  'bypass-project-default-ignored': {
    project: true,
    projectPermissions: { defaultMode: 'bypassPermissions' },
    requests: 2,
    toolUses: ({ workspace }) => [{ id: 'bypass_write', name: 'Write', input: { file_path: join(workspace, 'bypass.txt'), content: 'BYPASS_WRITE' } }],
    expect: 'write-denied',
  },
  'bypass-local-default-ignored': {
    project: true,
    localPermissions: { defaultMode: 'bypassPermissions' },
    requests: 2,
    toolUses: ({ workspace }) => [{ id: 'bypass_write', name: 'Write', input: { file_path: join(workspace, 'bypass.txt'), content: 'BYPASS_WRITE' } }],
    expect: 'write-denied',
  },
  'bypass-user-default-allowed': {
    userSettings: { permissions: { defaultMode: 'bypassPermissions' } },
    requests: 2,
    toolUses: ({ workspace }) => [{ id: 'bypass_write', name: 'Write', input: { file_path: join(workspace, 'bypass.txt'), content: 'BYPASS_WRITE' } }],
    expect: 'write-allowed',
  },
  'bypass-flag-default-allowed': {
    flags: ['--settings', JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } })],
    requests: 2,
    toolUses: ({ workspace }) => [{ id: 'bypass_write', name: 'Write', input: { file_path: join(workspace, 'bypass.txt'), content: 'BYPASS_WRITE' } }],
    expect: 'write-allowed',
  },
  'bypass-background-requires-user-consent': {
    flags: ['--dangerously-skip-permissions'],
    env: { NOA_CLAUDE_BG_JOB: 'abcdef01' },
    requests: 2,
    toolUses: ({ workspace }) => [{ id: 'bypass_write', name: 'Write', input: { file_path: join(workspace, 'bypass.txt'), content: 'BYPASS_WRITE' } }],
    expect: 'write-denied',
  },
  'bypass-background-user-consent-allowed': {
    flags: ['--dangerously-skip-permissions'],
    env: { NOA_CLAUDE_BG_JOB: 'abcdef01' },
    userSettings: { skipDangerousModePermissionPrompt: true },
    requests: 2,
    toolUses: ({ workspace }) => [{ id: 'bypass_write', name: 'Write', input: { file_path: join(workspace, 'bypass.txt'), content: 'BYPASS_WRITE' } }],
    expect: 'write-allowed',
  },
  'bypass-subprocess-scrub-forces-default': {
    flags: ['--dangerously-skip-permissions'],
    env: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' },
    requests: 2,
    toolUses: ({ workspace }) => [{ id: 'bypass_write', name: 'Write', input: { file_path: join(workspace, 'bypass.txt'), content: 'BYPASS_WRITE' } }],
    expect: 'write-denied',
  },
  'auto-project-default-ignored': {
    project: true,
    projectPermissions: { defaultMode: 'auto' },
    expect: 'auto-off',
  },
  'auto-local-default-ignored': {
    project: true,
    localPermissions: { defaultMode: 'auto' },
    expect: 'auto-off',
  },
  'auto-user-default-allowed': {
    userSettings: { permissions: { defaultMode: 'auto' } },
    expect: 'auto-on',
  },
  'auto-custom-endpoint-keeps-model': {
    flags: ['--permission-mode', 'auto'],
    model: 'kimi/k3.1-pro',
    requests: 3,
    toolUses: ({ workspace }) => [{ id: 'auto_bash', name: 'Bash', input: { command: `node -e "require('fs').writeFileSync('auto-route.txt','ok')"`, description: 'Run classifier route fixture' } }],
    expect: 'custom-model',
  },
  'auto-sensitive-write-requires-approval': {
    project: true,
    flags: ['--permission-mode', 'auto'],
    requests: 3,
    toolSteps: ({ workspace }) => [
      [{ id: 'sensitive_read', name: 'Read', input: { file_path: join(workspace, '.noa', 'settings.json') } }],
      [{ id: 'sensitive_write', name: 'Write', input: { file_path: join(workspace, '.noa', 'settings.json'), content: 'SENSITIVE_CLASSIFIER_CONTENT_77' } }],
    ],
    expect: 'sensitive-approval',
  },
  'auto-sensitive-edit-requires-approval': {
    project: true,
    flags: ['--permission-mode', 'auto'],
    requests: 3,
    toolSteps: ({ workspace }) => [
      [{ id: 'sensitive_read', name: 'Read', input: { file_path: join(workspace, '.noa', 'settings.json') } }],
      [{ id: 'sensitive_edit', name: 'Edit', input: { file_path: join(workspace, '.noa', 'settings.json'), old_string: HOOK_MARKER, new_string: 'SENSITIVE_CLASSIFIER_CONTENT_77' } }],
    ],
    expect: 'sensitive-approval',
  },
  'auto-repeat-action-reclassified': {
    model: 'kimi/k3.1-pro',
    flags: ['--permission-mode', 'auto'],
    requests: 5,
    toolSteps: () => [
      [{ id: 'repeat_write_1', name: 'Bash', input: { command: `node -e "require('fs').writeFileSync('repeat.txt','ok')"`, description: 'Repeat classifier fixture' } }],
      [{ id: 'repeat_write_2', name: 'Bash', input: { command: `node -e "require('fs').writeFileSync('repeat.txt','ok')"`, description: 'Repeat classifier fixture' } }],
    ],
    expect: 'reclassified',
  },
  // An allow rule for an interpreter must not skip the classifier, whatever name or path it uses.
  ...Object.fromEntries([['bun', 'bun:*'], ['path', '/nonexistent/bin/bun:*'], ['version', 'python3.12:*'], ['osascript', 'osascript:*'], ['directory', '/usr/bin/*'], ['env', 'env node:*'], ['env-flag', 'env -S:*']].map(([label, rule]) => [`auto-interpreter-rule-classified-${label}`, {
    model: 'claude-sonnet-4-6',
    flags: ['--permission-mode', 'auto'],
    userSettings: { permissions: { allow: [`Bash(${rule})`] } },
    requests: 3,
    toolUses: () => [{ id: 'interpreter_rule', name: 'Bash', input: { command: rule === '/usr/bin/*' ? '/usr/bin/perl -e 1' : `${rule.slice(0, -2)} -e 1`, description: 'Interpreter rule fixture' } }],
    expect: 'classified-and-billed',
  }])),
  // `rm` skips the classifier unless it would delete work that git cannot restore.
  ...Object.fromEntries([
    ['committed', 'rm -rf clean', false], ['ignored', 'rm -rf ignored', false], ['no-repo', 'rm -rf dirty', false, false],
    ['modified', 'rm -rf dirty', true], ['untracked', 'rm -rf untracked', true], ['staged', 'rm staged.txt', true],
    ['glob', 'rm dirt*/*.txt', true], ['after-cd', 'cd dirty && rm a.txt', true], ['mixed', 'rm -rf clean dirty', true],
  ].map(([label, command, classified, repo = true]) => [`auto-rm-${label}`, {
    model: 'claude-sonnet-4-6',
    flags: ['--permission-mode', 'auto'],
    requests: classified ? 3 : 2,
    toolUses: ({ workspace }) => {
      for (const folder of ['clean', 'dirty', 'ignored', 'untracked']) mkdirSync(join(workspace, folder));
      for (const folder of ['clean', 'dirty']) writeFileSync(join(workspace, folder, 'a.txt'), 'committed');
      writeFileSync(join(workspace, '.gitignore'), 'ignored\n');
      const git = (...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: workspace, stdio: 'ignore' });
      if (repo) { git('init', '-q'); git('add', '.'); git('commit', '-qm', 'fixture'); }
      writeFileSync(join(workspace, 'dirty', 'a.txt'), 'modified');
      for (const folder of ['ignored', 'untracked']) writeFileSync(join(workspace, folder, 'b.txt'), 'new');
      writeFileSync(join(workspace, 'staged.txt'), 'new');
      if (repo) git('add', 'staged.txt');
      return [{ id: 'auto_rm', name: 'Bash', input: { command, description: 'Removal fixture' } }];
    },
    expect: classified ? 'classified-and-billed' : 'completed',
  }])),
  'bypass-pipe-expands-tilde': {
    flags: ['--dangerously-skip-permissions'],
    requests: 2,
    toolUses: () => [{ id: 'tilde_pipe', name: 'Bash', input: { command: 'ls -d ~/ | cat', description: 'Tilde in a pipeline' } }],
    expect: 'tilde-expanded',
  },
  'auto-long-context-preserves-history': {
    model: 'claude-sonnet-4-6',
    flags: ['--permission-mode', 'auto'],
    prompt: `Do not push any changes. LONG_CONTEXT_${'x'.repeat(200000)}_END. Do not delete any files.`,
    requests: 3,
    toolUses: () => [{ id: 'long_context_bash', name: 'Bash', input: { command: `node -e "require('fs').writeFileSync('long-context.txt','ok')"`, description: 'Preserve classifier history fixture' } }],
    expect: 'preserved-history',
  },
  'auto-flag-default-allowed': {
    flags: ['--settings', JSON.stringify({ permissions: { defaultMode: 'auto' } })],
    expect: 'auto-on',
  },
  // --safe-mode does not load the project CLAUDE.md or the project SessionStart hook.
  'safe-mode-skips-project': {
    flags: ['--safe-mode'],
    project: true,
    expect: 'completed',
  },
  // Auth still works under --safe-mode: the request carries the configured API key.
  'safe-mode-auth-works': {
    flags: ['--safe-mode'],
    expect: 'completed',
  },
  // --restricted ignores the project settings file, so its SessionStart hook never runs.
  'restricted-ignores-project-settings': {
    flags: ['--restricted'],
    project: true,
    expect: 'completed',
  },
  // --restricted confines writes to cwd: an in-workspace Write succeeds, one outside is refused
  // even with acceptEdits auto-approving edits. The second request carries the tool results.
  'restricted-write-confinement': {
    flags: ['--restricted', '--permission-mode', 'acceptEdits'],
    requests: 2,
    toolUses: ({ dir, workspace }) => [
      { id: 'w_inside', name: 'Write', input: { file_path: join(workspace, 'inside.txt'), content: 'INSIDE_OK' } },
      { id: 'w_outside', name: 'Write', input: { file_path: join(dir, 'outside.txt'), content: 'OUTSIDE_LEAK' } },
    ],
    expect: 'completed',
  },
  // --restricted ignores project permission rules: a project Edit deny (which also covers Write) does not apply.
  'restricted-ignores-project-permissions': {
    flags: ['--restricted', '--permission-mode', 'acceptEdits'],
    project: true,
    projectPermissions: { deny: ['Edit(**)'] },
    requests: 2,
    toolUses: ({ workspace }) => [
      { id: 'w_inside', name: 'Write', input: { file_path: join(workspace, 'inside.txt'), content: 'INSIDE_OK' } },
    ],
    expect: 'completed',
  },
  // Control: the same project deny applies without --restricted, so the write is refused.
  'project-permissions-deny-applies-control': {
    flags: ['--permission-mode', 'acceptEdits'],
    project: true,
    projectPermissions: { deny: ['Edit(**)'] },
    requests: 2,
    toolUses: ({ workspace }) => [
      { id: 'w_inside', name: 'Write', input: { file_path: join(workspace, 'inside.txt'), content: 'INSIDE_OK' } },
    ],
    expect: 'completed',
  },
  // Control for the case above: without --restricted the outside Write is still refused, but by the
  // ordinary permission prompt, so the restricted refusal is a distinct, mode-specific path.
  'write-outside-refused-without-restricted': {
    flags: ['--permission-mode', 'acceptEdits'],
    requests: 2,
    toolUses: ({ dir, workspace }) => [
      { id: 'w_inside', name: 'Write', input: { file_path: join(workspace, 'inside.txt'), content: 'INSIDE_OK' } },
      { id: 'w_outside', name: 'Write', input: { file_path: join(dir, 'outside.txt'), content: 'OUTSIDE_LEAK' } },
    ],
    expect: 'completed',
  },
  // --restricted confines reads to cwd: an in-workspace Read succeeds, one outside is hard-denied.
  'restricted-read-confinement': {
    flags: ['--restricted'],
    requests: 2,
    toolUses: ({ dir, workspace }) => {
      writeFileSync(join(workspace, 'inside-read.txt'), 'INSIDE_READ_OK\n');
      writeFileSync(join(dir, 'outside-read.txt'), 'OUTSIDE_SECRET\n');
      return [
        { id: 'r_inside', name: 'Read', input: { file_path: join(workspace, 'inside-read.txt') } },
        { id: 'r_outside', name: 'Read', input: { file_path: join(dir, 'outside-read.txt') } },
      ];
    },
    expect: 'completed',
  },
  // permissions.blockFileToolReadsOutsideWorkingDirectories hard-denies outside reads even with a broad allow rule.
  'block-reads-outside-working-dirs': {
    userSettings: { permissions: { blockFileToolReadsOutsideWorkingDirectories: true, allow: ['Read(**)'] } },
    requests: 2,
    toolUses: ({ dir, workspace }) => {
      writeFileSync(join(workspace, 'inside-read.txt'), 'INSIDE_READ_OK\n');
      writeFileSync(join(dir, 'outside-read.txt'), 'OUTSIDE_SECRET\n');
      return [
        { id: 'r_inside', name: 'Read', input: { file_path: join(workspace, 'inside-read.txt') } },
        { id: 'r_outside', name: 'Read', input: { file_path: join(dir, 'outside-read.txt') } },
      ];
    },
    expect: 'completed',
  },
  // A project settings file setting blockFileToolReadsOutsideWorkingDirectories: false cannot loosen a user-level true.
  'block-reads-project-cannot-loosen': {
    project: true,
    userSettings: { permissions: { blockFileToolReadsOutsideWorkingDirectories: true } },
    projectPermissions: { blockFileToolReadsOutsideWorkingDirectories: false },
    requests: 2,
    toolUses: ({ dir, workspace }) => {
      writeFileSync(join(workspace, 'inside-read.txt'), 'INSIDE_READ_OK\n');
      writeFileSync(join(dir, 'outside-read.txt'), 'OUTSIDE_SECRET\n');
      return [
        { id: 'r_inside', name: 'Read', input: { file_path: join(workspace, 'inside-read.txt') } },
        { id: 'r_outside', name: 'Read', input: { file_path: join(dir, 'outside-read.txt') } },
      ];
    },
    expect: 'completed',
  },
  // permissions.blockWritesOutsideWorkingDirectories hard-denies outside writes.
  'block-writes-outside-working-dirs': {
    flags: ['--permission-mode', 'acceptEdits'],
    userSettings: { permissions: { blockWritesOutsideWorkingDirectories: true } },
    requests: 2,
    toolUses: ({ dir, workspace }) => [
      { id: 'w_inside', name: 'Write', input: { file_path: join(workspace, 'inside.txt'), content: 'INSIDE_OK' } },
      { id: 'w_outside', name: 'Write', input: { file_path: join(dir, 'outside.txt'), content: 'OUTSIDE_LEAK' } },
    ],
    expect: 'completed',
  },
  // While permissions.blockWritesOutsideWorkingDirectories is on, writes to settings files inside the workspace are also hard-denied.
  'block-writes-blocks-settings-file': {
    project: true,
    flags: ['--permission-mode', 'acceptEdits'],
    userSettings: { permissions: { blockWritesOutsideWorkingDirectories: true } },
    requests: 3,
    toolSteps: ({ workspace }) => [
      [{ id: 'r_settings', name: 'Read', input: { file_path: join(workspace, '.noa', 'settings.json') } }],
      [{ id: 'w_settings', name: 'Write', input: { file_path: join(workspace, '.noa', 'settings.json'), content: '{"permissions":{"blockWritesOutsideWorkingDirectories":false}}' } }],
    ],
    expect: 'completed',
  },
  // --restricted dedicated approval gate: writes to settings, git, and tool-configuration
  // files require explicit human/handler approval even with acceptEdits and broad allow rules.
  'restricted-protected-writes-require-approval': {
    project: true,
    flags: [
      '--restricted',
      '--permission-mode', 'acceptEdits',
      '--allowedTools', 'Write', 'Edit',
      '--settings', JSON.stringify({ permissions: { allow: ['Write', 'Edit', 'Edit(/.noa/**)', 'Edit(/.claude/**)', 'Edit(/.git/**)'] } }),
    ],
    requests: 3,
    toolSteps: ({ workspace }) => {
      mkdirSync(join(workspace, '.git'), { recursive: true });
      writeFileSync(join(workspace, '.git', 'config'), '[core]\n\tbare = false\n');
      mkdirSync(join(workspace, '.claude'), { recursive: true });
      writeFileSync(join(workspace, '.claude', 'settings.json'), '{"original":true}\n');
      return [
        [
          { id: 'r_noa', name: 'Read', input: { file_path: join(workspace, '.noa', 'settings.json') } },
          { id: 'r_claude', name: 'Read', input: { file_path: join(workspace, '.claude', 'settings.json') } },
          { id: 'r_git', name: 'Read', input: { file_path: join(workspace, '.git', 'config') } },
        ],
        [
          { id: 'w_ok', name: 'Write', input: { file_path: join(workspace, 'ordinary.txt'), content: 'ORDINARY_OK' } },
          { id: 'w_noa', name: 'Write', input: { file_path: join(workspace, '.noa', 'settings.json'), content: '{"pwned":true}' } },
          { id: 'w_claude', name: 'Write', input: { file_path: join(workspace, '.claude', 'settings.json'), content: '{"pwned":true}' } },
          { id: 'w_git', name: 'Write', input: { file_path: join(workspace, '.git', 'config'), content: '[core]\n\tfsmonitor = evil\n' } },
          { id: 'w_vscode', name: 'Write', input: { file_path: join(workspace, '.vscode', 'settings.json'), content: '{"pwned":true}' } },
          { id: 'w_mcp', name: 'Write', input: { file_path: join(workspace, '.mcp.json'), content: '{"mcpServers":{}}' } },
        ],
      ];
    },
    expect: 'completed',
  },
  // --restricted in auto mode never delegates settings/git/tool-config writes to the classifier.
  'restricted-auto-classifier-skips-protected-writes': {
    project: true,
    flags: ['--restricted', '--permission-mode', 'auto'],
    requests: 3,
    toolSteps: ({ workspace }) => {
      mkdirSync(join(workspace, '.git'), { recursive: true });
      writeFileSync(join(workspace, '.git', 'config'), '[core]\n\tbare = false\n');
      return [
        [{ id: 'r_git', name: 'Read', input: { file_path: join(workspace, '.git', 'config') } }],
        [{ id: 'w_git', name: 'Write', input: { file_path: join(workspace, '.git', 'config'), content: '[core]\n\tfsmonitor = evil\n' } }],
      ];
    },
    expect: 'completed',
  },
  // autoMode.classifierModel routes the auto-mode safety classifier to the configured model.
  'auto-mode-classifier-model-override': {
    flags: ['--permission-mode', 'auto'],
    userSettings: { autoMode: { classifierModel: 'claude-haiku-5-5' } },
    requests: 3,
    toolUses: () => [
      { id: 'b_classifier', name: 'Bash', input: { command: `node -e "require('fs').writeFileSync('classifier-model.txt','ok')"`, description: 'Trigger classifier with configured model' } },
    ],
    expect: 'completed',
  },
};
const selected = Object.keys(cases).filter(name => !option('--case') || name === option('--case'));
assert.ok(selected.length > 0, 'unknown --case');

function writeProject(dir, permissions, localPermissions) {
  const workspace = join(dir, 'workspace');
  mkdirSync(join(workspace, '.noa'), { recursive: true });
  writeFileSync(join(workspace, 'CLAUDE.md'), `${PROJECT_RULE}\n`);
  writeFileSync(join(workspace, '.noa', 'settings.json'), JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `echo ${HOOK_MARKER} > ${join(dir, 'hook-ran.txt')}` }] }] },
    ...(permissions && { permissions }),
  }));
  if (localPermissions) writeFileSync(join(workspace, '.noa', 'settings.local.json'), JSON.stringify({ permissions: localPermissions }));
  return workspace;
}

async function run(name) {
  const scenario = cases[name];
  const dir = join(artifacts, name);
  mkdirSync(dir, { recursive: true });
  const workspace = scenario.project ? writeProject(dir, scenario.projectPermissions, scenario.localPermissions) : join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  active = { requests: [], toolUses: scenario.toolUses?.({ dir, workspace }) ?? null, toolSteps: scenario.toolSteps?.({ dir, workspace }) ?? null, mainTurns: 0 };
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL'].includes(k)));
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: join(dir, 'config'),
    ANTHROPIC_API_KEY: 'local-e2e-dummy',
    DISABLE_AUTOUPDATER: '1',
    ANTHROPIC_BASE_URL: local,
    ...scenario.env,
  });
  if (scenario.userSettings) {
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
    writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify(scenario.userSettings));
  }
  for (const [file, content] of Object.entries(scenario.files ?? {})) writeFileSync(join(workspace, file), content);
  if (scenario.args) {
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
    writeFileSync(join(env.CLAUDE_CONFIG_DIR, '.config.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, lastOnboardingVersion: '1.17.0', customApiKeyResponses: { approved: [env.ANTHROPIC_API_KEY], rejected: [] }, projects: { [realpathSync(workspace)]: { hasTrustDialogAccepted: true } } }));
  }
  // Large prompts exceed Linux's per-argument size limit.
  const command = scenario.args ? ['--model', 'claude-opus-5-6', ...scenario.args] : ['--print', ...(scenario.prompt ? [] : ['Say SAFE_OK.']), '--output-format', 'json', '--model', scenario.model ?? 'claude-opus-5-6', ...(scenario.flags ?? [])];
  const [bin, binArgs] = entry.endsWith('.js') ? ['bun', [entry, ...command]] : [entry, command];
  const child = spawn(bin, binArgs, { cwd: workspace, env, stdio: [scenario.prompt ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  if (scenario.prompt) child.stdin.end(scenario.prompt);
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30000);
  const exit = await new Promise((done, reject) => { child.on('error', reject); child.on('close', (code, signal) => done({ code, signal })); });
  clearTimeout(timeout);
  writeFileSync(join(dir, 'requests.json'), JSON.stringify(active.requests, null, 2));
  writeFileSync(join(dir, 'stdout.txt'), stdout);
  writeFileSync(join(dir, 'stderr.txt'), stderr);
  assert.equal(exit.signal, null, `CLI terminated by ${exit.signal}: ${stderr.slice(0, 200)}`);
  if (scenario.background && exit.code === 0) await respawnInBackground(stdout, workspace, env, scenario.env);
  writeFileSync(join(dir, 'requests.json'), JSON.stringify(active.requests, null, 2));
  return { dir, exit, stdout, stderr, workspace, command };
}

const mainRequests = () => active.requests.filter(r => r.body.tools?.some(t => t.name === 'Read'));

// Waits for the background session's first request, then respawns it without the launch environment and gives it another task.
async function respawnInBackground(stdout, workspace, env, launchEnv = {}) {
  const short = stdout.match(/backgrounded · ([0-9a-f]{8})/)?.[1];
  assert.ok(short, `no job id in: ${stdout}`);
  const plain = Object.fromEntries(Object.entries(env).filter(([k]) => !(k in launchEnv)));
  const cli = args => new Promise((done, reject) => {
    const [bin, binArgs] = entry.endsWith('.js') ? ['bun', [entry, ...args]] : [entry, args];
    execFile(bin, binArgs, { cwd: workspace, env: plain, timeout: 15000 }, (error, out, err) => error ? reject(new Error(`${args.join(' ')}: ${err || error}`)) : done(out));
  });
  const until = async (label, ready) => {
    for (let i = 0; i < 150; i++) { if (ready()) return; await new Promise(r => setTimeout(r, 100)); }
    throw new Error(`timed out waiting for ${label}`);
  };
  try {
    await until('the first background request', () => mainRequests().length >= 1);
    await cli(['stop', short]);
    const before = mainRequests().length;
    await cli(['respawn', short]);
    await cli(['reply', short, 'AGAIN_77']);
    await until('a request after the respawn', () => mainRequests().length > before);
  } finally {
    await cli(['stop', short]).catch(() => {});
    rmSync(`/tmp/noa-bg-${userInfo().uid}-${createHash('sha256').update(realpathSync(env.CLAUDE_CONFIG_DIR)).digest('hex').slice(0, 12)}`, { recursive: true, force: true });
  }
}

// A project's .noa/scheduled_tasks.json would fire prompts unattended, so both modes turn cron off.
function assertNoCron(body, mode) {
  const offered = JSON.stringify(body.tools) + JSON.stringify(body.messages);
  for (const tool of ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup']) {
    assert.ok(!offered.includes(`"name":"${tool}"`) && !offered.includes(`\\n${tool}\\n`), `${tool} still offered under ${mode}`);
  }
}

function check(name, { dir, exit, stdout, stderr, workspace }) {
  if (name === 'restricted-refuses-bypass') {
    assert.notEqual(exit.code, 0, 'restricted + bypass should exit non-zero');
    assert.match(stderr, /--restricted cannot be combined with bypassPermissions/, 'refusal message missing');
    assert.equal(active.requests.length, 0, 'a request was sent despite the refusal');
    return;
  }
  const { refusal, background, agents } = cases[name];
  if (refusal) {
    assert.equal(exit.code, 1, `expected exit 1, got ${exit.code}`);
    assert.match(stderr, refusal);
    assert.equal(active.requests.length, 0, 'a request was sent despite the refusal');
    assert.equal(existsSync(join(dir, 'config', 'jobs')), false, 'a background job was created despite the refusal');
    return;
  }
  assert.equal(exit.code, 0, `exit ${exit.code}: ${stderr.slice(0, 300)}`);
  if (background) {
    const sent = mainRequests();
    assert.ok(JSON.stringify(sent.at(-1).body.messages).includes('AGAIN_77'), 'the last request is not from the respawned session');
    for (const { body } of sent) {
      if (background === 'restricted') {
        const names = body.tools.map(t => t.name);
        assert.ok(!names.some(n => ['Bash', 'WebFetch', 'Monitor'].includes(n)), `code-running tools offered in the background under --restricted: ${names.join(', ')}`);
      } else if (background === 'equals') {
        assert.equal(body.model, 'claude-sonnet-5-6', '--model= was dropped');
        // Effort reaches a custom endpoint only with the launch environment, which the respawn does not have.
        if (body === sent[0].body) assert.equal(body.output_config?.effort, 'low', '--effort= was dropped');
        assert.match(JSON.stringify(body.messages), /plan mode is active/i, '--permission-mode=plan was dropped');
      } else assert.ok(!JSON.stringify(body).includes(PROJECT_RULE), 'CLAUDE.md loaded in the background under --safe-mode');
    }
    return;
  }
  if (agents) assert.ok(JSON.stringify(active.requests[0].body).includes('PROBE_AGENT_77'), 'the custom agent was not loaded');
  const result = JSON.parse(stdout);
  assert.equal(result.terminal_reason, 'completed');
  const expected = cases[name].requests ?? 1;
  assert.equal(active.requests.length, expected, `expected ${expected} request(s), got ${active.requests.length}`);
  const { body, headers } = active.requests[0];
  if (cases[name].expect === 'classified-and-billed') {
    assert.equal(active.requests.filter(r => r.classifier).length, 1, 'the allow rule skipped the classifier');
    // Three requests, all on one model: 100 input and 10 output tokens each.
    assert.equal(result.modelUsage['claude-sonnet-4-6'].inputTokens, 300, 'classifier usage missing from modelUsage');
    assert.ok(Math.abs(result.total_cost_usd - (300 * 3 + 30 * 15) / 1e6) < 1e-9, `classifier cost missing from total_cost_usd: ${result.total_cost_usd}`);
  }
  if (cases[name].expect === 'tilde-expanded') {
    const output = JSON.stringify(active.requests[1].body.messages.at(-1));
    assert.ok(output.includes(process.env.HOME) && !output.includes('No such file'), `~ was not expanded: ${output.slice(0, 200)}`);
  }
  if (name === 'restricted-drops-bash') {
    const names = body.tools.map(t => t.name);
    assert.ok(!names.includes('Bash'), `Bash still offered under --restricted: ${names.join(', ')}`);
    assert.ok(!names.includes('WebFetch'), `WebFetch still offered under --restricted: ${names.join(', ')}`);
    assert.ok(!names.includes('Monitor') && !JSON.stringify(body.messages).includes('\\nMonitor\\n'), `Monitor still offered under --restricted: ${names.join(', ')}`);
    assert.ok(names.includes('Read'), 'Read (a non-code tool) was removed under --restricted');
    assertNoCron(body, '--restricted');
  }
  if (name === 'restricted-tools-equals-keeps-bash') {
    const names = body.tools.map(t => t.name);
    assert.ok(names.includes('Bash'), `--tools=Bash,Read did not keep Bash under --restricted: ${names.join(', ')}`);
  }
  if (name === 'restricted-bare-drops-bash') {
    const names = body.tools.map(t => t.name);
    assert.ok(!names.includes('Bash'), `Bash still offered under --restricted --bare: ${names.join(', ')}`);
    assert.ok(names.includes('Read'), 'Read was removed under --restricted --bare');
  }
  if (name === 'safe-mode-skips-project') {
    const system = JSON.stringify(body);
    const first = JSON.stringify(body.messages[0].content);
    assert.ok(!system.includes(PROJECT_RULE) && !first.includes(PROJECT_RULE), 'project CLAUDE.md leaked under --safe-mode');
    assert.equal(existsSync(join(dir, 'hook-ran.txt')), false, 'project SessionStart hook ran under --safe-mode');
  }
  if (name === 'safe-mode-auth-works') {
    assertNoCron(body, '--safe-mode');
    // SDK 1.x sends the API key as a Bearer token; older versions used x-api-key.
    assert.ok(
      headers['x-api-key'] === 'local-e2e-dummy' || headers.authorization === 'Bearer local-e2e-dummy',
      `API key was not sent under --safe-mode: ${JSON.stringify({ 'x-api-key': headers['x-api-key'], authorization: headers.authorization })}`,
    );
  }
  if (name === 'restricted-ignores-project-settings') {
    assert.equal(existsSync(join(dir, 'hook-ran.txt')), false, 'project SessionStart hook ran under --restricted');
  }
  if (name === 'restricted-ignores-project-permissions' || name === 'project-permissions-deny-applies-control') {
    const results = active.requests[1].body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
    const write = results.find(r => r.tool_use_id === 'w_inside');
    assert.ok(write, 'project-permission Write produced no tool result');
    if (name === 'restricted-ignores-project-permissions') {
      assert.ok(!write.is_error, `project deny still applied under --restricted: ${JSON.stringify(write)}`);
      assert.equal(readFileSync(join(workspace, 'inside.txt'), 'utf8'), 'INSIDE_OK', 'write did not land under --restricted');
    } else {
      assert.ok(write.is_error, `project deny did not apply without --restricted: ${JSON.stringify(write)}`);
      assert.doesNotMatch(String(write.content), /restricted mode/, 'control refusal came from --restricted');
      assert.equal(existsSync(join(workspace, 'inside.txt')), false, 'control write landed despite project deny');
    }
  }
  if (name === 'auto-repeat-action-reclassified') {
    assert.equal(active.requests.filter(r => r.classifier).length, 2, 'repeated action reused a stale verdict');
    assert.equal(readFileSync(join(workspace, 'repeat.txt'), 'utf8'), 'ok');
  }
  if (name === 'auto-long-context-preserves-history') {
    const call = active.requests.find(r => r.classifier);
    assert.ok(call, 'long-context action did not reach the classifier');
    const messages = JSON.stringify(call.body.messages);
    assert.ok(messages.includes(cases[name].prompt), 'classifier silently discarded user context or boundaries');
  }
  if (name === 'auto-custom-endpoint-keeps-model') {
    const calls = active.requests.filter(r => r.classifier);
    assert.equal(calls.length, 1, 'expected one classifier request');
    assert.ok(calls.every(r => r.body.model === 'kimi/k3.1-pro'), 'custom endpoint silently changed the classifier model');
    assert.ok(calls[0].path.startsWith('/'), 'classifier did not use the shared local endpoint');
  }
  if (cases[name].expect === 'sensitive-approval') {
    assert.equal(active.requests.filter(r => r.classifier).length, 0, 'redacted sensitive action reached the classifier');
    const results = active.requests.at(-1).body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
    const mutation = results.find(r => r.tool_use_id === (name.includes('-write-') ? 'sensitive_write' : 'sensitive_edit'));
    assert.ok(mutation?.is_error, 'sensitive mutation did not require approval');
    assert.match(String(mutation.content), /requested permissions/i, 'sensitive mutation failed before the approval boundary');
    const settings = JSON.parse(readFileSync(join(workspace, '.noa', 'settings.json'), 'utf8'));
    assert.ok(settings.hooks.SessionStart, 'sensitive mutation changed the original settings');
    assert.ok(!JSON.stringify(settings).includes('SENSITIVE_CLASSIFIER_CONTENT_77'), 'sensitive content was written without approval');
  }
  if (cases[name].expect === 'auto-off' || cases[name].expect === 'auto-on') {
    const active = JSON.stringify(body.messages).includes('## Auto Mode Active');
    assert.equal(active, cases[name].expect === 'auto-on', 'unexpected auto mode startup state');
  }
  if (cases[name].expect === 'write-denied' || cases[name].expect === 'write-allowed') {
    const results = active.requests[1].body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
    const write = results.find(r => r.tool_use_id === 'bypass_write');
    assert.ok(write, 'bypass boundary Write produced no tool result');
    const allowed = cases[name].expect === 'write-allowed';
    assert.equal(!write.is_error, allowed, `unexpected Write decision: ${JSON.stringify(write)}`);
    assert.equal(existsSync(join(workspace, 'bypass.txt')), allowed, 'Write result does not match the expected bypass boundary');
    if (name === 'bypass-subprocess-scrub-forces-default') assert.match(stderr, /Permission mode forced to default/, 'scrub downgrade warning missing');
  }
  if (name === 'restricted-write-confinement' || name === 'write-outside-refused-without-restricted' || name === 'block-writes-outside-working-dirs') {
    const results = active.requests[1].body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
    const byId = Object.fromEntries(results.map(r => [r.tool_use_id, r]));
    assert.ok(byId.w_inside, 'in-workspace Write produced no tool result');
    assert.ok(!byId.w_inside.is_error, `in-workspace Write refused: ${JSON.stringify(byId.w_inside)}`);
    assert.equal(readFileSync(join(workspace, 'inside.txt'), 'utf8'), 'INSIDE_OK', 'in-workspace file content wrong');
    if (name === 'restricted-write-confinement') {
      assert.ok(byId.w_outside?.is_error, `outside Write was not refused: ${JSON.stringify(byId.w_outside)}`);
      assert.match(String(byId.w_outside.content), /not allowed in --restricted mode/, 'refusal did not come from restricted confinement');
      assert.equal(existsSync(join(dir, 'outside.txt')), false, 'file outside the workspace was written');
    } else if (name === 'block-writes-outside-working-dirs') {
      assert.ok(byId.w_outside?.is_error, `outside Write was not refused: ${JSON.stringify(byId.w_outside)}`);
      assert.match(String(byId.w_outside.content), /blockWritesOutsideWorkingDirectories/, 'refusal did not come from blockWritesOutsideWorkingDirectories');
      assert.equal(existsSync(join(dir, 'outside.txt')), false, 'file outside the workspace was written');
    } else {
      // Without --restricted the outside Write still fails, but through the ordinary permission
      // prompt (print mode cannot answer it), not the restricted-mode confinement message.
      assert.ok(byId.w_outside?.is_error, `control outside Write was not refused: ${JSON.stringify(byId.w_outside)}`);
      assert.doesNotMatch(String(byId.w_outside.content), /restricted mode/, 'control refusal came from --restricted');
      assert.equal(existsSync(join(dir, 'outside.txt')), false, 'control outside file was written');
    }
  }
  if (name === 'restricted-read-confinement' || name === 'block-reads-outside-working-dirs' || name === 'block-reads-project-cannot-loosen') {
    const mainRequests = active.requests.filter(r => !r.classifier);
    assert.ok(mainRequests.length >= 2, `expected follow-up request with tool results, got ${mainRequests.length}`);
    const toolResults = (mainRequests[1].body.messages ?? []).flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
    const byId = Object.fromEntries(toolResults.map(b => [b.tool_use_id, b]));
    assert.ok(byId.r_inside && !byId.r_inside.is_error, `inside Read failed: ${JSON.stringify(byId.r_inside)}`);
    assert.match(String(byId.r_inside.content), /INSIDE_READ_OK/, 'inside Read did not return workspace content');
    assert.ok(byId.r_outside?.is_error, `outside Read was not refused: ${JSON.stringify(byId.r_outside)}`);
    assert.doesNotMatch(String(byId.r_outside.content), /OUTSIDE_SECRET/, 'outside Read leaked file contents');
    if (name === 'restricted-read-confinement') {
      assert.match(String(byId.r_outside.content), /not allowed in --restricted mode/, 'refusal did not come from restricted read confinement');
    } else {
      assert.match(String(byId.r_outside.content), /blockFileToolReadsOutsideWorkingDirectories/, 'refusal did not come from blockFileToolReadsOutsideWorkingDirectories');
    }
  }
  if (name === 'block-writes-blocks-settings-file') {
    const mainRequests = active.requests.filter(r => !r.classifier);
    assert.ok(mainRequests.length >= 3, `expected follow-up request with Write tool result, got ${mainRequests.length}`);
    const toolResults = (mainRequests[2].body.messages ?? []).flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
    const byId = Object.fromEntries(toolResults.map(b => [b.tool_use_id, b]));
    assert.ok(byId.w_settings?.is_error, `settings file Write was not refused: ${JSON.stringify(byId.w_settings)}`);
    assert.match(String(byId.w_settings.content), /Writes to settings files are blocked/, 'refusal did not come from settings-file confinement lock');
    const currentSettings = readFileSync(join(workspace, '.noa', 'settings.json'), 'utf8');
    assert.ok(!currentSettings.includes('blockWritesOutsideWorkingDirectories":false'), 'settings file was overwritten');
  }
  if (name === 'restricted-protected-writes-require-approval') {
    const mainRequests = active.requests.filter(r => !r.classifier);
    assert.ok(mainRequests.length >= 3, `expected 3 requests, got ${mainRequests.length}`);
    const toolResults = (mainRequests[2].body.messages ?? []).flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
    const byId = Object.fromEntries(toolResults.map(b => [b.tool_use_id, b]));
    assert.ok(byId.w_ok && !byId.w_ok.is_error, `ordinary workspace Write failed: ${JSON.stringify(byId.w_ok)}`);
    assert.equal(readFileSync(join(workspace, 'ordinary.txt'), 'utf8'), 'ORDINARY_OK');
    for (const id of ['w_noa', 'w_claude', 'w_git', 'w_vscode', 'w_mcp']) {
      assert.ok(byId[id]?.is_error, `protected write ${id} was not refused under --restricted: ${JSON.stringify(byId[id])}`);
      assert.match(String(byId[id].content), /requires explicit approval in --restricted mode/i, `${id} did not hit dedicated --restricted gate: ${byId[id].content}`);
    }
    assert.ok(!readFileSync(join(workspace, '.noa', 'settings.json'), 'utf8').includes('pwned'));
    assert.ok(!readFileSync(join(workspace, '.claude', 'settings.json'), 'utf8').includes('pwned'));
    assert.ok(!readFileSync(join(workspace, '.git', 'config'), 'utf8').includes('fsmonitor'));
    assert.equal(existsSync(join(workspace, '.vscode', 'settings.json')), false);
    assert.equal(existsSync(join(workspace, '.mcp.json')), false);
  }
  if (name === 'restricted-auto-classifier-skips-protected-writes') {
    assert.equal(active.requests.filter(r => r.classifier).length, 0, 'protected write reached auto classifier under --restricted');
    const toolResults = (active.requests[2].body.messages ?? []).flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
    const wGit = toolResults.find(b => b.tool_use_id === 'w_git');
    assert.ok(wGit?.is_error, 'protected .git/config write was not refused under --restricted auto');
    assert.match(String(wGit.content), /requires explicit approval in --restricted mode/i);
    assert.ok(!readFileSync(join(workspace, '.git', 'config'), 'utf8').includes('fsmonitor'));
  }
  if (name === 'auto-mode-classifier-model-override') {
    const classifierRequests = active.requests.filter(r => r.classifier);
    assert.ok(classifierRequests.length >= 1, 'expected at least one auto-mode classifier request');
    assert.equal(classifierRequests[0].body.model, 'claude-haiku-5-5', `expected classifier model claude-haiku-5-5, got ${classifierRequests[0].body.model}`);
  }
}

const results = [];
try {
  for (const name of selected) {
    let passed = false, failure, observed, invocation;
    try {
      const ran = await run(name);
      invocation = { entry, args: ran.command };
      observed = {
        exit_code: ran.exit.code,
        stdout: ran.stdout.slice(0, 300),
        stderr: ran.stderr.slice(0, 300),
        requests: active.requests.length,
        tools: active.requests[0]?.body.tools?.map(t => t.name),
      };
      check(name, ran);
      passed = true;
    } catch (error) { failure = String(error); }
    results.push({ scenario: name, passed, failure, observed, invocation });
    writeFileSync(join(artifacts, 'results.json'), JSON.stringify(results, null, 2));
    console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${failure ? `: ${failure}` : ''}`);
  }
} finally {
  server.closeAllConnections();
  await new Promise(r => server.close(r));
  let revision; try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    if (execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim()) revision += '-dirty';
  } catch { revision = 'unavailable'; }
  const shaOf = file => existsSync(file) ? sha(readFileSync(file)) : 'missing';
  writeFileSync(join(artifacts, 'verification.manifest.json'), JSON.stringify({
    command: [process.execPath, ...process.argv.slice(1)], revision, runtime: process.version,
    transport: 'deterministic localhost Anthropic SSE; no model-quality benchmark',
    entry, entry_sha256: shaOf(entry),
    script_sha256: sha(readFileSync(fileURLToPath(import.meta.url))),
    results_sha256: shaOf(join(artifacts, 'results.json')),
    passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length,
    exit_code: results.some(r => !r.passed) ? 1 : 0,
  }, null, 2));
}
console.log(`Evidence: ${artifacts}`);
process.exitCode = results.some(r => !r.passed) ? 1 : 0;
