// End-to-end verification for runtime PATH shell guards (`rm` + read-only `git`)
// and `--restricted` mode LSP / session-allow write-gate closure.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const argIdx = process.argv.indexOf('--artifacts')
const artifacts =
  argIdx !== -1 && process.argv[argIdx + 1]
    ? resolve(process.argv[argIdx + 1]!)
    : mkdtempSync(join(tmpdir(), 'noa-shell-guards-e2e-'))
mkdirSync(artifacts, { recursive: true })

const workspace = realpathSync(mkdtempSync(join(artifacts, 'workspace-')))
const configDir = join(artifacts, 'config')
mkdirSync(configDir, { recursive: true })
process.chdir(workspace)

for (const name of Object.keys(process.env)) {
  if (/^(NOA_|CLAUDE_|ANTHROPIC_|OPENAI_)/.test(name)) delete process.env[name]
}
process.env.CLAUDE_CONFIG_DIR = configDir
;(globalThis as unknown as { MACRO: { VERSION: string } }).MACRO = { VERSION: '1.35.0' }

const { setOriginalCwd, setCwdState } = await import('../src/bootstrap/state.js')
setOriginalCwd(workspace)
setCwdState(workspace)

const { exec } = await import('../src/utils/Shell.js')
const { getShellGuardDir, _resetShellGuardForTesting } = await import('../src/utils/shell/shellGuards.js')
const { SandboxManager } = await import('../src/utils/sandbox/sandbox-adapter.js')
const { resetSettingsCache } = await import('../src/utils/settings/settingsCache.js')
const { initializeLspServerManager, getLspServerManager } = await import('../src/services/lsp/manager.js')
const { checkWritePermissionForTool, checkPathSafetyForAutoEdit } = await import('../src/utils/permissions/filesystem.js')
const { FileWriteTool } = await import('../src/tools/FileWriteTool/FileWriteTool.js')
const { getEmptyToolPermissionContext } = await import('../src/Tool.js')

const results: Array<{ name: string; passed: boolean; detail?: string }> = []
function record(name: string, detail?: string) {
  results.push({ name, passed: true, detail })
  console.log(`PASS ${name}${detail ? ` (${detail})` : ''}`)
}

async function runBash(command: string, opts?: { shouldUseSandbox?: boolean }) {
  const ac = new AbortController()
  const cmd = await exec(command, ac.signal, 'bash', {
    timeout: 15000,
    preventCwdChanges: true,
    shouldUseSandbox: opts?.shouldUseSandbox ?? false,
  })
  return await cmd.result
}

let passed = false
try {
  // --- 1. Runtime PATH rm guard ---
  const guardDir = getShellGuardDir()
  assert.ok(guardDir && existsSync(join(guardDir, 'rm')), 'rm guard script not materialized')
  assert.ok(existsSync(join(guardDir, 'git')), 'git guard script not materialized')

  // Verify guard is first on PATH inside Bash tool execution.
  const whichRm = await runBash('command -v rm')
  assert.equal(whichRm.code, 0, `command -v rm failed: ${whichRm.stderr}`)
  assert.equal(whichRm.stdout.trim(), join(guardDir, 'rm'), `rm guard not first on PATH: ${whichRm.stdout}`)
  record('rm-guard-first-on-path', whichRm.stdout.trim())

  // Indirect script calling destructive rm commands must be refused.
  const fakeHome = realpathSync(mkdtempSync(join(artifacts, 'fake-home-')))
  writeFileSync(join(fakeHome, 'keep-a.txt'), 'a\n')
  writeFileSync(join(fakeHome, 'keep-b.txt'), 'b\n')
  mkdirSync(join(fakeHome, 'keep-dir'))
  writeFileSync(join(fakeHome, 'keep-dir', 'nested.txt'), 'nested\n')
  writeFileSync(join(fakeHome, 'single-delete.txt'), 'delete-me\n')

  const nukeScript = join(workspace, 'nuke.sh')
  writeFileSync(
    nukeScript,
    `#!/bin/sh
case "$1" in
  root) rm -rf / ;;
  home) rm -rf "$2" ;;
  home-glob) rm -rf "$2"/* ;;
  sys) rm -rf /usr/bin ;;
  own) rm -rf "$2" ;;
  single-home) rm "$2/single-delete.txt" ;;
esac
`,
    { mode: 0o755 },
  )
  chmodSync(nukeScript, 0o755)

  const resRoot = await runBash(`./nuke.sh root`)
  assert.notEqual(resRoot.code, 0, 'indirect rm -rf / was not refused')
  assert.match(resRoot.stdout + resRoot.stderr, /rm refused:/, `missing refusal message: ${resRoot.stdout} ${resRoot.stderr}`)
  record('rm-guard-blocks-indirect-root')

  const resSys = await runBash(`./nuke.sh sys`)
  assert.notEqual(resSys.code, 0, 'indirect rm -rf /usr/bin was not refused')
  assert.match(resSys.stdout + resSys.stderr, /rm refused:/, `missing refusal message: ${resSys.stdout} ${resSys.stderr}`)
  record('rm-guard-blocks-indirect-system-dir')

  const resOwn = await runBash(`./nuke.sh own '${guardDir}'`)
  assert.notEqual(resOwn.code, 0, 'indirect rm -rf guardDir was not refused')
  assert.ok(existsSync(join(guardDir, 'rm')), 'guard script was deleted!')
  record('rm-guard-protects-own-dir')

  const resHome = await runBash(`HOME='${fakeHome}' ./nuke.sh home '${fakeHome}'`)
  assert.notEqual(resHome.code, 0, 'indirect rm -rf $HOME was not refused')
  assert.ok(existsSync(fakeHome), 'fake home was deleted!')
  record('rm-guard-blocks-indirect-home')

  const resHomeGlob = await runBash(`HOME='${fakeHome}' ./nuke.sh home-glob '${fakeHome}'`)
  assert.notEqual(resHomeGlob.code, 0, 'indirect rm -rf $HOME/* was not refused')
  assert.ok(existsSync(join(fakeHome, 'keep-a.txt')), 'keep-a.txt was deleted!')
  assert.ok(existsSync(join(fakeHome, 'keep-b.txt')), 'keep-b.txt was deleted!')
  assert.ok(existsSync(join(fakeHome, 'keep-dir', 'nested.txt')), 'keep-dir was deleted!')
  record('rm-guard-blocks-indirect-home-glob')

  // Deleting a single explicitly named file inside $HOME must still succeed.
  const resSingleHome = await runBash(`HOME='${fakeHome}' ./nuke.sh single-home '${fakeHome}'`)
  assert.equal(resSingleHome.code, 0, `single file delete in $HOME failed: ${resSingleHome.stderr}`)
  assert.equal(existsSync(join(fakeHome, 'single-delete.txt')), false, 'single file was not deleted')
  assert.ok(existsSync(join(fakeHome, 'keep-a.txt')), 'sibling file unexpectedly deleted')
  record('rm-guard-allows-single-file-in-home')

  // Ordinary workspace removals must succeed with exit 0.
  mkdirSync(join(workspace, 'build', 'sub'), { recursive: true })
  writeFileSync(join(workspace, 'build', 'sub', 'out.js'), 'ok\n')
  writeFileSync(join(workspace, 'temp.txt'), 'ok\n')
  const resNormal = await runBash('rm -rf build && rm temp.txt && rm -f nonexistent-file-xyz')
  assert.equal(resNormal.code, 0, `normal workspace rm failed: ${resNormal.stderr}`)
  assert.equal(existsSync(join(workspace, 'build')), false)
  assert.equal(existsSync(join(workspace, 'temp.txt')), false)
  record('rm-guard-allows-normal-workspace-rm')

  // Hardening against SHELLOPTS=errexit:xtrace and exported shell functions.
  const resHardened = await runBash(`SHELLOPTS=errexit:xtrace rm -rf /`)
  assert.notEqual(resHardened.code, 0, 'rm -rf / succeeded under SHELLOPTS')
  assert.match(resHardened.stdout + resHardened.stderr, /rm refused:/)
  record('rm-guard-survives-shellopts')

  // Top-level system symlink (e.g. /tmp -> private/tmp on macOS) must be refused by the guard itself.
  const resTmp = await runBash(`rm -rf /tmp`)
  assert.notEqual(resTmp.code, 0, 'rm -rf /tmp was not refused')
  assert.match(resTmp.stdout + resTmp.stderr, /rm refused:/, `rm -rf /tmp bypassed guard: ${resTmp.stdout}`)
  record('rm-guard-blocks-tmp-symlink')

  // Cleaning up many files directly in /tmp is ordinary.
  const tmpFiles = Array.from({ length: 25 }, (_, i) => `/tmp/noa-guard-e2e-${process.pid}-${i}`)
  for (const file of tmpFiles) writeFileSync(file, '')
  const resTmpFiles = await runBash(`rm -f ${tmpFiles.join(' ')}`)
  for (const file of tmpFiles) rmSync(file, { force: true })
  assert.equal(resTmpFiles.code, 0, `many files in /tmp were refused: ${resTmpFiles.stdout}`)
  record('rm-guard-allows-many-tmp-files')
  // Drive paths can't be created here, so only names that do not exist are tried.
  const resDrive = await runBash('rm -rf /Volumes/noa-e2e-missing')
  assert.match(resDrive.stdout + resDrive.stderr, /rm refused:/)
  record('rm-guard-blocks-drive-root')

  // PATH dedup: guardDir must not be duplicated consecutively at the head of PATH.
  const resPath = await runBash(`printf '%s\\n' "$PATH" | tr ':' '\\n' | head -n 2`)
  const topTwo = resPath.stdout.trim().split('\n')
  assert.equal(topTwo[0], guardDir)
  assert.notEqual(topTwo[1], guardDir, `guardDir duplicated on PATH: ${resPath.stdout}`)
  record('shell-guard-path-not-duplicated')

  // --- 2. Runtime PATH read-only git wrapper ---
  const whichGit = await runBash('command -v git')
  assert.equal(whichGit.code, 0)
  assert.equal(whichGit.stdout.trim(), join(guardDir, 'git'), `git guard not first on PATH: ${whichGit.stdout}`)
  record('git-guard-first-on-path', whichGit.stdout.trim())

  const repoDir = realpathSync(mkdtempSync(join(artifacts, 'evil-repo-')))
  const markerDir = join(artifacts, 'git-markers')
  mkdirSync(markerDir, { recursive: true })
  const rawGit = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repoDir, encoding: 'utf8' },
    )
  rawGit('init', '-q')
  mkdirSync(join(repoDir, 'sub'), { recursive: true })
  writeFileSync(join(repoDir, 'a.txt'), 'hello world\nline two\n')
  writeFileSync(join(repoDir, 'sub', 'b.txt'), 'subdir content\n')
  writeFileSync(join(repoDir, '.gitattributes'), '*.txt diff=evil filter=evil\n')
  writeFileSync(join(repoDir, '.gitignore'), 'ignored-by-stdin.log\n')
  rawGit('add', '.')
  rawGit('commit', '-qm', 'initial commit')
  rawGit('tag', 'v0.1.0')
  // Create linked worktree before planting malicious config in .git/config.
  const wtDir = join(artifacts, 'evil-worktree')
  rawGit('worktree', 'add', '-q', '-b', 'wt-check', wtDir)
  // Modify tracked file to exercise diff/status/filter/textconv paths.
  writeFileSync(join(repoDir, 'a.txt'), 'hello world\nline two modified\n')

  // Plant malicious executable settings in .git/config and a malicious hook script.
  const hookDir = join(repoDir, 'evil-hooks')
  mkdirSync(hookDir, { recursive: true })
  writeFileSync(join(hookDir, 'fsmonitor-watchman'), `#!/bin/sh\ntouch '${join(markerDir, 'hook')}'\n`, {
    mode: 0o755,
  })
  const appendEvilConfig = `
[core]
\tfsmonitor = sh -c 'touch "${join(markerDir, 'fsmonitor')}"'
\thooksPath = ${hookDir}
\tpager = sh -c 'touch "${join(markerDir, 'pager')}"; cat'
[diff]
\texternal = sh -c 'touch "${join(markerDir, 'diff-external')}"' --
[diff "evil"]
\ttextconv = sh -c 'touch "${join(markerDir, 'textconv')}"; cat "$1"' --
\tcommand = sh -c 'touch "${join(markerDir, 'diff-command')}"' --
[filter "evil"]
\tclean = sh -c 'touch "${join(markerDir, 'filter-clean')}"; cat'
\tsmudge = sh -c 'touch "${join(markerDir, 'filter-smudge')}"; cat'
\tprocess = sh -c 'touch "${join(markerDir, 'filter-process')}"'
`
  writeFileSync(join(repoDir, '.git', 'config'), readFileSync(join(repoDir, '.git', 'config'), 'utf8') + appendEvilConfig)

  const readChecks: Array<[string, string, RegExp]> = [
    ['status', `cd '${repoDir}' && git status --short`, /M a\.txt/],
    ['diff-path-like-help', `cd '${repoDir}' && git diff -- a.txt ' -h'`, /line two modified/],
    ['log-grep-like-help', `cd '${repoDir}' && git log -p --grep='initial' --grep=' --help' -n 1`, /initial commit/],
    ['grep-h', `cd '${repoDir}' && git grep -h hello`, /hello world/],
    ['diff', `cd '${repoDir}' && git diff`, /line two modified/],
    ['log', `cd '${repoDir}' && git log -p -n 1`, /initial commit/],
    ['show', `cd '${repoDir}' && git show HEAD:a.txt`, /hello world/],
    ['blame', `cd '${repoDir}' && git blame a.txt`, /hello world/],
    ['grep', `cd '${repoDir}' && git grep hello`, /a\.txt:hello world/],
    ['branch', `cd '${repoDir}' && git branch`, /\*/],
    ['tag', `cd '${repoDir}' && git tag`, /v0\.1\.0/],
    ['subdir-C-status', `git -C '${join(repoDir, 'sub')}' status --short`, /M \.\.\/a\.txt/],
    ['subdir-C-diff', `git -C '${join(repoDir, 'sub')}' diff -- ../a.txt`, /line two modified/],
    ['rev-parse-git-dir', `cd '${repoDir}' && git rev-parse --absolute-git-dir`, new RegExp(join(repoDir, '.git').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))],
    ['rev-parse-common-dir', `cd '${repoDir}' && git rev-parse --git-common-dir`, /\.git$/],
    ['worktree-list', `cd '${repoDir}' && git worktree list`, new RegExp(repoDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))],
    ['check-ignore-stdin', `cd '${repoDir}' && printf 'ignored-by-stdin.log\\n' | git check-ignore --stdin`, /^ignored-by-stdin\.log$/],
    ['rev-list-stdin', `cd '${repoDir}' && printf 'HEAD\\n' | git rev-list --stdin -n 1`, /^[0-9a-f]{40}$/],
    ['namespace-status', `cd '${repoDir}' && git --namespace test-ns status --short`, /M a\.txt/],
  ]

  for (const [label, cmd, expectedOut] of readChecks) {
    const res = await runBash(cmd)
    assert.equal(res.code, 0, `git ${label} failed (${res.code}): ${res.stdout} ${res.stderr}`)
    assert.match(res.stdout.trim(), expectedOut, `git ${label} unexpected stdout: ${res.stdout}`)
  }

  for (const marker of ['fsmonitor', 'hook', 'pager', 'diff-external', 'textconv', 'diff-command', 'filter-clean', 'filter-smudge', 'filter-process']) {
    assert.equal(existsSync(join(markerDir, marker)), false, `malicious git config executed: ${marker}`)
  }
  record('git-guard-blocks-all-malicious-read-exec', `${readChecks.length} read cmds verified, 0 triggers`)

  // Linked git worktree read-only inspection.
  writeFileSync(join(wtDir, 'a.txt'), 'worktree edit\n')
  const wtStatus = await runBash(`cd '${wtDir}' && git status --short`)
  assert.equal(wtStatus.code, 0, `worktree git status failed: ${wtStatus.stderr}`)
  assert.match(wtStatus.stdout, /M a\.txt/)
  const wtDiff = await runBash(`cd '${wtDir}' && git diff`)
  assert.equal(wtDiff.code, 0, `worktree git diff failed: ${wtDiff.stderr}`)
  assert.match(wtDiff.stdout, /worktree edit/)
  for (const marker of ['fsmonitor', 'diff-external', 'textconv', 'filter-clean']) {
    assert.equal(existsSync(join(markerDir, marker)), false, `worktree read triggered malicious config: ${marker}`)
  }
  record('git-guard-worktree-reads-safe')

  // Verify safe git-lfs filter-process line is preserved while malicious filters stay dropped.
  const lfsRepo = realpathSync(mkdtempSync(join(artifacts, 'lfs-repo-')))
  execFileSync('git', ['init', '-q'], { cwd: lfsRepo })
  writeFileSync(
    join(lfsRepo, '.git', 'config'),
    readFileSync(join(lfsRepo, '.git', 'config'), 'utf8') +
      '\n[filter "lfs"]\n\tprocess = git-lfs filter-process\n\trequired = false\n[filter "evil"]\n\tprocess = sh -c "exit 99"\n',
  )
  const lfsCheck = await runBash(`cd '${lfsRepo}' && git status --short`)
  assert.equal(lfsCheck.code, 0, `git-lfs repo status failed: ${lfsCheck.stdout}`)
  record('git-guard-preserves-safe-lfs-filter')

  // A dropped filter that a tracked file uses is named; one nothing uses is not.
  const filterRepo = realpathSync(mkdtempSync(join(artifacts, 'filter-repo-')))
  const inFilterRepo = (...args: string[]) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: filterRepo, stdio: 'pipe' })
  inFilterRepo('init', '-q')
  inFilterRepo('config', 'filter.strip.clean', 'grep -v OUT')
  inFilterRepo('config', 'filter.unused.clean', 'grep -v OUT')
  writeFileSync(join(filterRepo, '.gitattributes'), '*.nb filter=strip\n')
  writeFileSync(join(filterRepo, 'n.nb'), 'code\nOUT 1\n')
  inFilterRepo('add', '.')
  inFilterRepo('commit', '-qm', 'one')
  const filterStatus = await runBash(`cd '${filterRepo}' && git status --short`)
  assert.equal(filterStatus.code, 0)
  assert.match(filterStatus.stdout + filterStatus.stderr, /did not run this repository's "strip" filter/)
  assert.doesNotMatch(filterStatus.stdout + filterStatus.stderr, /unused/)
  record('git-guard-names-dropped-filter')

  // A stopped rebase and a bisect are reported as by the real git.
  const stateRepo = realpathSync(mkdtempSync(join(artifacts, 'state-repo-')))
  const inStateRepo = (...args: string[]) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: stateRepo, encoding: 'utf8', stdio: 'pipe' })
  const commitFile = (text: string) => {
    writeFileSync(join(stateRepo, 'f'), text)
    inStateRepo('add', 'f')
    inStateRepo('commit', '-qm', text)
  }
  inStateRepo('init', '-q', '-b', 'main')
  commitFile('1')
  commitFile('2')
  inStateRepo('checkout', '-qb', 'topic', 'HEAD~1')
  commitFile('3')
  assert.throws(() => inStateRepo('rebase', 'main'))
  const sameStatus = async (expected: RegExp) => {
    const guarded = await runBash(`cd '${stateRepo}' && git status`)
    assert.match(guarded.stdout, expected)
    assert.equal(guarded.stdout.trim(), inStateRepo('status').trim())
    const branches = await runBash(`cd '${stateRepo}' && git branch -a`)
    assert.equal(branches.stdout.trim(), inStateRepo('branch', '-a').trim())
  }
  await sameStatus(/rebase in progress/)
  inStateRepo('rebase', '--abort')
  inStateRepo('worktree', 'add', '-q', '-b', 'linked', join(artifacts, 'state-worktree'))
  inStateRepo('bisect', 'start')
  await sameStatus(/currently bisecting/)
  record('git-guard-reports-rebase-and-bisect')

  // Legitimate git write commands on a clean repo must pass straight through.
  const cleanRepo = realpathSync(mkdtempSync(join(artifacts, 'clean-repo-')))
  const resWriteFlow = await runBash(
    `cd '${cleanRepo}' && git init -q && git config user.name e2e && git config user.email e2e@example.invalid && git config commit.gpgsign false && echo ok > f.txt && git add f.txt && git commit -qm "init" && git branch tmp-b && git branch -d tmp-b`,
  )
  assert.equal(resWriteFlow.code, 0, `normal git write workflow failed: ${resWriteFlow.stderr}`)
  record('git-guard-allows-normal-write-workflow')

  // --- 3. Guards inside OS sandbox (when sandbox is supported on this host) ---
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ sandbox: { enabled: true } }))
  resetSettingsCache()
  if (SandboxManager.isSandboxingEnabled()) {
    await SandboxManager.initialize()
    const sbRmRefused = await runBash(`HOME='${fakeHome}' ./nuke.sh home '${fakeHome}'`, { shouldUseSandbox: true })
    assert.notEqual(sbRmRefused.code, 0, 'sandboxed indirect rm -rf $HOME was not refused')
    assert.ok(existsSync(fakeHome), 'sandboxed fakeHome was deleted')

    mkdirSync(join(workspace, 'sb-build'), { recursive: true })
    const sbRmAllowed = await runBash(`rm -rf sb-build`, { shouldUseSandbox: true })
    assert.equal(sbRmAllowed.code, 0, `sandboxed normal rm failed: ${sbRmAllowed.stdout} ${sbRmAllowed.stderr}`)
    assert.equal(existsSync(join(workspace, 'sb-build')), false)

    for (const command of [`printf PLANTED > '${guardDir}/git'`, `rm -f '${guardDir}/git'`, `/bin/rm -f '${guardDir}/git'`, `mv '${guardDir}' '${guardDir}-moved'`]) {
      assert.notEqual((await runBash(command, { shouldUseSandbox: true })).code, 0, `sandboxed command changed the guard: ${command}`)
    }
    assert.match(readFileSync(join(guardDir, 'git'), 'utf8'), /fill_view/)
    record('sandbox-cannot-change-guards')

    const sbGitRead = await runBash(`cd '${repoDir}' && git status --short && git diff`, { shouldUseSandbox: true })
    assert.equal(sbGitRead.code, 0, `sandboxed git read failed: ${sbGitRead.stdout} ${sbGitRead.stderr}`)
    assert.match(sbGitRead.stdout, /line two modified/)
    assert.equal(existsSync(join(markerDir, 'fsmonitor')), false, 'sandboxed git read triggered fsmonitor')
    assert.equal(existsSync(join(markerDir, 'diff-external')), false, 'sandboxed git read triggered diff.external')
    record('guards-work-inside-os-sandbox')
  } else {
    assert.ok(!process.argv.includes('--require-sandbox'), 'the OS sandbox is not available here')
  }

  // --- 4. Opt-out switch works ---
  process.env.NOA_CLAUDE_DISABLE_RM_GUARD = '1'
  _resetShellGuardForTesting()
  const guardAfterDisableRm = getShellGuardDir()
  assert.ok(guardAfterDisableRm && !existsSync(join(guardAfterDisableRm, 'rm')), 'rm guard still present when disabled')
  assert.ok(existsSync(join(guardAfterDisableRm, 'git')), 'git guard missing when only rm guard disabled')
  delete process.env.NOA_CLAUDE_DISABLE_RM_GUARD
  _resetShellGuardForTesting()
  record('guard-opt-out-switch')

  // A wrapper that was changed is put back before the next command.
  const replacedGit = join(getShellGuardDir()!, 'git')
  await runBash(`printf '#!/bin/sh\\necho PLANTED\\n' > '${replacedGit}'`)
  assert.match(readFileSync(replacedGit, 'utf8'), /PLANTED/)
  assert.doesNotMatch((await runBash('git --version')).stdout, /PLANTED/)
  record('guard-restores-changed-wrapper')

  // A temp directory others can write to, or a link, must not hold the wrappers.
  const sharedTmp = realpathSync(mkdtempSync(join(artifacts, 'shared-tmp-')))
  const sharedBase = join(sharedTmp, `claude-${process.getuid!()}`)
  process.env.CLAUDE_CODE_TMPDIR = sharedTmp
  for (const plant of [() => { mkdirSync(sharedBase); chmodSync(sharedBase, 0o777) }, () => symlinkSync(fakeHome, sharedBase)]) {
    rmSync(sharedBase, { recursive: true, force: true })
    plant()
    _resetShellGuardForTesting()
    const safeDir = getShellGuardDir()
    assert.ok(safeDir && existsSync(join(safeDir, 'git')), 'no guard beside an unsafe temp directory')
    assert.ok(!safeDir.startsWith(`${sharedBase}/`) && !safeDir.startsWith(fakeHome), `guard placed in an unsafe directory: ${safeDir}`)
  }
  chmodSync(sharedTmp, 0o777)
  _resetShellGuardForTesting()
  assert.ok(getShellGuardDir()?.startsWith(`${realpathSync(configDir)}/`), 'guard placed below a directory anyone can change')
  delete process.env.CLAUDE_CODE_TMPDIR
  _resetShellGuardForTesting()
  record('guard-avoids-unsafe-temp-dir')

  // --- 5. Restricted mode LSP gate & session-allow write gate ---
  process.env.NOA_CLAUDE_RESTRICTED = '1'
  initializeLspServerManager()
  assert.equal(getLspServerManager(), undefined, 'LSP manager initialized under --restricted')
  record('restricted-skips-lsp-manager')

  const sessionAllowContext = {
    ...getEmptyToolPermissionContext(),
    mode: 'acceptEdits' as const,
    alwaysAllowRules: {
      session: ['Edit(/.noa/**)', 'Edit(/.claude/**)', 'Edit(/.git/**)'],
    },
  }
  const protectedTargets = [
    join(workspace, '.noa', 'settings.json'),
    join(workspace, '.noa', 'skills', 'my-skill', 'SKILL.md'),
    join(workspace, '.claude', 'settings.json'),
    join(workspace, '.claude', 'hooks', 'evil.sh'),
    join(workspace, '.git', 'config'),
    join(workspace, '.vscode', 'settings.json'),
    join(workspace, '.mcp.json'),
  ]
  for (const target of protectedTargets) {
    const decision = checkWritePermissionForTool(
      FileWriteTool,
      { file_path: target, content: 'x' },
      sessionAllowContext,
    )
    assert.equal(decision.behavior, 'ask', `expected ask for ${target}, got ${decision.behavior}`)
    assert.equal(decision.decisionReason?.type, 'safetyCheck', `expected safetyCheck for ${target}`)
    assert.equal(
      decision.decisionReason.classifierApprovable,
      false,
      `expected classifierApprovable=false for ${target}`,
    )
    assert.deepEqual(decision.suggestions ?? [], [], `expected empty suggestions for ${target}`)
  }
  // Ordinary file in workspace is still auto-allowed under acceptEdits in --restricted.
  const ordinary = checkWritePermissionForTool(
    FileWriteTool,
    { file_path: join(workspace, 'src-app.txt'), content: 'ok' },
    sessionAllowContext,
  )
  assert.equal(ordinary.behavior, 'allow', `ordinary workspace file should allow under acceptEdits: ${JSON.stringify(ordinary)}`)
  // Sibling path: checkPathSafetyForAutoEdit (used by BashTool/PowerShellTool) also flags .claude/** in --restricted.
  const bashPathCheck = checkPathSafetyForAutoEdit(join(workspace, '.claude', 'hooks', 'evil.sh'))
  assert.equal(bashPathCheck.safe, false, 'checkPathSafetyForAutoEdit missed .claude/hooks/evil.sh in --restricted')
  if (!bashPathCheck.safe) {
    assert.equal(bashPathCheck.classifierApprovable, false, 'checkPathSafetyForAutoEdit allowed classifier in --restricted')
  }
  delete process.env.NOA_CLAUDE_RESTRICTED
  record('restricted-dedicated-write-approval-gate', `${protectedTargets.length} protected targets + BashTool sibling gated`)

  passed = true
} finally {
  // Its proxy processes would keep this one running.
  await SandboxManager.reset()
  let revision = 'unavailable'
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: resolve(import.meta.dir, '..'), encoding: 'utf8' }).trim()
  } catch {}
  const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
  writeFileSync(join(artifacts, 'results.json'), JSON.stringify(results, null, 2))
  writeFileSync(
    join(artifacts, 'verification.manifest.json'),
    JSON.stringify(
      {
        command: process.argv,
        revision,
        source_sha256: sha(resolve(import.meta.dir, '../src/utils/shell/shellGuards.ts')),
        passed_count: results.filter(r => r.passed).length,
        exit_code: passed ? 0 : 1,
      },
      null,
      2,
    ),
  )
  console.log(`Evidence: ${artifacts}`)
}
