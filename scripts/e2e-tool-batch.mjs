#!/usr/bin/env node
// Real compiled CLI against a scripted Messages API: Bash, Read and WebSearch
// calls whose outcome depends on how a batch of tool calls is run.
// bun run compile && node scripts/e2e-tool-batch.mjs [--entry dist/cli] [--artifacts <dir>] [--case <name>]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifacts = resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-tool-batch-')));
mkdirSync(artifacts, { recursive: true });
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const resultsOf = body => (body.messages || []).flatMap(m => Array.isArray(m.content) ? m.content : [])
  .filter(b => b.type === 'tool_result');
const textOf = r => typeof r.content === 'string' ? r.content : JSON.stringify(r.content);

const cases = [
  // -delete makes find visit a folder's contents before the folder itself, so -prune never fires.
  { name: 'find-prune-delete', tools: 'Bash', calls: () => [
    { name: 'Bash', input: { command: "find data -path data/keep -prune -o -type f -name '*.tmp' -delete", description: 'Delete temp files' } },
  ] },
  // The read is meant to happen after the wait: the file changes 1s into a 2s sleep.
  { name: 'sleep-then-read', tools: 'Bash,Read', calls: dir => [
    { name: 'Bash', input: { command: 'sleep 2', description: 'Wait for the writer' } },
    { name: 'Read', input: { file_path: join(dir, 'state.txt') } },
  ] },
  // Sites given as URLs still scope the search to their host.
  { name: 'websearch-url-domains', tools: 'WebSearch', search: true, calls: () => [
    { name: 'WebSearch', input: { query: 'fixture docs', allowed_domains: ['https://docs.example.com/guide'] } },
    { name: 'WebSearch', input: { query: 'fixture docs', blocked_domains: ['https://other.example.org/'] } },
  ] },
  // The session's folder disappears mid-session; a search must say so, not report no matches.
  { name: 'search-missing-cwd', tools: 'Grep,Glob', session: true, calls: () => [
    { name: 'Grep', input: { pattern: 'MARKER' } },
    { name: 'Glob', input: { pattern: '*.txt' } },
  ] },
  // Some gateways send a tool call's whole input in content_block_start, with no deltas.
  { name: 'gateway-whole-input', tools: 'Read', whole: true, calls: dir => [
    { name: 'Read', input: { file_path: join(dir, 'marker.txt') } },
  ] },
  // The final reply's text must survive a trailing thinking block, and every text part counts.
  { name: 'print-result-thinking', tools: 'Read', calls: () => [], final: [
    { type: 'text', text: 'ANSWER_PART_ONE' }, { type: 'text', text: ' CONTINUED' }, { type: 'thinking', thinking: 'interleaved' },
    { type: 'text', text: 'ANSWER_PART_TWO' }, { type: 'thinking', thinking: 'trailing' },
  ] },
  // A whitespace-only --system-prompt must not reach the API as a blank text block.
  { name: 'whitespace-system-prompt', tools: 'Read', calls: () => [], args: ['--system-prompt', '   '] },
  // disableAllHooks in user settings wins over a project that turns it back off.
  { name: 'user-disables-hooks', tools: 'Read', calls: () => [], hooksFixture: true },
  // With --setting-sources excluding user settings, their disableAllHooks must not drop --settings hooks.
  { name: 'isolated-settings-hooks', tools: 'Read', calls: () => [], hooksFixture: 'flag' },
].filter(c => !option('--case') || c.name === option('--case'));
assert.ok(cases.length, 'unknown --case');

let active;
const server = createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url.startsWith('/search')) {
      active.searches.push(req.url);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ results: [
        { title: 'Docs hit', url: 'https://docs.example.com/guide/a', content: 'DOCS_HIT' },
        { title: 'Other hit', url: 'https://other.example.org/b', content: 'OTHER_HIT' },
      ] }));
      return;
    }
    if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"input_tokens":100}');
      return;
    }
    const body = JSON.parse(raw);
    active.requests.push(body);
    const results = resultsOf(body);
    const planned = active.calls(active.dir);
    const call = body.tools?.length && !results.length && planned.length > 0;
    const content = call
      ? planned.map((c, i) => ({ type: 'tool_use', id: `batch_${i}`, ...c }))
      : active.final ?? [{ type: 'text', text: 'BATCH_DONE' }];
    if (call && active.session) rmSync(active.cwd, { recursive: true, force: true });
    if (call && active.name === 'sleep-then-read') {
      setTimeout(() => writeFileSync(join(active.dir, 'state.txt'), 'AFTER_WAIT\n'), 1000);
    }
    const message = { id: `msg_${active.requests.length}`, type: 'message', role: 'assistant', model: body.model,
      content, stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } };
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(message));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('message_start', { message: { ...message, content: [], stop_reason: null } });
    content.forEach((block, index) => {
      if (block.type === 'thinking') {
        emit('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } });
        emit('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: block.thinking } });
        emit('content_block_delta', { index, delta: { type: 'signature_delta', signature: 'fixture-signature' } });
      } else if (block.type === 'tool_use' && active.whole) {
        emit('content_block_start', { index, content_block: block });
      } else {
        emit('content_block_start', { index, content_block: block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } });
        emit('content_block_delta', { index, delta: block.type === 'tool_use'
          ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
          : { type: 'text_delta', text: block.text } });
      }
      emit('content_block_stop', { index });
    });
    emit('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 10 } });
    emit('message_stop', {});
    res.end();
  } catch (error) {
    active.serverError = String(error);
    res.writeHead(500);
    res.end();
  }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function run(scenario) {
  const dir = mkdtempSync(join(artifacts, `${scenario.name}-`));
  const work = join(dir, 'work');
  mkdirSync(join(work, 'data', 'keep'), { recursive: true });
  mkdirSync(join(work, 'data', 'other'), { recursive: true });
  writeFileSync(join(work, 'data', 'keep', 'a.tmp'), 'KEEP\n');
  writeFileSync(join(work, 'data', 'other', 'b.tmp'), 'OTHER\n');
  writeFileSync(join(work, 'marker.txt'), 'MARKER\n');
  writeFileSync(join(work, 'state.txt'), 'BEFORE_WAIT\n');
  const cwd = scenario.session ? join(work, 'session') : work;
  if (scenario.session) { mkdirSync(cwd); writeFileSync(join(cwd, 'gone.txt'), 'MARKER\n'); }
  active = { ...scenario, dir: work, cwd, requests: [], searches: [] };
  const config = join(dir, 'config');
  const home = join(dir, 'home');
  mkdirSync(config, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(config, 'settings.json'), scenario.hooksFixture ? JSON.stringify({ disableAllHooks: true }) : '{}');
  if (scenario.hooksFixture === true) {
    mkdirSync(join(cwd, '.noa'), { recursive: true });
    writeFileSync(join(cwd, '.noa', 'settings.json'), JSON.stringify({ disableAllHooks: false, hooks: { UserPromptSubmit: [{ hooks: [
      { type: 'command', command: `touch ${JSON.stringify(join(dir, 'HOOK_RAN'))}` }] }] } }));
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    ['PATH', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL'].includes(k)));
  Object.assign(env, { HOME: home, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config, ANTHROPIC_API_KEY: 'isolated-dummy',
    ANTHROPIC_BASE_URL: base, DISABLE_AUTOUPDATER: '1', NOA_CLAUDE_STREAMING_TOOL_EXECUTION: '1' });
  if (scenario.search) Object.assign(env, { NOA_CLAUDE_WEB_SEARCH_BACKEND: 'searxng', NOA_CLAUDE_WEB_SEARCH_URL: base });
  const command = ['--print', 'Run the fixture batch.', '--verbose', '--output-format', 'stream-json',
    '--model', 'claude-haiku-5-5', '--strict-mcp-config', '--setting-sources', '', '--permission-mode', 'dontAsk',
    '--tools', scenario.tools, '--allowedTools', scenario.tools, '--max-turns', '2', ...(scenario.args ?? [])];
  if (scenario.hooksFixture === true) command[command.indexOf('--setting-sources') + 1] = 'user,project';
  if (scenario.hooksFixture === 'flag') command.push('--settings', JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [
    { type: 'command', command: `touch ${JSON.stringify(join(dir, 'HOOK_RAN'))}` }] }] } }));
  const child = spawn(entry, command, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  const exitCode = await new Promise(r => child.on('close', r));
  writeFileSync(join(dir, 'stdout.jsonl'), stdout);
  writeFileSync(join(dir, 'stderr.txt'), stderr);
  writeFileSync(join(dir, 'requests.json'), JSON.stringify(active.requests, null, 2));
  const last = active.requests.at(-1) || {};
  const results = Object.fromEntries(resultsOf(last).map(r => [r.tool_use_id, textOf(r)]));
  const finalResult = stdout.trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return {}; } }).findLast(e => e.type === 'result');
  const observed = { exitCode, results, searches: active.searches, result: finalResult?.result, system: active.requests[0]?.system,
    hookRan: existsSync(join(dir, 'HOOK_RAN')),
    files: { keep: existsSync(join(work, 'data', 'keep', 'a.tmp')), other: existsSync(join(work, 'data', 'other', 'b.tmp')) } };
  writeFileSync(join(dir, 'observed.json'), JSON.stringify(observed, null, 2));
  assert.equal(active.serverError, undefined, active.serverError);
  assert.equal(exitCode, 0, `${scenario.name}: exit ${exitCode}\n${stderr}`);
  if (scenario.name === 'find-prune-delete') {
    assert.ok(observed.files.keep, 'find deleted a file inside the pruned folder');
    assert.match(results.batch_0, /-prune does nothing with -delete/, 'refusal text missing');
  } else if (scenario.name === 'sleep-then-read') {
    assert.match(results.batch_1, /AFTER_WAIT/, `Read ran before the sleep ended: ${results.batch_1}`);
  } else if (scenario.name === 'gateway-whole-input') {
    assert.match(results.batch_0, /MARKER/, `whole-input tool call lost its input: ${results.batch_0}`);
  } else if (scenario.name === 'print-result-thinking') {
    assert.equal(observed.result, 'ANSWER_PART_ONE CONTINUED\n\nANSWER_PART_TWO', `-p result lost or repeated the answer: ${JSON.stringify(observed.result)}`);
  } else if (scenario.name === 'whitespace-system-prompt') {
    const blank = (observed.system ?? []).filter(b => typeof b.text === 'string' && !b.text.trim());
    assert.equal(blank.length, 0, `blank system block sent: ${JSON.stringify(observed.system)}`);
  } else if (scenario.name === 'user-disables-hooks') {
    assert.equal(observed.hookRan, false, 'a project re-enabled hooks that user settings disabled');
  } else if (scenario.name === 'isolated-settings-hooks') {
    assert.equal(observed.hookRan, true, 'excluded user settings still disabled --settings hooks');
  } else if (scenario.name === 'search-missing-cwd') {
    for (const id of ['batch_0', 'batch_1']) {
      assert.doesNotMatch(results[id], /No files found|No matches found/i, `${id} hid the missing folder: ${results[id]}`);
      assert.match(results[id], /does not exist|no longer exists/i, `${id} does not name the missing folder: ${results[id]}`);
    }
  } else if (scenario.name === 'websearch-url-domains') {
    assert.match(results.batch_0, /docs\.example\.com/, `allowed URL dropped every hit: ${results.batch_0}`);
    assert.doesNotMatch(results.batch_0, /other\.example\.org/, 'allowed list leaked another host');
    assert.doesNotMatch(results.batch_1, /other\.example\.org/, `blocked URL did not block its host: ${results.batch_1}`);
  }
  return { name: scenario.name, observed };
}

const outcomes = [];
let failure;
try {
  for (const scenario of cases) {
    try { outcomes.push({ ...(await run(scenario)), pass: true }); }
    catch (error) { outcomes.push({ name: scenario.name, pass: false, error: String(error.message || error) }); failure ??= error; }
  }
} finally {
  server.close();
  let revision = 'unavailable';
  try { revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(); } catch {}
  const manifest = { command: ['node', 'scripts/e2e-tool-batch.mjs', ...args].join(' '), revision, entry,
    entrySha256: existsSync(entry) ? sha(entry) : null, shell: process.env.SHELL, outcomes };
  writeFileSync(join(artifacts, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const o of outcomes) console.log(`${o.pass ? 'PASS' : 'FAIL'} ${o.name}${o.pass ? '' : `: ${o.error.split('\n')[0]}`}`);
  console.log(`artifacts: ${artifacts}`);
}
if (failure) process.exit(1);
