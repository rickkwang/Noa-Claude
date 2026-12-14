import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { createServer } from "node:http"
import https from "node:https"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { Readable } from "node:stream"
import updater from "../electron/macUpdateInstaller.cjs"
import updates from "../electron/updateCheck.cjs"
import { plistValue, releaseProfile, verifyReleaseBundle } from "./desktop-release.mjs"

const [oldApp, candidateZip, candidateVersion, releaseTag] = process.argv.slice(2)
assert.equal(process.platform, "darwin", "Run this release check on macOS")
assert.ok(oldApp && candidateZip && releaseTag && /^\d+\.\d+\.\d+$/.test(candidateVersion ?? ""),
  "Usage: bun gui/scripts/e2e-mac-update.mjs OLD_APP CANDIDATE_ZIP CANDIDATE_VERSION RELEASE_TAG")

const profile = releaseProfile(releaseTag, candidateVersion)
assert.equal(profile.tag, releaseTag, "Pass the actual release tag")
const versionOf = app => plistValue(app, "CFBundleShortVersionString")
const originalVersion = versionOf(resolve(oldApp))
assert.ok(updates.isNewer(updates.parseVersion(candidateVersion), updates.parseVersion(originalVersion)),
  "Use a candidate newer than the installed app")
const digest = createHash("sha512").update(await readFile(candidateZip)).digest("base64")
const root = await mkdtemp(join(tmpdir(), "noa-mac-update-check-"))
const originalGet = https.get
const swap = join(root, "noa-update-swap")

async function fixture(name) {
  const dir = join(root, name)
  const profile = join(dir, "profile")
  const target = join(dir, "Noa Agent.app")
  await mkdir(profile, { recursive: true })
  await writeFile(join(profile, "settings.json"), "{}\n")
  execFileSync("/usr/bin/ditto", [resolve(oldApp), target])
  const app = {
    getVersion: () => originalVersion,
    getName: () => "Noa Agent",
    getPath: key => key === "userData" ? profile : join(target, "Contents/MacOS/Noa Agent"),
  }
  const prepare = () => updater.prepareMacUpdate({
    app, releaseTag, swapTool: swap, updateInfo: { version: candidateVersion, files: [{ url: basename(candidateZip), sha512: digest }] },
  })
  return { app, profile, target, prepare }
}

async function runReplacement(update, mode, test) {
  const transaction = join(dirname(update.logPath), "..", "..", "desktop-update-transaction")
  await mkdir(transaction)
  const script = join(transaction, "install.sh")
  await copyFile(join(dirname(update.logPath), "install.sh"), script)
  await copyFile(swap, join(transaction, "swap"))
  const mocks = await mkdtemp(join(root, "launch-"))
  const executable = join(mocks, "candidate")
  const opener = join(mocks, "open")
  const launchLog = join(mocks, "launched")
  const openLog = join(mocks, "reopened")
  if (mode !== "cannot-launch") {
    await writeFile(executable, `#!/bin/bash
set -eu
trial="\${1#--noa-update-trial=}"
printf '%s\\n' "$$" > "$NOA_E2E_LAUNCH_LOG"
umask > "$NOA_E2E_LAUNCH_LOG.umask"
case "$NOA_E2E_MODE" in
  healthy|interrupted-after-commit|cleanup-after-commit)
    sleep 0.3
    printf '%s\\n' "$$" > "$trial/temporary"
    /bin/mv "$trial/temporary" "$trial/ready"
    exec /bin/sleep 1
    ;;
  crash|cleanup-after-rollback) sleep 0.3; exit 42 ;;
  cancelled) printf '%s\\n' "$$" > "$trial/cancelled"; exit 0 ;;
  hung) exec /bin/sleep 30 ;;
  stale-pid) printf '%s\\n' 1 > "$trial/ready"; exec /bin/sleep 30 ;;
esac
`, { mode: 0o700 })
  }
  await writeFile(opener, "#!/bin/bash\nprintf '%s\\n' \"$@\" >> \"$NOA_E2E_OPEN_LOG\"\n", { mode: 0o700 })

  // The real installer owns the PID, moves the bundles, waits for readiness and rolls
  // back. Only the executable and LaunchServices call are substituted in this fixture.
  const source = await readFile(script, "utf8")
  const launchTarget = '"$TARGET_APP/Contents/MacOS/$EXECUTABLE_NAME"'
  assert.match(source, /^APP_PID=\d+$/m)
  assert.match(source, /^READY_POLLS=\d+$/m)
  assert.ok(source.includes(launchTarget))
  let safe = source.replace(/^APP_PID=\d+$/m, "APP_PID=2147483647")
    .replace(/^READY_POLLS=\d+$/m, "READY_POLLS=10")
    .replaceAll(launchTarget, '"$NOA_E2E_EXECUTABLE"')
    .replaceAll("/usr/bin/open", '"$NOA_E2E_OPEN"')
  assert.doesNotMatch(safe, /\/usr\/bin\/open|Contents\/MacOS\//)
  const exchange = '"$SWAP_TOOL" "$TARGET_APP" "$BACKUP_APP"'
  const copy = '/usr/bin/ditto "$SOURCE_APP" "$BACKUP_APP"'
  const commit = ': > "$TRANSACTION/committed"'
  assert.ok(safe.includes(exchange) && safe.includes(copy) && safe.includes(commit))
  if (mode === "copy-error") safe = safe.replace(copy, 'mkdir "$BACKUP_APP"; /usr/bin/false')
  if (mode === "interrupted-before-swap") safe = safe.replace(`\n${exchange}\n`, `\nexit 77\n${exchange}\n`)
  if (mode === "interrupted-after-swap") safe = safe.replace(`\n${exchange}\n`, `\n${exchange}\nexit 77\n`)
  if (mode === "interrupted-after-commit") safe = safe.replace(commit, `${commit}\n    exit 77`)
  if (mode.startsWith("cleanup-")) {
    const remove = '/bin/rm -rf "$BACKUP_APP"'
    assert.ok(safe.includes(remove))
    safe = safe.replace(remove, "/usr/bin/false")
  }
  await writeFile(script, safe)
  const execute = (...args) => {
    const run = spawnSync("/bin/bash", [script, ...args], {
      encoding: "utf8",
      timeout: 40000,
      env: { ...process.env, TMPDIR: mocks, NOA_E2E_MODE: mode, NOA_E2E_EXECUTABLE: executable, NOA_E2E_OPEN: opener,
        NOA_E2E_LAUNCH_LOG: launchLog, NOA_E2E_OPEN_LOG: openLog },
    })
    if (run.error) throw run.error
    return run.status
  }
  const saveReceipt = async () => {
    const candidates = (await readdir(dirname(test.target))).filter((name) => /\(Previous Version \d+\)\.app$/.test(name))
    assert.equal(candidates.length, 1)
    const backupAppPath = join(dirname(test.target), candidates[0])
    await writeFile(join(transaction, "receipt.json"), JSON.stringify({
      version: candidateVersion, releaseTag, targetAppPath: test.target, backupAppPath,
    }))
  }
  const recover = async () => {
    await saveReceipt()
    // Restart must run bundled recovery logic, not a cached script.
    await writeFile(script, "#!/bin/bash\nexit 91\n")
    let recoveredSource
    assert.equal(updater.resumeInterruptedMacUpdate(test.app, {
      swapTool: swap,
      startRecovery: (source) => { recoveredSource = source; return 2147483647 },
    }), true)
    assert.ok(recoveredSource)
    const run = spawnSync("/bin/bash", ["-c", recoveredSource.replaceAll("/usr/bin/open", '"$NOA_E2E_OPEN"'), "e2e-recovery", "--recover", "2147483647"], {
      timeout: 40000,
      env: { ...process.env, TMPDIR: mocks, NOA_E2E_OPEN: opener, NOA_E2E_OPEN_LOG: openLog },
    })
    if (run.error) throw run.error
    return run.status
  }
  return { status: execute(), recover, saveReceipt, launchLog, openLog, transaction }
}

async function stageValid(test) {
  const directory = join(test.profile, "updates", candidateVersion)
  await mkdir(directory, { recursive: true })
  await copyFile(resolve(candidateZip), join(directory, "update.zip"))
  return test.prepare()
}

async function verifyCompatibilityFeed(macOSMajor) {
  const makeRelease = (tag, version) => ({
    tag_name: tag,
    html_url: `https://github.com/rickkwang/Noa-Claude/releases/tag/${tag}`,
    assets: [{ name: `Noa-Agent-${version}-arm64.dmg`, browser_download_url: `https://github.com/rickkwang/Noa-Claude/releases/download/${tag}/Noa-Agent-${version}-arm64.dmg` }],
  })
  const legacy = makeRelease(`gui-v${originalVersion}`, originalVersion)
  const modern = makeRelease(releaseTag, candidateVersion)
  const server = createServer((_req, res) => res.end(JSON.stringify([modern, legacy])))
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const feedUrl = `http://127.0.0.1:${server.address().port}/releases`
    const compatible = await updates.checkForUpdate(originalVersion, { feedUrl, macOSMajor })
    assert.equal(compatible?.tag, releaseTag)
    assert.equal(compatible?.requiresNewerMacOS, undefined)
    const incompatible = await updates.checkForUpdate(originalVersion, { feedUrl, macOSMajor: macOSMajor - 1 })
    assert.equal(incompatible?.requiresNewerMacOS, true)
    assert.equal(incompatible?.minimumMacOS, macOSMajor)
    const transition = await updates.checkForUpdate("0.0.0", { feedUrl, macOSMajor: macOSMajor - 1 })
    assert.equal(transition?.tag, legacy.tag_name)
    assert.equal(transition?.requiresNewerMacOS, undefined)
    console.log(`PASS feed offers the current update on macOS ${macOSMajor}, retains the compatible release and reports the requirement below that`)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

try {
  execFileSync("clang", [
    "-O2", "-arch", "arm64", "-mmacosx-version-min=12.0", "-Wall", "-Wextra", "-Werror",
    join(import.meta.dir, "../electron/native/noa-update-swap.c"), "-o", swap,
  ])
  const success = await fixture("success")
  const valid = await stageValid(success)
  assert.ok(valid.isStaged())
  assert.equal(versionOf(success.target), originalVersion)
  const installed = await runReplacement(valid, "healthy")
  assert.equal(installed.status, 0, await readFile(valid.logPath, "utf8"))
  assert.equal(versionOf(success.target), candidateVersion)
  assert.ok(existsSync(installed.launchLog))
  assert.equal(existsSync(installed.openLog), false)
  assert.equal(Number.parseInt(await readFile(`${installed.launchLog}.umask`, "utf8"), 8), process.umask(), "the new app must keep the user's umask")
  assert.match(await readFile(valid.logPath, "utf8"), /confirmed readiness/)
  verifyReleaseBundle(success.target, profile)
  if (profile.minimum === "13.0") await verifyCompatibilityFeed(13)
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", success.target], { stdio: "pipe" })
  assert.equal(await readFile(join(success.profile, "settings.json"), "utf8"), "{}\n")
  console.log(`PASS verified candidate replaces isolated ${originalVersion} with signed ${candidateVersion}; settings are intact`)

  const corrupt = await fixture("corrupt")
  https.get = (url, callback) => {
    assert.equal(new URL(url).pathname, `/rickkwang/Noa-Claude/releases/download/${releaseTag}/${basename(candidateZip)}`)
    const response = Readable.from([Buffer.from("synthetic corrupted download")])
    response.statusCode = 200
    response.headers = {}
    const request = new EventEmitter()
    request.setTimeout = () => request
    queueMicrotask(() => callback(response))
    return request
  }
  await assert.rejects(corrupt.prepare(), /failed SHA-512 verification/)
  https.get = originalGet
  assert.equal(versionOf(corrupt.target), originalVersion)
  assert.equal(existsSync(join(corrupt.profile, "updates", candidateVersion)), false)
  console.log("PASS corrupt download is rejected and removed without touching the old app")

  for (const [mode, status] of [["cannot-launch", 31], ["crash", 32], ["hung", 33], ["stale-pid", 33], ["cancelled", 34], ["copy-error", 1]]) {
    const rollback = await fixture(mode)
    const staged = await stageValid(rollback)
    const failed = await runReplacement(staged, mode)
    assert.equal(failed.status, status, await readFile(staged.logPath, "utf8"))
    const launched = mode !== "cannot-launch" && mode !== "copy-error"
    assert.equal(existsSync(failed.launchLog), launched)
    if (launched) {
      const pid = Number(await readFile(failed.launchLog, "utf8"))
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" })
    }
    assert.equal(versionOf(rollback.target), originalVersion)
    if (mode === "cancelled") assert.equal(existsSync(failed.openLog), false)
    else assert.equal(await readFile(failed.openLog, "utf8"), `-a\n${rollback.target}\n`)
    assert.equal(existsSync(failed.transaction), false)
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", rollback.target], { stdio: "pipe" })
    assert.equal(await readFile(join(rollback.profile, "settings.json"), "utf8"), "{}\n")
    console.log(`PASS ${mode}: signed old app is restored, settings are intact, and relaunch matches user intent`)
  }

  for (const mode of ["interrupted-before-swap", "interrupted-after-swap", "interrupted-after-commit"]) {
    const test = await fixture(mode)
    const staged = await stageValid(test)
    const interrupted = await runReplacement(staged, mode, test)
    assert.equal(interrupted.status, 77, await readFile(staged.logPath, "utf8"))
    assert.ok(existsSync(test.target) && existsSync(interrupted.transaction))
    assert.equal(versionOf(test.target), mode === "interrupted-before-swap" ? originalVersion : candidateVersion)
    const committed = mode === "interrupted-after-commit"
    assert.equal(await interrupted.recover(), committed ? 0 : 35, await readFile(staged.logPath, "utf8"))
    assert.equal(versionOf(test.target), committed ? candidateVersion : originalVersion)
    assert.equal(existsSync(interrupted.transaction), false)
    assert.equal(await readFile(interrupted.openLog, "utf8"), `-a\n${test.target}\n`)
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", test.target], { stdio: "pipe" })
    assert.equal(await readFile(join(test.profile, "settings.json"), "utf8"), "{}\n")
    console.log(`PASS ${mode}: install path stays present and restart recovers the correct signed bundle`)
  }

  for (const mode of ["cleanup-after-commit", "cleanup-after-rollback"]) {
    const test = await fixture(mode)
    const staged = await stageValid(test)
    const committed = mode === "cleanup-after-commit"
    const blocked = await runReplacement(staged, mode, test)
    assert.equal(blocked.status, committed ? 0 : 32, await readFile(staged.logPath, "utf8"))
    await blocked.saveReceipt()
    assert.ok(existsSync(join(blocked.transaction, "manual")))
    assert.ok((await stageValid(test)).isStaged())
    assert.equal(versionOf(test.target), committed ? candidateVersion : originalVersion)
    assert.deepEqual((await readdir(dirname(test.target))).filter(name => name.endsWith(".app")), [basename(test.target)])
    console.log(`PASS ${mode}: a failed cleanup is finished later and does not block the next update`)
  }
} finally {
  https.get = originalGet
  await rm(root, { recursive: true, force: true })
}
