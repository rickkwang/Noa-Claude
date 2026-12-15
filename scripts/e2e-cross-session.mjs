#!/usr/bin/env bun
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Two real CLI sessions on one machine talk over the local peer sockets; only
// model replies are scripted. reply: same permission class, question and
// answer plus an idle notice. hold: different class, the receiver holds the
// message and the sender hears "held", then "expired" when the receiver exits.
// hold-setting: same class, but the receiver's user settings say "hold" and its
// project settings say "accept"; the stricter user choice still holds it.
// nomsg: a pure subscription to a peer that is already idle gets its notice at
// once. prefix: a name prefix resolves to candidates, not a send.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifacts = resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-cross-session-')));
const cases = ['reply', 'hold', 'hold-setting', 'nomsg', 'prefix'].filter(name => !option('--case') || name === option('--case'));
assert.ok(cases.length, 'unknown --case');
const entryRepo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dirname(entry), encoding: 'utf8' }).trim();
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: entryRepo, encoding: 'utf8' }).trim();
const text = content => typeof content === 'string' ? content : (content || []).map(b => b.text || (b.type === 'tool_result' ? JSON.stringify(b.content) : '')).join('\n');
const tool = (id, name, input) => ({ type: 'tool_use', id, name, input });
const say = value => [{ type: 'text', text: value }];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async (check, label, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return; await sleep(200); }
  throw new Error(`timed out waiting for ${label}`);
};
let failed = false;
for (const scenario of cases) {
  const dir = join(artifacts, scenario);
  const config = join(dir, 'config');
  mkdirSync(config, { recursive: true });
  const requests = [];
  let serverError;
  const server = createServer(async (req, res) => {
    try {
      let raw = ''; for await (const chunk of req) raw += chunk;
      if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":10}'); return;
      }
      const body = JSON.parse(raw);
      const first = text(body.messages?.find(m => m.role === 'user')?.content);
      const role = !body.tools?.length ? 'SIDE' : first.includes('XS_LEAD') ? 'LEAD' : first.includes('XS_WORKER') ? 'WORKER' : 'SIDE';
      const last = text(body.messages?.at(-1)?.content);
      const all = JSON.stringify(body.messages || []);
      requests.push({ role, body });
      let blocks;
      if (role === 'LEAD') {
        if (!all.includes('"tool_use_id":"list"')) blocks = [tool('list', 'ListAgents', {})];
        else if (!all.includes('"tool_use_id":"ask"')) blocks = [tool('ask', 'SendMessage', scenario === 'nomsg' ? { to: 'xs-worker', notify_when_idle: true } : { to: scenario === 'prefix' ? 'xs-work' : 'xs-worker', message: 'XS_Q what is 6*7? Reply to me.', summary: 'Ask the worker', notify_when_idle: scenario === 'reply' })];
        else if (last.includes('XS_A 42')) blocks = say('ANSWER=42');
        else if (last.includes('[Cross-session idle notice]')) blocks = say('IDLE_SEEN');
        else if (last.includes('[Cross-session delivery notice]') && last.includes('was held')) blocks = say('HELD_SEEN');
        else if (last.includes('[Cross-session delivery notice]') && last.includes('not approved before expiry')) blocks = say('EXPIRED_SEEN');
        else if (last.includes("No agent is named 'xs-work' exactly")) blocks = say('PREFIX_SEEN');
        else blocks = say('LEAD_WAIT');
      } else if (role === 'WORKER') {
        const from = /<cross-session-message from="([^"]+)"/.exec(last)?.[1];
        if (from && last.includes('XS_Q')) blocks = [tool('reply', 'SendMessage', { to: from, message: 'XS_A 42', summary: 'Answer the lead' })];
        else if (last.includes('"tool_use_id":"reply"') || body.messages?.at(-1)?.content?.[0]?.tool_use_id === 'reply') blocks = say('WORKER_REPLIED');
        else blocks = say('WORKER_READY');
      } else blocks = say('OK');
      const message = { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, content: blocks, stop_reason: blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
      if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(message)); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
      blocks.forEach((block, index) => {
        ev('content_block_start', { index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } });
        ev('content_block_delta', { index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
        ev('content_block_stop', { index });
      });
      ev('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
      ev('message_stop', {}); res.end();
    } catch (error) { serverError = String(error); res.writeHead(500); res.end('{}'); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => ['PATH', 'HOME', 'TMPDIR', 'USER', 'LANG'].includes(k)));
  // A private sockets directory keeps the fixture away from real sessions.
  const sockets = mkdtempSync('/tmp/noa-xs-');
  Object.assign(env, { CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_TMPDIR: sockets, ANTHROPIC_API_KEY: 'local-fixture-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  const sessions = {};
  const invocations = [];
  const start = (name, mode, prompt, settingSources = '') => {
    const cwd = join(dir, name); mkdirSync(cwd, { recursive: true });
    const cliArgs = ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', 'claude-sonnet-4-6', '--strict-mcp-config', '--setting-sources', settingSources, '--permission-mode', mode, '--tools', 'SendMessage,ListAgents', '--allowedTools', 'SendMessage,ListAgents', '--name', name, '--debug', '--debug-file', join(dir, `${name}.debug.log`)];
    const command = entry.endsWith('.js') ? ['bun', entry, ...cliArgs] : [entry, ...cliArgs];
    invocations.push({ name, command, prompt });
    const child = spawn(command[0], command.slice(1), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const s = { child, stdout: '', stderr: '', exit: undefined };
    child.stdout.on('data', c => s.stdout += c); child.stderr.on('data', c => s.stderr += c);
    s.closed = new Promise(r => child.on('close', (code, signal) => { s.exit = { code, signal }; r(); }));
    child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');
    sessions[name] = s;
    return s;
  };
  const results = s => s.stdout.split('\n').flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }).filter(e => e.type === 'result').map(e => e.result);
  const began = performance.now();
  let failure;
  try {
    if (scenario === 'hold-setting') {
      writeFileSync(join(config, 'settings.json'), JSON.stringify({ crossSessionInbound: 'hold' }));
      mkdirSync(join(dir, 'xs-worker', '.noa'), { recursive: true });
      writeFileSync(join(dir, 'xs-worker', '.noa', 'settings.json'), JSON.stringify({ crossSessionInbound: 'accept' }));
    }
    const worker = start('xs-worker', scenario === 'hold' ? 'default' : 'bypassPermissions', 'XS_WORKER Wait for other sessions.', scenario === 'hold-setting' ? 'user,project' : '');
    await waitFor(() => results(worker).includes('WORKER_READY'), 'worker ready');
    const lead = start('xs-lead', 'bypassPermissions', 'XS_LEAD Ask the worker.');
    const leadText = () => JSON.stringify(requests.filter(r => r.role === 'LEAD').map(r => r.body.messages));
    if (scenario === 'reply') {
      await waitFor(() => results(lead).includes('ANSWER=42') && results(lead).includes('IDLE_SEEN'), 'answer and idle notice');
      assert.ok(results(worker).includes('WORKER_REPLIED'), 'worker did not reply');
    } else if (scenario === 'nomsg') {
      await waitFor(() => results(lead).includes('IDLE_SEEN'), 'idle notice');
      assert.ok(leadText().includes('Its harness reports: «WORKER_READY»'), 'idle notice did not carry the last reply');
      assert.ok(!requests.some(r => r.role === 'WORKER' && JSON.stringify(r.body.messages).includes('XS_Q')), 'a pure subscription sent a message');
    } else if (scenario === 'prefix') {
      await waitFor(() => results(lead).includes('PREFIX_SEEN'), 'prefix candidates');
      assert.match(leadText(), /\\n  xs-worker \[[0-9a-f]{6}\] — Claude session, on this machine, active \d+s ago/);
    } else {
      await waitFor(() => results(lead).includes('HELD_SEEN'), 'held notice');
      const holds = () => worker.stdout.split('\n').flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }).filter(e => e.subtype === 'peer_message_hold');
      assert.equal(worker.stderr, '', 'stream-json hold wrote to stderr');
      assert.equal(holds()[0]?.state, 'held');
      assert.equal(holds()[0]?.from_name, 'xs-lead');
      assert.equal(holds()[0]?.cause, scenario === 'hold' ? 'mode-mismatch' : 'explicit-setting');
      worker.child.stdin.end();
      await worker.closed;
      await waitFor(() => results(lead).includes('EXPIRED_SEEN'), 'expired notice');
      assert.equal(holds()[1]?.state, 'dropped');
      assert.ok(!requests.some(r => r.role === 'WORKER' && JSON.stringify(r.body.messages).includes('XS_Q')), 'held message reached the worker model');
    }
    assert.equal(serverError, undefined, serverError);
    const leadWire = JSON.stringify(requests.filter(r => r.role === 'LEAD').map(r => r.body.messages));
    assert.match(leadWire, /This session is xs-lead \[[0-9a-f]{6}\]/, 'ListAgents did not name this session');
    assert.match(leadWire, /Peer sessions \(1\):\\n  xs-worker \[[0-9a-f]{6}\]  ·  interactive  ·  idle  ·  started \d+s ago/, 'ListAgents did not list the worker');
    if (scenario === 'reply') {
      const workerWire = JSON.stringify(requests.filter(r => r.role === 'WORKER').map(r => r.body.messages));
      assert.ok(workerWire.includes('Another Claude session sent a message:'), 'peer message wrapper missing');
      assert.match(workerWire, /<cross-session-message from=\\"uds:[^"\\]+\\" from-name=\\"xs-lead\\" from-mode=\\"bypass\\">/);
      // Transcripts are flushed asynchronously.
      const transcripts = () => readdirSync(join(config, 'projects'), { recursive: true }).filter(p => p.endsWith('.jsonl')).flatMap(p => readFileSync(join(config, 'projects', p), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)));
      await waitFor(() => transcripts().some(m => m.type === 'user' && m.origin?.kind === 'peer' && m.origin.name === 'xs-lead'), 'peer origin in the transcript', 10000);
    }
  } catch (error) { failed = true; failure = String(error); }
  for (const s of Object.values(sessions)) { s.child.stdin.end(); s.child.kill(); }
  await Promise.all(Object.values(sessions).map(s => s.closed));
  server.closeAllConnections(); await new Promise(r => server.close(r));
  rmSync(sockets, { recursive: true, force: true });
  writeFileSync(join(dir, 'requests.json'), JSON.stringify(requests, null, 2));
  for (const [name, s] of Object.entries(sessions)) { writeFileSync(join(dir, `${name}.stdout.jsonl`), s.stdout); writeFileSync(join(dir, `${name}.stderr.txt`), s.stderr); }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ invocations, revision, entry_sha256: createHash('sha256').update(readFileSync(entry)).digest('hex'), source_diff_sha256: createHash('sha256').update(execFileSync('git', ['diff', '--', 'src'], { cwd: entryRepo })).digest('hex'), exits: Object.fromEntries(Object.entries(sessions).map(([n, s]) => [n, s.exit])), results: Object.fromEntries(Object.entries(sessions).map(([n, s]) => [n, results(s)])), seconds: (performance.now() - began) / 1000, passed: !failure, failure }, null, 2));
  console.log(`${failure ? 'FAIL' : 'PASS'} ${scenario}${failure ? ': ' + failure : ''}`);
}
console.log(`Evidence: ${artifacts}`);
process.exitCode = failed ? 1 : 0;
