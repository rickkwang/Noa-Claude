#!/usr/bin/env bun
// Stop hook: when this session edited files, run the fast repository checks
// before the turn may end. Exit 2 sends the failure back to the model; the
// harness block cap (NOA_CLAUDE_STOP_HOOK_BLOCK_CAP) bounds the retries, so
// this script keeps no counter of its own.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const EDIT_TOOLS = /"name":"(Edit|MultiEdit|Write|NotebookEdit)"/

let input = {}
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}')
} catch {}

// Prefer the session cwd: CLAUDE_PROJECT_DIR is the main checkout even
// inside a worktree.
const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd()
const transcript = input.transcript_path
if (!transcript || !existsSync(transcript)) process.exit(0)
if (!EDIT_TOOLS.test(readFileSync(transcript, 'utf8'))) process.exit(0)

const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' })
if (top.status !== 0) process.exit(0)
const root = top.stdout.trim()

const checks = ['scripts/check-source-conventions.mjs', 'scripts/check-doc-consistency.mjs']
  .filter(script => existsSync(join(root, script)))
const failures = []
for (const script of checks) {
  const run = spawnSync('bun', [script], { cwd: root, encoding: 'utf8', timeout: 60_000 })
  if (run.status !== 0) {
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim().split('\n').slice(-60).join('\n')
    failures.push(`$ bun ${script} (exit ${run.status ?? run.signal})\n${output}`)
  }
}
if (failures.length === 0) process.exit(0)

process.stderr.write(
  `Repository checks failed:\n\n${failures.join('\n\n')}\n\n` +
    'Fix failures caused by your changes. If a failure comes from files you did not change, ' +
    'do not edit them; report it instead.\n',
)
console.log('Checks failed')
process.exit(2)
