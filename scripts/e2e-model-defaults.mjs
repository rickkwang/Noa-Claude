#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Compiled CLI against a scripted local API: which model, region, speed and prompt text a session
// starts with, and when tools start on models whose structured output can fail at the end.
// Usage: node scripts/e2e-model-defaults.mjs [--entry <cli>] [--artifacts <dir>]. Every check runs; exit 1 if any fails.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifacts = resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-model-defaults-')));
mkdirSync(artifacts, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const text = value => ({ content: [{ type: 'text', text: value }], stop: 'end_turn' });
const bash = (id, command) => ({ type: 'tool_use', id, name: 'Bash', input: { command, description: 'fixture' } });
let active;
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const isMessage = /\/messages(\?|$)|rawPredict|streamRawPredict|\/invoke/i.test(req.url);
  if (!isMessage) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}'); return; }
  const body = JSON.parse(raw);
  const main = body.tools?.length > 0;
  if (main) active.requests.push({ url: req.url, body });
  const reply = (main && await active.script?.(active.requests.length)) || text('PROBE_DONE');
  const message = { id: `msg_${Math.random().toString(36).slice(2)}`, type: 'message', role: 'assistant', model: body.model ?? 'fixture',
    content: reply.content, stop_reason: reply.stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } };
  const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  if (!body.stream && !/stream/i.test(req.url)) {
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(message)); return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  emit('message_start', { message: { ...message, content: [], stop_reason: null } });
  reply.content.forEach((block, index) => {
    const tool = block.type === 'tool_use';
    emit('content_block_start', { index, content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' } });
    emit('content_block_delta', { index, delta: tool
      ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } });
    emit('content_block_stop', { index });
  });
  // The gap between the last block and message_delta is where early tool starts show.
  if (reply.beforeDelta) await reply.beforeDelta();
  emit('message_delta', { delta: { stop_reason: reply.stop, stop_sequence: null }, usage: { output_tokens: 10 } });
  emit('message_stop', {});
  res.end();
});
server.on('connect', (_req, socket) => { socket.on('error', () => {}); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
// Plain-http api.anthropic.com through the mock as proxy keeps the first-party identity.
const firstParty = { ANTHROPIC_BASE_URL: 'http://api.anthropic.com', HTTP_PROXY: base, HTTPS_PROXY: base };
const vertex = { CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_SKIP_VERTEX_AUTH: '1', ANTHROPIC_VERTEX_PROJECT_ID: 'p', ANTHROPIC_VERTEX_BASE_URL: `${base}/v1` };
const bedrock = region => ({ CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_SKIP_BEDROCK_AUTH: '1', AWS_REGION: region, ANTHROPIC_BEDROCK_BASE_URL: base });

let seq = 0;
async function run({ cliArgs = [], env = firstParty, settings = {}, globalConfig, script, live } = {}) {
  const dir = realpathSync(mkdtempSync(join(artifacts, `${String(++seq).padStart(2, '0')}-`)));
  for (const sub of ['config', 'home', 'cwd']) mkdirSync(join(dir, sub));
  writeFileSync(join(dir, 'config/settings.json'), JSON.stringify(settings));
  if (globalConfig) writeFileSync(join(dir, 'config/.config.json'), JSON.stringify(globalConfig));
  active = { requests: [], script: script?.(join(dir, 'cwd')) };
  const childEnv = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR ?? tmpdir(), USER: 'fixture', SHELL: process.env.SHELL ?? '/bin/sh', HOME: join(dir, 'home'),
    CLAUDE_CONFIG_DIR: join(dir, 'config'), CLAUDE_CODE_PRODUCT_DIR: join(dir, 'config'), ANTHROPIC_API_KEY: 'isolated-dummy', DISABLE_AUTOUPDATER: '1', ...env };
  const argv = ['--print', ...(live ? ['--input-format', 'stream-json'] : ['Exercise the fixture once.']),
    '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--dangerously-skip-permissions', ...cliArgs];
  const child = spawn(entry, argv, { cwd: join(dir, 'cwd'), env: childEnv, stdio: [live ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', c => { stdout += c; if (live && /"type":"result"/.test(stdout)) child.stdin.end(); });
  child.stderr.on('data', c => { stderr += c; });
  if (live) {
    const send = value => child.stdin.write(`${JSON.stringify(value)}\n`);
    send({ type: 'user', message: { role: 'user', content: 'Exercise the fixture once.' } });
    active.setModel = model => send({ type: 'control_request', request_id: 'switch', request: { subtype: 'set_model', model } });
  }
  const timer = setTimeout(() => child.kill('SIGKILL'), 40000);
  const code = await new Promise(r => child.once('close', (c, signal) => r(c ?? signal)));
  clearTimeout(timer);
  const requests = active.requests;
  writeFileSync(join(dir, 'observed.json'), JSON.stringify({ argv, code, stdout, stderr, requests }, null, 2));
  assert.ok(requests.length > 0, `no request reached the mock (exit ${code}): ${stderr.slice(0, 300)}`);
  return { dir: join(dir, 'cwd'), code, stdout, requests, first: requests[0].body, url: requests[0].url };
}

const log = [];
async function check(label, fn) {
  try { await fn(); log.push(`PASS ${label}`); }
  catch (error) { log.push(`FAIL ${label}: ${String(error.message).split('\n').slice(0, 4).join(' ')}`); process.exitCode = 1; }
}
const lines = path => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').length : 0;

// Tool start timing. The marker is inspected before message_delta is sent.
const early = seen => dir => n => n > 1 ? undefined : { content: [bash('t1', 'echo x >> ran.txt')], stop: 'tool_use',
  beforeDelta: async () => { await sleep(2500); seen.early = existsSync(join(dir, 'ran.txt')); } };
const format = { CLAUDE_CODE_EXTRA_BODY: '{"output_config":{"format":{"type":"json_schema","schema":{"type":"object"}}}}' };
for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
  await check(`${model} starts tools while the reply is still streaming`, async () => {
    const seen = {}; const r = await run({ cliArgs: ['--model', model], script: early(seen) });
    assert.equal(seen.early, true); assert.equal(lines(join(r.dir, 'ran.txt')), 1);
  });
}
await check('a request that enforces a schema waits for the end of the reply', async () => {
  const seen = {}; const r = await run({ cliArgs: ['--model', 'claude-opus-5-6'], env: { ...firstParty, ...format }, script: early(seen) });
  assert.ok(r.first.output_config?.format, 'fixture sent no output format');
  assert.equal(seen.early, false); assert.equal(lines(join(r.dir, 'ran.txt')), 1);
});
const failed = (id, dir, seen) => ({ content: [bash(id, 'echo x >> ran.txt')], stop: 'schema_enforcement_failed',
  beforeDelta: async () => { await sleep(2500); seen.early = existsSync(join(dir, 'ran.txt')); } });
const switchThenFail = seen => dir => async n => {
  if (n === 1) { active.setModel('claude-opus-5-6'); return { content: [bash('t1', 'sleep 2')], stop: 'tool_use' }; }
  if (n === 2) return failed('t2', dir, seen);
  if (n === 3) return { content: [bash('t3', 'echo x >> ran.txt')], stop: 'tool_use' };
};
await check('switching to Opus 5.6 mid-turn applies its schema handling to the next request', async () => {
  const seen = {}; const r = await run({ live: true, cliArgs: ['--model', 'claude-opus-5-5'], env: { ...firstParty, ...format }, script: switchThenFail(seen) });
  assert.equal(r.requests[1].body.model, 'claude-opus-5-6', 'model switch did not reach the second request');
  assert.equal(seen.early, false, 'tool started before the schema result was known');
  assert.equal(lines(join(r.dir, 'ran.txt')), 1, 'discarded tool call also ran');
});
await check('a schema failure after a tool already started is reported, not resent', async () => {
  const seen = {}; const r = await run({ cliArgs: ['--model', 'claude-opus-5-6'], script: dir => n => n === 1 ? failed('t1', dir, seen) : undefined });
  assert.equal(seen.early, true, 'precondition: tool did not start early');
  assert.equal(r.requests.length, 1); assert.equal(r.code, 1);
  assert.match(r.stdout, /did not match the required output schema/);
});

// Fast mode keeps working for sessions that did not choose a model themselves.
const fastEnv = { ...firstParty, CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS: '1' };
const fast = ['--settings', '{"fastMode":true}'];
for (const [label, options, model, speed] of [
  ['the built-in default', {}, 'claude-opus-5-5', 'fast'],
  ['a saved opus alias', { settings: { model: 'opus' } }, 'claude-opus-5-5', 'fast'],
  ['--model opus', { cliArgs: ['--model', 'opus'] }, 'claude-opus-5-6', undefined],
  ['a saved Opus 5.6 id', { settings: { model: 'claude-opus-5-6' } }, 'claude-opus-5-6', undefined],
  ['a pinned default Opus', { env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-6' } }, 'claude-opus-5-6', undefined],
  ['fast mode disabled', { env: { CLAUDE_CODE_DISABLE_FAST_MODE: '1' } }, 'claude-opus-5-6', undefined],
]) await check(`fast mode with ${label} runs ${model}${speed ? ' fast' : ''}`, async () => {
  const r = await run({ ...options, cliArgs: [...(options.cliArgs ?? []), ...fast], env: { ...fastEnv, ...options.env } });
  assert.deepEqual([r.first.model, r.first.speed], [model, speed]);
});

await check('fast mode without a confirmed account stays on the default Opus', async () => {
  const r = await run({ cliArgs: fast });
  assert.deepEqual([r.first.model, r.first.speed], ['claude-opus-5-6', undefined]);
});
await check('fast mode with a remembered account check runs claude-opus-5-5 fast', async () => {
  const r = await run({ cliArgs: fast, globalConfig: { penguinModeOrgEnabled: true } });
  assert.deepEqual([r.first.model, r.first.speed], ['claude-opus-5-5', 'fast']);
});

// The legacy top-level effortLevel only reaches models from before the medium default.
for (const [model, effort] of [['claude-opus-5-6', 'medium'], ['claude-sonnet-5-6', 'medium'], ['claude-sonnet-5-5', 'medium'],
  ['claude-haiku-5-5', 'medium'], ['claude-fable-5-2', 'medium'], ['claude-fable-5-1', 'low'], ['claude-opus-5', 'low'], ['claude-sonnet-5', 'low']]) {
  await check(`legacy effortLevel low gives ${model} ${effort}`, async () => {
    const r = await run({ cliArgs: ['--model', model], settings: { effortLevel: 'low' } });
    assert.equal(r.first.output_config?.effort, effort);
  });
}
await check('a level saved for Sonnet 5.6 itself still applies', async () => {
  const r = await run({ cliArgs: ['--model', 'claude-sonnet-5-6'], settings: { modelSettings: { 'claude-sonnet-5-6': { effortLevel: 'high' } } } });
  assert.equal(r.first.output_config?.effort, 'high');
});

// Sampling fields from CLAUDE_CODE_EXTRA_BODY: kept for a gateway, dropped where the API version rejects them.
const sampling = { CLAUDE_CODE_EXTRA_BODY: '{"temperature":0.3,"top_p":0.5,"top_k":5}' };
for (const [label, env, kept] of [['a custom gateway', { ANTHROPIC_BASE_URL: base }, true], ['the first-party API', firstParty, false], ['Vertex', vertex, false]]) {
  await check(`sampling fields are ${kept ? 'sent to' : 'dropped for'} ${label}`, async () => {
    const { first } = await run({ cliArgs: ['--model', 'claude-sonnet-4-6'], env: { ...env, ...sampling } });
    assert.deepEqual([first.temperature, first.top_p, first.top_k], kept ? [0.3, 0.5, 5] : [undefined, undefined, undefined]);
  });
}

// Vertex region: own override, then the 5.5 region, then the default region.
for (const [model, family] of [['claude-opus-5-6', 'OPUS'], ['claude-sonnet-5-6', 'SONNET']]) {
  for (const [env, region] of [
    [{}, 'us-east5'], [{ CLOUD_ML_REGION: 'eu' }, 'eu'],
    [{ CLOUD_ML_REGION: 'us-east5', [`VERTEX_REGION_CLAUDE_5_5_${family}`]: 'eu' }, 'eu'],
    [{ [`VERTEX_REGION_CLAUDE_5_5_${family}`]: 'eu', [`VERTEX_REGION_CLAUDE_5_6_${family}`]: 'us' }, 'us'],
  ]) await check(`Vertex ${model} with ${JSON.stringify(env)} uses ${region}`, async () => {
    const r = await run({ cliArgs: ['--model', model], env: { ...vertex, ...env } });
    assert.match(r.url, new RegExp(`/locations/${region}/`));
  });
}

// Bedrock: only the us and global profile groups have 5.6.
for (const [region, alias, id, extra] of [
  ['us-east-1', 'opus', 'us.anthropic.claude-opus-5-6'], ['us-east-1', 'sonnet', 'us.anthropic.claude-sonnet-5-6'],
  ['eu-west-1', 'opus', 'eu.anthropic.claude-opus-5-5'], ['eu-west-1', 'sonnet', 'eu.anthropic.claude-sonnet-4-5'],
  ['ap-northeast-1', 'opus', 'apac.anthropic.claude-opus-5-5'], ['ap-southeast-2', 'sonnet', 'apac.anthropic.claude-sonnet-4-5'],
  ['ca-central-1', 'opus', 'global.anthropic.claude-opus-5-6'],
  ['eu-west-1', 'opus', 'global.anthropic.claude-opus-5-6', { ANTHROPIC_BEDROCK_REGION_PREFIX: 'global' }],
]) await check(`Bedrock ${region} ${alias}${extra ? ' with a global prefix' : ''} uses ${id}`, async () => {
  const r = await run({ cliArgs: ['--model', alias], env: { ...bedrock(region), ...extra } });
  assert.ok(decodeURIComponent(r.url).includes(`/model/${id}`), r.url);
});
await check('Bedrock modelOverrides for Opus 5.6 is honored in the EU', async () => {
  const r = await run({ cliArgs: ['--model', 'opus'], env: bedrock('eu-west-1'), settings: { modelOverrides: { 'claude-opus-5-6': 'eu.custom.opus-56' } } });
  assert.ok(decodeURIComponent(r.url).includes('/model/eu.custom.opus-56'), r.url);
});

for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) await check(`${model} gets the short caution paragraph and no capability-limiting text`, async () => {
  const system = JSON.stringify((await run({ cliArgs: ['--model', model] })).first.system);
  assert.ok(system.includes('Sending content to an external service publishes it'), 'caution paragraph missing');
  for (const absent of ['For actions that are hard to reverse', 'The training of', 'video game', 'declining legitimate work']) assert.ok(!system.includes(absent), `contains "${absent}"`);
});

server.close();
console.log(log.join('\n'));
console.log(`entry: ${entry}\nartifacts: ${artifacts}`);
