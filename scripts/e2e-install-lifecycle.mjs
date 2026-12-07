#!/usr/bin/env node
// Lifecycle of the curl-installed copy, end to end: install, reinstall, failed
// and successful update, uninstall, purge. Packs the working tree (tracked and
// untracked, not ignored), installs it with install.sh into throwaway HOME
// directories, and drives the real CLI. The successful update reaches GitHub and
// `bun install` reaches the npm registry.
//
// Evidence is kept in dist/e2e-install-lifecycle/<UTC stamp>/: summary.json
// (command, revision, snapshot digest, every check and step), inputs.txt (the
// packed files), noa-snapshot.tar.gz, and steps/NN.log (argv, env, exit status,
// full output). Evidence is written even when the run aborts midway.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '..')
const startedAt = new Date()
const stamp = startedAt.toISOString().replace(/[:.]/g, '-')
const artifacts = join(repo, 'dist', 'e2e-install-lifecycle', stamp)
const work = mkdtempSync(join(tmpdir(), 'noa-lifecycle-'))
const home = join(work, 'home')
const bin = join(home, '.local', 'bin', 'noa')
const configDir = join(home, '.noa')
const defaultInstall = join(configDir, 'install')
const customInstall = join(work, 'custom') // absolute, spelled through the tmpdir
const tarball = join(work, 'noa.tar.gz')
const snapshot = join(work, 'pkg', 'Noa-Claude-1.19.0')
const installScript = readFileSync(join(repo, 'install.sh'), 'utf8')
const steps = []
const checks = []
let failures = 0
let files = []
let tarballBytes = Buffer.alloc(0)
let bunVersion = ''

mkdirSync(join(artifacts, 'steps'), { recursive: true })

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const entry = (dir) => join(dir, 'bin', 'noa.js')
const linkTarget = () => (existsSync(bin) ? readlinkSync(bin) : null)
const git = (args) =>
  spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout.trim()

function check(name, ok, detail = '') {
  checks.push({ name, ok, ...(ok ? {} : { detail }) })
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`)
}

// Runs one command with a clean environment (PATH and HOME only, plus `env`),
// writes its evidence to steps/NN.log, and returns the exit status and output.
function step(argv, { cwd, env = {}, input, note = '' } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd,
    input,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, ...env },
  })
  const status = r.status ?? `signal ${r.signal}`
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`
  const id = String(steps.length + 1).padStart(2, '0')
  const log = `steps/${id}.log`
  writeFileSync(
    join(artifacts, log),
    [
      `$ ${argv.join(' ')}`,
      `cwd: ${cwd ?? process.cwd()}`,
      `env: ${JSON.stringify({ HOME: env.HOME ?? home, ...env })}`,
      ...(input === undefined ? [] : [`stdin sha256: ${sha256(input)}`]),
      `exit: ${status}`,
      '--- output ---',
      output,
    ].join('\n'),
  )
  steps.push({ id, argv, env, note, status, log })
  return { status, output }
}

const install = (env = {}, note = 'install.sh from the working tree') =>
  step(['bash', '-s'], {
    input: installScript,
    note,
    env: { NOA_INSTALL_REPO_TARBALL_URL: `file://${tarball}`, ...env },
  })

function writeEvidence(fatal) {
  if (tarballBytes.length > 0) {
    writeFileSync(join(artifacts, 'noa-snapshot.tar.gz'), tarballBytes)
  }
  writeFileSync(join(artifacts, 'inputs.txt'), `${files.join('\n')}\n`)
  const passed = checks.filter((c) => c.ok).length
  writeFileSync(
    join(artifacts, 'summary.json'),
    `${JSON.stringify(
      {
        command: 'bun run e2e:install',
        startedAt,
        finishedAt: new Date(),
        revision: git(['rev-parse', 'HEAD']),
        workingTreeDirty: git(['status', '--porcelain']) !== '',
        snapshot: {
          file: 'noa-snapshot.tar.gz',
          sha256: sha256(tarballBytes),
          files: files.length,
        },
        runtime: {
          node: process.version,
          bun: bunVersion,
          platform: process.platform,
          arch: process.arch,
        },
        checks,
        steps,
        fatal: fatal ? String(fatal.stack ?? fatal) : null,
        result: { passed, total: checks.length, failures },
      },
      null,
      2,
    )}\n`,
  )
}

let fatal = null
try {
  // 1. Snapshot the working tree the way a release tarball would look.
  files = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: repo,
    encoding: 'utf8',
  })
    .stdout.split('\0')
    .filter((rel) => rel && existsSync(join(repo, rel)))
  for (const rel of files) {
    mkdirSync(dirname(join(snapshot, rel)), { recursive: true })
    if (lstatSync(join(repo, rel)).isSymbolicLink()) {
      symlinkSync(readlinkSync(join(repo, rel)), join(snapshot, rel))
    } else {
      copyFileSync(join(repo, rel), join(snapshot, rel))
    }
  }
  spawnSync('tar', ['-czf', tarball, '-C', join(work, 'pkg'), 'Noa-Claude-1.19.0'])
  tarballBytes = readFileSync(tarball)
  bunVersion = step(['bun', '--version']).output.trim()
  mkdirSync(join(home, '.local', 'bin'), { recursive: true })

  // Refuse foreign targets before touching their contents.
  const foreignTarget = join(work, 'foreign-target')
  mkdirSync(foreignTarget)
  writeFileSync(join(foreignTarget, 'sentinel.txt'), 'important')
  const foreignInstall = install({ NOA_INSTALL_TARGET_DIR: foreignTarget })
  check('install refuses a foreign target', foreignInstall.status === 1)
  check('foreign target data preserved', readFileSync(join(foreignTarget, 'sentinel.txt'), 'utf8') === 'important')

  // 2. Default install: canonical link, launcher works from anywhere, config written.
  const d = install()
  check('default install exits 0', d.status === 0, d.output.slice(-300))
  check(
    'default link is canonical',
    linkTarget() === join(realpathSync(home), '.noa', 'install', 'bin', 'noa.js'),
    linkTarget(),
  )
  check(
    'launcher runs from another cwd',
    step([bin, '--version'], { cwd: work }).output.includes('Noa Claude'),
  )
  // An unrelated `claude` on the npm prefix is not a leftover Noa install.
  const npmShim = join(work, 'npm-shim')
  const npmPrefix = join(work, 'npm-prefix')
  mkdirSync(join(npmPrefix, 'bin'), { recursive: true })
  writeFileSync(join(npmPrefix, 'bin', 'claude'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(npmPrefix, 'bin', 'claude'), 0o755)
  mkdirSync(npmShim)
  writeFileSync(join(npmShim, 'npm'), `#!/bin/sh\necho ${npmPrefix}\n`)
  chmodSync(join(npmShim, 'npm'), 0o755)
  const doctor = step([bin, 'doctor'], {
    cwd: work,
    env: { PATH: `${npmShim}:${join(home, '.local', 'bin')}:${process.env.PATH}` },
    note: 'doctor with an unrelated claude on the npm prefix',
  })
  check(
    'doctor reports the curl install without foreign-install warnings',
    doctor.status === 0 &&
      doctor.output.includes('Running: curl') &&
      !doctor.output.includes('npm-prefix'),
    doctor.output.slice(-600),
  )
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, 'marker-settings.json'), '{"marker":true}\n')
  writeFileSync(join(configDir, 'marker-history.jsonl'), '{"marker":true}\n')

  // 3. Custom install through the /tmp spelling, then the reinstall that
  //    `noa update` performs with the canonical spelling.
  const c1 = install(
    { NOA_INSTALL_TARGET_DIR: customInstall, NOA_INSTALL_FORCE_SYMLINK: '1' },
    'custom install, absolute path through tmpdir',
  )
  check('custom install exits 0', c1.status === 0, c1.output.slice(-300))
  const canonicalCustom = join(realpathSync(work), 'custom')
  const c2 = install(
    { NOA_INSTALL_TARGET_DIR: canonicalCustom },
    'reinstall over own link, canonical spelling',
  )
  check(
    'reinstall over own link with canonical spelling exits 0',
    c2.status === 0 && linkTarget() === entry(canonicalCustom),
    c2.output.slice(-300),
  )

  // Existing source launchers must hand off to the installed copy without force.
  const sourceHome = join(work, 'source-home')
  const sourceBin = join(sourceHome, '.local', 'bin', 'noa')
  mkdirSync(dirname(sourceBin), { recursive: true })
  mkdirSync(join(snapshot, '.git'))
  mkdirSync(join(snapshot, 'dist'), { recursive: true })
  copyFileSync(entry(snapshot), join(snapshot, 'dist', 'cli'))
  chmodSync(join(snapshot, 'dist', 'cli'), 0o755)
  for (const sourceEntry of [entry(snapshot), join(snapshot, 'dist', 'cli')]) {
    if (existsSync(sourceBin)) unlinkSync(sourceBin)
    symlinkSync(sourceEntry, sourceBin)
    const migrated = step(['bash', join(snapshot, 'install.sh')], {
      cwd: snapshot,
      env: { HOME: sourceHome },
      note: `install over source entry ${sourceEntry}`,
    })
    check(`source ${basename(dirname(sourceEntry))} entry migrates without force`,
      migrated.status === 0 && readlinkSync(sourceBin) === entry(join(realpathSync(sourceHome), '.noa', 'install')), migrated.output.slice(-400))
    check('source checkout survives migration', existsSync(join(snapshot, '.git')) && existsSync(sourceEntry))
  }

  const unconfirmedUpdate = step(['bun', entry(canonicalCustom), 'update'], {
    env: { NOA_INSTALL_REF: 'v1.19.0' },
    note: 'non-interactive update must fail when confirmation is unavailable',
  })
  check('unconfirmed update exits 1 and requests --yes',
    unconfirmedUpdate.status === 1 && unconfirmedUpdate.output.includes('Re-run with --yes'), unconfirmedUpdate.output)
  check('unconfirmed update preserves install and link', existsSync(entry(canonicalCustom)) && linkTarget() === entry(canonicalCustom))

  // Configuration inside the install must be rejected before any replacement or deletion.
  const nestedConfig = join(canonicalCustom, 'user-config')
  const nestedHistory = join(nestedConfig, 'history.jsonl')
  for (const action of ['update', 'reinstall', 'uninstall']) {
    mkdirSync(nestedConfig, { recursive: true })
    writeFileSync(join(nestedConfig, 'settings.json'), '{}\n')
    writeFileSync(nestedHistory, 'keep history\n')
    const env = { CLAUDE_CONFIG_DIR: nestedConfig }
    const guarded = action === 'reinstall'
      ? install({ ...env, NOA_INSTALL_TARGET_DIR: canonicalCustom }, 'reinstall with nested config')
      : step(['bun', entry(canonicalCustom), action, '--yes'], {
          env: { ...env, NOA_INSTALL_REF: 'v1.19.0' },
          note: `${action} with nested config`,
        })
    check(`${action} refuses nested config`, guarded.status === 1 && guarded.output.includes('inside'), guarded.output.slice(-400))
    check(`${action} preserves nested history`, existsSync(nestedHistory) && readFileSync(nestedHistory, 'utf8') === 'keep history\n')
    // Keep the remaining cases independent when running against the unfixed code.
    if (action === 'update' && guarded.status === 0 || !existsSync(entry(canonicalCustom))) {
      install({ NOA_INSTALL_TARGET_DIR: canonicalCustom }, 'restore fixture after destructive regression')
    }
  }

  const shimDir = join(work, 'link-failure-shim')
  mkdirSync(shimDir)
  writeFileSync(join(shimDir, 'ln'), '#!/bin/sh\nexit 73\n')
  chmodSync(join(shimDir, 'ln'), 0o755)
  const oldMarker = join(canonicalCustom, 'old-install-marker')
  writeFileSync(oldMarker, 'original copy')
  const linkFailure = install({ NOA_INSTALL_TARGET_DIR: canonicalCustom, PATH: `${shimDir}:${process.env.PATH}` }, 'failed link creation')
  check('link creation failure exits 73', linkFailure.status === 73, linkFailure.output.slice(-300))
  check('link creation failure keeps original entry', linkTarget() === entry(canonicalCustom))
  check('link creation failure keeps original install', existsSync(oldMarker))
  check('link staging directories are cleaned', !step(['bash', '-c', 'compgen -G "$HOME/.local/bin/.noa-link.*"']).output.trim())
  if (!existsSync(bin)) symlinkSync(entry(canonicalCustom), bin)

  // 4. Checkout copies must not act on the installed copy.
  const notInstalled = 'not an installed Noa Claude'
  const checkoutUninstall = step(['bun', entry(repo), 'uninstall', '--yes'], {
    note: 'uninstall from the source checkout',
  })
  check(
    'uninstall from a checkout refuses',
    checkoutUninstall.status === 1 && checkoutUninstall.output.includes(notInstalled),
    checkoutUninstall.output.slice(-200),
  )
  check('checkout refusal removed nothing', existsSync(entry(canonicalCustom)))
  const checkoutUpdate = step(['bun', entry(repo), 'update', '--yes'], {
    note: 'update from the source checkout',
  })
  check(
    'update from a checkout refuses',
    checkoutUpdate.status === 1 && checkoutUpdate.output.includes(notInstalled),
    checkoutUpdate.output.slice(-200),
  )

  // 5. Forced download path: NOA_INSTALL_REF skips the release lookup, and the
  //    proxy makes curl fail with exit 7. The update must report exactly that and
  //    leave the installed copy runnable.
  const failed = step(['bun', entry(canonicalCustom), 'update', '--yes'], {
    note: 'update with the download forced to fail',
    env: {
      NOA_INSTALL_REF: 'v1.19.0',
      HTTPS_PROXY: 'http://127.0.0.1:9',
      HTTP_PROXY: 'http://127.0.0.1:9',
    },
  })
  check('failed download exits with curl status 7', failed.status === 7, `status=${failed.status}`)
  check(
    'failed update reached the download step',
    failed.output.includes('re-running the curl installer') &&
      failed.output.includes('curl: (7)'),
    failed.output.slice(-300),
  )
  const stillRuns = step(['bun', entry(canonicalCustom), '--version'])
  check(
    'installed copy still runs after the failed update',
    stillRuns.output.includes('Noa Claude'),
    stillRuns.output.slice(-200),
  )

  // 6. A global link owned by someone else is never followed or removed.
  const project = join(work, 'project')
  mkdirSync(join(project, 'bin'), { recursive: true })
  writeFileSync(join(project, 'bin', 'noa.js'), '')
  writeFileSync(join(project, 'package.json'), '{"name":"someone-else"}')
  writeFileSync(join(project, 'keep.txt'), 'keep')
  unlinkSync(bin)
  symlinkSync(entry(project), bin)
  const foreign = step(['bun', entry(canonicalCustom), 'uninstall', '--yes'], {
    note: 'uninstall with a foreign global link',
  })
  check('uninstall with foreign link exits 0', foreign.status === 0, foreign.output.slice(-300))
  check('custom copy removed', !existsSync(canonicalCustom))
  check('foreign project intact', existsSync(join(project, 'keep.txt')))
  check('foreign link kept', linkTarget() === entry(project))

  // 7. Refuse HOME and its ancestors at install time, even through symlinks.
  const guardHome = join(work, 'home-guard')
  mkdirSync(guardHome)
  writeFileSync(join(work, 'home-sentinel.txt'), 'home')
  for (const target of [guardHome, work, '/']) {
    const guardInstall = install(
      { HOME: guardHome, NOA_INSTALL_TARGET_DIR: target },
      'refuse HOME or an ancestor as the install root',
    )
    check(`install refuses dangerous target ${target}`,
      guardInstall.status === 1 && guardInstall.output.includes('refusing to install into HOME or its ancestor'),
      guardInstall.output)
  }
  check('HOME guard kept the sentinel', readFileSync(join(work, 'home-sentinel.txt'), 'utf8') === 'home')
  check('HOME guard did not install a copy', !existsSync(entry(guardHome)))

  // 8. Purge boundary and config retention, on a fresh default install.
  const d2 = install({ NOA_INSTALL_FORCE_SYMLINK: '1' }, 'default reinstall for purge checks')
  check('default reinstall exits 0', d2.status === 0, d2.output.slice(-300))
  const purgeRefused = step(['bun', entry(defaultInstall), 'uninstall', '--purge', '--yes'], {
    note: 'purge with CLAUDE_CONFIG_DIR set to HOME',
    env: { CLAUDE_CONFIG_DIR: home },
  })
  check(
    'purge with config dir = HOME refuses',
    purgeRefused.status === 1 && purgeRefused.output.includes('Refusing to purge'),
    `status=${purgeRefused.status} ${purgeRefused.output.slice(-200)}`,
  )
  check('refused purge kept the install', existsSync(entry(defaultInstall)))
  check('refused purge kept the markers', existsSync(join(configDir, 'marker-history.jsonl')))
  // A custom config directory is never removed automatically, even with other data in it.
  const docs = join(work, 'Documents')
  mkdirSync(docs, { recursive: true })
  writeFileSync(join(docs, 'work.txt'), 'important')
  const customPurge = step(['bun', entry(defaultInstall), 'uninstall', '--purge', '--yes'], {
    note: 'purge with a custom config directory that holds other data',
    env: { CLAUDE_CONFIG_DIR: docs },
  })
  check(
    'purge with a custom config dir refuses and prints the rm command',
    customPurge.status === 1 && customPurge.output.includes(`rm -rf ${docs}`),
    `status=${customPurge.status} ${customPurge.output.slice(-200)}`,
  )
  check('custom config directory kept its data', existsSync(join(docs, 'work.txt')))

  // Recovery must not depend on valid settings, global config, or credentials.
  const settingsFile = join(configDir, 'settings.json')
  const globalFile = join(configDir, '.config.json')
  const settingsBefore = readFileSync(settingsFile, 'utf8')
  const globalBefore = existsSync(globalFile) ? readFileSync(globalFile, 'utf8') : null
  for (const fixture of ['settings', 'global', 'credentials']) {
    writeFileSync(settingsFile, fixture === 'settings' ? '{invalid' : settingsBefore)
    if (fixture === 'global') writeFileSync(globalFile, '{invalid')
    else if (globalBefore !== null) writeFileSync(globalFile, globalBefore)
    else rmSync(globalFile, { force: true })
    const refused = step([bin, 'uninstall'], {
      note: `non-interactive uninstall with broken ${fixture}`,
      env: fixture === 'credentials' ? { ANTHROPIC_AUTH_TOKEN: 'fixture-token' } : {},
    })
    check(`uninstall reaches confirmation with broken ${fixture}`,
      refused.status === 1 && refused.output.includes('Re-run with --yes'), refused.output)
    check(`unconfirmed uninstall preserves copy with broken ${fixture}`, existsSync(entry(defaultInstall)))
  }
  writeFileSync(settingsFile, '{invalid')
  writeFileSync(globalFile, '{invalid')
  const version = step([bin, '--version'])
  check('version works with broken settings and global config', version.status === 0 && version.output.includes('Noa Claude'), version.output)
  const badOption = step([bin, 'uninstall', '--yes', '--unknown'])
  check('uninstall rejects unknown options without deleting', badOption.status === 1 && existsSync(entry(defaultInstall)))
  const help = step([bin, 'uninstall', '--help'])
  check('uninstall help works with broken config', help.status === 0 && help.output.includes('--purge') && existsSync(entry(defaultInstall)), help.output)

  const normal = step([bin, 'uninstall', '--yes'], {
    note: 'normal uninstall with broken settings, global config and credentials; config kept',
    env: { ANTHROPIC_AUTH_TOKEN: 'fixture-token' },
  })
  check('normal uninstall exits 0', normal.status === 0, normal.output.slice(-300))
  check(
    'normal uninstall removed directory and link',
    !existsSync(defaultInstall) && linkTarget() === null,
  )
  check('normal uninstall kept the config markers', existsSync(join(configDir, 'marker-settings.json')))
  check('normal uninstall preserves broken config contents',
    readFileSync(settingsFile, 'utf8') === '{invalid' && readFileSync(globalFile, 'utf8') === '{invalid')

  // Background sessions: --bg refuses an untrusted folder, a session skips
  // onboarding (nobody can answer it), and uninstall stops every session except
  // the one it runs in. A SessionStart hook runs the uninstall inside a session,
  // so no model is involved.
  const dBg = install({}, 'default reinstall for background sessions')
  check('reinstall for background sessions exits 0', dBg.status === 0, dBg.output.slice(-300))
  const arm = join(work, 'uninstall-arm')
  const uninstallOut = join(work, 'uninstall-in-session.out')
  const hook = join(work, 'session-start-hook.sh')
  const hookRuns = join(work, 'session-start-hook.runs')
  const purgeOut = join(work, 'purge-in-session.out')
  writeFileSync(hook, `#!/bin/sh\necho run >> '${hookRuns}'\n[ -f '${arm}' ] || exit 0\nrm '${arm}'\n'${bin}' uninstall --purge --yes > '${purgeOut}' 2>&1\necho exit=$? >> '${purgeOut}'\n'${bin}' uninstall --yes > '${uninstallOut}' 2>&1\necho exit=$? >> '${uninstallOut}'\n`)
  chmodSync(hook, 0o755)
  writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(settingsBefore), hooks: { SessionStart: [{ hooks: [{ type: 'command', command: hook, timeout: 120 }] }] } }))
  const { theme: _theme, hasCompletedOnboarding: _onboarded, ...globalRest } = globalBefore === null ? {} : JSON.parse(globalBefore)
  writeFileSync(globalFile, JSON.stringify(globalRest))
  const untrusted = step([bin, '--bg', 'hi'], { cwd: work, note: '--bg in an untrusted folder' })
  check('--bg refuses an untrusted folder', untrusted.status === 1 && untrusted.output.includes('Workspace not trusted'), untrusted.output.slice(-300))
  writeFileSync(globalFile, JSON.stringify({ ...globalRest, projects: { [realpathSync(work)]: { hasTrustDialogAccepted: true } } }))
  const sessionRunning = (short) => spawnSync('pgrep', ['-f', `bg-pty-host ${short}`]).status === 0
  const launch = (note) => {
    const r = step([bin, '--bg', 'hi'], { cwd: work, note })
    return r.output.match(/backgrounded · ([0-9a-f]{8})/)?.[1]
  }
  // A startup prompt nobody can see (here: approving a new ANTHROPIC_API_KEY) lists the session under Needs input.
  const keyed = step([bin, '--bg', 'hi'], { cwd: work, note: 'background session with a new API key', env: { ANTHROPIC_API_KEY: ['sk', 'e2e', 'unapproved', '0123456789abcdef'].join('-') } })
  const keyedShort = keyed.output.match(/backgrounded · ([0-9a-f]{8})/)?.[1]
  const keyedState = () => existsSync(join(configDir, 'jobs', `${keyedShort}`, 'state.json')) ? JSON.parse(readFileSync(join(configDir, 'jobs', keyedShort, 'state.json'), 'utf8')) : {}
  for (let i = 0; i < 30 && keyedState().tempo !== 'blocked'; i++) spawnSync('sleep', ['1'])
  check('a startup prompt in a background session shows as needing input',
    keyedState().tempo === 'blocked' && String(keyedState().needs).includes('startup prompt'), JSON.stringify(keyedState()))
  spawnSync('pkill', ['-f', `bg-pty-host ${keyedShort}`])
  const other = launch('background session to be stopped')
  // Arm the hook only after this session's own hook has run.
  for (let i = 0; i < 60 && !existsSync(hookRuns); i++) spawnSync('sleep', ['1'])
  check('background session starts in a trusted folder and runs its hook', !!other && sessionRunning(other) && existsSync(hookRuns))
  writeFileSync(arm, '')
  const own = launch('background session whose SessionStart hook runs uninstall')
  for (let i = 0; i < 60 && !(existsSync(uninstallOut) && readFileSync(uninstallOut, 'utf8').includes('exit=')); i++) {
    spawnSync('sleep', ['1'])
  }
  const purgeInSession = existsSync(purgeOut) ? readFileSync(purgeOut, 'utf8') : ''
  writeFileSync(join(artifacts, 'steps', 'purge-in-session.out'), purgeInSession)
  check('purge refuses inside a session that would write the config back',
    purgeInSession.includes('Refusing to purge') && purgeInSession.includes(`background session ${own}`) && purgeInSession.includes('exit=1'),
    purgeInSession.slice(-400))
  const inSession = existsSync(uninstallOut) ? readFileSync(uninstallOut, 'utf8') : ''
  writeFileSync(join(artifacts, 'steps', 'uninstall-in-session.out'), inSession)
  check('second session also skips onboarding and runs the armed hook', !existsSync(arm), inSession.slice(-300))
  check('uninstall inside a session finishes', inSession.includes('exit=0') && !existsSync(defaultInstall) && linkTarget() === null, inSession.slice(-400))
  check('uninstall stops the other session', inSession.includes(`stopped background session ${other}`) && !sessionRunning(other), inSession.slice(-400))
  check('uninstall keeps the session it runs in', inSession.includes(`keep session    ${own}`) && sessionRunning(own), inSession.slice(-400))
  spawnSync('pkill', ['-f', `bg-pty-host ${own}`])

  const d3 = install({}, 'default reinstall before purge')
  check('reinstall before purge exits 0', d3.status === 0, d3.output.slice(-300))
  // Installation and uninstall --purge must also recover from broken config.
  writeFileSync(settingsFile, '{invalid')
  writeFileSync(globalFile, '{invalid')
  const purge = step([bin, 'uninstall', '--purge', '--yes'], {
    note: 'purge with broken settings, global config and credentials',
    env: { ANTHROPIC_AUTH_TOKEN: 'fixture-token' },
  })
  check('normal purge exits 0', purge.status === 0, purge.output.slice(-300))
  check('normal purge removed the config directory', !existsSync(configDir))
  // Shared with the default config of this machine's real user: only an empty one must go.
  const socketDir = `/tmp/noa-bg-${userInfo().uid}`
  check('normal purge left no empty socket directory', !existsSync(socketDir) || readdirSync(socketDir).length > 0)

  // 9. Successful update through the real CLI, with NOA_INSTALL_REF pinning the
  //    release so the download path runs. The custom copy must be replaced by the
  //    release tarball (it lacks files added after v1.19.0) and keep its link.
  const c3 = install({ NOA_INSTALL_TARGET_DIR: customInstall }, 'custom install before update')
  check('custom install before update exits 0', c3.status === 0, c3.output.slice(-300))
  const hookFile = join(customInstall, 'src', 'hooks', 'notifs', 'useUpdateAvailableNotification.ts')
  check('custom copy starts from the working-tree snapshot', existsSync(hookFile))
  const update = step(['bun', entry(canonicalCustom), 'update', '--yes'], {
    note: 'successful update to the pinned release v1.19.0',
    env: { NOA_INSTALL_REF: 'v1.19.0' },
  })
  check('successful update exits 0', update.status === 0, update.output.slice(-300))
  check(
    'update downloaded the pinned release',
    update.output.includes('Downloading Noa Claude source (v1.19.0)') &&
      update.output.includes('Installed: Noa Claude'),
    update.output.slice(-300),
  )
  check('update kept the custom link', linkTarget() === entry(canonicalCustom), linkTarget())
  check('update replaced the copy with the release', !existsSync(hookFile))
  const updated = step(['bun', entry(canonicalCustom), '--version'])
  check('updated copy starts', updated.output.includes('Noa Claude'), updated.output.slice(-200))
} catch (err) {
  fatal = err
  failures += 1
  console.error(err)
} finally {
  writeEvidence(fatal)
  // Removing the installed copies' node_modules takes ~15s; CI runners are discarded anyway.
  // A failed check can leave a background session from the installed copies running.
  spawnSync('pkill', ['-f', work])
  if (!process.env.CI) rmSync(work, { recursive: true, force: true })
}

const passed = checks.filter((c) => c.ok).length
console.log(`\n${passed}/${checks.length} checks passed${fatal ? ' (run aborted)' : ''}`)
console.log(`evidence: dist/e2e-install-lifecycle/${stamp}`)
process.exit(failures === 0 ? 0 : 1)
