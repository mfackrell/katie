// Live checks: what a definition of done has the DO do on production, as a person would: click, type, wait for the
// answer, read what the page and the server then say. Unlike the signed-out browser contract they may use a signed-in
// session, real integrations and stored results. The same confinement applies: no request leaves the verified origin.
import {readdirSync,statSync,statfsSync} from 'node:fs';
import {freemem} from 'node:os';
import {confineContext,launchUnitBrowser,localRequestAllowed,protectedPreviewHeaders,classifyInfrastructure} from './project-browser-engine.mjs';
import {INTERACTION,LIMIT,validateLiveScenarios} from './project-live-contract.mjs';

export const LIVE_ENGINE_VERSION='live-1';
/** One check, from its browser start to its last assertion, and the part of it kept for undoing what the check created. */
export const LIVE_SCENARIO_MS=170_000;
const CLEANUP_MS=50_000;
// A browser that died says nothing about the product; what the machine still had says why it may have died.
const room=()=>{
 const disk=statfsSync('/tmp'),largest=readdirSync('/tmp').flatMap(name=>{try{const s=statSync('/tmp/'+name);return[[name,s.blocks*512]];}catch{return[];}}).sort((a,b)=>b[1]-a[1]).slice(0,3);
 return `free: ${Math.round(disk.bavail*disk.bsize/2**20)} MB of disk, ${Math.round(freemem()/2**20)} MB of memory; largest: ${largest.map(([name,size])=>`${name} ${Math.round(size/2**20)} MB`).join(', ')}`;
};
const short=value=>String(value).replace(/\s+/g,' ').trim().slice(0,LIMIT.observed);
const named=(headers,cookies)=>{
 const kept=Object.entries(headers).filter(([k])=>k.toLowerCase()==='cookie').flatMap(([,v])=>String(v).split(';').map(x=>x.trim())).filter(x=>x&&!Object.hasOwn(cookies,x.split('=')[0]));
 const rest=Object.fromEntries(Object.entries(headers).filter(([k])=>k.toLowerCase()!=='cookie'));
 return {...rest,cookie:[...kept,...Object.entries(cookies).map(([k,v])=>k+'='+v)].join('; ')};
};
/**
 * Runs one live check in a browser of its own. The session cookies are added to requests of the verified origin only, on
 * their way out: the page, its scripts and the record of the check never hold them.
 * {status:'complete', passed, detail, observed} or {status:'inconclusive', reason, detail} when the infrastructure failed.
 */
export async function runLiveScenario(scenario,origin,{deadline,run,cookies=[],session,deployed=true,launchBrowser=launchUnitBrowser,...options}){
 validateLiveScenarios([scenario]);
 if(scenario.signedIn&&(!session||!Object.keys(session).length))throw Error('A signed-in check needs a session');
 const end=Math.min(deadline,Date.now()+LIVE_SCENARIO_MS),observed=[],denied=[],serverErrors=[];
 let until=end-(scenario.cleanup?CLEANUP_MS:0);
 const fill=value=>value.replaceAll('{{run}}',run),left=()=>Math.max(1,until-Date.now());
 const note=(step,seen)=>{if(observed.length<LIMIT.records)observed.push({action:step.action,on:short(step.selector??step.path??step.selectors?.join(' | ')??''),seen:short(seen)});};
 let browser,current=null,assertions=0,expired=false;
 try{
  browser=await launchBrowser({...options,deployed},end);
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,viewport:{width:1280,height:900}});
  await confineContext(context,origin,{deployed,deadline:end,denied,serverErrors,hopMs:LIVE_SCENARIO_MS,headers:request=>{
   const base=deployed?protectedPreviewHeaders(request.url(),origin,request.headers(),cookies):request.headers();
   return scenario.signedIn?named(base,session):base;
  }});
  const page=await context.newPage();
  // What the server answered to the page's own requests, so that a check can read the origin of a result the page shows.
  const answers=[];
  page.on('response',response=>{
   if(!['fetch','xhr'].includes(response.request().resourceType())||!response.ok())return;
   const url=new URL(response.url());if(url.origin!==new URL(origin).origin)return;
   const answer={path:url.pathname,query:url.search,text:''};answers.push(answer);if(answers.length>LIMIT.records)answers.shift();
   void response.text().then(body=>{answer.text=body.slice(0,LIMIT.text);},()=>{});
  });
  page.on('popup',popup=>{denied.push('Unexpected popup blocked');void popup.close();});
  const poll=async(seconds,look,failure)=>{
   const stop=Math.min(until,Date.now()+seconds*1000);let last='';
   for(;;){
    const answer=await look().catch(error=>({ok:false,seen:'not available: '+short(error?.message??error)}));
    if(answer.ok)return answer.seen;
    last=answer.seen;
    if(Date.now()>=stop)throw Error(`${failure} (seen: ${short(last)||'nothing'})`);
    await new Promise(r=>setTimeout(r,250));
   }
  };
  const read=async s=>short(await page.locator(fill(s)).first().innerText({timeout:Math.min(3000,left())}));
  const perform=async step=>{
   current=step;
   const wait=step.within??20,ms=Math.min(wait*1000,left());
   if(Date.now()>=until)throw Error('budget-exceeded: the time of this check ran out');
   switch(step.action){
    case'goto':await page.goto(origin+fill(step.path),{waitUntil:'domcontentloaded',timeout:Math.min(30_000,left())});await page.waitForLoadState('networkidle',{timeout:Math.min(8000,left())}).catch(()=>{});break;
    case'click':await page.locator(fill(step.selector)).click({timeout:ms});note(step,'clicked');break;
    case'fill':{
     // A dropdown takes one of its options, by value or text, as a person would choose it.
     const target=page.locator(fill(step.selector)),value=fill(step.value);
     if(await target.evaluate(e=>e.tagName==='SELECT',null,{timeout:ms}))await target.selectOption(value,{timeout:ms});
     else await target.fill(value,{timeout:ms});
     note(step,value);break;}
    case'clickAny':{
     const chosen=await poll(wait,async()=>{
      for(const s of step.selectors){const target=page.locator(fill(s)).first();if(await target.isVisible()&&await target.isEnabled()){await target.click({timeout:Math.min(3000,left())});return{ok:true,seen:s};}}
      return{ok:false,seen:'no usable element'};
     },'None of the elements could be used');
     note(step,chosen);break;}
    case'expectVisible':await page.locator(fill(step.selector)).first().waitFor({state:'visible',timeout:ms});note(step,'visible');assertions++;break;
    case'expectAbsent':await page.locator(fill(step.selector)).first().waitFor({state:'hidden',timeout:ms});note(step,'absent');assertions++;break;
    case'expectText':{const want=fill(step.value);note(step,await poll(wait,async()=>{const seen=await read(step.selector);return{ok:seen===short(want),seen};},`Expected the text ${JSON.stringify(want.slice(0,200))}`));assertions++;break;}
    case'expectMatch':{
     const want=new RegExp(fill(step.pattern),'i');
     note(step,await poll(wait,async()=>{const seen=(await page.locator(fill(step.selector)).allInnerTexts()).join('\n').replace(/\s+/g,' ').trim().slice(0,LIMIT.text);const hit=want.exec(seen);return{ok:Boolean(hit),seen:hit?seen.slice(Math.max(0,hit.index-60)):seen.slice(-LIMIT.observed)};},`Expected text matching /${step.pattern}/`));
     assertions++;break;}
    case'expectApi':{
     const want=new RegExp(fill(step.pattern),'gi'),count=step.count;
     note(step,await poll(wait,async()=>{
      const answer=await page.evaluate(async path=>{const r=await fetch(path,{cache:'no-store',credentials:'same-origin'});return{status:r.status,text:(await r.text()).slice(0,2_000_000)};},fill(step.path));
      const hits=[...answer.text.matchAll(want)],ok=answer.status===200&&(count===undefined?hits.length>0:hits.length===count);
      return{ok,seen:`HTTP ${answer.status}, ${hits.length} match(es)`+(hits[0]?': '+answer.text.slice(Math.max(0,hits[0].index-40),hits[0].index+200):'')};
     },`Expected ${count===undefined?'at least one match':count+' match(es)'} of /${step.pattern}/ from ${step.path}`));
     assertions++;break;}
    case'expectResponse':{
     const want=new RegExp(fill(step.pattern),'gi'),count=step.count,path=fill(step.path);
     // That nothing matches is only known once the page had the whole time to ask and to be answered.
     if(count===0)await page.waitForTimeout(Math.max(0,Math.min(wait*1000,until-Date.now())));
     note(step,await poll(wait,async()=>{
      const own=answers.filter(a=>(path.includes('?')?a.path+a.query:a.path)===path),hits=own.flatMap(a=>[...a.text.matchAll(want)].map(hit=>a.text.slice(Math.max(0,hit.index-40),hit.index+200)));
      return{ok:count===undefined?hits.length>0:hits.length===count,seen:`${own.length} answer(s), ${hits.length} match(es)`+(hits.length?': '+hits.at(-1):'')};
     },`Expected ${count===undefined?'at least one match':count+' match(es)'} of /${step.pattern}/ in the answers of ${path} to the page`));
     assertions++;break;}
    case'repeat':{
     const want=new RegExp(fill(step.until.pattern),'i');let done=false;
     for(let i=0;i<step.max&&!done;i++){for(const inner of step.steps)await perform(inner);current=step;done=want.test(await read(step.until.selector));}
     const seen=await read(step.until.selector);
     if(!done)throw Error(`Repeated ${step.max} times without reaching /${step.until.pattern}/ (seen: ${seen})`);
     note({action:'repeat',selector:step.until.selector},seen);assertions++;break;}
   }
   if(!localRequestAllowed(page.url(),origin))throw Error('Navigation escaped the verified origin');
  };
  // What the check created is undone whether it passed or not. An undo that fails fails the check.
  let used=false,failed=null;
  try{for(const step of scenario.steps){await perform(step);used||=INTERACTION.has(step.action);}}catch(error){failed=error;}
  const failedAt=current,late=Date.now()>=until-50;
  if(scenario.cleanup&&used){until=end;try{for(const step of scenario.cleanup)await perform(step);}catch(error){note({action:'cleanup'},'failed: '+short(error?.message??error));failed??=error;}}
  if(failed){current=failedAt;expired=late;throw failed;}
  if(!assertions)throw Error('No assertions executed');
  // What the confinement kept from leaving the origin is stated; the check itself decides whether the product works.
  const kept=denied.filter(d=>d!=='Local request failed');
  return{status:'complete',passed:true,detail:`${assertions} result(s) read on the live product as required`+(kept.length?`; ${kept.length} request(s) to other hosts were blocked`:''),observed};
 }catch(error){
  const message=short(error?.message??error),reason=classifyInfrastructure({message,serverErrors,expired:expired||Date.now()>=until-50});
  if(reason)return{status:'inconclusive',reason,detail:serverErrors.length?'The deployment answered HTTP '+serverErrors[0]:reason==='browser'?`${message} (${room()})`:message};
  return{status:'complete',passed:false,detail:(current?`${current.action} ${JSON.stringify(short(current.selector??current.path??current.until?.selector??''))}: `:'')+message,observed};
 }finally{await browser?.close().catch(()=>{});}
}
