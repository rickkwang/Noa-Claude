// @ts-nocheck
import chalk from 'chalk'
import { lstat, readlink, rm, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { getJobSocketPath, listJobs, stopJob } from 'src/utils/background/jobs.js'
import { readAllSessions } from 'src/utils/background/sessionRegistry.js'
import { logForDebugging } from 'src/utils/debug.js'
import { canonicalPath, getOwnInstallRoot } from 'src/utils/distribution.js'
import { getClaudeConfigHomeDir } from 'src/utils/envUtils.js'
import { execFileNoThrowWithCwd } from 'src/utils/execFileNoThrow.js'
import { getAncestorPidsAsync, isProcessRunning } from 'src/utils/genericProcessUtils.js'
import { gracefulShutdown } from 'src/utils/gracefulShutdown.js'
import { cleanupShellAliases } from 'src/utils/nativeInstaller/index.js'
import { writeToStdout } from 'src/utils/process.js'

interface UninstallOptions {
  purge?: boolean
  yes?: boolean
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await lstat(p)
    return true
  } catch {
    return false
  }
}

async function symlinkTargetsInto(
  symlinkPath: string,
  parentDir: string,
): Promise<boolean> {
  try {
    const stat = await lstat(symlinkPath)
    if (!stat.isSymbolicLink()) return false
    const raw = await readlink(symlinkPath)
    // Canonical on both sides: the link and the running copy may spell the same
    // directory differently (/tmp vs /private/tmp).
    const target = canonicalPath(resolve(symlinkPath, '..', raw))
    const parent = canonicalPath(parentDir)
    return target === parent || target.startsWith(parent + sep)
  } catch {
    return false
  }
}

function isDefaultConfigDir(dir: string): boolean {
  return canonicalPath(dir) === canonicalPath(join(homedir(), '.noa'))
}

async function confirmYesNo(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false
  const { createInterface } = await import('node:readline')
  return await new Promise<boolean>(res => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    rl.question(prompt, answer => {
      rl.close()
      res(/^y(es)?$/i.test(answer.trim()))
    })
  })
}

export async function uninstall(
  options: UninstallOptions = {},
): Promise<void> {

  const configHome = getClaudeConfigHomeDir()
  const installDir = getOwnInstallRoot()
  if (!installDir) {
    writeToStdout(
      'This copy is not an installed Noa Claude, so nothing was removed.\n' +
        'Run `noa uninstall` from the installed copy (~/.noa/install).\n',
    )
    await gracefulShutdown(1)
    return
  }
  // --purge only removes the default ~/.noa. A custom config directory may hold
  // data that is not Noa's, so the user deletes it by hand.
  if (options.purge && !isDefaultConfigDir(configHome)) {
    writeToStdout(
      `Refusing to purge ${configHome}: only the default ~/.noa is removed automatically.\n` +
        `To delete it yourself: rm -rf ${configHome}\n`,
    )
    await gracefulShutdown(1)
    return
  }
  const configPath = canonicalPath(configHome)
  if (!options.purge && (configPath === installDir || configPath.startsWith(installDir + sep))) {
    writeToStdout(
      `Refusing to uninstall: config ${configHome} is inside installation directory ${installDir}.\n` +
        'Move your config outside the installation directory before uninstalling.\n',
    )
    await gracefulShutdown(1)
    return
  }
  const binDir = join(homedir(), '.local', 'bin')
  const symlinkCandidates = [
    join(binDir, 'noa'),
    join(binDir, 'claude-agent'),
  ]

  const installDirExists = await pathExists(installDir)
  const symlinksToRemove: string[] = []
  for (const link of symlinkCandidates) {
    if (await symlinkTargetsInto(link, installDir)) {
      symlinksToRemove.push(link)
    }
  }

  if (!installDirExists && symlinksToRemove.length === 0 && !options.purge) {
    writeToStdout('Nothing to uninstall.\n')
    writeToStdout(
      `Did not find ${installDir} or any symlink pointing into it.\n`,
    )
    await gracefulShutdown(0)
    return
  }

  // Sessions started from this copy keep running the removed code, and any
  // session writes its transcript back into a purged config. Background
  // sessions are stopped first (every one on --purge, else those of this copy);
  // the one this uninstall runs in (its Bash tool, a hook) is left alone, since
  // stopping it would kill the uninstall too.
  const ancestors = new Set(await getAncestorPidsAsync(process.pid))
  // A session started through the `noa` link shows the link in its command line.
  const runsThisCopy = async (pid?: number): Promise<boolean> => {
    if (!pid) return false
    const { stdout } = await execFileNoThrowWithCwd('ps', ['-o', 'command=', '-p', String(pid)], { timeout: 3000 })
    return [installDir, ...symlinksToRemove].some(p => stdout.includes(p))
  }
  const liveJobs = (await listJobs()).filter(j => j.alive || j.sessionPid)
  const ownJob = liveJobs.find(j => ancestors.has(j.hostPid) || ancestors.has(j.sessionPid))
  const runningJobs: typeof liveJobs = []
  for (const job of liveJobs) {
    if (job !== ownJob && (options.purge || await runsThisCopy(job.alive ? job.hostPid : job.sessionPid))) {
      runningJobs.push(job)
    }
  }
  // Interactive sessions belong to someone's terminal: they are named, not stopped.
  const foreground = (await readAllSessions()).filter(s => s.alive && s.kind !== 'bg')
  const describe = (s: (typeof foreground)[number]) => `pid ${s.pid}${s.cwd ? `  ${s.cwd}` : ''}`
  if (options.purge && (ownJob || foreground.length > 0)) {
    writeToStdout(`Refusing to purge ${configHome} while Noa sessions that would write it back are running:\n`)
    if (ownJob) writeToStdout(`  background session ${ownJob.short}  (this uninstall runs in it)\n`)
    for (const s of foreground) writeToStdout(`  session ${describe(s)}${ancestors.has(s.pid) ? '  (this uninstall runs in it)' : ''}\n`)
    writeToStdout('Exit them, then run `noa uninstall --purge` from a plain terminal.\n')
    await gracefulShutdown(1)
    return
  }
  const foregroundHere: typeof foreground = []
  for (const s of foreground) {
    if (await runsThisCopy(s.pid)) foregroundHere.push(s)
  }

  writeToStdout('\nNoa Claude uninstall plan:\n')
  for (const job of runningJobs) {
    writeToStdout(`  stop session    ${job.short}${job.name ? `  ${job.name}` : ''}\n`)
  }
  if (ownJob) {
    writeToStdout(`  keep session    ${ownJob.short}  (runs this uninstall; exit it afterwards)\n`)
  }
  for (const s of foregroundHere) {
    writeToStdout(`  keep session    ${describe(s)}  (runs this copy; exit it afterwards)\n`)
  }
  for (const link of symlinksToRemove) {
    writeToStdout(`  remove symlink  ${link}\n`)
  }
  if (installDirExists) {
    writeToStdout(`  remove dir      ${installDir}\n`)
  }
  writeToStdout('  scrub shell aliases (.bashrc / .zshrc)\n')
  if (options.purge) {
    writeToStdout(
      chalk.yellow(
        `  PURGE config    ${configHome}  (settings, plugins, history)\n`,
      ),
    )
  } else {
    writeToStdout(
      `  keep config     ${configHome}  (pass --purge to remove)\n`,
    )
  }
  writeToStdout('\n')

  const proceed =
    options.yes === true || (await confirmYesNo('Proceed? [y/N] '))
  if (!proceed) {
    // No terminal to ask on: a script that forgot --yes must see a failure.
    const nonInteractive = !process.stdin.isTTY
    writeToStdout(
      nonInteractive
        ? 'Aborted: no terminal to confirm. Re-run with --yes.\n'
        : 'Aborted.\n',
    )
    await gracefulShutdown(nonInteractive ? 1 : 0)
    return
  }

  let failed = false
  for (const job of runningJobs) {
    // The host gives its session 5s before a SIGKILL.
    const pid = job.alive ? job.hostPid : job.sessionPid
    const requested = await stopJob(job)
    for (let i = 0; requested && i < 70 && pid && isProcessRunning(pid); i++) {
      await new Promise(r => setTimeout(r, 100))
    }
    if (requested && !(pid && isProcessRunning(pid))) {
      writeToStdout(`stopped background session ${job.short}\n`)
    } else {
      failed = true
      process.stderr.write(`Failed to stop background session ${job.short}\n`)
    }
  }

  for (const link of symlinksToRemove) {
    try {
      await unlink(link)
      writeToStdout(`removed ${link}\n`)
    } catch (err) {
      failed = true
      process.stderr.write(
        `Failed to remove ${link}: ${(err as Error).message}\n`,
      )
    }
  }

  if (installDirExists) {
    try {
      await rm(installDir, { recursive: true, force: true })
      writeToStdout(`removed ${installDir}\n`)
    } catch (err) {
      failed = true
      process.stderr.write(
        `Failed to remove ${installDir}: ${(err as Error).message}\n`,
      )
    }
  }

  try {
    const messages = await cleanupShellAliases()
    for (const m of messages) {
      writeToStdout(`${m.message}\n`)
    }
  } catch (err) {
    logForDebugging(
      `uninstall: cleanupShellAliases failed: ${(err as Error).message}`,
    )
  }

  if (options.purge) {
    if (await pathExists(configHome)) {
      try {
        await rm(configHome, { recursive: true, force: true })
        writeToStdout(`removed ${configHome}\n`)
      } catch (err) {
        failed = true
        process.stderr.write(
          `Failed to remove ${configHome}: ${(err as Error).message}\n`,
        )
      }
    }
    // The attach-socket dir under /tmp; left alone while it still holds a socket.
    await rmdir(dirname(getJobSocketPath('_'))).catch(() => {})
  }

  writeToStdout('\n')
  if (failed) {
    writeToStdout(
      'Uninstall finished with errors. Inspect the messages above and clean up manually if needed.\n',
    )
    await gracefulShutdown(1, 'other', { skipSessionEndHooks: true })
    return
  }

  writeToStdout('Noa Claude uninstalled.\n')
  if (!options.purge) {
    writeToStdout(
      `Config preserved at ${configHome}. Delete it manually if you no longer need it.\n`,
    )
  }
  writeToStdout('Not removed (delete by hand if you no longer need them):\n')
  if (process.platform === 'darwin') {
    writeToStdout(
      '  - Keychain items with service names starting with "Claude Code" (may include a config-directory suffix; other installs may share them)\n',
    )
  }
  writeToStdout('  - log caches outside the config directory (custom CLAUDE_CODE_CACHE_DIR or system noa cache)\n')
  writeToStdout('  - editor and terminal keybindings written by /terminal-setup\n')
  writeToStdout('  - Bun\'s package cache (~/.bun/install/cache), shared with other Bun projects\n')
  writeToStdout(
    'If you added `export PATH="$HOME/.local/bin:$PATH"` to your shell profile, remove it manually.\n',
  )
  // There is no session to end here, and the removed install no longer has the hook chunk.
  await gracefulShutdown(0, 'other', { skipSessionEndHooks: true })
}
