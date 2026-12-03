// Compiled CLI trust/memory/UI boundaries and source API-key verification.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, realpathSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifacts = resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-startup-e2e-')));
mkdirSync(artifacts, { recursive: true });
const definitions = [
  { name: 'verify-key-latch', verifyKey: true },
  { name: 'latch-usage', latchUsage: true, trust: true },
  { name: 'bypass-mode-prompt', tmuxMode: true, trust: true },
  // Shift+Tab into bypass without recorded consent opens the warning first; the mode only changes on accept.
  { name: 'bypass-cycle-consent', bypassCycle: true, trust: true },
  { name: 'effort-sent-state', effortState: true, trust: true },
  { name: 'project-untrusted', trust: false, run: false },
  { name: 'project-untrusted-bidi', trust: false, run: false, projectName: 'project\u202eevil' },
  { name: 'project-trusted', trust: true, run: true },
  { name: 'parent-trust-only', trust: false, parentTrust: true, run: false },
  { name: 'declaring-folder-untrusted', trust: true, inherited: true, parentTrust: false, run: false },
  { name: 'declaring-folder-trusted', trust: false, inherited: true, parentTrust: true, run: true },
  { name: 'local-untrusted', trust: false, scope: 'local', run: false },
  { name: 'local-trusted', trust: true, scope: 'local', run: true },
  { name: 'user-helper', trust: false, scope: 'user', run: true },
  // Real TUI via tmux: /cd into an untrusted repository, confirm, and the trust lands on that repository.
  { name: 'cd-trust', cd: true, trust: true },
  { name: 'worktree-exit-switched-head', worktreeExit: 'switched-head', trust: true },
  { name: 'worktree-exit-late-work', worktreeExit: 'late-work', trust: true },
  { name: 'worktree-exit-replaced-file', worktreeExit: 'replaced-file', trust: true },
  { name: 'worktree-exit-rewritten-file', worktreeExit: 'rewritten-file', trust: true },
  { name: 'worktree-exit-clean', worktreeExit: 'clean', trust: true },
  { name: 'worktree-exit-clean-remove', worktreeExit: 'clean-remove', trust: true },
  { name: 'worktree-exit-ignored', worktreeExit: 'ignored', trust: true },
  { name: 'memory-ascii', memory: 'MEMORY_SENTINEL_', expected: 1 },
  { name: 'memory-cjk', memory: '汉'.repeat(20000), expected: 8333, marker: '汉', warning: 'everything after the first 8333 characters of line 1 was cut off' },
  { name: 'memory-emoji', memory: '🦊'.repeat(8000), expected: 6250, marker: '🦊', warning: 'everything after the first 6250 characters of line 1 was cut off' },
  // 200 kept rows plus the first dropped row, named in the warning.
  { name: 'memory-lines', memory: Array.from({ length: 201 }, (_, i) => `MEMORY_ROW_${i}`).join('\n'), expected: 201, marker: 'MEMORY_ROW_', warning: '1 of 201 lines were cut off, starting at line 201 ("MEMORY_ROW_200")' },
].filter(c => !option('--case') || c.name === option('--case'));
assert.ok(definitions.length, 'unknown case');
const secrets = { GITHUB_TOKEN: 'ghp_FixtureToken1234567890abcdef', NPM_TOKEN: 'npm-fixture-secret', DATABASE_URL: 'postgres://app:hunter2@db.invalid/app', PIP_INDEX_URL: 'https://ghp_FixtureToken1234567890abcdef@pypi.invalid/simple', npm_config_proxy: 'http://proxyuser:proxypass@proxy.invalid:8080', NOA_FIXTURE_PLAIN: 'visible', NOA_FIXTURE_FLAG_TOKEN: '1', JAVA_TOOL_OPTIONS: '-Dhttp.proxyPassword=hunter2pass', NOTIFY_URL: 'https://hooks.slack.com/services/T0FIXTURE/B0FIXTURE/abcdefghijklmnop', DEPLOY_PEM: '-----BEGIN OPENSSH PRIVATE KEY-----' };
const results = [];
try {
  for (const c of definitions) {
    const dir = join(artifacts, c.name), home = join(dir, 'home'), config = join(home, 'config'), parent = join(dir, 'parent'), project = join(parent, c.projectName ?? 'project');
    for (const p of [config, parent, project]) mkdirSync(p, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: parent });
    execFileSync('git', ['init', '-q'], { cwd: project });
    const markerFile = join(dir, 'helper-ran');
    const helper = join(dir, 'helper.sh');
    writeFileSync(helper, `#!/bin/sh\nprintf '%s\\n' "$(pwd -P)" "\${ANTHROPIC_API_KEY:-unset}" "\${GITHUB_TOKEN:-unset}" "\${NPM_TOKEN:-unset}" "\${DATABASE_URL:-unset}" "\${PIP_INDEX_URL:-unset}" "\${npm_config_proxy:-unset}" "\${NOA_FIXTURE_PLAIN:-unset}" "\${CLAUDE_CODE_MCP_SERVER_URL:-unset}" "\${JAVA_TOOL_OPTIONS:-unset}" "\${NOTIFY_URL:-unset}" "\${DEPLOY_PEM:-unset}" > '${markerFile}'\nprintf '{"x-probe":"executed"}'\n`, { mode: 0o700 });
    const requests = [];
    let releaseEffortResponse;
    let notifyEffortResponseStarted;
    const effortResponseStarted = c.effortState ? new Promise(r => { notifyEffortResponseStarted = r; }) : null;
    const server = createServer(async (req, res) => {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw || '{}');
      requests.push({ url: req.url, method: req.method, rpc: body.method, probe: req.headers['x-probe'], staticHeader: req.headers['x-static'], body });
      if (req.url.startsWith('/mcp')) {
        if (!('id' in body)) { res.writeHead(202); res.end(); return; }
        const result = body.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } : body.method === 'tools/list' ? { tools: [] } : {};
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result })); return;
      }
      if (req.url.includes('/messages') && !req.url.includes('count_tokens')) {
        if ((c.verifyKey || c.latchUsage) && body.metadata) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'metadata: Extra inputs are not permitted' } })); return;
        }
        const message = { id: 'msg_fixture', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'BOUNDARY_OK' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
        if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(message)); return; }
        const events = [
          { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } },
          ...(c.effortState ? [
            { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Effort fixture reasoning.' } },
            { type: 'content_block_stop', index: 0 },
          ] : []),
          { type: 'content_block_start', index: c.effortState ? 1 : 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: c.effortState ? 1 : 0, delta: { type: 'text_delta', text: 'BOUNDARY_OK' } },
          { type: 'content_block_stop', index: c.effortState ? 1 : 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
          { type: 'message_stop' },
        ];
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (c.effortState && body.model === 'claude-opus-5') {
          const first = events.slice(0, 4), rest = events.slice(4);
          res.write(first.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
          notifyEffortResponseStarted();
          await new Promise(r => { releaseEffortResponse = r; });
          res.end(rest.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
          return;
        }
        res.end(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')); return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":1}');
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    let observation;
    try {
      const url = `http://127.0.0.1:${server.address().port}`;
      const projects = { [realpathSync(project)]: { hasTrustDialogAccepted: c.trust ?? false }, [realpathSync(parent)]: { hasTrustDialogAccepted: c.parentTrust ?? false } };
      const globalConfig = { hasCompletedOnboarding: true, projects, customApiKeyResponses: { approved: ['local-dummy'], rejected: [] }, ...(c.tmuxMode ? { bypassPermissionsModeAccepted: true } : {}) };
      const settings = { enableAllProjectMcpServers: true, ...(c.tmuxMode ? { skipDangerousModePermissionPrompt: true } : {}) };
      if (c.worktreeExit) settings.worktree = { baseRef: 'head' };
      if (c.memory !== undefined) {
        const memory = join(dir, 'memory'); mkdirSync(memory); writeFileSync(join(memory, 'MEMORY.md'), c.memory);
        settings.autoMemoryEnabled = true; settings.autoMemoryDirectory = memory;
      } else {
        const serverConfig = { type: 'http', url: url + '/mcp?k=' + secrets.GITHUB_TOKEN, headers: { 'x-static': 'static' }, headersHelper: helper };
        if (c.scope === 'local') projects[realpathSync(project)].mcpServers = { fixture: serverConfig };
        else if (c.scope === 'user') globalConfig.mcpServers = { fixture: serverConfig };
        else {
          const declared = c.inherited ? parent : project; mkdirSync(join(declared, '.noa'));
          writeFileSync(join(declared, '.noa', 'mcp.json'), JSON.stringify({ mcpServers: { fixture: serverConfig } }));
        }
      }
      writeFileSync(join(config, '.config.json'), JSON.stringify(globalConfig));
      writeFileSync(join(config, 'settings.json'), JSON.stringify(settings));
      const env = { ...secrets, PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: 'local-dummy', ANTHROPIC_BASE_URL: url, DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0' };
      if (c.effortState) env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT = '1';
      if (c.latchUsage) env.CLAUDE_CODE_MAX_RETRIES = '2'
      // Third-party endpoints only receive metadata the user opts into.
      if (c.verifyKey || c.latchUsage) env.CLAUDE_CODE_EXTRA_METADATA = '{"team":"fixture"}';
      if (c.tmuxMode) Object.assign(env, { NOA_CLAUDE_BASH_FIRST: '1', NOA_CLAUDE_BASH_FIRST_VARIANT: 'relaxed' });
      if (c.verifyKey) {
        const probe = join(dir, 'verify-key.ts');
        writeFileSync(probe, `globalThis.MACRO={VERSION:'test',DISPLAY_VERSION:'test'};
          const {enableConfigs}=await import(${JSON.stringify(join(repo, 'src/utils/config.ts'))}); enableConfigs();
          const {verifyApiKey}=await import(${JSON.stringify(join(repo, 'src/services/api/claude.ts'))});
          console.log(JSON.stringify([await verifyApiKey('local-dummy',false),await verifyApiKey('local-dummy',false)]));
          process.exit(0);`);
        const child = spawn('bun', [probe], { cwd: project, env: { ...env, NODE_ENV: 'development', CLAUDE_CODE_MAX_RETRIES: '2' }, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = ''; child.stdout.on('data', d => stdout += d); child.stderr.on('data', d => stderr += d);
        const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
        const exit = await new Promise(r => child.on('close', r)); clearTimeout(timer);
        writeFileSync(join(dir, 'observed.json'), JSON.stringify({ exit, stdout, stderr, requests }, null, 2));
        assert.equal(exit, 0, stderr); assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1)), [true, true]);
        assert.equal(requests.length, 3); assert.ok(requests[0].body.metadata);
        assert.ok(requests.slice(1).every(r => !('metadata' in r.body)), 'verification resent rejected metadata');
        results.push({ name: c.name, passed: true }); console.log('PASS ' + c.name); continue;
      }
      if (c.worktreeExit) {
        execFileSync('git', ['config', 'user.email', 'fixture@example.invalid'], { cwd: project });
        execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: project });
        if (c.worktreeExit === 'ignored' || c.worktreeExit === 'clean') {
          writeFileSync(join(project, '.gitignore'), 'ignored.txt\n');
          execFileSync('git', ['add', '.gitignore'], { cwd: project });
        }
        execFileSync('git', ['commit', '--allow-empty', '-qm', 'base'], { cwd: project });
      }
      if (c.cd || c.latchUsage || c.worktreeExit || c.tmuxMode || c.effortState || c.bypassCycle) {
        const target = join(dir, 'target'); mkdirSync(target); execFileSync('git', ['init', '-q'], { cwd: target });
        const socket = 'noa-startup-' + process.pid, tmux = (...a) => execFileSync('tmux', ['-L', socket, ...a], { encoding: 'utf8' });
        const sh = v => "'" + v.replaceAll("'", "'\\''") + "'";
        const screen = () => tmux('capture-pane', '-p', '-t', 'cd');
        const scrollback = () => tmux('capture-pane', '-p', '-S', '-', '-t', 'cd');
        const until = async (what, fn) => { for (let i = 0; i < 150; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 100)); } throw new Error(`timed out waiting for ${what}:\n${screen()}`); };
        const readConfig = () => JSON.parse(readFileSync(join(config, '.config.json'), 'utf8'));
        // env -i: the tmux server inherits the caller's environment, and a caller
        // running inside Noa (CLAUDE_CODE_PRODUCT_DIR) would point the TUI at the real config.
        tmux('new-session', '-d', '-s', 'cd', '-x', '120', '-y', '40', ['cd', sh(project), '&&', 'env', '-i', 'TERM=xterm-256color', ...Object.entries(env).map(([k, v]) => sh(k + '=' + v)), sh(entry), '--model', c.worktreeExit ? 'claude-haiku-5-5' : c.effortState ? 'claude-opus-5' : 'claude-opus-5-5', ...(c.effortState ? ['--effort', 'high'] : []), ...(c.tmuxMode ? ['--dangerously-skip-permissions'] : []), ...(c.worktreeExit ? ['--worktree', 'fixture'] : [])].join(' ') + (c.worktreeExit ? '; printf "\\nCLI_EXIT=%s\\n" "$?"; read -r fixture_end' : ''));
        try {
          await until('prompt', () => /shift\+tab to cycle/.test(screen()));
          if (c.effortState) {
            tmux('send-keys', '-t', 'cd', '-l', 'Run the effort fixture.');
            await until('effort fixture input', () => screen().includes('Run the effort fixture.'));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await effortResponseStarted;
            await until('effort spinner', () => /thinking with (high|medium) effort/.test(screen()));
            const before = screen();
            tmux('send-keys', '-t', 'cd', '-l', '/effort low');
            await until('effort command input', () => screen().includes('/effort low'));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await until('effort selection acknowledgement', () => screen().includes('Set effort level to low'));
            const after = screen();
            releaseEffortResponse();
            await until('effort fixture answer', () => screen().includes('BOUNDARY_OK'));
            const readAssistant = () => {
              const jsonlFiles = (function files(dir) { return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.jsonl') ? [join(dir, e.name)] : []) : []; })(join(config, 'projects'));
              return jsonlFiles.flatMap(file => readFileSync(file, 'utf8').split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } })).find(row => row.type === 'assistant' && row.message?.model === 'claude-opus-5' && JSON.stringify(row.message?.content).includes('BOUNDARY_OK'));
            };
            let assistant;
            await until('effort transcript flush', () => { assistant = readAssistant(); return assistant !== undefined; });
            const request = requests.find(r => r.url.includes('/messages') && !r.url.includes('count_tokens') && r.body?.model === 'claude-opus-5');
            observation = { name: c.name, screen: after, before, after, assistant, requestEffort: request?.body?.output_config?.effort, projects: readConfig().projects, requests };
            assert.equal(request?.body?.output_config?.effort, 'high', 'fixture request did not use high effort');
            assert.ok(after.includes('thinking with high effort'), 'current request spinner stopped showing its sent effort');
            assert.ok(!after.includes('thinking with low effort'), 'current request spinner prematurely showed the next effort');
            assert.equal(assistant?.effort, 'high', 'transcript did not preserve the request effort');
          } else if (c.tmuxMode) {
            tmux('send-keys', '-t', 'cd', '-l', 'Run the compatibility fixture.');
            await until('fixture input', () => screen().includes('Run the compatibility fixture.'));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await until('mode prompt fixture answer', () => screen().includes('BOUNDARY_OK'));
            tmux('send-keys', '-t', 'cd', 'BTab');
            await until('manual mode', () => screen().includes('manual mode on'));
            tmux('send-keys', '-t', 'cd', '-l', 'Run the post-exit fixture.');
            await until('post-exit input', () => screen().includes('Run the post-exit fixture.'));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await until('post-exit request', () => requests.some(r => JSON.stringify(r.body?.messages ?? []).includes('Run the post-exit fixture.')));
          } else if (c.bypassCycle) {
            const footer = () => screen().match(/(manual mode|plan mode|accept edits|auto mode|bypass permissions) on/)?.[1];
            const warning = 'WARNING: Noa Claude running in Bypass Permissions mode';
            // Cycle until the consent dialog opens; the footer must never show bypass before accepting.
            const cycleToConsent = async () => {
              for (let i = 0; i < 6 && !screen().includes(warning); i++) {
                const before = footer();
                tmux('send-keys', '-t', 'cd', 'BTab');
                await until('mode change or consent dialog', () => screen().includes(warning) || footer() !== before);
                assert.notEqual(footer(), 'bypass permissions', 'entered bypass before consent');
              }
              await until('bypass consent dialog', () => screen().includes(warning));
            };
            await cycleToConsent();
            const modeUnderDialog = footer();
            assert.notEqual(modeUnderDialog, 'bypass permissions');
            await until('decline option', () => screen().includes('No, use default mode'));
            tmux('send-keys', '-t', 'cd', 'Escape');
            await until('declined to manual mode', () => !screen().includes(warning) && footer() === 'manual mode');
            assert.equal(JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8')).skipDangerousModePermissionPrompt, undefined);
            await cycleToConsent();
            tmux('send-keys', '-t', 'cd', 'Down');
            await until('accept selected', () => /❯\s*(\d+\.\s*)?Yes, I accept/.test(screen()));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await until('bypass mode after accept', () => !screen().includes(warning) && footer() === 'bypass permissions');
            assert.equal(JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8')).skipDangerousModePermissionPrompt, true);
            // Consent is recorded: the next round enters bypass without the dialog.
            tmux('send-keys', '-t', 'cd', 'BTab');
            await until('left bypass', () => footer() === 'manual mode');
            for (let i = 0; i < 6 && footer() !== 'bypass permissions'; i++) {
              const before = footer();
              tmux('send-keys', '-t', 'cd', 'BTab');
              await until('mode change', () => footer() !== before);
              assert.ok(!screen().includes(warning), 'consent dialog shown again after acceptance');
            }
            assert.equal(footer(), 'bypass permissions');
            observation = { name: c.name, screen: screen(), projects: readConfig().projects, requests, modeUnderDialog };
          } else if (c.worktreeExit) {
            const listing = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: project, encoding: 'utf8' });
            const wt = [...listing.matchAll(/^worktree (.+)$/gm)].map(m => m[1]).find(p => p !== realpathSync(project));
            assert.ok(wt, listing);
            const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim();
            const branch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim();
            if (c.worktreeExit === 'switched-head') {
              execFileSync('git', ['commit', '--allow-empty', '-qm', 'preserve'], { cwd: wt });
              execFileSync('git', ['checkout', '--detach', base], { cwd: wt, stdio: 'pipe' });
            } else if (c.worktreeExit === 'late-work' || c.worktreeExit === 'replaced-file' || c.worktreeExit === 'rewritten-file') {
              writeFileSync(join(wt, 'before.txt'), 'shown in the prompt');
            } else if (c.worktreeExit === 'ignored') {
              writeFileSync(join(wt, 'ignored.txt'), 'ignored but valuable');
            }
            let saved = execFileSync('git', ['rev-parse', branch], { cwd: wt, encoding: 'utf8' }).trim();
            tmux('send-keys', '-t', 'cd', '-l', '/exit');
            await until('exit input', () => /❯\s*\/exit/.test(screen()));
            tmux('send-keys', '-t', 'cd', 'Enter');
            if (['switched-head', 'ignored', 'clean'].includes(c.worktreeExit)) {
              const warning = c.worktreeExit === 'switched-head' ? 'Could not verify' : c.worktreeExit === 'ignored' ? '1 uncommitted file' : 'Exiting worktree session';
              await until('worktree preservation prompt', () => screen().includes(warning) && screen().includes('Keep worktree'));
              if (c.worktreeExit === 'clean') writeFileSync(join(wt, 'ignored.txt'), 'arrived after the clean check');
              tmux('send-keys', '-t', 'cd', 'Enter');
            } else if (c.worktreeExit === 'clean-remove') {
              await until('clean worktree confirmation', () => screen().includes('Exiting worktree session') && screen().includes('including ignored files'));
              tmux('send-keys', '-t', 'cd', 'Down');
              await until('remove selected', () => /❯\s*(\d+\.\s*)?Remove worktree/.test(screen()));
              tmux('send-keys', '-t', 'cd', 'Enter');
            } else if (c.worktreeExit === 'late-work' || c.worktreeExit === 'replaced-file' || c.worktreeExit === 'rewritten-file') {
              await until('worktree removal prompt', () => screen().includes('1 uncommitted file') && screen().includes('Remove worktree'));
              if (c.worktreeExit === 'rewritten-file') {
                writeFileSync(join(wt, 'before.txt'), 'not shown in the prompt');
              } else if (c.worktreeExit === 'replaced-file') {
                unlinkSync(join(wt, 'before.txt'));
              } else {
                execFileSync('git', ['commit', '--allow-empty', '-qm', 'late commit'], { cwd: wt });
                saved = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim();
              }
              if (c.worktreeExit !== 'rewritten-file') writeFileSync(join(wt, 'late.txt'), 'not shown in the prompt');
              tmux('send-keys', '-t', 'cd', 'Down');
              await until('remove selected', () => /❯\s*(\d+\.\s*)?Remove worktree/.test(screen()));
              tmux('send-keys', '-t', 'cd', 'Enter');
            }
            await until('successful CLI exit', () => scrollback().includes('CLI_EXIT=0'));
            observation = { name: c.name, screen: screen(), projects: readConfig().projects, requests, branch, saved };
            assert.ok(!requests.some(r => r.url.includes('/messages')), 'worktree exit called the model');
            if (c.worktreeExit === 'clean-remove') {
              assert.ok(!existsSync(wt), 'exit did not remove the clean worktree');
              assert.equal(execFileSync('git', ['branch', '--list', branch], { cwd: project, encoding: 'utf8' }), '');
            } else {
              assert.ok(existsSync(wt), 'exit removed a worktree that should be preserved');
              assert.equal(execFileSync('git', ['rev-parse', branch], { cwd: project, encoding: 'utf8' }).trim(), saved);
              if (c.worktreeExit === 'late-work' || c.worktreeExit === 'replaced-file' || c.worktreeExit === 'rewritten-file') {
                assert.equal(readFileSync(join(wt, c.worktreeExit === 'rewritten-file' ? 'before.txt' : 'late.txt'), 'utf8'), 'not shown in the prompt');
              }
              if (c.worktreeExit === 'ignored') assert.equal(readFileSync(join(wt, 'ignored.txt'), 'utf8'), 'ignored but valuable');
              if (c.worktreeExit === 'clean') assert.equal(readFileSync(join(wt, 'ignored.txt'), 'utf8'), 'arrived after the clean check');
            }
          } else if (c.latchUsage) {
            // Wait for React to commit the pasted input before sending Enter;
            // back-to-back tmux writes can submit the previous empty value.
            tmux('send-keys', '-t', 'cd', '-l', 'Run the compatibility fixture.');
            await until('fixture input', () => screen().includes('Run the compatibility fixture.'));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await until('answer after field rejection', () => screen().includes('BOUNDARY_OK'));
            tmux('send-keys', '-t', 'cd', '-l', '/usage');
            await until('usage input', () => /❯\s*\/usage/.test(screen()));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await until('latch summary in usage', () => screen().includes('API compatibility fallbacks:') && screen().includes('metadata'));
          } else {
            tmux('send-keys', '-t', 'cd', '-l', '/cd ' + realpathSync(target)); await new Promise(r => setTimeout(r, 300));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await until('cd confirmation', () => screen().includes('Yes, move here'));
            // "No, stay put" is the default, and an Enter within 500ms of the prompt opening is ignored.
            tmux('send-keys', '-t', 'cd', 'Down');
            await until('yes selected', () => /❯\s*(\d+\.\s*)?Yes, move here/.test(screen()));
            await new Promise(r => setTimeout(r, 600));
            tmux('send-keys', '-t', 'cd', 'Enter');
            await until('persisted trust', () => readConfig().projects?.[realpathSync(target)]?.hasTrustDialogAccepted === true);
          }
          observation ??= { name: c.name, screen: screen(), projects: readConfig().projects, requests };
          if (c.tmuxMode) {
            const payload = JSON.stringify(observation.requests.map(r => r.body));
            assert.ok(payload.includes('While bypass permissions mode is active:'), 'Bypass reminder missing');
            assert.ok(payload.includes('You can do much of your work through the Bash tool'), 'relaxed Bash-first reminder missing');
            assert.ok(!payload.includes('Do your work through the Bash tool wherever'), 'strict reminder won despite relaxed override');
            const postExitRequest = observation.requests.find(r => JSON.stringify(r.body?.messages ?? []).includes('Run the post-exit fixture.'));
            const postExit = JSON.stringify(postExitRequest?.body);
            assert.ok(postExit.includes('## Exited Auto Mode'), 'mode exit reminder missing');
            assert.ok(postExit.includes('Resume using the dedicated tools for file reads, searches, and edits.'), 'bash-first exit did not restore dedicated tools');
          }
          writeFileSync(join(dir, 'observed.json'), JSON.stringify(observation, null, 2));
        } finally { try { releaseEffortResponse?.(); } catch {} try { observation ??= { name: c.name, screen: screen() }; if (c.worktreeExit) observation.scrollback = scrollback(); writeFileSync(join(dir, 'observed.json'), JSON.stringify(observation, null, 2)); } catch {} try { tmux('kill-server'); } catch {} }
        assert.equal(observation.projects[realpathSync(project)].hasTrustDialogAccepted, true);
        results.push({ name: c.name, passed: true }); console.log('PASS ' + c.name); continue;
      }
      const args = ['--print', 'Reply BOUNDARY_OK.', '--output-format', 'json', '--model', 'claude-opus-5-5', '--permission-mode', 'dontAsk'];
      const child = spawn(entry, args, { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = ''; child.stdout.on('data', d => stdout += d); child.stderr.on('data', d => stderr += d);
      const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
      const exit = await new Promise(r => child.on('close', r)); clearTimeout(timer);
      const helperRun = existsSync(markerFile) ? readFileSync(markerFile, 'utf8').split('\n') : null;
      observation = { name: c.name, exit, args, stdout, stderr, marker: helperRun !== null, helperRun, requests };
      writeFileSync(join(dir, 'observed.json'), JSON.stringify(observation, null, 2));
      assert.equal(exit, 0, stderr); const result = JSON.parse(stdout.trim().split('\n').at(-1)); assert.equal(result.result, 'BOUNDARY_OK'); assert.equal(result.is_error, false);
      const modelRequests = requests.filter(r => r.url.includes('/messages') && !r.url.includes('count_tokens')); assert.equal(modelRequests.length, 1);
      if (c.memory !== undefined) {
        const payload = JSON.stringify(modelRequests[0].body); const marker = c.marker ?? 'MEMORY_SENTINEL_';
        const count = payload.split(marker).length - 1;
        assert.equal(count, c.expected, `loaded memory count: ${count}`);
        assert.ok(!payload.includes('\ufffd'), 'UTF-8 truncation inserted a replacement character');
        if (c.warning) assert.ok(payload.includes('WARNING: MEMORY.md') && payload.includes(`Only part of it was loaded: ${c.warning}.`.replaceAll('"', '\\"')), 'warning names the cut-off point');
      } else {
        assert.equal(observation.marker, c.run, 'helper trust boundary');
        const init = requests.find(r => r.rpc === 'initialize'); assert.ok(init, 'MCP failed before trust assertions');
        assert.equal(init.staticHeader, 'static'); assert.equal(init.probe, c.run ? 'executed' : undefined);
        assert.ok(requests.some(r => r.rpc === 'tools/list'));
        if (c.run) {
          // Repository helpers run where they were declared; only .mcp.json helpers lose the CLI's credentials.
          const declared = c.scope === undefined && c.inherited ? parent : project;
          assert.equal(helperRun[0], realpathSync(declared), 'helper cwd');
          // .mcp.json helpers lose every credential-shaped variable and see removed values redacted; proxies and plain variables stay.
          const scrubbed = c.scope === undefined;
          assert.deepEqual(helperRun.slice(1, 6), scrubbed ? ['unset', 'unset', 'unset', 'unset', 'unset'] : ['local-dummy', secrets.GITHUB_TOKEN, secrets.NPM_TOKEN, secrets.DATABASE_URL, secrets.PIP_INDEX_URL], 'helper credential env');
          assert.deepEqual(helperRun.slice(6, 8), [secrets.npm_config_proxy, secrets.NOA_FIXTURE_PLAIN], 'helper keeps proxy and plain env');
          assert.equal(helperRun[8], url + '/mcp?k=' + (scrubbed ? 'REDACTED' : secrets.GITHUB_TOKEN), 'server URL redaction');
          // Credentials recognized by value under innocuous names: password pairs, webhooks, private keys.
          assert.deepEqual(helperRun.slice(9, 12), scrubbed ? ['unset', 'unset', 'unset'] : [secrets.JAVA_TOOL_OPTIONS, secrets.NOTIFY_URL, secrets.DEPLOY_PEM], 'credential values under plain names');
        } else {
          assert.equal(stderr.split('headersHelper not run').length - 1, 1, 'missing-trust notice printed once');
          const key = realpathSync(c.inherited ? parent : project).replaceAll('\u202e', ' ');
          assert.ok(!stderr.includes('\u202e'), 'format characters from repository paths reach the terminal');
          assert.ok(stderr.includes(`projects[${JSON.stringify(key)}].hasTrustDialogAccepted in ${join(config, '.config.json')}`), 'notice names the exact trust key and file');
          // A trusted parent suppresses the trust dialog, so the notice must not send the user to it.
          const inheritsTrust = c.parentTrust && c.scope === undefined;
          assert.equal(stderr.includes('accept the trust dialog'), !inheritsTrust, 'notice offers the trust dialog only when it can appear');
          assert.equal(stderr.includes('trust inherited from a parent folder does not count'), Boolean(inheritsTrust), 'notice explains inherited trust');
        }
      }
      results.push({ name: c.name, passed: true }); console.log('PASS ' + c.name);
    } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); }
  }
} finally {
  writeFileSync(join(artifacts, 'results.json'), JSON.stringify(results, null, 2));
  let revision = 'unavailable'; try { revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim() } catch {}
  writeFileSync(join(artifacts, 'verification.manifest.json'), JSON.stringify({ command: process.argv, revision, entry, entry_sha256: createHash('sha256').update(readFileSync(entry)).digest('hex'), inputs: definitions.map(c => ({ ...c, memory: c.memory === undefined ? undefined : { utf8_bytes: Buffer.byteLength(c.memory), sha256: createHash('sha256').update(c.memory).digest('hex') } })), transport: 'Compiled CLI trust/memory/UI plus source API-key verification, localhost scripted API, isolated HOME/config', passed: results.length, expected: definitions.length, exit_code: results.length === definitions.length ? 0 : 1 }, null, 2));
}
