import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import electron from "electron"
import { viteGlob } from "./viteGlob"

const gui = resolve(process.argv[2] ?? join(import.meta.dir, ".."))
const output = resolve(process.argv[3] ?? mkdtempSync(join(tmpdir(), "noa-conversation-checks-")))
mkdirSync(output, { recursive: true })
const temporary = mkdtempSync(join(tmpdir(), "noa-conversation-renderer-"))
const source = (name: string) => JSON.stringify(join(gui, name))
const applicationLang = readFileSync(join(gui, "index.html"), "utf8").match(/<html[^>]+lang="([^"]+)"/)?.[1] ?? "en"
const renderer = `
import {createElement as h} from ${source("node_modules/react/index.js")};
import {createRoot} from ${source("node_modules/react-dom/client.js")};
import {flushSync} from ${source("node_modules/react-dom/index.js")};
import {App} from ${source("src/App.tsx")};
import {Composer} from ${source("src/components/Composer.tsx")};
import {AgentProfile} from ${source("src/components/AgentProfile.tsx")};
import {useAgent} from ${source("src/agent/useAgent.ts")};
import {useCodingFocusMode} from ${source("src/hooks/useCodingFocusMode.ts")};
import {Markdown,OutputContext} from ${source("src/components/Markdown.tsx")};
import {ToolCard} from ${source("src/components/ToolCard.tsx")};
import {PermissionCard} from ${source("src/components/PermissionCard.tsx")};
import {ElicitationCard} from ${source("src/components/ElicitationCard.tsx")};
import {MessageList,PersonalThreads} from ${source("src/components/MessageList.tsx")};
import ThemeInjector from ${source("src/theme/ThemeInjector.tsx")};
import {defaultSettings} from ${source("src/theme/settings.ts")};
import {reducer,initialState} from ${source("src/agent/reducer.ts")};
const root=createRoot(document.getElementById('root'));
const pause=(n=100)=>new Promise(r=>setTimeout(r,n));
const show=async node=>{root.render(node);await pause()};
const setValue=(input,value)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));};
const permission={requestId:'approve',toolName:'Bash',input:{command:'bun test'},suggestions:[]};
const base={kind:'tool',id:'t',name:'TodoWrite',input:{todos:[{content:'Inspect the conversation renderer',status:'completed'},{content:'Run regression checks',status:'in_progress'},{content:'Verify in Electron',status:'pending'}]},partialJson:'',status:'done',output:'Todos have been modified successfully'};
const noop=()=>{};
const previewProps={connection:'ready',busy:false,models:[{value:'preview',displayName:'Cached model',description:''}],model:'preview',commands:[],onSend:()=>true,onCommand:noop,onInterrupt:noop,onModel:noop,onMode:noop,draftKey:'model-preview',onEffort:noop,cwd:'/preview',projects:[],onProject:noop,onBranchChange:noop,onWorktree:async()=>{},onFiles:noop,newTask:true};
window.runFooterChecks=async()=>{
 const results={};
 await show(null);
 const cwd='/fixture/very-long-project-name-for-the-composer';
 const branch='feature/a-long-branch-name-for-the-composer';
 let pickedMode;
 const props={...previewProps,cwd,branch,mode:'auto',effort:'medium',onMode:mode=>{pickedMode=mode},projects:[{path:cwd,name:'Fixture',missing:false}],models:[{value:'preview',displayName:'Claude Opus Extended Fixture',description:'',supportsEffort:true,supportedEffortLevels:['low','medium','high']}]};
 const renderFooter=(width,personalMode=false,overrides={})=>show(h('div',{style:{width,margin:'360px 0 0'}},h(Composer,{...props,personalMode,...overrides})));
 const control=kind=>document.querySelector('[data-footer-control="'+kind+'"]');
 const inside=(outer,inner)=>inner.left>=outer.left-1&&inner.right<=outer.right+1;
 const centered=(a,b)=>{
   const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
   return Math.abs(ar.left+ar.width/2-br.left-br.width/2)<0.5;
 };
 await renderFooter(660);
 results.compactFooterTypography=['project','branch','model','mode'].every(kind=>{
   const style=getComputedStyle(control(kind));return [[style.fontSize,13],[style.lineHeight,19],[style.height,24]].every(([value,expected])=>Math.abs(parseFloat(value)-expected)<.1);
 });
 const bounds=()=>{
   const footer=document.querySelector('[data-coding-footer]').getBoundingClientRect();
   const buttons=['project','branch','model','mode'].map(control);
   const controls=buttons.map(button=>button.getBoundingClientRect());
   return controls.every((rect,i)=>inside(footer,rect)&&rect.width>=23&&(!i||controls[i-1].right<=rect.left+1)&&buttons[i].scrollWidth<=buttons[i].clientWidth+1);
 };
 let fit=true,aligned=true;
 for(const width of [660,430,360,280,212]){
   await renderFooter(width);
   fit&&=bounds();
   aligned&&=centered(document.querySelector('[aria-label="Add task context"] svg'),control('project').querySelector('svg'));
 }
 results.compactFooterFitsLongLabels=fit;
 results.compactFooterFolderAlignsWithAdd=aligned;
 results.compactFooterKeepsIconControls=getComputedStyle(document.querySelector('.noa-agent-mode-icon')).display!=='none'&&control('mode').getAttribute('aria-label')==='Auto'&&control('project').getAttribute('aria-label').startsWith('Project: ');
 const escape=element=>element.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 const fetchBefore=window.fetch;
 window.fetch=async()=>Response.json({isGit:true,current:branch,defaultBranch:'main',branches:[branch,'main'],uncommitted:0,hasCommits:true});
 let allMenusFit=true;
 for(const kind of ['project','branch','model','mode']){
   const button=control(kind);button.focus();button.click();await pause(180);
   const menu=document.querySelector('[data-footer-popover="'+kind+'"]');
   allMenusFit&&=!!menu&&inside(document.querySelector('[data-coding-footer]').getBoundingClientRect(),menu.getBoundingClientRect());
   const option=menu?.querySelector('button:not(:disabled)');option?.focus();escape(option??button);await pause(180);
   allMenusFit&&=button.getAttribute('aria-expanded')==='false'&&document.activeElement===button;
 }
 window.fetch=fetchBefore;
 results.compactFooterMenusFitAndReturnFocus=allMenusFit;
 control('mode').click();await pause();
 [...document.querySelectorAll('[data-footer-popover="mode"] button')].find(button=>button.textContent.startsWith('Plan'))?.click();
 await pause();results.compactFooterPermissionSelection=pickedMode==='plan';
 let wideModeFits=true;
 for(const width of [501,481,430,421,401,382,381,361,330,312,311,280,250,242,212]){
   await renderFooter(width,false,{mode:'bypassPermissions',effort:'maximum',models:[{...props.models[0],supportedEffortLevels:['maximum']}]});
   wideModeFits=bounds()&&wideModeFits;
 }
 results.compactFooterFitsLongPermissionAndEffort=wideModeFits;
 const isShowing=selector=>getComputedStyle(document.querySelector(selector)).display!=='none';
 await renderFooter(430,false,{mode:'bypassPermissions'});
 const hidesEffortFirst=!isShowing('.noa-agent-effort-label')&&isShowing('.noa-agent-mode-label');
 await renderFooter(382,false,{mode:'bypassPermissions'});
 results.compactFooterWidePermissionRetainsIcon=hidesEffortFirst&&isShowing('.noa-agent-mode-icon')&&control('mode').getAttribute('aria-label')==='Bypass permissions';
 let contextAligned=true;
 for(const width of [660,212]){
   await renderFooter(width,false,{newTask:false,contextUsage:{percentage:28,totalTokens:56000,maxTokens:200000,model:'preview'}});
   contextAligned&&=centered(document.querySelector('.noa-primary-action svg'),control('context').querySelector('[data-context-meter]'));
 }
 results.compactFooterMeterAlignsWithSend=contextAligned;
 await renderFooter(660,true);
 results.personalFooterUnaffected=!document.querySelector('[data-coding-footer]')&&getComputedStyle(document.querySelector('[aria-label="Model and reasoning effort"]')).fontSize==='12px';
 const frame=(width,newTask,personalMode)=>h('div',{style:{position:'relative',display:'flex',flexDirection:'column',width,height:180},'data-personal-conversation':personalMode||undefined,'data-composer-fixture':''},
   !newTask&&h(MessageList,{turns:[{role:'user',id:'composer-rail-'+personalMode,text:'Same message rail'}],busy:false,readingWidth:768,personalMode}),
   h('div',{className:newTask?'noa-conversation-footer-flow':'noa-conversation-footer'},
     h('div',{className:'noa-conversation-column noa-composer-column',style:{'--noa-reading-measure':'768px'}},
       h(Composer,{...props,newTask,personalMode,draftKey:'frame-'+newTask+'-'+personalMode}))));
 let composerParity=true, messageRailParity=true;
 for(const width of [440,1050])for(const newTask of [true,false]){
   await show(h('div',null,frame(width,newTask,false),frame(width,newTask,true)));
   const frames=[...document.querySelectorAll('[data-composer-fixture]')].map(pane=>{
     const card=pane.querySelector('.noa-agent-input').getBoundingClientRect();
     const editor=getComputedStyle(pane.querySelector('textarea'));
     return [card.left-pane.getBoundingClientRect().left,card.top-pane.getBoundingClientRect().top,card.width,card.height,editor.fontSize,editor.lineHeight,editor.paddingTop,editor.paddingBottom];
   });
   composerParity&&=inside(document.querySelector('[data-composer-fixture]').getBoundingClientRect(),document.querySelector('.noa-agent-input').getBoundingClientRect())&&frames[0].every((value,i)=>newTask&&[3,6,7].includes(i)||(typeof value==="number"?Math.abs(value-frames[1][i])<.1:value===frames[1][i]));
   // A new Coding task opens with a two-line card, so only its height and padding differ from Personal.
   if(newTask)composerParity&&=frames[0][3]>frames[1][3]+40;
   if(!newTask)messageRailParity&&=[...document.querySelectorAll('[data-composer-fixture]')].every(pane=>{
     const card=pane.querySelector('.noa-agent-input').getBoundingClientRect();
     const row=pane.querySelector('[data-virtual-turn-id]').getBoundingClientRect();
     const bubble=pane.querySelector('[data-user-message-bubble]');
     const tail=parseFloat(getComputedStyle(bubble,'::after').right)||0;
     // Scrollbar gutters round to device pixels at fractional zoom.
     return Math.abs(row.left-card.left)<=1&&Math.abs(row.right-card.right)<=1&&Math.abs(bubble.getBoundingClientRect().right-tail-card.right)<=1;
   });
 }
 results.personalAndCodingShareComposerFrame=composerParity;
 results.personalAndCodingMessagesFollowComposerRail=messageRailParity;
 await renderFooter(660,false,{branch:undefined});
 const branchIcon=control('branch').querySelector('svg'), branchLeft=branchIcon.getBoundingClientRect().left;
 await renderFooter(660,false,{branch});
 results.branchIconStaysPutWhenLabelLoads=control('branch').querySelector('svg')===branchIcon&&Math.abs(branchIcon.getBoundingClientRect().left-branchLeft)<.1;
 await show(null);
 return results;
};
window.runChecks=async()=>{
 const results={};
 {
 let opened;
 const dispatch=id=>({...base,id,name:'mcp__personal_coding__coding_dispatch_task',output:JSON.stringify({ok:true,sessionId:id,project:'example'})});
 const turns=[{role:'assistant',id:'dispatch',streaming:false,blocks:[dispatch('ci'),dispatch('license'),dispatch('price'),{...dispatch('failed'),status:'error'},{kind:'text',text:'三个任务已经分别派发。'}]}];
 const tasks=status=>h('div',{style:{display:'flex',height:350,width:660}},h(ThemeInjector,{settings:defaultSettings}),h(PersonalThreads,{value:new Map([['ci',{title:'给 remem 和 quotabar 的 CI 加依赖安全扫描',status}],['license',{title:'给 agent-releases 和 video-ai-landscape 补许可证',lastReplyId:'reply'}],['price',{title:'修好 litellm-rs 的模型价格同步'}]])},h(MessageList,{turns,personalMode:true,busy:false,readingWidth:660,onOpenThread:id=>opened=id})));
 localStorage.setItem('noa-agent.read-reply:license','old');
 await show(tasks('running'));
 const row=id=>document.querySelector('[data-personal-thread="'+id+'"]');
 const running=!row('ci')?.textContent.includes('Running');
 await show(tasks('waiting'));
 row('license')?.click();
 const bubble=document.querySelector('.noa-personal-received');
 const threadsAboveBubble=!!bubble&&!!row('ci')&&(row('ci').compareDocumentPosition(bubble)&Node.DOCUMENT_POSITION_FOLLOWING)!==0;
 results.personalThreads=!!running&&threadsAboveBubble&&document.querySelectorAll('[data-personal-thread]').length===3&&row('ci').textContent.includes('Needs you')&&row('license').textContent.includes('New reply')&&opened==='license'&&row('price').textContent==='修好 litellm-rs 的模型价格同步';
 await show(null);
 }
 const canvas=document.createElement('canvas');canvas.width=180;canvas.height=64;const ctx=canvas.getContext('2d');ctx.fillStyle='#e5ece1';ctx.fillRect(0,0,180,64);ctx.fillStyle='#355d3d';ctx.font='16px system-ui';ctx.fillText('Local image loaded',14,37);const image=canvas.toDataURL();
 await show(h(Markdown,{text:'![Generated preview]('+image+')'}));await pause();
 results.dataImage=!!document.querySelector('img')?.naturalWidth;
 const composer=document.getElementById('composer');composer.focus();
 await show(h(PermissionCard,{permission,onAnswer(){}}));results.focusPreserved=document.activeElement===composer;

 let approvals=0;await show(h(PermissionCard,{permission,onAnswer(){approvals++}}));composer.focus();composer.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await pause();const typingSafe=approvals===0;const select=document.createElement('select');select.innerHTML='<option>Local</option>';document.body.append(select);select.focus();select.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));select.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await pause();const selectSafe=approvals===0;select.remove();const modal=document.createElement('dialog');document.body.append(modal);modal.showModal();document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await pause();const modalSafe=approvals===0;modal.close();modal.remove();document.body.tabIndex=-1;document.body.focus();document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await pause();results.approvalShortcut=typingSafe&&selectSafe&&modalSafe&&approvals===1;
 let draft;
 const question={...permission,requestId:'question',toolName:'AskUserQuestion',input:{questions:[{question:'Which checks?',header:'Checks',options:[{label:'All',description:'Run every check'}]}]}};
 await show(h(PermissionCard,{permission:question,onAnswer(){},onDraftChange:value=>draft=value}));
 setValue(document.querySelector('input[placeholder]'),'Renderer and history');await pause();
 await show(null);await show(h(PermissionCard,{permission:question,onAnswer(){},draft,onDraftChange:value=>draft=value}));
 results.questionDraft=document.querySelector('input[placeholder]')?.value==='Renderer and history';
 let formDraft;
 const request={requestId:'form',subtype:'elicitation',mcp_server_name:'Local data',message:'Choose a label',requested_schema:{properties:{label:{type:'string'}},required:['label']}};
 await show(h(ElicitationCard,{request,onAnswer(){},onDraftChange:value=>formDraft=value}));
 setValue(document.querySelector('input[name=label]'),'Keep this answer');document.querySelector('input[name=label]').dispatchEvent(new Event('change',{bubbles:true}));await pause();
 await show(null);await show(h(ElicitationCard,{request,onAnswer(){},draft:formDraft,onDraftChange:value=>formDraft=value}));
 results.elicitationDraft=document.querySelector('input[name=label]')?.value==='Keep this answer';
 const enumOptions=[{const:'east',title:'East location'},{const:'west',title:'West location'}];let enumAnswer;
 await show(h(ElicitationCard,{request:{...request,requested_schema:{properties:{location:{type:'string',oneOf:enumOptions},regions:{type:'array',items:{anyOf:enumOptions}}},required:['location','regions']}},onAnswer:(_id,_action,content)=>enumAnswer=content}));
 document.querySelector('select[name=location]').value='east';
 document.querySelector('select[name=regions] option[value=west]').selected=true;
 document.querySelector('form').requestSubmit();await pause();
 results.modernEnums=enumAnswer?.location==='east'&&enumAnswer?.regions?.join(',')==='west';
 const turns=Array.from({length:18},(_,i)=>[{role:'user',id:'u'+i,text:'Request '+i},{role:'assistant',id:'a'+i,streaming:false,blocks:[{kind:'text',done:true,text:('Response '+i+'\\n\\n').repeat(10)}]}]).flat();
 const transcript=()=>h('div',{style:{display:'flex',height:480}},h(MessageList,{turns,busy:false,readingWidth:800,sessionId:'scroll-check',cwd:'/fixture'}));
 await show(transcript());await pause(250);let scroller=document.querySelector('.noa-agent-scroll');scroller.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}));scroller.scrollTop=300;scroller.dispatchEvent(new Event('scroll'));await pause(250);const top=scroller.scrollTop;
 await show(null);await show(transcript());await pause(250);results.scrollRestored=Math.abs(document.querySelector('.noa-agent-scroll').scrollTop-top)<5;

 const slash=String.fromCharCode(92);const richMath='Inline '+slash+'(x^2'+slash+') and a fraction.\\n\\n$$\\n'+slash+'frac{a}{b} + '+slash+'sqrt{c}\\n$$';
 const fence=String.fromCharCode(96).repeat(3);const diagram=fence+'mermaid\\ngraph LR\\n  Events --> State --> Rendering\\n'+fence;
 const newline=String.fromCharCode(10);const longLine='x'.repeat(16385);
 await show(h(Markdown,{text:['# Heading','',fence+'json',longLine,fence,'','**Formatted**'].join(newline),streaming:true}));
 results.longLineMarkdown=document.querySelector('h1')?.textContent==='Heading'&&document.querySelector('strong')?.textContent==='Formatted'&&document.querySelector('pre code')?.textContent===longLine;
 await show(null);const brackets='['.repeat(100000);
 flushSync(()=>root.render(h(Markdown,{text:brackets})));
 let updateStart=performance.now();flushSync(()=>root.render(h(Markdown,{text:brackets})));const sameUpdateMs=performance.now()-updateStart;
 updateStart=performance.now();flushSync(()=>root.render(h(Markdown,{text:brackets+'x'})));const appendUpdateMs=performance.now()-updateStart;
 results.longLineUpdates=sameUpdateMs<1000&&appendUpdateMs<1000&&document.getElementById('root').textContent===brackets+'x';
 if(!results.longLineUpdates)results.longLineUpdateDiagnostics={sameUpdateMs,appendUpdateMs};
 let redactedState=initialState;const redactSend=message=>redactedState=reducer(redactedState,{type:'agent',message});
 const redactStream=event=>redactSend({type:'stream_event',parent_tool_use_id:null,event});
 redactStream({type:'message_start',message:{id:'redacted'}});
 for(const [index,block] of [{type:'redacted_thinking',data:'encrypted'},{type:'text',text:'Visible after hidden thinking'}].entries()){
  redactStream({type:'content_block_start',index,content_block:block});redactSend({type:'assistant',parent_tool_use_id:null,message:{id:'redacted',content:[block]}});redactStream({type:'content_block_stop',index});
 }
 redactStream({type:'message_stop'});
 await show(h('div',{style:{display:'flex',height:400}},h(MessageList,{turns:redactedState.turns,busy:false,readingWidth:800})));
 for(const deadline=performance.now()+5000;performance.now()<deadline&&document.querySelector('[data-response-content]')?.textContent!=='Visible after hidden thinking';)await pause(25);
 results.redactedThinking=document.querySelector('[data-response-content]')?.textContent==='Visible after hidden thinking'&&!document.body.textContent.includes('encrypted');
 if(!results.redactedThinking)results.redactedDiagnostics={text:document.querySelector('[data-response-content]')?.textContent,body:document.getElementById('root').textContent,turns:redactedState.turns};
 await show(h(Markdown,{text:richMath}));results.math=!!document.querySelector('.katex .mfrac')&&!!document.querySelector('.katex .sqrt');
 await show(h(Markdown,{text:diagram}));for(let i=0;i<80&&!document.querySelector('.noa-diagram svg')&&!document.body.textContent.includes('Diagram unavailable');i++)await pause(100);results.diagram=!!document.querySelector('.noa-diagram svg');
 let clipboard;
 Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{clipboard=items[0]},writeText:async text=>{clipboard={text}}}});
 const table='| File | State |\\n|---|---|\\n| renderer.tsx________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________ | complete |\\n| history.ts | complete |';
 await show(h(Markdown,{text:table}));document.querySelector('[aria-label="Copy table"]')?.click();await pause();results.tableCopy=!!clipboard?.types?.includes('text/html')&&(await (await clipboard.getType('text/plain')).text()).includes('File\\tState');
 const expand=[...document.querySelectorAll('button')].find(button=>button.getAttribute('aria-label')==='Expand table');expand?.click();await pause();results.tableExpand=!!document.querySelector('dialog[open] table');document.querySelector('[aria-label="Close preview"]')?.click();await pause();
 await show(h(Markdown,{text:fence+'html\\n<h1>Safe preview</h1><img src="https://noa-preview-test.invalid/pixel"><script>parent.__unsafePreview=true</script>\\n'+fence}));document.querySelector('[aria-label="Enable word wrap"]')?.click();await pause();results.codeWrap=document.querySelector('pre')?.style.whiteSpace==='pre-wrap';
 let frameLoaded=false,widgetSized=false,watching=false;const onWidgetMessage=e=>{if(typeof e.data?.noaWidgetHeight==='number'&&e.data.noaWidgetHeight>0)widgetSized=true};window.addEventListener('message',onWidgetMessage);const frameObserver=new MutationObserver(()=>{const frame=document.querySelector('iframe');if(frame&&!watching){watching=true;frame.addEventListener('load',()=>frameLoaded=true,{once:true})}});frameObserver.observe(document.getElementById('root'),{childList:true,subtree:true});[...document.querySelectorAll('button')].find(button=>button.textContent==='Preview')?.click();const frameDeadline=performance.now()+2000;while(!(frameLoaded&&widgetSized)&&performance.now()<frameDeadline)await new Promise(requestAnimationFrame);const preview=document.querySelector('iframe');results.codePreview=frameLoaded&&widgetSized&&!!preview&&preview.getAttribute('sandbox')==='allow-scripts'&&preview.getAttribute('src')==='/widget.html?fill'&&!window.__unsafePreview;frameObserver.disconnect();window.removeEventListener('message',onWidgetMessage);document.querySelector('[aria-label="Close preview"]')?.click();await pause();
 let opened;const comment='::code-comment{title="Handle empty results" body="Preserve **all** content blocks." file="/fixture/parser.ts" start=12 priority=2}';
 await show(h(OutputContext,{value:{cwd:'/fixture',onOpenFile:(path,line)=>opened={path,line}}},h(Markdown,{text:comment})));document.querySelector('[title="/fixture/parser.ts#L12"]')?.click();results.reviewComment=opened?.path==='parser.ts'&&opened?.line===12;
 let quoted;const reply=[{role:'assistant',id:'copy',streaming:false,blocks:[{kind:'text',done:true,text:'First **paragraph**.\\n\\nSecond paragraph. [source](/fixture/parser.ts)'}]}];
 await show(h('div',{style:{display:'flex',height:400}},h(MessageList,{turns:reply,cwd:'/fixture',onOpenFile(){},busy:false,readingWidth:800,onQuote:text=>quoted=text})));document.querySelector('[aria-label="Copy response"]')?.click();await pause();results.richCopy=!!clipboard?.types?.includes('text/html')&&(await (await clipboard.getType('text/html')).text()).includes('<strong>')&&(await (await clipboard.getType('text/plain')).text()).includes('\\n')&&(await (await clipboard.getType('text/plain')).text()).includes('source');
 const selected=document.querySelector('[data-response-content] p');if(selected){const range=document.createRange();range.selectNodeContents(selected);window.getSelection().removeAllRanges();window.getSelection().addRange(range);document.querySelector('.noa-agent-scroll').dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));await pause();[...document.querySelectorAll('button')].find(button=>button.textContent==='Quote selection')?.click();}results.quote=quoted==='First paragraph.';
 const wav=new Uint8Array(44+1600),view=new DataView(wav.buffer);const tag=(offset,text)=>[...text].forEach((c,i)=>wav[offset+i]=c.charCodeAt(0));tag(0,'RIFF');view.setUint32(4,wav.length-8,true);tag(8,'WAVE');tag(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,8000,true);view.setUint32(28,16000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);tag(36,'data');view.setUint32(40,1600,true);const audio='data:audio/wav;base64,'+btoa(String.fromCharCode(...wav));
 await show(h(Markdown,{text:'![Audio output]('+audio+')'}));for(let i=0;i<20&&!(document.querySelector('audio')?.readyState>0);i++)await pause();results.audio=Number.isFinite(document.querySelector('audio')?.duration);
 const oldSocket=window.WebSocket;let socket;class FixtureSocket{static OPEN=1;readyState=1;constructor(){socket=this;queueMicrotask(()=>this.onopen?.())}send(raw){const m=JSON.parse(raw);if(m.type==='control_request')queueMicrotask(()=>this.onmessage?.({data:JSON.stringify({kind:'agent',message:{type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{models:[],commands:[]}}}})}))}close(){this.readyState=3}}
 window.WebSocket=FixtureSocket;function AgentProbe(){const {state}=useAgent({cwd:'/fixture',runtimeId:'fixture',sessionKey:0});window.__agentState=state;return h('div',null,'Agent stream check')}
 await show(h(AgentProbe));const push=message=>socket.onmessage({data:JSON.stringify({kind:'agent',message})});push({type:'stream_event',parent_tool_use_id:null,event:{type:'message_start',message:{id:'live'}}});push({type:'stream_event',parent_tool_use_id:null,event:{type:'content_block_start',index:0,content_block:{type:'text'}}});for(let i=0;i<100;i++)push({type:'stream_event',parent_tool_use_id:null,event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'x'}}});push({type:'stream_event',parent_tool_use_id:null,event:{type:'message_stop'}});push({type:'result',subtype:'success',is_error:false,duration_ms:1});await pause();results.streamBatch=window.__agentState.turns[0]?.blocks[0]?.text.length===100&&!window.__agentState.busy;await show(null);window.WebSocket=oldSocket;

 const recording=new MediaRecorder(canvas.captureStream(5),{mimeType:'video/webm;codecs=vp8'});const chunks=[];recording.ondataavailable=e=>chunks.push(e.data);const recorded=new Promise(resolve=>recording.onstop=resolve);recording.start();for(let frame=0;frame<6;frame++){ctx.fillStyle=frame%2?'#355d3d':'#e5ece1';ctx.fillRect(frame*20,0,20,64);await pause(100)}recording.stop();await recorded;const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());const video='data:video/webm;base64,'+btoa(String.fromCharCode(...bytes));await show(h(Markdown,{text:'![Video output]('+video+')'}));for(let i=0;i<20&&!(document.querySelector('video')?.readyState>0);i++)await pause();results.video=!!document.querySelector('video')?.videoWidth;if(!results.video){const v=document.querySelector('video');results.videoDiagnostics={bytes:bytes.length,mime:recording.mimeType,visible:document.getElementById('root').textContent,error:v?.error?.message,readyState:v?.readyState,width:v?.videoWidth,source:v?.src?.slice(0,50)}};
 const nestedBlock={...base,id:'nested',name:'Agent',input:{description:'Nested agent'},output:'Nested tool output'};const leaf={id:'leaf',toolUseId:'nested',description:'Nested agent',status:'completed',turns:[{role:'assistant',id:'leaf-answer',streaming:false,blocks:[{kind:'text',done:true,text:'Nested child result'}]}]};const parent={id:'parent',toolUseId:'outer',description:'Parent agent',status:'completed',turns:[{role:'assistant',id:'child-call',streaming:false,blocks:[nestedBlock]}]};await show(h(ToolCard,{block:{...nestedBlock,id:'outer'},task:parent,tasks:[parent,leaf],defaultOpen:true}));document.querySelector('[data-subagent-id="parent"]')?.click();await pause();document.querySelector('[data-task-process] > button')?.click();await pause();document.querySelector('[data-subagent-id="leaf"]')?.click();await pause();results.nestedAgent=document.body.textContent.includes('Nested child result');
 let loads=0;const pageNode=full=>h('div',{style:{display:'flex',height:480}},h(MessageList,{turns:full?turns:turns.slice(-16),busy:false,readingWidth:800,sessionId:'page-check',cwd:'/fixture',historyBefore:full?0:20,onLoadEarlier(){loads++;root.render(pageNode(true))}}));await show(pageNode(false));await pause(200);scroller=document.querySelector('.noa-agent-scroll');scroller.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}));scroller.scrollTop=200;scroller.dispatchEvent(new Event('scroll'));await pause(200);const box=scroller.getBoundingClientRect();const anchor=[...document.querySelectorAll('[data-virtual-turn-id]')].find(row=>row.getBoundingClientRect().top>=box.top&&row.getBoundingClientRect().top<box.bottom);const anchorId=anchor?.dataset.virtualTurnId;const anchorTop=anchor?.getBoundingClientRect().top;[...document.querySelectorAll('button')].find(button=>button.textContent==='Load earlier messages')?.click();await pause(300);const shifted=[...document.querySelectorAll('[data-virtual-turn-id]')].find(row=>row.dataset.virtualTurnId===anchorId);results.historyPrepend=loads===1&&!!shifted&&Math.abs(shifted.getBoundingClientRect().top-anchorTop)<5;
 let state=reducer(initialState,{type:'user-sent',id:'u',text:'Inspect results'});
 const send=message=>state=reducer(state,{type:'agent',message});
 send({type:'assistant',parent_tool_use_id:null,message:{content:[{type:'tool_use',id:'mcp',name:'mcp__local__query',input:{}}]}});
 send({type:'user',parent_tool_use_id:null,message:{content:[{type:'tool_result',tool_use_id:'mcp',content:[]}]},tool_use_result:{structuredContent:{files:12,tests:'passed'},_meta:{cursor:'next'}}});
 send({type:'system',subtype:'hook_started',hook_id:'h',hook_name:'PreToolUse validation',hook_event:'PreToolUse'});
 send({type:'system',subtype:'hook_response',hook_id:'h',hook_name:'PreToolUse validation',hook_event:'PreToolUse',output:'Validation failed: missing project configuration',exit_code:1,outcome:'error'});
 const blocks=state.turns.flatMap(turn=>turn.role==='assistant'?turn.blocks:[]);
 await show(h('div',null,h(ToolCard,{block:blocks.find(b=>b.id==='mcp'),defaultOpen:true}),h(ToolCard,{block:base,defaultOpen:true}),h(ToolCard,{block:blocks.find(b=>b.name==='Hook')||{...base,name:'Hook',output:''},defaultOpen:true})));results.mcpVisible=document.getElementById('root').textContent.includes('files')&&document.getElementById('root').textContent.includes('Raw result');results.todoVisible=document.getElementById('root').textContent.includes('Inspect the conversation renderer')&&!!document.querySelector('[aria-label="in progress"]');results.hookVisible=document.getElementById('root').textContent.includes('Validation failed: missing project configuration');
 const panel=(title,node)=>h('section',{className:'fixture-panel'},h('h2',null,title),node);

 const sessionA='10000000-0000-4000-8000-000000000001',sessionB='10000000-0000-4000-8000-000000000002';const originalFetch=window.fetch;const originalSocket=window.WebSocket;let appSocket;let emptyLayoutHistory=false;
 window.fetch=async input=>{const url=new URL(String(input),window.location.href);let body={};if(url.pathname==='/api/info')body={cwd:'/fixture'};else if(url.pathname==='/api/projects')body=[{path:'/fixture',name:'Fixture',sources:['/fixture'],missing:false}];else if(url.pathname==='/api/sessions')body=[{id:sessionA,title:'Chat A',updatedAt:2},{id:sessionB,title:'Chat B',updatedAt:1}];else if(url.pathname==='/api/runs')body=[];else if(url.pathname==='/api/files')body={entries:[]};else if(url.pathname==='/api/grep')body={matches:[]};else if(url.pathname==='/api/changes')body={files:[],additions:0,deletions:0,branch:'main',isGit:true};return new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}})};
 class AppSocket{static OPEN=1;readyState=1;constructor(url){this.session=new URL(url).searchParams.get('resume')||sessionA;appSocket=this;queueMicrotask(()=>this.onopen?.())}emit(envelope){this.onmessage?.({data:JSON.stringify(envelope)})}send(raw){const m=JSON.parse(raw);if(m.type!=='control_request')return;queueMicrotask(()=>{if(m.request.subtype==='initialize'){this.emit({kind:'agent',message:{type:'system',subtype:'init',session_id:this.session,model:'fixture',permissionMode:'default'}});this.emit({kind:'history',items:emptyLayoutHistory?[]:[{kind:'user',id:'prompt-'+this.session,text:'Request '+this.session.slice(-1)},{kind:'agent',message:{type:'assistant',parent_tool_use_id:null,message:{content:[{type:'text',text:this.session===sessionA?'Reply A\\n\\n## Layout heading\\n\\nLayout paragraph.':'Reply B'}]}}}]});if(this.session===sessionA)this.emit({kind:'agent',message:{type:'control_request',request_id:'ask-A',request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',tool_use_id:'question',input:{questions:[{question:'Which checks?',header:'Checks',options:[{label:'All',description:'All checks'}]}]}}}})}this.emit({kind:'agent',message:{type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{models:[],commands:[],effective:{},sources:[],hooks:{items:[],restricted:false},totalTokens:0,maxTokens:200000,percentage:0,model:'fixture'}}}})})}close(){this.readyState=3}}
 localStorage.clear();history.replaceState(null,'','?resume='+sessionA);localStorage.setItem('noa-agent.current',JSON.stringify({cwd:'/fixture'}));window.WebSocket=AppSocket;await show(h(App));await pause(250);
 const clickLayoutButton=(selector,label)=>{const button=[...document.querySelectorAll(selector)].find(b=>b.textContent.trim()===label);if(!button)throw new Error('Layout button missing: '+label+'; available: '+[...document.querySelectorAll(selector)].map(b=>b.textContent.trim()).join('|'));button.click()};
 const measureReadingLayout=width=>{
   const response=document.querySelector('[data-response-content]'),input=document.querySelector('[aria-label="Task instruction"]');
   const column=response.closest('.noa-transcript-column'),scroll=document.querySelector('.noa-agent-scroll');
   const card=input.closest('.noa-agent-input').getBoundingClientRect();
   const bounds=response.getBoundingClientRect();
   const prose=response.querySelector('.noa-output-markdown p').getBoundingClientRect();
   const expectedContent=Math.min(width,scroll.clientWidth-24);
   const columnWidth=column.getBoundingClientRect().width,expectedColumn=expectedContent+16;
   const pane=scroll.getBoundingClientRect();
   const composerGapDelta=(card.left-pane.left)-(pane.right-card.right);
   const transcriptGapDelta=(bounds.left-pane.left)-(pane.right-bounds.right);
   const bubble=column.querySelector('[data-user-message-bubble]')?.getBoundingClientRect();
   const question=document.querySelector('form[aria-label="Agent needs your input"]')?.getBoundingClientRect();
   return {left:prose.left-card.left,right:bounds.right-card.right,columnWidth,expectedColumn,actual:bounds.width,expected:expectedContent,composerWidth:card.width,composerGapDelta,transcriptGapDelta,fits:response.scrollWidth<=response.clientWidth+1,bubbleAligned:!!bubble&&Math.abs(bubble.right-card.right)<1,questionAligned:!!question&&Math.abs(question.left-card.left)<=1.1&&Math.abs(question.right-card.right)<=1.1};
 };
 const matchesOutputWidth=m=>Math.abs(m.columnWidth-m.expectedColumn)<1&&Math.abs(m.actual-m.expected)<1&&Math.abs(m.composerWidth-m.expected)<1;
 let layoutAligned=true,widthPresets=true,ancillaryAligned=true,guttersEven=true;const layoutDiagnostics=[];
 for(const [width,label] of [[768,'Compact'],[960,'Comfortable'],[1280,'Wide']]){
  clickLayoutButton('button','Settings');await pause();
  clickLayoutButton('[aria-label="Settings"] nav button','Appearance');await pause();
  clickLayoutButton('[data-settings-label="Output width"] button',label);await pause();
  document.querySelector('[aria-label="Back to app"]').click();await pause();
  const shell=document.querySelector('.noa-app-shell');
  for(const viewportWidth of [1800,1100,800]){
   shell.style.width=viewportWidth+'px';await pause();
   const measured=measureReadingLayout(width);
   layoutAligned&&=Math.abs(measured.left)<1&&Math.abs(measured.right)<1&&measured.fits;
   widthPresets&&=matchesOutputWidth(measured)&&JSON.parse(localStorage.getItem('noa-agent.appearance')).maxWidth===width;
   ancillaryAligned&&=measured.bubbleAligned&&measured.questionAligned;
   guttersEven&&=Math.abs(measured.composerGapDelta)<=1.1&&Math.abs(measured.transcriptGapDelta)<=1;
   layoutDiagnostics.push({width,viewportWidth,...measured});
  }
  shell.style.removeProperty('width');
 }
 results.conversationColumnAlignment=layoutAligned;results.conversationWidthPresets=widthPresets;results.sentBubbleAndApprovalFollowComposer=ancillaryAligned;results.codingConversationHasEvenOuterGutters=guttersEven;
 const replyContent=document.querySelector('[data-response-content]');
 const replyShell=replyContent.closest('[data-response]');
 const rail=replyShell.closest('[data-virtual-turn-id]');
 const replyActions=replyShell.querySelector('.noa-message-actions');
 results.replyActionsStayOnTranscriptRail=!!rail&&!!replyActions&&Math.abs(replyActions.getBoundingClientRect().left-rail.getBoundingClientRect().left-parseFloat(getComputedStyle(replyActions).marginLeft))<1&&Math.abs(replyContent.getBoundingClientRect().left-rail.getBoundingClientRect().left)<1;
 const heading=document.querySelector('[data-response-content] h2');
 results.conversationHeadingSpacing=!!heading&&Math.abs(parseFloat(getComputedStyle(heading).marginTop)-24)<.1&&Math.abs(parseFloat(getComputedStyle(heading.nextElementSibling).marginTop)-8)<.1;
 results.conversationHeadingMetrics=!!heading&&getComputedStyle(heading).fontSize==='17px'&&getComputedStyle(heading).lineHeight==='27px';
 if(!layoutAligned||!widthPresets||!ancillaryAligned||!guttersEven)results.conversationLayoutDiagnostics=layoutDiagnostics;
 await show(null);await show(h(App));await pause(250);
 results.conversationWidthRestored=JSON.parse(localStorage.getItem('noa-agent.appearance')).maxWidth===1280&&matchesOutputWidth(measureReadingLayout(1280));
 let textSizeSettingsWork=true;
 for(const [label,px] of [['Small',14],['Large',17],['Medium',15]]){
  clickLayoutButton('button','Settings');await pause();
  clickLayoutButton('[aria-label="Settings"] nav button','Appearance');await pause();
  clickLayoutButton('[data-settings-label="Transcript text size"] button',label);await pause();
  document.querySelector('[aria-label="Back to app"]').click();await pause();
  const messageSizes=['[data-response-content] .noa-output-markdown','[data-user-message-bubble] > .noa-output-markdown','textarea[aria-label="Task instruction"]'].map(q=>getComputedStyle(document.querySelector(q)).fontSize);
  textSizeSettingsWork&&=messageSizes.every(size=>size===px+'px')&&JSON.parse(localStorage.getItem('noa-agent.appearance')).transcriptTextSize===label.toLowerCase();
 }
 results.transcriptSizeSettingsApplyToExistingCodingConversation=textSizeSettingsWork;

 const populatedInput=document.querySelector('[aria-label="Task instruction"]').getBoundingClientRect();
 emptyLayoutHistory=true;await show(null);await show(h(App));await pause(250);const emptyInput=document.querySelector('[aria-label="Task instruction"]').getBoundingClientRect();
 results.conversationInputStableOnFirstReply=Math.abs(populatedInput.left-emptyInput.left)<1&&Math.abs(populatedInput.width-emptyInput.width)<1;
 emptyLayoutHistory=false;await show(null);await show(h(App));await pause(250);
 const custom=document.querySelector('input[placeholder="Or enter your answer…"]');if(custom)setValue(custom,'Keep this session answer');const search=document.querySelector('[aria-label="Search tasks"]');if(search)setValue(search,'Chat');await pause(150);
 const instruction=document.querySelector('[aria-label="Task instruction"]');if(instruction){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(instruction,'Existing draft');instruction.dispatchEvent(new Event('input',{bubbles:true}))}await pause();const response=document.querySelector('[data-response-content] p');if(response){const range=document.createRange();range.selectNodeContents(response);window.getSelection().removeAllRanges();window.getSelection().addRange(range);document.querySelector('.noa-agent-scroll').dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));await pause();[...document.querySelectorAll('button')].find(button=>button.textContent==='Quote selection')?.click();await pause()}
 const quoteBeforeNavigation=document.querySelector('[aria-label="Task instruction"]')?.value;[...document.querySelectorAll('.noa-sidebar-tree-row')].find(row=>row.querySelector('.noa-marquee-content')?.textContent==='Chat B').click();await pause(200);const draftB=document.querySelector('[aria-label="Task instruction"]')?.value||'';[...document.querySelectorAll('.noa-sidebar-tree-row')].find(row=>row.querySelector('.noa-marquee-content')?.textContent==='Chat A').click();await pause(200);results.appDraftRoundTrip=document.querySelector('input[placeholder="Or enter your answer…"]')?.value==='Keep this session answer';let draftA=document.querySelector('[aria-label="Task instruction"]')?.value||'';results.quoteSessionScope=!draftB.includes('Reply A')&&(draftA.match(/> Reply A/g)||[]).length===1;
 appSocket.onclose?.({});await pause();const reconnectButton=[...document.querySelectorAll('[data-error-card] button')].find(button=>button.textContent==='Retry');results.stoppedCardOffersRetry=!!reconnectButton;reconnectButton?.click();await pause(200);draftA=document.querySelector('[aria-label="Task instruction"]')?.value||'';results.quoteConsumed=(draftA.match(/> Reply A/g)||[]).length===1;if(!results.quoteSessionScope||!results.quoteConsumed)results.quoteDiagnostics={before:quoteBeforeNavigation,a:draftA,b:draftB,response:response?.textContent,selectionButton:!![...document.querySelectorAll('button')].find(button=>button.textContent==='Quote selection')};
 document.querySelector('[aria-label="Search"]').click();for(const deadline=performance.now()+1500;performance.now()<deadline&&!document.querySelector('dialog[aria-label="Search Noa"][open]');)await pause(25);const searchOpened=!!document.querySelector('dialog[aria-label="Search Noa"][open]');
 window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',metaKey:true,bubbles:true}));await pause();const searchClosed=!document.querySelector('dialog[aria-label="Search Noa"][open]');
 window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',metaKey:true,bubbles:true}));await pause();const searchBox=document.querySelector('dialog[aria-label="Search Noa"] input');results.searchShortcut=searchOpened&&searchClosed&&document.activeElement===searchBox;
 setValue(searchBox,'Chat B');await pause(200);searchBox.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await pause(200);results.searchTaskNavigation=JSON.parse(localStorage.getItem('noa-agent.current')||'null')?.resume===sessionB&&!document.querySelector('dialog[aria-label="Search Noa"][open]');
 await show(null);window.fetch=originalFetch;window.WebSocket=originalSocket;
 let startupSocket;const startupRequests=[];
 class StartupSocket{static OPEN=1;readyState=1;constructor(){startupSocket=this;queueMicrotask(()=>this.onopen?.())}send(raw){startupRequests.push(JSON.parse(raw))}reply(subtype,response={}){const request=startupRequests.findLast(item=>item.request?.subtype===subtype);this.onmessage?.({data:JSON.stringify({kind:'agent',message:{type:'control_response',response:{subtype:'success',request_id:request.request_id,response}}})})}close(){this.readyState=3}}
 function StartupProbe({cwd='/startup',runtimeId='startup'}={}){window.__startupAgent=useAgent({cwd,runtimeId,sessionKey:0});return null}
 window.WebSocket=StartupSocket;await show(h(StartupProbe));startupSocket.reply('initialize',{models:[],commands:[]});await pause();
 results.startupRequestOrder=startupRequests[1]?.request.subtype==='get_settings'&&startupRequests[2]?.request.subtype==='get_context_usage';
 results.startupContextSummary=startupRequests.find(item=>item.request?.subtype==='get_context_usage')?.request.detail==='summary';
 results.startupWaitsForSettings=window.__startupAgent.state.connection==='connecting';startupSocket.reply('get_settings',{applied:{model:'fixture-model'},effective:{permissions:{defaultMode:'plan'}}});await pause();results.startupSettingsReady=window.__startupAgent.state.connection==='ready'&&window.__startupAgent.state.model==='fixture-model'&&window.__startupAgent.state.permissionMode==='plan';
 window.__startupAgent.refreshContext();window.__startupAgent.refreshContext();await pause();results.contextUpgradeWaits=startupRequests.filter(item=>item.request?.subtype==='get_context_usage').length===1;
 startupSocket.onmessage({data:JSON.stringify({kind:'agent',message:{type:'result',subtype:'success',duration_ms:1}})});await pause();
 startupSocket.reply('get_context_usage',{});await pause();results.contextUpgradeRetained=startupRequests.filter(item=>item.request?.subtype==='get_context_usage').length===2&&startupRequests.findLast(item=>item.request?.subtype==='get_context_usage')?.request.detail==='full';
 startupSocket.reply('get_context_usage',{});await pause();results.contextUpgradeSettled=startupRequests.filter(item=>item.request?.subtype==='get_context_usage').length===2;
 window.__startupAgent.refreshContext();await pause();results.explicitContextFull=startupRequests.findLast(item=>item.request?.subtype==='get_context_usage')?.request.detail==='full';await show(null);window.WebSocket=originalSocket;
 localStorage.setItem('noa-agent.modelPreview:/startup',JSON.stringify({models:[{value:'opus',displayName:'Opus 5.5',description:'',supportsEffort:true,supportedEffortLevels:['low','medium','high']},{value:'haiku',displayName:'Haiku 5.5',description:''}],model:'opus',effort:'medium',permissionMode:'auto'}));
 startupRequests.length=0;window.WebSocket=StartupSocket;await show(h(StartupProbe));
 results.startupModelImmediatelyAvailable=window.__startupAgent.state.model==='opus'&&window.__startupAgent.state.models.length===2&&window.__startupAgent.state.effort==='medium'&&window.__startupAgent.state.connection==='connecting';
 results.startupPermissionImmediatelyAvailable=window.__startupAgent.state.permissionMode==='auto';
 window.__startupAgent.setPermissionMode('plan');
 window.__startupAgent.setModel('haiku');window.__startupAgent.setModel('opus');window.__startupAgent.setEffort('high');await pause();
 results.startupSelectionDeferred=!startupRequests.some(item=>['set_model','apply_flag_settings'].includes(item.request?.subtype))&&window.__startupAgent.state.effort==='high';
 startupSocket.reply('initialize',{models:[{value:'opus',displayName:'Opus 5.5',description:''}],commands:[]});await pause();startupSocket.reply('get_settings',{applied:{model:'haiku',effort:'low'}});await pause();
 results.startupSelectionApplied=startupRequests.filter(item=>item.request?.subtype==='set_model').length===1&&startupRequests.find(item=>item.request?.subtype==='set_model')?.request.model==='opus'&&startupRequests.find(item=>item.request?.subtype==='apply_flag_settings')?.request.settings.effortLevel==='high'&&window.__startupAgent.state.model==='opus'&&window.__startupAgent.state.effort==='high';
 results.startupPermissionApplied=window.__startupAgent.state.permissionMode==='plan'&&startupRequests.filter(item=>item.request?.subtype==='set_permission_mode').length===1&&startupRequests.find(item=>item.request?.subtype==='set_permission_mode')?.request.mode==='plan';
 const otherPreview={models:[{value:'haiku',displayName:'Haiku 5.5',description:''}],model:'haiku',effort:'low'};
 localStorage.setItem('noa-agent.modelPreview:/other-startup',JSON.stringify(otherPreview));
 await show(h(StartupProbe,{cwd:'/other-startup',runtimeId:'other-startup'}));
 results.projectSwitchPreservesModelCache=localStorage.getItem('noa-agent.modelPreview:/other-startup')===JSON.stringify(otherPreview);
 results.projectSwitchRestoresOwnModel=window.__startupAgent.state.model==='haiku'&&window.__startupAgent.state.effort==='low'&&window.__startupAgent.state.connection==='connecting';

 await show(null);window.WebSocket=originalSocket;
 const pinId='10000000-0000-4000-8000-000000000003';let releaseSlowProject;
 localStorage.clear();history.replaceState(null,'','?resume='+pinId);localStorage.setItem('noa-agent.current',JSON.stringify({cwd:'/fixture'}));localStorage.setItem('noa-agent.sessionPrefs',JSON.stringify({pinned:{'/fixture':{[pinId]:true}},pinnedOrder:[pinId],order:{'/fixture':[pinId]},projects:[]}));
 window.fetch=async input=>{const url=new URL(String(input),location.href);let body={};if(url.pathname==='/api/info')body={cwd:'/fixture'};else if(url.pathname==='/api/projects')body=[{path:'/fixture',name:'Fixture',sources:['/fixture'],missing:false},{path:'/slow',name:'Slow',sources:['/slow'],missing:false}];else if(url.pathname==='/api/runs')body=[{cwd:'/fixture',sessionId:pinId,title:'RUN_ONLY',busy:true,waiting:false,queued:0}];else if(url.pathname==='/api/sessions'){if(url.searchParams.get('cwd')==='/slow')await new Promise(resolve=>{releaseSlowProject=resolve});body=[]}else if(url.pathname==='/api/changes')body={files:[],additions:0,deletions:0,branch:'main',isGit:true};else if(url.pathname==='/api/files')body={entries:[]};else if(url.pathname==='/api/worktree')body={origin:null};return Response.json(body)};
 window.WebSocket=AppSocket;await show(h(App));await pause(200);const pinnedRun=()=>{const prefs=JSON.parse(localStorage.getItem('noa-agent.sessionPrefs'));return prefs?.pinned['/fixture']?.[pinId]&&prefs.pinnedOrder.includes(pinId)};
 results.runningSessionPinDuringLoad=!!releaseSlowProject&&!!pinnedRun()&&document.body.textContent.includes('RUN_ONLY');releaseSlowProject?.();await pause(200);results.runningSessionPinAfterLoad=!!pinnedRun()&&document.body.textContent.includes('RUN_ONLY');await show(null);window.fetch=originalFetch;window.WebSocket=originalSocket;
 let locationSent;
 await show(h(Composer,{connection:'ready',busy:false,models:[],commands:[],onSend:content=>{locationSent=content;return true},onCommand:noop,onInterrupt:noop,onModel:noop,onMode:noop,draftKey:'location-fixture',onEffort:noop,cwd:'/fixture',projects:[],onProject:noop,onBranchChange:noop,onWorktree:async()=>{},onFiles:noop,newTask:true}));
 const envButton=document.querySelector('button[aria-label="Configure local environment"]');
 results.workLocationStaticLabel=!!envButton&&!document.querySelector('[aria-label="Work in"]');
 const locationDraft=document.querySelector('[aria-label="Task instruction"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(locationDraft,'Run locally');locationDraft.dispatchEvent(new Event('input',{bubbles:true}));await pause();
 locationDraft.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await pause();results.workLocationSend=locationSent==='Run locally';

 await show(h(Composer,previewProps));await show(null);await show(h(Composer,{...previewProps,connection:'connecting',models:[],model:undefined}));let modelPreview=document.querySelector('[aria-label="Model and reasoning effort"]');results.modelPreviewRestored=modelPreview?.textContent==='Cached model'&&modelPreview.disabled;
 await show(h(Composer,{...previewProps,connection:'connecting'}));const startupPicker=document.querySelector('[aria-label="Model and reasoning effort"]');startupPicker.click();await pause();results.startupModelPickerInteractive=!startupPicker.disabled&&document.body.textContent.includes('Select model');
 await show(h(Composer,{...previewProps,connection:'connecting',mode:'auto'}));const permissionPicker=document.querySelector('button[aria-label="Auto"]');permissionPicker?.click();await pause();results.startupPermissionPickerInteractive=!!permissionPicker&&!permissionPicker.disabled&&document.body.textContent.includes('Permissions · this session');
 await show(h(Composer,{...previewProps,connection:'connecting',models:[],model:undefined,cwd:'/different-project'}));results.modelPreviewProjectScoped=document.querySelector('[aria-label="Model and reasoning effort"]')?.textContent==='Model';
 await show(h(Composer,{...previewProps,models:[{value:'new',displayName:'Actual model',description:''}],model:'new'}));results.modelPreviewReconciled=document.querySelector('[aria-label="Model and reasoning effort"]')?.textContent==='Actual model'&&localStorage.getItem('noa-agent.modelLabel:/preview')==='Actual model';

 Object.assign(results, await window.runFooterChecks());

 const bubbleText='alpha beta gamma delta epsilon zeta '.repeat(5)+'end';
 const bubbleFixture=(size,width=620)=>h('div',{style:{width,display:'flex',height:320}},h(ThemeInjector,{settings:{...defaultSettings,appearance:{...defaultSettings.appearance,uiFontSize:size}}}),h(MessageList,{turns:[{role:'user',id:'bubble-fit',text:bubbleText}],busy:false,cwd:'/fixture',readingWidth:800}));
 const bubbleLines=el=>{const walk=document.createTreeWalker(el.querySelector('.noa-output-markdown'),NodeFilter.SHOW_TEXT);const range=document.createRange();let node,rects=[];while(node=walk.nextNode()){range.selectNodeContents(node);rects.push(...[...range.getClientRects()].filter(r=>r.width>0))}return rects};
 let bubble,shrank=false,wrapPreserved=true;
 for(const width of [560,590,620,650,680]){
  await show(bubbleFixture(14,width));await pause();
  bubble=document.querySelector('[data-user-message-bubble]');
  const fitted=bubble.getBoundingClientRect().width,fittedLines=bubbleLines(bubble).map(r=>r.width),fitWidth=bubble.style.maxWidth;
  bubble.style.maxWidth='85%';
  const natural=bubble.getBoundingClientRect().width,naturalLines=bubbleLines(bubble).map(r=>r.width);
  bubble.style.maxWidth=fitWidth;
  shrank||=fitted<natural-.5;
  wrapPreserved&&=fitted<=natural+.5&&fittedLines.length===naturalLines.length&&fittedLines.every((w,i)=>Math.abs(w-naturalLines[i])<=.5);
 }
 results.userBubbleShrinksWithoutRewrap=shrank&&wrapPreserved;
 results.userBubbleMatchesReferenceShape=getComputedStyle(bubble).padding==='12px 16px'&&getComputedStyle(bubble).borderRadius==='12px';
 let fontSteps=true;for(const size of [13,14,15]){await show(bubbleFixture(size));await pause();bubble=document.querySelector('[data-user-message-bubble]');const content=bubble.querySelector('.noa-output-markdown');const cs=getComputedStyle(content);fontSteps&&=cs.fontSize==='15px'&&cs.lineHeight==='24px'&&bubble.scrollWidth<=bubble.clientWidth+1}results.codingBubbleIndependentOfUiFontScale=fontSteps;
 await show(bubbleFixture(13,360));await pause();bubble=document.querySelector('[data-user-message-bubble]');results.userBubbleRefitsOnResize=bubble.getBoundingClientRect().width<=bubble.parentElement.clientWidth*.85+1&&bubble.scrollWidth<=bubble.clientWidth+1;
 const longPrompt=Array.from({length:30},(_,index)=>'Prompt line '+index).join('\\n');
 await show(h('div',{style:{display:'flex',height:420}},h(ThemeInjector,{settings:defaultSettings}),h(MessageList,{turns:[{role:'user',id:'bubble-fold-check',text:longPrompt}],busy:false,cwd:'/fixture',readingWidth:800})));
 const foldBubble=document.querySelector('[data-user-message-bubble]');
 const folded=foldBubble?.querySelector('.noa-user-message-clamped');
 const showMore=foldBubble?.querySelector('button[aria-expanded="false"]');
 const matchesFold=!!showMore&&!!folded&&getComputedStyle(folded).maxHeight==='300px'&&folded.clientHeight===300;
 showMore?.click();await pause();
 const expanded=foldBubble?.querySelector('.noa-output-markdown');
 const showLess=foldBubble?.querySelector('button[aria-expanded="true"]');
 const canExpand=!!showLess&&!!expanded&&getComputedStyle(expanded).maxHeight==='none'&&expanded.clientHeight>300;
 showLess?.click();await pause();
 results.userBubbleFoldsAtReferenceHeight=matchesFold&&canExpand&&!!foldBubble?.querySelector('.noa-user-message-clamped');
 const paragraphs='The first paragraph sets the context.\\n\\n**The second paragraph** gives a short answer. 中文也保持同样的行距。';
 const proseFixture=(personalMode=false)=>h('div',{style:{display:'flex',height:380,width:660}},h(ThemeInjector,{settings:defaultSettings}),h(MessageList,{turns:[{role:'user',id:'prose-user',text:paragraphs},{role:'assistant',id:'prose-assistant',streaming:false,blocks:[{kind:'text',text:paragraphs,done:true}]}],busy:false,cwd:'/fixture',readingWidth:800,personalMode}));
 await show(proseFixture());
 const codingProse=[document.querySelector('[data-user-message-bubble] > .noa-output-markdown'),document.querySelector('.noa-response-text > .noa-output-markdown')];
 results.codingProseRhythm=codingProse.every(node=>{
  if(!node)return false;
  const ps=[...node.querySelectorAll(':scope > p')],style=getComputedStyle(node);
  return ps.length===2&&style.fontSize==='15px'&&style.lineHeight==='24px'&&Math.abs(ps[1].getBoundingClientRect().top-ps[0].getBoundingClientRect().bottom-11.25)<.1;
 });
 results.codingProseFontUnchanged=codingProse.every(node=>node&&getComputedStyle(node).fontFamily===getComputedStyle(document.body).fontFamily&&getComputedStyle(node.querySelector('strong')).fontWeight==='600'&&getComputedStyle(node).webkitFontSmoothing==='antialiased');
 results.codingProseDisablesFontSynthesis=codingProse.every(node=>node&&getComputedStyle(node).fontSynthesis==='none'&&getComputedStyle(node.querySelector('strong')).fontSynthesis==='none');
 let settingsFollowTier=true;
 for(const [transcriptTextSize,size] of [['small',14],['medium',15],['large',17]]){
  const fixtureSettings={...defaultSettings,appearance:{...defaultSettings.appearance,transcriptTextSize}};
  await show(h('div',{style:{display:'flex',height:320}},h(ThemeInjector,{settings:fixtureSettings}),h(MessageList,{turns:[{role:'user',id:'tier-fixed-user',text:'Body'},{role:'assistant',id:'tier-fixed-assistant',streaming:false,blocks:[{kind:'text',text:'Reply',done:true}]}],busy:false,cwd:'/fixture',readingWidth:768}),h('textarea',{className:'noa-composer-editor-text'})));
  const rendered=[...document.querySelectorAll('.noa-output-markdown,textarea.noa-composer-editor-text')];
  settingsFollowTier&&=rendered.length===3&&rendered.every(el=>getComputedStyle(el).fontSize===size+'px');
 }
 results.codingProseAndInputFollowTranscriptSize=settingsFollowTier;
 const draftText=['alpha beta gamma','second line','third line','fourth line'].join(String.fromCharCode(10));
 const editableSizeFixture=(tier,width)=>h('div',{style:{width}},h(ThemeInjector,{settings:{...defaultSettings,appearance:{...defaultSettings.appearance,transcriptTextSize:tier}}}),h(Composer,{...previewProps,draftKey:'font-resize-draft-'+width}));
 let draftResizes=true;
 for(const width of [320,560]){
  await show(editableSizeFixture('small',width));
  const field=document.querySelector('textarea[aria-label="Task instruction"]');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,draftText);
  field.dispatchEvent(new Event('input',{bubbles:true}));await pause();
  field.focus();field.setSelectionRange(7,12);
  const smallHeight=field.clientHeight;
  await show(editableSizeFixture('large',width));
  draftResizes&&=field.clientHeight>smallHeight&&field.scrollHeight-field.clientHeight<=1&&field.selectionStart===7&&field.selectionEnd===12&&field.value===draftText;
  await show(editableSizeFixture('small',width));
  draftResizes&&=Math.abs(field.clientHeight-smallHeight)<=1&&field.selectionStart===7&&field.selectionEnd===12&&field.value===draftText;
 }
 results.existingDraftRefitsWhenTextSizeChanges=draftResizes;

 await show(proseFixture());
 codingProse.splice(0,codingProse.length,document.querySelector('[data-user-message-bubble] > .noa-output-markdown'),document.querySelector('.noa-response-text > .noa-output-markdown'));
 const originalLang=document.documentElement.lang;
 results.englishAppProseLeading=originalLang==='en'&&codingProse.every(node=>node&&getComputedStyle(node).lineHeight==='24px');
 document.documentElement.lang='zh-CN';await pause();
 results.codingProseCjkLeading=codingProse.every(node=>node&&getComputedStyle(node).lineHeight==='24px');
 document.documentElement.lang=originalLang;
 results.codingProseNeutralInk=codingProse.every(node=>node&&getComputedStyle(node).color===(document.documentElement.dataset.theme==='dark'?'rgba(255, 255, 255, 0.93)':'rgba(0, 0, 0, 0.9)'));
 if(navigator.platform.includes('Mac')){
  const italicFace={family:'Arial',fullName:'Arial Italic',postscriptName:'Arial-ItalicMT',style:'Italic'};
  const italicSettings={...defaultSettings,appearance:{...defaultSettings.appearance,fonts:{...defaultSettings.appearance.fonts,content:'Arial',contentFace:italicFace}}};
  await show(h('div',null,h(ThemeInjector,{settings:italicSettings}),h(MessageList,{turns:[{role:'assistant',id:'font-check',streaming:false,blocks:[{kind:'text',text:'Regular **strong**',done:true}]}],busy:false,cwd:'/fixture',readingWidth:800})));
  const strong=document.querySelector('.noa-output-markdown strong');
  const strongStyle=getComputedStyle(strong);
  const loaded=await document.fonts.load('600 15px "noa-face-Arial-ItalicMT"','strong').catch(()=>[]);
  results.customItalicUsesRealBold=strongStyle.fontFamily.includes('noa-face-Arial-ItalicMT')&&strongStyle.fontSynthesis==='none'&&loaded.some(face=>face.weight==='600'&&face.status==='loaded');
 }
 await show(proseFixture(true));
 const personalText=document.querySelector('[data-user-message-bubble] > .noa-output-markdown');
 results.personalProseSizeUnchanged=getComputedStyle(personalText).fontSize==='14px';
 const synthesisTargets=[document.documentElement,document.body,document.querySelector('#composer'),personalText];
 results.fontSynthesisDisabledAcrossApp=synthesisTargets.every(node=>node&&getComputedStyle(node).fontSynthesis==='none');
 document.documentElement.dataset.platformLinux='true';
 results.linuxSynthesizesWeightOnly=synthesisTargets.every(node=>node&&getComputedStyle(node).fontSynthesis==='weight');
 delete document.documentElement.dataset.platformLinux;

 await show(h(ToolCard,{block:{kind:'tool',id:'write-check',name:'Write',input:{file_path:'/fixture/example.ts',content:'const answer: number = 42'},partialJson:'',status:'done'},defaultOpen:true}));results.writePreviewHighlighted=!!document.querySelector('.hljs-keyword');
 await show(h('div',{style:{display:'flex',height:400}},h(MessageList,{turns:[{role:'assistant',id:'thought-check',streaming:false,blocks:[{kind:'thinking',text:'THOUGHT_DETAIL',done:true},{kind:'text',text:'Answer',done:true}]}],busy:false,cwd:'/fixture',readingWidth:800})));
 const dividerAligned=()=>{
  const divider=document.querySelector('[data-work-divider]');
  const prose=document.querySelector('[data-response-content]');
  const line=divider?.lastElementChild?.getBoundingClientRect();
  const label=divider?.firstElementChild?.getBoundingClientRect();
  const content=prose?.getBoundingClientRect();
  return !!line&&!!label&&!!content&&Math.abs(line.left-content.left)<1&&Math.abs(line.right-content.right)<1&&Math.abs(label.left-content.left)<1;
 };
 const collapsedDivider=document.querySelector('[data-work-divider][aria-expanded="false"]');
 const alignsCollapsed=!!collapsedDivider&&dividerAligned();
 collapsedDivider?.click();await pause();
 results.activityDividerAlignsWithProse=alignsCollapsed&&!!document.querySelector('[data-work-divider][aria-expanded="true"]')&&dividerAligned();
 [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Thought')?.click();await pause();results.completedThoughtVisible=document.body.textContent.includes('THOUGHT_DETAIL');
 const focusBlocks=[{kind:'text',text:'Intermediate narration',done:true},{kind:'thinking',text:'Reasoning detail',done:true},{kind:'tool',id:'focus-tool',name:'Bash',input:{command:'echo fixture'},partialJson:'',status:'done'},{kind:'text',text:'Finished answer',done:true}];
 const modeFixture=(transcriptView,busy=false)=>h('div',{style:{display:'flex',height:420}},h(MessageList,{turns:[{role:'user',id:'view-prompt',text:'User request'},{role:'assistant',id:'view-answer',streaming:busy,startedAt:Date.now()-4000,blocks:focusBlocks}],busy,transcriptView,cwd:'/fixture',readingWidth:768}));
 await show(modeFixture('focus',true));
 results.focusSummarizesLiveWork=document.body.textContent.includes('Working')&&!document.body.textContent.includes('Intermediate narration')&&!document.body.textContent.includes('Finished answer');
 await show(modeFixture('focus'));
 results.focusShowsFinalAnswerAndSummary=document.body.textContent.includes('User request')&&document.body.textContent.includes('Finished answer')&&!document.body.textContent.includes('Intermediate narration')&&!document.body.textContent.includes('Reasoning detail')&&document.querySelectorAll('[data-focus-transcript] [data-work-divider]').length===1;
 await show(modeFixture('thinking'));
 results.thinkingShowsReasoning=document.body.textContent.includes('Reasoning detail')&&document.body.textContent.includes('Finished answer');
 await show(modeFixture('verbose'));
 results.verboseShowsIntermediateNarration=document.body.textContent.includes('Intermediate narration')&&document.body.textContent.includes('Finished answer');
 await show(modeFixture('normal'));
 results.normalFoldsIntermediateActivity=!!document.querySelector('[data-work-divider][aria-expanded="false"]')&&!document.body.textContent.includes('Intermediate narration')&&document.body.textContent.includes('Finished answer');
 await show(h('div',{style:{display:'flex',height:400}},h(MessageList,{turns:[{role:'assistant',id:'focus-error',streaming:false,error:'Fixture rate limit reached',blocks:[]}],busy:false,transcriptView:'focus',cwd:'/fixture',readingWidth:768,onRetry(){}})));
 results.focusPreservesTurnErrors=document.querySelector('[data-focus-transcript] [role="alert"]')?.textContent.includes('Fixture rate limit reached')===true;
 const testChanges={files:[{path:'/fixture/example.ts',additions:2,deletions:1}],additions:2,deletions:1,turnIndex:1};
 const railsFixture=(readingWidth,width)=>h('div',{style:{display:'flex',height:490,width}},h(MessageList,{turns:[{role:'user',id:'rail-prompt',text:'Apply an edit.'},{role:'assistant',id:'rail-answer',streaming:false,blocks:[{kind:'tool',id:'rail-bash',name:'Bash',input:{command:'echo fixture'},partialJson:'',status:'done'},{kind:'text',text:'Finished.',done:true}],diff:testChanges}],busy:false,transcriptView:'verbose',cwd:'/fixture',readingWidth,onTurnDiff(){}}));
 let cardsAligned=true;const cardDiagnostics=[];
 for(const readingWidth of [768,960,1280])for(const width of [460,1500]){
  await show(railsFixture(readingWidth,width));
  const content=document.querySelector('[data-response-content]')?.getBoundingClientRect();
  const expected=Math.min(readingWidth,document.querySelector('.noa-agent-scroll').clientWidth-24);
  const cards=[...document.querySelectorAll('.noa-turn-diff-card, [data-work-activity]')].map(node=>node.getBoundingClientRect());
  const tool=document.querySelector('[data-tool-activity="rail-bash"] > button')?.getBoundingClientRect();
  cardsAligned&&=!!content&&Math.abs(content.width-expected)<1&&cards.length===2&&cards.every(r=>Math.abs(r.left-content.left)<1&&Math.abs(r.right-content.right)<1)&&!!tool&&tool.left>=content.left&&Math.abs(content.right-tool.right-4)<1;
  cardDiagnostics.push({readingWidth,width,expected,content:content?.toJSON(),cards:cards.map(r=>r.toJSON()),tool:tool?.toJSON()});
 }
 results.toolAndDiffCardsFollowTranscript=cardsAligned;
 if(!cardsAligned)results.componentRailDiagnostics=cardDiagnostics;
 const savedPreset=document.documentElement.dataset.appearancePreset;
 document.documentElement.dataset.appearancePreset='system7';
 let classicAligned=true;
 for(const readingWidth of [768,960,1280]){
  for(const width of [460,1500]){
   await show(railsFixture(readingWidth,width));
   const scroll=document.querySelector('.noa-agent-scroll');
   const prose=document.querySelector('[data-response-content]')?.getBoundingClientRect();
   const cards=[...document.querySelectorAll('.noa-turn-diff-card, [data-work-activity]')].map(node=>node.getBoundingClientRect());
   classicAligned&&=!!prose&&cards.length===2&&Math.abs(prose.width-Math.min(readingWidth,scroll.clientWidth-24))<1&&cards.every(r=>Math.abs(r.left-prose.left)<1&&Math.abs(r.right-prose.right)<1);
  }
 }
 results.system7UsesSharedConversationRail=classicAligned;
 if(savedPreset===undefined)delete document.documentElement.dataset.appearancePreset;
 else document.documentElement.dataset.appearancePreset=savedPreset;
 // Personal profile: compact overview, then progressive disclosure for memory.
 const profileFetch=window.fetch, files=['identity','soul','user','memory'].map(key=>({key,path:'/profile/'+key+'.md',revision:'v1',content:key==='identity'?'# Identity\\nName: Test Agent\\nVibe: Concise':key==='memory'?'Memory index body':'Fixture '+key,modifiedAt:100000,topics:key==='memory'?[{name:'project_notes.md',modifiedAt:100000}]:undefined}));
 let resetRequests=0, sentImport='', openedSchedule=0;
 const oldDesktop=window.noaDesktop, loginCalls=[];
 window.noaDesktop={...oldDesktop,logins:async request=>{
  loginCalls.push(request.action);return {logins:[]};
 }};
 const localAccess={read:'ask',write:'ask',allowedActions:[]};
 const fixtureActivity=[
   {title:'Fixture action',at:100000,outcome:'approved',detail:'Long details stay inside this row until expanded.'},
   {title:'Read a file?',at:99999,outcome:'auto',sessionId:'one',detail:'First fixture read'},
   {title:'Read a file?',at:99998,outcome:'auto',sessionId:'one',detail:'Second fixture read'},
   {title:'Read a file?',at:99997,outcome:'approved',sessionId:'one',detail:'Manually approved'},
   {title:'Read a file?',at:99996,outcome:'auto',sessionId:'two'},
   {title:'Read a file?',at:99995,outcome:'auto',sessionId:'three'},
   ...Array.from({length:8},(_,i)=>({title:'Posted to Briefings',outcome:'sent',at:99994-i})),
 ];
 const fixtureConnectors={platform:'darwin',mac:{calendar:localAccess,reminders:localAccess,notes:localAccess,mail:{read:'ask',draft:'ask',allowedActions:[]},messages:{read:'ask',send:'ask',allowedActions:[]},contacts:{read:'ask',allowedActions:[]},obsidian:{...localAccess,vaultPath:''}},mcpServers:[],browserSites:[],interactSites:[],networkHosts:[],webRead:'allow',scheduleActions:[],toolAccess:{}};

 window.fetch=async(input,opts)=>{
  const url=new URL(String(input),location.href);
  let body=[];
  if(url.pathname==='/api/memory'){
   if(opts?.method==='POST'&&JSON.parse(opts.body??'{}').action==='reset'){resetRequests++;body={ok:true}}
   else if(url.searchParams.has('q'))body=[{name:'project_notes.md',matches:['Found fixture topic']}];
   else if(url.searchParams.has('file'))body={...files[3],name:'project_notes.md',path:'/profile/project_notes.md',content:'Note content'};
   else body=files;
  }
  if(url.pathname==='/api/personal/connectors')body=fixtureConnectors;
  if(url.pathname==='/api/personal/activity')body=fixtureActivity;
  return Response.json(body);
 };
 const profile=(width=330)=>h('div',{style:{width,height:660}},h(AgentProfile,{cwd:'/profile',projects:[],open:true,covered:false,refreshKey:0,avatar:h('span',{'data-profile-test-avatar':''},'Agent avatar'),agentName:'Test Agent',connectorRuntime:{ready:true,busy:false,servers:[],refresh:async()=>true,reconnect(){}},onClose(){},onEditAvatar(){},onOpenSchedule(){openedSchedule++},onSendToAgent:async text=>{sentImport=text;return true}}));
 await show(profile());await pause();
 let identityPanel=document.querySelector('[data-profile-identity]');
 results.personalProfileOverviewIsCompact=identityPanel?.querySelectorAll('button').length===4&&!identityPanel.textContent.includes('Memory notes')&&!document.querySelector('[aria-label="Search memories"]');
 const profileRow=(text,scope=document)=>[...scope?.querySelectorAll('button')??[]].find(b=>b.textContent.trim()===text);
 profileRow('Name & vibe',identityPanel)?.click();await pause();
 results.personalIdentityStillOpens=!!document.querySelector('[aria-label="Edit file"]');
 document.querySelector('[aria-label="Back to Test Agent"]')?.click();await pause();
 document.querySelector('[data-profile-identity] [data-memory-row="memory"]')?.click();await pause();
 const mem=document.querySelector('[data-profile-memory]');
 const index=profileRow('Memory index',mem);
 const searchMem=mem?.querySelector('[aria-label="Search memories"]');
 const topic=profileRow('project_notes',mem);
 results.personalMemoryHasIndexSearchAndNotes=!!(index&&searchMem&&topic)&&!profileRow('Reset memory',mem);
 index?.click();await pause();const indexStillReadable=document.body.textContent.includes('Memory index body');
 document.querySelector('[aria-label="Back to memory"]')?.click();await pause();
 const liveSearch=document.querySelector('[aria-label="Search memories"]');
 if(liveSearch)setValue(liveSearch,'fixture');await pause(350);
 const hit=[...document.querySelectorAll('[data-profile-memory] button')].find(b=>b.textContent.includes('Found fixture topic'));
 hit?.click();await pause();
 results.personalIndexAndSearchStillOpenNotes=indexStillReadable&&document.body.textContent.includes('Note content');
 document.querySelector('[aria-label="Back to memory"]')?.click();await pause();
 results.personalMemorySearchSurvivesBack=document.querySelector('[aria-label="Search memories"]')?.value==='fixture';
 document.querySelector('[aria-label="Memory actions"]')?.click();await pause();
 document.querySelector('[role="menu"]')&&profileRow('Import memory',document.querySelector('[role="menu"]'))?.click();await pause();
 const importNote=document.querySelector('[aria-label="Memory to import"]');
 if(importNote){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(importNote,'Fixture note');importNote.dispatchEvent(new Event('input',{bubbles:true}));await pause();}
 profileRow('Import',document.querySelector('[data-profile-memory]')??document)?.click();await pause();
 document.querySelector('[aria-label="Memory actions"]')?.click();await pause();
 document.querySelector('[role="menu"]')&&profileRow('Reset memory',document.querySelector('[role="menu"]'))?.click();await pause();
 results.personalImportAndResetRemainAvailable=sentImport.includes('Fixture note')&&document.body.textContent.includes('Reset memory?')&&resetRequests===0;
 profileRow('Cancel',document.querySelector('[role="dialog"]')??document)?.click();await pause();
 document.querySelector('[aria-label="Back to profile"]')?.click();await pause();
 profileRow('Connectors',document.querySelector('[data-agent-profile]'))?.click();await pause(250);
 const connectorGroup=document.querySelector('[data-profile-connectors]');
 const disclosure=[...connectorGroup?.querySelectorAll('summary')??[]].find(el=>el.textContent.trim()==='Agent actions');
 const compactConnector=!!disclosure&&!connectorGroup.querySelector('details[open]');
 disclosure?.click();await pause();
 results.profileConnectorsKeepControlsBehindDisclosure=compactConnector&&!!connectorGroup.querySelector('details[open] [aria-label="Run commands access"]');
 const treeBranch=disclosure?.nextElementSibling;
 disclosure?.focus();
 const withGuide=treeBranch&&getComputedStyle(treeBranch,'::before').content!=='none';
 const controlRow=connectorGroup?.querySelector('[aria-label="Run commands access"]')?.parentElement;
 const guideRight=treeBranch ? treeBranch.getBoundingClientRect().left+parseFloat(getComputedStyle(treeBranch,'::before').insetInlineStart)+1 : Infinity;
 results.profileConnectorGuideStaysOutsideRow=!!(withGuide&&controlRow&&controlRow.getBoundingClientRect().left-guideRight>=4);
 const website=[...connectorGroup?.querySelectorAll('summary')??[]].find(el=>el.textContent.trim()==='Website logins');
 website?.click();await pause();
 const loginCard=website?.parentElement;
 const more=loginCard?.querySelector('[aria-label="Website login actions"]');
 const compactLogins=!!profileRow('Add login',loginCard)&&!!more&&!loginCard.textContent.includes('Clear browser cookies');
 more?.click();await pause();
 const websiteMenu=()=>document.querySelector('[aria-label="Website login actions"][role="menu"]');
 websiteMenu()?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 await pause();
 results.profileLoginMenuEscapeRestoresFocus=!websiteMenu()&&document.activeElement===more;
 more?.click();await pause();
 const loginMenu=websiteMenu();
 const importAction=profileRow('Import from Chrome…',loginMenu);
 const clearAction=profileRow('Clear browser cookies…',loginMenu);
 clearAction?.click();await pause();
 const clearDialog=document.querySelector('[role="dialog"]');
 results.profileLoginActionsStayAvailableWithoutCrowding=compactLogins&&!!importAction&&!!clearAction&&!!clearDialog?.textContent.includes('Clear browser cookies?')&&loginCalls.join(',')==='list';
 profileRow('Cancel',clearDialog)?.click();await pause();
 const mcp=[...connectorGroup?.querySelectorAll('summary')??[]].find(el=>el.textContent.trim()==='MCP apps');
 mcp?.click();await pause();
 const mcpNote=mcp?.nextElementSibling;
 const labelLeft=mcp?.querySelector('span')?.getBoundingClientRect().left;
 const noteLeft=mcpNote ? mcpNote.getBoundingClientRect().left+parseFloat(getComputedStyle(mcpNote).paddingInlineStart) : Infinity;
 results.profileMcpEmptyNoteAlignsWithHeading=!!mcpNote?.textContent.includes('No MCP apps.')&&Math.abs(labelLeft-noteLeft)<.2;

 profileRow('Schedule',document.querySelector('[data-agent-profile]'))?.click();await pause();
 profileRow('Manage schedules',document.querySelector('[data-profile-schedule]')??document)?.click();
 results.profileScheduleKeepsManagementAction=openedSchedule===1;
 profileRow('Activity',document.querySelector('[data-agent-profile]'))?.click();await pause(250);
 const eventDetail=document.querySelector('[data-profile-activity] details');
 const collapsedActivity=!!eventDetail&&!eventDetail.open&&eventDetail.querySelector('summary')?.textContent.includes('Approved');
 eventDetail?.querySelector('summary')?.click();await pause();
 results.profileActivityDetailsAreOptional=collapsedActivity&&eventDetail.open&&eventDetail.textContent.includes('Long details stay');
 const activityPanel=document.querySelector('[data-profile-activity]');
 const activityRows=()=>[...activityPanel?.querySelectorAll('[data-activity-row]')??[]];
 const previewRows=activityRows();
 const automatic=previewRows[1];
 const summary=automatic?.querySelector('summary');
 summary?.click();await pause();
 results.profileActivityGroupsOnlyConsecutiveAutomaticActions=previewRows[0]?.textContent.includes('Fixture action')&&automatic?.open&&summary?.textContent.includes('2 file reads or searches')&&automatic.textContent.includes('First fixture read')&&automatic.textContent.includes('Second fixture read')&&previewRows[2]?.textContent.includes('Approved')&&previewRows[3]?.textContent.includes('Allowed')&&previewRows[4]?.textContent.includes('Allowed');
 const toggle=profileRow('Show more',activityPanel);
 const footerIsLast=()=>!!(toggle&&activityRows().at(-1)?.compareDocumentPosition(toggle)&Node.DOCUMENT_POSITION_FOLLOWING);
 const initiallyCollapsed=previewRows.length===8&&toggle?.getAttribute('aria-expanded')==='false'&&footerIsLast();
 toggle?.click();await pause();
 const expandedAll=activityRows().length===13&&toggle?.textContent.trim()==='Show less'&&footerIsLast();
 toggle?.click();await pause();
 results.profileActivityExpandsAndCollapsesAtFooter=initiallyCollapsed&&expandedAll&&activityRows().length===8&&toggle?.textContent.trim()==='Show more';
 await show(null);window.fetch=profileFetch;window.noaDesktop=oldDesktop;

 const viewRequests=[];
 const requestView=async envelope=>{viewRequests.push(envelope)};
 const ProducerMode=({ready,focus,runtime})=>{useCodingFocusMode(ready,focus,runtime,requestView);return null};
 for(const [ready,focus,runtime] of [[false,true,'first'],[true,true,'first'],[true,true,'first'],[true,false,'first'],[false,true,'second'],[true,true,'second']])await show(h(ProducerMode,{ready,focus,runtime}));
 results.focusProducerModeFollowsSession=viewRequests.map(r=>r.settings.viewMode).join(',')==='focus,default,focus'&&viewRequests.every(r=>r.subtype==='apply_flag_settings');
 let attempts=[],retryFailed;
 const viewWithRetry=async envelope=>{attempts.push(envelope.settings.viewMode);if(attempts.length<3)throw Error('retry fixture')};
 const retryMode=()=>{retryFailed=useCodingFocusMode(true,true,'retry',viewWithRetry).failed;return null};
 await show(h(retryMode));await pause(680);
 results.focusRetriesAfterRejectedRequest=attempts.join(',')==='focus,focus,focus'&&!retryFailed;
 let permanentlyFailed=false,permanentAttempts=0;
 const alwaysFail=async()=>{permanentAttempts++;throw Error('offline fixture')};
 const failedMode=()=>{permanentlyFailed=useCodingFocusMode(true,true,'failed',alwaysFail).failed;return null};
 await show(h(failedMode));await pause(680);
 results.focusReportsExhaustedRetries=permanentAttempts===3&&permanentlyFailed;
 let modeReady,confirmMode;
 const heldModeRequest=()=>new Promise(resolve=>{confirmMode=resolve});
 const ConfirmMode=()=>{modeReady=useCodingFocusMode(true,true,'held',heldModeRequest);return null};
 await show(h(ConfirmMode));
 const blockedBeforeAck=modeReady.pending&&!modeReady.canSend;
 confirmMode();await pause();
 results.focusGateWaitsForAcknowledgement=blockedBeforeAck&&modeReady.canSend&&!modeReady.pending;




 const multiple={...question,requestId:'multiple',input:{questions:[...question.input.questions,{question:'Which scope?',header:'Scope',options:[{label:'GUI',description:'Only GUI'}]}]}};let multiAnswer;await show(h(PermissionCard,{permission:multiple,onAnswer:(_p,_allow,_remember,input)=>{multiAnswer=input}}));results.questionOneAtATime=document.querySelectorAll('fieldset').length===1;setValue(document.querySelector('input[placeholder]'),'All checks');await pause();[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('Next'))?.click();await pause();results.questionNext=document.body.textContent.includes('Which scope?')&&!document.body.textContent.includes('Which checks?');setValue(document.querySelector('input[placeholder]'),'GUI scope');await pause();document.querySelector('[aria-label="Previous question"]')?.click();await pause();results.questionPreviousRetains=document.querySelector('input[placeholder]')?.value==='All checks';[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('Next'))?.click();await pause();document.querySelector('form[aria-label="Agent needs your input"]')?.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await pause();results.questionAnswersPreserved=multiAnswer?.answers?.['Which checks?']==='All checks'&&multiAnswer?.answers?.['Which scope?']==='GUI scope';
 await show(h('div',{className:'fixture-grid'},
 panel('Thought details',h('div',{style:{display:'flex',height:220}},h(MessageList,{turns:[{role:'assistant',id:'thought-preview',streaming:false,blocks:[{kind:'thinking',text:'Compare the current renderer state with the tool output before updating the view.',done:true}]}],busy:false,cwd:'/fixture',readingWidth:800}))),
 panel('Write preview — TypeScript',h(ToolCard,{block:{kind:'tool',id:'write-preview',name:'Write',input:{file_path:'/fixture/example.ts',content:'export function answer(): number {\\n  return 42\\n}'},partialJson:'',status:'done'},defaultOpen:true})),
 panel('Question navigation',h(PermissionCard,{permission:multiple,onAnswer(){}})),
 panel('Math rendering',h(Markdown,{text:richMath})),
 panel('Mermaid diagram',h(Markdown,{text:diagram})),
 panel('Review comment and file reference',h(OutputContext,{value:{cwd:'/fixture',onOpenFile(){}}},h(Markdown,{text:comment+'\\n\\nSource :codex-file-citation{path="/fixture/parser.ts" line_range_start=12 label="parser.ts:12"}'}))),
 panel('Table controls',h(Markdown,{text:table})),
 panel('Code wrapping and preview',h(Markdown,{text:fence+'html\\n<h1>Preview this output</h1>\\n'+fence})),
 panel('Audio output',h(Markdown,{text:'![Audio output]('+audio+')'}))));for(let i=0;i<40&&!document.querySelector('.noa-diagram svg');i++)await pause(100);await document.fonts.ready;document.querySelector('[data-thinking-activity] button')?.click();await pause();
 return results;
};
`;
writeFileSync(join(temporary, "renderer.ts"), renderer)
const build = await Bun.build({ entrypoints: [join(temporary, "renderer.ts")], outdir: temporary, target: "browser", format: "esm", splitting: true, external: ["/mascots/*"], plugins: [viteGlob], define: { "process.env.NODE_ENV": '"production"' } })
if (!build.success) throw new Error(build.logs.join("\n"))
const cssFile = readdirSync(join(gui, "dist/assets")).find(name => name.startsWith("index-") && name.endsWith(".css"))!
writeFileSync(join(temporary, "style.css"), readFileSync(join(gui, "dist/assets", cssFile)))
writeFileSync(join(temporary, "index.html"), `<!doctype html><html lang="${applicationLang}"><meta charset="utf-8"><link rel="stylesheet" href="file://${join(gui, "dist/assets", cssFile)}"><style>body{margin:0;padding:28px;background:#f9f9f7;color:#2d2d2b;font:14px system-ui}#composer{display:block;width:100%;height:38px;margin-bottom:24px;border:1px solid #aaa;border-radius:8px;padding:8px}h2{font-size:15px;margin:0 0 20px}.fixture-grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}.fixture-panel{min-height:260px;border:1px solid #dfdfda;border-radius:16px;padding:24px;background:#fff}#root{min-height:0}</style><textarea id="composer" placeholder="Composer — approval should preserve typing focus"></textarea><div id="root"></div><script type="module" src="renderer.js"></script>`)
const resultPath = join(output, "checks.json")
const screenshotPath = join(output, "conversation.png")
rmSync(resultPath, { force: true })
const widgetPath = join(temporary, "widget.html")
writeFileSync(widgetPath, readFileSync(join(gui, "public/widget.html")))
writeFileSync(join(temporary, "main.cjs"), `const {app,BrowserWindow}=require('electron');const fs=require('fs');app.setPath('userData',${JSON.stringify(join(temporary,"profile"))});app.whenReady().then(async()=>{const win=new BrowserWindow({width:1440,height:1100,show:true,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});let previewNetworkAttempted=false;win.webContents.session.webRequest.onBeforeRequest({urls:['https://noa-preview-test.invalid/*','file:///widget.html*']},(details,callback)=>{if(details.url.startsWith('file:///widget.html')){const suffix=details.url.slice('file:///widget.html'.length);callback({redirectURL:'file://${widgetPath}'+suffix});return}previewNetworkAttempted=true;callback({cancel:true})});try{await win.loadFile(${JSON.stringify(join(temporary,"index.html"))});let result;if(process.env.NOA_FOOTER_ZOOM_ONLY==='1'){result={};for(const percent of [80,90,100,110]){win.webContents.setZoomFactor(percent/100);await win.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');const checks=await win.webContents.executeJavaScript('window.runFooterChecks()');for(const [name,passed] of Object.entries(checks))result[percent+'% '+name]=passed;}}else{result=await win.webContents.executeJavaScript('window.runChecks()');result.codePreview=result.codePreview&&!previewNetworkAttempted;}fs.writeFileSync(${JSON.stringify(resultPath)},JSON.stringify(result,null,2));fs.writeFileSync(${JSON.stringify(screenshotPath)},(await win.webContents.capturePage()).toPNG());app.quit()}catch(error){fs.writeFileSync(${JSON.stringify(resultPath)},JSON.stringify({error:error?.stack??String(error)}));fs.writeFileSync(${JSON.stringify(screenshotPath)},(await win.webContents.capturePage()).toPNG());app.exit(1)}});`)
const command = [electron, join(temporary, "main.cjs")]
const child = Bun.spawn(command, { stdout: "ignore", stderr: "inherit" })
const deadline = Date.now() + 60000
while (!(await Bun.file(resultPath).exists()) && Date.now() < deadline) await Bun.sleep(100)
if (!(await Bun.file(resultPath).exists())) { child.kill(); throw new Error("Electron conversation checks timed out") }
await child.exited
const results = await Bun.file(resultPath).json()
console.log(JSON.stringify({ gui, output, results }, null, 2))
if (Object.values(results).some(value => value !== true)) process.exitCode = 1
