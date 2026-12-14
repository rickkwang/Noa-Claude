const fs = require('fs');
const https = require('https');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { createHash, timingSafeEqual } = require('crypto');

const DOWNLOAD_IDLE_TIMEOUT_MS = 30000;
const GITHUB_OWNER = 'rickkwang';
const GITHUB_REPO = 'Noa-Claude';
const TRUSTED_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function isTrustedUpdateUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    return TRUSTED_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function getReleasePageUrl(version, releaseTag = `gui-v${version}`) {
  if (!version) return `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
  return `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tag/${encodeURIComponent(releaseTag)}`;
}

function getReleaseAssetUrl(releaseTag, assetName) {
  return `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/${encodeURIComponent(releaseTag)}/${encodeURIComponent(assetName)}`;
}

function normalizeSha512(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const normalized = value.trim();
  const decoded = Buffer.from(normalized, 'base64');
  return decoded.length === 64 && decoded.toString('base64') === normalized ? decoded : null;
}

function resolveTrustedAssetUrl(releaseTag, candidate) {
  if (/^https?:\/\//i.test(candidate)) {
    return isTrustedUpdateUrl(candidate) ? candidate : null;
  }
  const assetName = path.posix.basename(candidate);
  return assetName.endsWith('.zip') ? getReleaseAssetUrl(releaseTag, assetName) : null;
}

function selectVerifiedUpdateAsset({ version, releaseTag = `gui-v${version}`, updateInfo }) {
  const candidates = [];
  for (const file of updateInfo?.files || []) {
    if (file?.url) candidates.push({ url: file.url, sha512: file.sha512 });
  }
  if (updateInfo?.path) {
    candidates.push({ url: updateInfo.path, sha512: updateInfo.sha512 });
  }

  for (const candidate of candidates) {
    if (typeof candidate.url !== 'string' || !candidate.url.endsWith('.zip')) continue;
    const url = resolveTrustedAssetUrl(releaseTag, candidate.url);
    const sha512 = normalizeSha512(candidate.sha512);
    if (url && sha512) return { url, sha512 };
  }

  throw new Error('Update metadata does not contain a trusted ZIP asset with a valid SHA-512 digest.');
}

function downloadFileWithProgress(sourceUrl, outputPath, onProgress) {
  return new Promise((resolve, reject) => {
    let resStream = null;
    let fileStream = null;

    const cleanup = () => {
      if (resStream) {
        resStream.removeAllListeners();
        resStream.resume();
        resStream = null;
      }
      if (fileStream) {
        fileStream.removeAllListeners();
        fileStream.destroy();
        fileStream = null;
      }
    };

    const request = (urlString, redirectCount = 0) => {
      if (!isTrustedUpdateUrl(urlString)) {
        reject(new Error('Blocked untrusted download URL.'));
        return;
      }

      const requestUrl = new URL(urlString);
      const req = https.get(requestUrl, (res) => {
        resStream = res;

        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          if (redirectCount >= 5) {
            cleanup();
            reject(new Error('Too many redirects while downloading update.'));
            return;
          }
          const redirectUrl = new URL(res.headers.location, requestUrl).toString();
          cleanup();
          request(redirectUrl, redirectCount + 1);
          return;
        }

        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          cleanup();
          reject(new Error(`Download failed with status ${res.statusCode || 'unknown'}`));
          return;
        }

        const total = Number(res.headers['content-length'] || 0);
        let downloaded = 0;
        fileStream = fs.createWriteStream(outputPath);

        res.on('data', (chunk) => {
          downloaded += chunk.length;
          if (typeof onProgress === 'function' && total > 0) {
            const percent = Math.max(1, Math.min(100, Math.round((downloaded / total) * 100)));
            onProgress(percent);
          }
        });

        res.on('error', () => {
          cleanup();
          reject(new Error('Download stream error.'));
        });

        fileStream.on('error', () => {
          cleanup();
          reject(new Error('File write error.'));
        });

        fileStream.on('finish', () => {
          fileStream.close(() => resolve(outputPath));
        });

        res.pipe(fileStream);
      });

      // A connection that goes quiet mid-download would otherwise hang the update forever.
      req.setTimeout(DOWNLOAD_IDLE_TIMEOUT_MS, () => req.destroy(new Error('Download stalled.')));
      req.on('error', (error) => {
        cleanup();
        reject(new Error(error?.message === 'Download stalled.' ? 'Download stalled. Check your connection and try again.' : 'Request failed.'));
      });
    };

    request(sourceUrl);
  });
}

function calculateFileSha512(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', () => reject(new Error('Unable to read the downloaded update for verification.')));
    stream.on('end', () => resolve(hash.digest()));
  });
}

async function verifyFileSha512(filePath, expectedDigest) {
  const expected = Buffer.isBuffer(expectedDigest)
    ? expectedDigest
    : normalizeSha512(expectedDigest);
  if (!expected) throw new Error('Update metadata contains an invalid SHA-512 digest.');
  const actual = await calculateFileSha512(filePath);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error('Downloaded update failed SHA-512 verification.');
  }
}

// Runs ditto as a child process the main process does not wait on: unpacking takes several seconds,
// and a blocked main process stops delivering clicks and keys to the window.
function extractZipArchive(zipPath, extractDir) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || 'Unable to extract update package.'));
    });
  });
}

function findAppBundle(dir, appName) {
  const direct = path.join(dir, `${appName}.app`);
  if (fs.existsSync(direct)) return direct;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const entryPath = path.join(dir, entry.name);
    if (entry.name.endsWith('.app')) return entryPath;
    const nested = findAppBundle(entryPath, appName);
    if (nested) return nested;
  }
  return null;
}

function getCurrentAppBundlePath(app) {
  const executablePath = app.getPath('exe');
  return path.resolve(path.dirname(path.dirname(path.dirname(executablePath))));
}

function getInstallTargetAppPath(app) {
  const currentAppPath = getCurrentAppBundlePath(app);
  if (currentAppPath.includes('/AppTranslocation/')) {
    return path.join('/Applications', `${app.getName()}.app`);
  }
  if (currentAppPath.startsWith('/Applications/')) {
    return currentAppPath;
  }
  return currentAppPath;
}

function assertWritableInstallTarget(targetAppPath) {
  const parentDir = path.dirname(targetAppPath);
  try {
    fs.accessSync(parentDir, fs.constants.W_OK);
  } catch {
    throw new Error(
      `Install target is not writable: ${parentDir}. Move the app into /Applications and try again.`,
    );
  }
}

// The detached installer owns this private, per-launch handshake. Nothing is persisted in
// the user's Noa settings, and a prior app launch cannot acknowledge a later update.
function getLaunchTrial(version, args = process.argv) {
  const flag = '--noa-update-trial=';
  const dir = args.find((arg) => arg.startsWith(flag))?.slice(flag.length);
  if (!dir || !path.isAbsolute(dir) || !/^noa-update-trial\.[A-Za-z0-9]+$/.test(path.basename(dir))) return null;
  try {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) return null;
    const expectedVersion = fs.readFileSync(path.join(dir, 'version'), 'utf8').trim();
    return expectedVersion === version ? dir : null;
  } catch {
    return null;
  }
}

function writeLaunchSignal(dir, signal) {
  // Rename after writing so the installer never observes a partial PID.
  const marker = path.join(dir, signal);
  const temporary = path.join(dir, `${signal}.${process.pid}`);
  try {
    fs.writeFileSync(temporary, `${process.pid}\n`, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, marker);
    return true;
  } catch (error) {
    console.warn('Could not signal the desktop updater:', error.message);
    return false;
  }
}

const acknowledgeLaunchTrial = (dir) => writeLaunchSignal(dir, 'ready');
const cancelLaunchTrial = (dir) => writeLaunchSignal(dir, 'cancelled');

function buildInstallScript({ sourceAppPath, targetAppPath, backupAppPath, extractDir, zipPath, logPath, appPid, releasePageUrl, version, executableName, transactionDir, swapTool = path.join(transactionDir, 'swap') }) {
  return `#!/bin/bash
set -euo pipefail

SOURCE_APP=${shellQuote(sourceAppPath)}
TARGET_APP=${shellQuote(targetAppPath)}
BACKUP_APP=${shellQuote(backupAppPath)}
EXTRACT_DIR=${shellQuote(extractDir)}
ZIP_PATH=${shellQuote(zipPath)}
LOG_FILE=${shellQuote(logPath)}
RELEASE_PAGE_URL=${shellQuote(releasePageUrl)}
APP_PID=${appPid}
VERSION=${shellQuote(version)}
EXECUTABLE_NAME=${shellQuote(executableName)}
TRANSACTION=${shellQuote(transactionDir)}
SWAP_TOOL=${shellQuote(swapTool)}
READY_POLLS=225
NEW_PID=
TRIAL_DIR=
OLD_ID=
NEW_ID=

exec >>"\$LOG_FILE" 2>&1
echo "[noa-update] started at $(date)"
if [ ! -s "\$TRANSACTION/owner" ]; then
  printf '%s\\n' "$$" > "\$TRANSACTION/owner"
fi

bundle_id() {
  /usr/bin/stat -f '%d:%i' "\$1" 2>/dev/null
}

candidate_running() {
  [ -n "\$NEW_PID" ] && { jobs -p | /usr/bin/grep -Fxq -- "\$NEW_PID"; } && kill -0 "\$NEW_PID" 2>/dev/null
}

stop_candidate() {
  if candidate_running; then
    kill -TERM "\$NEW_PID" 2>/dev/null || true
    for _ in {1..10}; do
      candidate_running || break
      sleep 0.2
    done
    if candidate_running; then kill -KILL "\$NEW_PID" 2>/dev/null || true; fi
  fi
  if [ -n "\$NEW_PID" ]; then wait "\$NEW_PID" 2>/dev/null || true; fi
}

cleanup_trial() {
  if [ -n "\$TRIAL_DIR" ]; then /bin/rm -rf "\$TRIAL_DIR" || true; fi
}

# The recorded inodes distinguish either side of the atomic swap, even if the
# installer was interrupted before it could record the result of the operation.
restore_previous() {
  if [ -z "\$OLD_ID" ]; then
    # No exchange can take place until both bundle identities have been recorded.
    [ -d "\$TARGET_APP" ]
  elif [ "$(bundle_id "\$TARGET_APP")" = "\$OLD_ID" ]; then
    return 0
  elif [ -n "\$NEW_ID" ] && [ "$(bundle_id "\$TARGET_APP")" = "\$NEW_ID" ] &&
       [ "$(bundle_id "\$BACKUP_APP")" = "\$OLD_ID" ]; then
    "\$SWAP_TOOL" "\$TARGET_APP" "\$BACKUP_APP"
  else
    return 1
  fi
}

clean_transaction() {
  # Never delete an unexpected bundle in the fallback slot.
  if [ -e "\$BACKUP_APP" ]; then
    local remaining
    remaining=$(bundle_id "\$BACKUP_APP") || return 1
    if [ "\$remaining" = "\$OLD_ID" ] || [ "\$remaining" = "\$NEW_ID" ] ||
       { [ -z "\$NEW_ID" ] && [ -f "\$TRANSACTION/copying" ]; }; then
      /bin/rm -rf "\$BACKUP_APP" || return 1
    else
      return 1
    fi
  fi
  /bin/rm -rf "\$EXTRACT_DIR" "\$ZIP_PATH" >/dev/null 2>&1 || true
  /bin/rm -rf "\$TRANSACTION"
}

defer_recovery() {
  : > "\$TRANSACTION/manual" || true
  echo "[noa-update] left recovery files in place for manual recovery"
}

reopen() {
  /usr/bin/open -a "\$TARGET_APP" || /usr/bin/open "\$RELEASE_PAGE_URL" || true
}

fail_install() {
  local code="\$1"
  trap - ERR INT TERM
  echo "[noa-update] failed with code \$code"
  stop_candidate
  if restore_previous; then
    echo "[noa-update] previous app is available"
    clean_transaction || defer_recovery
    if [ "\$code" != 34 ]; then reopen; fi
  else
    defer_recovery
    echo "[noa-update] could not restore the previous app; kept the fallback and recovery files"
    /usr/bin/open "\$RELEASE_PAGE_URL" || true
  fi
  exit "\$code"
}

wait_for_exit() {
  local pid="\$1"
  for _ in {1..150}; do
    if ! kill -0 "\$pid" >/dev/null 2>&1; then return 0; fi
    sleep 0.2
  done
  echo "[noa-update] app still running after timeout"
  return 1
}

trap cleanup_trial EXIT
trap 'fail_install $?' ERR
trap 'fail_install 130' INT
trap 'fail_install 143' TERM

if [ "\${1:-}" = --recover ]; then
  wait_for_exit "\$2" || exit 21
  if [ -f "\$TRANSACTION/bundles" ]; then
    read -r OLD_ID NEW_ID < "\$TRANSACTION/bundles" || { defer_recovery; exit 13; }
  fi
  if [ -f "\$TRANSACTION/committed" ]; then
    # Readiness was already accepted. Finish cleanup without swapping back.
    [ -n "\$NEW_ID" ] && [ "$(bundle_id "\$TARGET_APP")" = "\$NEW_ID" ] || { defer_recovery; exit 13; }
    trap - ERR INT TERM
    clean_transaction || defer_recovery
    reopen
    exit 0
  fi
  fail_install 35
fi

wait_for_exit "\$APP_PID" || exit 21
if [ ! -d "\$SOURCE_APP" ] || [ ! -d "\$TARGET_APP" ]; then
  echo "[noa-update] source or installed app missing"
  fail_install 11
fi
if [ -e "\$BACKUP_APP" ]; then
  echo "[noa-update] fallback slot already exists; leaving it untouched"
  fail_install 12
fi

OLD_ID=$(bundle_id "\$TARGET_APP")
: > "\$TRANSACTION/copying"
/usr/bin/ditto "\$SOURCE_APP" "\$BACKUP_APP"
NEW_ID=$(bundle_id "\$BACKUP_APP")
printf '%s %s\\n' "\$OLD_ID" "\$NEW_ID" > "\$TRANSACTION/bundles.pending"
/bin/mv "\$TRANSACTION/bundles.pending" "\$TRANSACTION/bundles"
/bin/sync
"\$SWAP_TOOL" "\$TARGET_APP" "\$BACKUP_APP"

TRIAL_DIR=$(/usr/bin/mktemp -d "\${TMPDIR:-/tmp}/noa-update-trial.XXXXXXXX")
/bin/chmod 700 "\$TRIAL_DIR"
printf '%s\\n' "\$VERSION" > "\$TRIAL_DIR/version"

# Launch the actual executable to own its PID and stop only this candidate on failure.
if [ ! -x "\$TARGET_APP/Contents/MacOS/\$EXECUTABLE_NAME" ]; then fail_install 31; fi
"\$TARGET_APP/Contents/MacOS/\$EXECUTABLE_NAME" "--noa-update-trial=\$TRIAL_DIR" </dev/null >/dev/null 2>&1 &
NEW_PID=$!

candidate_signalled() {
  [ -f "\$TRIAL_DIR/\$1" ] && [ "$(/bin/cat "\$TRIAL_DIR/\$1")" = "\$NEW_PID" ]
}

for ((poll=0; poll<READY_POLLS; poll++)); do
  if candidate_signalled cancelled; then
    echo "[noa-update] user quit before readiness"
    for _ in {1..10}; do
      candidate_running || break
      sleep 0.2
    done
    fail_install 34
  fi
  if ! candidate_running; then
    # will-quit writes the marker before process exit; recheck after observing the exit.
    if candidate_signalled cancelled; then fail_install 34; fi
    echo "[noa-update] candidate exited before confirming readiness"
    fail_install 32
  fi
  if candidate_signalled ready && candidate_running; then
    : > "\$TRANSACTION/committed"
    trap - ERR INT TERM
    /bin/sync
    clean_transaction || defer_recovery
    echo "[noa-update] candidate confirmed readiness; install completed"
    exit 0
  fi
  sleep 0.2
done

echo "[noa-update] candidate did not confirm readiness before the deadline"
fail_install 33
`;
}

function spawnDetachedInstallScript(scriptPath, args = []) {
  const child = spawn('/bin/bash', [scriptPath, ...args], { detached: true, stdio: 'ignore' });
  child.unref();
  return child.pid;
}

function updateTransactionDir(app) {
  return path.join(app.getPath('userData'), 'desktop-update-transaction');
}

function installScriptIsRunning(scriptPath, transactionDir) {
  let pid;
  try {
    pid = Number(fs.readFileSync(path.join(transactionDir, 'owner'), 'utf8'));
  } catch {
    return false;
  }
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error.code !== 'ESRCH';
  }
  try {
    const command = execFileSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return command.includes(`/bin/bash ${scriptPath}`) ||
      command.includes(`noa-update-recovery:${transactionDir}`);
  } catch {
    // Never start a second updater just because process inspection was denied.
    return true;
  }
}

// Read data, never execute an installer from user data on a later launch. Rebuild
// the recovery script from bundled code and restrict it to this app and its staging area.
function spawnRecoveryScript(source, dir) {
  const child = spawn('/bin/bash', ['-c', source, `noa-update-recovery:${dir}`, '--recover', String(process.pid)], { detached: true, stdio: 'ignore' });
  child.unref();
  return child.pid;
}

function resumeInterruptedMacUpdate(app, { swapTool = packagedSwapTool(), startRecovery = spawnRecoveryScript } = {}) {
  const dir = updateTransactionDir(app);
  const receipt = path.join(dir, 'receipt.json');
  if (!fs.existsSync(receipt) || fs.existsSync(path.join(dir, 'manual'))) return false;
  if (installScriptIsRunning(path.join(dir, 'install.sh'), dir)) return true;
  try {
    const { version, releaseTag, targetAppPath, backupAppPath } = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return false;
    if (![targetAppPath, backupAppPath].every((entry) => typeof entry === 'string' && path.isAbsolute(entry) && path.resolve(entry) === entry && entry.endsWith('.app'))) return false;
    const expectedPrefix = path.join(path.dirname(targetAppPath), `${path.basename(targetAppPath, '.app')} (Previous Version `);
    if (!backupAppPath.startsWith(expectedPrefix) || !/^\d+\)\.app$/.test(backupAppPath.slice(expectedPrefix.length))) return false;
    const current = getCurrentAppBundlePath(app);
    if (current !== targetAppPath && current !== backupAppPath) return false;

    const workDir = path.join(stagedUpdatesRoot(app), version);
    const extractDir = path.join(workDir, 'extracted');
    fs.accessSync(swapTool, fs.constants.X_OK);
    fs.mkdirSync(workDir, { recursive: true });
    const source = buildInstallScript({
      sourceAppPath: path.join(extractDir, `${app.getName()}.app`), targetAppPath, backupAppPath,
      extractDir, zipPath: path.join(workDir, 'update.zip'), logPath: path.join(workDir, 'install.log'),
      appPid: process.pid, releasePageUrl: getReleasePageUrl(version, releaseTag), version,
      executableName: path.basename(app.getPath('exe')), transactionDir: dir, swapTool,
    });
    const pid = startRecovery(source, dir);
    if (!pid) return false;
    recordInstallerOwner(dir, pid);
    return true;
  } catch (error) {
    console.warn('Could not start desktop update recovery:', error.message);
    return false;
  }
}

// A finished update whose cleanup failed must not block every later one. Returns false while it is still
// unclear which bundle is the good one.
async function clearSettledTransaction(dir, targetAppPath) {
  if (!fs.existsSync(path.join(dir, 'manual')) || installScriptIsRunning(path.join(dir, 'install.sh'), dir)) return false;
  try {
    const { targetAppPath: updatedAppPath, backupAppPath } = JSON.parse(fs.readFileSync(path.join(dir, 'receipt.json'), 'utf8'));
    if (updatedAppPath !== targetAppPath) return false;
    const bundleId = (bundle) => {
      const stat = fs.statSync(bundle, { bigint: true, throwIfNoEntry: false });
      return stat && `${stat.dev}:${stat.ino}`;
    };
    const bundles = path.join(dir, 'bundles');
    if (fs.existsSync(bundles)) {
      const [oldId, newId] = fs.readFileSync(bundles, 'utf8').trim().split(' ');
      const committed = fs.existsSync(path.join(dir, 'committed'));
      if (bundleId(targetAppPath) !== (committed ? newId : oldId)) return false;
      if (bundleId(backupAppPath) === (committed ? oldId : newId)) {
        // Left beside the app if macOS refuses again; its name is unique, so it cannot clash with a later update.
        await fs.promises.rm(backupAppPath, { recursive: true, force: true })
          .catch((error) => console.warn(`Could not remove ${backupAppPath}:`, error.message));
      }
    }
    await fs.promises.rm(dir, { recursive: true, force: true });
    return true;
  } catch (error) {
    console.warn('Could not clear the previous desktop update:', error.message);
    return false;
  }
}

function packagedSwapTool() {
  return path.join(process.resourcesPath ?? '', 'mac-helper', 'noa-update-swap');
}

function recordInstallerOwner(dir, pid) {
  // Publish ownership before the current Electron process releases its single-instance lock.
  const next = path.join(dir, 'owner.pending');
  fs.writeFileSync(next, `${pid}\n`, { mode: 0o600 });
  fs.renameSync(next, path.join(dir, 'owner'));
}

function launchInstallTransaction(scriptPath, transactionDir, swapTool, receipt) {
  const staging = fs.mkdtempSync(`${transactionDir}.pending.`);
  try {
    fs.copyFileSync(scriptPath, path.join(staging, 'install.sh'));
    fs.writeFileSync(path.join(staging, 'receipt.json'), JSON.stringify(receipt), { mode: 0o600 });
    fs.copyFileSync(swapTool, path.join(staging, 'swap'));
    fs.chmodSync(path.join(staging, 'swap'), 0o700);
    if (fs.existsSync(transactionDir)) throw new Error('An earlier update still needs recovery.');
    fs.renameSync(staging, transactionDir);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  const pid = spawnDetachedInstallScript(path.join(transactionDir, 'install.sh'));
  if (!pid) throw new Error('Could not start the desktop installer.');
  recordInstallerOwner(transactionDir, pid);
}

// Verified downloads live here, one folder per version, so a restart does not download the update again.
function stagedUpdatesRoot(app) {
  return path.join(app.getPath('userData'), 'updates');
}

// Removes every staged update except keepVersion: superseded releases, or all of them once none is newer.
async function pruneStagedUpdates(app, keepVersion) {
  const root = stagedUpdatesRoot(app);
  if (!fs.existsSync(root)) return;
  for (const name of fs.readdirSync(root)) {
    if (name !== keepVersion) await fs.promises.rm(path.join(root, name), { recursive: true, force: true });
  }
}

// Downloads (or reuses an earlier verified download of) the update, verifies it and writes its install
// script. Nothing is replaced yet: call launch() once the app is quitting, so the script only starts
// after the quit is confirmed.
async function prepareMacUpdate({ app, updateInfo, releaseTag, onProgress, swapTool = packagedSwapTool() }) {
  const version = updateInfo?.version || app.getVersion();
  const productName = app.getName();
  const releasePageUrl = getReleasePageUrl(version, releaseTag);
  const targetAppPath = getInstallTargetAppPath(app);
  const transactionDir = updateTransactionDir(app);
  if (fs.existsSync(transactionDir) && !await clearSettledTransaction(transactionDir, targetAppPath)) {
    throw new Error(`The previous desktop update did not finish. Download the latest version and replace the app, then delete ${transactionDir}.`);
  }
  if (app.isPackaged !== false) fs.accessSync(swapTool, fs.constants.X_OK);
  assertWritableInstallTarget(targetAppPath);

  await pruneStagedUpdates(app, version);
  const workDir = path.join(stagedUpdatesRoot(app), version);
  const zipPath = path.join(workDir, 'update.zip');
  const extractDir = path.join(workDir, 'extracted');
  const logPath = path.join(workDir, 'install.log');

  let scriptPath = null;
  let sourceAppPath = null;
  let backupAppPath = null;
  // Any failure before the detached installer owns workDir must clean it up, so a bad download is not reused.
  try {
    fs.mkdirSync(workDir, { recursive: true });
    const updateAsset = selectVerifiedUpdateAsset({ version, releaseTag, updateInfo });
    // A zip left by an earlier session counts only if it still matches the release digest; a partial
    // download from a quit mid-way fails the check and is fetched again.
    const reusable = fs.existsSync(zipPath) && await verifyFileSha512(zipPath, updateAsset.sha512).then(() => true, () => false);
    if (reusable) {
      onProgress?.(100);
    } else {
      fs.rmSync(zipPath, { force: true });
      await downloadFileWithProgress(updateAsset.url, zipPath, onProgress);
      await verifyFileSha512(zipPath, updateAsset.sha512);
    }
    await fs.promises.rm(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });
    await extractZipArchive(zipPath, extractDir);

    sourceAppPath = findAppBundle(extractDir, productName);
    if (!sourceAppPath) {
      throw new Error(`Extracted update package does not contain ${productName}.app.`);
    }
    backupAppPath = path.join(path.dirname(targetAppPath),
      `${path.basename(targetAppPath, '.app')} (Previous Version ${Date.now()}).app`);
    scriptPath = path.join(workDir, 'install.sh');
    fs.writeFileSync(
      scriptPath,
      buildInstallScript({
        sourceAppPath,
        targetAppPath,
        backupAppPath,
        extractDir,
        zipPath,
        logPath,
        appPid: process.pid,
        releasePageUrl,
        version,
        executableName: path.basename(app.getPath('exe')),
        transactionDir,
      }),
      'utf8',
    );
    fs.chmodSync(scriptPath, 0o755);
  } catch (error) {
    await fs.promises.rm(workDir, { recursive: true, force: true });
    throw error;
  }

  return {
    version,
    logPath,
    // The install script stops without relaunching if the new app is gone, so check before quitting for it.
    isStaged: () => fs.existsSync(sourceAppPath) && fs.existsSync(scriptPath) && !fs.existsSync(transactionDir),
    launch: () => launchInstallTransaction(scriptPath, transactionDir, swapTool, { version, releaseTag, targetAppPath, backupAppPath }),
    // Not installed this session: drop the extracted app but keep the verified zip for the next launch.
    discard: () => fs.rmSync(extractDir, { recursive: true, force: true }),
  };
}

module.exports = {
  buildInstallScript,
  getLaunchTrial,
  acknowledgeLaunchTrial,
  cancelLaunchTrial,
  resumeInterruptedMacUpdate,
  getReleasePageUrl,
  prepareMacUpdate,
  pruneStagedUpdates,
  normalizeSha512,
  selectVerifiedUpdateAsset,
  verifyFileSha512,
};
