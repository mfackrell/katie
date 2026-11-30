import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import bundledChromium from '@sparticuz/chromium';

// Reconstructed regression for the real ApplicationShell -> ChatWorkspace ->
// ChatPanel. All APIs are intercepted; no production session or model is used.
// Keyboard and safe-area emulation do not qualify a physical mobile keyboard.
const actorId='22222222-2222-4222-8222-222222222222';
const chatId='33333333-3333-4333-8333-333333333333';
const missionId='44444444-4444-4444-8444-444444444444';
const jobId='55555555-5555-4555-8555-555555555555';
const projectId='66666666-6666-4666-8666-666666666666';
const rawDetail='provider_retry_pending_wire_fallback: exact synthetic diagnostic detail';
const title='A deliberately long saved conversation title that must not cover the settings button';
const totals={inputTokens:123,outputTokens:45,missingInputCount:0,missingOutputCount:0,estimatedCostMicrousd:'250000',estimatedInfrastructureMicrousd:'0',pendingExposureMicrousd:'300000',uncertainExposureMicrousd:'0',unknownCostCount:0,attemptCount:1};
const configuration={timezone:'UTC',per_call_limit_microusd:'10000',request_limit_microusd:'50000',budget_revision:7};
const spendingProposal={
 id:'attempt-mobile',requestId:'original-mobile',parentStatus:'paused',continuationActionable:true,cancellationActionable:true,
 provider:'openai',model:'fixture-model',resolvedModel:null,category:'hidden_router',preparedHash:'a'.repeat(64),pricingVersion:'fixture-pricing-v1',
 estimatorVersion:'fixture-estimator-v1',budgetRevision:7,reservedMicrousd:'300000',reason:'Review this exact saved request.',pauseReason:'per_call_threshold',tradeoffs:null,
 createdAt:'2026-11-20T10:00:00Z',requestExposure:totals,
 preview:{textBytes:3200,imageCount:0,imageBytes:0,inputTokens:3500,imageTokens:0,outputAllowance:8192,assumptions:['Synthetic estimate.'],issues:[],status:'estimated'},
};
const projectProposal={hash:'b'.repeat(64),name:'Synthetic mobile project',summary:'Only the exact reviewed scope can be approved.',requirements:['Preserve the saved conversation and all approval controls.'],milestones:['Create a reviewable draft.'],allowedPaths:['components/'],repository:'fixture/mobile',deadline:'2027-01-01T00:00:00Z',limits:{codingJobs:1,missions:1,modelTokens:1000},specification:{objective:'Fixture only',acceptance:['No live calls']}};
const missionProposal={missionId,jobId,objective:'Synthetic mission',instruction:'Review the saved mobile assignment.',codingInput:'Change only the approved layout. Draft PR only; no merge or deployment.',createdAt:'2026-11-20T10:00:00Z'};
function fixture(approvals=false){return{
 project:approvals?projectProposal:null,missions:approvals?[missionProposal]:[],spending:approvals?[spendingProposal]:[],
 state:{key:`chat:${chatId}`,version:1,value:{draft:''}},
 messages:[
 {id:'message-user',role:'user',content:'Keep this conversation readable on my phone.',createdAt:'2026-11-20T10:00:00Z'},
 {id:'message-assistant',role:'assistant',content:'Saved fixture answer.\n\n'+Array.from({length:12},(_,i)=>`Paragraph ${i+1}: The message history should scroll while the composer stays reachable.`).join('\n\n')+'\n\n| Item | Very long value |\n| --- | --- |\n| Reference | '+'long-reference-'.repeat(20)+' |\n\n```text\n'+'wide-code-'.repeat(30)+'\n```',createdAt:'2026-11-20T10:01:00Z',provider:'openai',model:'fixture-model'},
 ],writes:[],unknown:[],external:[],errors:[],requests:[],startedAt:Date.now(),browserEvents:[],phase:'created',
};}
async function intercept(page,origin,f){
 page.on('pageerror',error=>f.errors.push(error.message));
 const browserEvent=event=>f.browserEvents.push({event,atMs:Date.now()-f.startedAt,phase:f.phase});
 page.on('domcontentloaded',()=>browserEvent('domcontentloaded'));page.on('load',()=>browserEvent('load'));
 page.on('framenavigated',frame=>{if(frame===page.mainFrame())browserEvent('main-frame-navigated');});
 await page.route('**/*',async route=>{
  try{
   const request=route.request(),url=new URL(request.url()),method=request.method();
   if(url.origin!==origin){f.external.push(request.url());return route.abort('blockedbyclient');}
   if(!url.pathname.startsWith('/api/'))return route.continue();
   const body=request.postData()?request.postDataJSON():null;
   const timing={path:url.pathname,method,requestedAtMs:Date.now()-f.startedAt,phase:f.phase};f.requests.push(timing);
   if(!['GET','HEAD'].includes(method))f.writes.push({path:url.pathname,method,body,requestId:request.headers()['x-request-id']});
   const reply=async(value,status=200)=>{timing.fulfillStartedAtMs=Date.now()-f.startedAt;await route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});timing.fulfilledAtMs=Date.now()-f.startedAt;};
   if(url.pathname==='/api/actors'&&method==='GET')return reply({actors:[{id:actorId,name:'Fixture Katie',purpose:'Mobile layout verification',actorKind:'standard',reviewMode:'adaptive'}]});
   if(url.pathname==='/api/chats'&&method==='GET')return reply({chats:[{id:chatId,actorId,title,createdAt:'2026-11-20T00:00:00Z',updatedAt:'2026-11-20T00:00:00Z'}]});
   if(url.pathname==='/api/admin/repos'&&method==='GET')return reply({repos:[{id:'fixture-repository',full_name:'fixture/a-long-repository-name-for-small-screens'}]});
   if(url.pathname==='/api/ui-state'&&['GET','PATCH'].includes(method)){
    if(method==='PATCH'){assert.equal(body.key,`chat:${chatId}`);f.state={...f.state,version:f.state.version+1,value:{...f.state.value,...body.value}};}
    return reply({state:f.state});
   }
   if(url.pathname==='/api/messages'&&method==='GET')return reply({messages:f.messages,hasMore:false});
   if(url.pathname==='/api/message-reactions'&&method==='GET')return reply({reactions:{}});
   if(url.pathname==='/api/routing-preferences'&&method==='GET')return reply({global:'best_value',conversation:null,effective:'best_value'});
   if(url.pathname==='/api/long-term-memory'&&method==='GET')return reply({content:{entries:[{key:'fixture-preference',value:'Keep messages readable.',source:'Synthetic fixture'}]},documents:[]});
   if(url.pathname==='/api/models'&&method==='GET')return reply({openai:['fixture-model','fixture-model-with-a-deliberately-long-name'],anthropic:[],google:[],grok:[]});
   if(url.pathname==='/api/version'&&method==='GET')return reply({version:'fixture-mobile'});
   if(url.pathname==='/api/projects/lifecycle-approval'&&method==='GET')return reply({state:'none'});
   if(url.pathname==='/api/projects'&&method==='GET')return reply({active:false,status:f.project?'awaiting_approval':null,approval:f.project,resourceRecovery:null,messages:f.messages});
   if(url.pathname==='/api/projects'&&method==='POST'){
    assert.ok(f.project);assert.deepEqual(body,{actorId,chatId,approvalHash:projectProposal.hash});f.project=null;return reply({status:'queued',messages:f.messages});
   }
   if(url.pathname==='/api/work'&&method==='GET')return reply({items:[{key:`mission:${missionId}`,source:'mission',id:missionId,title:'Synthetic linked work',status:f.missions.length?'awaiting_approval':'running',phase:'provider_retry_pending_wire_fallback',detail:rawDetail,updatedAt:'2026-11-20T10:00:00Z',chatId,specialist:'Fixture Katie',parentKey:null,isTest:false,result:null,reviewState:'pending',deliveryState:'pending'}],warnings:[]});
   if(url.pathname==='/api/missions/pending'&&method==='GET')return reply({approvals:f.missions});
   if(url.pathname==='/api/missions'&&method==='POST'){
    assert.equal(f.missions.length,1);assert.deepEqual(body,{action:'approve',id:missionId,jobId});f.missions=[];return reply({accepted:true});
   }
   if(url.pathname==='/api/standalone-accounting/usage'&&method==='GET')return reply({configuration,pending:f.spending,active:[],recoverable:null,workPage:{next:null},daily:{timezone:'UTC',date:'2026-11-20',start:'2026-11-20T00:00:00Z',end:'2026-11-21T00:00:00Z',totals,providers:[{...totals,provider:'openai'}],models:[{...totals,provider:'openai',model:'fixture-model',category:'hidden_router'}],unresolvedEarlier:{...totals,attemptCount:0},attempts:[]}});
   if(url.pathname==='/api/standalone-accounting/attempts'&&method==='POST'){
    assert.equal(f.spending.length,1);assert.deepEqual(body,{actorId,chatId,attemptId:spendingProposal.id,action:'approve_once',preparedHash:spendingProposal.preparedHash,pricingVersion:spendingProposal.pricingVersion,budgetRevision:spendingProposal.budgetRevision,reservedMicrousd:spendingProposal.reservedMicrousd});f.spending=[];return reply({attemptId:spendingProposal.id,requestId:spendingProposal.requestId,state:'reserved'});
   }
   if(url.pathname==='/api/chat'&&method==='POST'){
    assert.equal(body.actorId,actorId);assert.equal(body.chatId,chatId);
    if(body.standaloneResume){assert.deepEqual(body,{actorId,chatId,standaloneResume:true});assert.equal(request.headers()['x-request-id'],spendingProposal.requestId);assert.equal(f.writes.filter(w=>w.path==='/api/standalone-accounting/attempts').length,1);}
    const answer={id:`saved-answer-${f.writes.length}`,role:'assistant',content:body.standaloneResume?'The exact approved saved attempt completed.':'The synthetic mobile message was received.',createdAt:'2026-11-20T10:05:00Z',provider:'openai',model:'fixture-model'};
    f.messages=[...f.messages,answer];return route.fulfill({status:200,contentType:'application/x-ndjson',body:JSON.stringify({type:'content',messageId:answer.id,text:answer.content})+'\n'});
   }
   if(url.pathname==='/api/chat/status'&&method==='GET')return reply({status:'completed',workflowStatus:'completed'});
   f.unknown.push(`${method} ${url.pathname}`);return reply({error:'Unexpected fixture API; no request was forwarded.'},404);
  }catch(error){f.errors.push(String(error));await route.abort('failed').catch(()=>{});}
 });
}
const measurements=[];
async function frames(page){await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));}
async function geometry(page,{minimumMessages,visibleHeight,visibleTop=0,label=''}){
 await frames(page);
 const result=await page.evaluate(()=>{
  const box=selector=>{const element=document.querySelector(selector);if(!element)return null;const r=element.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom,clientWidth:element.clientWidth,scrollWidth:element.scrollWidth};};
  const clippedControls=[...document.querySelectorAll('button,input:not([type="hidden"]),select,textarea')].filter(element=>{const r=element.getBoundingClientRect(),style=getComputedStyle(element);return r.width>0&&r.height>0&&style.visibility!=='hidden'&&!element.closest('[hidden]')&&(r.left< -1||r.right>innerWidth+1);}).map(element=>element.getAttribute('aria-label')||element.textContent?.trim());
  return{messages:box('[aria-label="Conversation messages"]'),composer:box('form[aria-label="Message composer"]'),textarea:box('form[aria-label="Message composer"] textarea'),title:box('header[aria-label="Conversation header"] h2'),settings:box('button[aria-label="Conversation settings"]'),pageWidth:document.documentElement.scrollWidth,width:innerWidth,clippedControls};
 });
 assert.ok(result.messages?.height>=minimumMessages,`Useful message height: ${JSON.stringify(result)}`);
 assert.ok(result.composer?.y>=visibleTop-1&&result.composer.bottom<=visibleTop+visibleHeight+1,`Composer inside visible viewport: ${JSON.stringify(result)}`);
 assert.ok(result.textarea?.width>=100&&result.textarea.bottom<=visibleTop+visibleHeight+1,`Usable textarea: ${JSON.stringify(result)}`);
 assert.ok(result.composer.scrollWidth<=result.composer.clientWidth+1);assert.ok(result.pageWidth<=result.width+1);
 assert.ok(result.title.right<=result.settings.x+1,'Title cannot cover settings');assert.deepEqual(result.clippedControls,[]);
 measurements.push({case:label,visibleHeight,visibleTop,minimumMessages,passed:true,...result});return result;
}
async function settings(page){
 const trigger=page.getByRole('button',{name:'Conversation settings',exact:true});await trigger.click();
 const dialog=page.getByRole('dialog',{name:'Conversation settings',exact:true});await dialog.waitFor();await frames(page);
 assert.equal(await dialog.evaluate(el=>el.contains(document.activeElement)),true);
 const bounds=await dialog.evaluate(el=>{const r=el.getBoundingClientRect();return{top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:innerWidth,visibleTop:visualViewport.offsetTop,visibleHeight:visualViewport.height};});
 assert.ok(bounds.top>=bounds.visibleTop-1&&bounds.bottom<=bounds.visibleTop+bounds.visibleHeight+1&&bounds.left>=-1&&bounds.right<=bounds.width+1,JSON.stringify(bounds));
 await dialog.locator('summary').filter({hasText:/^Conversation & context$/}).click();
 await dialog.getByLabel('Conversation repository').waitFor();await dialog.getByLabel('Review mode for Fixture Katie').waitFor();
 await dialog.getByRole('region',{name:'Model selection and display settings'}).waitFor();
 await dialog.locator('summary').filter({hasText:/^Usage & costs$/}).click();await dialog.getByRole('region',{name:'Standalone daily usage'}).waitFor();
 for(const end of ['first','last']){
  await dialog.evaluate((el,end)=>{const list=[...el.querySelectorAll('a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]')].filter(node=>node.getClientRects().length);(end==='first'?list[0]:list.at(-1)).focus();},end);
  await page.keyboard.press(end==='first'?'Shift+Tab':'Tab');assert.equal(await dialog.evaluate(el=>el.contains(document.activeElement)),true);
 }
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
}
function isolated(f){assert.deepEqual(f.external,[]);assert.deepEqual(f.unknown,[]);assert.deepEqual(f.errors,[]);}
function isReloadRead(response,navigationRequest,path){
 const navigationStart=navigationRequest?.timing().startTime??0;
 return navigationStart>0&&new URL(response.url()).pathname===path&&response.request().method()==='GET'&&response.request().timing().startTime>=navigationStart;
}

test('mobile conversation: actual layout, explicit approvals and keyboard viewport proxies',{timeout:170000},async t=>{
 await t.test('reload approval reads reject previous-document responses and uninitialized navigation timing',()=>{
  let navigationStart=0;
  const navigation={timing:()=>({startTime:navigationStart})},response=startTime=>({url:()=>`http://fixture/api/projects`,request:()=>({method:()=>'GET',timing:()=>({startTime})})});
  assert.equal(isReloadRead(response(100),navigation,'/api/projects'),false);
  navigationStart=200;
  assert.equal(isReloadRead(response(100),navigation,'/api/projects'),false);
  assert.equal(isReloadRead(response(300),navigation,'/api/projects'),true);
  assert.equal(isReloadRead(response(300),navigation,'/api/missions/pending'),false);
 });
 const root=resolve('.'),project=await mkdtemp(join(tmpdir(),'katie-mobile-next-')),evidenceDir=process.env.KATIE_MOBILE_SCREENSHOT_DIR||join(root,'test-artifacts/standalone-rail');
 await mkdir(evidenceDir,{recursive:true});
 const socket=createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=socket.address().port;await new Promise(done=>socket.close(done));
 const origin=`http://127.0.0.1:${port}`;let server,browser,output='';
 try{
  await mkdir(join(project,'app/conversations/[id]'),{recursive:true});await symlink(join(root,'node_modules'),join(project,'node_modules'),'dir');await writeFile(join(project,'package.json'),JSON.stringify({private:true}));
  await writeFile(join(project,'next.config.mjs'),`export default {devIndicators:{buildActivity:false,appIsrStatus:false},experimental:{externalDir:true},webpack(config){config.resolve.alias={...config.resolve.alias,'@/lib/tools/browser-owner-session$':${JSON.stringify(join(project,'owner-session.ts'))},'@':${JSON.stringify(root)}};return config;}};`);
  await writeFile(join(project,'postcss.config.mjs'),'export default {plugins:{tailwindcss:{}}};');
  await writeFile(join(project,'tailwind.config.mjs'),`export default {darkMode:['class'],content:[${JSON.stringify(root+'/components/**/*.{ts,tsx}')},${JSON.stringify(root+'/app/**/*.{ts,tsx}')},${JSON.stringify(root+'/lib/**/*.{ts,tsx}')}],theme:{extend:{}},plugins:[]};`);
  await writeFile(join(project,'tsconfig.json'),JSON.stringify({compilerOptions:{target:'ES2022',lib:['dom','dom.iterable','esnext'],strict:true,skipLibCheck:true,noEmit:true,esModuleInterop:true,module:'esnext',moduleResolution:'bundler',jsx:'preserve',resolveJsonModule:true,baseUrl:'.',paths:{'@/lib/tools/browser-owner-session':['./owner-session.ts'],'@/*':[root+'/*']}},include:['**/*.ts','**/*.tsx']}));
  await writeFile(join(project,'owner-session.ts'),"'use client';export function browserOwnerAuth(){return null;}export async function ownerSessionBearer(){return 'synthetic-browser-owner';}");
  await writeFile(join(project,'app/layout.tsx'),`import ${JSON.stringify(root+'/app/globals.css')};import {ApplicationShell} from '@/components/application-shell';export const viewport={width:'device-width',initialScale:1,viewportFit:'cover',interactiveWidget:'resizes-content'};export default function Layout({children}:{children:React.ReactNode}){return <html lang="en" className="dark"><body><ApplicationShell>{children}</ApplicationShell></body></html>;}`);
  await writeFile(join(project,'app/conversations/[id]/page.tsx'),`import ChatWorkspace from '@/components/chat-workspace';export default function Page(){return <ChatWorkspace conversationId=${JSON.stringify(chatId)}/>;}`);
  server=spawn(process.execPath,[join(root,'node_modules/next/dist/bin/next'),'dev','--hostname','127.0.0.1','--port',String(port)],{cwd:project,env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
  for(const stream of [server.stdout,server.stderr])stream.on('data',chunk=>{output=(output+chunk).slice(-14000);});
  const deadline=Date.now()+65000;while(!output.includes('Ready in')){if(server.exitCode!==null||Date.now()>deadline)throw Error('Disposable Next server failed: '+output);await new Promise(done=>setTimeout(done,100));}
  // This 2D interface fixture uses software rendering. The packaged SwiftShader
  // compositor blocks renderer execution during desktop reload on two-CPU CI;
  // CPU rasterization alone still blocks. Keep real pixel/layout assertions and
  // the existing deadlines; this does not change generated-app/WebGL verification.
  browser=await chromium.launch({executablePath:process.env.KATIE_TEST_CHROMIUM||await bundledChromium.executablePath(),args:[...bundledChromium.args.filter(arg=>arg!=='--single-process'),'--disable-gpu'],headless:true});
  const captureFailure=async(page,f,label,error)=>{
   // Subtest failures do not reach the outer catch. Retain the real failed page
   // before its context is closed, using the existing CI screenshot artifact.
   const failureDir=join(root,'test-artifacts/standalone-rail'),name=`mobile-conversation-failed-${label}`;
   const diagnostics={case:label,error:String(error),url:page.url(),phase:f.phase,failedAtMs:Date.now()-f.startedAt,browserEvents:f.browserEvents.slice(-40),requests:f.requests.slice(-80),pageErrors:f.errors.slice(-20),unknown:f.unknown.slice(-20),external:f.external.slice(-20),serverLog:output};
   try{
    diagnostics.page=await page.locator('body').evaluate(el=>{
     const describe=node=>{if(!node)return null;const rect=node.getBoundingClientRect(),style=getComputedStyle(node);return{tag:node.tagName,attributes:Object.fromEntries([...node.attributes].map(attribute=>[attribute.name,attribute.value])),rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},style:{display:style.display,visibility:style.visibility,opacity:style.opacity,contentVisibility:style.contentVisibility},hidden:node.hidden,inert:node.inert};};
     const composer=document.querySelector('form[aria-label="Message composer"]'),textarea=composer?.querySelector('textarea'),ancestors=[];
     for(let node=composer?.parentElement;node;node=node.parentElement)ancestors.push(describe(node));
     return{text:el.innerText.slice(-12000),readyState:document.readyState,width:innerWidth,height:innerHeight,visibilityState:document.visibilityState,forms:document.querySelectorAll('form[aria-label="Message composer"]').length,composer:describe(composer),textarea:describe(textarea),composerValue:textarea?.value,composerSelection:textarea?{start:textarea.selectionStart,end:textarea.selectionEnd,focused:document.activeElement===textarea}:null,composerAncestors:ancestors,inert:[...document.querySelectorAll('[inert]')].map(node=>({tag:node.tagName,id:node.id,composer:!!node.querySelector('form[aria-label="Message composer"]')}))};
    },undefined,{timeout:1000});diagnostics.pageCapturedAtMs=Date.now()-f.startedAt;
   }catch(captureError){diagnostics.pageCaptureError=String(captureError);}
   try{await mkdir(failureDir,{recursive:true});await page.screenshot({path:join(failureDir,name+'.png'),timeout:10000});diagnostics.screenshot=name+'.png';diagnostics.screenshotCapturedAtMs=Date.now()-f.startedAt;}
   catch(captureError){diagnostics.screenshotCaptureError=String(captureError);}
   console.error('MOBILE_BROWSER_FAILURE '+JSON.stringify(diagnostics));
  };
  const open=async(viewport,f)=>{
   const context=await browser.newContext({viewport,isMobile:viewport.width<1024,hasTouch:viewport.width<1024});
   await context.addInitScript(()=>{let override=null;if(window.visualViewport){Object.defineProperty(visualViewport,'height',{configurable:true,get:()=>override?.height??innerHeight});Object.defineProperty(visualViewport,'offsetTop',{configurable:true,get:()=>override?.offsetTop??0});window.__setFixtureVisualViewport=value=>{override=value;visualViewport.dispatchEvent(new Event('resize'));visualViewport.dispatchEvent(new Event('scroll'));};}});
   const page=await context.newPage();page.setDefaultTimeout(12000);await intercept(page,origin,f);
   try{f.phase='initial navigation';await page.goto(`${origin}/conversations/${chatId}`,{waitUntil:'domcontentloaded',timeout:65000});f.phase='initial composer';await page.getByRole('form',{name:'Message composer'}).locator('textarea').waitFor();f.phase='initial messages';await page.locator('#message-'+f.messages[0].id).waitFor();f.phase='conversation actions';return{context,page};}
   catch(error){await captureFailure(page,f,`open-${viewport.width}`,error);await context.close();throw error;}
  };
  const evidence=async(page,name)=>{await page.screenshot({path:join(evidenceDir,`${name}.png`),fullPage:false});};
  const viewports=[{width:390,height:844},{width:430,height:932},{width:1440,height:1000}];
  for(const viewport of viewports)await t.test(`${viewport.width}px conversation, settings, draft and keyboard`,async()=>{
   const f=fixture(),{context,page}=await open(viewport,f);
   try{
    assert.equal(await page.locator('header[aria-label="Conversation header"]').count(),1);assert.equal(await page.getByRole('dialog',{name:'Conversation settings'}).isVisible(),false);
    await geometry(page,{minimumMessages:viewport.height*.45,visibleHeight:viewport.height,label:'conversation-default'});await evidence(page,`conversation-${viewport.width}`);
    await page.getByRole('region',{name:'Conversation messages'}).evaluate(el=>{el.scrollTop=0;});await evidence(page,`conversation-top-${viewport.width}`);
    const work=page.getByRole('region',{name:'Work in this conversation'});assert.ok(!(await work.innerText()).includes(rawDetail));await work.locator('summary').filter({hasText:'Work details'}).click();await work.locator('summary').filter({hasText:'Technical details'}).click();assert.match(await work.innerText(),/provider_retry_pending_wire_fallback/);await work.locator('summary').filter({hasText:'Work details'}).click();
    await settings(page);assert.deepEqual(f.writes,[],'Opening settings cannot approve or send anything');
    if(viewport.width<1024){
     await page.getByRole('button',{name:'Open navigation',exact:true}).click();const nav=page.getByRole('dialog',{name:'Navigation'});await nav.waitFor();assert.equal(await nav.evaluate(el=>el.contains(document.activeElement)),true);
     await page.setViewportSize({width:1024,height:viewport.height});await nav.waitFor({state:'detached'});await page.waitForFunction(()=>!document.getElementById('main-content').inert);
     const input=page.getByRole('form',{name:'Message composer'}).locator('textarea');await input.focus();assert.equal(await input.evaluate(el=>document.activeElement===el),true,'desktop resize must release the hidden modal and keep the composer usable');
     await page.setViewportSize(viewport);assert.equal(await nav.count(),0);await page.getByRole('button',{name:'Open navigation',exact:true}).click();await nav.waitFor();await page.keyboard.press('Escape');await nav.waitFor({state:'detached'});
    }
    const textarea=page.getByRole('form',{name:'Message composer'}).locator('textarea'),draftText=`Saved mobile draft at ${viewport.width}px`;
    await textarea.fill(draftText);await page.waitForFunction(expected=>document.querySelector('textarea').value===expected,draftText);await page.waitForResponse(r=>new URL(r.url()).pathname==='/api/ui-state'&&r.request().method()==='PATCH');
    assert.equal(f.state.value.draft,draftText);f.phase='draft reload';await page.reload({waitUntil:'domcontentloaded'});f.phase='draft reload composer';await textarea.waitFor();f.phase='restored draft';await page.waitForFunction(expected=>document.querySelector('textarea').value===expected,draftText);f.phase='restored draft actions';
    await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByText('The synthetic mobile message was received.',{exact:true}).waitFor();assert.equal(f.writes.filter(w=>w.path==='/api/chat').length,1);assert.equal(f.writes.find(w=>w.path==='/api/chat').body.message,draftText);
    await geometry(page,{minimumMessages:viewport.height*.45,visibleHeight:viewport.height,label:'after-send'});
    if(viewport.width===390){const cdp=await context.newCDPSession(page);await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets:{top:44,bottom:34,left:0,right:0}});await frames(page);const pads=await page.evaluate(()=>({top:parseFloat(getComputedStyle(document.querySelector('.conversation-header')).paddingTop),bottom:parseFloat(getComputedStyle(document.querySelector('.chat-composer')).paddingBottom)}));assert.ok(pads.top>=44&&pads.bottom>=34,JSON.stringify(pads));await geometry(page,{minimumMessages:200,visibleHeight:viewport.height,label:'safe-area'});await evidence(page,'safe-area-emulation-390');await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets:{top:0,bottom:0,left:0,right:0}});await cdp.detach();}
    if(viewport.width<1024){
     await page.setViewportSize({width:viewport.width,height:400});await textarea.focus();await geometry(page,{minimumMessages:100,visibleHeight:400,label:'resized-keyboard'});await evidence(page,`reduced-viewport-keyboard-proxy-${viewport.width}`);await page.setViewportSize(viewport);
     await page.evaluate(()=>window.__setFixtureVisualViewport({height:400,offsetTop:24}));await geometry(page,{minimumMessages:100,visibleHeight:400,visibleTop:24,label:'visual-keyboard'});await evidence(page,`visual-viewport-keyboard-proxy-${viewport.width}`);await settings(page);
     if(viewport.width===390){
      const emoji=page.getByRole('button',{name:'Insert emoji'});await emoji.click();const picker=page.getByRole('dialog',{name:'Emoji picker',exact:true});await picker.waitFor();const box=await picker.boundingBox();assert.ok(box.height>=200&&box.y>=24&&box.y+box.height<=424,JSON.stringify(box));await picker.getByPlaceholder('Search').fill('grinning face');await evidence(page,'emoji-visual-viewport-keyboard-proxy-390');await picker.getByRole('button',{name:'grinning face',exact:true}).click();await picker.waitFor({state:'hidden'});
      // Closing the picker and applying the isolated composer's external reset
      // are separate React commits. Verify the exact committed value.
      f.phase='emoji composer update';await page.waitForFunction(expected=>document.querySelector('form[aria-label="Message composer"] textarea')?.value===expected,'😀');
      assert.equal(await textarea.inputValue(),'😀');assert.equal(f.writes.filter(w=>w.path==='/api/chat').length,1);
      await emoji.click();await picker.waitFor();await page.keyboard.press('Escape');await picker.waitFor({state:'hidden'});await emoji.click();await picker.waitFor();await page.evaluate(()=>window.dispatchEvent(new Event('katie:open-navigation')));await page.getByRole('dialog',{name:'Navigation'}).waitFor();await picker.waitFor({state:'hidden'});await page.keyboard.press('Escape');
     }
     await textarea.fill(Array.from({length:12},(_,i)=>`Draft line ${i}`).join('\n'));await geometry(page,{minimumMessages:40,visibleHeight:400,visibleTop:24,label:'multiline-keyboard'});await page.evaluate(()=>window.__setFixtureVisualViewport(null));
    }
    isolated(f);
   }catch(error){await captureFailure(page,f,`conversation-${viewport.width}`,error);throw error;}finally{await context.close();}
  });
  for(const viewport of viewports)await t.test(`${viewport.width}px exact project, mission and spending approvals`,async()=>{
   const f=fixture(true),{context,page}=await open(viewport,f);
   try{
    const review=page.locator('summary').filter({hasText:'Review approvals'});await review.waitFor();assert.match(await review.innerText(),/Needs you/);assert.equal(await review.evaluate(el=>el.parentElement.open),false);assert.deepEqual(f.writes,[]);
    await geometry(page,{minimumMessages:viewport.height*.45,visibleHeight:viewport.height,label:'approvals-collapsed'});await evidence(page,`pending-approvals-collapsed-${viewport.width}`);await review.click();
    const projectCard=page.getByRole('complementary',{name:'Project approval required'}),missionCard=page.getByRole('region',{name:'Development approvals'}),spendingCard=page.getByRole('region',{name:'Spending authorization required'});
    await projectCard.waitFor();await missionCard.waitFor();await spendingCard.waitFor();assert.deepEqual(f.writes,[]);
    await geometry(page,{minimumMessages:100,visibleHeight:viewport.height,label:'approvals-expanded'});await evidence(page,`pending-approvals-expanded-${viewport.width}`);await settings(page);assert.deepEqual(f.writes,[]);
    await projectCard.locator('summary').filter({hasText:'Review exact scope and acceptance tests'}).click();await missionCard.locator('summary').filter({hasText:'Review exact coding assignment and limits'}).click();assert.deepEqual(f.writes,[],'Reviewing scope cannot approve it');
    await projectCard.getByRole('button',{name:'Approve & Start',exact:true}).click();await projectCard.waitFor({state:'hidden'});assert.deepEqual(f.writes.map(w=>({path:w.path,body:w.body})),[{path:'/api/projects',body:{actorId,chatId,approvalHash:projectProposal.hash}}]);
    await missionCard.getByRole('button',{name:'Approve coding for draft PR',exact:true}).click();await missionCard.getByRole('status').waitFor();assert.match(await missionCard.getByRole('status').innerText(),/draft PR only/);assert.equal(f.writes.filter(w=>w.path==='/api/missions').length,1);assert.equal(f.writes.filter(w=>w.path==='/api/chat').length,0);
    await spendingCard.getByRole('button',{name:'Approve selected model once',exact:true}).click();await page.getByText('The exact approved saved attempt completed.',{exact:true}).waitFor();assert.deepEqual(f.writes.map(w=>w.path),['/api/projects','/api/missions','/api/standalone-accounting/attempts','/api/chat']);assert.equal(f.writes[2].body.preparedHash,spendingProposal.preparedHash);assert.equal(f.writes[2].body.reservedMicrousd,spendingProposal.reservedMicrousd);assert.equal(f.writes[3].requestId,spendingProposal.requestId);
    // A composer can appear before saved history and approvals finish loading.
    // Observe responses to requests issued after this document's navigation,
    // excluding any last refresh from the previous document.
    let reloadNavigation;
    // Playwright fills Request timing when its response arrives, not at request.
    const recordReload=request=>{if(request.isNavigationRequest()&&request.frame()===page.mainFrame())reloadNavigation=request;};
    page.on('request',recordReload);
    const restoredReads=Promise.all(['/api/projects','/api/missions/pending','/api/standalone-accounting/usage'].map(path=>page.waitForResponse(response=>isReloadRead(response,reloadNavigation,path))));
    void restoredReads.catch(()=>{}); // Preserve the original reload failure if it precedes a response timeout.
    try{
     f.phase='approvals reload';await page.reload({waitUntil:'domcontentloaded'});f.phase='approvals reload composer';await page.getByRole('form',{name:'Message composer'}).waitFor();
     f.phase='restored approval history';await page.getByText('The exact approved saved attempt completed.',{exact:true}).waitFor();
     const [project,missions,spending]=await Promise.all((await restoredReads).map(response=>response.json()));
     assert.equal(project.approval,null);assert.deepEqual(missions.approvals,[]);assert.deepEqual(spending.pending,[]);
     f.phase='restored approvals';await page.locator('summary').filter({hasText:'Review approvals'}).waitFor({state:'hidden'});
     for(const name of ['Approve & Start','Approve coding for draft PR','Approve selected model once'])assert.equal(await page.getByRole('button',{name,exact:true}).count(),0);
     assert.equal(f.writes.length,4,'Reload never repeats a decision');
    }finally{page.off('request',recordReload);}
    await geometry(page,{minimumMessages:300,visibleHeight:viewport.height,label:'approved-reloaded'});isolated(f);
   }catch(error){await captureFailure(page,f,`approvals-${viewport.width}`,error);throw error;}finally{await context.close();}
  });
  await t.test('390px expanded approvals and multiline draft at keyboard height',async()=>{
   const f=fixture(true),{context,page}=await open({width:390,height:844},f);
   try{
    const review=page.locator('summary').filter({hasText:'Review approvals'});await review.click();await page.getByRole('region',{name:'Spending authorization required'}).waitFor();await page.setViewportSize({width:390,height:400});await page.getByRole('form',{name:'Message composer'}).locator('textarea').fill(Array.from({length:12},(_,i)=>`Draft line ${i}`).join('\n'));
    await geometry(page,{minimumMessages:40,visibleHeight:400,label:'approvals-multiline-keyboard'});const box=await review.boundingBox();assert.ok(box.y>=0&&box.y+box.height<=400);await evidence(page,'approvals-multiline-keyboard-390');assert.equal(f.writes.filter(w=>w.path!=='/api/ui-state').length,0);isolated(f);
   }catch(error){await captureFailure(page,f,'approvals-keyboard-390',error);throw error;}finally{await context.close();}
  });
  for(const viewport of [viewports[0],viewports[2]])await t.test(`${viewport.width}px marked updates preserve raw records and decisions`,async()=>{
   const f=fixture(),sha='c'.repeat(40),timestamp='2026-11-28T12:00:00Z',preview='https://fixture-preview.example/application?ref=original';
   const completed=`<!-- katie-project-status:${projectId}:completed -->\n\nCompleted: Synthetic mobile project.\n\nVerified commit: ${sha}. Independent implementation review and all 3 approved deployed acceptance checks passed.\n\nVerified preview: ${preview}`;
   const action='Choose the target repository before continuing. No additional spending is authorized.';
   const blocked=`<!-- katie-project-status:${projectId}:blocked -->\n\nBlocked at development: provider_retry_pending task ${projectId} commit ${sha} at ${timestamp}\n\nAttempted: Inspected saved evidence.\nRequired: ${action}`;
   f.messages=[{id:'ordinary-user',role:'user',content:`Keep this reference visible: ${projectId}`,createdAt:'2026-11-20T10:00:00Z'},{id:'project-completed',role:'assistant',content:completed,createdAt:'2026-11-20T10:01:00Z'},{id:'project-blocked',role:'assistant',content:blocked,createdAt:'2026-11-20T10:02:00Z'},{id:'ordinary-assistant',role:'assistant',content:`Unmarked response preserves commit ${sha}.`,createdAt:'2026-11-20T10:03:00Z'}];
   const {context,page}=await open(viewport,f);
   try{
    const updates=page.getByRole('region',{name:'Project update'});assert.equal(await updates.count(),2);
    const finished=updates.filter({hasText:'Completed: Synthetic mobile project'}),stopped=updates.filter({hasText:'Project is blocked'});
    const link=finished.getByRole('link',{name:'Open completed application'});assert.equal(await link.getAttribute('href'),preview);assert.equal(await link.getAttribute('target'),'_blank');assert.ok((await stopped.innerText()).includes(action));
    for(const update of [finished,stopped]){const text=await update.innerText();for(const diagnostic of [projectId,sha,timestamp,'provider_retry_pending'])assert.ok(!text.includes(diagnostic));assert.equal(await update.getByLabel('Original project update').isVisible(),false);}
    assert.ok((await page.locator('#message-ordinary-user').innerText()).includes(projectId));assert.ok((await page.locator('#message-ordinary-assistant').innerText()).includes(sha));
    await page.getByRole('region',{name:'Conversation messages'}).evaluate(el=>{el.scrollTop=0;});await evidence(page,`project-updates-${viewport.width}`);await stopped.scrollIntoViewIfNeeded();await evidence(page,`project-update-blocked-${viewport.width}`);
    for(const [update,raw] of [[finished,completed],[stopped,blocked]]){await update.locator('summary').filter({hasText:'Work details'}).click();assert.equal(await update.getByLabel('Original project update').textContent(),raw);await evidence(page,`project-update-original-details-${viewport.width}-${raw===completed?'completed':'blocked'}`);await update.locator('summary').filter({hasText:'Work details'}).click();}
    await geometry(page,{minimumMessages:viewport.height*.45,visibleHeight:viewport.height,label:'marked-project-updates'});assert.deepEqual(f.writes,[]);isolated(f);
   }catch(error){await captureFailure(page,f,`updates-${viewport.width}`,error);throw error;}finally{await context.close();}
  });
 }catch(error){throw new Error(`${error.message}\nDisposable Next log: ${output}`,{cause:error});}
 finally{
  await writeFile(join(evidenceDir,'measurements.json'),JSON.stringify({keyboardQualification:'Headless Chromium viewport proxies and safe-area emulation only; no physical mobile keyboard qualification.',measurements},null,2));
  await browser?.close();if(server&&server.exitCode===null){server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(done=>setTimeout(done,4000))]);if(server.exitCode===null)server.kill('SIGKILL');}await rm(project,{recursive:true,force:true});
 }
});
