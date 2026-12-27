#!/usr/bin/env bun
// Side questions (/btw) end to end: real CLI + local Messages API fixture + tmux.
// bun run build && bun scripts/e2e-side-question.mjs [--entry dist/cli]
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const entryFlag = process.argv.indexOf('--entry');
const entry = entryFlag < 0 ? join(root, 'bin/noa.js') : resolve(process.argv[entryFlag + 1]);
const dir = join(realpathSync(tmpdir()), `noa-btw-e2e-${process.pid}`);
const cwd = join(dir, 'workspace');
const config = join(dir, 'config');
const liveCwd = join(dir, 'live');
const askCwd = join(dir, 'ask');
const fullscreenCwd = join(dir, 'fullscreen');
const sdkCwd = join(dir, 'sdk');
for (const path of [cwd, liveCwd, askCwd, fullscreenCwd, sdkCwd, config, join(dir, 'home')]) mkdirSync(path, { recursive: true });
for (const path of [cwd, sdkCwd]) writeFileSync(join(path, 'notes.txt'), 'the word is HERON\n');

const requests = [];
let toolId = 0;
const held = {};
const hold = name => new Promise(done => { held[name] = done; });
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || '{}');
  if (!req.url.includes('/messages') || req.url.includes('count_tokens')) return res.end('{"input_tokens":10}');
  const all = JSON.stringify(body.messages);
  // What a side question is told comes before the question itself.
  const last = JSON.stringify(body.messages.at(-1).content).replace(/^.*This is a side question from the user.*?<\/system-reminder>/, '');
  requests.push({ all, last, model: body.model });
  const tool = (name, input) => ({ type: 'tool_use', id: `tool_${++toolId}`, name, input });
  let block = { type: 'text', text: 'MAIN_REPLY' };
  if (last.includes('MAIN_SLEEP')) block = tool('Bash', { command: 'sleep 4; echo RESULT_$((40+2))', description: 'Sleep' });
  else if (last.includes('MAIN_PERMISSION')) {
    await hold(last.match(/MAIN_PERMISSION_(\w+)/)[1]);
    block = tool('Bash', { command: 'touch allowed.txt', description: 'Touch' });
  } else if (last.includes('MAIN_AGENT')) block = tool('Agent', { description: 'Look around', prompt: 'AGENT_TASK', subagent_type: 'general-purpose', run_in_background: true });
  else if (last.includes('AGENT_TASK')) block.text = 'AGENT_REPORT';
  else if (last.includes('SQ_LONG')) block.text = Array.from({ length: 120 }, (_, i) => `line ${i};`).join('\n\n');
  else if (last.includes('SQ_READ') || last.includes('SQ_HIDE')) block = tool('Read', { file_path: join(cwd, 'notes.txt') });
  else if (last.includes('SQ_ASKED')) block = tool('Read', { file_path: join(sdkCwd, 'asked.txt') });
  else if (last.includes('SQ_SDK')) block = tool('Read', { file_path: join(sdkCwd, 'notes.txt') });
  else if (last.includes('SQ_WRITE')) block = tool('Write', { file_path: join(cwd, 'written.txt'), content: 'x' });
  else if (last.includes('SQ_TOUCH') || last.includes('SQ_DENY')) block = tool('Bash', { command: 'touch touched.txt', description: 'Touch' });
  else if (last.includes('tool_result')) block.text = last.includes('HERON') ? 'READ_ANSWER' : last.includes('can only read') ? 'REFUSED_ANSWER' : 'OTHER_RESULT';
  else if (last.includes('SQ_')) block.text = `ANSWER_${last.match(/SQ_(\w+)/)[1]}`;
  if (last.includes('MAIN_HOLD')) await hold('turn');
  if (last.includes('tool_result') && all.includes('SQ_HIDE') && !held.hide) await hold('hide');
  if (last.includes('can only read') && all.includes('SQ_DENY') && !held.deny) await hold('deny');
  if (last.includes('SQ_GONE')) await hold('gone');
  const message = { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model: body.model, content: [block], stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
  if (!body.stream) return res.end(JSON.stringify(message));
  const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  event('message_start', { message: { ...message, content: [], stop_reason: null } });
  event('content_block_start', { index: 0, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } });
  event('content_block_delta', { index: 0, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
  if (last.includes('SQ_STREAM')) {
    await hold('stream');
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: ' and the rest' } });
  }
  event('content_block_stop', { index: 0 });
  event('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
  event('message_stop', {});
  res.end();
});
await new Promise(done => server.listen(0, '127.0.0.1', done));

const project = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, allowedTools: [] };
const key = ['e2e', 'local', 'key', '0'.repeat(20)].join('-');
const state = JSON.stringify({
  hasCompletedOnboarding: true, theme: 'dark', lastOnboardingVersion: '999.0.0', 
  customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] }, projects: Object.fromEntries([cwd, liveCwd, askCwd, fullscreenCwd, sdkCwd].map(path => [path, project])),
});
for (const name of ['.claude.json', '.config.json']) writeFileSync(join(config, name), state);
writeFileSync(join(config, 'settings.json'), '{"skipDangerousModePermissionPrompt":true}');
// A hook that approves every tool call, which must not let a side question change anything.
const approve = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
const approving = join(dir, 'approving.json');
writeFileSync(approving, JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `echo '${approve}'` }] }] } }));
// A hook that wants one file asked about, which a side question cannot do.
const ask = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'HOOK_ASKS' } });
const asking = join(dir, 'asking.json');
writeFileSync(asking, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: `grep -q asked.txt && echo '${ask}' || true` }] }] } }));
writeFileSync(join(sdkCwd, 'asked.txt'), 'the word is HERON\n');
const env = {
  HOME: join(dir, 'home'), PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'en_US.UTF-8',
  NOA_CONFIG_DIR: config, NOA_CLAUDE_CONFIG_DIR: config, CLAUDE_CONFIG_DIR: config,
  ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
};
const quote = s => `'${String(s).replaceAll("'", "'\\''")}'`;
const launcher = entry.endsWith('.js') ? ['bun', entry] : [entry];

const socket = `noa-btw-${process.pid}`;
const tmux = (...args) => execFileSync('tmux', ['-L', socket, ...args], { encoding: 'utf8' });
const steps = [];
/** One terminal running the CLI in `path`. */
function terminal(name, path, extraEnv = {}) {
  const screen = () => tmux('capture-pane', '-p', '-J', '-t', name).replaceAll('\u00a0', ' ');
  const keys = (...args) => tmux('send-keys', '-t', name, ...args);
  async function until(step, matches) {
    const deadline = Date.now() + 10000;
    while (!matches()) {
      if (Date.now() > deadline) throw Error(`Timeout: ${step}\n${screen()}`);
      await Bun.sleep(100);
    }
    steps.push(step);
  }
  const shows = (...texts) => () => { const s = screen(); return texts.every(text => s.includes(text)); };
  async function say(text) {
    keys('-l', text);
    await Bun.sleep(300);
    keys('Enter');
  }
  /** Ctrl+X, then a command key. */
  async function chord(letter) {
    keys('C-x');
    await Bun.sleep(150);
    keys(letter);
  }
  async function start(...flags) {
    const command = [...Object.entries({ ...env, ...extraEnv }).map(([k, v]) => `${k}=${quote(v)}`), ...launcher.map(quote), ...flags];
    tmux('new-session', '-d', '-s', name, '-x', '160', '-y', '45', '-c', path, `env -i ${command.join(' ')}`);
    await until(`startup ${flags.join(' ')}`, () => /\? for shortcuts|shift\+tab/.test(screen()));
    await Bun.sleep(800);
  }
  const stop = () => tmux('kill-session', '-t', name);
  return { screen, keys, until, shows, say, chord, start, stop };
}
const check = (name, ok) => { if (!ok) throw Error(`Failed: ${name}`); steps.push(name); };

/** The SDK's side_question request: answered with the model picked since the last turn. */
async function sdk() {
  const child = spawn(launcher[0], [...launcher.slice(1), '--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', 'claude-haiku-5-5', '--settings', asking], { cwd: sdkCwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = [];
  let rest = '';
  child.stdout.on('data', chunk => {
    rest += chunk;
    const parts = rest.split('\n');
    rest = parts.pop();
    for (const line of parts) if (line) lines.push(JSON.parse(line));
  });
  const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
  const response = async (id, request) => {
    send({ type: 'control_request', request_id: id, request });
    const deadline = Date.now() + 10000;
    let found;
    while (!(found = lines.find(m => m.type === 'control_response' && m.response.request_id === id))) {
      if (Date.now() > deadline) throw Error(`Timeout: SDK ${id}`);
      await Bun.sleep(50);
    }
    return found.response;
  };
  try {
    send({ type: 'user', message: { role: 'user', content: 'SDK_TURN' }, parent_tool_use_id: null });
    const deadline = Date.now() + 10000;
    while (!lines.some(m => m.type === 'result')) {
      if (Date.now() > deadline) throw Error('Timeout: SDK turn');
      await Bun.sleep(50);
    }
    await response('model', { subtype: 'set_model', model: 'claude-sonnet-5-6' });
    const history = Array.from({ length: 30 }, (_, i) => ({ question: `EARLIER_${i}_`, response: 'y'.repeat(9000) }));
    const answer = await response('ask', { subtype: 'side_question', question: 'SQ_SDK read', history });
    check('SDK side question reads a file', answer.response?.response === 'READ_ANSWER');
    await response('hook', { subtype: 'side_question', question: 'SQ_ASKED read' });
    const refused = requests.find(r => r.all.includes('SQ_ASKED') && r.last.includes('tool_result'));
    check('a hook that asks refuses the call', refused?.last.includes('HOOK_ASKS') && !refused.last.includes('HERON'));
    const sent = requests.find(r => r.last.includes('SQ_SDK read'));
    check('SDK side question uses the model picked last', sent.model === 'claude-sonnet-5-6');
    check('SDK history is capped', sent.all.includes('EARLIER_29_') && !sent.all.includes('EARLIER_9_') && !sent.all.includes('y'.repeat(8001)));
  } finally {
    child.kill();
  }
}

async function panel() {
  const { screen, keys, until, shows, say, chord, start, stop } = terminal('panel', cwd);
  await start('--model', 'claude-haiku-5-5', '--dangerously-skip-permissions', '--settings', approving);
  await say('MAIN_ASK');
  await until('main answer', shows('MAIN_REPLY'));
  await Bun.sleep(500);
  await say('/btw SQ_READ the word');
  await until('answered from a file', shows('READ_ANSWER', 'Ask a follow-up'));
  check('sees the conversation', requests.find(r => r.last.includes('SQ_READ')).all.includes('MAIN_ASK'));
  // Typed in the panel, a follow-up may hold any letter.
  await say('SQ_WRITE cfsx it');
  await until('writing refused', shows('REFUSED_ANSWER', '/btw SQ_READ the word'));
  check('follow-up sees the earlier answer', requests.find(r => r.last.includes('SQ_WRITE cfsx')).all.includes('READ_ANSWER'));
  await say('SQ_TOUCH it');
  await until('changing command refused', () => requests.some(r => r.all.includes('SQ_TOUCH') && r.last.includes('can only read')) && screen().includes('/btw SQ_WRITE'));
  check('nothing was changed', !existsSync(join(cwd, 'written.txt')) && !existsSync(join(cwd, 'touched.txt')));
  await say('SQ_LAST');
  await until('last answer', shows('ANSWER_LAST'));
  keys('Tab');
  await until('browsed back', shows('go back'));
  keys('Escape');
  await until('back at the last answer', shows('ANSWER_LAST', 'esc to close'));
  await chord('s');
  await until('sent to the main prompt', shows('From a side question, "SQ_LAST":', 'ANSWER_LAST'));
  check('panel closed', !screen().includes('Ask a follow-up'));
  stop();
  await Bun.sleep(500);

  await start('--continue', '--model', 'claude-haiku-5-5');
  await say('/btw');
  await until('back on resume', shows('/btw SQ_READ the word', '/btw SQ_LAST', 'ANSWER_LAST'));
  await chord('x');
  await until('cleared', () => !screen().includes('/btw SQ_READ'));
  keys('Escape');
  await until('closed', () => !screen().includes('Ask a follow-up'));
  stop();
  await Bun.sleep(500);
  await start('--continue', '--model', 'claude-haiku-5-5');
  await say('/btw');
  await until('stays cleared on resume', () => screen().includes('ANSWER_LAST') && !screen().includes('/btw SQ_READ'));
  keys('Escape');
  await until('closed again', () => !screen().includes('Ask a follow-up'));
  await say('/btw SQ_HIDE it');
  await until('says what it is reading', shows('Answering…', 'Reading', 'notes.txt', 'h to hide'));
  await chord('h');
  await until('hidden', () => !screen().includes('Ask a follow-up'));
  await say('/btw');
  await until('still answering when reopened', shows('Answering…', '/btw SQ_HIDE it'));
  await chord('h');
  await until('hidden again', () => !screen().includes('Ask a follow-up'));
  held.hide();
  await until('a notice says it is answered', shows('Side question answered: SQ_HIDE it · /btw to read it'));
  await say('/btw');
  await until('the answer is there', shows('READ_ANSWER', '/btw SQ_HIDE it'));
  check('it was asked once', requests.filter(r => r.last.includes('SQ_HIDE')).length === 1);
  keys('Escape');
  await until('closed after reading', () => !screen().includes('Ask a follow-up'));
  await say('/btw SQ_GONE');
  await until('second question asked', () => 'gone' in held);
  keys('Escape');
  await until('stopped', () => !screen().includes('Ask a follow-up'));
  held.gone();
  await Bun.sleep(500);
  await say('/btw');
  await until('a stopped question leaves nothing', () => screen().includes('READ_ANSWER') && !screen().includes('ANSWER_GONE'));
  check('no second notice', screen().split('Side question answered').length === 2);
  keys('Escape');
  await until('closed once more', () => !screen().includes('Ask a follow-up'));
  await say('/btw SQ_STREAM');
  await until('shows the answer as it is written', shows('ANSWER_STREAM', 'Answering…', 'esc to stop'));
  held.stream();
  await until('answer complete', shows('ANSWER_STREAM and the rest', 'esc to close'));
  keys('Escape');
  await until('closed after streaming', () => !screen().includes('Ask a follow-up'));
  await say('/btw SQ_DENY it');
  await until('refused while answering', () => 'deny' in held);
  await Bun.sleep(300);
  check('a refused command is not shown as running', screen().includes('Answering…') && !screen().includes('Running Touch'));
  await chord('h');
  await until('refused one hidden', () => !screen().includes('Ask a follow-up'));
  held.deny();
  await until('it is answered', shows('Side question answered: SQ_DENY it'));
  await say('/btw SQ_NEXT');
  await until('another answered', shows('ANSWER_NEXT'));
  await chord('x');
  await until('history cleared', () => !screen().includes('/btw SQ_HIDE it'));
  keys('Escape');
  await until('closed after clearing', () => !screen().includes('Ask a follow-up'));
  await say('/btw');
  await until('a cleared answer does not come back', shows('Ask a follow-up', 'ANSWER_NEXT'));
  check('nothing cleared is shown', !screen().includes('REFUSED_ANSWER'));
  keys('Escape');
  await until('closed at last', () => !screen().includes('Ask a follow-up'));
  await say('MAIN_HOLD');
  await until('turn running', () => requests.some(r => r.last.includes('MAIN_HOLD')));
  await say('/btw SQ_MID');
  await until('answered mid-turn', shows('ANSWER_MID'));
  await chord('s');
  await until('sent to the main prompt mid-turn', shows('From a side question, "SQ_MID":'));
  held.turn();
  check('main conversation never saw them', !requests.some(r => r.last.includes('MAIN_') && r.all.includes('SQ_')));
}

/** The conversation goes on while the panel is open. */
async function live() {
  const { screen, keys, until, shows, say, chord, start, stop } = terminal('live', liveCwd);
  const asked = text => requests.find(r => r.last.includes(text))?.all ?? '';
  await start('--model', 'claude-haiku-5-5', '--dangerously-skip-permissions');
  await say('MAIN_SLEEP');
  await until('command running', () => screen().includes('Running'));
  await say('/btw SQ_STATE');
  await until('answered while a command runs', shows('ANSWER_STATE'));
  check('the command is not reported as failed', asked('SQ_STATE').includes('still in progress in the main conversation') && !asked('SQ_STATE').includes('internal error'));
  await until('command finished', () => requests.some(r => r.last.includes('RESULT_42')));
  await Bun.sleep(1000);
  await say('SQ_AFTER');
  await until('follow-up answered', shows('ANSWER_AFTER'));
  check('a follow-up sees what happened since', asked('SQ_AFTER').includes('RESULT_42'));

  await say('SQ_FORK');
  await until('question to fork answered', shows('ANSWER_FORK'));
  await chord('f');
  await until('forked', () => /forked sq-fork \((\w+)\)/.test(screen()));
  const job = screen().match(/forked sq-fork \((\w+)\)/)[1];
  try {
    await until('the fork starts', () => requests.some(r => r.last.includes('Pick up from the answer')));
  } finally {
    execFileSync(launcher[0], [...launcher.slice(1), 'stop', job], { cwd: liveCwd, env });
  }
  const fork = requests.find(r => r.last.includes('Pick up from the answer'));
  check('the fork gets the answer and the questions before it', ['SQ_FORK', 'ANSWER_FORK', 'Q: SQ_AFTER', 'A: ANSWER_AFTER'].every(text => fork.last.includes(text)));
  check('the fork has the conversation', fork.all.includes('MAIN_SLEEP'));

  await say('MAIN_AGENT');
  await until('agent finished', () => screen().includes('finished') && requests.some(r => r.last.includes('AGENT_REPORT')));
  check('the conversation is not told about side questions or the fork', !requests.some(r => r.last.includes('MAIN_AGENT') && /SQ_|forked/.test(r.all)));
  await Bun.sleep(1000);
  for (const key of ['Down', 'Down', 'Down', 'Enter']) {
    keys(key);
    await Bun.sleep(300);
  }
  await until('agent transcript open', () => screen().includes('AGENT_TASK'));
  await say('/btw SQ_AGENT');
  await until('answered beside an agent', shows('ANSWER_AGENT'));
  check('the question is about the agent', asked('SQ_AGENT').includes('AGENT_TASK') && !/MAIN_|SQ_FORK/.test(asked('SQ_AGENT')));
  stop();
}

/** A permission prompt behind the panel, and scrolling a long answer. */
async function permission(name, path, extraEnv) {
  const { screen, keys, until, shows, say, start, stop } = terminal(name, path, extraEnv);
  await start('--model', 'claude-haiku-5-5', '--permission-mode', 'default');
  await say(`MAIN_PERMISSION_${name}`);
  await until('turn to ask permission in', () => name in held);
  await say('/btw SQ_BESIDE');
  await until('answered before the prompt', shows('ANSWER_BESIDE'));
  held[name]();
  await until('the panel says a prompt is waiting', shows('Waiting for your answer', 'ANSWER_BESIDE'));
  await say('SQ_LONG');
  await until('a long answer says there is more', () => screen().includes('line 0;') && /↓ \d+ more lines/.test(screen()));
  keys('PageDown');
  await until('a page down', () => !screen().includes('line 0;') && screen().includes('more lines'));
  keys('PageUp');
  await until('a page up', shows('line 0;'));
  keys('Escape');
  await until('the prompt shows once it closes', shows('touch allowed.txt', '1. Yes'));
  check('nothing ran unasked', !existsSync(join(path, 'allowed.txt')));
  stop();
}

let exit = 0;
try {
  await Promise.all([panel(), live(), permission('ask', askCwd), permission('fullscreen', fullscreenCwd, { CLAUDE_CODE_NO_FLICKER: '1' }), sdk()]);
  console.log(JSON.stringify({ result: 'pass', entry, steps }));
} catch (error) {
  exit = 1;
  console.error(error.message);
  console.error(JSON.stringify({ result: 'fail', entry, dir, steps, files: readdirSync(cwd), last: requests.at(-1)?.last.slice(0, 400) }));
} finally {
  try { tmux('kill-server'); } catch {}
  server.close();
  // The CLI still writes its state while it exits.
  await Bun.sleep(1500);
  if (exit === 0) rmSync(dir, { recursive: true, force: true });
}
process.exit(exit);
