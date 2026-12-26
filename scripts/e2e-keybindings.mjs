#!/usr/bin/env bun
// keybindings.json end to end: real CLI in tmux, no model call.
// bun run build && bun scripts/e2e-keybindings.mjs [--entry dist/cli]
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const entryFlag = process.argv.indexOf('--entry');
const entry = entryFlag < 0 ? join(root, 'bin/noa.js') : resolve(process.argv[entryFlag + 1]);
const dir = join(realpathSync(tmpdir()), `noa-keys-e2e-${process.pid}`);
const cwd = join(dir, 'workspace');
const config = join(dir, 'config');
for (const path of [cwd, config, join(dir, 'home')]) mkdirSync(path, { recursive: true });

const key = ['e2e', 'local', 'key', '0'.repeat(20)].join('-');
const state = JSON.stringify({
  hasCompletedOnboarding: true, theme: 'dark', lastOnboardingVersion: '999.0.0',
  customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] },
  projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, allowedTools: [] } },
});
for (const name of ['.claude.json', '.config.json']) writeFileSync(join(config, name), state);
const bind = bindings => writeFileSync(join(config, 'keybindings.json'), JSON.stringify({ bindings: [{ context: 'Chat', bindings }] }));
const env = {
  HOME: join(dir, 'home'), PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'en_US.UTF-8',
  NOA_CONFIG_DIR: config, NOA_CLAUDE_CONFIG_DIR: config, CLAUDE_CONFIG_DIR: config,
  ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
};

const socket = `noa-keys-${process.pid}`;
const tmux = (...args) => execFileSync('tmux', ['-L', socket, ...args], { encoding: 'utf8' });
const screen = () => tmux('capture-pane', '-p', '-J', '-t', 'ui').replaceAll('\u00a0', ' ');
const prompt = () => screen().split(/^─{20,}.*$/m).at(-2)?.trim();
const keys = (...args) => tmux('send-keys', '-t', 'ui', ...args);
const steps = [];
async function until(name, read, matches) {
  const deadline = Date.now() + 15000;
  while (!matches(read())) {
    if (Date.now() > deadline) throw Error(`Timeout: ${name}\n${screen()}`);
    await Bun.sleep(100);
  }
  steps.push(name);
}
const quote = s => `'${String(s).replaceAll("'", "'\\''")}'`;
async function start(flags = '') {
  const command = [...Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`), entry.endsWith('.js') ? `bun ${quote(entry)}` : quote(entry), '--model claude-haiku-5-5', flags];
  tmux('new-session', '-d', '-s', 'ui', '-x', '160', '-y', '40', '-c', cwd, `env -i ${command.join(' ')}`);
  await until(`startup ${flags}`.trim(), screen, s => /\? for shortcuts|shift\+tab/.test(s));
  await Bun.sleep(800);
}
/** Whether pressing `chord` stashes (empties) the draft. */
async function stashes(name, chord, expected) {
  keys('-l', 'draft');
  await until(`${name}: typed`, prompt, p => p === '❯ draft');
  keys(chord);
  await Bun.sleep(700);
  const emptied = prompt() !== '❯ draft';
  if (emptied !== expected) throw Error(`${name}: ${chord} ${emptied ? 'stashed' : 'did not stash'} the draft\n${screen()}`);
  steps.push(name);
  keys(emptied ? chord : 'C-u');
  await Bun.sleep(300);
  if (emptied) keys('C-u');
  await until(`${name}: cleared`, prompt, p => p === '❯');
}

let exit = 0;
try {
  bind({ 'ctrl+y': 'chat:stash', 'ctrl+s': null });
  await start();
  await stashes('custom key runs the action', 'C-y', true);
  await stashes('null unbinds the default', 'C-s', false);
  bind({});
  await Bun.sleep(3000);
  await stashes('a saved change applies without a restart', 'C-s', true);
  tmux('kill-server');

  bind({ 'ctrl+s': null });
  await start('--safe-mode');
  await stashes('safe mode ignores the file', 'C-s', true);
} catch (error) {
  exit = 1;
  console.error(error.message);
} finally {
  try { tmux('kill-server'); } catch {}
  rmSync(dir, { recursive: true, force: true });
}
console.log(JSON.stringify({ entry, steps, exit }, null, 2));
process.exit(exit);
