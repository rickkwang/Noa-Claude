import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import electron from "electron"
import { viteGlob } from "./viteGlob"

const gui = resolve(import.meta.dir, "..")
const output = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "noa-subagents-")))
const captureOnly = process.argv.includes("--capture-only")
const temporary = mkdtempSync(join(tmpdir(), "noa-subagent-renderer-"))
mkdirSync(output, { recursive: true })
const source = (name: string) => JSON.stringify(join(gui, name))
writeFileSync(join(temporary, "renderer.ts"), `
import {createElement as h,useState} from ${source("node_modules/react/index.js")};
import {createRoot} from ${source("node_modules/react-dom/client.js")};
import {MessageList} from ${source("src/components/MessageList.tsx")};
import {RightPanel} from ${source("src/components/RightPanel.tsx")};
import {OverviewPanel} from ${source("src/components/OverviewPanel.tsx")};
import {SubagentAvatar} from ${source("src/components/SubagentAvatar.tsx")};
import ThemeInjector from ${source("src/theme/ThemeInjector.tsx")};
import {defaultSettings} from ${source("src/theme/settings.ts")};
import {initialState,reducer} from ${source("src/agent/reducer.ts")};
import {trackScrollActivity} from ${source("src/scrollActivity.ts")};
trackScrollActivity();
const root=createRoot(document.getElementById('root')),pause=(ms=150)=>new Promise(r=>setTimeout(r,ms));
const descriptions=['Review frontend/GUI commits','Review frontend/GUI commits','Review backend/runtime commits'];
let stopped,opened;
const tools=descriptions.map((description,i)=>({kind:'tool',id:'call-'+i,name:'Agent',input:{description,prompt:'Inspect changes and report concrete findings for '+description},partialJson:'',status:'done',output:'Agent launched'}));
const tasks=descriptions.map((description,i)=>({id:'agent-'+i,toolUseId:'call-'+i,description,status:'running',turns:[{role:'assistant',id:'reply-'+i,streaming:false,blocks:[{kind:'text',text:'Report from agent '+i,done:true}]}]}));
const timelineMessages=[
 {type:'assistant',parent_tool_use_id:null,message:{content:[{type:'tool_use',id:'timeline-call',name:'Agent',input:{description:'Timeline agent',prompt:'Review renderer'}}]}},
 {type:'user',parent_tool_use_id:null,message:{content:[{type:'tool_result',tool_use_id:'timeline-call',content:'Launched'}]}},
 {type:'system',subtype:'task_started',uuid:'timeline-start',task_id:'timeline-agent',tool_use_id:'timeline-call',task_type:'local_agent',description:'Timeline agent'},
 {type:'assistant',parent_tool_use_id:null,message:{content:[{type:'text',text:'Before completion: parent continues working.'}]}},
 {type:'system',subtype:'task_notification',uuid:'timeline-finish',task_id:'timeline-agent',status:'completed',summary:'Review finished'},
 {type:'assistant',parent_tool_use_id:null,message:{content:[{type:'text',text:'After completion: parent summarizes the result.'}]}},
];
let timelineState=reducer(initialState,{type:'user-sent',id:'timeline-user',text:'Review'});for(const message of timelineMessages)timelineState=reducer(timelineState,{type:'agent',message});
window.fetch=async input=>Response.json(String(input).includes('/api/changes')?{isGit:true,files:[],branch:'master',additions:0,deletions:0}:{entries:[]});
function Scene({phase,theme='dark'}){
 const [tab,setTab]=useState('files'),[focusTask,setFocusTask]=useState(),[selected,setSelected]=useState();
 let activeTasks=['creating','orphan','failed'].includes(phase)?[]:tasks.map((t,i)=>({...t,status:phase==='done'||phase==='mixed'&&i<2?'completed':t.status}));if(phase==='background')activeTasks.push({id:'shell',description:'Background shell',taskType:'local_bash',status:'running',turns:[]});
 if(phase==='detail')activeTasks[0]={...activeTasks[0],status:'completed',summary:descriptions[0],usage:{tool_uses:66,duration_ms:242000,total_tokens:115658},turns:[{role:'assistant',id:'completed-detail',streaming:false,blocks:[...Array.from({length:8},(_,i)=>[{kind:'thinking',text:'Inspect renderer step '+i,done:true},{kind:'tool',id:'detail-tool-'+i,name:'Bash',input:{command:'git diff --stat',description:'Inspect renderer changes'},partialJson:'',status:'done',output:'Files reviewed'}]).flat(),{kind:'text',text:'## Review result\\n\\nDetail result report. All renderer checks are complete.',done:true}]}]};
 if(phase==='live-child'){activeTasks[0]={...activeTasks[0],status:'completed',turns:[{role:'assistant',id:'parent-finished',streaming:false,blocks:[{...tools[0],id:'nested-live-call'}]}]};activeTasks.push({id:'nested-live-agent',toolUseId:'nested-live-call',description:'Running child',status:'running',turns:[]})}
 if(phase==='long-result')activeTasks[0]={...activeTasks[0],status:'completed',turns:[{role:'assistant',id:'long-result',streaming:false,blocks:[{kind:'text',text:Array.from({length:120},(_,i)=>'Result line '+(i+1)).join('\\n\\n'),done:true}]}]};
 if(phase==='scroll')activeTasks[0]={...activeTasks[0],turns:[{role:'assistant',id:'long-reply',streaming:false,blocks:[{kind:'text',text:Array.from({length:120},(_,i)=>'Transcript line '+(i+1)).join('\\n\\n'),done:true}]}]};
 const blocks=phase==='creating'?[{...tools[0],status:'running',output:undefined}]:phase==='orphan'?[{...tools[0],output:'ORPHAN_RESULT'}]:phase==='failed'?[{...tools[0],status:'error',output:'CREATION_FAILED'}]:tools.map(block=>({...block}));if(phase==='many'){for(let i=3;i<5;i++){activeTasks.push({...tasks[0],id:'agent-'+i,toolUseId:'call-'+i,description:'Extra agent '+i});blocks.push({...tools[0],id:'call-'+i})}}
 let turns=[{role:'assistant',id:'review',streaming:true,blocks:[{kind:'text',done:true,text:'将最近 6 次提交（\\\`0ee28755..ff6a3b26\\\`）拆成后端/运行时与前端两条线并行审查。'},...blocks]}];
 if(phase==='timeline'){activeTasks=timelineState.tasks;turns=timelineState.turns}
 const open=id=>{opened=id;setSelected(id);setFocusTask({id,key:Date.now()});setTab('subagents')};
 return h('div',{style:{display:'flex',height:'100vh',background:'var(--bg-primary)',color:'var(--text-primary)'}},h(ThemeInjector,{settings:{...defaultSettings,appearance:{...defaultSettings.appearance,theme}}}),h('main',{style:{display:'flex',flex:1,minWidth:0,padding:'32px 28px'}},h(MessageList,{turns,busy:true,readingWidth:880,sessionId:'subagents-fixture',cwd:'/fixture',tasks:activeTasks,onOpenTask:open,onStopTask:id=>{stopped=id}})),h('aside',{style:{width:360,borderLeft:'1px solid var(--border-default)',display:'flex',flexDirection:'column'}},h(RightPanel,{state:{...initialState,connection:'ready',tasks:activeTasks,busy:phase!=='done'},cwd:'/fixture',tabs:['subagents'],onTabs(){},tab,onTab:setTab,onReference(){},onStopTask:id=>{stopped=id},workspaceRefreshKey:0,focusTask,sessions:[],sideChat:{host:{cwd:'/fixture',runtimeId:'fixture'},settings:defaultSettings,projects:[],onAddToPrompt(){}}})))
}
window.renderScenario=async(phase='running',theme='dark')=>{root.render(h(Scene,{key:phase+theme,phase,theme}));await pause(250);await document.fonts.ready};
window.showScrollCheck=async(phase='scroll')=>{await window.renderScenario(phase);document.querySelector('[data-subagent-id="agent-0"]')?.click();await pause();const scroller=document.querySelector('[data-subagent-detail] .noa-activity-scroll')??document.querySelector('[data-subagent-detail] > div:last-child');scroller.dispatchEvent(new WheelEvent('wheel',{bubbles:true}));scroller.scrollTop=160;scroller.dispatchEvent(new Event('scroll'));await pause();const probe=document.createElement('div');probe.style.backgroundColor='var(--border-strong)';document.body.append(probe);const expected=getComputedStyle(probe).backgroundColor;probe.remove();return scroller.scrollHeight>scroller.clientHeight&&scroller.hasAttribute('data-scrolling')&&getComputedStyle(scroller,'::-webkit-scrollbar-thumb').backgroundColor===expected};
window.showDetailCheck=async()=>{await window.renderScenario('detail');document.querySelector('[data-subagent-id="agent-0"]')?.click();await pause(250)};
// The Overview's Tasks card: subagents (with avatars) before background processes, capped with a "Show more" row.
window.overviewChecks=async()=>{
 const checks={};let overviewOpened,overviewStopped;
 const render=(taskList)=>{root.render(h('div',{style:{width:300,padding:16}},h(OverviewPanel,{state:{...initialState,connection:'ready',tasks:taskList,logs:['bridge ready']},cwd:'/fixture',open:true,workspaceRefreshKey:0,endInset:8,bottomInset:0,docked:true,onClose(){},onRefreshContext(){},onRefreshMcp(){},onReference(){},onOpenChanges(){},onOpenTask:id=>{overviewOpened=id},onStopTask:id=>{overviewStopped=id}})));return pause(250)};
 const shell={id:'shell',toolUseId:'shell-call',description:'Background shell',taskType:'local_bash',status:'running',turns:[]};
 const finished=[3,4,5].map(i=>({...tasks[0],id:'agent-'+i,description:'Finished agent '+i,status:'completed'}));
 await render([shell,...tasks,...finished]);
 const card=document.querySelector('[data-rail-card="tasks"]'),rows=[...document.querySelectorAll('[data-overview-task]')];
 checks.overviewTasksCard=!!card&&card.textContent.includes('Tasks');
 checks.overviewSubagentsFirst=rows.length===5&&rows.slice(0,5).every(row=>row.querySelector('[data-subagent-avatar]'))&&!rows.some(row=>row.dataset.overviewTask==='shell');
 const more=[...card.querySelectorAll('button')].find(b=>b.textContent==='Show 2 more');more?.click();await pause();
 const all=[...document.querySelectorAll('[data-overview-task]')];checks.overviewShowMore=!!more&&all.length===7&&all.at(-1)?.dataset.overviewTask==='shell';
 all[0]?.querySelector('button')?.click();checks.overviewOpensSubagent=overviewOpened==='agent-0';
 [...all.at(-1).querySelectorAll('button')].find(b=>b.textContent==='Stop')?.click();checks.overviewStopsProcess=overviewStopped==='shell';
 card.querySelector('[aria-expanded]')?.click();await pause();checks.overviewCollapsedSummary=card.textContent.includes('4 working · 3 done');
 checks.diagnosticsHidden=!document.querySelector('[data-rail-card="diagnostics"]');
 await render([]);checks.overviewNoTasksCard=!document.querySelector('[data-rail-card="tasks"]');
 return checks;
};
window.runChecks=async()=>{
 await window.renderScenario('creating');const creating=!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Creating an agent');
 await window.renderScenario();const group=document.querySelector('[data-subagent-group]'),header=group?.querySelector('button');const checks={creating,grouped:header?.textContent.trim()==='Created 3 agents',collapsed:header?.getAttribute('aria-expanded')==='false',distinctAgents:document.querySelectorAll('[data-subagent-id]').length===3};
 checks.singleAvatars=document.querySelectorAll('[data-subagent-activity-row] img').length===3&&[...document.querySelectorAll('[data-subagent-avatar]')].every(img=>img.naturalWidth>0);
 const avatar=document.querySelector('[data-subagent-avatar]'),darkSrc=avatar?.src;document.documentElement.removeAttribute('data-theme');await pause();checks.avatarTheme=!!avatar&&avatar.src!==darkSrc;document.documentElement.dataset.theme='dark';await pause();
 checks.activityMerged=document.querySelectorAll('[data-subagent-activity-row]').length===1&&document.querySelector('[data-subagent-activity-row]')?.textContent.includes(' and Review backend/runtime commits started working');header?.click();await pause();checks.instructions=!!document.querySelector('[data-agent-instructions]')?.textContent.includes('Inspect changes');
 document.querySelector('[data-subagent-id="agent-1"]')?.click();await pause();checks.targeted=opened==='agent-1'&&!!document.querySelector('[aria-label="Back to subagents"]')&&document.querySelector('[data-subagent-detail]')?.textContent.includes('Report from agent 1');
 [...document.querySelectorAll('[data-subagent-detail] button')].find(b=>b.textContent==='Stop task')?.click();checks.stop=stopped==='agent-1';
 document.querySelector('[aria-label="Back to subagents"]')?.click();await pause();checks.groupedPanel=document.body.textContent.includes('Active · 3');
 await window.renderScenario('done','light');[...document.querySelectorAll('[role="tab"]')].find(b=>b.textContent==='Subagents')?.click();await pause();checks.donePanel=document.body.textContent.includes('Active · 0')&&document.body.textContent.includes('No active subagents')&&document.body.textContent.includes('Done · 3');checks.doneCannotStop=![...document.querySelectorAll('button')].some(b=>b.textContent==='Stop task');
 await window.renderScenario('mixed');checks.completionMerged=document.querySelectorAll('[data-subagent-activity-row]').length===2&&[...document.querySelectorAll('[data-subagent-activity-row]')].some(row=>row.textContent==='Review frontend/GUI commits and Review frontend/GUI commits finished');await window.renderScenario('background');[...document.querySelectorAll('[role="tab"]')].find(b=>b.textContent==='Subagents')?.click();await pause();checks.backgroundExcluded=document.querySelector('#panel-subagents')?.textContent.includes('Active · 3')&&!document.querySelector('#panel-subagents')?.textContent.includes('Background shell');await window.renderScenario('many');checks.overflow=document.querySelectorAll('[data-subagent-activity-row] img').length===4&&!![...document.querySelectorAll('button')].find(b=>b.textContent==='3 more');[...document.querySelectorAll('button')].find(b=>b.textContent==='3 more')?.click();await pause();checks.overflowOpensList=document.querySelector('#panel-subagents')?.textContent.includes('Active · 5')&&!document.querySelector('[data-subagent-detail]');[...document.querySelectorAll('#panel-subagents button')].find(b=>b.textContent==='Review frontend/GUI commits')?.click();await pause();checks.listDetailOpened=!!document.querySelector('[data-subagent-detail]');[...document.querySelectorAll('button')].find(b=>b.textContent==='3 more')?.click();await pause();checks.moreReturnsToList=!document.querySelector('[data-subagent-detail]')&&document.querySelector('#panel-subagents')?.textContent.includes('Active · 5');await window.renderScenario('orphan');document.querySelector('[data-subagent-group] button')?.click();await pause();checks.orphanResult=document.body.textContent.includes('ORPHAN_RESULT');
 await window.renderScenario('failed');checks.creationFailure=!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Failed to create an agent');document.querySelector('[data-subagent-group] button')?.click();await pause();checks.failureResult=document.body.textContent.includes('CREATION_FAILED');
 await window.renderScenario('timeline');const main=document.querySelector('main'),rows=main.querySelectorAll('[data-subagent-activity-row]');const content=main.textContent;checks.realTimeline=rows.length===2&&content.indexOf('Before completion')<content.indexOf('Timeline agent finished')&&content.indexOf('Timeline agent finished')<content.indexOf('After completion');
 const duplicate=reducer(timelineState,{type:'agent',message:timelineMessages[4]});checks.timelineNoDuplicate=duplicate.turns.flatMap(turn=>turn.role==='assistant'?turn.blocks:[]).filter(block=>block.kind==='subagent').length===2;
 const replay=reducer(initialState,{type:'history',items:timelineMessages.map(message=>({kind:'agent',message}))});checks.timelineReplay=replay.turns.flatMap(turn=>turn.role==='assistant'?turn.blocks:[]).filter(block=>block.kind==='subagent').map(block=>block.id).join(',')==='subagent:timeline-start,subagent:timeline-finish';
 const restarted=reducer(timelineState,{type:'agent',message:{...timelineMessages[2],uuid:'timeline-resumed'}});checks.timelineRestart=restarted.tasks.find(task=>task.id==='timeline-agent')?.status==='running';
 await window.showDetailCheck();const detail=document.querySelector('[data-subagent-detail]');const process=detail?.querySelector('[data-task-process] > button');checks.completedProcessCollapsed=process?.getAttribute('aria-expanded')==='false'&&!detail.querySelector('[data-tool-activity]');checks.completedResultVisible=detail?.textContent.includes('Detail result report.');checks.detailTitleNotRepeated=detail?.textContent.split(descriptions[0]).length===2;process?.click();await pause();checks.processExpandable=process?.getAttribute('aria-expanded')==='true'&&detail?.querySelectorAll('[data-tool-activity]').length===8;const toolHeader=detail?.querySelector('[data-tool-activity] > button');checks.processRowsCompact=!!toolHeader&&parseFloat(getComputedStyle(toolHeader).paddingTop)<=4&&toolHeader.getBoundingClientRect().height<=30;process?.click();await pause(350);checks.processReclosed=!detail?.querySelector('[data-tool-activity]')&&detail?.textContent.includes('Detail result report.');
 await window.renderScenario('live-child');document.querySelector('[data-subagent-id="agent-0"]')?.click();await pause();checks.runningChildVisible=document.querySelector('[data-subagent-detail] [data-task-process] > button')?.getAttribute('aria-expanded')==='true'&&!!document.querySelector('[data-subagent-detail] [data-subagent-id="nested-live-agent"]');
 checks.scrollbarThemed=await window.showScrollCheck();checks.finalResultScrollbarThemed=await window.showScrollCheck('long-result');
 root.render(h('div',{style:{display:'grid',gridTemplateColumns:'repeat(7, 80px)',gap:24,padding:32}},Array.from({length:28},(_,i)=>h('div',{key:i,style:{display:'flex',gap:8,alignItems:'center'}},h(SubagentAvatar,{id:String.fromCharCode(65+i),size:24}),h('span',null,String(i+1))))));await pause(250);document.documentElement.removeAttribute('data-theme');await pause(250);checks.lightPalette=[...document.querySelectorAll('[data-subagent-avatar]')].length===28&&[...document.querySelectorAll('[data-subagent-avatar]')].every(img=>img.naturalWidth>0);document.documentElement.dataset.theme='dark';await pause(250);checks.darkPalette=[...document.querySelectorAll('[data-subagent-avatar]')].every(img=>img.naturalWidth>0);
 return {...checks,...await window.overviewChecks()};
};
`)
const built = await Bun.build({ entrypoints: [join(temporary, "renderer.ts")], outdir: temporary, target: "browser", format: "esm", splitting: true, external: ["/mascots/*"], plugins: [viteGlob], define: { "process.env.NODE_ENV": '"production"' } })
assert.ok(built.success, built.logs.join("\n"))
const css = readdirSync(join(gui, "dist/assets")).find(name => name.startsWith("index-") && name.endsWith(".css"))!
writeFileSync(join(temporary, "index.html"), `<link rel="stylesheet" href="file://${join(gui, "dist/assets", css)}"><style>html,body{margin:0;height:100%;overflow:hidden}</style><div id="root"></div><script type="module" src="renderer.js"></script>`)
writeFileSync(join(temporary, "main.cjs"), `const {app,BrowserWindow}=require('electron'),fs=require('fs');app.setPath('userData',${JSON.stringify(join(temporary, "profile"))});app.whenReady().then(async()=>{const win=new BrowserWindow({width:1280,height:860,show:true,webPreferences:{sandbox:true,backgroundThrottling:false}});try{await win.loadFile(${JSON.stringify(join(temporary, "index.html"))});for(const phase of ['running','creating','done','timeline','scroll','detail']){await win.webContents.executeJavaScript('window.renderScenario('+JSON.stringify(phase)+','+JSON.stringify(phase==='done'?'light':'dark')+')');if(phase==='scroll')await win.webContents.executeJavaScript('window.showScrollCheck()');if(phase==='detail')await win.webContents.executeJavaScript('window.showDetailCheck()');if(phase==='done')await win.webContents.executeJavaScript(${JSON.stringify(`[...document.querySelectorAll('[role="tab"]')].find(b=>b.textContent==="Subagents")?.click()`)});await new Promise(r=>setTimeout(r,150));fs.writeFileSync(${JSON.stringify(output)}+'/'+phase+'.png',(await win.webContents.capturePage()).toPNG());if(phase==='detail'){await win.webContents.executeJavaScript("document.querySelector('[data-task-process] > button')?.click();new Promise(resolve=>setTimeout(resolve,350))");fs.writeFileSync(${JSON.stringify(join(output, 'detail-expanded.png'))},(await win.webContents.capturePage()).toPNG())}}const checks=${captureOnly} ? {} : await win.webContents.executeJavaScript('window.runChecks()');fs.writeFileSync(${JSON.stringify(join(output, "checks.json"))},JSON.stringify(checks));if(!${captureOnly})fs.writeFileSync(${JSON.stringify(join(output, "avatars.png"))},(await win.webContents.capturePage()).toPNG());app.quit()}catch(e){fs.writeFileSync(${JSON.stringify(join(output, "checks.json"))},JSON.stringify({error:String(e)}));app.exit(1)}});`)
const child = Bun.spawn([electron, join(temporary, "main.cjs")], { stdout: "ignore", stderr: "inherit" })
const timer = setTimeout(() => child.kill(), 45_000)
const exit = await child.exited
clearTimeout(timer)
assert.equal(exit, 0, "Electron fixture failed")
const checks = await Bun.file(join(output, "checks.json")).json()
console.log(JSON.stringify({ output, checks }, null, 2))
assert.ok(Object.values(checks).every(value => value === true), "Subagent interaction checks failed")
