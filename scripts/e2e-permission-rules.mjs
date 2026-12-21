#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Real compiled CLI, permission engine, settings validation and a real stdio MCP server;
// only the model API is scripted. Covers parameter-level MCP deny/ask rules, bare shell
// variable assignments in compound commands, and the "~" config-dir warning.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifacts = resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-permission-rules-')));
mkdirSync(artifacts, { recursive: true });
const sdk = join(repo, 'node_modules/@modelcontextprotocol/sdk/dist/esm/server');

let active;
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"input_tokens":100}');
    return;
  }
  const body = JSON.parse(raw);
  active.requests.push(body);
  const step = active.script[active.requests.length - 1];
  const content = step
    ? [{ type: 'tool_use', id: `probe_${active.requests.length}`, name: step.name, input: step.input }]
    : [{ type: 'text', text: 'PROBE_DONE' }];
  const message = { id: `msg_${active.requests.length}`, type: 'message', role: 'assistant', model: body.model, content,
    stop_reason: step ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } };
  const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(message));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  emit('message_start', { message: { ...message, content: [], stop_reason: null } });
  content.forEach((block, index) => {
    emit('content_block_start', { index, content_block: block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } });
    emit('content_block_delta', { index, delta: block.type === 'tool_use'
      ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } });
    emit('content_block_stop', { index });
  });
  emit('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 10 } });
  emit('message_stop', {});
  res.end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));

async function run(name, { cliArgs = [], script = [], env = {}, prompt = 'Exercise the fixture once.', mcp } = {}) {
  const dir = realpathSync(mkdtempSync(join(artifacts, `${name}-`)));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'settings.json'), '{}');
  active = { requests: [], script };
  const extra = [];
  if (mcp) {
    writeFileSync(join(dir, 'mcp-server.mjs'), `
import { McpServer } from ${JSON.stringify(join(sdk, 'mcp.js'))};
import { StdioServerTransport } from ${JSON.stringify(join(sdk, 'stdio.js'))};
import { z } from ${JSON.stringify(join(repo, 'node_modules/zod/index.js'))};
const s = new McpServer({ name: 'gh', version: '1.0.0' });
s.tool('create_pr', 'create pr', { repo: z.string() }, async ({ repo }) => ({ content: [{ type: 'text', text: 'MCP_RAN ' + repo }] }));
await s.connect(new StdioServerTransport());
`);
    extra.push('--mcp-config', JSON.stringify({ mcpServers: { gh: { command: 'bun', args: [join(dir, 'mcp-server.mjs')] } } }));
  }
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    ['PATH', 'HOME', 'TMPDIR', 'USER', 'SHELL', 'LANG'].includes(k)));
  Object.assign(childEnv, { CLAUDE_CONFIG_DIR: join(dir, 'config'), CLAUDE_CODE_PRODUCT_DIR: join(dir, 'config'),
    ANTHROPIC_API_KEY: 'isolated-dummy', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    DISABLE_AUTOUPDATER: '1', ...env });
  const argv = ['--print', prompt, '--output-format', 'stream-json', '--verbose', '--model', 'claude-haiku-5-5',
    '--strict-mcp-config', '--setting-sources', '', '--permission-mode', 'default', ...extra, ...cliArgs];
  const child = spawn(entry, argv, { cwd: dir, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', c => { stdout += c; });
  child.stderr.on('data', c => { stderr += c; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 40000);
  const exit = await new Promise(r => child.once('close', (code, signal) => r({ code, signal }))).finally(() => clearTimeout(timer));
  assert.equal(exit.signal, null, `CLI terminated: ${stderr.slice(0, 300)}`);
  assert.equal(exit.code, 0, `CLI exit ${exit.code}: ${stderr.slice(0, 300)}`);
  const results = active.requests.flatMap(r => r.messages).flatMap(m => Array.isArray(m.content) ? m.content : [])
    .filter(b => b.type === 'tool_result').map(b => typeof b.content === 'string' ? b.content : JSON.stringify(b.content));
  writeFileSync(join(dir, 'observed.json'), JSON.stringify({ argv, exit, results, stderr }, null, 2));
  return { dir, results, stderr, last: results.at(-1) ?? '' };
}

const rule = 'mcp__gh__create_pr(repo:acme*)';
const call = repo => [{ name: 'mcp__gh__create_pr', input: { repo } }];
const settings = permissions => ['--settings', JSON.stringify({ permissions })];
const bash = command => ({ name: 'Bash', input: { command, description: 'fixture' } });
const bashRun = (command, setup = [bash('ls')]) =>
  run('bash', { cliArgs: ['--tools', 'Bash'], script: [...setup, bash(command)] });
const log = [];
const check = (label, ok, detail) => { log.push(`${ok ? 'PASS' : 'FAIL'} ${label}`); assert.ok(ok, `${label}: ${detail}`); };

// MCP parameter rules: deny and ask narrow to one parameter; a non-matching value is untouched.
let r = await run('mcp-deny-match', { mcp: true, script: call('acme-x'), cliArgs: settings({ deny: [rule] }) });
check('deny rule blocks a matching parameter', /has been denied/.test(r.last), r.last);
r = await run('mcp-deny-nomatch', { mcp: true, script: call('other'), cliArgs: settings({ deny: [rule] }) });
check('deny rule leaves other values to the normal prompt', /haven't granted/.test(r.last) && !/MCP_RAN/.test(r.last), r.last);
r = await run('mcp-ask-match', { mcp: true, script: call('acme-x'), cliArgs: settings({ allow: ['mcp__gh__create_pr'], ask: [rule] }) });
check('ask rule overrides a whole-tool allow for a matching parameter', /haven't granted/.test(r.last) && !/MCP_RAN/.test(r.last), r.last);
r = await run('mcp-ask-nomatch', { mcp: true, script: call('other'), cliArgs: settings({ allow: ['mcp__gh__create_pr'], ask: [rule] }) });
check('ask rule does not affect other values', /MCP_RAN other/.test(r.last), r.last);
r = await run('mcp-allow-param', { mcp: true, script: call('acme-x'), cliArgs: settings({ allow: [rule] }) });
check('an allow rule cannot narrow to a parameter (it is skipped)', /haven't granted/.test(r.last) && !/MCP_RAN/.test(r.last), r.last);
r = await run('mcp-deny-malformed', { mcp: true, script: call('acme-x'), cliArgs: settings({ deny: ['mcp__gh__create_pr(acme*)'] }) });
check('a parameter rule without "name:" stays rejected', !/MCP_RAN/.test(r.last), r.last);

// Bare shell variable assignment in a compound command.
const approval = /requires? approval/;
r = await bashRun('X=1; ls', []);
check('X=1; ls runs without a prompt, even as the first call', !approval.test(r.last) && /config/.test(r.last), r.last);
r = await bashRun('X=1 && Y=2; ls');
check('chained plain assignments run', !approval.test(r.last) && /config/.test(r.last), r.last);
for (const command of ['PATH=/tmp; ls', 'IFS=x; ls', 'LD_PRELOAD=/tmp/x; ls', 'PYTHONSTARTUP=x; ls', 'PAGER=sh; ls', 'HOME=/tmp; ls', 'X=$(id); ls', 'X=a b; ls', 'X=1; touch nope.txt', 'FOO=bar ls']) {
  r = await bashRun(command);
  check(`${command} is not auto-allowed`, /requires? approval|was blocked|substitution/.test(r.last) && !existsSync(join(r.dir, 'nope.txt')), r.last);
}

// "~" in the config dir is not expanded; say so on stderr only.
r = await run('tilde', { env: { CLAUDE_CONFIG_DIR: '~/cfg', CLAUDE_CODE_PRODUCT_DIR: '~/cfg' } });
check('"~" config dir warns once on stderr', (r.stderr.match(/starts with "~"/g) ?? []).length === 1, r.stderr);
r = await run('tilde-clean');
check('an absolute config dir stays silent', !/starts with "~"/.test(r.stderr), r.stderr);

server.close();
console.log(log.join('\n'));
console.log(`artifacts: ${artifacts}`);
