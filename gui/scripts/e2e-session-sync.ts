import assert from "node:assert/strict"
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import electron from "electron"
import { historyPage, listSessions, loadHistory, projectDir } from "../server/sessions"

const gui = resolve(import.meta.dir, "..")
const sessionsOnly = process.argv.includes("--sessions-only")
const build = Bun.spawn([process.execPath, "run", "build"], { cwd: gui, stdout: "ignore", stderr: "inherit" })
assert.equal(await build.exited, 0, "GUI build failed")
const temporary = mkdtempSync(join(tmpdir(), "noa-session-sync-e2e-"))
const cwd = join(temporary, "workspace")
const otherCwd = join(temporary, "other-workspace")
const personalCwd = join(temporary, "personal")
const personalChat = crypto.randomUUID()
const missingCwd = join(temporary, "missing-workspace")
const originalConfig = process.env.CLAUDE_CONFIG_DIR
process.env.CLAUDE_CONFIG_DIR = join(temporary, "config")
mkdirSync(cwd)
mkdirSync(otherCwd)
mkdirSync(projectDir(cwd), { recursive: true })
mkdirSync(projectDir(otherCwd), { recursive: true })
const id = crypto.randomUUID()
const file = join(projectDir(cwd), `${id}.jsonl`)
const otherId = crypto.randomUUID()
const otherFile = join(projectDir(otherCwd), `${otherId}.jsonl`)
writeFileSync(otherFile, JSON.stringify({ type: "user", uuid: crypto.randomUUID(), cwd: otherCwd, timestamp: new Date().toISOString(), message: { content: "SYNC_OTHER_SAVED" } }) + "\n")
let unavailable = false
const temporaryRun = crypto.randomUUID()
let runningUnsaved = false
const heldHistory = Promise.withResolvers<void>()
let holdHistory = false
let requests = 0
let slowProjectPending = false
const slowProject = Promise.withResolvers<void>()
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/fixture/progress") return Response.json({ slowProjectPending })
    if (url.pathname === "/fixture/release-slow") {
      slowProject.resolve()
      return new Response("ok")
    }
    if (url.pathname === "/fixture/rename-other") {
      appendFileSync(otherFile, JSON.stringify({ type: "custom-title", sessionId: otherId, customTitle: "SYNC_OTHER_WHILE_SLOW" }) + "\n")
      return new Response("ok")
    }
    if (url.pathname === "/api/info") return Response.json({ cwd })
    // An unread briefing must badge the sidebar without pulling Personal mode into Briefings.
    if (url.pathname === "/api/personal/updates") return Response.json({ updates: [{ id: "u1", sessionId: personalChat, title: "Latest Personal chat", message: "Unread briefing", at: Date.now() }], lastSeenAt: 0, unreadCount: 1 })
    if (url.pathname === "/api/projects") return Response.json([
      { path: cwd, name: "Sync fixture", sources: [cwd], missing: false },
      { path: otherCwd, name: "Other fixture", sources: [otherCwd], missing: false },
      { path: missingCwd, name: "Missing fixture", sources: [missingCwd], missing: true },
      { path: personalCwd, name: "Personal", kind: "personal", sources: [personalCwd], missing: false },
    ])
    if (url.pathname === "/fixture/start-unsaved") {
      runningUnsaved = true
      holdHistory = true
      return new Response("ok")
    }
    if (url.pathname === "/fixture/stop-unsaved") {
      runningUnsaved = false
      return new Response("ok")
    }
    if (url.pathname === "/fixture/release-history") {
      heldHistory.resolve()
      return new Response("ok")
    }
    if (url.pathname === "/api/runs") {
      const sessionId = runningUnsaved ? temporaryRun : unavailable ? id : undefined
      return Response.json(sessionId ? [{ runtimeId: sessionId, cwd, sessionId, title: runningUnsaved ? "SYNC_UNSAVED_RUN" : undefined, busy: true, waiting: false, queued: 0 }] : [])
    }
    if (url.pathname === "/api/sessions") {
      requests++
      if (url.searchParams.get("cwd") === missingCwd) {
        slowProjectPending = true
        await slowProject.promise
        slowProjectPending = false
        return Response.json({ error: "cwd is not a directory" }, { status: 400 })
      }
      if (url.searchParams.get("cwd") === otherCwd) return Response.json(listSessions(otherCwd))
      if (url.searchParams.get("cwd") === personalCwd) return Response.json([{ id: personalChat, title: "Latest Personal chat", createdAt: 1, updatedAt: 1 }])
      if (holdHistory) await heldHistory.promise
      return unavailable ? Response.json({ error: "Temporarily unavailable" }, { status: 503 }) : Response.json(listSessions(cwd))
    }
    if (request.method === "DELETE" && url.pathname === `/api/sessions/${id}`) {
      rmSync(file)
      return Response.json({ ok: true })
    }
    if (url.pathname === "/ws") {
      const resume = url.searchParams.get("resume")
      if (!resume) return new Response("missing resume", { status: 400 })
      return server.upgrade(request, { data: { resume } }) ? undefined : new Response("upgrade failed", { status: 426 })
    }
    if (url.pathname === "/fixture/create") {
      writeFileSync(file, [
        { type: "user", uuid: crypto.randomUUID(), cwd, timestamp: new Date().toISOString(), message: { content: "SYNC_ORIGINAL" } },
        { type: "ai-title", sessionId: id, aiTitle: "SYNC_CREATED" },
      ].map((entry) => JSON.stringify(entry)).join("\n") + "\n")
      return new Response("ok")
    }
    if (url.pathname === "/fixture/append") {
      appendFileSync(file, JSON.stringify({ type: "user", uuid: crypto.randomUUID(), cwd, timestamp: new Date().toISOString(), message: { content: "SYNC_HISTORY" } }) + "\n")
      return new Response("ok")
    }
    if (url.pathname === "/fixture/rename") {
      appendFileSync(file, JSON.stringify({ type: "custom-title", sessionId: id, customTitle: "SYNC_RENAMED" }) + "\n")
      return new Response("ok")
    }
    if (url.pathname === "/fixture/unavailable") {
      unavailable = true
      appendFileSync(otherFile, JSON.stringify({ type: "custom-title", sessionId: otherId, customTitle: "SYNC_OTHER_UPDATED" }) + "\n")
      return new Response("ok")
    }
    if (url.pathname === "/fixture/delete") { unavailable = false; rmSync(file); return new Response("ok") }
    if (url.pathname.startsWith("/api/") || url.pathname === "/ws") return new Response("Not used by fixture", { status: 404 })
    const path = resolve(gui, "dist", url.pathname === "/" ? "index.html" : `.${url.pathname}`)
    return path.startsWith(join(gui, "dist") + "/") ? new Response(Bun.file(path)) : new Response("Not found", { status: 404 })
  },
  websocket: {
    open(ws) {
      const resume = (ws.data as { resume?: string }).resume
      if (!resume) return
      void loadHistory(resume === otherId ? otherCwd : cwd, resume).then((items) => {
        if (items) ws.send(JSON.stringify({ kind: "history", ...historyPage(items) }))
      })
    },
    message(ws, raw) {
      let message: any
      try { message = JSON.parse(String(raw)) } catch { return }
      if (message.type !== "control_request") return
      const subtype = message.request?.subtype
      const response =
        subtype === "initialize"
          ? { models: [], commands: [], account: undefined }
          : subtype === "get_settings"
            ? { applied: { model: "fixture", effort: null }, effective: { permissions: { defaultMode: "default" } } }
            : {}
      ws.send(JSON.stringify({
        kind: "agent",
        message: { type: "control_response", response: { subtype: "success", request_id: message.request_id, response } },
      }))
    },
  },
})
try {
  const result = join(temporary, "result.json")
  const preload = join(temporary, "preload.cjs")
  writeFileSync(preload, `
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('noaDesktop',{app:{onNewPersonalChat:callback=>{const listener=()=>callback();ipcRenderer.on('noa:new-personal-chat',listener);return()=>ipcRenderer.removeListener('noa:new-personal-chat',listener)}}});
`)
  writeFileSync(join(temporary, "main.cjs"), `
const {app,BrowserWindow,nativeTheme}=require('electron'),assert=require('node:assert/strict'),fs=require('fs');
nativeTheme.themeSource='light';
app.setPath('userData',${JSON.stringify(join(temporary, "profile"))});
app.whenReady().then(async()=>{
 const win=new BrowserWindow({width:1280,height:820,show:true,webPreferences:{sandbox:true,backgroundThrottling:false,preload:${JSON.stringify(preload)}}});
 try {
  await win.loadURL(${JSON.stringify(server.url.href)});
  await win.webContents.executeJavaScript("localStorage.setItem('noa-agent.appearance',JSON.stringify({...JSON.parse(localStorage.getItem('noa-agent.appearance')||'{}'),fontSmoothing:false,codeFontSize:15}))");
  await win.loadURL(${JSON.stringify(server.url.href)});
  const checks=await win.webContents.executeJavaScript(\`(async()=>{
   const pause=ms=>new Promise(r=>setTimeout(r,ms));
   const text=()=>document.body.innerText;
   const taskRow=title=>[...document.querySelectorAll('.noa-sidebar-tree-row')].find(row=>row.querySelector('.noa-marquee-content')?.textContent===title);
   const wait=async (check,label='Sidebar did not synchronize')=>{for(let i=0;i<80;i++){if(check())return;await pause(100)}throw new Error(label+': '+text())};
   await wait(()=>text().includes('Sync fixture'));
   await wait(()=>text().includes('SYNC_OTHER_SAVED'));
   if(!(await (await fetch('/fixture/progress')).json()).slowProjectPending)throw new Error('A slow project delayed the ready project list');
   await fetch('/fixture/rename-other');
   await wait(()=>text().includes('SYNC_OTHER_WHILE_SLOW'));
   if(!(await (await fetch('/fixture/progress')).json()).slowProjectPending)throw new Error('A slow project blocked later refreshes of the ready project');
   await fetch('/fixture/release-slow');
   await fetch('/fixture/start-unsaved');
   await wait(()=>taskRow('SYNC_UNSAVED_RUN')?.querySelector('[aria-label="Running"]'));
   taskRow('SYNC_UNSAVED_RUN').click();
   const currentId=()=>JSON.parse(localStorage.getItem('noa-agent.current')||'null')?.resume;
   const unsavedId=${JSON.stringify(temporaryRun)};
   await wait(()=>currentId()===unsavedId);
   const unsavedDraft='noa-agent.draft:'+${JSON.stringify(cwd)}+':'+unsavedId;
   const composer=()=>document.querySelector('textarea[aria-label="Task instruction"]');
   await wait(()=>composer()&&!composer().disabled);
   composer().focus();
   if(!document.execCommand('insertText',false,'unsaved run draft'))throw new Error('Could not type a draft in the composer');
   await wait(()=>localStorage.getItem(unsavedDraft)==='unsaved run draft');
   await fetch('/fixture/create');
   await fetch('/fixture/release-history');
   await wait(()=>taskRow('SYNC_CREATED'));
   if(currentId()!==unsavedId||localStorage.getItem(unsavedDraft)!=='unsaved run draft')throw new Error('History without a running task closed it or cleared its draft');
   await fetch('/fixture/stop-unsaved');
   await wait(()=>!taskRow('SYNC_UNSAVED_RUN'));
   if(currentId()!==unsavedId||localStorage.getItem(unsavedDraft)!=='unsaved run draft')throw new Error('Finishing a run before its history appears closed it or cleared its draft');
   taskRow('SYNC_CREATED').click();
   await wait(()=>text().includes('SYNC_ORIGINAL'));
   await fetch('/fixture/append');
   await wait(()=>text().includes('SYNC_HISTORY'));
   await fetch('/fixture/rename');
   window.dispatchEvent(new Event('focus'));
   await wait(()=>text().includes('SYNC_RENAMED')&&!text().includes('SYNC_CREATED'));
   await fetch('/fixture/unavailable');
   await wait(()=>text().includes('SYNC_OTHER_UPDATED'));
   if(!text().includes('SYNC_RENAMED'))throw new Error('Transient failure cleared the sidebar');
   await wait(()=>taskRow('SYNC_RENAMED')?.querySelector('[aria-label="Running"]'));
   const draftKey='noa-agent.draft:'+${JSON.stringify(cwd)}+':'+${JSON.stringify(id)};
   const bookmarkKey='noa-agent.bookmarks.v2.'+${JSON.stringify(id)};
   localStorage.setItem(draftKey,'stale draft');
   localStorage.setItem(bookmarkKey,'["message"]');
   await fetch('/fixture/delete');
   await wait(()=>!text().includes('SYNC_RENAMED'));
   await wait(()=>!localStorage.getItem(draftKey)&&!localStorage.getItem(bookmarkKey));
   const current=JSON.parse(localStorage.getItem('noa-agent.current')||'null');
   if(current?.resume===${JSON.stringify(id)})throw new Error('Deleted session remained current');
   const deleteTask=async (title,beforeComplete)=>{
    taskRow(title).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:100,clientY:200}));
    await wait(()=>document.querySelector('[role="menu"]'));
    [...document.querySelectorAll('[role="menuitem"]')].find(button=>(button.querySelector('.noa-popup-menu-label')?.textContent??button.innerText).trim()==='Delete').click();
    await wait(()=>document.querySelector('[role="dialog"]'));
    [...document.querySelectorAll('[role="dialog"] button')].find(button=>button.innerText==='Delete').click();
    await beforeComplete?.();
    await wait(()=>!taskRow(title));
   };
   const navigate=async direction=>{
    const button=document.querySelector('[aria-label="'+direction+'"]');
    if(!button.disabled){button.click();await pause(200)}
    const selected=JSON.parse(localStorage.getItem('noa-agent.current')||'null');
    if(selected?.resume===${JSON.stringify(id)})throw new Error('Navigation reopened a deleted task');
   };
   await fetch('/fixture/create');
   window.dispatchEvent(new Event('focus'));
   await wait(()=>text().includes('SYNC_CREATED'));
   taskRow('SYNC_CREATED').click();
   await wait(()=>text().includes('SYNC_ORIGINAL'));
   await deleteTask('SYNC_CREATED');
   await navigate('Back');
   await navigate('Forward');
   taskRow('SYNC_OTHER_UPDATED').click();
   await wait(()=>JSON.parse(localStorage.getItem('noa-agent.current')||'null')?.resume===${JSON.stringify(otherId)});
   await fetch('/fixture/create');
   window.dispatchEvent(new Event('focus'));
   await wait(()=>text().includes('SYNC_CREATED'));
   taskRow('SYNC_CREATED').click();
   await wait(()=>JSON.parse(localStorage.getItem('noa-agent.current')||'null')?.resume===${JSON.stringify(id)});
   taskRow('SYNC_OTHER_UPDATED').click();
   await wait(()=>JSON.parse(localStorage.getItem('noa-agent.current')||'null')?.resume===${JSON.stringify(otherId)});
   await deleteTask('SYNC_CREATED');
   await navigate('Back');
   await navigate('Forward');
   await fetch('/fixture/create');
   window.dispatchEvent(new Event('focus'));
   await wait(()=>taskRow('SYNC_CREATED'));
   taskRow('SYNC_CREATED').click();
   await wait(()=>JSON.parse(localStorage.getItem('noa-agent.current')||'null')?.resume===${JSON.stringify(id)});
   localStorage.setItem(draftKey,'retained draft');
   localStorage.setItem(draftKey+':references','["retained reference"]');
   localStorage.setItem(bookmarkKey,'["retained bookmark"]');
   const imageDraft=write=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('noa-agent-drafts',1);
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
     const db=open.result,tx=db.transaction('images',write?'readwrite':'readonly'),store=tx.objectStore('images');
     const request=write?store.put([{name:'retained.png'}],draftKey):store.get(draftKey);
     tx.oncomplete=()=>{db.close();resolve(request.result)};
     tx.onerror=()=>reject(tx.error);
    };
   });
   await imageDraft(true);
   if(!(await imageDraft(false))?.length)throw new Error('Image draft fixture was not saved');
   const originalFetch=window.fetch.bind(window);
   let releaseDelete;
   window.fetch=(...args)=>args[1]?.method==='DELETE'?new Promise(resolve=>{releaseDelete=()=>resolve(originalFetch(...args))}):originalFetch(...args);
   await deleteTask('SYNC_CREATED',async()=>{
    await wait(()=>releaseDelete);
    taskRow('SYNC_OTHER_UPDATED').click();
    await wait(()=>JSON.parse(localStorage.getItem('noa-agent.current')||'null')?.resume===${JSON.stringify(otherId)});
    releaseDelete();
   });
   window.fetch=originalFetch;
   await pause(200);
   const retained={draft:!!localStorage.getItem(draftKey),references:!!localStorage.getItem(draftKey+':references'),bookmarks:!!localStorage.getItem(bookmarkKey),images:!!(await imageDraft(false))?.length};
   const switchedAway=JSON.parse(localStorage.getItem('noa-agent.current')||'null')?.resume!==${JSON.stringify(otherId)};
   if(Object.values(retained).some(Boolean)||switchedAway)throw new Error('Deletion cleanup/race: '+JSON.stringify({retained,switchedAway}));
   const selection=()=>JSON.parse(localStorage.getItem('noa-agent.current')||'null');
   const mode=label=>document.querySelector('[aria-label="'+label+' Agent"]');
   const pressed=label=>mode(label)?.getAttribute('aria-pressed')==='true';
   mode('Personal').click();
   const freshPersonal=()=>pressed('Personal')&&selection()?.cwd===${JSON.stringify(personalCwd)}&&!selection().resume;
   await wait(()=>freshPersonal()&&taskRow('Latest Personal chat')&&document.querySelector('[data-personal-unread-badge]')&&!document.querySelector('[data-personal-briefings-page]'),'Personal opens a fresh chat with an unread briefing badge');
   document.querySelector('[aria-label="Back"]').click();
   await wait(()=>pressed('Coding')&&selection()?.resume===${JSON.stringify(otherId)},'Back restores Coding mode and session');
   document.querySelector('[aria-label="Forward"]').click();
   await wait(freshPersonal,'Forward restores the fresh Personal chat');
   taskRow('Latest Personal chat').click();
   await wait(()=>selection()?.resume===${JSON.stringify(personalChat)},'Selecting an existing Personal chat opens it');
   const personalRuntime=selection().runtimeId;
   window.verifyFreshPersonalChat=async()=>{
    await wait(()=>selection()?.cwd===${JSON.stringify(personalCwd)}&&!selection().resume&&selection().runtimeId!==personalRuntime,'Tray opens a new Personal chat');
    document.querySelector('[aria-label="Back"]').click();
    await wait(()=>pressed('Personal')&&selection()?.resume===${JSON.stringify(personalChat)},'Back from the new chat restores the earlier Personal chat');
    document.querySelector('[aria-label="Back"]').click();
    await wait(freshPersonal,'Back restores the initial fresh chat');
    document.querySelector('[aria-label="Back"]').click();
    await wait(()=>pressed('Coding')&&selection()?.resume===${JSON.stringify(otherId)},'Back from the Personal chat restores Coding');
   };
   window.readSidebarColors=()=>{
    const sidebar=document.querySelector('.noa-sidebar-surface');
    const action=[...sidebar.querySelectorAll('button')].find(button=>button.innerText.trim()==='New task');
    const heading=sidebar.querySelector('.noa-sidebar-toolbar-mask button');
    const project=sidebar.querySelector('[data-sidebar-project-row]');
    const recents=sidebar.querySelector('[aria-label="Recents"] [data-sidebar-section-label]');
    const selected=sidebar.querySelector('[data-session-id][aria-current="page"]');
    const iconInk=document.querySelector('[aria-label="Right panel"]');
    return {
     surface:getComputedStyle(sidebar).backgroundColor,
     action:getComputedStyle(action).color,
     actionIcon:getComputedStyle(action.querySelector('svg')).color,
     glyphSource:getComputedStyle(action).getPropertyValue('--sidebar-glyph-ink').trim().toLowerCase(),
     navRowHeight:action.getBoundingClientRect().height,
     navIconWidth:action.querySelector('svg').getBoundingClientRect().width,
     fontSize:getComputedStyle(action).fontSize,
     fontWeight:getComputedStyle(action).fontWeight,
     lineHeight:getComputedStyle(action).lineHeight,
     project:getComputedStyle(project).color,
     projectIcon:getComputedStyle(project.querySelector('svg')).color,
     heading:getComputedStyle(heading).color,
     secondarySource:getComputedStyle(heading).getPropertyValue('--sidebar-secondary-ink').trim().toLowerCase(),
     recents:getComputedStyle(recents).color,
     selected:getComputedStyle(selected).color,
     selectedBackground:getComputedStyle(selected).backgroundColor,
     hover:getComputedStyle(selected).getPropertyValue('--fill-hover').trim(),
     mainInk:getComputedStyle(document.body).color,
     iconInk:getComputedStyle(iconInk).color,
    };
   };
   window.verifyFontSmoothing=async()=>{
    [...document.querySelectorAll('.noa-sidebar-surface button')].find(button=>button.innerText.startsWith('Settings')).click();
    await wait(()=>document.querySelector('[role="dialog"]'));
    [...document.querySelectorAll('[role="dialog"] nav button')].find(button=>button.innerText==='Appearance').click();
    await wait(()=>document.querySelector('[role="dialog"] [data-settings-label="UI font size"]'));
    if(document.querySelector('[role="dialog"] [data-settings-label="Font smoothing"]'))throw new Error('Retired Font smoothing toggle is still visible');
    const appearance=JSON.parse(localStorage.getItem('noa-agent.appearance'));
    if('fontSmoothing' in appearance||appearance.codeFontSize!==15)throw new Error('Retiring Font smoothing should remove just that preference');
    const elements=[...document.querySelectorAll('body,body *')];
    const mismatches=elements.filter(element=>getComputedStyle(element).webkitFontSmoothing!=='antialiased');
    if(elements.length<100||mismatches.length)throw new Error('Font smoothing did not apply globally: '+mismatches.map(element=>element.tagName+'.'+element.className).join(','));
    document.querySelector('[aria-label="Back to app"]').click();
    return true;
   };
   return {created:true,renamed:true,historyReloaded:true,temporaryFailureRetainedList:true,otherProjectUpdated:true,runStatusUpdated:true,deleted:true,browserStateCleared:true,deletionNavigation:true};
  })().catch(error=>{throw new Error(error.stack)})\`);
  const freshChat=win.webContents.executeJavaScript('window.verifyFreshPersonalChat()');
  win.webContents.send('noa:new-personal-chat');
  await freshChat;
  checks.personalHistory=true;
  checks.trayNewChat=true;
  if(${sessionsOnly}){fs.writeFileSync(${JSON.stringify(result)},JSON.stringify(checks));app.quit();return}
  const light=await win.webContents.executeJavaScript('window.readSidebarColors()');
  assert.deepEqual(light,{
    surface:'rgb(245, 245, 243)',
    action:'rgba(45, 45, 43, 0.9)',
    actionIcon:'rgba(0, 0, 0, 0.9)',
    glyphSource:'#000000e6',
    navRowHeight:30,
    navIconWidth:20,
    fontSize:'14px',
    fontWeight:'400',
    lineHeight:'21px',
    project:'rgba(45, 45, 43, 0.9)',
    projectIcon:'rgba(0, 0, 0, 0.9)',
    heading:'rgba(0, 0, 0, 0.6)',
    secondarySource:'#0009',
    recents:'rgba(0, 0, 0, 0.6)',
    selected:'rgba(45, 45, 43, 0.9)',
    selectedBackground:'rgba(45, 45, 43, 0.1)',
    hover:'rgba(45,45,43,0.05)',
    mainInk:'rgb(45, 45, 43)',
    iconInk:'rgba(45, 45, 43, 0.796)',
  });
  fs.writeFileSync('/private/tmp/noa-session-sync-light.png',(await win.webContents.capturePage({x:0,y:0,width:340,height:820})).toPNG());
  nativeTheme.themeSource='dark';
  await win.webContents.executeJavaScript(\`new Promise((resolve,reject)=>{let tries=0;const check=()=>{if(document.documentElement.dataset.theme==='dark')resolve();else if(++tries>50)reject(new Error('Dark theme did not apply'));else setTimeout(check,50)};check()})\`);
  await new Promise(resolve=>setTimeout(resolve,250));
  const dark=await win.webContents.executeJavaScript('window.readSidebarColors()');
  assert.deepEqual(dark,{
    surface:'rgb(39, 39, 37)',
    action:'rgba(249, 249, 247, 0.93)',
    actionIcon:'rgba(255, 255, 255, 0.93)',
    glyphSource:'#ffffffed',
    navRowHeight:30,
    navIconWidth:20,
    fontSize:'14px',
    fontWeight:'400',
    lineHeight:'21px',
    project:'rgba(249, 249, 247, 0.93)',
    projectIcon:'rgba(255, 255, 255, 0.93)',
    heading:'rgba(255, 255, 255, 0.57)',
    secondarySource:'#ffffff91',
    recents:'rgba(255, 255, 255, 0.57)',
    selected:'rgba(249, 249, 247, 0.93)',
    selectedBackground:'rgba(249, 249, 247, 0.15)',
    hover:'rgba(249,249,247,0.075)',
    mainInk:'rgb(249, 249, 247)',
    iconInk:'rgba(249, 249, 247, 0.81)',
  });
  fs.writeFileSync('/private/tmp/noa-session-sync-dark.png',(await win.webContents.capturePage({x:0,y:0,width:340,height:820})).toPNG());
  checks.sidebarColors={light,dark};
  checks.fontSmoothing=await win.webContents.executeJavaScript('window.verifyFontSmoothing()');
  fs.writeFileSync(${JSON.stringify(result)},JSON.stringify(checks));app.quit();
 } catch(error){console.error(error);fs.writeFileSync(${JSON.stringify(result)},JSON.stringify({error:String(error)}));app.exit(1)}
});`)
  const child = Bun.spawn([electron, join(temporary, "main.cjs")], { stdout: "ignore", stderr: "inherit" })
  const timer = setTimeout(() => child.kill(), 45000)
  const exit = await child.exited
  clearTimeout(timer)
  assert.equal(exit, 0, "Electron fixture failed")
  const checks = JSON.parse(readFileSync(result, "utf8"))
  assert.ok(requests >= 4, `Only ${requests} session reads ran`)
  if (sessionsOnly) {
    assert.equal(checks.deletionNavigation, true)
    console.log("PASS Electron session sync and deletion navigation for current and previously visited tasks")
  } else {
  assert.equal(checks.fontSmoothing, true)
  delete checks.fontSmoothing
  assert.deepEqual(checks, {
    created: true, renamed: true, historyReloaded: true, temporaryFailureRetainedList: true, otherProjectUpdated: true, runStatusUpdated: true, deleted: true, browserStateCleared: true, deletionNavigation: true, personalHistory: true, trayNewChat: true,
    sidebarColors: {
      light: { surface: 'rgb(245, 245, 243)', action: 'rgba(45, 45, 43, 0.9)', actionIcon: 'rgba(0, 0, 0, 0.9)', glyphSource: '#000000e6', navRowHeight: 30, navIconWidth: 20, fontSize: '14px', fontWeight: '400', lineHeight: '21px', project: 'rgba(45, 45, 43, 0.9)', projectIcon: 'rgba(0, 0, 0, 0.9)', heading: 'rgba(0, 0, 0, 0.6)', secondarySource: '#0009', recents: 'rgba(0, 0, 0, 0.6)', selected: 'rgba(45, 45, 43, 0.9)', selectedBackground: 'rgba(45, 45, 43, 0.1)', hover: 'rgba(45,45,43,0.05)', mainInk: 'rgb(45, 45, 43)', iconInk: 'rgba(45, 45, 43, 0.796)' },
      dark: { surface: 'rgb(39, 39, 37)', action: 'rgba(249, 249, 247, 0.93)', actionIcon: 'rgba(255, 255, 255, 0.93)', glyphSource: '#ffffffed', navRowHeight: 30, navIconWidth: 20, fontSize: '14px', fontWeight: '400', lineHeight: '21px', project: 'rgba(249, 249, 247, 0.93)', projectIcon: 'rgba(255, 255, 255, 0.93)', heading: 'rgba(255, 255, 255, 0.57)', secondarySource: '#ffffff91', recents: 'rgba(255, 255, 255, 0.57)', selected: 'rgba(249, 249, 247, 0.93)', selectedBackground: 'rgba(249, 249, 247, 0.15)', hover: 'rgba(249,249,247,0.075)', mainInk: 'rgb(249, 249, 247)', iconInk: 'rgba(249, 249, 247, 0.81)' },
    },
  })
  console.log(`PASS Electron session sync with live history reload, missing/failed projects, run status, browser-state cleanup, Codex colors, and global font smoothing (${requests} reads)`)
  }
} finally {
  slowProject.resolve()
  heldHistory.resolve()
  server.stop(true)
  if (originalConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfig
  rmSync(temporary, { recursive: true, force: true })
}
