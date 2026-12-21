#!/usr/bin/env node
// Real TUI (tmux) against a scripted Messages API: what the model is told, and
// what runs next, after the user says No to one call or stops a turn with Esc.
// bun run compile && node scripts/e2e-turn-stop.mjs [--entry dist/cli] [--artifacts <dir>] [--case <name>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifacts = resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-turn-stop-')));
mkdirSync(artifacts, { recursive: true });
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quote = s => `'${String(s).replaceAll("'", "'\\''")}'`;
const textOfMessage = m => typeof m?.content === 'string' ? m.content
  : (m?.content || []).map(b => b.type === 'text' ? b.text : b.type === 'tool_result' ? JSON.stringify(b.content) : '').join(' ');

const cases = [
  // Esc while a command is already running: it was stopped, not refused.
  { name: 'esc-running-command', kind: 'running' },
  { name: 'esc-running-command-nonstreaming', kind: 'running', nonstreaming: true },
  { name: 'reject-one-of-batch', kind: 'reject' },
  { name: 'reject-one-of-batch-nonstreaming', kind: 'reject', nonstreaming: true },
  { name: 'esc-with-queued-prompt', kind: 'esc' },
  // Esc before any reply text: the auto-restore of the first prompt must not overwrite the queued one.
  { name: 'esc-before-output', kind: 'esc', silent: true },
  // A background command finishes after Esc: its report waits for the user, and is not lost.
  { name: 'esc-holds-task-report', kind: 'report' },
].filter(c => !option('--case') || c.name === option('--case'));
assert.ok(cases.length, 'unknown --case');

let active;
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"input_tokens":100}');
    return;
  }
  const body = JSON.parse(raw);
  // Side requests (titles, suggestions) carry no tools; answer them without recording.
  if (!body.tools?.length) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_side', type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
    return;
  }
  active.requests.push(body);
  const lastText = textOfMessage(body.messages.at(-1));
  const hasResults = body.messages.at(-1)?.content?.some?.(b => b.type === 'tool_result');
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const base = { id: `msg_${active.requests.length}`, type: 'message', role: 'assistant', model: body.model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } };
  emit('message_start', { message: base });
  let content;
  if (active.kind === 'running' && lastText.includes('FIRST_PROMPT') && !hasResults) {
    content = [{ type: 'tool_use', id: 'call_run', name: 'Bash', input: { command: 'touch started.txt; sleep 20', description: 'Long fixture' } }];
  } else if (active.kind === 'reject' && lastText.includes('FIRST_PROMPT') && !hasResults) {
    content = ['one', 'two', 'three'].map((n, i) => ({ type: 'tool_use', id: `call_${n}`, name: 'Bash',
      input: { command: `echo ${n} > ${n}.txt`, description: `Write ${n}` } }));
  } else if (active.kind === 'report' && lastText.includes('FIRST_PROMPT') && !hasResults) {
    content = [{ type: 'tool_use', id: 'call_bg', name: 'Bash',
      input: { command: 'sleep 3; echo BG_REPORT_READY', description: 'Background fixture', run_in_background: true } }];
  } else if ((active.kind === 'esc' && lastText.includes('FIRST_PROMPT')) || (active.kind === 'report' && hasResults && !active.heldOnce)) {
    if (active.kind === 'report') active.heldOnce = true;
    // Hold the turn open so a second prompt queues behind it; Esc ends it.
    if (!active.silent) {
      emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'WORKING_ON_FIRST' } });
    }
    await new Promise(r => { req.on('close', r); setTimeout(r, 30_000); });
    res.end();
    return;
  } else {
    content = [{ type: 'text', text: `REPLY_${active.requests.length}` }];
  }
  content.forEach((block, index) => {
    emit('content_block_start', { index, content_block: block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } });
    emit('content_block_delta', { index, delta: block.type === 'tool_use'
      ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
      : { type: 'text_delta', text: block.text } });
    emit('content_block_stop', { index });
  });
  const stop = content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
  emit('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
  emit('message_stop', {});
  res.end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

async function run(scenario) {
  const dir = mkdtempSync(join(artifacts, `${scenario.name}-`));
  const work = join(dir, 'work'), config = join(dir, 'config'), home = join(dir, 'home');
  for (const d of [work, config, home]) mkdirSync(d, { recursive: true });
  active = { ...scenario, requests: [] };
  const globalConfig = JSON.stringify({ theme: 'dark-ansi', hasCompletedOnboarding: true, lastOnboardingVersion: '99.0.0',
    customApiKeyResponses: { approved: ['sk-noa-e2e'], rejected: [] },
    projects: { [realpathSync(work)]: { hasTrustDialogAccepted: true, allowedTools: [], mcpContextUris: [] } } });
  writeFileSync(join(config, '.config.json'), globalConfig);
  writeFileSync(join(config, '.claude.json'), globalConfig);
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ permissions: scenario.kind === 'report' || scenario.kind === 'running' ? { allow: ['Bash'] } : { ask: ['Bash'] } }));
  const env = { PATH: process.env.PATH, HOME: home, SHELL: process.env.SHELL || '/bin/zsh', TERM: 'xterm-256color',
    CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config, ANTHROPIC_API_KEY: 'sk-noa-e2e',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, NOA_CLAUDE_NO_FLICKER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1', NOA_CLAUDE_NO_THINKING: '1', NOA_CLAUDE_STREAMING_TOOL_EXECUTION: scenario.nonstreaming ? '0' : '1' };
  const socket = `noa-turn-stop-${process.pid}`;
  const tmux = (...a) => execFileSync('tmux', ['-L', socket, ...a], { encoding: 'utf8' });
  const screen = () => tmux('capture-pane', '-p', '-t', 'ui');
  const screens = [];
  const save = name => { const s = screen(); screens.push({ name, s }); writeFileSync(join(dir, `${name}.txt`), s); return s; };
  const wait = async (name, predicate, ms = 15000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) { const s = screen(); if (predicate(s)) return save(name); await sleep(100); }
    save(`${name}-timeout`);
    throw new Error(`timeout waiting for ${name}`);
  };
  const cmd = 'env -i ' + Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')
    + ` ${quote(entry)} --strict-mcp-config --tools Bash --permission-mode default --model claude-haiku-5-5`;
  tmux('new-session', '-d', '-s', 'ui', '-x', '110', '-y', '36', '-c', work, cmd);
  const observed = {};
  try {
    await wait('startup', s => /shift\+tab|manual mode|\? for shortcuts/.test(s), 30000);
    await sleep(500);
    tmux('send-keys', '-t', 'ui', '-l', 'FIRST_PROMPT');
    tmux('send-keys', '-t', 'ui', 'Enter');
    if (scenario.kind === 'reject') {
      await wait('first-permission', s => /Do you want to proceed\?/.test(s) && s.includes('one.txt'));
      // Move the selection to "No" and confirm without feedback.
      for (let i = 0; i < 8 && !/❯\s*\d*\.?\s*No\b/.test(screen()); i++) { tmux('send-keys', '-t', 'ui', 'Down'); await sleep(150); }
      save('no-selected');
      tmux('send-keys', '-t', 'ui', 'Enter');
      await wait('after-reject', s => !/Do you want to proceed\?/.test(s), 10000);
      await sleep(1500);
      tmux('send-keys', '-t', 'ui', '-l', 'NEXT_PROMPT');
      tmux('send-keys', '-t', 'ui', 'Enter');
      await wait('next-reply', () => active.requests.some(r => textOfMessage(r.messages.at(-1)).includes('NEXT_PROMPT')), 15000);
      const req = active.requests.find(r => textOfMessage(r.messages.at(-1)).includes('NEXT_PROMPT'));
      const results = Object.fromEntries(req.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
        .filter(b => b.type === 'tool_result').map(b => [b.tool_use_id, typeof b.content === 'string' ? b.content : JSON.stringify(b.content)]));
      Object.assign(observed, { results, files: ['one', 'two', 'three'].map(n => existsSync(join(work, `${n}.txt`))) });
      assert.deepEqual(observed.files, [false, false, false], 'a call ran after the user said No');
      assert.match(results.call_one, /doesn't want to proceed/, 'the refused call lost its rejection');
      for (const id of ['call_two', 'call_three']) {
        assert.ok(results[id], `${id} has no result`);
        assert.doesNotMatch(results[id], /doesn't want to proceed|rejected/i, `${id} is reported as rejected: ${results[id]}`);
        assert.match(results[id], /did not run|not run|skipped/i, `${id} does not say it did not run: ${results[id]}`);
      }
    } else if (scenario.kind === 'running') {
      await wait('running', () => existsSync(join(work, 'started.txt')), 15000);
      await sleep(800);
      tmux('send-keys', '-t', 'ui', 'Escape');
      await sleep(1500);
      tmux('send-keys', '-t', 'ui', '-l', 'NEXT_PROMPT');
      tmux('send-keys', '-t', 'ui', 'Enter');
      await wait('next', () => active.requests.some(r => textOfMessage(r.messages.at(-1)).includes('NEXT_PROMPT')), 15000);
      const req = active.requests.find(r => textOfMessage(r.messages.at(-1)).includes('NEXT_PROMPT'));
      const result = req.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(b => b.tool_use_id === 'call_run');
      observed.result = typeof result?.content === 'string' ? result.content : JSON.stringify(result?.content);
      assert.ok(observed.result, 'the stopped command has no result');
      assert.doesNotMatch(observed.result, /rejected|doesn't want to proceed|NOT written/i, `a started command is reported as refused: ${observed.result}`);
      assert.match(observed.result, /interrupt|stopped/i, `the result does not say the command was stopped: ${observed.result}`);
    } else if (scenario.kind === 'report') {
      await wait('turn-held', s => s.includes('WORKING_ON_FIRST'));
      tmux('send-keys', '-t', 'ui', 'Escape');
      const stoppedAt = active.requests.length;
      await sleep(7000);
      save('after-report');
      const mentions = r => JSON.stringify(r.messages).includes('BG_REPORT_READY');
      Object.assign(observed, { requestsAfterEsc: active.requests.length - stoppedAt });
      assert.equal(active.requests.length, stoppedAt, 'the background report started a turn after Esc');
      // A held report must not keep Esc bound: Esc still clears a draft in the prompt.
      tmux('send-keys', '-t', 'ui', '-l', 'DRAFT_TEXT');
      await sleep(300);
      tmux('send-keys', '-t', 'ui', 'Escape');
      await sleep(150);
      tmux('send-keys', '-t', 'ui', 'Escape');
      await wait('draft-cleared', s => !/❯\s*DRAFT_TEXT/.test(s), 5000);
      tmux('send-keys', '-t', 'ui', '-l', 'NEXT_PROMPT');
      tmux('send-keys', '-t', 'ui', 'Enter');
      await wait('report-delivered', () => active.requests.slice(stoppedAt).some(mentions), 20000);
      observed.reportDelivered = true;
    } else {
      if (scenario.silent) { await wait('first-sent', () => active.requests.length >= 1); await sleep(700); }
      else await wait('first-streaming', s => s.includes('WORKING_ON_FIRST'));
      tmux('send-keys', '-t', 'ui', '-l', 'SECOND_PROMPT');
      tmux('send-keys', '-t', 'ui', 'Enter');
      await sleep(800);
      save('queued');
      tmux('send-keys', '-t', 'ui', 'Escape');
      await sleep(4000);
      const after = save('after-esc');
      const sent = active.requests.some(r => textOfMessage(r.messages.at(-1)).includes('SECOND_PROMPT'));
      Object.assign(observed, { secondPromptSent: sent, requestCount: active.requests.length,
        promptLine: after.split('\n').find(l => l.includes('SECOND_PROMPT')) ?? null });
      assert.equal(sent, false, 'Esc stopped the turn, but the queued prompt was sent right after');
      assert.ok(observed.promptLine && /❯\s*SECOND_PROMPT/.test(after), 'the queued prompt is not back in the input box after Esc');
      // The held prompt goes out when the user submits it.
      tmux('send-keys', '-t', 'ui', 'Enter');
      await wait('resubmitted', () => active.requests.some(r => textOfMessage(r.messages.at(-1)).includes('SECOND_PROMPT')), 15000);
    }
  } finally {
    writeFileSync(join(dir, 'observed.json'), JSON.stringify(observed, null, 2));
    writeFileSync(join(dir, 'requests.json'), JSON.stringify(active.requests.map(r => r.messages), null, 2));
    try { tmux('kill-server'); } catch {}
  }
  return observed;
}

const outcomes = [];
let failure;
for (const scenario of cases) {
  try { outcomes.push({ name: scenario.name, pass: true, observed: await run(scenario) }); }
  catch (error) { outcomes.push({ name: scenario.name, pass: false, error: String(error.message || error) }); failure ??= error; }
}
server.close();
let revision = 'unavailable';
try { revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(); } catch {}
writeFileSync(join(artifacts, 'manifest.json'), JSON.stringify({ command: ['node', 'scripts/e2e-turn-stop.mjs', ...args].join(' '),
  revision, entry, entrySha256: existsSync(entry) ? sha(entry) : null, outcomes }, null, 2));
for (const o of outcomes) console.log(`${o.pass ? 'PASS' : 'FAIL'} ${o.name}${o.pass ? '' : `: ${o.error.split('\n')[0]}`}`);
console.log(`artifacts: ${artifacts}`);
if (failure) process.exit(1);
