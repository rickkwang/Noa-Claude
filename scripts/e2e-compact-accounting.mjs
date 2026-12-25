#!/usr/bin/env bun
// Auto-compact accounting end to end: real CLI (stream-json) + local Messages API fixture.
// bun run compile && bun scripts/e2e-compact-accounting.mjs [--entry bin/noa.js]
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const root = resolve(import.meta.dir, '..');
const flag = process.argv.indexOf('--entry');
const entry = flag < 0 ? join(root, 'dist/cli') : resolve(process.argv[flag + 1]);
const top = mkdtempSync(join(realpathSync(tmpdir()), 'noa-compact-e2e-'));
const key = ['e2e', 'local', 'key', '0'.repeat(20)].join('-');
const EARLIER = 'An earlier summary is in the transcript above';

const textOf = m => typeof m.content === 'string' ? m.content : m.content.filter(b => b.type === 'text').map(b => b.text).join('\n');

/**
 * Runs one session. Each turn is [context tokens the reply reports, mode, prompt
 * characters]. A 200k window compacts at 167k and starts a background summary
 * from 147k.
 */
async function session(name, turns, { hook } = {}) {
  const dir = join(top, name);
  const cwd = join(dir, 'work');
  const config = join(dir, 'config');
  const hookLog = join(dir, 'hook.log');
  for (const path of [cwd, config, join(dir, 'home')]) mkdirSync(path, { recursive: true });
  const events = [];
  const summaries = [];
  const progress = [];
  let agentCalls = 0;
  let hanging;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (!req.url.includes('/messages') || req.url.includes('count_tokens')) return res.end('{"input_tokens":10}');
    const body = JSON.parse(raw);
    const users = body.messages.filter(m => m.role === 'user').map(textOf);
    const turn = [...users.join('\n').matchAll(/TURN(\d+) U=(\d+) M=(\w+)/g)].at(-1);
    let text = 'ok';
    let call;
    let usage = { input_tokens: 4, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: 50 };
    if (users.at(-1).includes('Tool calls will be rejected')) {
      summaries.push(users.at(-1));
      events.push('summary');
      text = `<summary>\nSUMMARY_${summaries.length}\n</summary>`;
    } else if (agentCalls && !turn && body.tools?.length) {
      // The subagent: tool calls until its context has been compacted.
      usage.cache_read_input_tokens = [100_000, 150_000, 172_000, 60_000][agentCalls - 1] ?? 61_000;
      events.push(`agent${agentCalls}`);
      if (agentCalls < 5) call = { type: 'tool_use', id: `tool_${agentCalls}`, name: 'Bash', input: { command: `echo step ${agentCalls}`, description: 'Echo' } };
      agentCalls++;
    } else if (turn && body.tools?.length) {
      events.push(`main${turn[1]}`);
      if (turn[3].startsWith('hang')) return hanging?.();
      usage.cache_read_input_tokens = Number(turn[2]);
      const own = { ...usage, type: 'message' };
      if (turn[3] === 'advisor') usage = { ...usage, cache_read_input_tokens: 2 * Number(turn[2]), iterations: [own, { ...own, type: 'advisor_message', model: body.model }, own] };
      if (turn[3] === 'iterations') usage = { ...usage, iterations: [own] };
      if (turn[3] === 'agent' && !agentCalls) {
        agentCalls = 1;
        call = { type: 'tool_use', id: 'tool_agent', name: 'Agent', input: { description: 'Work', prompt: 'lorem ipsum '.repeat(PAST / 12), subagent_type: 'general-purpose', run_in_background: false } };
      }
    }
    const message = { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model: body.model, content: [call ?? { type: 'text', text }], stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null, usage };
    if (!body.stream) return res.end(JSON.stringify(message));
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    event('message_start', { message: { ...message, content: [], stop_reason: null } });
    event('content_block_start', { index: 0, content_block: call ? { ...call, input: {} } : { type: 'text', text: '' } });
    event('content_block_delta', { index: 0, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } : { type: 'text_delta', text } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage });
    event('message_stop', {});
    res.end();
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const settings = join(dir, 'settings.json');
  writeFileSync(settings, JSON.stringify(hook ? { hooks: { PreCompact: [{ hooks: [{ type: 'command', command: `echo ran >> '${hookLog}'; ${hook}` }] }] } } : {}));
  const [command, ...launch] = entry.endsWith('.js') ? ['bun', entry] : [entry];
  let stderr = '';
  let finished;
  let child;
  const start = (...extra) => {
    child = spawn(command, [...launch, '-p', '--model', 'claude-haiku-5-5', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--settings', settings, ...extra], {
      cwd,
      env: {
        HOME: join(dir, 'home'), PATH: process.env.PATH, LANG: 'en_US.UTF-8',
        NOA_CONFIG_DIR: config, NOA_CLAUDE_CONFIG_DIR: config, CLAUDE_CONFIG_DIR: config,
        ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200k',
      },
    });
    child.exited = new Promise(ok => child.once('close', ok));
    child.stdin.on('error', () => {}); // a crash shows up as a timeout with its stderr
    child.stderr.on('data', chunk => { stderr += chunk; });
    createInterface({ input: child.stdout }).on('line', line => {
      let o;
      try { o = JSON.parse(line); } catch { return; }
      if (o.subtype === 'task_progress') progress.push(o.usage);
      if (o.subtype === 'compact_boundary') events.push('boundary');
      if (o.type === 'result') finished?.();
    });
  };
  /** Closes the session and waits: it writes its transcript until it exits. */
  const stop = async () => {
    child.stdin.end();
    const force = setTimeout(() => child.kill('SIGKILL'), 8000);
    await child.exited;
    clearTimeout(force);
  };
  const send = o => child.stdin.write(`${JSON.stringify(o)}\n`);
  const within = (promise, what) => Promise.race([promise, Bun.sleep(20000).then(() => { throw Error(`Timeout: ${name} ${what}\n${events}\n${stderr}`); })]);
  const hookStarted = async () => { while (!existsSync(hookLog)) await Bun.sleep(50); };
  try {
    start();
    for (const [i, [tokens, mode, chars = 100]] of turns.entries()) {
      if (mode === 'resume') {
        await stop();
        events.push('resume');
        start('--continue');
      }
      const done = new Promise(ok => { finished = ok; });
      const hung = new Promise(ok => { hanging = ok; });
      send({ type: 'user', message: { role: 'user', content: `TURN${i + 1} U=${tokens} M=${mode} ${'lorem ipsum '.repeat(chars / 12)}` } });
      if (mode === 'hang' || mode === 'hangready' || mode === 'stophook') {
        await within(mode === 'stophook' ? hookStarted() : hung, `turn ${i + 1} ${mode}`);
        if (mode === 'hangready') await Bun.sleep(600); // the background summary is answered meanwhile
        send({ type: 'control_request', request_id: `stop${i}`, request: { subtype: 'interrupt' } });
      }
      await within(done, `turn ${i + 1}`);
      await Bun.sleep(400); // lets a background summary settle
    }
  } finally {
    server.closeAllConnections();
    await stop();
    server.close();
  }
  return { events, summaries, progress, hookRuns: existsSync(hookLog) ? readFileSync(hookLog, 'utf8').trim().split('\n').length : 0 };
}

const PAST = 300_000; // characters of real conversation, so usage is not mistaken for fixed load
const count = (list, item) => list.filter(x => x === item).length;
const cases = {
  // The control: the same total without the advisor really is over the threshold.
  async control() {
    const r = await session('control', [[100_000, 'plain', PAST], [190_000, 'plain'], [50_000, 'plain']]);
    return [count(r.events, 'boundary') === 1, r];
  },
  async advisor() {
    const r = await session('advisor', [[100_000, 'plain', PAST], [95_000, 'advisor'], [96_000, 'plain']]);
    return [count(r.events, 'boundary') === 0, r];
  },
  async interrupted() {
    const r = await session('interrupted', [[100_000, 'plain', PAST], [190_000, 'plain'], [60_000, 'hang'], [60_000, 'plain'], [61_000, 'plain']]);
    return [count(r.events, 'boundary') === 1, r];
  },
  // The kept reply's per-call usage is still on disk when the session is resumed.
  async resumed() {
    const r = await session('resumed', [[100_000, 'plain', PAST], [190_000, 'iterations'], [60_000, 'hang'], [60_000, 'resume'], [61_000, 'plain']]);
    return [count(r.events, 'resume') === 1 && count(r.events, 'boundary') === 1, r];
  },
  // Stopped while the hook runs, with a summary ready: nothing may be compacted.
  async cancelled() {
    const r = await session('cancelled', [[100_000, 'plain', PAST], [150_000, 'plain'], [151_000, 'plain'], [172_000, 'plain'], [172_000, 'stophook']], { hook: 'sleep 5' });
    return [r.hookRuns === 1 && r.summaries.length === 1 && count(r.events, 'boundary') === 0, r];
  },
  // One round only: a prompt stopped before any reply. The summary written meanwhile still helps.
  async single() {
    const r = await session('single', [[0, 'hangready', 620_000], [60_000, 'plain', 60_000], [61_000, 'plain']]);
    return [r.summaries.length === 1 && count(r.events, 'boundary') === 1, r];
  },
  // The messages a compaction keeps are not new progress of the subagent.
  async agent() {
    const r = await session('agent', [[20_000, 'agent']]);
    r.events.push(...r.progress.map(p => `${p.total_tokens}t/${p.tool_uses}u`));
    return [r.summaries.length === 1 && r.progress.length === 4 && r.progress.every((p, i) => p.total_tokens >= 60_000 && p.tool_uses === i + 1), r];
  },
  // A summary is ready in the background when each veto comes: none may count as a failure.
  async veto() {
    const r = await session('veto', [[100_000, 'plain', PAST], [150_000, 'plain'], [151_000, 'plain'], ...Array.from({ length: 6 }, (_, i) => [172_000 + i, 'plain'])], { hook: 'echo busy >&2; exit 2' });
    return [r.hookRuns === 5 && count(r.events, 'boundary') === 0 && r.summaries.length === 1, r];
  },
  // Instructions printed by the hook need a fresh summary, not the ready one.
  async instructions() {
    const r = await session('instructions', [[100_000, 'plain', PAST], [150_000, 'plain'], [151_000, 'plain'], [172_000, 'plain'], [50_000, 'plain']], { hook: 'echo KEEP_TICKET_42' });
    return [r.summaries.length === 2 && r.summaries[1].includes('KEEP_TICKET_42') && count(r.events, 'boundary') === 1, r];
  },
  // Background summaries: the second one covers an earlier summary, the first does not.
  async repeated() {
    const cycle = [[150_000, 'plain'], [151_000, 'plain'], [172_000, 'plain']];
    const r = await session('repeated', [[100_000, 'plain', PAST], ...cycle, [60_000, 'plain'], [100_000, 'plain', PAST], ...cycle, [50_000, 'plain']]);
    return [count(r.events, 'boundary') === 2 && r.summaries.length === 2 && !r.summaries[0].includes(EARLIER) && r.summaries[1].includes(EARLIER), r];
  },
};
const results = await Promise.all(Object.entries(cases).map(async ([name, run]) => {
  try {
    const [ok, r] = await run();
    return { name, ok, events: r.events.join(' '), hookRuns: r.hookRuns };
  } catch (error) {
    return { name, ok: false, error: String(error) };
  }
}));
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}: ${r.error ?? `${r.events}${r.hookRuns ? ` (hook ran ${r.hookRuns}x)` : ''}`}`);
rmSync(top, { recursive: true, force: true });
process.exit(results.every(r => r.ok) ? 0 : 1);
