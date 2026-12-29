// Desktop shell: starts the Bun bridge (server/main.ts), serves the
// built UI from it, and shows it in a native window. The bridge is the only
// process that talks to the agent; the window is a plain client of it.
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, nativeTheme, powerMonitor, powerSaveBlocker, safeStorage, screen, session, shell } = require('electron')
const { spawn } = require('child_process')
const { randomBytes } = require('crypto')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const { createNotifier } = require('./notifications.cjs')
const { createDesktopPrefs } = require('./desktopPrefs.cjs')
const { createWindowState } = require('./windowState.cjs')
const { registerPreview } = require('./preview.cjs')
const { createLogins } = require('./logins.cjs')
const { checkForUpdate } = require('./updateCheck.cjs')
const { prepareMacUpdate, pruneStagedUpdates, getLaunchTrial, acknowledgeLaunchTrial, cancelLaunchTrial, resumeInterruptedMacUpdate } = require('./macUpdateInstaller.cjs')
const { autoUpdater } = require('electron-updater')

// A packaged app keeps the bridge and UI beside the repo runtime in Resources (see scripts/prepare-desktop-runtime.mjs).
const GUI_DIR = app.isPackaged ? path.join(process.resourcesPath, 'repo', 'gui') : path.join(__dirname, '..')
const DIST_DIR = path.join(GUI_DIR, 'dist')
// File search runs `rg` from PATH. A Finder launch has a minimal PATH, so put the ripgrep bundled in
// Resources first; the bridge and agent processes inherit it. Codex does the same with its codex-path dir.
if (app.isPackaged) process.env.PATH = [path.join(process.resourcesPath, 'rg'), process.env.PATH].filter(Boolean).join(path.delimiter)

let bridge = null
let win = null
let tray = null
let trayStatus = null
let trayPollTimer = null
let hostBridgeWs = null
const TRAY_SUPPORTED = process.platform === 'darwin' && process.env.NOA_DISABLE_TRAY !== '1'
let desktopPrefs = null
let keepInTray = TRAY_SUPPORTED
let runsBusy = false
let windowState = null
let quitting = false
let userQuitRequested = false
// A verified update, staged while the app runs; its install script starts at quit only once the user chose Update.
let pendingInstall = null
let installRequested = false
// What the sidebar update button shows: idle, downloading (with percent), ready, or installing.
let updateState = { status: 'idle' }
// The check (and download) in progress; a manual check joins it instead of starting another.
let updateCheck = null
let checkingQuit = false
let bridgePort
// Every bridge request must carry this; other local processes do not know it.
const BRIDGE_TOKEN = randomBytes(32).toString('hex')
let sleepBlockerId = null
function syncSleepBlocker() {
  const prefs = desktopPrefs?.get()
  const allowAwake = prefs ? prefs.keepAwakeWhileWorking : true
  const allowOnBattery = prefs ? prefs.keepAwakeOnBattery : true
  const onBattery = typeof powerMonitor?.isOnBatteryPower === 'function' ? powerMonitor.isOnBatteryPower() : false
  const active = runsBusy && allowAwake && (allowOnBattery || !onBattery)
  if (active) {
    if (sleepBlockerId === null) sleepBlockerId = powerSaveBlocker.start('prevent-app-suspension')
  } else if (sleepBlockerId !== null) {
    try { powerSaveBlocker.stop(sleepBlockerId) } catch {}
    sleepBlockerId = null
  }
}
function setSleepBlocked(active) {
  runsBusy = Boolean(active)
  syncSleepBlocker()
}
function applyDesktopPrefs(patch) {
  const next = desktopPrefs ? desktopPrefs.set(patch) : {
    keepInTray: TRAY_SUPPORTED,
    keepAwakeWhileWorking: true,
    keepAwakeOnBattery: true,
    ...(patch || {}),
  }
  keepInTray = TRAY_SUPPORTED && next.keepInTray
  syncSleepBlocker()
  if (tray) updateTrayMenu()
  if (win && !win.isDestroyed()) win.webContents.send('noa:desktop-prefs-changed', next)
  return next
}

const notifier = createNotifier({
  listRuns: async () => {
    const response = await fetch(`http://127.0.0.1:${bridgePort}/api/runs`, {
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      signal: AbortSignal.timeout(2000),
    })
    if (!response.ok) throw new Error('Could not read task status')
    return response.json()
  },
  listBriefings: async () => {
    const response = await fetch(`http://127.0.0.1:${bridgePort}/api/personal/updates?limit=20`, {
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      signal: AbortSignal.timeout(2000),
    })
    if (!response.ok) throw new Error('Could not read briefings')
    const data = await response.json()
    return Array.isArray(data?.updates) ? data.updates : []
  },
  getPersonalCwd: () => trayStatus?.personalCwd,
  getWindow: () => win,
  isQuietHours: (notice) => Boolean(trayStatus?.quietHours?.active && trayStatus?.personalCwd && notice?.cwd === trayStatus.personalCwd),
  onBusyChange: setSleepBlocked,
})
// NOA_GUI_DEV=1 serves the UI from Vite with hot reload instead of the built dist/.
const DEV = process.env.NOA_GUI_DEV === '1'
const VITE_PORT = 5173
let vite = null
const closePreviews = registerPreview({ ipcMain, getWindow: () => win, logins: () => logins, blockedOrigins: () => [`http://127.0.0.1:${bridgePort}`, ...(DEV ? [`http://127.0.0.1:${VITE_PORT}`] : [])] })
const logins = createLogins({ file: () => path.join(app.getPath('userData'), 'logins.json'), encryption: safeStorage, partitionFor: closePreviews.partitionFor })
ipcMain.handle('noa:logins', (event, request) => {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Not allowed.')
  return logins.handle(request)
})

// Page zoom goes through Electron's zoom factor, not the default Cmd+/- roles, so the renderer
// can be told the factor. noa.css reads --noa-zoom-factor to keep the traffic-light clearance fixed
// while content shrinks below 1.
const ZOOM_PRESETS = Object.freeze([80, 90, 100, 110])
let zoomPercent = 100
const isZoomPercent = (value) => ZOOM_PRESETS.includes(value)
const zoomPath = () => path.join(app.getPath('userData'), 'window-zoom.json')

function readZoom() {
  try {
    const stored = JSON.parse(fs.readFileSync(zoomPath(), 'utf8'))
    if (isZoomPercent(stored)) return stored
    // Older versions accepted any integer from 50% to 200%. Round to the closest current
    // preset on read, preferring the one nearer actual size if two are equally close.
    if (!Number.isSafeInteger(stored) || stored < 50 || stored > 200) return 100
    return ZOOM_PRESETS.reduce((best, preset) => {
      const distance = Math.abs(preset - stored)
      const bestDistance = Math.abs(best - stored)
      return distance < bestDistance || (distance === bestDistance && Math.abs(preset - 100) < Math.abs(best - 100))
        ? preset : best
    }, 100)
  } catch { return 100 }
}

function syncZoom(window = win) {
  if (!window || window.isDestroyed()) return
  const factor = zoomPercent / 100
  window.webContents.setZoomFactor(factor)
  window.webContents.executeJavaScript(`document.documentElement.style.setProperty('--noa-zoom-factor', '${factor}')`).catch(() => {})
  window.webContents.send('noa:zoom-changed', zoomPercent)
}

function setZoom(next) {
  if (!isZoomPercent(next) || next === zoomPercent) return zoomPercent
  try {
    const file = zoomPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
  } catch (error) {
    console.warn('Could not save window zoom:', error)
    return zoomPercent
  }
  zoomPercent = next
  syncZoom()
  return zoomPercent
}

function stepZoom(direction) {
  const next = direction > 0
    ? ZOOM_PRESETS.find((percent) => percent > zoomPercent)
    : ZOOM_PRESETS.findLast((percent) => percent < zoomPercent)
  if (next !== undefined) setZoom(next)
}

function isZoomSender(event) {
  return win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
}

ipcMain.handle('noa:get-zoom', (event) => {
  if (!isZoomSender(event)) throw new Error('Not allowed.')
  return { percent: zoomPercent, presets: ZOOM_PRESETS }
})
ipcMain.handle('noa:set-zoom', (event, percent) => {
  if (!isZoomSender(event)) throw new Error('Not allowed.')
  if (!isZoomPercent(percent)) throw new Error('Invalid zoom percentage.')
  return setZoom(percent)
})

// Only packaged builds check for updates; a development build is not a release. A development build may
// pretend to be an older version to exercise the check and download, but it never installs.
const UPDATE_TEST_VERSION = app.isPackaged ? undefined : process.env.NOA_UPDATE_TEST_VERSION
const UPDATES_ENABLED = (app.isPackaged || !!UPDATE_TEST_VERSION) && process.env.DISABLE_UPDATES !== '1'
const UPDATE_RECHECK_MS = 15 * 60 * 1000
const launchTrial = process.platform === 'darwin' ? getLaunchTrial(app.getVersion()) : null
let launchAcknowledged = false
// electron-updater only reads the release metadata; macUpdateInstaller downloads, verifies and swaps the app.
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = false
if (UPDATE_TEST_VERSION) autoUpdater.forceDevUpdateConfig = true

function setUpdateState(next) {
  updateState = next
  if (win && !win.isDestroyed()) win.webContents.send('noa:update-state', next)
}

function showDialog(options) {
  return win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
}

// Finds the newest desktop release and downloads it in the background; the sidebar button offers the
// install once it is verified. The release metadata (latest-mac.yml, with the zip sha512) is read by
// electron-updater from that release.
async function runUpdateCheck() {
  const options = process.platform === 'darwin' ? { macOSMajor: Number(process.getSystemVersion().split('.')[0]) || 0 } : {}
  const update = await checkForUpdate(UPDATE_TEST_VERSION || app.getVersion(), options)
  if (!update) {
    // Nothing newer: any staged update is installed or superseded.
    await pruneStagedUpdates(app)
    return { status: 'up-to-date' }
  }
  const { version } = update
  if (update.requiresNewerMacOS) {
    await pruneStagedUpdates(app)
    return { status: 'requires-newer-macos', version, minimumMacOS: update.minimumMacOS }
  }
  try {
    autoUpdater.setFeedURL({ provider: 'generic', url: update.feedUrl })
    // We use the selected release's metadata even in dev, where electron-updater compares
    // against the checkout's version rather than UPDATE_TEST_VERSION.
    const result = await autoUpdater.checkForUpdates()
    if (result?.updateInfo?.version !== version || (!UPDATE_TEST_VERSION && !result.isUpdateAvailable)) {
      throw new Error('Update metadata does not match the selected release or the update is unavailable.')
    }
    setUpdateState({ status: 'downloading', version, percent: 0 })
    pendingInstall = await prepareMacUpdate({
      app,
      updateInfo: result.updateInfo,
      releaseTag: update.tag,
      onProgress: (percent) => { if (percent !== updateState.percent) setUpdateState({ status: 'downloading', version, percent }) },
    })
    setUpdateState({ status: 'ready', version })
    return { status: 'ready', version }
  } catch (err) {
    setUpdateState({ status: 'idle' })
    err.releaseUrl = update.url
    throw err
  }
}

async function checkForUpdates({ manual }) {
  // The installer may still be writing logs or restoring the old app.
  if (updateState.status === 'installing' || (launchTrial && fs.existsSync(launchTrial))) return
  if (updateState.status === 'ready') {
    if (manual) void showDialog({ type: 'info', message: `Noa Agent ${updateState.version} is ready to install.`, detail: 'Use the Update button next to Settings.', buttons: ['OK'] })
    return
  }
  updateCheck ??= runUpdateCheck().finally(() => { updateCheck = null })
  let result
  try {
    result = await updateCheck
  } catch (err) {
    if (!manual) return
    if (!err.releaseUrl) {
      dialog.showErrorBox('Could not check for updates', String(err.message ?? err))
      return
    }
    const { response } = await showDialog({
      type: 'error',
      message: 'Could not download the update',
      detail: String(err.message ?? err),
      buttons: ['Download', 'OK'], defaultId: 0, cancelId: 1,
    })
    if (response === 0) openExternalSafe(err.releaseUrl)
    return
  }
  if (!manual) return
  if (result.status === 'up-to-date') {
    void showDialog({ type: 'info', message: 'Noa Agent is up to date', detail: `Version ${app.getVersion()} is the latest release.`, buttons: ['OK'] })
  } else if (result.status === 'requires-newer-macos') {
    void showDialog({ type: 'info', message: `Noa Agent ${result.version} requires macOS ${result.minimumMacOS} or later.`, detail: 'Your current version will stay installed.', buttons: ['OK'] })
  } else {
    void showDialog({ type: 'info', message: `Noa Agent ${result.version} is ready to install.`, detail: 'Use the Update button next to Settings.', buttons: ['OK'] })
  }
}

function buildMenu() {
  const isMac = process.platform === 'darwin'
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{
        label: app.name,
        submenu: [
          { role: 'about' },
          ...(UPDATES_ENABLED ? [{ type: 'separator' }, { label: 'Check for Updates…', click: () => checkForUpdates({ manual: true }) }] : []),
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { label: `Quit ${app.name}`, accelerator: 'Command+Q', click: () => { void requestQuit(true) } },
        ],
      }] : []),
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => setZoom(100) },
          { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => stepZoom(1) },
          { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => stepZoom(-1) },
          { type: 'separator' },
          // The agent runtimes live in the local server, so reloading the window keeps running tasks.
          { role: 'reload' },
          ...(DEV ? [{ role: 'toggleDevTools' }] : []),
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  )
}

app.setName('Noa Agent')
// Keep this shell's profile apart from the Noa note app, which uses the default "Noa" folder.
app.setPath('userData', path.join(app.getPath('appData'), 'Noa Agent'))
const primaryInstance = app.requestSingleInstanceLock()
if (!primaryInstance) {
  quitting = true
  app.quit()
}
app.on('second-instance', () => {
  if (win?.isMinimized()) win.restore()
  win?.focus()
})

// Electron launched from Finder has a minimal PATH, so look for bun in the usual places.
function findBun() {
  const bundled = path.join(process.resourcesPath, 'bun', 'bun')
  const candidates = [app.isPackaged ? bundled : null, process.env.BUN_PATH, path.join(os.homedir(), '.bun', 'bin', 'bun'), '/opt/homebrew/bin/bun', '/usr/local/bin/bun']
  return candidates.find((p) => p && fs.existsSync(p)) ?? 'bun'
}

function freePort(port = 0) {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function waitForBridge(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/' }, (res) => {
        res.resume()
        resolve()
      })
      req.on('error', () => {
        if (Date.now() > deadline) reject(new Error('The local bridge did not start in time.'))
        else setTimeout(attempt, 100)
      })
    }
    attempt()
  })
}

async function startBridge() {
  if (!DEV && !fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('The UI is not built. Run `bun run build` in gui/ first.')
  }
  // Browser storage includes the port in its origin; keep the desktop address stable.
  // A previous shell may have crashed just before the bridge checked its owner.
  let port
  for (let attempt = 0; ; attempt++) {
    try {
      port = await freePort(DEV ? 0 : 18787)
      break
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || DEV || attempt >= 10) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  // A packaged app ships the bridge bundled into one file (scripts/prepare-desktop-runtime.mjs).
  bridge = spawn(findBun(), [...(DEV ? ['--hot'] : []), 'run', app.isPackaged ? 'server/main.js' : 'server/main.ts'], {
    cwd: GUI_DIR,
    // A packaged app has no project of its own, so it starts in the home folder, not the bundled repo.
    // The token goes over stdin, not the environment, which other processes of this user can read.
    env: {
      ...process.env,
      NOA_GUI_PORT: String(port),
      NOA_GUI_TOKEN_STDIN: '1',
      NOA_GUI_OWNER_PID: String(process.pid),
      ...(app.isPackaged ? {
        NOA_GUI_DEFAULT_CWD: app.getPath('home'),
        NOA_MAC_HELPER_PATH: path.join(process.resourcesPath, 'mac-helper', 'noa-mac-helper'),
      } : {}),
    },
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  bridge.stdin.end(BRIDGE_TOKEN)
  bridge.on('exit', (code) => {
    bridge = null
    if (!quitting) {
      dialog.showErrorBox('Noa Agent stopped', `The local bridge exited (code ${code ?? 'null'}).`)
      quitting = true
      app.quit()
    }
  })
  await waitForBridge(port)
  bridgePort = port
  // Cookies ignore the port, so one cookie covers the bridge and the Vite dev origin.
  await session.defaultSession.cookies.set({
    url: 'http://127.0.0.1', name: 'noa_token', value: BRIDGE_TOKEN, httpOnly: true, sameSite: 'strict',
  })
  if (DEV) {
    // The Vite proxy reads NOA_GUI_PORT, so it follows the bridge's free port.
    vite = spawn(findBun(), ['x', 'vite', '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'], {
      cwd: GUI_DIR,
      env: { ...process.env, NOA_GUI_PORT: String(port) },
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    await waitForBridge(VITE_PORT)
  }
  return port
}

function isHttpUrl(raw) {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function isSameOrigin(raw, expectedOrigin) {
  try {
    return new URL(raw).origin === expectedOrigin
  } catch {
    return false
  }
}

function openExternalSafe(url) {
  if (isHttpUrl(url)) shell.openExternal(url)
}

// System 7 squares the window corners. macOS gives square corners only to a borderless window, and only at
// creation, so a change of corners swaps in a new window; the renderer draws the close and zoom boxes then.
let windowOrigin = ''
let squareWindow = false
let replacing = null

function createWindow(port) {
  windowOrigin = DEV ? `http://127.0.0.1:${VITE_PORT}` : `http://127.0.0.1:${port}`
  const area = screen.getPrimaryDisplay().workArea
  windowState = createWindowState({ app, screen }, {
    width: Math.min(1440, Math.round(area.width * 0.9)),
    height: Math.min(900, Math.round(area.height * 0.9)),
    minWidth: 960, minHeight: 600,
  })
  squareWindow = windowState.square
  win = buildWindow(windowState.options, squareWindow, true)
  windowState.manage(win)
}

function replaceWindow(square) {
  const previous = win
  const { minWidth, minHeight } = windowState.options
  closePreviews()
  lastWindowAppearance = ''
  squareWindow = square
  // The restored bounds, so a maximized or fullscreen window does not persist that size as its normal one.
  win = buildWindow({ ...previous.getNormalBounds(), minWidth, minHeight }, square, false)
  const next = win
  const swap = () => {
    replacing = null
    windowState.manage(next)
    next.show()
  }
  replacing = { previous, next, swap, closing: false }
  previous.once('closed', swap)
  next.once('ready-to-show', () => {
    if (replacing?.next !== next || previous.isDestroyed()) return
    // Marks the close the swap asks for, so the tray and quit prompts keep guarding a close the user asks for.
    replacing.closing = true
    previous.close()
  })
}

// The swap is off, because the old window kept its edits or the new one never became usable: drop the new one and
// stay as it was.
function cancelReplace() {
  const { previous, next, swap } = replacing
  replacing = null
  previous.removeListener('closed', swap)
  win = previous
  squareWindow = !squareWindow
  windowState.setSquare(squareWindow)
  lastWindowAppearance = ''
  next.destroy()
}

function buildWindow(bounds, square, show) {
  const w = new BrowserWindow({
    ...bounds,
    show,
    title: 'Noa Agent',
    backgroundColor: '#FCFCFB',
    // Creation-only: pins the material active so a focus change does not swap it for the pale inactive one.
    ...(process.platform === 'darwin' ? { visualEffectState: 'active' } : {}),
    // Same titlebar as the Noa note app: hidden title with the traffic lights centred in a 44px bar. A square
    // window is plain frameless: the traffic-light layout would leave its hidden buttons catching clicks there.
    // The renderer draws its System 7 frame and hard 1px shadow, so the soft native shadow goes.
    ...(square
      ? { frame: false, roundedCorners: false, hasShadow: false }
      : { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 15, y: 15 } }),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
    },
  })

  // Set the native factor before showing a new view and reapply the titlebar inset on each navigation.
  w.webContents.setZoomFactor(zoomPercent / 100)
  w.webContents.on('dom-ready', () => syncZoom(w))
  w.loadURL(`${windowOrigin}/`)
  w.webContents.on('did-navigate', closePreviews)
  // A replacement window that never becomes usable must not strand the swap: the old one stays and the new one goes.
  const abandon = () => { if (replacing?.next === w) cancelReplace() }
  w.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) abandon()
  })
  w.webContents.on('render-process-gone', abandon)
  w.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(w, {
      type: 'warning', message: 'Discard unsaved changes?',
      detail: 'Unsaved edits or drafts will be lost.',
      buttons: ['Keep editing', 'Discard edits'], defaultId: 0, cancelId: 0,
    })
    if (choice === 1) event.preventDefault()
    else {
      if (replacing?.previous === w) cancelReplace()
      quitting = false
      userQuitRequested = false
      // Keeping the edits cancels an update's quit too; offer the update again instead of leaving it installing.
      if (installRequested) {
        installRequested = false
        setUpdateState({ status: 'ready', version: updateState.version })
      }
    }
  })

  // Only the bridge origin renders inside the app; any other http(s) link opens in the default browser.
  w.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (event, url) => {
    if (!isSameOrigin(url, windowOrigin)) {
      event.preventDefault()
      openExternalSafe(url)
    }
  })

  w.on('close', (event) => {
    if (replacing?.previous === w && replacing.closing) return
    if (!quitting && keepInTray && process.platform === 'darwin') {
      event.preventDefault()
      w.hide()
      return
    }
    if (!quitting && bridge) {
      event.preventDefault()
      void requestQuit(true)
    } else if (!quitting) {
      userQuitRequested = true
    }
  })
  w.on('focus', () => {
    notifier.clearBadge()
    void refreshTrayStatus()
  })
  w.on('blur', () => { void refreshTrayStatus() })
  w.on('closed', () => {
    if (win !== w) return
    closePreviews()
    win = null
  })
  return w
}

async function selectProjectDirectories(event, multiple) {
  if (!win || event.sender !== win.webContents) return []
  const result = await dialog.showOpenDialog(win, {
    title: 'Add project folder',
    properties: ['openDirectory', 'createDirectory', ...(multiple ? ['multiSelections'] : [])],
  })
  return result.canceled ? [] : result.filePaths
}

// The renderer paints the sidebar translucent itself; the shell only decides whether the window has a
// native material behind it. macOS is the only platform this shell targets, so that is the support line.
// The material renders in the native appearance, so that follows the app theme: otherwise a dark app on a light
// system tints a light material and the sidebar goes grey.
const THEME_SOURCES = new Set(['system', 'light', 'dark'])

let lastWindowAppearance = ''

function applySidebarTranslucency(enabled, surfaceColor, theme) {
  if (!win || win.isDestroyed()) return
  if (process.platform !== 'darwin') return
  // The renderer re-sends this on every theme or contrast tweak; only a real change should touch the native window.
  const next = `${enabled}|${surfaceColor}|${theme}`
  if (next === lastWindowAppearance) return
  lastWindowAppearance = next
  nativeTheme.themeSource = theme
  win.setVibrancy(enabled ? 'menu' : null, { animationDuration: 160 })
  win.setBackgroundColor(enabled ? '#00000000' : surfaceColor)
}

ipcMain.handle('noa:set-sidebar-translucency', (event, enabled, surfaceColor, theme) => {
  if (!win || event.sender !== win.webContents || !THEME_SOURCES.has(theme)) return
  applySidebarTranslucency(enabled === true, typeof surfaceColor === 'string' ? surfaceColor : '#FCFCFB', theme)
})
// Returns whether the asking window has square corners; a different request swaps the window.
ipcMain.handle('noa:set-square-window', (event, square) => {
  if (!win || process.platform !== 'darwin') return false
  if (event.sender === win.webContents) {
    const current = squareWindow
    if (square === !current && !replacing) {
      windowState.setSquare(square)
      replaceWindow(square)
    }
    return current
  }
  // The window being replaced keeps its own shape until the swap finishes.
  if (replacing && !replacing.previous.isDestroyed() && replacing.previous.webContents === event.sender) return !squareWindow
  return false
})
ipcMain.handle('noa:window-control', (event, action) => {
  if (!win || event.sender !== win.webContents) return
  if (action === 'close') win.close()
  else if (action === 'zoom') win.isMaximized() ? win.unmaximize() : win.maximize()
})
ipcMain.handle('noa:configure-notifications', (event, settings) => {
  if (!win || event.sender !== win.webContents) return
  notifier.configure(settings)
})
ipcMain.handle('noa:preview-notification-sound', (event, sound) => {
  if (!win || event.sender !== win.webContents) return
  notifier.previewSound(sound)
})
// What a file card in the composer shows: whether the path is a folder, and its system thumbnail if it has one.
ipcMain.handle('noa:file-info', async (event, filePath) => {
  if (!win || event.sender !== win.webContents || typeof filePath !== 'string' || !path.isAbsolute(filePath)) return
  const stat = await fs.promises.stat(filePath).catch(() => undefined)
  if (!stat) return
  if (stat.isDirectory() || process.platform !== 'darwin' && process.platform !== 'win32') return { directory: stat.isDirectory() }
  const image = await nativeImage.createThumbnailFromPath(filePath, { width: 352, height: 352 }).catch(() => undefined)
  return { directory: false, thumbnail: image && !image.isEmpty() ? image.toDataURL() : undefined }
})
ipcMain.handle('noa:update-state', (event) => (win && event.sender === win.webContents ? updateState : undefined))
ipcMain.handle('noa:update-check', async (event) => {
  if (!win || event.sender !== win.webContents) return
  if (!UPDATES_ENABLED) return { enabled: false }
  await checkForUpdates({ manual: true })
  return { enabled: true }
})
ipcMain.handle('noa:app-info', (event) => {
  if (!win || event.sender !== win.webContents) return
  return {
    version: app.getVersion(),
    platform: process.platform,
    updatesEnabled: UPDATES_ENABLED,
    traySupported: TRAY_SUPPORTED,
  }
})
ipcMain.handle('noa:desktop-prefs-get', (event) => {
  if (!win || event.sender !== win.webContents) return
  return desktopPrefs?.get()
})
ipcMain.handle('noa:desktop-prefs-set', (event, patch) => {
  if (!win || event.sender !== win.webContents) return
  return applyDesktopPrefs(patch)
})
ipcMain.handle('noa:open-path', async (event, filePath) => {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
    return { error: 'Unauthorized' }
  }
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    return { error: 'Invalid path' }
  }
  const base = path.basename(filePath)
  if (base !== 'settings.json' && base !== 'settings.local.json') {
    return { error: 'Only settings.json files can be opened here.' }
  }
  try {
    if (!fs.existsSync(filePath)) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, '{}\n', { encoding: 'utf8', flag: 'wx' })
    }
  } catch (err) {
    if (err?.code !== 'EEXIST') return { error: err?.message ?? 'Could not create settings file.' }
  }
  const error = await shell.openPath(filePath)
  return error ? { error } : { ok: true }
})
// Only the main frame of the active local workspace can acknowledge a trial launch.
ipcMain.on('noa:confirm-update-launch', (event) => {
  if (!launchTrial || launchAcknowledged || quitting || !bridge || !win || win.isDestroyed()) return
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
      !isSameOrigin(event.senderFrame?.url, windowOrigin)) return
  launchAcknowledged = acknowledgeLaunchTrial(launchTrial)
})
// The renderer has already asked the user to confirm, and that prompt says running tasks stop,
// so the quit skips the running-task check.
ipcMain.handle('noa:update-install', (event) => {
  if (!win || event.sender !== win.webContents || updateState.status !== 'ready' || !pendingInstall) return
  if (!app.isPackaged) return
  // Staged files removed since the download (e.g. by a cleanup tool): fetch the update again instead of
  // quitting into an install that cannot run.
  if (!pendingInstall.isStaged()) {
    pendingInstall = null
    setUpdateState({ status: 'idle' })
    void checkForUpdates({ manual: false })
    return
  }
  installRequested = true
  setUpdateState({ status: 'installing', version: updateState.version })
  quitting = true
  app.quit()
})
ipcMain.handle('noa:select-project-directories', (event) => selectProjectDirectories(event, true))
ipcMain.handle('noa:select-project-directory', async (event) =>
  (await selectProjectDirectories(event, false))[0],
)

async function requestQuit(userInitiated = false) {
  if (checkingQuit) return
  checkingQuit = true
  try {
    if (!bridge) {
      userQuitRequested = userInitiated
      quitting = true
      app.quit()
      return
    }
    let detail
    try {
      const response = await fetch(`http://127.0.0.1:${bridgePort}/api/runs`, {
        headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
        signal: AbortSignal.timeout(2000),
      })
      if (!response.ok) throw new Error('Could not read task status')
      const runs = await response.json()
      const queued = runs.reduce((total, run) => total + run.queued, 0)
      if (queued || runs.some((run) => run.busy || run.waiting))
        detail = `Quitting stops running tasks and discards ${queued} queued message${queued === 1 ? '' : 's'}. Queued messages are not saved.`
    } catch {
      detail = 'Noa could not check task status. Quitting may stop running tasks and discard queued messages.'
    }
    if (detail) {
      if (win && !win.isVisible()) showMainWindow()
      if ((await dialog.showMessageBox(win, {
        type: 'warning', message: 'Quit Noa Agent?', detail,
        buttons: ['Keep open', 'Quit and discard'], defaultId: 0, cancelId: 0,
      })).response !== 1) return
    }
    userQuitRequested = userInitiated
    quitting = true
    app.quit()
  } finally {
    checkingQuit = false
  }
}

function showMainWindow() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function formatRelativeShort(at) {
  if (typeof at !== 'number' || !Number.isFinite(at)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - at) / 1000))
  if (diffSec < 60) return 'just now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  return `${Math.floor(diffHr / 24)}d ago`
}

async function bridgeJson(pathname, body) {
  if (!bridgePort) return null
  const response = await fetch(`http://127.0.0.1:${bridgePort}${pathname}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${BRIDGE_TOKEN}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(2000),
  })
  if (!response.ok) return null
  return response.json()
}

async function refreshTrayStatus() {
  if (!bridgePort) return
  try {
    const next = await bridgeJson('/api/personal/tray-status')
    if (next && typeof next === 'object') {
      trayStatus = next
      if (tray) updateTrayMenu()
    }
  } catch {
    // Bridge restarting or unavailable; retry on next tick.
  }
}

function startStatusPolling() {
  if (trayPollTimer) return
  void refreshTrayStatus()
  trayPollTimer = setInterval(() => { void refreshTrayStatus() }, 15_000)
}

function updateTrayMenu() {
  if (!tray) return
  const unread = trayStatus?.unreadBriefings || 0
  const waiting = trayStatus?.waitingCount || 0
  const proactive = Boolean(trayStatus?.proactiveEnabled)
  const quiet = trayStatus?.quietHours
  const last = trayStatus?.lastActivity
  const needsAttention = (unread > 0 || waiting > 0) && !quiet?.active
  if (process.platform === 'darwin') {
    tray.setTitle(needsAttention ? '•' : '')
  }
  tray.setToolTip(
    waiting > 0
      ? `Noa Agent · ${waiting} waiting`
      : unread > 0
        ? `Noa Agent · ${unread} unread briefing${unread === 1 ? '' : 's'}`
        : quiet?.active
          ? `Noa Agent · Quiet until ${quiet.end}`
          : 'Noa Agent',
  )

  const items = [
    { label: 'Show Noa Agent', click: () => showMainWindow() },
  ]
  if (waiting > 0) {
    items.push({
      label: `Waiting for you (${waiting})`,
      click: () => showMainWindow(),
    })
  }
  items.push(
    {
      label: unread > 0 ? `Briefings (${unread} unread)` : 'Briefings',
      click: () => {
        showMainWindow()
        win?.webContents.send('noa:open-briefings')
      },
    },
    {
      label: 'New Personal Chat',
      click: () => {
        showMainWindow()
        win?.webContents.send('noa:new-personal-chat')
      },
    },
    { type: 'separator' },
    {
      label: 'Proactive check-ins',
      type: 'checkbox',
      checked: proactive,
      click: (item) => {
        void bridgeJson('/api/schedule', { action: 'proactive', enabled: item.checked })
          .then(() => refreshTrayStatus())
          .catch(() => {})
      },
    },
    {
      label: quiet?.active
        ? `Quiet hours (active until ${quiet.end})`
        : quiet?.enabled
          ? `Quiet hours (${quiet.start}–${quiet.end})`
          : 'Quiet hours',
      type: 'checkbox',
      checked: Boolean(quiet?.enabled),
      click: (item) => {
        void bridgeJson('/api/personal/quiet-hours', { enabled: item.checked })
          .then(() => refreshTrayStatus())
          .catch(() => {})
      },
    },
  )
  if (last && typeof last.title === 'string') {
    const rel = formatRelativeShort(last.at)
    items.push({
      label: `Last: ${last.title}${rel ? ` · ${rel}` : ''}`,
      enabled: false,
    })
  }
  items.push(
    { type: 'separator' },
    {
      label: 'Keep running in menu bar',
      type: 'checkbox',
      checked: keepInTray,
      click: (item) => {
        applyDesktopPrefs({ keepInTray: item.checked })
      },
    },
    { type: 'separator' },
    { label: 'Quit Noa Agent', click: () => { void requestQuit(true) } },
  )
  tray.setContextMenu(Menu.buildFromTemplate(items))
}

function setupTray() {
  if (process.platform !== 'darwin' || process.env.NOA_DISABLE_TRAY === '1' || tray) return
  try {
    let icon = nativeImage.createFromPath(path.join(__dirname, 'icon.icns'))
    if (icon.isEmpty()) icon = nativeImage.createEmpty()
    else icon = icon.resize({ width: 18, height: 18 })
    tray = new Tray(icon)
    tray.setToolTip('Noa Agent')
    updateTrayMenu()
  } catch {
    tray = null
  }
}

function connectHostBridge(port) {
  if (quitting || typeof WebSocket !== 'function') return
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/host-bridge?token=${encodeURIComponent(BRIDGE_TOKEN)}`)
  hostBridgeWs = ws
  ws.addEventListener('message', async (event) => {
    let req
    try { req = JSON.parse(String(event.data)) } catch { return }
    if (!req?.id || !req?.method) return
    try {
      const result = await closePreviews.execute(req.method, req.params ?? {})
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: req.id, result }))
    } catch (error) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: req.id, error: error instanceof Error ? error.message : String(error) }))
    }
  })
  ws.addEventListener('close', () => {
    if (hostBridgeWs === ws) hostBridgeWs = null
    if (!quitting && bridgePort === port) setTimeout(() => connectHostBridge(port), 1500)
  })
  ws.addEventListener('error', () => { /* close handler retries */ })
}

if (primaryInstance) app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.isPackaged && !launchTrial && resumeInterruptedMacUpdate(app)) {
    app.exit(0)
    return
  }
  desktopPrefs = createDesktopPrefs(path.join(app.getPath('userData'), 'desktop-prefs.json'), {
    keepInTray: TRAY_SUPPORTED,
    keepAwakeWhileWorking: true,
    keepAwakeOnBattery: true,
  })
  keepInTray = TRAY_SUPPORTED && desktopPrefs.get().keepInTray
  powerMonitor.on('on-battery', syncSleepBlocker)
  powerMonitor.on('on-ac', syncSleepBlocker)
  zoomPercent = readZoom()
  buildMenu()
  setupTray()
  try {
    const port = await startBridge()
    createWindow(port)
    connectHostBridge(port)
    startStatusPolling()
    notifier.start()
    if (UPDATES_ENABLED) {
      setTimeout(() => checkForUpdates({ manual: false }).catch(() => {}), 5000)
      setInterval(() => checkForUpdates({ manual: false }).catch(() => {}), UPDATE_RECHECK_MS)
    }
  } catch (err) {
    dialog.showErrorBox('Noa Agent could not start', String(err.message ?? err))
    quitting = true
    app.quit()
  }
})

app.on('activate', () => {
  showMainWindow()
})

app.on('window-all-closed', () => {
  if (keepInTray && process.platform === 'darwin' && !quitting) return
  app.quit()
})

app.on('before-quit', (event) => {
  if (!quitting && win && bridge) {
    event.preventDefault()
    void requestQuit(true)
    return
  }
  // The app's own quits set `quitting` first, so this one came from the Dock or the system.
  if (!quitting) userQuitRequested = true
  quitting = true
})

app.on('will-quit', () => {
  setSleepBlocked(false)
  windowState?.flush()
  try { hostBridgeWs?.close() } catch {}
  hostBridgeWs = null
  clearInterval(trayPollTimer)
  trayPollTimer = null
  try { tray?.destroy() } catch {}
  tray = null
  bridge?.kill('SIGTERM')
  vite?.kill('SIGTERM')
  if (installRequested) {
    try {
      pendingInstall?.launch()
    } catch (err) {
      dialog.showErrorBox('Could not install the update', `${err.message ?? err}\n\nNoa Agent will reopen without it.`)
      app.relaunch()
    }
  } else pendingInstall?.discard()
  if (userQuitRequested && launchTrial && fs.existsSync(launchTrial)) cancelLaunchTrial(launchTrial)
})
