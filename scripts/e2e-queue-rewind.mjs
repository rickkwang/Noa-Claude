#!/usr/bin/env bun
// Recalling queued prompts, and the permission mode after a rewind: real CLI + local Messages API fixture + tmux.
// bun run compile && bun scripts/e2e-queue-rewind.mjs [--entry dist/cli] [--case queue|esc|rewind|auto|imports|memory]
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const root = resolve(import.meta.dir, '..');
const flag = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const entry = resolve(flag('--entry') ?? join(root, 'dist/cli'));
const top = join(realpathSync(tmpdir()), `noa-queue-e2e-${process.pid}`);
const socket = `noa-queue-${process.pid}`;
const quote = s => `'${String(s).replaceAll("'", "'\\''")}'`;
const key = ['e2e', 'local', 'key', '0'.repeat(20)].join('-');

// A prompt containing HOLD keeps its turn running until release().
const held = new Set();
let sent = [], classified = 0, release = () => {};
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || '{}');
  if (body.tools?.length) {
    const last = body.messages.at(-1).content;
    const text = JSON.stringify(last);
    sent.push({ text, all: JSON.stringify(body.messages), images: body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'image').length });
    const hold = text.match(/HOLD \w+/g)?.at(-1);
    if (hold && !held.has(hold)) await new Promise(done => { held.add(hold); release = done; });
  }
  else if (/PROBE_COMMAND/.test(raw) && /classifier/i.test(raw)) classified++;
  const runs = body.tools?.length && /RUN_PROBE/.test(JSON.stringify(body.messages.at(-1))) && !/"tool_result"/.test(JSON.stringify(body.messages.at(-1)));
  const block = runs ? { type: 'tool_use', id: `run_${sent.length}`, name: 'Bash', input: { command: 'python3 -c "print(1)" PROBE_COMMAND', description: 'Probe' } } : { type: 'text', text: 'REPLY' };
  const message = { id: `msg_${Math.random()}`, type: 'message', role: 'assistant', model: body.model, content: [block],
    stop_reason: runs ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 2 } };
  if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(message)); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  emit('message_start', { message: { ...message, content: [], stop_reason: null } });
  emit('content_block_start', { index: 0, content_block: runs ? { ...block, input: {} } : { type: 'text', text: '' } });
  emit('content_block_delta', { index: 0, delta: runs ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: 'REPLY' } });
  emit('content_block_stop', { index: 0 });
  emit('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 2 } });
  emit('message_stop', {});
  res.end();
});
await new Promise(done => server.listen(0, '127.0.0.1', done));

const tmux = (...args) => execFileSync('tmux', ['-L', socket, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const screen = () => tmux('capture-pane', '-p', '-J', '-t', 'ui').replaceAll('\u00a0', ' ');
const prompt = () => screen().split(/^─{20,}.*$/m).at(-2)?.trim().split('\n').map(line => line.trim()).join('\n');
const keys = (...args) => tmux('send-keys', '-t', 'ui', ...args);
const empty = s => s === '❯' || s === '❯ Press up to edit queued messages';
const steps = [];
async function until(name, read, expected) {
  const matches = value => (typeof expected === 'function' ? expected(value) : value === expected);
  const deadline = Date.now() + 15000;
  while (!matches(read())) {
    if (Date.now() > deadline) throw Error(`Timeout: ${name}\n${screen()}`);
    await Bun.sleep(100);
  }
  steps.push(name);
}
async function submit(text) {
  keys('-l', text);
  await until(`typed ${text}`, prompt, s => s?.endsWith(text));
  await Bun.sleep(300);
  keys('Enter');
  await until(`submitted ${text}`, prompt, empty);
}
function workspace(name, settings = {}) {
  const cwd = join(top, name, 'workspace'), config = join(top, name, 'config'), home = join(top, name, 'home');
  for (const path of [cwd, config, home]) mkdirSync(path, { recursive: true });
  const state = JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', lastOnboardingVersion: '999.0.0',
    customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] },
    projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, allowedTools: [] } } });
  for (const file of ['.claude.json', '.config.json']) writeFileSync(join(config, file), state);
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ skipDangerousModePermissionPrompt: true, skipAutoPermissionPrompt: true, ...settings }));
  return { cwd, config, home };
}
async function start({ cwd, config, home }, args, ready = s => /\? for shortcuts|shift\+tab/.test(s)) {
  try { tmux('kill-server'); } catch {}
  await Bun.sleep(500);
  const env = { HOME: home, PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'en_US.UTF-8', CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config,
    ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' };
  tmux('new-session', '-d', '-s', 'ui', '-x', '200', '-y', '45', '-c', cwd,
    `env -i ${Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')} ${quote(entry)} --model claude-haiku-5-5 ${args}`);
  await until(`started ${args}`, screen, ready);
  await Bun.sleep(800);
}

const mode = () => /bypass permissions on/.test(screen()) ? 'bypass' : /plan mode on/.test(screen()) ? 'plan' : /accept edits on/.test(screen()) ? 'accept' : /auto mode on/.test(screen()) ? 'auto' : 'default';
const cycleTo = async wanted => { for (let i = 0; i < 6 && mode() !== wanted; i++) { keys('BTab'); await Bun.sleep(500); } await until(`mode ${wanted}`, mode, wanted); };
const rewindTo = async text => {
  keys('-l', '/rewind'); await Bun.sleep(400); keys('Enter');
  await until('rewind list', screen, s => /Rewind/.test(s) && s.includes(text));
  for (let i = 0; i < 10 && !screen().split('\n').some(line => /❯/.test(line) && line.includes(text)); i++) { keys('Up'); await Bun.sleep(250); }
  keys('Enter');
  await until('rewind options', screen, s => /Restore conversation/.test(s));
  await Bun.sleep(300);
  keys('Enter');
  await until(`rewound to ${text}`, prompt, s => s?.includes(text));
  await Bun.sleep(500); // the picker still has the keyboard for a moment
  keys('C-u'); await until('draft cleared', prompt, empty);
  await Bun.sleep(500);
};
const ask = async text => { await submit(text); await until(`${text} answered`, () => sent.at(-1).text.includes(text), true); await Bun.sleep(700); };

const cases = {
  async queue() {
    const place = workspace('queue');
    const shot = join(top, 'queue', 'shot.png');
    await sharp({ create: { width: 60, height: 40, channels: 3, background: '#c03020' } }).png().toFile(shot);
    await start(place, '');
    const hold = async name => { await submit(`HOLD ${name}`); await until(`${name} running`, () => sent.at(-1)?.text.includes(`HOLD ${name}`), true); };
    const received = text => () => sent.findLast(r => r.text.includes(text));

    await hold('one');
    await submit('/clear'); await submit('fix the bug');
    keys('Up');
    await until('message recalled without the command', prompt, '❯ fix the bug');
    keys('Enter'); await until('queued again', prompt, empty);
    release();
    await until('command ran alone, then the message', received('fix the bug'), r => r && !r.all.includes('HOLD one'));

    await hold('two');
    await submit('do this first'); await submit('/clear');
    keys('Up');
    await until('command recalled alone', prompt, '❯ /clear');
    keys('Enter'); await until('command queued again', prompt, empty);
    release();
    await until('earlier message kept', received('do this first'), r => r?.all.includes('HOLD two'));
    await Bun.sleep(1000);

    await hold('three');
    await submit('/clear'); await submit('part one'); await submit('part two');
    keys('-l', 'part three');
    await until('draft typed', prompt, '❯ part three');
    // The first Up only moves the cursor to the start of the draft.
    for (let i = 0; i < 3 && prompt() === '❯ part three'; i++) { keys('Up'); await Bun.sleep(400); }
    await until('plain messages joined with the draft', prompt, '❯ part one\npart two\npart three');
    keys('Enter'); await until('joined message queued', prompt, empty);
    release();
    await until('joined message sent', received('part one'), r => r && /part one\\npart two\\npart three/.test(r.text) && !r.all.includes('HOLD three'));

    await hold('four');
    await submit('/clear');
    tmux('set-buffer', shot); tmux('paste-buffer', '-p', '-t', 'ui');
    await until('image pasted', prompt, s => /\[Image #\d+\]/.test(s ?? ''));
    keys('Enter'); await until('image queued', prompt, empty);
    keys('Up');
    await until('image recalled', prompt, s => /^❯ \[Image #\d+\]$/.test(s ?? ''));
    keys('Enter'); await until('image queued again', prompt, empty);
    release();
    await until('image sent', () => sent.at(-1).images, 1);

    await hold('five');
    await submit('waiting message');
    keys('-l', '/clear'); await until('command draft typed', prompt, '❯ /clear');
    keys('Escape'); await Bun.sleep(300); // close the command menu
    release();
    await until('queued message not merged into a command draft', received('waiting message'), r => r && !/clear\\nwaiting|waiting message\\n\/clear/.test(r.text));
    await until('command draft kept', prompt, '❯ /clear');
  },
  async esc() {
    await start(workspace('esc'), '');
    const hold = async name => { await submit(`HOLD ${name}`); await until(`${name} running`, () => sent.at(-1)?.text.includes(`HOLD ${name}`), true); };
    const received = text => () => sent.findLast(r => r.text.includes(text));
    const quiet = async name => { const count = sent.length; await Bun.sleep(1500); if (sent.length !== count) throw Error(`${name}: a queued item ran before anything was submitted`); steps.push(name); };

    await hold('one');
    await submit('/clear'); await submit('fix the bug');
    keys('Escape');
    await until('message recalled', prompt, '❯ fix the bug');
    await quiet('command waits');
    keys('Enter');
    await until('command ran before the message queued behind it', received('fix the bug'), r => r && !r.all.includes('HOLD one'));
    await Bun.sleep(1000);
    if (/❯ \/clear/.test(screen().split('fix the bug').at(-1))) throw Error(`the command ran again\n${screen()}`);

    await hold('two');
    await submit('do this first'); await submit('/clear');
    keys('Escape');
    await until('command recalled', prompt, '❯ /clear');
    await quiet('message waits');
    keys('Enter');
    await until('message ran before the command queued behind it', received('do this first'), r => r?.all.includes('HOLD two'));
    await until('command ran last', () => screen().includes('HOLD two'), false);

    await hold('three');
    await submit('/clear');
    keys('-l', 'my draft'); await until('draft typed', prompt, '❯ my draft');
    keys('Escape');
    await until('turn stopped', screen, s => /Interrupted|interrupted/.test(s));
    await until('draft kept', prompt, '❯ my draft');
    await quiet('command waits behind the draft');
    keys('Escape'); await Bun.sleep(200); keys('Escape');
    await until('Esc still clears the draft', prompt, empty);
    await Bun.sleep(1200);
    keys('Escape');
    await until('Esc then recalls the command', prompt, '❯ /clear');
    await quiet('nothing ran');
    // The first press closes the command menu.
    for (let i = 0; i < 4 && !empty(prompt()); i++) { keys('Escape'); await Bun.sleep(200); }
    await until('command draft cleared', prompt, empty);
    await Bun.sleep(1200);

    await hold('four');
    await submit('later message');
    keys('-l', '/cost'); await until('command draft typed', prompt, '❯ /cost');
    keys('Escape'); await Bun.sleep(400); // closes the command menu
    keys('Escape');
    await until('stopped with a command draft', screen, s => (s.match(/nterrupted/g) ?? []).length >= 1 && !/esc to interrupt/.test(s));
    await until('command draft kept', prompt, '❯ /cost');
    await quiet('message waits');
    for (let i = 0; i < 4 && !empty(prompt()); i++) { keys('Escape'); await Bun.sleep(200); }
    await until('command draft cleared by Esc', prompt, empty);
    await Bun.sleep(1200);
    keys('Escape');
    await until('message recalled after that', prompt, '❯ later message');
  },
  async auto() {
    // An allow rule this broad must be set aside whenever auto mode is on.
    await start(workspace('auto', { permissions: { allow: ['Bash(*)'] } }), '--permission-mode auto');
    await until('starts in auto', mode, 'auto');
    await ask('sent in auto');
    await cycleTo('default');
    await ask('sent in default');
    await rewindTo('sent in auto');
    await until('auto prompt restores auto mode', mode, 'auto');
    classified = 0;
    await submit('RUN_PROBE');
    await until('the classifier judged the command, not the rule', () => classified > 0, true);
  },
  async memory() {
    const place = workspace('memory');
    const folder = join(place.config, 'projects', place.cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
    mkdirSync(folder, { recursive: true });
    const shown = () => /MEMORY\.md is only partly loaded/.test(screen());
    const check = async (name, text, expected, settings = {}) => {
      writeFileSync(join(folder, 'MEMORY.md'), text);
      writeFileSync(join(place.config, 'settings.json'), JSON.stringify({ skipAutoPermissionPrompt: true, ...settings }));
      await start(place, '');
      await until(`${name}: startup`, shown, expected);
      keys('-l', '/clear'); await Bun.sleep(400); keys('Enter'); await Bun.sleep(800);
      tmux('clear-history', '-t', 'ui');
      keys('-l', '/status'); await Bun.sleep(400); keys('Enter');
      await until(`${name}: status open`, screen, s => /Session ID|Version:/.test(s));
      await Bun.sleep(1500);
      const tab = screen().slice(screen().search(/Session ID|Version:/));
      if (/partly loaded/.test(tab) !== expected) throw Error(`${name}: /status\n${screen()}`);
    };
    await check('too many lines', '- entry\n'.repeat(250), true);
    await check('too many bytes', `${'- '.padEnd(300, 'x')}\n`.repeat(100), true);
    await check('under the limit', '- entry\n'.repeat(150), false);
    await check('auto memory off', '- entry\n'.repeat(250), false, { autoMemoryEnabled: false });
  },
  async rewind() {
    const place = workspace('rewind');
    await start(place, '--dangerously-skip-permissions');
    await until('starts in bypass', mode, 'bypass');
    await ask('sent in bypass');
    await cycleTo('plan'); await ask('sent in plan');
    await cycleTo('default'); await ask('sent in default');

    await start(place, '--continue --permission-mode default --allow-dangerously-skip-permissions');
    await ask('sent after resume');
    await cycleTo('accept');
    await rewindTo('sent after resume');
    await until('prompt from this run restores its mode', mode, 'default');
    await rewindTo('sent in plan');
    await until('plan prompt turns plan on', mode, 'plan');
    await cycleTo('default');
    await rewindTo('sent in bypass');
    await until('resumed bypass prompt keeps the mode', mode, 'default');

    await cycleTo('bypass'); await ask('before the branch');
    await cycleTo('default'); await ask('still before the branch');
    await submit('/branch'); await until('branched', screen, s => /[Bb]ranched/.test(s));
    await Bun.sleep(1000);
    await cycleTo('default');
    await rewindTo('before the branch');
    await until('branched bypass prompt keeps the mode', mode, 'default');
  },
  async imports() {
    const place = workspace('imports');
    const outside = join(top, 'imports', 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'linked.md'), 'EXTERNAL');
    symlinkSync(outside, join(place.cwd, 'lnk'));
    writeFileSync(join(place.cwd, 'CLAUDE.md'), '@lnk/linked.md\n');
    await start(place, '', s => /Allow external CLAUDE\.md file imports|\? for shortcuts|shift\+tab/.test(s));
    await until('approval names the linked file', screen, s => /Allow external/.test(s) && s.includes(join(outside, 'linked.md')));
  },
};

let exit = 0;
for (const [name, run] of Object.entries(cases)) {
  if (flag('--case') && flag('--case') !== name) continue;
  steps.length = 0; sent = []; held.clear();
  try { await run(); console.log(`PASS ${name} (${steps.length} checks)`); }
  catch (error) { exit = 1; console.log(`FAIL ${name}: ${error.message}`); }
  release();
}
try { tmux('kill-server'); } catch {}
server.close(); server.closeAllConnections();
await Bun.sleep(1500);
if (exit === 0) rmSync(top, { recursive: true, force: true }); else console.log(`kept: ${top}`);
process.exit(exit);
