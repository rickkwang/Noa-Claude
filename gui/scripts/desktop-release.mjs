import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const gui = fileURLToPath(new URL('../', import.meta.url))
const guiPackage = JSON.parse(readFileSync(join(gui, 'package.json'), 'utf8'))

// The oldest macOS the bundled Bun (1.3.9) was run on; recheck when its version changes.
const BUN_MINIMUM_VERIFIED = '12.0'

export function releaseProfile(request, version) {
  assert.match(version, /^\d+\.\d+\.\d+$/, 'Use a stable desktop version')
  const bridge = { tag: `gui-v${version}`, version, minimum: '12.0', electron: '43.9.2' }
  const modern = { tag: `gui-macos13-v${version}`, version, minimum: '13.0', electron: guiPackage.devDependencies.electron }
  if (request === 'bridge' || request === bridge.tag) return bridge
  if (request === 'modern' || request === modern.tag) return modern
  throw new Error(`Invalid desktop release tag "${request}". Expected ${bridge.tag} or ${modern.tag}.`)
}

export function plistValue(app, key) {
  return execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()
}

function osVersion(value) {
  assert.match(value, /^\d+(\.\d+){0,2}$/, 'Invalid macOS version')
  return [...value.split('.').map(Number), 0, 0].slice(0, 3).join('.')
}

export function verifyReleaseBundle(app, profile) {
  const framework = join(app, 'Contents/Frameworks/Electron Framework.framework')
  const minimum = plistValue(app, 'LSMinimumSystemVersion')
  assert.equal(osVersion(minimum), osVersion(profile.minimum),
    `${profile.tag} requires a macOS ${profile.minimum} bundle; found ${minimum}`)
  assert.equal(plistValue(app, 'CFBundleShortVersionString'), profile.version,
    'Bundle version must match the release tag')
  const frameworkVersion = execFileSync('/usr/libexec/PlistBuddy',
    ['-c', 'Print CFBundleVersion', join(framework, 'Resources/Info.plist')], { encoding: 'utf8' }).trim()
  assert.equal(frameworkVersion, profile.electron, 'Bundled Electron version must match the release profile')

  for (const binary of [join(app, 'Contents/MacOS', plistValue(app, 'CFBundleExecutable')), join(framework, 'Electron Framework')]) {
    const headers = execFileSync('/usr/bin/otool', ['-arch', 'arm64', '-l', binary], { encoding: 'utf8' })
    const deployment = /^\s*minos\s+([\d.]+)\s*$/m.exec(headers)?.[1]
    assert.ok(deployment, `Missing arm64 deployment target in ${binary}`)
    assert.equal(osVersion(deployment), osVersion(profile.minimum),
      `The binary deployment target in ${binary} must match ${profile.tag}`)
  }
  // The bridge and every session run these, so each must start on the oldest macOS the bundle accepts.
  const resources = join(app, 'Contents/Resources')
  for (const name of ['bun/bun', 'rg/rg', 'mac-helper/noa-mac-helper', 'mac-helper/noa-update-swap']) {
    const binary = join(resources, name)
    const libraries = execFileSync('/usr/bin/otool', ['-arch', 'arm64', '-L', binary], { encoding: 'utf8' })
      .split('\n').slice(1).map((line) => line.trim().split(' ')[0]).filter(Boolean)
    const foreign = libraries.filter((library) => !/^\/(usr\/lib|System)\//.test(library))
    assert.deepEqual(foreign, [], `${name} must load only macOS libraries`)
    // Bun declares macOS 13 but is not stopped from running on older versions.
    const deployment = name === 'bun/bun' ? BUN_MINIMUM_VERIFIED
      : /^\s*minos\s+([\d.]+)\s*$/m.exec(execFileSync('/usr/bin/otool', ['-arch', 'arm64', '-l', binary], { encoding: 'utf8' }))?.[1]
    assert.ok(deployment, `Missing arm64 deployment target in ${name}`)
    assert.ok(Number(deployment) <= Number(profile.minimum), `${name} needs macOS ${deployment}; ${profile.tag} accepts ${profile.minimum}`)
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'pipe' })
  // Hardened runtime silently blocks TCC prompts when the matching resource-access entitlements are missing.
  const requiredEntitlements = [
    'com.apple.security.personal-information.calendars',
    'com.apple.security.personal-information.addressbook',
    'com.apple.security.automation.apple-events',
  ]
  for (const target of [app, join(resources, 'mac-helper/noa-mac-helper')]) {
    const xml = execFileSync('/usr/bin/codesign', ['-d', '--entitlements', ':-', target], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    for (const key of requiredEntitlements) {
      assert.ok(xml.includes(`<key>${key}</key>`), `Missing entitlement ${key} in ${target}`)
    }
  }
  console.log(`Verified ${profile.tag}: macOS ${minimum}, Electron ${frameworkVersion}`)
}

function run() {
  const [command, request = 'modern', output] = process.argv.slice(2)
  assert.ok(command === 'plan' || command === 'build',
    'Usage: bun scripts/desktop-release.mjs <plan|build> [modern|bridge|release-tag] [output-directory]')
  const cliPackage = JSON.parse(readFileSync(join(gui, '../package.json'), 'utf8'))
  assert.equal(guiPackage.version, cliPackage.version, 'The desktop and bundled CLI versions must match')
  const profile = releaseProfile(request, guiPackage.version)
  if (command === 'plan') {
    console.log(`TAG=${profile.tag}\nVERSION=${profile.version}`)
    return
  }

  assert.equal(process.platform, 'darwin', 'Build and verify desktop releases on macOS')
  const outDir = output ? resolve(output) : join(gui, 'release')
  const temp = mkdtempSync(join(tmpdir(), 'noa-desktop-release-'))
  const runCommand = (file, args) => execFileSync(file, args, { cwd: gui, stdio: 'inherit' })
  try {
    runCommand(process.execPath, ['run', 'build'])
    runCommand(process.execPath, ['scripts/prepare-desktop-runtime.mjs'])
    const config = join(temp, 'electron-builder.json')
    writeFileSync(config, JSON.stringify({
      ...guiPackage.build,
      electronVersion: profile.electron,
      directories: { ...guiPackage.build.directories, output: outDir },
      mac: { ...guiPackage.build.mac, minimumSystemVersion: profile.minimum },
    }))
    runCommand('node', ['node_modules/electron-builder/cli.js', '--config', config, '--mac', 'dmg', 'zip', '--arm64', '--publish', 'never'])
    verifyReleaseBundle(join(outDir, 'mac-arm64', `${guiPackage.build.productName}.app`), profile)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (import.meta.main) run()
