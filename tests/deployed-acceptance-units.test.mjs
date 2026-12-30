// Unit execution of the browser engine: classification of every unit as
// COMPLETE (pass or product findings) or INCONCLUSIVE with a typed
// infrastructure reason, on local fixture servers. Pixel perception and the
// control render are on, as on the deployed path.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {acceptanceUnits,assembleMatrixReport,runAcceptanceUnits,classifyInfrastructure} from '../scripts/project-browser-engine.mjs';
import {VISUAL_PROFILES} from '../scripts/project-visual-check.mjs';

const PROFILES=['mobile-390-dark','desktop-dark'].map(id=>VISUAL_PROFILES.find(p=>p.id===id));
const TINY='<a href="/elsewhere" id="shell-help" style="display:inline-block;width:14px;height:14px;overflow:hidden;color:#f4f4f5">Help</a>';
const layout=(chrome,content)=>`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0}body{padding:24px;font:16px sans-serif;background:#0b0b0d;color:#f4f4f5}button{font:16px sans-serif;min-width:96px;min-height:48px;border:2px solid #aaa;background:#333;color:#f4f4f5}</style></head><body><header>${chrome}</header><main>${content}</main></body></html>`;
const project=(countStyle='')=>`<h1>Counter</h1><p id="count" style="${countStyle}">0</p><button id="add" type="button" onclick="document.getElementById('count').textContent='1'">Add one</button>`;
const contract=(expected='1')=>({path:'/project',scenarios:[{name:'Count once',steps:[{action:'expectVisible',selector:'#count'},{action:'click',selector:'#add'},{action:'expectText',selector:'#count',value:expected}]}]});
async function withApp({content=project(),delayMs=0,status=null}={},run){
 const server=createServer((request,response)=>{
  response.setHeader('content-type','text/html');
  if(status){response.statusCode=status;response.end('unavailable');return;}
  if(request.url==='/project'){setTimeout(()=>{if(!response.destroyed)response.end(layout(TINY,content));},delayMs);return;}
  response.statusCode=404;response.end(layout(TINY,'<h1>Page not found</h1>'));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{return await run('http://127.0.0.1:'+server.address().port);}finally{server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));}
}
const timing=[];
async function units(c,origin,{deadlineMs=150_000,profiles=PROFILES,...options}={}){
 const list=acceptanceUnits(c,{profiles});
 const results=await runAcceptanceUnits(c,origin,list,{deadline:Date.now()+deadlineMs,...options});
 for(const r of results)if(r.status!=='waiting')timing.push(r.unit.id.replace(/:[^:]+$/,'').split(':')[0]+' '+r.seconds+'s');
 return new Map(results.map(r=>[r.unit.id,r]));
}

test('classification signals: infrastructure reasons are typed and product outcomes are not',()=>{
 assert.equal(classifyInfrastructure({message:'budget-exceeded: the time allowed ran out'}),'deadline');
 assert.equal(classifyInfrastructure({message:'locator.waitFor: Timeout 20000ms exceeded.',expired:true}),'deadline');
 assert.equal(classifyInfrastructure({message:'page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:1/'}),'network');
 assert.equal(classifyInfrastructure({message:'page.goto: net::ERR_TOO_MANY_REDIRECTS'}),'redirect-loop');
 assert.equal(classifyInfrastructure({message:'anything',serverErrors:[503]}),'server-error');
 assert.equal(classifyInfrastructure({message:'browserType.launch: Target page, context or browser has been closed'}),'browser');
 assert.equal(classifyInfrastructure({message:'Rendered text does not equal approved expected value'}),null);
 assert.equal(classifyInfrastructure({message:'locator.waitFor: Timeout 20000ms exceeded.'}),null,'an element that never appears is the application\'s');
 assert.equal(classifyInfrastructure({message:null,serverErrors:[]}),null);
});

test('all units pass; a host-chrome finding reproduced on the control render is excused (perception on)',{timeout:240_000},async()=>{
 await withApp({},async origin=>{
  const r=await units(contract(),origin,{});
  for(const [id,result] of r)assert.equal(result.status,'complete',id+': '+JSON.stringify(result).slice(0,300));
  for(const p of PROFILES){
   assert.equal(r.get('control:'+p.id).result.available,true);
   const scenario=r.get('scenario-matrix:'+p.id+':0').result;
   assert.equal(scenario.check.passed,true,scenario.check.detail);
   assert.ok(scenario.record.platformIssues.some(i=>i.element==='#shell-help'),'the host-chrome finding is a platform finding');
   const capture=r.get('visual:'+p.id).result;
   assert.equal(capture.passed,true,JSON.stringify(capture.issues));
   assert.ok(Buffer.isBuffer(capture.image)&&capture.platformIssues.length===1);
  }
 });
});

test('unit execution shares one browser locally and gives every unit its own browser where the serverless browser requires it',{timeout:240_000},async()=>{
 const {chromium:playwright}=await import('playwright-core'),{default:chromium}=await import('@sparticuz/chromium');
 const counting=()=>{const launched=[];return{launched,launchBrowser:async()=>{assert.ok(launched.every(b=>!b.isConnected())||launched.length===0,'the previous browser is closed before the next one starts');const b=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args.filter(arg=>arg!=='--single-process'),headless:true});launched.push(b);return b;}};};
 await withApp({},async origin=>{
  const one=[PROFILES[0]],started=acceptanceUnits(contract(),{profiles:one}).length;
  const local=counting(),together=await units(contract(),origin,{profiles:one,launchBrowser:local.launchBrowser});
  for(const [id,result] of together)assert.equal(result.status,'complete',id);
  assert.equal(local.launched.length,1);
  const isolated=counting(),apart=await units(contract(),origin,{profiles:one,launchBrowser:isolated.launchBrowser,freshBrowserPerUnit:true});
  for(const [id,result] of apart)assert.equal(result.status,'complete',id);
  assert.equal(isolated.launched.length,started);
  assert.ok([...local.launched,...isolated.launched].every(b=>!b.isConnected()),'every browser is closed at the end');
 });
});

test('an imperceptible contract target is a COMPLETE product failure even with the control render on',{timeout:240_000},async()=>{
 await withApp({content:project('color:#0b0b0d')},async origin=>{
  const r=await units(contract(),origin,{profiles:PROFILES.slice(0,1)});
  const scenario=r.get('scenario-matrix:'+PROFILES[0].id+':0');
  assert.equal(scenario.status,'complete');
  assert.equal(scenario.result.check.passed,false);
  assert.match(scenario.result.check.detail,/#count/);
  assert.ok(scenario.result.record.issues.some(i=>i.source==='target'&&i.element==='#count'),JSON.stringify(scenario.result.record.issues));
 });
});

test('a failed assertion is a COMPLETE product failure',{timeout:240_000},async()=>{
 await withApp({},async origin=>{
  const r=await units(contract('2'),origin,{profiles:PROFILES.slice(0,1)});
  const scenario=r.get('scenario-matrix:'+PROFILES[0].id+':0');
  assert.equal(scenario.status,'complete');
  assert.equal(scenario.result.check.passed,false);
  assert.match(scenario.result.check.detail,/Rendered text does not equal/);
 });
});

test('a check that failed at the session gate says so and stays a failure; any other failure does not',{timeout:240_000},async()=>{
 const profile=PROFILES[0],c={path:'/project',scenarios:[{name:'Home',steps:[{action:'expectText',selector:'#home',value:'Welcome'}]}]};
 const gate=(style='')=>`<p data-session-gate="unavailable" style="${style}">Session unavailable</p>`;
 assert.match(readFileSync('components/chat-session-gate.tsx','utf8'),/if\(state==='error'\)return <main role="alert" data-session-gate="unavailable"/);
 const unit=content=>withApp({content},async origin=>(await units(c,origin,{profiles:[profile]})).get('scenario-matrix:'+profile.id+':0').result);
 const report=(...results)=>assembleMatrixReport(c,VISUAL_PROFILES.slice(0,results.length),results.map((result,i)=>({profile:VISUAL_PROFILES[i],checks:[result.check],records:[result.record]})),{budgetMs:1,seconds:0}).checks[0];
 const gated=await unit(gate()),missing=await unit('<p>Nothing here</p>');
 assert.deepEqual([report(gated).passed,report(gated).sessionUnavailable],[false,true]);
 assert.equal(report(missing).sessionUnavailable,undefined);
 // Wrong content that is on the page, or something unreadable on it, is the product's.
 assert.equal(report(await unit(gate()+'<p id="home">Wrong</p>')).sessionUnavailable,undefined);
 const pale=report(await unit(gate('color:#333')));
 assert.match(pale.detail,/Rendered visual acceptance failed/);assert.equal(pale.sessionUnavailable,undefined);
 // One profile that failed without the gate decides for the whole check, in either order.
 const both=[gated,{...missing,record:{...missing.record,failure:{...missing.record.failure,message:gated.record.failure.message}}}];
 for(const results of [both,[...both].reverse()])assert.equal(report(...results).sessionUnavailable,undefined);
});

test('a page slower than the invocation deadline is INCONCLUSIVE deadline, never a failure',{timeout:240_000},async()=>{
 await withApp({delayMs:60_000},async origin=>{
  const r=await units(contract(),origin,{profiles:PROFILES.slice(0,1),deadlineMs:8_000,minStartMs:1_000});
  assert.equal(r.get('control:'+PROFILES[0].id).status,'complete');
  const scenario=r.get('scenario-matrix:'+PROFILES[0].id+':0');
  assert.equal(scenario.status,'inconclusive',JSON.stringify(scenario));assert.equal(scenario.reason,'deadline');
  assert.equal(r.get('visual:'+PROFILES[0].id).reason,'deadline');
 });
});

test('a closed port is INCONCLUSIVE network; a 5xx deployment is INCONCLUSIVE server-error',{timeout:240_000},async()=>{
 const port=await new Promise((ok,fail)=>{const s=createNetServer();s.once('error',fail);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?fail(e):ok(p));});});
 const closed=await units(contract(),'http://127.0.0.1:'+port,{profiles:PROFILES.slice(0,1),deadlineMs:60_000});
 const control=closed.get('control:'+PROFILES[0].id);
 assert.equal(control.status,'inconclusive',JSON.stringify(control));assert.equal(control.reason,'network');
 assert.equal(closed.get('scenario-matrix:'+PROFILES[0].id+':0').status,'waiting','nothing runs before its profile\'s control render');
 await withApp({status:503},async origin=>{
  const r=await units(contract(),origin,{profiles:PROFILES.slice(0,1),deadlineMs:60_000});
  const unit=r.get('control:'+PROFILES[0].id);
  assert.equal(unit.status,'inconclusive',JSON.stringify(unit));assert.equal(unit.reason,'server-error');
 });
});

test.after(()=>{console.log('UNIT_SECONDS '+timing.join(', '));});
