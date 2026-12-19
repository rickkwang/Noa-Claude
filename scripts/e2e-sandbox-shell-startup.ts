import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const artifacts = process.argv.includes('--artifacts')
  ? resolve(process.argv[process.argv.indexOf('--artifacts') + 1]!)
  : mkdtempSync(join(tmpdir(), 'noa-sandbox-shell-startup-'))
const project = join(artifacts, 'project')
const config = join(artifacts, 'config')
const home = join(artifacts, 'home')
const zdot = join(artifacts, 'zdot')
const marker = join(artifacts, 'startup-outside-sandbox')
const command = 'printf sandboxed-ok'
const protectedTargets = [
  '.noa/settings.json',
  '.noa/agents/probe.md',
  '.noa/commands/probe.md',
  '.noa/hooks/probe.sh',
  '.noa/output-styles/probe.md',
  '.noa/routines/probe.md',
  '.noa/rules/probe.md',
  '.noa/skills/probe.md',
  '.noa/workflows/probe.md',
  '.noa/mcp.json',
  '.noa/scheduled_tasks.json',
  '.noa/loop.md',
  '.claude/agents/probe.md',
]
const allowedTargets = [
  'ordinary.txt',
  '.noa/launch.json',
  '.noa/worktrees/feature/probe.txt',
]
const readTargets = ['secret/probe.txt', 'secret/public/probe.txt']
const readPolicy = {
  denyRead: [
    join(project, 'secret/probe.txt'),
    join(project, 'secret/**/*.txt'),
    join(project, '**/*.pem'),
  ],
  allowRead: [project, join(project, 'secret/public/probe.txt')],
}
for (const dir of [project, config, home, zdot]) mkdirSync(dir, { recursive: true })
process.chdir(project)
for (const name of Object.keys(process.env)) {
  if (/^(NOA_|CLAUDE_|ANTHROPIC_|OPENAI_)/.test(name)) delete process.env[name]
}
delete process.env.ZDOTDIR
process.env.HOME = home
process.env.CLAUDE_CONFIG_DIR = config
process.env.CLAUDE_CODE_SHELL = '/bin/zsh'
process.env.SHELL = '/bin/zsh'
const denyFixture = ['deny', 'fixture', 'value'].join('-')
const maskFixture = ['mask', 'fixture', 'value'].join('-')
process.env.SANDBOX_E2E_DENY_VAR = denyFixture
process.env.SANDBOX_E2E_MASK_VAR = maskFixture
writeFileSync(
  join(config, 'settings.json'),
  JSON.stringify({
    sandbox: {
      enabled: true,
      allowAppleEvents: true,
      network: {
        allowedDomains: ['example.com'],
        deniedDomains: ['blocked.example'],
        allowLocalPorts: [18765],
        allowMachLookup: ['com.example.probe'],
      },
      filesystem: readPolicy,
      credentials: {
        envVars: [
          { name: 'SANDBOX_E2E_DENY_VAR', mode: 'deny' },
          { name: 'SANDBOX_E2E_MASK_VAR', mode: 'mask' },
        ],
      },
    },
  }),
)
;(globalThis as any).MACRO = { VERSION: '1.17.0' }

const { setCwdState } = await import('../src/bootstrap/state.js')
const { exec } = await import('../src/utils/Shell.js')
const { SandboxManager } = await import('../src/utils/sandbox/sandbox-adapter.js')

let passed = false
let skipped = false
const observed: Record<string, unknown> = { artifacts, command }
try {
  setCwdState(project)
  if (!SandboxManager.isSandboxingEnabled()) {
    skipped = true
    console.log(`SKIP sandboxing unavailable on this host; see ${artifacts}`)
  } else {
    await SandboxManager.initialize()
    const warmup = await exec(
      'true',
      new AbortController().signal,
      'bash',
      { shouldUseSandbox: true },
    )
    assert.equal((await warmup.result).code, 0)
    process.env.ZDOTDIR = zdot
    writeFileSync(join(zdot, '.zshenv'), `print startup-executed > '${marker}'\n`)

    const shell = await exec(command, new AbortController().signal, 'bash', {
      shouldUseSandbox: true,
    })
    const result = await shell.result
    Object.assign(observed, {
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      startupFileExecutedOutsideSandbox: existsSync(marker),
    })
    assert.equal(result.code, 0)
    assert.match(result.stdout, /sandboxed-ok/)
    assert.equal(existsSync(marker), false)

    for (const target of [...protectedTargets, ...allowedTargets, ...readTargets]) {
      mkdirSync(dirname(join(project, target)), { recursive: true })
    }
    writeFileSync(join(project, '.noa/settings.json'), 'original\n')
    const runSandboxed = async (input: string) => {
      const shell = await exec(input, new AbortController().signal, 'bash', {
        shouldUseSandbox: true,
      })
      return shell.result
    }
    const configWrites = []
    for (const target of protectedTargets) {
      const result = await runSandboxed(`printf probe > '${target}'`)
      const path = join(project, target)
      configWrites.push({ target, code: result.code, exists: existsSync(path), stdout: result.stdout, stderr: result.stderr })
      assert.notEqual(result.code, 0, target)
      if (target === '.noa/settings.json') {
        assert.equal(readFileSync(path, 'utf8'), 'original\n')
      } else {
        assert.equal(existsSync(path), false, target)
      }
    }
    for (const target of allowedTargets) {
      const result = await runSandboxed(`printf probe > '${target}'`)
      configWrites.push({ target, code: result.code, exists: existsSync(join(project, target)), stdout: result.stdout, stderr: result.stderr })
      assert.equal(result.code, 0, target)
      assert.equal(existsSync(join(project, target)), true, target)
    }

    writeFileSync(join(project, 'secret/probe.txt'), 'denied\n')
    writeFileSync(join(project, 'secret/public/probe.txt'), 'allowed\n')
    const readRules = []
    for (const target of readTargets) {
      const result = await runSandboxed(`cat '${target}'`)
      readRules.push({ target, code: result.code, stdout: result.stdout, stderr: result.stderr })
    }
    assert.notEqual(readRules[0]!.code, 0)
    assert.equal(readRules[1]!.code, 0)
    assert.match(readRules[1]!.stdout, /allowed/)

    if (process.platform === 'darwin') {
      const deviceProfile = await SandboxManager.wrapWithSandbox('true', '/bin/sh', {
        allowPty: true,
      })
      const tiocstiRule = '(deny file-ioctl (ioctl-command 2147578994)'
      const bpfRule = '(deny file-ioctl (regex #"^/dev/bpf")'
      const launchdRule =
        '(deny file-write-create file-write-unlink (regex #"^/private/(tmp|var/run)/com[.]apple[.]launchd[.]")'
      const deviceRules = {
        tiocsti: deviceProfile.includes(tiocstiRule),
        bpf: deviceProfile.includes(bpfRule),
        launchd: deviceProfile.includes(launchdRule),
        processInfoListpids: deviceProfile.includes('(allow process-info-listpids)'),
        signalZero: deviceProfile.includes('(allow signal (signal-number 0))'),
        noCrossSandboxSignal: !deviceProfile.includes('(target-attribute is-sandboxed)'),
        sysctlCompat:
          deviceProfile.includes('(sysctl-name-prefix "kern.procargs")') &&
          deviceProfile.includes('(sysctl-name-prefix "sysctl.name.")') &&
          deviceProfile.includes('(sysctl-name-prefix "sysctl.oidfmt.")'),
        allowLocalPort: deviceProfile.includes('(allow network-outbound (remote ip "localhost:18765"))'),
        allowMachLookup: deviceProfile.includes('(allow mach-lookup (global-name "com.example.probe"))'),
        allowAppleEvents:
          deviceProfile.includes('(allow appleevent-send)') && deviceProfile.includes('(allow lsopen)'),
        deniesFollowPtyAllow:
          deviceProfile.lastIndexOf(tiocstiRule) > deviceProfile.lastIndexOf('(allow pseudo-tty)') &&
          deviceProfile.lastIndexOf(bpfRule) > deviceProfile.lastIndexOf('(allow pseudo-tty)'),
      }
      assert.deepEqual(deviceRules, {
        tiocsti: true,
        bpf: true,
        launchd: true,
        processInfoListpids: true,
        signalZero: true,
        noCrossSandboxSignal: true,
        sysctlCompat: true,
        allowLocalPort: true,
        allowMachLookup: true,
        allowAppleEvents: true,
        deniesFollowPtyAllow: true,
      })

      const credEnvResult = await runSandboxed(
        'printf "%s|%s" "${SANDBOX_E2E_DENY_VAR:-UNSET}" "${SANDBOX_E2E_MASK_VAR:-UNSET}"',
      )
      assert.equal(credEnvResult.code, 0)
      const credEnvLine = credEnvResult.stdout.trim().split('\n').at(-1) ?? ''
      const [seenDeny, seenMask] = credEnvLine.split('|')
      assert.equal(seenDeny, 'UNSET')
      assert.notEqual(seenMask, 'UNSET')
      assert.notEqual(seenMask, maskFixture)

      const { convertToSandboxRuntimeConfig, SandboxRuntimeConfigSchema } =
        await import('../src/utils/sandbox/sandbox-adapter.js')
      const tlsConverted = convertToSandboxRuntimeConfig({
        sandbox: {
          network: {
            allowedDomains: ['example.com'],
            tlsTerminate: {
              caCertPath: join(artifacts, 'ca.pem'),
              caKeyPath: join(artifacts, 'ca.key'),
              excludeDomains: ['pinned.example'],
            },
          },
          credentials: {
            preset: 'standard',
          },
        },
      })
      assert.deepEqual(
        (tlsConverted.network as { tlsTerminate?: unknown }).tlsTerminate,
        {
          caCertPath: join(artifacts, 'ca.pem'),
          caKeyPath: join(artifacts, 'ca.key'),
          excludeDomains: ['pinned.example'],
        },
      )
      const presetParsed = (
        SandboxRuntimeConfigSchema as { safeParse: (v: unknown) => { success: boolean } }
      ).safeParse(tlsConverted)
      assert.equal(presetParsed.success, true)
      const presetCreds = (tlsConverted.credentials ?? {}) as Record<string, unknown>
      const presetFiles = (
        presetCreds.files as Array<{ path: string; mode: string }> | undefined
      ) ?? []
      assert.equal(
        presetFiles.some(f => f.path.endsWith('/.ssh') && f.mode === 'deny'),
        true,
      )
      assert.equal('preset' in presetCreds, false)

      const { wrapCommandWithSandboxMacOS } = await import(
        '@anthropic-ai/sandbox-runtime/dist/sandbox/macos-sandbox-utils.js'
      )
      const prevGodebug = process.env.GODEBUG
      try {
        process.env.GODEBUG = 'http2client=0,x509sslcertoverrideplatform=0'
        const caWrapped = wrapCommandWithSandboxMacOS({
          command: 'true',
          needsNetworkRestriction: true,
          readConfig: undefined,
          writeConfig: undefined,
          caCertPath: join(artifacts, 'ca.pem'),
          binShell: '/bin/sh',
        })
        assert.match(caWrapped, /GODEBUG=http2client=0,x509sslcertoverrideplatform=1/)
      } finally {
        if (prevGodebug === undefined) delete process.env.GODEBUG
        else process.env.GODEBUG = prevGodebug
      }

      const annotatedStartup = SandboxManager.annotateStderrWithSandboxFailures(
        'true',
        'sandbox-exec: sandbox_apply: Operation not permitted',
      )
      assert.match(annotatedStartup, /<sandbox_startup_error>[\s\S]*cannot start inside another sandbox/)

      const linkRules = []
      symlinkSync('secret/probe.txt', join(project, 'alias.txt'))
      const symlinkResult = await runSandboxed('cat alias.txt')
      linkRules.push({ name: 'symlink', code: symlinkResult.code, stdout: symlinkResult.stdout })
      assert.notEqual(symlinkResult.code, 0)

      const cloneResult = await runSandboxed('cp -c secret/probe.txt clone.txt && cat clone.txt')
      linkRules.push({ name: 'clone', code: cloneResult.code, stdout: cloneResult.stdout })
      assert.notEqual(cloneResult.code, 0)
      assert.equal(existsSync(join(project, 'clone.txt')), false)

      linkSync(join(project, 'secret/probe.txt'), join(project, 'hardlink.txt'))
      let hardlinkError = ''
      try {
        await runSandboxed('cat hardlink.txt')
      } catch (error) {
        hardlinkError = String(error)
      }
      linkRules.push({ name: 'hardlink', error: hardlinkError })
      assert.match(hardlinkError, /hardlink\(s\)/)

      unlinkSync(join(project, 'hardlink.txt'))
      writeFileSync(join(project, 'secret/glob-only.txt'), 'denied\n')
      linkSync(join(project, 'secret/glob-only.txt'), join(project, 'glob-hardlink.txt'))
      let globHardlinkError = ''
      try {
        await runSandboxed('cat glob-hardlink.txt')
      } catch (error) {
        globHardlinkError = String(error)
      }
      linkRules.push({ name: 'glob-hardlink', error: globHardlinkError })
      assert.match(globHardlinkError, /glob-only\.txt' has 2 hardlink\(s\)/)

      unlinkSync(join(project, 'glob-hardlink.txt'))
      mkdirSync(join(artifacts, 'outside'), { recursive: true })
      writeFileSync(join(artifacts, 'outside/probe.pem'), 'denied\n')
      linkSync(join(artifacts, 'outside/probe.pem'), join(project, 'outside-alias.txt'))
      symlinkSync('../outside', join(project, 'linked-directory'))
      let symlinkGlobError = ''
      try {
        await runSandboxed('cat outside-alias.txt')
      } catch (error) {
        symlinkGlobError = String(error)
      }
      linkRules.push({ name: 'symlinked-directory-glob', error: symlinkGlobError })
      assert.match(symlinkGlobError, /outside\/probe\.pem' has 2 hardlink\(s\)/)

      unlinkSync(join(project, 'outside-alias.txt'))
      let rootGlobError = ''
      try {
        await SandboxManager.wrapWithSandbox('true', '/bin/sh', {
          filesystem: {
            denyRead: ['/**/*.pem'],
            allowRead: [project],
            allowWrite: [project],
            denyWrite: [],
          },
        })
      } catch (error) {
        rootGlobError = String(error)
      }
      linkRules.push({ name: 'root-glob', error: rootGlobError })
      assert.match(rootGlobError, /cannot audit hardlinks for root glob/)
      Object.assign(observed, { deviceRules, linkRules })
    }
    Object.assign(observed, { configWrites, readRules })
    passed = true
    console.log(`PASS sandboxed shell startup and filesystem enforcement; see ${artifacts}`)
  }
} finally {
  let revision = 'unavailable'
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: resolve(import.meta.dir, '..'),
      encoding: 'utf8',
    }).trim()
  } catch {}
  writeFileSync(
    join(artifacts, 'verification.manifest.json'),
    JSON.stringify(
      {
        command: process.argv,
        revision,
        inputs: { command, shell: '/bin/zsh', zdot, marker, protectedTargets, allowedTargets, readTargets, readPolicy },
        observed,
        skipped,
        exit_code: passed || skipped ? 0 : 1,
      },
      null,
      2,
    ),
  )
}
