#!/usr/bin/env bun
// Cleared prompts and pasted image paths end to end: real CLI + local Messages API fixture + tmux.
// bun run build && bun scripts/e2e-prompt-drafts.mjs [--entry dist/cli]
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const root = resolve(import.meta.dir, '..');
const entryFlag = process.argv.indexOf('--entry');
const entry = entryFlag < 0 ? join(root, 'bin/noa.js') : resolve(process.argv[entryFlag + 1]);
const dir = join(realpathSync(tmpdir()), `noa-drafts-e2e-${process.pid}`);
const cwd = join(dir, 'workspace');
const config = join(dir, 'config');
for (const path of [cwd, config, join(dir, 'home')]) mkdirSync(path, { recursive: true });
const shot = join(dir, 'shot.png');
await sharp({ create: { width: 60, height: 40, channels: 3, background: '#c03020' } }).png().toFile(shot);

const sentImages = [];
const server = createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const last = JSON.parse(text || '{}').messages?.at(-1)?.content;
  if (Array.isArray(last)) sentImages.push(last.filter(block => block.type === 'image').length);
  res.writeHead(400, { 'content-type': 'application/json' });
  res.end('{"type":"error","error":{"type":"invalid_request_error","message":"fixture"}}');
});
await new Promise(done => server.listen(0, '127.0.0.1', done));

const project = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, allowedTools: [] };
const key = ['e2e', 'local', 'key', '0'.repeat(20)].join('-');
const state = JSON.stringify({
  hasCompletedOnboarding: true, theme: 'dark', lastOnboardingVersion: '999.0.0',
  customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] }, projects: { [cwd]: project },
});
for (const name of ['.claude.json', '.config.json']) writeFileSync(join(config, name), state);
const env = {
  HOME: join(dir, 'home'), PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'en_US.UTF-8',
  NOA_CONFIG_DIR: config, NOA_CLAUDE_CONFIG_DIR: config, CLAUDE_CONFIG_DIR: config,
  ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
};

const socket = `noa-drafts-${process.pid}`;
const tmux = (...args) => execFileSync('tmux', ['-L', socket, ...args], { encoding: 'utf8' });
const screen = () => tmux('capture-pane', '-p', '-J', '-t', 'ui').replaceAll('\u00a0', ' ');
/** The prompt's text with its mode character, between the last two rules. */
const prompt = () => screen().split(/^─{20,}.*$/m).at(-2)?.trim();
const keys = (...args) => tmux('send-keys', '-t', 'ui', ...args);
const paste = text => { tmux('set-buffer', text); tmux('paste-buffer', '-p', '-t', 'ui'); };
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
/** Clear the prompt. A second Ctrl+C within the exit window would quit. */
async function clear(name, left = '❯') {
  await Bun.sleep(900);
  keys('C-c');
  await until(name, prompt, left);
}

const quote = s => `'${String(s).replaceAll("'", "'\\''")}'`;
let exit = 0;
try {
  const command = [...Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`), entry.endsWith('.js') ? `bun ${quote(entry)}` : quote(entry), '--model claude-haiku-5-5'];
  tmux('new-session', '-d', '-s', 'ui', '-x', '240', '-y', '40', '-c', cwd, `env -i ${command.join(' ')}`);
  await until('startup', screen, s => /\? for shortcuts|shift\+tab/.test(s));
  await Bun.sleep(800);

  keys('-l', 'older draft');
  await until('typed', prompt, '❯ older draft');
  await clear('older draft cleared');
  paste(shot);
  await until('image pasted', prompt, s => s?.startsWith('❯ [Image #1]'));
  await clear('image draft cleared');

  // Up brings the last draft back, its image included.
  keys('Up');
  await until('image draft restored', prompt, s => s?.startsWith('❯ [Image #1]'));
  keys('Enter');
  await until('image sent', () => sentImages.some(count => count === 1), true);
  await until('turn ended', prompt, '❯');

  // A dialog in between does not reuse the number of an image in a draft.
  paste(shot);
  await until('second image pasted', prompt, s => s?.startsWith('❯ [Image #2]'));
  await clear('second image cleared');
  keys('-l', '/config');
  await Bun.sleep(300);
  keys('Enter');
  await until('dialog opened', screen, s => /Auto-compact/.test(s));
  for (let i = 0; i < 3 && prompt() !== '❯'; i++) {
    keys('Escape');
    await Bun.sleep(500);
  }
  await until('dialog closed', prompt, '❯');
  for (let i = 0; i < 4 && !prompt()?.startsWith('❯ [Image #2]'); i++) {
    keys('Up');
    await Bun.sleep(400);
  }
  keys('C-e');
  paste(shot);
  await until('third image pasted', prompt, s => /^❯ \[Image #2\] ?\[Image #3\]/.test(s ?? ''));
  keys('Enter');
  // The first turn failed, so its image is sent again with these two.
  await until('both images sent', () => sentImages.some(count => count === 3), true);
  await until('second turn ended', prompt, '❯');

  // Quoted paths are images; a path after a slash command or in a sentence is text.
  paste(`'${shot}' '${shot}'`);
  await until('quoted paths attached', prompt, s => /^❯ \[Image #4\] ?\[Image #5\]/.test(s ?? ''));
  await clear('quoted paths cleared');
  for (const text of [`/review ${shot}`, `${shot} and ${shot}`]) {
    paste(text);
    await until('text kept', prompt, `❯ ${text}`);
    await clear('text cleared');
  }

  // The draft before it is part of the history.
  for (let i = 0; i < 16 && prompt() !== '❯ older draft'; i++) {
    keys('Up');
    await Bun.sleep(400);
  }
  await until('older draft in history', prompt, '❯ older draft');
  await clear('history entry cleared');

  // A shell command keeps a pasted image path as text.
  keys('-l', '!');
  await until('bash mode', prompt, '!');
  paste(shot);
  await until('path kept in bash mode', prompt, `! ${shot}`);
  await clear('command cleared', '!');
  keys('BSpace');
  await until('prompt mode', prompt, '❯');
  keys('Up');
  await until('command restored in bash mode', prompt, `! ${shot}`);
  await clear('command cleared again', '!');
  keys('BSpace');
  await until('prompt mode again', prompt, '❯');

  keys('-l', '/rewind');
  await Bun.sleep(300);
  keys('Enter');
  await until('rewind names the image', screen, s => /Rewind[^]*^\s*\[Image #1\]\s*$/m.test(s) && !s.includes('(no prompt)'));
  console.log(JSON.stringify({ result: 'pass', entry, steps }));
} catch (error) {
  exit = 1;
  console.error(error.message);
  console.error(JSON.stringify({ result: 'fail', entry, dir, steps, sentImages }));
} finally {
  try { tmux('kill-server'); } catch {}
  server.close();
  // The CLI still writes its state while it exits.
  await Bun.sleep(1500);
  if (exit === 0) rmSync(dir, { recursive: true, force: true });
}
process.exit(exit);
