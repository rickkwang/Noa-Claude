import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import electron from "electron"

const gui = resolve(process.argv[2] ?? join(import.meta.dir, ".."))
const temp = mkdtempSync(join(tmpdir(), "noa-scroll-check-"))
const source = (path: string) => JSON.stringify(join(gui, path))
try {
  writeFileSync(join(temp, "renderer.ts"), `
import React from ${source("node_modules/react/index.js")};
import {createRoot} from ${source("node_modules/react-dom/client.js")};
import {MessageList} from ${source("src/components/MessageList.tsx")};
import {trackScrollActivity} from ${source("src/scrollActivity.ts")};
trackScrollActivity();
const turns=Array.from({length:60},(_,i)=>[{role:'user',id:'u'+i,text:'Prompt '+i},{role:'assistant',id:'a'+i,streaming:false,blocks:[{kind:'text',done:true,text:('Long line of explanation and measured text '.repeat(8)+'\\n\\n').repeat(i%3===0?18:2)}]}]).flat();
const root=createRoot(document.getElementById('root'));
const render=list=>root.render(React.createElement(React.StrictMode,null,React.createElement('div',{style:{height:700,display:'flex'}},list.length?React.createElement(MessageList,{turns:list,busy:false,readingWidth:700}):null)));
// As in App, the list mounts into a live StrictMode root once turns exist; StrictMode's effect replay is what froze row measurement.
render([]);
setTimeout(()=>render(turns),50);
`)
  const build = await Bun.build({ entrypoints: [join(temp, "renderer.ts")], outdir: temp, target: "browser", define: { "process.env.NODE_ENV": JSON.stringify("development") } })
  if (!build.success) throw new Error(build.logs.join("\n"))
  const buildGui = Bun.spawn(["bun", "run", "build"], { cwd: gui, stdout: "ignore", stderr: "inherit" })
  if ((await buildGui.exited) !== 0) throw new Error("GUI build failed")
  const css = readdirSync(join(gui, "dist/assets")).find(name => name.startsWith("index-") && name.endsWith(".css"))
  if (!css) throw new Error("GUI build produced no CSS")
  writeFileSync(join(temp, "index.html"), `<link rel="stylesheet" href="file://${join(gui, "dist/assets", css)}"><div id="root"></div><script type="module" src="renderer.js"></script>`)
  const result = join(temp, "result.json")
  writeFileSync(join(temp, "main.cjs"), `
const {app,BrowserWindow}=require('electron'),fs=require('fs');
app.setPath('userData',${JSON.stringify(join(temp, "profile"))});
app.whenReady().then(async()=>{const w=new BrowserWindow({width:1100,height:800,show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});await w.loadFile(${JSON.stringify(join(temp, "index.html"))});await new Promise(r=>setTimeout(r,1000));
const js=code=>w.webContents.executeJavaScript(code),pause=ms=>new Promise(r=>setTimeout(r,ms)),marked="document.querySelector('.noa-agent-scroll').hasAttribute('data-scrolling')";
// The thumb must stay hidden for scrolls without user input (a panel resize clamping scrollTop, auto-follow) and show for a wheel or a thumb drag.
await js("document.querySelector('.noa-agent-scroll').scrollTop=500");await pause(100);const programmatic=await js(marked);
await js("document.querySelector('.noa-agent-scroll').parentElement.style.height='500px'");await pause(100);const resized=await js(marked);
await js("document.querySelector('.noa-agent-scroll').parentElement.style.height='700px';document.querySelector('.noa-agent-scroll').scrollTop=0");await pause(1300);
// Auto-follow has pinned the viewport to the bottom. Wheel up so Chromium actually scrolls.
w.webContents.sendInputEvent({type:'mouseWheel',x:400,y:300,deltaX:0,deltaY:120});await pause(100);const wheel=await js(marked);await pause(1300);const wheelAfterHide=await js(marked);
const thumb=await w.webContents.executeJavaScript("(()=>{const r=document.querySelector('.noa-agent-scroll').getBoundingClientRect();return {x:Math.round(r.right-4),y:Math.round(r.bottom-5),endY:Math.round(r.top+r.height/2)}})()");
w.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,x:thumb.x,y:thumb.y});
await new Promise(resolve=>setTimeout(resolve,1100));
w.webContents.sendInputEvent({type:'mouseMove',x:thumb.x,y:thumb.endY});await pause(100);const drag=await js(marked);
w.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,x:thumb.x,y:thumb.endY});
const nativeDrag=await w.webContents.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const e=document.querySelector('.noa-agent-scroll'),bounds=e.getBoundingClientRect();const visible=[...e.querySelectorAll('[data-virtual-turn-id]')].filter(row=>{const r=row.getBoundingClientRect();return r.bottom>bounds.top&&r.top<bounds.bottom}).length;resolve({top:e.scrollTop,distance:e.scrollHeight-e.clientHeight-e.scrollTop,visible})})))");
await pause(1300);const dragAfterHide=await js(marked);
await js("document.querySelector('.noa-agent-scroll').scrollTop+=50");await pause(100);const programmaticAfterDrag=await js(marked);
const result=await w.webContents.executeJavaScript(\`new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll');const samples=[];const start=performance.now();e.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}));e.scrollTop=e.scrollHeight*0.5;const requested=e.scrollTop;function tick(){const bounds=e.getBoundingClientRect();const row=[...e.querySelectorAll('[data-virtual-turn-id]')].find(n=>{const r=n.getBoundingClientRect();return r.bottom>bounds.top&&r.top<bounds.bottom});samples.push({scroll:e.scrollTop,id:row?.dataset.virtualTurnId,top:row?.getBoundingClientRect().top});if(performance.now()-start<500)requestAnimationFrame(tick);else{const rows=[...e.querySelectorAll('[data-virtual-turn-id]')].map(n=>n.getBoundingClientRect()).sort((a,b)=>a.top-b.top);const overlap=Math.max(0,...rows.slice(1).map((r,i)=>rows[i].bottom-r.top));resolve({requested,samples,overlap,rows:rows.length})}}requestAnimationFrame(tick)})\`);
await pause(1300);
// Continuous input extends visibility past the original deadline without rewriting the DOM on each scroll.
const burst=await js(\`(async()=>{const e=document.querySelector('.noa-agent-scroll');let mutations=0;const observer=new MutationObserver(records=>{mutations+=records.length});observer.observe(e,{attributeFilter:['data-scrolling']});try{for(let i=0;i<11;i++){e.dispatchEvent(new WheelEvent('wheel',{deltaY:30,bubbles:true}));e.scrollTop+=30;await new Promise(resolve=>setTimeout(resolve,110))}return {mutations,visible:e.hasAttribute('data-scrolling')}}finally{observer.disconnect()}})()\`);
await pause(1100);const burstAfterHide=await js(marked);
// A rail jump across rows laid out from estimates lands its prompt at the top edge, with no row drawn over another.
await js("(()=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight})()");await pause(1300);
await js("document.querySelector('[data-message-rail-item=\\"u5\\"]').click()");await pause(1500);
const railJump=await js("(()=>{const e=document.querySelector('.noa-agent-scroll'),top=e.getBoundingClientRect().top,row=e.querySelector('[data-virtual-turn-id=\\"u5\\"]'),rows=[...e.querySelectorAll('[data-virtual-turn-id]')].map(n=>n.getBoundingClientRect()).sort((a,b)=>a.top-b.top);return {top:row?Math.round(row.getBoundingClientRect().top-top):null,overlap:Math.max(0,...rows.slice(1).map((r,i)=>rows[i].bottom-r.top))}})()");
// After the jump, a scroll that arrives without a wheel event (one chained from a visual's frame) still moves the list.
const chained=await js("new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll'),start=e.scrollTop;let i=0;const step=()=>{e.scrollTop-=120;setTimeout(()=>{if(++i<5)step();else setTimeout(()=>resolve(Math.round(start-e.scrollTop)),500)},50)};step()})");
// A scroll the user starts during a smooth rail jump wins: the jump does not pull the list back when that scroll ends.
await js("(()=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight})()");await pause(1300);
const interrupted=await js("new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll');document.querySelector('[data-message-rail-item=\\"u5\\"]').click();setTimeout(()=>{const row=e.querySelector('[data-virtual-turn-id=\\"u5\\"]'),gliding=!row||Math.abs(row.getBoundingClientRect().top-e.getBoundingClientRect().top)>1;e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight;setTimeout(()=>resolve({gliding,distance:Math.round(e.scrollHeight-e.clientHeight-e.scrollTop)}),1500)},80)})");
// Scroll to bottom during a smooth rail jump wins too: the jump does not place the list at its target when that scroll ends.
await js("(()=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight})()");await pause(1300);
const bottomDuringJump=await js("new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll');document.querySelector('[data-message-rail-item=\\"u5\\"]').click();setTimeout(()=>{let worst=0;const watch=()=>{worst=Math.max(worst,Math.round(e.scrollHeight-e.clientHeight-e.scrollTop))};document.querySelector('[aria-label=\\"Scroll to bottom\\"]').click();e.addEventListener('scrollend',watch);setTimeout(()=>{e.removeEventListener('scrollend',watch);resolve(worst)},1500)},80)})");
// A long smooth scroll up runs its whole distance: measuring the rows it mounts must not cancel it.
await js("(()=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight})()");await pause(1300);
const glide=await js(\`new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll');const snap=()=>{const b=e.getBoundingClientRect(),m=new Map();for(const r of e.querySelectorAll('[data-virtual-turn-id]')){const t=r.getBoundingClientRect();if(t.bottom>b.top&&t.top<b.bottom)m.set(r.dataset.virtualTurnId,t.top)}return m};e.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}));e.scrollBy({top:-3000,behavior:'smooth'});let prev=snap(),i=0,moved=0;const tick=()=>{const cur=snap();const d=[...cur].find(([id])=>prev.has(id));if(d)moved+=d[1]-prev.get(d[0]);prev=cur;if(++i<150)requestAnimationFrame(()=>setTimeout(tick));else resolve(Math.round(moved))};requestAnimationFrame(()=>setTimeout(tick))})\`);
// A smooth scroll to the top gets there: settling the rows it measured on the way must not stop it early.
await js("(()=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight})()");await pause(1300);
const toTop=await js("new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}));e.scrollTo({top:0,behavior:'smooth'});setTimeout(()=>resolve(Math.round(e.scrollTop)),2500)})");
// Scrolling up mounts rows laid out from estimates; what is on screen moves only by the scrolled distance.
await js("(()=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight})()");await pause(1300);
const scrollUp=await js(\`new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll');const snap=()=>{const b=e.getBoundingClientRect(),m=new Map();for(const r of e.querySelectorAll('[data-virtual-turn-id]')){const t=r.getBoundingClientRect();if(t.bottom>b.top&&t.top<b.bottom)m.set(r.dataset.virtualTurnId,t.top)}return m};let prev=snap(),i=0,worst=0;const tick=()=>{const cur=snap();for(const [id,top] of cur)if(prev.has(id))worst=Math.max(worst,Math.abs(top-prev.get(id)-40));prev=cur;if(i++<80){e.dispatchEvent(new WheelEvent('wheel',{deltaY:-40,bubbles:true}));e.scrollTop-=40;requestAnimationFrame(()=>setTimeout(tick))}else resolve(Math.round(worst))};e.dispatchEvent(new WheelEvent('wheel',{deltaY:-40,bubbles:true}));e.scrollTop-=40;requestAnimationFrame(()=>setTimeout(tick))})\`);
// A gesture that begins on a visual's frame keeps that row mounted while it glides; unmounting the frame ends the glide.
await js("(()=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight})()");await pause(1300);
const heldFrame=await js(\`new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll'),rows=[...e.querySelectorAll('[data-virtual-turn-id]')],id=rows[rows.length-1].dataset.virtualTurnId,frame=document.createElement('iframe');frame.style.cssText='position:absolute;width:0;height:0;border:0';rows[rows.length-1].append(frame);frame.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}));e.scrollBy({top:-3000,behavior:'smooth'});setTimeout(()=>{const row=e.querySelector('[data-virtual-turn-id="'+id+'"]');resolve({mounted:!!row,below:row?Math.round(row.getBoundingClientRect().top-e.getBoundingClientRect().bottom):null})},400)})\`);
// A wheel over a visual that scrolled only the visual does not keep that row mounted through a later scroll.
await js("(()=>{const e=document.querySelector('.noa-agent-scroll');e.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}));e.scrollTop=e.scrollHeight})()");await pause(1300);
const staleFrame=await js(\`new Promise(resolve=>{const e=document.querySelector('.noa-agent-scroll'),rows=[...e.querySelectorAll('[data-virtual-turn-id]')],id=rows[rows.length-1].dataset.virtualTurnId,frame=document.createElement('iframe');frame.style.cssText='position:absolute;width:0;height:0;border:0';rows[rows.length-1].append(frame);frame.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}));setTimeout(()=>{frame.remove();e.scrollBy({top:-3000,behavior:'smooth'});setTimeout(()=>resolve(!!e.querySelector('[data-virtual-turn-id="'+id+'"]')),400)},300)})\`);
result.heldFrame=heldFrame;result.staleFrame=staleFrame;result.scrollUp=scrollUp;result.glide=glide;result.toTop=toTop;result.chained=chained;result.interrupted=interrupted;result.bottomDuringJump=bottomDuringJump;result.railJump=railJump;result.nativeDrag=nativeDrag;result.burst={...burst,afterHide:burstAfterHide};result.thumb={programmatic,resized,wheel,wheelAfterHide,drag,dragAfterHide,programmaticAfterDrag};
fs.writeFileSync(${JSON.stringify(result)},JSON.stringify(result));app.quit()}).catch(e=>{console.error(e);app.exit(1)});
`)
  const child = Bun.spawn([electron, join(temp, "main.cjs")], { stdout: "ignore", stderr: "inherit" })
  const timer = setTimeout(() => child.kill(), 60_000)
  const exit = await child.exited
  clearTimeout(timer)
  if (exit !== 0) throw new Error(`Electron exited with ${exit}`)
  const { requested, samples, overlap, rows, nativeDrag, thumb, burst, railJump, scrollUp, chained, interrupted, bottomDuringJump, glide, toTop, heldFrame, staleFrame } = await Bun.file(result).json() as { bottomDuringJump: number; staleFrame: boolean; toTop: number; interrupted: { gliding: boolean; distance: number }; heldFrame: { mounted: boolean; below: number | null }; glide: number; chained: number; scrollUp: number; railJump: { top: number | null; overlap: number }; requested: number; samples: { scroll: number; id?: string; top?: number }[]; overlap: number; rows: number; thumb: Record<string, boolean>; burst: { mutations: number; visible: boolean; afterHide: boolean }; nativeDrag: { top: number; distance: number; visible: number } }
  if (nativeDrag.top < 1000 || nativeDrag.distance < 1000 || !nativeDrag.visible) throw new Error(`Held scrollbar drag failed: ${JSON.stringify(nativeDrag)}`)
  if (thumb.programmatic || thumb.resized || !thumb.wheel || thumb.wheelAfterHide || !thumb.drag || thumb.dragAfterHide || thumb.programmaticAfterDrag) throw new Error(`Scrollbar visibility wrong: ${JSON.stringify(thumb)}`)
  if (burst.mutations !== 1 || !burst.visible || burst.afterHide) throw new Error(`Continuous scroll thumb flickered or caused redundant updates: ${JSON.stringify(burst)}`)
  if (railJump.top === null || Math.abs(railJump.top) > 1 || railJump.overlap > 1) throw new Error(`Rail jump missed its prompt: ${JSON.stringify(railJump)}`)
  if (chained < 300) throw new Error(`A scroll without a wheel event was pulled back to the jump target: moved ${chained}px of 600px`)
  if (!interrupted.gliding) throw new Error("A smooth rail jump landed at once instead of gliding")
  if (interrupted.distance > 1) throw new Error(`A rail jump pulled the list back after the user scrolled away: ${interrupted.distance}px above the bottom`)
  if (bottomDuringJump > 100) throw new Error(`Scroll to bottom during a rail jump was pulled back ${bottomDuringJump}px`)
  if (glide < 2900) throw new Error(`A smooth scroll of 3000px stopped after ${glide}px`)
  if (toTop > 100) throw new Error(`A smooth scroll to the top stopped ${toTop}px short`)
  if (!heldFrame.mounted) throw new Error("The row a scroll gesture began on unmounted mid-glide")
  if (staleFrame) throw new Error("A wheel that scrolled only a visual kept its row mounted through a later scroll")
  if (scrollUp > 1) throw new Error(`Rows on screen jumped ${scrollUp}px while scrolling up`)
  const visible = samples.filter(sample => sample.id)
  const maxJump = Math.max(0, ...samples.slice(1).map((sample, index) => Math.abs(sample.scroll - samples[index]!.scroll)))
  if (requested < 1000 || visible.length < 2 || maxJump > 200) throw new Error(`Requested ${Math.round(requested)}px; scroll jumped ${Math.round(maxJump)}px; visible samples: ${visible.length}`)
  if (rows < 2 || overlap > 1) throw new Error(`Rendered turns overlap by ${Math.round(overlap)}px across ${rows} rows`)
  console.log(`Scroll check passed: ${visible.length} visible samples, largest correction ${Math.round(maxJump)}px, ${rows} rows without overlap`)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
