#!/usr/bin/env bun
// Turn duration E2E: real CLI in tmux + local Messages API fixture + isolated config.
// Checks that turn_duration (both the screen row and the persisted transcript
// record) appears only for model query turns that complete normally — never for
// local commands (shouldQuery=false), API errors, Esc aborts, max-turns cutoffs,
// or uncaught pre-loop throws.
// bun run build:dev && bun scripts/e2e-turn-duration.mjs [--entry dist/main-dev.js]
// or: bun run e2e:turn-duration
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const root = resolve(import.meta.dir, '..');
const entryFlag = process.argv.indexOf('--entry');
const entry = entryFlag < 0 ? join(root, 'dist/main-dev.js') : resolve(process.argv[entryFlag + 1]);
const dir = join(tmpdir(), `noa-turn-duration-e2e-${process.pid}`);
const cwd = join(dir, 'workspace');
const config = join(dir, 'config');
mkdirSync(cwd, { recursive: true });
mkdirSync(config);
mkdirSync(join(dir, 'home'));

const socket = `noa-turn-dur-${process.pid}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmux = (...args) => execFileSync('tmux', ['-L', socket, ...args], { encoding: 'utf8' });
const screen = () => tmux('capture-pane', '-p', '-t', 'ui');
const keys = (...args) => tmux('send-keys', '-t', 'ui', ...args);
const steps = [];
function save(name) { const s = screen(); steps.push(name); writeFileSync(`${dir}/${name}.txt`, s); return s; }
async function wait(name, predicate, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { const s = screen(); if (predicate(s)) return save(name); await sleep(100); }
  save(`${name}-timeout`);
  throw Error(`Timeout ${name}\n${screen()}`);
}
function assert(value, msg) { if (!value) throw Error(`${msg}\n${screen()}`); }

let activeConfig = config;
function turnDurationCount() {
  let count = 0;
  const projectsDir = join(activeConfig, 'projects');
  let projectDirs = [];
  try { projectDirs = readdirSync(projectsDir); } catch { return 0; }
  for (const sub of projectDirs) {
    let files = [];
    try { files = readdirSync(join(projectsDir, sub)); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      for (const line of readFileSync(join(projectsDir, sub, f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (row.type === 'system' && row.subtype === 'turn_duration') count++;
        } catch {}
      }
    }
  }
  return count;
}
async function waitTurnDurationCount(expected, label) {
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    if (turnDurationCount() === expected) return;
    await sleep(100);
  }
  throw Error(`Expected ${expected} persisted turn_duration rows at ${label}, got ${turnDurationCount()}`);
}

let mainReplies = 0;
const server = createServer(async (req, res) => {
  let text = '';
  for await (const c of req) text += c;
  let body = {};
  try { body = JSON.parse(text); } catch {}
  if (req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":100}'); return; }
  const msgs = body.messages ?? [];
  let k = msgs.length - 1;
  while (k >= 0 && !(msgs[k].role === 'user' && (typeof msgs[k].content === 'string' || msgs[k].content.some(c => c.type === 'text' && !c.text.startsWith('<'))))) k--;
  const rawContent = msgs[k]?.content;
  const prompt = typeof rawContent === 'string' ? rawContent : (rawContent ?? []).filter(c => c.type === 'text').map(c => c.text).at(-1) ?? '';
  const isMain = (body.tools ?? []).some(t => t.name === 'Read');

  if (isMain && prompt === 'dur-fail') {
    await sleep(300);
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'fixture invalid request' } }));
    return;
  }
  if (isMain && prompt === 'dur-hold') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    emit('message_start', { message: { id: 'm_hold', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'PARTIAL_HOLD_MARKER' } });
    await new Promise(r => { req.on('close', r); setTimeout(r, 30000); });
    try { res.end(); } catch {}
    return;
  }

  if (isMain && prompt === 'dur-maxturns') {
    const hasToolResult = msgs.slice(k + 1).some(m => m.role === 'user' && Array.isArray(m.content) && m.content.some(c => c.type === 'tool_result'));
    const content = hasToolResult
      ? [{ type: 'text', text: 'MAXTURNS_MODEL_CONTINUED_PAST_LIMIT' }]
      : [{ type: 'tool_use', id: 'toolu_maxturns', name: 'Bash', input: { command: 'true', description: 'Noop marker command' } }];
    const stop = hasToolResult ? 'end_turn' : 'tool_use';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    emit('message_start', { message: { id: 'm_max', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    content.forEach((c, index) => {
      emit('content_block_start', { index, content_block: c.type === 'text' ? { type: 'text', text: '' } : { ...c, input: {} } });
      emit('content_block_delta', { index, delta: c.type === 'text' ? { type: 'text_delta', text: c.text } : { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } });
      emit('content_block_stop', { index });
    });
    emit('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
    emit('message_stop', {});
    res.end();
    return;
  }

  // Slow enough for screen polling to see the spinner, then the first line of the reply.
  const slow = isMain && prompt.startsWith('dur-hook');
  if (slow) await sleep(1200);
  const answer = isMain ? `FINAL_DUR_${++mainReplies}` : 'ok';
  const msg = { id: `msg_${mainReplies}`, type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: answer }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
  if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(msg)); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  emit('message_start', { message: { ...msg, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
  emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text: answer } });
  if (slow) await sleep(1000);
  emit('content_block_stop', { index: 0 });
  emit('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
  emit('message_stop', {});
  res.end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const globalConfig = JSON.stringify({ theme: 'dark-ansi', hasCompletedOnboarding: true, lastOnboardingVersion: '99.0.0', customApiKeyResponses: { approved: ['sk-noa-e2e'], rejected: [] }, projects: { [realpathSync(cwd)]: { hasTrustDialogAccepted: true, allowedTools: [], mcpContextUris: [] } } });
writeFileSync(config + '/.config.json', globalConfig);
writeFileSync(config + '/.claude.json', globalConfig);
writeFileSync(config + '/settings.json', '{}');
const env = { PATH: process.env.PATH, HOME: dir + '/home', TERM: 'xterm-256color', CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config, ANTHROPIC_API_KEY: 'sk-noa-e2e', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, NOA_CLAUDE_NO_FLICKER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', NOA_CLAUDE_NO_THINKING: '1' };
const quote = s => `'${s.replaceAll("'", "'\\''")}'`;
let exit = 0;
try {
  const invocation = entry.endsWith('.js') ? `bun ${quote(entry)}` : quote(entry);
  const cmd = 'env -i ' + Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ') + ` ${invocation} --model claude-haiku-5-5`;
  tmux('new-session', '-d', '-s', 'ui', '-x', '120', '-y', '40', '-c', cwd, cmd);
  await wait('startup', s => s.includes('? for shortcuts') || s.includes('shift+tab'));
  await sleep(800);
  const submit = async s => { keys('-l', s); await sleep(200); keys('Enter'); };
  const durationLineAfter = (s, marker) => {
    const tail = s.slice(s.lastIndexOf(marker));
    return /for \d+[^\n]* · done /.test(tail);
  };

  // 1. Local commands with stdout (shouldQuery=false): no duration row, no transcript record.
  await submit('/focus');
  let s = await wait('focus-on', s => s.includes('Focus view enabled'));
  await sleep(1200);
  s = save('focus-on-settled');
  assert(!durationLineAfter(s, 'Focus view enabled'), '/focus produced a turn duration row');
  assert(turnDurationCount() === 0, `/focus persisted ${turnDurationCount()} turn_duration rows`);

  await submit('/focus off');
  s = await wait('focus-off', s => s.includes('Focus view disabled'));
  await sleep(1200);
  s = save('focus-off-settled');
  assert(!durationLineAfter(s, 'Focus view disabled'), '/focus off produced a turn duration row');
  assert(turnDurationCount() === 0, `/focus off persisted ${turnDurationCount()} turn_duration rows`);

  await submit('/login');
  await sleep(1500);
  keys('Escape');
  s = await wait('login-interrupted', s => s.includes('Login interrupted'));
  await sleep(1200);
  s = save('login-settled');
  assert(!durationLineAfter(s, 'Login interrupted'), '/login cancellation produced a turn duration row');
  assert(turnDurationCount() === 0, `/login persisted ${turnDurationCount()} turn_duration rows`);

  await submit('/model');
  await sleep(1500);
  s = screen();
  if (!s.includes('Set model to')) {
    keys('Enter');
    s = await wait('model-selected', s => s.includes('Set model to'));
  } else {
    s = save('model-selected');
  }
  await sleep(1200);
  s = save('model-settled');
  assert(!durationLineAfter(s, 'Set model to'), '/model selection produced a turn duration row');
  assert(turnDurationCount() === 0, `/model persisted ${turnDurationCount()} turn_duration rows`);

  // 2. Fast model turn: shows duration (even <1s) and persists one turn_duration.
  await submit('dur-quick-one');
  s = await wait('quick-one', s => s.includes('FINAL_DUR_1') && durationLineAfter(s, 'FINAL_DUR_1'));
  await waitTurnDurationCount(1, 'quick-one');
  assert(durationLineAfter(s, 'FINAL_DUR_1'), 'fast model turn is missing duration row');

  // 3. Terminal API error turn: no duration row, no transcript record.
  await submit('dur-fail');
  s = await wait('api-fail', s => s.includes('API Error: 400 fixture invalid request'));
  await sleep(1500);
  s = save('api-fail-settled');
  assert(!durationLineAfter(s, 'fixture invalid request'), 'API error turn produced a turn duration row');
  assert(turnDurationCount() === 1, `API error turn changed persisted count to ${turnDurationCount()}`);

  // 4. Normal turn after API error: duration returns.
  await submit('dur-quick-two');
  s = await wait('quick-two', s => s.includes('FINAL_DUR_2') && durationLineAfter(s, 'FINAL_DUR_2'));
  await waitTurnDurationCount(2, 'quick-two');
  assert(durationLineAfter(s, 'FINAL_DUR_2'), 'model turn after API error is missing duration row');

  // 5. Esc-interrupted model turn: prove interrupt settled, then check text after marker and disk count.
  await submit('dur-hold');
  await wait('hold-streaming', s => {
    const i = s.lastIndexOf('PARTIAL_HOLD_MARKER');
    return i !== -1 && !s.slice(i).includes('Interrupted · What should Claude do instead?');
  });
  keys('Escape');
  s = await wait('esc-settled', s => {
    const i = s.lastIndexOf('PARTIAL_HOLD_MARKER');
    const tail = i === -1 ? '' : s.slice(i);
    return tail.includes('Interrupted · What should Claude do instead?') && !tail.includes('esc to interrupt');
  }, 10000);
  await sleep(1200);
  s = save('after-esc');
  const escTail = s.slice(s.lastIndexOf('PARTIAL_HOLD_MARKER'));
  assert(!/for \d+[^\n]* · done /.test(escTail), 'Esc-interrupted turn produced a duration row after the interrupt marker');
  assert(turnDurationCount() === 2, `Esc-interrupted turn changed persisted count to ${turnDurationCount()}`);

  const startFreshSession = async (name, configDir, extraEnv, settings = {}) => {
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, '.config.json'), globalConfig);
    writeFileSync(join(configDir, '.claude.json'), globalConfig);
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify(settings));
    try { tmux('kill-session', '-t', 'ui'); } catch {}
    activeConfig = configDir;
    const sessionEnv = { ...env, CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_PRODUCT_DIR: configDir, ...extraEnv };
    const sessionCmd = 'env -i ' + Object.entries(sessionEnv).map(([k, v]) => `${k}=${quote(v)}`).join(' ') + ` ${invocation} --model claude-haiku-5-5`;
    tmux('new-session', '-d', '-s', 'ui', '-x', '120', '-y', '40', '-c', cwd, sessionCmd);
    await wait(`${name}-startup`, s => s.includes('? for shortcuts') || s.includes('shift+tab'));
    await sleep(800);
  };

  // 6. max_turns-truncated turn: model loop cut off after a tool, no duration row.
  await startFreshSession('maxturns', join(dir, 'config-maxturns'), { NOA_CLAUDE_MAX_TURNS: '1' }, { permissions: { allow: ['Bash'] } });
  await submit('dur-maxturns');
  s = await wait('maxturns-settled', s => !s.includes('esc to interrupt') && /Ran 1 bash command|Bash\(true\)/.test(s), 15000);
  await sleep(1200);
  s = save('maxturns-final');
  assert(!s.includes('MAXTURNS_MODEL_CONTINUED_PAST_LIMIT'), 'max-turns=1 turn continued past the tool call instead of truncating');
  assert(!/for \d+[^\n]* · done /.test(s), 'max_turns-truncated turn produced a duration row on screen');
  assert(turnDurationCount() === 0, `max_turns-truncated turn persisted ${turnDurationCount()} turn_duration rows`);

  // 7. Uncaught throw before the query loop (NOA_CLAUDE_MAX_TURNS=0 fails resolveMaxTurns in onQueryImpl):
  // no duration row even though shouldQuery=true and no isApiErrorMessage was emitted.
  await startFreshSession('maxturns-invalid', join(dir, 'config-max0'), { NOA_CLAUDE_MAX_TURNS: '0' });
  await submit('dur-crash-throw');
  await wait('crash-prompt-rendered', s => s.includes('dur-crash-throw') && !s.includes('esc to interrupt'));
  await sleep(1500);
  s = save('crash-final');
  assert(!/for \d+[^\n]* · done /.test(s), 'Pre-loop uncaught error turn produced a duration row on screen');
  assert(turnDurationCount() === 0, `Pre-loop uncaught error turn persisted ${turnDurationCount()} turn_duration rows`);

  // 8. Rows never move down between submit and the end of the turn: the reply starts where the
  // spinner was, and after it a slow Stop hook's spinner waits, without a tip, on the row the
  // duration line takes. A slow UserPromptSubmit hook does not delay the tip.
  const slowHook = command => [{ hooks: [{ type: 'command', command }] }];
  await startFreshSession('hooks', join(dir, 'config-hooks'), {}, { hooks: { UserPromptSubmit: slowHook('sleep 1'), Stop: slowHook('sleep 2') }, spinnerTipsOverride: { excludeDefault: true, tips: ['FIXTURE_TIP'] } });
  for (const n of [1, 2, 3]) {
    const prompt = `dur-hook-${n}`;
    const reply = `FINAL_DUR_${mainReplies + 1}`;
    const rowOf = (text, marker) => text.split('\n').findLastIndex(l => l.includes(marker));
    const under = (text, marker) => text.slice(text.lastIndexOf(marker));
    const requestsBefore = mainReplies;
    await submit(prompt);
    // The first turn of a session has no tip, and its content does not fill the screen.
    if (n > 1) {
      await sleep(500);
      const submitted = save(`hook-submit-${n}`);
      assert(mainReplies === requestsBefore && under(submitted, prompt).includes('Tip:'), 'tip was missing while the UserPromptSubmit hook ran');
      await sleep(1000);
    }
    const spinning = save(`hook-spinning-${n}`);
    const streaming = await wait(`hook-streaming-${n}`, s => s.includes(reply));
    assert(!/running stop hook| · done /i.test(under(streaming, reply)), 'missed the streaming reply');
    if (n > 1) assert(rowOf(streaming, prompt) <= rowOf(spinning, prompt), `prompt dropped from row ${rowOf(spinning, prompt)} to ${rowOf(streaming, prompt)} when the reply started`);
    const waiting = await wait(`hook-running-${n}`, s => /running stop hook/i.test(under(s, reply)));
    assert(!under(waiting, reply).includes('Tip:'), 'spinner showed a tip under a finished reply');
    const done = await wait(`hook-done-${n}`, s => durationLineAfter(s, reply));
    assert(rowOf(done, reply) === rowOf(waiting, reply), `reply moved from row ${rowOf(waiting, reply)} to ${rowOf(done, reply)} when the turn ended`);
  }

  console.log(JSON.stringify({ result: 'pass', dir, steps, persistedTurnDuration: turnDurationCount() }, null, 1));
} catch (e) {
  exit = 1;
  console.error(e.message);
  console.error(JSON.stringify({ result: 'fail', dir, steps, persistedTurnDuration: turnDurationCount() }, null, 1));
} finally {
  try { tmux('kill-server'); } catch {}
  server.close();
}
process.exit(exit);
