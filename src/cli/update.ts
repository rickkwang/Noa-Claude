// @ts-nocheck
import chalk from 'chalk'
import { sep } from 'node:path'
import {
  canonicalPath,
  curlInstallerUrl,
  getOwnInstallRoot,
  NOA_CURL_INSTALL_COMMAND,
} from 'src/utils/distribution.js'
import { getClaudeConfigHomeDir } from 'src/utils/envUtils.js'
import { logForDebugging } from 'src/utils/debug.js'
import { gracefulShutdown } from 'src/utils/gracefulShutdown.js'
import {
  fetchLatestReleaseTag,
  hasExplicitInstallSource,
  isCurrentVersionAtLeast,
  stripTagPrefix,
} from 'src/utils/latestRelease.js'
import { writeToStdout } from 'src/utils/process.js'
import { getInitialSettings } from 'src/utils/settings/settings.js'

async function confirmYesNo(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false
  const { createInterface } = await import('node:readline')
  return await new Promise<boolean>(resolve => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    rl.question(prompt, answer => {
      rl.close()
      resolve(/^y(es)?$/i.test(answer.trim()))
    })
  })
}

async function runCurlReinstall(autoConfirm: boolean): Promise<void> {
  // Reinstall over the copy that is running, not wherever the global link points.
  // Without an identity, guessing a target could leave the real install behind.
  const installDir = getOwnInstallRoot()
  if (!installDir) {
    writeToStdout(
      'This copy is not an installed Noa Claude, so it cannot tell where to update.\n' +
        'Update from the installed launcher instead: noa update\n',
    )
    await gracefulShutdown(1)
    return
  }
  const configDir = canonicalPath(getClaudeConfigHomeDir())
  if (configDir === installDir || configDir.startsWith(installDir + sep)) {
    writeToStdout(
      `Refusing to update: config ${configDir} is inside installation directory ${installDir}.\n` +
        'Move your config outside the installation directory before updating.\n',
    )
    await gracefulShutdown(1)
    return
  }
  writeToStdout('\n')
  writeToStdout(
    'Noa Claude updates by re-running the curl installer.\n',
  )

  // The installer script comes from the release it installs, not from master:
  // master can carry changes that no release has shipped. NOA_INSTALL_REF names
  // the release explicitly; escape-hatch sources without a ref keep master.
  let scriptRef = process.env.NOA_INSTALL_REF || 'master'
  if (!hasExplicitInstallSource()) {
    const latestTag = await fetchLatestReleaseTag()
    if (!latestTag) {
      // Without the latest tag the target is unknown, and the installer's own
      // fallback could be older than this copy. Refuse rather than guess.
      writeToStdout(
        chalk.red(
          'Could not determine the latest release (GitHub unreachable or rate-limited). Not updating.',
        ) + '\n',
      )
      writeToStdout('To choose a release yourself: NOA_INSTALL_REF=<tag> noa update\n')
      await gracefulShutdown(1)
      return
    }
    scriptRef = latestTag
    const upToDate = isCurrentVersionAtLeast(MACRO.VERSION, latestTag)
    if (upToDate) {
      writeToStdout(
        chalk.green(`Noa Claude is up to date (${MACRO.VERSION})`) + '\n',
      )
      writeToStdout('To repair a corrupted install, re-run the installer:\n')
      writeToStdout(chalk.bold(`  ${NOA_CURL_INSTALL_COMMAND}\n`))
      await gracefulShutdown(0)
      return
    }
    if (upToDate === null) {
      writeToStdout(
        chalk.yellow(
          `Current version (${MACRO.VERSION}) is not a release version; proceeding without a version check.`,
        ) + '\n',
      )
    } else {
      writeToStdout(
        `New version available: ${stripTagPrefix(latestTag)} (current: ${MACRO.VERSION})\n`,
      )
    }
  }

  const scriptUrl = curlInstallerUrl(scriptRef)
  writeToStdout('Command:\n')
  writeToStdout(chalk.bold(`  curl -fsSL ${scriptUrl} | bash\n`))
  writeToStdout('\n')

  const proceed =
    autoConfirm || (await confirmYesNo('Run this now? [y/N] '))
  if (!proceed) {
    const nonInteractive = !process.stdin.isTTY
    writeToStdout(nonInteractive
      ? 'Aborted: no terminal to confirm. Re-run with --yes.\n'
      : 'Aborted. Run the command above to update manually.\n')
    await gracefulShutdown(nonInteractive ? 1 : 0)
    return
  }

  const { spawn } = await import('node:child_process')
  const code: number = await new Promise(resolve => {
    // The URL is passed as $1, not spliced into the script: NOA_INSTALL_REF comes
    // from the environment. pipefail: a failed download must fail the update.
    const child = spawn(
      'bash',
      ['-o', 'pipefail', '-c', 'curl -fsSL "$1" | bash', 'noa-update', scriptUrl],
      {
        stdio: 'inherit',
        env: { ...process.env, NOA_INSTALL_TARGET_DIR: installDir },
      },
    )
    child.on('exit', c => resolve(c ?? 1))
    child.on('error', err => {
      process.stderr.write(`Failed to spawn installer: ${err.message}\n`)
      resolve(1)
    })
  })
  // The installer may have already replaced this running copy's lazy chunks.
  await gracefulShutdown(code, 'other', { skipSessionEndHooks: true })
}

export async function update(options: { yes?: boolean } = {}) {
  writeToStdout(`Current version: ${MACRO.VERSION}\n`)

  const channel = getInitialSettings()?.autoUpdatesChannel ?? 'latest'
  writeToStdout(`Checking for updates to ${channel} version...\n`)

  logForDebugging('update: Starting update check')

  await runCurlReinstall(options.yes === true)
}
