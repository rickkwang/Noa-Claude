#!/usr/bin/env bun
// Turn-end memory extraction and background dreams end to end: real CLI + local Messages API fixture.
// The main model never writes memory; the fixture answers the extraction fork
// with one Write, so a memory file appears only when extraction ran.
// bun run build:dev && bun scripts/e2e-extract-memories.mjs [--entry dist/main.js] [--case name]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(root, 'dist/main-dev.js'));
const artifacts = mkdtempSync(join(tmpdir(), 'noa-extract-memories-'));
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const off = JSON.stringify({ autoMemoryExtractEnabled: false });
const cases = [
  { name: 'interactive-default', interactive: true, settings: '{}', expect: true },
  { name: 'interactive-off', interactive: true, settings: off, expect: false },
  { name: 'print-plain', settings: '{}', expect: false },
  { name: 'print-host', settings: '{}', host: true, expect: true },
  { name: 'print-host-off', settings: off, host: true, expect: false },
  // An API error in the extraction fork must leave the cursor, so the next run covers the failed turns too.
  { name: 'print-host-api-error', settings: '{}', host: true, expect: true, failFirstExtract: true, turns: 16 },
  { name: 'print-host-deny-edit', settings: JSON.stringify({ permissions: { deny: ['Edit'] } }), host: true, expect: false },
  // The extraction fork first runs a read-only `ls`, which a Bash deny rule must still block.
  { name: 'print-host-deny-bash', settings: JSON.stringify({ permissions: { deny: ['Bash(ls:*)'] } }), host: true, expect: true, bashProbe: true },
  { name: 'forked-skill-cycle', settings: off, skillCycle: true },
  // A slash command that fails must fail the -p run: a fork ending on an API error,
  // a skill throwing before it runs, and a local command throwing (/compact with nothing to compact).
  { name: 'forked-skill-api-error', settings: off, skillFail: true, expectError: /API Error: 400/ },
  { name: 'forked-skill-throws', settings: off, skillFail: true, skillThrows: true, expectError: /Shell command failed/ },
  { name: 'local-command-throws', settings: off, localThrows: true, expectError: /No messages to compact/ },
  // A dream may delete only top-level topic files, and its note counts only changes that happened.
  { name: 'interactive-dream', interactive: true, dream: true, settings: JSON.stringify({ autoMemoryExtractEnabled: false, autoDreamMinSessions: 1 }), until: /Improved \d+ memor/ },
  { name: 'interactive-dream-blocked', interactive: true, dream: true, blocked: true, settings: JSON.stringify({ autoMemoryExtractEnabled: false, autoDreamMinSessions: 1, permissions: { deny: ['Edit'] } }), until: /Auto-dream skipped/ },
  // The desktop app's host opt-in lets a dream run in a -p session; other -p runs never dream.
  { name: 'print-host-dream', host: true, dream: true, turns: 1, sessions: 3, settings: off },
  { name: 'print-host-dream-below-threshold', host: true, dream: true, turns: 1, sessions: 2, noDream: true, settings: off },
  { name: 'print-plain-dream', dream: true, noDream: true, settings: JSON.stringify({ autoMemoryExtractEnabled: false, autoDreamMinSessions: 1 }) },
].filter(c => !option('--case') || c.name === option('--case'));
assert.ok(cases.length, 'unknown --case');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const quote = s => `'${s.replaceAll("'", "'\\''")}'`;

async function run(c) {
  const dir = join(artifacts, c.name), cwd = join(dir, 'workspace'), config = join(dir, 'config');
  for (const d of [cwd, config, join(dir, 'home')]) mkdirSync(d, { recursive: true });
  const requests = [];
  const windows = [];
  let memFile, probeResult;
  const memory = join(config, 'projects', realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
  if (c.dream) {
    mkdirSync(join(memory, 'sub'), { recursive: true });
    for (const f of ['old-a.md', 'old-b.md', 'old-c.md', 'old-d.md', 'sub/x.md']) writeFileSync(join(memory, f), `---\nname: ${f.replace(/\W/g, '-')}\ndescription: Fixture note about session consolidation\nmetadata:\n  type: project\n---\n\nFixture.\n`);
    writeFileSync(join(memory, 'MEMORY.md'), '- [Old](old-a.md) — fixture\n');
    for (const f of ['old-d.md', 'keep.md']) writeFileSync(join(cwd, f), 'project file\n');
    for (let i = 0; i < (c.sessions ?? 1); i++) {
      const id = randomUUID();
      writeFileSync(join(memory, '..', `${id}.jsonl`), JSON.stringify({ type: 'user', uuid: randomUUID(), parentUuid: null, isSidechain: false, sessionId: id, cwd: realpathSync(cwd), timestamp: new Date().toISOString(), message: { role: 'user', content: 'earlier session' } }) + '\n');
    }
  }
  let dreamPrompt = '', dreamResults = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    if (!req.url.includes('/messages') || req.url.includes('count_tokens')) { res.end('{"input_tokens":10}'); return; }
    const body = JSON.parse(raw);
    const all = JSON.stringify(body);
    let blocks, kind;
    if (c.skillFail && all.includes('FORK_FAIL_BODY')) {
      requests.push({ kind: 'skill', response: 'HTTP 400' });
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'fixture fork failure' } }));
      return;
    }
    if (c.skillCycle && body.tools?.some(t => t.name === 'Skill')) {
      kind = 'skill';
      const last = body.messages.at(-1).content;
      const result = Array.isArray(last) && last.find(b => b.type === 'tool_result');
      if (result) {
        blocks = [{ type: 'text', text: JSON.stringify(result).includes('already running in this call chain') ? 'CYCLE_BLOCKED' : JSON.stringify(result).includes('CYCLE_BLOCKED') ? 'ANSWER_391' : 'CYCLE_MISSED' }];
      } else {
        const skill = all.includes('FORK_CYCLE_INNER') ? '/cycle-outer' : 'cycle-inner';
        blocks = requests.filter(r => r.kind === 'skill').length < 3
          ? [{ type: 'tool_use', id: `cycle_${requests.length}`, name: 'Skill', input: { skill } }]
          : [{ type: 'text', text: 'EXTRA_FORK' }];
      }
    } else if (all.includes('# Dream: Memory Consolidation')) {
      // Without tools this is a side request made on the dream's behalf, not the dream itself.
      kind = body.tools?.length ? 'dream' : 'dream-side';
      if (kind === 'dream-side') blocks = [{ type: 'text', text: '{"selected_memories":[]}' }];
      else if (!all.includes('"tool_use_id":"dream_')) {
        dreamPrompt = all;
        const rm = (id, command) => ({ type: 'tool_use', id: `dream_${id}`, name: 'Bash', input: { command } });
        const write = (id, file_path) => ({ type: 'tool_use', id: `dream_${id}`, name: 'Write', input: { file_path, content: 'fixture\n' } });
        blocks = [
          rm('quoted', `rm -f "${memory}/old-a.md"`),
          rm('several', `rm -f ${memory}/old-b.md ${memory}/old-c.md`),
          rm('bare', 'rm -f old-d.md'),
          rm('index', `rm -f ${memory}/MEMORY.md`),
          rm('index_lowercase', `rm -f ${memory}/memory.md`),
          rm('outside', `rm -f ${join(cwd, 'keep.md')}`),
          rm('subfolder', `rm -f ${memory}/sub/x.md`),
          write('write_outside', join(cwd, 'evil.md')),
          write('write', join(memory, 'new.md')),
          { type: 'tool_use', id: 'dream_read_index', name: 'Read', input: { file_path: join(memory, 'MEMORY.md') } },
          // Succeeds, but the index must stay out of the "Improved N" count.
          write('write_index', join(memory, 'MEMORY.md')),
        ];
      } else {
        dreamResults = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.tool_use_id?.startsWith('dream_'));
        blocks = [{ type: 'text', text: 'dream done' }];
      }
    } else if (!body.tools?.length && all.includes('acting as the memory extraction subagent')) {
      kind = 'extract-side'; blocks = [{ type: 'text', text: '{"selected_memories":[]}' }];
    } else if (all.includes('acting as the memory extraction subagent')) {
      kind = 'extract';
      if (!all.includes('"tool_use_id":')) windows.push(Number(all.match(/most recent ~(\d+) messages/)?.[1]));
      if (c.failFirstExtract && windows.length === 1) {
        requests.push({ kind, response: 'HTTP 400' });
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'fixture extraction failure' } }));
        return;
      }
      if (c.bashProbe && !all.includes('"tool_use_id":"probe_ls"')) {
        blocks = [{ type: 'tool_use', id: 'probe_ls', name: 'Bash', input: { command: 'ls /' } }];
      } else if (!all.includes('"tool_use_id":"mem_write"')) {
        probeResult ??= body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(b => b.tool_use_id === 'probe_ls')?.content;
        memFile = all.match(/(\/[^"\\ `]*?\/projects\/[^"\\ `]*?\/memory\/)/)?.[1] + 'user_go.md';
        blocks = [{ type: 'tool_use', id: 'mem_write', name: 'Write', input: { file_path: memFile, content: '---\nname: user-go\ndescription: Go engineer new to React\nmetadata:\n  type: user\n---\n\nExplain frontend code with Go analogies.\n' } }];
      } else blocks = [{ type: 'text', text: 'saved' }];
    } else if (!body.tools?.length) { kind = 'side'; blocks = [{ type: 'text', text: 'side' }]; }
    else { kind = 'main'; blocks = [{ type: 'text', text: 'ANSWER_391' }]; }
    requests.push({ kind, response: blocks });
    const message = { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, content: blocks, stop_reason: blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(message)); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev('message_start', { message: { ...message, content: [], stop_reason: null } });
    blocks.forEach((block, index) => {
      ev('content_block_start', { index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } });
      ev('content_block_delta', { index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
      ev('content_block_stop', { index });
    });
    ev('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
    ev('message_stop', {}); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const globalConfig = JSON.stringify({ theme: 'dark-ansi', hasCompletedOnboarding: true, lastOnboardingVersion: '99.0.0', customApiKeyResponses: { approved: ['sk-noa-e2e'], rejected: [] }, projects: { [realpathSync(cwd)]: { hasTrustDialogAccepted: true, allowedTools: [] } } });
  writeFileSync(join(config, '.config.json'), globalConfig);
  writeFileSync(join(config, '.claude.json'), globalConfig);
  writeFileSync(join(config, 'settings.json'), c.settings);
  const env = { PATH: process.env.PATH, HOME: join(dir, 'home'), TERM: 'xterm-256color', CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config, ANTHROPIC_API_KEY: 'sk-noa-e2e', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...(c.host ? { NOA_CLAUDE_HOST_MEMORY_EXTRACT: '1' } : {}) };
  const cli = [entry, '--model', 'claude-haiku-5-5', '--debug-file', join(dir, 'debug.log')];
  if (c.skillCycle) {
    cli.push('--allowedTools', 'Skill');
    for (const name of ['outer', 'inner']) {
      const skillDir = join(config, 'skills', `cycle-${name}`);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, 'SKILL.md'), `---\nname: cycle-${name}\ndescription: Fork cycle fixture\ncontext: fork\n---\nFORK_CYCLE_${name.toUpperCase()}\n`);
    }
  }
  if (c.skillFail) {
    const skillDir = join(config, 'skills', 'fail-fork');
    mkdirSync(skillDir, { recursive: true });
    // A failing inline shell expansion makes the skill throw before the fork sends anything.
    writeFileSync(join(skillDir, 'SKILL.md'), `---\nname: fail-fork\ndescription: Fork failure fixture\ncontext: fork\n${c.skillThrows ? 'allowed-tools: Bash\n' : ''}---\nFORK_FAIL_BODY${c.skillThrows ? ' !`exit 3`' : ''}\n`);
  }
  const prompt = c.skillCycle ? '/cycle-outer' : c.skillFail ? '/fail-fork' : c.localThrows ? '/compact' : "FYI I'm a Go engineer new to React. What's 17*23?";
  let command, output = '', exit = 0;
  try {
    if (c.interactive) {
      const socket = `noa-extract-${process.pid}-${c.name}`;
      const tmux = (...a) => execFileSync('tmux', ['-L', socket, ...a], { encoding: 'utf8' });
      const screen = () => tmux('capture-pane', '-p', '-t', 'ui');
      const submit = async text => { tmux('send-keys', '-t', 'ui', '-l', text); await sleep(200); tmux('send-keys', '-t', 'ui', 'Enter'); };
      command = 'env -i ' + Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ') + ' bun ' + cli.map(quote).join(' ');
      try {
        tmux('new-session', '-d', '-s', 'ui', '-x', '110', '-y', '40', '-c', cwd, command);
        for (let i = 0; i < 100 && !/\? for shortcuts|shift\+tab/.test(screen()); i++) await sleep(200);
        await sleep(800);
        // Extraction runs every 7th turn and the first turn can beat its arming, so the session needs eight.
        await submit(prompt);
        for (let i = 0; i < 50 && !screen().includes('ANSWER_391'); i++) await sleep(200);
        for (let turn = 2; turn <= (c.dream ? 3 : 8); turn++) { await sleep(800); await submit(`Next question ${turn}: what is ${turn}+${turn}?`); }
        for (let i = 0; i < 40 && !(c.until ? c.until.test(screen()) : memFile && existsSync(memFile)); i++) await sleep(200);
        await sleep(c.expect ? 300 : 3000);
        output = screen();
      } finally { try { tmux('kill-server'); } catch {} }
    } else {
      // Async: the fixture server shares this event loop.
      // Host cases run the way the desktop app does: stream-json in and out.
      const io = c.host ? ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] : c.expectError ? ['--output-format', 'json'] : [];
      command = ['bun', ...cli, '-p', ...io, ...(c.host ? [] : [prompt])];
      const child = spawn(command[0], command.slice(1), { cwd, env });
      // Host turns go one at a time: queued messages would merge into a single turn.
      const send = turn => child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: turn === 1 ? prompt : `Next question ${turn}: what is ${turn}+${turn}?` } }) + '\n');
      let sent = 0;
      if (c.host) send(++sent);
      const results = () => output.split('"type":"result"').length - 1;
      const turns = c.turns ?? 8;
      child.stdout.on('data', d => { output += d; if (c.host && sent < turns && results() >= sent) send(++sent); else if (c.host && results() >= turns) child.stdin.end(); });
      if (!c.host) child.stdin.end();
      child.stderr.on('data', d => output += d);
      const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
      exit = await new Promise(r => child.on('close', code => r(code ?? -1)));
      clearTimeout(timer);
    }
  } finally { server.close(); }
  writeFileSync(join(dir, 'requests.json'), JSON.stringify(requests, null, 2));
  writeFileSync(join(dir, 'output.txt'), output);
  const extracts = requests.filter(r => r.kind === 'extract').length;
  const written = !!memFile && existsSync(memFile);
  assert.equal(exit, c.expectError ? 1 : 0, `CLI exit ${exit}`);
  if (c.expectError) {
    // Exit 1 alone would also pass on a crash: the result must carry the failure.
    const result = JSON.parse(output.trim().split('\n').at(-1));
    assert.equal(result.is_error, true, 'the -p result is not marked as an error');
    assert.match(result.result, c.expectError);
  }
  if (c.localThrows) {
    assert.equal(requests.length, 0, 'the failed local command reached the API');
  } else if (c.skillThrows) {
    assert.ok(!requests.some(r => r.kind === 'skill'), 'the skill ran instead of failing its shell expansion');
  } else if (c.skillFail) {
    assert.ok(requests.some(r => r.kind === 'skill'), 'the forked command never reached the API');
  } else if (c.skillCycle) {
    const skillRequests = requests.filter(r => r.kind === 'skill');
    assert.deepEqual(skillRequests.flatMap(r => r.response).filter(b => b.type === 'tool_use').map(b => b.input.skill), ['cycle-inner', '/cycle-outer'], 'the cycle started an extra fork');
    assert.ok(output.includes('ANSWER_391'), 'forked skill did not finish after the recursion error');
  } else {
    assert.ok(output.includes('ANSWER_391'), 'main turn did not answer');
  }
  if (c.dream) {
    const text = output.replace(/\s+/g, ' ');
    const dreams = requests.filter(q => q.kind === 'dream').length;
    if (c.noDream) {
      assert.equal(dreams, 0, `${c.name} unexpectedly started a dream`);
    } else if (c.blocked) {
      assert.equal(dreams, 0, 'the dream ran against a rule that blocks its writes');
      assert.match(text, /Auto-dream skipped: the deny rule Edit from user settings/);
    } else {
      assert.ok(dreams >= 2, 'the dream did not run');
      const left = dir => ['old-a.md', 'old-b.md', 'old-c.md', 'old-d.md', 'sub/x.md', 'MEMORY.md', 'new.md', 'keep.md', 'evil.md'].filter(f => existsSync(join(dir, f)));
      assert.deepEqual({ memory: left(memory), project: left(cwd) }, { memory: ['sub/x.md', 'MEMORY.md', 'new.md'], project: ['old-d.md', 'keep.md'] });
      assert.deepEqual(dreamResults.filter(b => b.is_error).map(b => b.tool_use_id), ['dream_index', 'dream_index_lowercase', 'dream_outside', 'dream_subfolder', 'dream_write_outside']);
      assert.match(JSON.stringify(dreamResults), /`MEMORY.md` cannot be deleted/, 'the refusal does not explain the delete rule');
      assert.match(dreamPrompt, /what connectors and other MCP servers returned/, 'the prompt has no rule for connector content');
      assert.match(dreamPrompt, /Deleting contradicted facts — if today's investigation disproves an old memory, fix it at the source/);
      if (c.interactive) assert.match(text, /Improved 5 memories/);
      assert.equal(requests.filter(q => q.kind === 'dream-side').length, 0, 'the dream started a memory recall request');
    }
  }
  assert.equal(requests.filter(q => q.kind === 'extract-side').length, 0, 'extraction started a memory recall request');
  if (c.failFirstExtract) assert.ok(windows.length >= 2 && windows[1] > windows[0], `extraction windows ${JSON.stringify(windows)}: the failed run's turns were skipped`);
  if (c.bashProbe) assert.match(JSON.stringify(probeResult), /has been denied/, 'a Bash deny rule did not block the extraction fork');
  if (c.expect) {
    assert.ok(written, 'extraction did not write the memory file');
    assert.match(readFileSync(memFile, 'utf8'), /Go analogies/);
  } else {
    assert.equal(extracts, 0, 'extraction ran while disabled');
  }
  return { command, extracts, written, exit, windows };
}

let failed = false;
for (const c of cases) {
  try {
    const result = await run(c);
    console.log(`PASS ${c.name}`, JSON.stringify({ extracts: result.extracts, written: result.written, exit: result.exit, ...(c.failFirstExtract ? { windows: result.windows } : {}) }));
  } catch (error) {
    failed = true;
    console.log(`FAIL ${c.name}: ${error.message}`);
  }
}
console.log(JSON.stringify({ entry, revision, artifacts }));
process.exit(failed ? 1 : 0);
