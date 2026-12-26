#!/usr/bin/env bun
// Streamed reply text in the real TUI (tmux) on the main screen, against a scripted Messages API.
// bun run build && bun scripts/e2e-streaming-text.mjs [--entry dist/main.js] [--case <name>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const option = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') ?? join(import.meta.dir, '../dist/main.js'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quote = s => `'${String(s).replaceAll("'", "'\\''")}'`;
const count = (text, part) => text.split(part).length - 1;
const list = Array.from({ length: 60 }, (_, i) => `- entry${i} text`).join('\n');
const table = '| Name | Value |\n|---|---|\n' +
  Array.from({ length: 80 }, (_, i) => `| row${i}. | ${'x'.repeat(i === 70 ? 40 : 5)} |\n`).join('');

const cases = {
  // A late wide row resizes every column, including rows already scrolled away.
  'table-scrollback': {
    async reply(s) { await s.text(0, `${table}\nALLDONE`); s.end(0); },
    async check(ui) {
      const all = await ui.wait('ALLDONE', true);
      for (const row of ['row0.', 'row40.', 'row79.']) assert.equal(count(all, row), 1, `${row} printed ${count(all, row)} times`);
    },
  },
  // The same table inside a list.
  'list-table-scrollback': {
    async reply(s) { await s.text(0, `- listed\n\n${table.replace(/^/gm, '  ')}\n\nALLDONE`); s.end(0); },
    async check(ui) {
      const all = await ui.wait('ALLDONE', true);
      for (const row of ['listed', 'row0.', 'row40.', 'row79.']) assert.equal(count(all, row), 1, `${row} printed ${count(all, row)} times`);
    },
  },
  // A table must not hide the rows of a long list or quote above it.
  ...Object.fromEntries([['list', '  ', list], ['quote', '> ', list.replaceAll('- ', '> ')]].map(([kind, prefix, above]) => [`table-after-long-${kind}`, {
    async reply(s) {
      const rows = ['| a | b |', '|---|---|', ...Array.from({ length: 10 }, (_, i) => `| row${i}. | xxxxx |`)];
      await s.text(0, `${above}\n${prefix}\n${rows.map(row => prefix + row).join('\n')}\n\nALLDONE`);
      s.end(0);
    },
    async check(ui) {
      const all = await ui.wait('ALLDONE', true);
      for (const row of ['entry0 ', 'entry59 ', 'row0.', 'row9.']) assert.equal(count(all, row), 1, `${row} printed ${count(all, row)} times`);
    },
  }])),
  // Once the history is taller than the screen, a short reply that replaces the
  // spinner must not print it again: in later turns, and between tool calls.
  'later-turns-scrollback': {
    async reply(s, turn) {
      await sleep(500);
      await s.text(0, turn === 1 ? `${list}\n\n` : `REPLY${turn} `);
      await sleep(500);
      s.delta(0, `DONE${turn}`);
      s.end(0);
    },
    async check(ui) {
      await ui.wait('DONE1');
      for (let turn = 2; turn <= 4; turn++) {
        await sleep(800);
        ui.keys('-l', 'more');
        await sleep(200);
        ui.keys('Enter');
        const all = await ui.wait(`DONE${turn}`, true);
        assert.equal(count(all, 'entry0 '), 1, `history printed ${count(all, 'entry0 ')} times by turn ${turn}`);
      }
    },
  },
  'tool-steps-scrollback': {
    async reply(s, turn) {
      await sleep(500);
      if (turn === 1 || turn > 4) { await s.text(0, turn === 1 ? `${list}\n\nDONE1` : 'ALLDONE'); return s.end(0); }
      await s.text(0, `STEP${turn}`);
      await sleep(300);
      s.stop(0);
      s.tool(1, 'Bash', { command: `sleep 1; echo out${turn}`, description: 'x' });
      s.finish('tool_use');
    },
    async check(ui) {
      await ui.wait('DONE1');
      await sleep(800);
      ui.keys('-l', 'more');
      await sleep(200);
      ui.keys('Enter');
      const all = await ui.wait('ALLDONE', true);
      for (const text of ['entry0 ', 'STEP2', 'STEP4']) assert.equal(count(all, text), 1, `${text} printed ${count(all, text)} times`);
    },
  },
  // A tool that finishes while the same reply still streams text.
  'tool-finishes-mid-text': {
    async reply(s, turn) {
      if (turn > 1) { await s.text(0, 'ALLDONE'); return s.end(0); }
      s.tool(0, 'Bash', { command: 'sleep 1; echo tool-out', description: 'x' });
      await s.text(1, 'HEADSTART ' + 'words '.repeat(20));
      await sleep(2000);
      // The tool's result is delivered with the next stream event.
      s.delta(1, 'NEXT ');
      await sleep(300);
      s.delta(1, 'LATER');
      await sleep(1500);
      s.end(1, 'tool_use');
    },
    async check(ui) {
      const live = await ui.wait('LATER');
      assert.match(live, /└─\s+tool-out/, 'the tool had not finished');
      assert.match(live, /HEADSTART/, 'the start of the streamed text was lost');
      await ui.wait('ALLDONE');
    },
  },
  // A silent stream shows the spinner; it stays until the reply ends, since
  // removing its rows would reprint the history.
  'stalled-stream': {
    async reply(s) {
      await s.text(0, `${list}\n\nBEFORE `);
      await sleep(5000);
      await s.text(0, 'RESUMED ' + 'more '.repeat(30), false);
      await sleep(1000);
      s.delta(0, 'ALLDONE');
      s.end(0);
    },
    async check(ui) {
      const spinner = /[·✢✳✶✻✽] \S+…/;
      assert.doesNotMatch(await ui.wait('BEFORE'), spinner);
      await sleep(3800);
      assert.match(ui.screen(), spinner, 'no spinner while the stream was silent');
      await ui.wait('RESUMED');
      const all = await ui.wait('ALLDONE', true);
      assert.equal(count(all, 'entry0 '), 1, `history printed ${count(all, 'entry0 ')} times`);
    },
  },
  // Esc keeps all the text received so far, once.
  'esc-keeps-text': {
    async reply(s) { await s.text(0, 'PARTIAL ' + 'words '.repeat(10) + 'LASTWORD'); await sleep(20000); },
    async check(ui) {
      await ui.wait('LASTWORD');
      ui.keys('Escape');
      const after = await ui.wait('Interrupted');
      assert.equal(count(after, 'PARTIAL'), 1);
      assert.equal(count(after, 'LASTWORD'), 1);
    },
  },
};

async function run(name, { reply, check }) {
  const dir = mkdtempSync(join(tmpdir(), `noa-streaming-${name}-`));
  const config = join(dir, 'config');
  for (const d of ['config', 'home', 'ws']) mkdirSync(join(dir, d));
  const cwd = realpathSync(join(dir, 'ws'));
  let turn = 0;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const json = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (!req.url.includes('/messages') || req.url.includes('count_tokens')) return json({ input_tokens: 100 });
    const body = JSON.parse(raw);
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 9, output_tokens: 9 } };
    if (!body.tools?.length || !body.stream) return json(message);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('message_start', { message: { ...message, content: [], stop_reason: null } });
    const s = {
      delta: (index, text) => emit('content_block_delta', { index, delta: { type: 'text_delta', text } }),
      async text(index, text, open = true) {
        if (open) emit('content_block_start', { index, content_block: { type: 'text', text: '' } });
        for (let i = 0; i < text.length; i += 12) { s.delta(index, text.slice(i, i + 12)); await sleep(6); }
      },
      tool(index, toolName, input) {
        emit('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${turn}`, name: toolName, input: {} } });
        emit('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
        emit('content_block_stop', { index });
      },
      stop(index) { emit('content_block_stop', { index }); },
      end(index, stop_reason = 'end_turn') { s.stop(index); s.finish(stop_reason); },
      finish(stop_reason) {
        emit('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 9 } });
        emit('message_stop', {});
        res.end();
      },
    };
    await reply(s, ++turn);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const key = ['sk', 'noa', 'e2e'].join('-');
  const settings = JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, lastOnboardingVersion: '99.0.0', customApiKeyResponses: { approved: [key], rejected: [] }, projects: { [cwd]: { hasTrustDialogAccepted: true, allowedTools: [], mcpContextUris: [] } } });
  for (const file of ['.config.json', '.claude.json']) writeFileSync(join(config, file), settings);
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }));
  const env = { PATH: process.env.PATH, HOME: join(dir, 'home'), TERM: 'xterm-256color', LANG: 'en_US.UTF-8', CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config, ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, NOA_CLAUDE_NO_FLICKER: '0', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', NOA_CLAUDE_NO_THINKING: '1' };
  const socket = `noa-streaming-${process.pid}-${name}`;
  const tmux = (...args) => execFileSync('tmux', ['-L', socket, '-f', '/dev/null', ...args], { encoding: 'utf8' });
  const ui = {
    screen: (history = false) => tmux('capture-pane', '-p', '-t', 'ui', ...(history ? ['-S', '-'] : [])),
    keys: (...args) => tmux('send-keys', '-t', 'ui', ...args),
    async wait(text, history = false) {
      for (const until = Date.now() + 20000; Date.now() < until; await sleep(50)) {
        if (!ui.screen().includes(text)) continue;
        if (history) await sleep(500);
        return ui.screen(history);
      }
      throw Error(`Timeout waiting for ${text}\n${ui.screen()}`);
    },
  };
  try {
    const command = `env -i ${Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')} bun ${quote(entry)} --model claude-haiku-5-5`;
    tmux('new-session', '-d', '-s', 'ui', '-x', '100', '-y', '40', '-c', cwd, command);
    await ui.wait('shift+tab');
    await sleep(800);
    ui.keys('-l', 'go please');
    await sleep(200);
    ui.keys('Enter');
    await check(ui);
    for (const file of ['.config.json', '.claude.json']) assert.equal(JSON.parse(readFileSync(join(config, file), 'utf8')).tipsHistory, undefined, 'a tip that was never displayed was recorded as shown');
    return { name, result: 'pass' };
  } catch (error) {
    return { name, result: 'fail', dir, error: error.message };
  } finally {
    try { tmux('kill-server'); } catch {}
    server.closeAllConnections();
    server.close();
  }
}

const selected = Object.entries(cases).filter(([name]) => !option('--case') || name === option('--case'));
assert.ok(selected.length, 'unknown --case');
const results = await Promise.all(selected.map(([name, spec]) => run(name, spec)));
console.log(JSON.stringify({ entry, results }, null, 1));
process.exit(results.every(r => r.result === 'pass') ? 0 : 1);
