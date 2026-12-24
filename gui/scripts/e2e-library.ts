import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import electron from "electron"
import { join, resolve } from "node:path"
import { historyPage, type HistoryItem } from "../server/sessions"
// Runs against the built app with synthetic sessions and a mocked local bridge.
const dist = resolve(process.argv[2] ?? join(import.meta.dir, "../dist"))
const root = mkdtempSync(join(tmpdir(), "noa-library-check-"))
const cwd = join(root, "coding"), personal = join(root, "personal"), archive = join(root, "archive")
const a=crypto.randomUUID(), b=crypto.randomUUID(), p=crypto.randomUUID(), older=crypto.randomUUID()
const now=Date.now();const user={kind:"user",id:crypto.randomUUID(),text:"Library test"};const seen:string[]=[]
const write=(id:string,path:string)=>({type:"tool_use",id,name:"Write",input:{file_path:path}})
const result=(id:string,failed=false)=>({type:"tool_result",tool_use_id:id,content:"Fixture result",is_error:failed})
const history=(id:string)=>({items:[user,
 {kind:"agent",at:now,message:{type:"assistant",parent_tool_use_id:null,message:{id:"a",content:id===p?[write("pp",personal+"/personal-notes.md")]:id===older?[write("doc",archive+"/archived-report.md")]:[write("doc",cwd+"/brief.md"),write("failed",cwd+"/failed.md"),write("outside","/tmp/private.md"),write("hidden",cwd+"/.secret/note.md"),write("html","page.html")]}}},
 {kind:"agent",at:now,message:{type:"user",parent_tool_use_id:null,message:{content:[result("pp"),result("doc"),result("failed",true),result("outside"),result("hidden"),result("html")]}}},
 ...(id===a?[{kind:"turn-diff",diff:{files:[
   {path:"report.pdf", additions:0,deletions:0,binary:true},
   {path:"removed.png", additions:0,deletions:0,binary:true,deleted:true},
 ], additions:0,deletions:0}}]:[]),
],before:0})
const longHistory = [
 user,
 {kind:"agent",at:now-4*24*60*60*1000,message:{type:"assistant",message:{id:"old",content:[write("old",archive+"/from-early-in-chat.md")]}}},
 {kind:"agent",message:{type:"user",message:{content:[result("old")]}}},
 ...Array.from({length:85},()=>({...user,id:crypto.randomUUID()})),
] as HistoryItem[]
const summarize=(id:string,title:string,at:number)=>({id,title,updatedAt:at,createdAt:at})
const archived = [
 summarize(b,"Older investigation",now-24*60*60*1000),
 ...Array.from({length:11},(_,i)=>summarize(crypto.randomUUID(),"Archive task "+i,now-24*60*60*1000-1000*(i+1))),
 summarize(older,"Archive source",now-3*24*60*60*1000),
]
const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
 const u=new URL(req.url), dir=u.searchParams.get("cwd")
 if(u.pathname==="/api/info")return Response.json({cwd})
 if(u.pathname==="/api/projects")return Response.json([{path:cwd,name:"Fixture project",sources:[cwd],missing:false},{path:archive,name:"Archive",sources:[archive],missing:false},{path:personal,name:"Personal",kind:"personal",sources:[personal],missing:false}])
 if(u.pathname==="/api/sessions")return Response.json(dir===personal?[summarize(p,"Private Personal conversation",now)]:dir===archive?archived:[summarize(a,"Launch plan",now)])
 if(u.pathname==="/api/session-history"){
   const id=u.searchParams.get("id")??"";seen.push(id)
   const cursor=u.searchParams.get("before")
   return Response.json(id===b?historyPage(longHistory,cursor===null?undefined:Number(cursor)):id===a||id===p||id===older?history(id):{items:[user],before:0})
 }
 if(u.pathname==="/api/file"){const path=u.searchParams.get("path"); return Response.json({kind:"text",content:path==="page.html"?"<script>window.badLibraryPreview=true</script>":"Fixture preview markdown"})}
 if(u.pathname==="/fixture/history")return Response.json(seen)
 if(u.pathname==="/api/runs")return Response.json([])
 if(u.pathname==="/api/worktree")return Response.json({origin:null})
 if(u.pathname==="/ws")return server.upgrade(req,{data:{id:u.searchParams.get("resume")}})?undefined:new Response("",{status:426})
 if(u.pathname.startsWith("/api/"))return new Response("",{status:404})
 const asset=Bun.file(join(dist,u.pathname==="/"?"index.html":u.pathname));return await asset.exists()?new Response(asset):new Response("",{status:404})
},websocket:{
 open(ws){if(ws.data.id)ws.send(JSON.stringify({kind:"history",...history(ws.data.id)}))},
 message(ws,raw){const m=JSON.parse(String(raw));if(m.type!=="control_request")return;const k=m.request.subtype;const r=k==="initialize"?{models:[],commands:[]}:k==="get_settings"?{applied:{model:"fixture"},effective:{permissions:{defaultMode:"default"}}}:{};ws.send(JSON.stringify({kind:"agent",message:{type:"control_response",response:{subtype:"success",request_id:m.request_id,response:r}}}))}
}})
const script=String.raw`(async()=>{
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const wait=async(fn,msg)=>{for(let i=0;i<100;i++){const v=await fn();if(v)return v;await pause(35)}throw Error(msg+" "+document.body.innerText.slice(0,950))};
 const must=(v,msg)=>{if(!v)throw Error(msg)};
 const button=(sel,t)=>[...document.querySelectorAll(sel)].find(b=>b.textContent.trim()===t||b.getAttribute("aria-label")===t);
 const row=t=>[...document.querySelectorAll(".noa-library-row")].find(b=>b.textContent.includes(t));
 const edit=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,v);el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:v}))};
 const library=await wait(()=>button("[data-sidebar-nav-row]","Library"),"Library icon");
 const metric=entry=>{const label=entry.querySelector("[data-sidebar-destination-label]"), s=getComputedStyle(label), r=entry.getBoundingClientRect(), t=label.getBoundingClientRect();return [s.fontFamily,s.fontSize,s.fontWeight,s.fontStyle,s.lineHeight,t.left-r.left,t.top-r.top]};
 const peers=["Scheduled","Customize"].map(t=>button("[data-sidebar-nav-row]",t));
 must(peers.every(entry=>metric(entry).every((value,i)=>typeof value==="number"?Math.abs(value-metric(library)[i])<.2:value===metric(library)[i])),"sidebar label typography or alignment differs");
 const projectRow=await wait(()=>[...document.querySelectorAll("[data-sidebar-project-row]")].find(e=>e.textContent.includes("Fixture project")),"project sidebar row");
 const folderPath=()=>projectRow.querySelector("svg path:not(.noa-pixel-icon)")?.getAttribute("d");
 const initialFolder=folderPath();
 must(initialFolder,"missing project folder glyph");
 projectRow.click();
 await wait(()=>folderPath()!==initialFolder,"folder must use distinct open/closed icons");
 const sidebarRows=[...document.querySelectorAll("[data-sidebar-nav-row], [data-sidebar-project-row], [data-sidebar-settings-row]")];
 const sidebarMetrics=[];
 for(const zoom of [.8,.9,1,1.1]){
   document.documentElement.style.zoom=zoom;
   const measurements=sidebarRows.map(entry=>{
     const icon=entry.querySelector(":scope > svg").getBoundingClientRect(), label=entry.querySelector(":scope > span").getBoundingClientRect(), r=entry.getBoundingClientRect();
     return {name:entry.querySelector(":scope > span").textContent,width:Math.round(icon.width*100)/100,gap:Math.round((label.left-icon.right)*100)/100,labelLeft:label.left,iconCenterX:icon.left+icon.width/2,center:Math.abs(icon.top+icon.height/2-r.top-r.height/2)};
   });
   must(measurements.every(m=>Math.abs(m.width-20*zoom)<.06&&Math.abs(m.gap-8*zoom)<.06&&m.center<.06&&Math.abs(m.labelLeft-measurements[0].labelLeft)<.06&&Math.abs(m.iconCenterX-measurements[0].iconCenterX)<.06),"sidebar geometry at "+zoom+": "+JSON.stringify(measurements));
   if(zoom===1)sidebarMetrics.push(...measurements);
 }
 document.documentElement.style.removeProperty("zoom");
 const projectsToggle=button("[data-sidebar-section-label]","Projects");
 const projectsHeading=projectsToggle.closest("[data-sidebar-section-heading]");
 const recentsHeading=document.querySelector('[aria-label="Recents"] [data-sidebar-section-heading]');
 const gap=(above,below)=>below.getBoundingClientRect().top-above.getBoundingClientRect().bottom;
 must(Math.abs(gap(peers[1],projectsHeading)-16)<.2,"navigation and projects need a separate group gap");
 projectsToggle.click();
 await wait(()=>Math.abs(gap(projectsHeading,recentsHeading)-16)<.2,"collapsed projects and recents need the same group gap");
 projectsToggle.click();
 const heading=t=>[...document.querySelectorAll('[data-customize-page] h1')].find(el=>el.textContent.trim()===t);
 const headingStyle=el=>{const s=getComputedStyle(el);return [s.fontFamily,s.fontSize,s.fontWeight,s.lineHeight]};
 library.click();
 const libraryTitle=headingStyle(await wait(()=>heading("Library"),"Library heading"));
 for(const name of ["Scheduled","Customize"]){
   button("[data-sidebar-nav-row]",name).click();
   const peer=await wait(()=>heading(name),"workspace title "+name);
   must(JSON.stringify(libraryTitle)===JSON.stringify(headingStyle(peer)),"workspace headings differ");
 }
 button("[data-sidebar-nav-row]","Library").click();
 await wait(()=>row("Older investigation")&&button('[aria-label="Library type"] button',"Artifacts"),"task list and artifact tab");
 must(!row("brief.md")&&!button('[aria-label="Library type"] button',"All"),"duplicated All view or mixed results");
 const project=document.querySelector('[aria-label="Library project"]');
 const changeProject=v=>{project.value=v;project.dispatchEvent(new Event("change",{bubbles:true}))};
 changeProject([...project.options].find(o=>o.textContent==="Archive").value);
 await wait(()=>row("Older investigation")&&!row("Launch plan")&&button('[aria-label="Library type"] button',"Artifacts"),"artifact entrance is always visible");
 button('[aria-label="Library type"] button',"Artifacts").click();
 const olderButton=await wait(()=>button("button","Look for older artifacts"),"empty recent results offer older search");
 must(document.body.innerText.includes("No recent artifacts")&&!row("archived-report.md"),"empty state separates recent scan from all history");
 olderButton.click();
 await wait(()=>row("archived-report.md")&&button("button","Look for older artifacts"),"find older artifact beyond the first batch and retain chat cursor");
 must(!row("from-early-in-chat.md"),"should not read all history in one scan");
 button("button","Look for older artifacts").click();
 await wait(()=>row("from-early-in-chat.md")&&row("archived-report.md"),"follow multiple pages within one chat");
 button('[aria-label="Library type"] button',"Tasks").click();
 changeProject("");
 await wait(()=>row("Launch plan")&&button('[aria-label="Library type"] button',"Artifacts"),"reset project scope");
 must(document.querySelectorAll('section[aria-label="Today"]').length===1&&document.querySelectorAll('section[aria-label="Yesterday"]').length===1,"days");
 must(!row("Private Personal conversation")&&!row("private.md")&&!row("failed.md")&&!row("note.md"),"unexpected item");
 const touched=await (await fetch("/fixture/history")).json();must(!touched.includes(PERSONAL_ID),"loaded private history from Coding");
 const search=document.querySelector('[aria-label="Search library"]');edit(search,"older");await wait(()=>row("Older investigation")&&!row("Launch plan"),"search filter");edit(search,"");
 const artifact=button('[aria-label="Library type"] button',"Artifacts");
 const bounds=()=>{const r=artifact.getBoundingClientRect();return [r.x,r.y,r.width,r.height].join(",")};
 const idle=bounds(), neutral=getComputedStyle(artifact).backgroundColor;
 artifact.focus();artifact.click();
 await wait(()=>row("page.html")&&row("report.pdf")&&!row("Launch plan"),"type filter includes binary artifacts");
 must(!row("removed.png"),"deleted binary must not be indexed");
 const active=getComputedStyle(artifact);
 must(bounds()===idle&&active.transform==="none"&&active.scale==="none"&&active.borderWidth==="0px"&&active.boxShadow==="none"&&active.backgroundColor!==neutral,"filter highlighter changes size, has an outer ring, or loses selected fill");
 must(!artifact.matches(":focus-visible")||active.outlineOffset==="-2px","keyboard focus ring must stay inside");
 row("page.html").click();await wait(()=>document.querySelector("dialog[open] pre")?.textContent.includes("<script>"),"plain preview");must(!window.badLibraryPreview,"HTML executed");
 button('button',"Close preview").click();await wait(()=>!document.querySelector("dialog[open]"),"close preview");
 row("brief.md").click();await wait(()=>document.querySelector("dialog[open] pre")?.textContent.includes("Fixture preview"),"preview document");
 button('button',"Open source chat").click();await wait(()=>!document.querySelector(".noa-library-row")&&document.body.innerText.includes("Library test"),"source chat");
 button('button',"Personal Agent").click();await wait(()=>document.querySelector("[data-personal-conversation]"),"switch personal");button("[data-sidebar-nav-row]","Library").click();
 await wait(()=>row("Private Personal conversation")&&!row("Launch plan")&&button('[aria-label="Library type"] button',"Artifacts"),"mode isolation");
 button('[aria-label="Library type"] button',"Artifacts").click();
 await wait(()=>row("personal-notes.md")&&!row("brief.md")&&!row("Private Personal conversation"),"personal artifacts");
 must(!button('section[aria-labelledby="noa-library-title"] button',"New"),"duplicate creation shortcut in Library");
 return {pass:["shared sidebar typography and alignment","matching serif workspace titles","date grouping","search and filter","fixed Artifacts entry and older-file discovery","pagination within the same chat","binary artifacts exclude deletions","20px icons / 8px gaps at four zoom levels","distinct open and closed folders","sidebar section breathing room","stationary selected pill","safe artifact preview","source session navigation","Personal/Coding isolation","no duplicate creation shortcut"],sidebarMetrics};
})()`.replace("PERSONAL_ID",JSON.stringify(p));
const testDrag = String.raw`async function testDrag(w) {
  const run = (code) => w.webContents.executeJavaScript(code);
  const wait = async (code) => {
    for(let i=0;i<100;i++){const found=await run(code);if(found)return found;await new Promise(r=>setTimeout(r,30))}
    throw new Error("Drag fixture did not render: "+code);
  };
  const point = await wait(\`(() => {
    const row=document.querySelector("[data-sidebar-project-row]");
    if(!row)return null;
    const r=row.getBoundingClientRect();
    return {x:r.left+39,y:r.top+r.height/2};
  })()\`);
  const cdp=w.webContents.debugger;
  cdp.attach("1.3");
  const mouse=(type,x,buttons)=>cdp.sendCommand("Input.dispatchMouseEvent",{type,x,y:point.y,button:type==="mouseMoved"?"none":"left",buttons,clickCount:type==="mouseMoved"?0:1});
  try {
    await mouse("mousePressed",point.x,1);
    await mouse("mouseMoved",point.x+16,1);
    const match=await wait(\`(() => {
      const clone=document.querySelector("[data-sidebar-project-drag]");
      if(!clone)return null;
      const metrics=el=>{const r=el.getBoundingClientRect(), i=el.querySelector("svg").getBoundingClientRect(), t=el.querySelector(":scope > span").getBoundingClientRect();return {width:i.width,gap:t.left-i.right,start:i.left-r.left,path:el.querySelector("svg path:not(.noa-pixel-icon)").getAttribute("d")}};
      return {clone:metrics(clone),row:metrics(document.querySelector("[data-sidebar-project-row]"))};
    })()\`);
    if (JSON.stringify(match.clone)!==JSON.stringify(match.row)) throw new Error("Dragged folder geometry differs: "+JSON.stringify(match));
    await mouse("mouseReleased",point.x+16,0);
    await wait("!document.querySelector('[data-sidebar-project-drag]')");
  } finally { cdp.detach() }
}`.replaceAll("\\`","`")
writeFileSync(join(root,"main.cjs"),`const {app,BrowserWindow}=require("electron");
${testDrag}
app.setPath("userData",${JSON.stringify(join(root,"profile"))});app.whenReady().then(async()=>{const w=new BrowserWindow({width:1200,height:840,show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});try{await w.loadURL(${JSON.stringify(server.url.href)});await testDrag(w);const r=await w.webContents.executeJavaScript(${JSON.stringify(script)});r.pass.push("dragged folder matches sidebar row");console.log(JSON.stringify(r));if(process.env.NOA_LIBRARY_CAPTURE){await w.webContents.executeJavaScript("Array.from(document.querySelectorAll('button')).find(e=>e.getAttribute('aria-label')==='Coding Agent')?.click()");await new Promise(r=>setTimeout(r,250));await w.webContents.executeJavaScript("Array.from(document.querySelectorAll('[data-sidebar-nav-row]')).find(e=>e.textContent.trim()==='Library')?.click()");await new Promise(r=>setTimeout(r,300));require("node:fs").writeFileSync(process.env.NOA_LIBRARY_CAPTURE,(await w.webContents.capturePage()).toPNG())}app.exit(0)}catch(e){console.error(e);app.exit(1)}});`);
try {
  const child = Bun.spawn([electron, join(root, "main.cjs")], { stdout: "inherit", stderr: "inherit" })
  const timeout = setTimeout(() => child.kill(), 30_000)
  process.exitCode = (await child.exited) ?? 1
  clearTimeout(timeout)
} finally {
  server.stop(true)
  rmSync(root, { recursive: true, force: true })
}
