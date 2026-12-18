// The incremental deployed acceptance driver with a fake unit runner: budget
// exhaustion and resumption, binding changes, policy bounds, the protection
// handshake, and identity of the final object with the single-shot object.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {assembleMatrixReport} from '../scripts/project-browser-engine.mjs';
import {VISUAL_PROFILES} from '../scripts/project-visual-check.mjs';

const load=modules();
const {advanceAcceptanceUnits,memoryAcceptanceStore,DEPLOYED_ACCEPTANCE_POLICY}=load('@/lib/projects/deployed-acceptance');
const {advanceDeployedPreview,verifyDeployedPreview,PreviewAccessUnavailable}=load('@/lib/projects/preview');
const {acceptanceUnits}=await import('../scripts/project-browser-engine.mjs');

const contract={path:'/pilot',scenarios:[{name:'Opens',steps:[{action:'expectVisible',selector:'#app'}]},{name:'Counts',steps:[{action:'click',selector:'#add'},{action:'expectText',selector:'#count',value:'1'}]}]};
const projectId=randomUUID();
const preview={url:'https://pilot-abcdef123.vercel.app/pilot',headSha:'d'.repeat(40),deploymentId:3,statusId:4};
const binding=(over={})=>({projectId,purpose:'browser_check',headSha:'d'.repeat(40),deploymentId:3,statusId:4,contractHash:'e'.repeat(64),engineVersion:'acceptance-units-1',...over});
const image=Buffer.from([255,216,255,224,1,2,3]);
// Deterministic unit results of a passing deployment with one host-chrome platform finding.
function unitResult(unit){
 if(unit.kind==='control')return{id:unit.profile,available:true,issues:[{code:'control-size',element:'#shell-help',detail:'Control is 14×14px.'}]};
 if(unit.kind==='scenario-matrix'){const name=contract.scenarios[unit.scenario].name;return{check:{name,passed:true,detail:'1 rendered application assertion(s) passed'},
  record:{scenario:name,index:0,profile:unit.profile,passed:true,detail:'ok',failure:null,issues:[],platformIssues:[{code:'control-size',element:'#shell-help',detail:'Control is 14×14px.'}]}};}
 const profile=VISUAL_PROFILES.find(p=>p.id===unit.profile);
 return{...profile,passed:true,issues:[],controlsInspected:2,image,platformIssues:[{code:'control-size',element:'#shell-help',detail:'Control is 14×14px.'}]};
}
// Completes `perCall` units per invocation; the rest are not started (budget gone).
function fakeRunner({perCall=Infinity,fail=null}={}){
 const calls=[];
 const run=async(units,{controls,onUnit})=>{
  calls.push({units:units.map(u=>u.id),controls:Object.keys(controls)});
  const results=[];let n=0;
  for(const unit of units){
   let r;
   if(fail?.(unit))r={unit,status:'inconclusive',started:true,seconds:1,reason:'network',detail:'page.goto: net::ERR_CONNECTION_RESET'};
   else if(n++<perCall)r={unit,status:'complete',seconds:1,result:unitResult(unit)};
   else r={unit,status:'inconclusive',started:false,seconds:0,reason:'deadline',detail:'budget-exceeded'};
   results.push(r);await onUnit(r);
  }
  return results;
 };
 return{calls,open:async()=>run};
}

test('the budget runs out mid-way and the next tick resumes with only the pending units',async()=>{
 const store=memoryAcceptanceStore(),units=acceptanceUnits(contract),runner=fakeRunner({perCall:10});
 const first=await advanceAcceptanceUnits({binding:binding(),units,store,open:runner.open});
 assert.equal(first.state,'pending');assert.equal(first.completed,10);assert.equal(first.reason,null,'running out of budget is not a fault');
 const second=await advanceAcceptanceUnits({binding:binding(),units,store,open:runner.open});
 assert.equal(second.state,'pending');assert.equal(second.completed,20);
 assert.deepEqual(runner.calls[1].units,units.slice(10).map(u=>u.id));
 assert.ok(runner.calls[1].controls.length>=1,'completed control renders are handed to later ticks');
 const third=await advanceAcceptanceUnits({binding:binding(),units,store,open:runner.open});
 assert.equal(third.state,'complete');assert.equal(third.results.size,units.length);
 const again=await advanceAcceptanceUnits({binding:binding(),units,store,open:async()=>{throw Error('must not run');}});
 assert.equal(again.state,'complete','a complete acceptance is read back without running anything');
});

test('a binding change discards the progress',async()=>{
 const store=memoryAcceptanceStore(),units=acceptanceUnits(contract),runner=fakeRunner({perCall:10});
 await advanceAcceptanceUnits({binding:binding(),units,store,open:runner.open});
 await advanceAcceptanceUnits({binding:binding({statusId:5}),units,store,open:runner.open});
 assert.equal(runner.calls[1].units.length,units.length,'a new deployment status starts from nothing');
 const old=await advanceAcceptanceUnits({binding:binding(),units,store,open:runner.open});
 assert.equal(runner.calls[2].units.length,units.length,'the earlier binding was discarded');
 assert.equal(old.state,'pending');
});

test('an inconclusive unit is retried on later ticks and its bound ends as a typed infrastructure stop',async()=>{
 const store=memoryAcceptanceStore(),units=acceptanceUnits(contract),runner=fakeRunner({fail:unit=>unit.id===units[1].id});
 const seen=[];
 for(let i=0;i<DEPLOYED_ACCEPTANCE_POLICY.maxUnitAttempts+2;i++){const r=await advanceAcceptanceUnits({binding:binding(),units,store,open:runner.open});seen.push(r.state);if(r.state==='unavailable'){assert.equal(r.reason,'network');assert.match(r.detail,/stayed inconclusive after 4 attempts/);break;}assert.equal(r.reason,'network');assert.match(r.detail,/retrying on a later tick/);}
 assert.deepEqual(seen,['pending','pending','pending','unavailable']);
 assert.equal(runner.calls.length,DEPLOYED_ACCEPTANCE_POLICY.maxUnitAttempts);
 // The total time bound applies as well.
 // One clock for the store and the driver: the bound is exact, not a race with real time.
 let clock=Date.now();const slow=memoryAcceptanceStore(()=>clock);
 await advanceAcceptanceUnits({binding:binding(),units,store:slow,open:fakeRunner({fail:unit=>unit.id===units[0].id}).open,now:()=>clock});
 clock+=DEPLOYED_ACCEPTANCE_POLICY.maxTotalMs;
 const within=fakeRunner({fail:unit=>unit.id===units[0].id});
 assert.equal((await advanceAcceptanceUnits({binding:binding(),units,store:slow,open:within.open,now:()=>clock})).state,'pending','exactly at the bound the work continues');
 clock+=1;
 const late=await advanceAcceptanceUnits({binding:binding(),units,store:slow,open:fakeRunner().open,now:()=>clock});
 assert.equal(late.state,'unavailable');assert.match(late.detail,/did not complete within 60 minutes/);
});

async function withPreviewEnv(run){
 const keys=['PROJECT_PREVIEW_BYPASS_SECRET','PROJECT_PREVIEW_HOST_PATTERN'],previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 process.env.PROJECT_PREVIEW_BYPASS_SECRET='fixture-only-edge-secret';process.env.PROJECT_PREVIEW_HOST_PATTERN='^pilot-([a-z0-9]{9})\\.vercel\\.app$';
 try{return await run();}finally{for(const k of keys)if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}
}
const granted=async(url,options)=>options.headers['x-vercel-protection-bypass']?new Response(null,{status:302,headers:{'set-cookie':'_vercel_jwt=fixture-cookie; Path=/; Secure; HttpOnly',location:'/'}}):new Response('ok',{status:200});

test('the final object is identical to the single-shot object for the same unit results',async()=>{
 await withPreviewEnv(async()=>{
  const store=memoryAcceptanceStore();let ticks=0;
  const runUnits=async(c,origin,units,options)=>{ticks++;assert.equal(options.deployed,true);assert.equal(options.cookies[0].url,origin+'/');return fakeRunner({perCall:9}).open().then(run=>run(units,options));};
  let progress;
  do progress=await advanceDeployedPreview(preview,contract,projectId,{store,request:granted,runUnits});while(progress.state==='pending'&&ticks<10);
  assert.equal(progress.state,'complete');assert.ok(ticks>1,'completed across several ticks');
  const perProfile=VISUAL_PROFILES.map(profile=>({profile,checks:contract.scenarios.map((_,i)=>unitResult({kind:'scenario-matrix',profile:profile.id,scenario:i}).check),
   records:contract.scenarios.map((_,i)=>({...unitResult({kind:'scenario-matrix',profile:profile.id,scenario:i}).record,index:i}))}));
  const checks=assembleMatrixReport(contract,VISUAL_PROFILES,perProfile,{budgetMs:0,seconds:0}).checks;
  const captures=VISUAL_PROFILES.map(profile=>unitResult({kind:'visual',profile:profile.id}));
  const single=await verifyDeployedPreview(preview,contract,projectId,granted,async()=>checks,async()=>captures);
  const strip=value=>JSON.parse(JSON.stringify(value,(key,v)=>key==='checkedAt'?undefined:v));
  assert.deepEqual(strip(progress.result),strip(single));
  assert.equal(progress.result.passed,true);
  assert.deepEqual(progress.platformFindings.map(f=>[f.code,f.element,f.profiles.length]),[['control-size','#shell-help',6]],'platform findings are reported, never failing');
 });
});

test('a failing protection handshake is retried within the bound before it becomes PreviewAccessUnavailable',async()=>{
 await withPreviewEnv(async()=>{
  const store=memoryAcceptanceStore();let rendered=0;
  const refused=async()=>new Response(null,{status:503});
  const runUnits=async()=>{rendered++;return[];};
  for(let i=1;i<DEPLOYED_ACCEPTANCE_POLICY.maxUnitAttempts;i++){
   const r=await advanceDeployedPreview(preview,contract,projectId,{store,request:refused,runUnits});
   assert.equal(r.state,'pending');assert.equal(r.reason,'protection');
  }
  await assert.rejects(advanceDeployedPreview(preview,contract,projectId,{store,request:refused,runUnits}),error=>error instanceof PreviewAccessUnavailable);
  assert.equal(rendered,0);
  // Missing configuration is not retried.
  delete process.env.PROJECT_PREVIEW_BYPASS_SECRET;
  await assert.rejects(advanceDeployedPreview(preview,contract,projectId,{store:memoryAcceptanceStore(),request:granted,runUnits}),error=>error instanceof PreviewAccessUnavailable);
 });
});
