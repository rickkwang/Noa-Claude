import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'

const gui = resolve(process.argv[2] ?? join(import.meta.dir, '..'))
const output = resolve(process.argv[3] ?? mkdtempSync(join(tmpdir(), 'noa-window-state-')))
const temporary = mkdtempSync(join(tmpdir(), 'noa-window-state-app-'))
mkdirSync(output, { recursive: true })
const profile = join(temporary, 'appdata')
mkdirSync(profile, { recursive: true })
const statePath = join(profile, 'Noa Agent', 'window-state.json')
const wrapper = join(temporary, 'main.cjs')
const crashReady = join(temporary, 'crash-ready')
// A separate application gives the focus-change control a known destination.
const focusApp = join(temporary, 'focus.cjs')
writeFileSync(focusApp, `
const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(temporary)});
app.whenReady().then(()=>{
 const other=new BrowserWindow({width:400,height:240,title:'Window focus control'});
 other.once('focus',()=>process.stdout.write('focused'));
 app.focus({steal:true});other.show();other.focus();
 setTimeout(()=>app.quit(),8000);
});
`)
// Stage Manager can move a window to its strip without AppKit marking it miniaturized.
// Query just the test window by WindowServer ID, without capturing screen contents.
const macFrame = `
ObjC.import('CoreGraphics')
ObjC.import('Foundation')
function run([id, pid]) {
  const settings = $.NSUserDefaults.alloc.initWithSuiteName('com.apple.WindowManager')
  if (!settings.boolForKey('GloballyEnabled')) return 'null'
  const list = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionIncludingWindow, Number(id))
  const window = ObjC.deepUnwrap(ObjC.castRefToObject(list))[0]
  if (!window || window.kCGWindowOwnerPID !== Number(pid) || window.kCGWindowNumber !== Number(id)) return 'null'
  const { X, Y, Width, Height } = window.kCGWindowBounds
  return JSON.stringify({ x: X, y: Y, width: Width, height: Height })
}`
writeFileSync(wrapper, `
const {app,screen}=require('electron');const fs=require('fs');
app.setPath('appData',${JSON.stringify(profile)});
const phase=process.argv[2],output=${JSON.stringify(output)},statePath=${JSON.stringify(statePath)};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const until=async test=>{const end=Date.now()+5000;while(!await test()){if(Date.now()>end)throw Error('Window transition timed out: '+phase);await pause(100)}};
app.once('browser-window-created',(_event,win)=>{
 const createdBounds=win.getBounds(),moves=[];win.on('move',()=>{if(moves.length<12)moves.push(win.getBounds())});
 const transition={};
 const stageFrame=async()=>{
  const id=win.getMediaSourceId().split(':')[1];
  const exec=require('node:util').promisify(require('node:child_process').execFile);
  const {stdout}=await exec('/usr/bin/osascript',[
   '-l','JavaScript','-e',${JSON.stringify(macFrame)},id,String(process.pid)
  ],{timeout:2000});
  return JSON.parse(stdout);
 };
 win.webContents.once('did-finish-load',async()=>{
  try{
   await pause(300);
   const area=screen.getPrimaryDisplay().workArea;
   const initial={bounds:win.getBounds(),maximized:win.isMaximized(),fullScreen:win.isFullScreen(),minimized:win.isMinimized()};
   if(phase==='resize'||phase==='resize-close'){
    const width=Math.min(phase==='resize'?1120:1080,area.width-48),height=Math.min(phase==='resize'?720:680,area.height-48);
    win.setBounds({x:area.x+Math.floor((area.width-width)/2),y:area.y+Math.floor((area.height-height)/2),width,height});
    await pause(phase==='resize'?1200:50);
   }else if(phase==='switch-app'){
    app.focus({steal:true});win.show();win.focus();await until(()=>win.isFocused());
    const other=require('node:child_process').spawn(process.execPath,[${JSON.stringify(focusApp)}],{stdio:['ignore','pipe','inherit']});
    try{
     let output='';other.stdout.on('data',chunk=>{output+=chunk});
     await until(()=>output.includes('focused')&&!win.isFocused());
     transition.kind='app-switch';
    }finally{other.kill()}
    app.focus({steal:true});win.focus();await until(()=>win.isFocused());await pause(1200);
   }else if(phase==='minimize'){
    app.focus({steal:true});win.show();win.focus();await until(()=>win.isFocused());
    await pause(300);
    const before=transition.before=process.platform==='darwin'?await stageFrame():null;
    // Record delivery separately from the OS response. A focus change alone also shrinks the frame.
    const original=win.minimize.bind(win);
    win.minimize=()=>{original();transition.requested=true};
    win.once('minimize',()=>{transition.nativeEvent=true});
    win.minimize();
    if(!transition.requested)throw Error('No minimize request reached Electron');
    await pause(1200);
    await until(async()=>{
     if(transition.nativeEvent&&win.isMinimized()){transition.kind='minimized';return true}
     if(!before||transition.nativeEvent||win.isMinimized()||win.isFocused()||before.width!==initial.bounds.width||before.height!==initial.bounds.height)return false;
     const after=transition.after=await stageFrame();
     if(!after||after.width<=0||after.height<=0||after.width>=before.width/2||after.height>=before.height/2)return false;
     transition.kind='stage-manager';return true;
    });
   }else if(phase==='maximize'){
    win.maximize();await until(()=>win.isMaximized());await pause(1200);
   }else if(phase==='fullscreen'){
    win.setFullScreen(true);await until(()=>win.isFullScreen());await pause(1200);
   }else if(phase==='normal'){
    if(win.isFullScreen()){win.setFullScreen(false);await until(()=>!win.isFullScreen())}
    if(win.isMaximized()){win.unmaximize();await until(()=>!win.isMaximized())}
    await pause(1200);
   }
   const final={bounds:win.getBounds(),maximized:win.isMaximized(),fullScreen:win.isFullScreen()};
   let saved;try{saved=JSON.parse(fs.readFileSync(statePath,'utf8'))}catch{}
   fs.writeFileSync(output+'/'+phase+'.json',JSON.stringify({initial,final,saved,area,createdBounds,moves,transition},null,2));
   if(phase==='resize')fs.writeFileSync(output+'/window.png',(await win.webContents.capturePage()).toPNG());
   if(phase==='abrupt-exit')fs.writeFileSync(${JSON.stringify(crashReady)},String(process.pid));
   else win.close();
  }catch(error){fs.writeFileSync(output+'/error.json',JSON.stringify({phase,transition,error:String(error),visible:win.isVisible(),minimizable:win.isMinimizable(),maximized:win.isMaximized(),fullScreen:win.isFullScreen()}));app.once('will-quit',()=>app.exit(1));win.close()}
 });
});
require(${JSON.stringify(join(gui, 'electron/main.cjs'))});
`)
const environment = { ...process.env }
if (environment.CLAUDECODE) for (const key of Object.keys(environment)) {
  if (key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_CODE_') || key === 'CLAUDECODE' || key === 'CLAUDE_EFFORT') delete environment[key]
}
environment.NOA_GUI_DEV = '0'
// Each phase closes the last window and waits for the shell to exit.
environment.NOA_DISABLE_TRAY = '1'
environment.CLAUDE_CONFIG_DIR = join(temporary, 'config')
environment.DISABLE_UPDATES = '1'
const same = (a: any, b: any) => ['x', 'y', 'width', 'height'].every(key => Number.isFinite(a?.[key]) && a[key] === b?.[key])
const unavailable: string[] = []
function alive(pid: number) {
  try { process.kill(pid, 0); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}
function bridgeFor(pid: number) {
  const { stdout } = Bun.spawnSync(['/usr/sbin/lsof', '-nP', '-iTCP', '-sTCP:LISTEN', '-FpR'])
  const listener = [...stdout.toString().matchAll(/^p(\d+)\nR(\d+)$/gm)].find(match => Number(match[2]) === pid)
  if (!listener) throw Error(`No bridge owned by desktop ${pid}`)
  return Number(listener[1])
}
const checks: Record<string, boolean> = {}
const defaultFits = (sample: any) => sample.initial.bounds.width === Math.min(sample.area.width, Math.max(960, Math.min(1440, Math.round(sample.area.width * 0.9)))) && sample.initial.bounds.height === Math.min(sample.area.height, Math.max(600, Math.min(900, Math.round(sample.area.height * 0.9)))) && !sample.initial.maximized && !sample.initial.fullScreen
async function launch(phase: string) {
  const errorLog = join(output, phase + '.stderr.log')
  const child = Bun.spawn([electron, wrapper, phase], { env: environment, cwd: gui, stdout: 'ignore', stderr: Bun.file(errorLog) })
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 30000)
  try {
    let bridgePid: number | undefined
    if (phase === 'abrupt-exit') {
      while (!existsSync(crashReady) && child.exitCode === null && !child.signalCode && !timedOut) await Bun.sleep(50)
      if (timedOut || !existsSync(crashReady) || Number(await Bun.file(crashReady).text()) !== child.pid) throw Error('Desktop exited or timed out before crash injection')
      bridgePid = bridgeFor(child.pid)
      process.kill(child.pid, 'SIGKILL')
    }
    const status = await child.exited
    if (timedOut) throw Error(`${phase} timed out`)
    if (bridgePid !== undefined) {
      if (child.signalCode !== 'SIGKILL' || status !== 137) throw Error(`Expected SIGKILL, got ${child.signalCode} (${status})`)
      const deadline = Date.now() + 5000
      while (alive(bridgePid) && Date.now() < deadline) await Bun.sleep(50)
      if (alive(bridgePid)) throw Error(`Bridge ${bridgePid} survived desktop ${child.pid}`)
      writeFileSync(join(output, 'crash.json'), JSON.stringify({ desktopPid: child.pid, bridgePid, signal: child.signalCode, status, bridgeExited: true }))
    } else if (status) throw new Error(`${phase} failed (${status}): ${await Bun.file(errorLog).text()}`)
    return await Bun.file(join(output, phase + '.json')).json()
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && !child.signalCode) child.kill()
  }
}
try {
  const holder = Bun.spawnSync(['/usr/sbin/lsof', '-nP', '-iTCP:18787', '-sTCP:LISTEN', '-Fp']).stdout.toString().match(/^p(\d+)/)?.[1]
  if (holder) throw Error(`Quit the installed Noa app first: process ${holder} holds port 18787, which the desktop shell needs`)
  const resized = await launch('resize')
  const restored = await launch('probe-resized')
  checks.initialDefaultFitsDisplay = defaultFits(resized)
  checks.resizeSavedBeforeClose = same(resized.saved, resized.final.bounds)
  checks.reopenRestoresBounds = same(restored.initial.bounds, resized.final.bounds)
  if (!checks.resizeSavedBeforeClose || !checks.reopenRestoresBounds) throw new Error('Window size does not survive restart')
  await launch('maximize')
  const maximized = await launch('probe-maximized')
  checks.maximizedRestored = maximized.initial.maximized
  checks.maximizePreservesNormalBounds = same(maximized.saved, resized.final.bounds)
  const normal = await launch('normal')
  checks.unmaximizeRestoresNormalBounds = same(normal.final.bounds, resized.final.bounds)
  await launch('fullscreen')
  const fullscreen = await launch('probe-fullscreen')
  checks.fullScreenRestored = fullscreen.initial.fullScreen
  checks.fullScreenPreservesNormalBounds = same(fullscreen.saved, resized.final.bounds)
  await launch('normal')
  const offscreen = { ...resized.final.bounds, x: 100000, y: 100000, isMaximized: false, isFullScreen: false, displayBounds: { x: 100000, y: 100000, width: 13, height: 17 } }
  writeFileSync(statePath, JSON.stringify(offscreen))
  const placed = await launch('probe-offscreen')
  const { bounds } = placed.initial, { area } = placed
  checks.offscreenRestoredIntoWorkArea = bounds.x >= area.x && bounds.y >= area.y && bounds.x + bounds.width <= area.x + area.width && bounds.y + bounds.height <= area.y + area.height
  writeFileSync(statePath, '{invalid json')
  const invalid = await launch('probe-invalid')
  checks.invalidStateFallsBack = defaultFits(invalid)
  const oldDisplay = resized.saved.displayBounds
  writeFileSync(statePath, JSON.stringify({ ...resized.saved, x: resized.saved.x + 100000, y: resized.saved.y + 100000, displayBounds: { ...oldDisplay, x: oldDisplay.x + 100000, y: oldDisplay.y + 100000 } }))
  const relocated = await launch('probe-relocated-display')
  checks.relocatedDisplayKeepsRelativePosition = same(relocated.initial.bounds, resized.final.bounds)
  const quick = await launch('resize-close')
  const quickRestored = await launch('probe-quick-close')
  checks.closeFlushesBeforeDebounce = same(quick.final.bounds, quickRestored.initial.bounds)
  checks.atomicSaveLeavesNoTemporaryFile = !(await Bun.file(statePath + '.tmp').exists())
  const interrupted = await launch('abrupt-exit')
  const restarted = await launch('probe-restart')
  checks.restartAfterForcedExit = same(interrupted.final.bounds, restarted.initial.bounds)
  const switched = await launch('switch-app')
  checks.appSwitchPreservesBounds = switched.transition.kind === 'app-switch' && same(switched.initial.bounds, switched.final.bounds) && same(switched.saved, switched.initial.bounds)
  const minimized = await launch('minimize')
  const unminimized = await launch('probe-minimized')
  const preserved = same(minimized.saved, minimized.initial.bounds) && same(unminimized.initial.bounds, minimized.initial.bounds)
    && !unminimized.initial.minimized && !unminimized.initial.maximized && !unminimized.initial.fullScreen
  if (minimized.transition.kind === 'stage-manager') {
    checks.stageManagerPreservesNormalBounds = minimized.transition.requested && preserved
    unavailable.push('Native minimization: Stage Manager moved the window to its strip without a minimize event. Run with Stage Manager off to cover the Dock path.')
  } else {
    checks.minimizeDoesNotReplaceNormalBounds = minimized.transition.kind === 'minimized' && minimized.transition.nativeEvent && preserved
  }
} catch (error) {
  writeFileSync(join(output, 'failure.json'), JSON.stringify({ error: String(error) }, null, 2))
  process.exitCode = 1
}
if (!Object.keys(checks).length || Object.values(checks).some(value => !value)) process.exitCode = 1
writeFileSync(join(output, 'checks.json'), JSON.stringify(checks, null, 2))
writeFileSync(join(output, 'reproduction.json'), JSON.stringify({ command: `bun ${join(gui, 'scripts/e2e-window-state.ts')} ${gui} ${output}`, revision: Bun.spawnSync(['git', '-C', gui, 'rev-parse', 'HEAD']).stdout.toString().trim(), inputs: 'Actual desktop entrypoint launched repeatedly with an isolated Electron appData and CLI config; resize, maximize, fullscreen, missing display, invalid JSON, forced exit, app switch and minimize. No provider messages sent.', observed: checks, unavailable, exitStatus: process.exitCode ?? 0 }, null, 2))
console.log(JSON.stringify({ output, checks, unavailable }, null, 2))
