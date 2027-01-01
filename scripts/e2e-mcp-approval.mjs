#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// `noa mcp list` and `noa mcp get` must not start a project MCP server the user has not approved.
// The fixture server only leaves a marker file, so the marker shows whether it was started.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifacts = realpathSync(resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-mcp-approval-e2e-'))));

const approve = { enableAllProjectMcpServers: true };
const cases = {
  'untrusted-unapproved': { started: false, status: 'Pending approval' },
  'untrusted-approved-by-project-settings': { files: { 'settings.json': approve }, started: false, status: 'Pending approval' },
  'untrusted-approved-by-local-settings': { files: { 'settings.local.json': approve }, started: false, status: 'Pending approval' },
  'trusted-unapproved': { trusted: true, started: false, status: 'Pending approval' },
  'trusted-rejected': { trusted: true, files: { 'settings.local.json': { disabledMcpjsonServers: ['fixture'] } }, started: false, status: 'Rejected' },
  'trusted-approved': { trusted: true, files: { 'settings.local.json': { enabledMcpjsonServers: ['fixture'] } }, started: true, status: 'Failed to connect' },
  'user-server': { user: true, started: true, status: 'Failed to connect' },
};

async function run(name, command) {
  const scenario = cases[name];
  const dir = join(artifacts, name, command[0]);
  const workspace = join(dir, 'workspace'), config = join(dir, 'config'), marker = join(dir, 'started');
  mkdirSync(join(workspace, '.noa'), { recursive: true });
  mkdirSync(config, { recursive: true });
  const mcpServers = { fixture: { command: '/usr/bin/touch', args: [marker] } };
  if (!scenario.user) writeFileSync(join(workspace, '.noa', 'mcp.json'), JSON.stringify({ mcpServers }));
  for (const [file, content] of Object.entries(scenario.files ?? {})) writeFileSync(join(workspace, '.noa', file), JSON.stringify(content));
  writeFileSync(join(config, '.config.json'), JSON.stringify({
    ...(scenario.user ? { mcpServers } : {}),
    projects: scenario.trusted ? { [workspace]: { hasTrustDialogAccepted: true } } : {},
  }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => ['PATH', 'HOME', 'TMPDIR', 'USER', 'SHELL', 'LANG'].includes(k)));
  const output = await new Promise((done, reject) => {
    execFile(entry, ['mcp', ...command], { cwd: workspace, env: { ...env, CLAUDE_CONFIG_DIR: config, DISABLE_AUTOUPDATER: '1' }, timeout: 30000 }, (error, out, err) => error ? reject(new Error(`${err || error}`)) : done(out));
  });
  assert.ok(output.includes(scenario.status), `expected "${scenario.status}" in: ${output}`);
  assert.equal(existsSync(marker), scenario.started, `server started: ${existsSync(marker)}`);
  return output;
}

const results = await Promise.all(['list', 'get'].map(async command => {
  const rows = [];
  for (const name of Object.keys(cases)) {
    const row = { scenario: `${command}-${name}`, passed: true };
    try { row.output = await run(name, command === 'get' ? ['get', 'fixture'] : ['list']); }
    catch (error) { Object.assign(row, { passed: false, failure: String(error) }); }
    console.log(`${row.passed ? 'PASS' : 'FAIL'} ${row.scenario}${row.failure ? `: ${row.failure}` : ''}`);
    rows.push(row);
  }
  return rows;
}));
const exit_code = results.flat().some(r => !r.passed) ? 1 : 0;
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
writeFileSync(join(artifacts, 'verification.manifest.json'), JSON.stringify({
  command: [process.execPath, ...process.argv.slice(1)], entry,
  revision: git('rev-parse', 'HEAD') + (git('status', '--porcelain') ? '-dirty' : ''),
  results: results.flat(), exit_code,
}, null, 2));
console.log(`Evidence: ${artifacts}`);
process.exitCode = exit_code;
