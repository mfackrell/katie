import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runScenarios,runScenarioMatrix,runScenarioMatrixReport,runAcceptanceUnits,launchLocalChromium,acceptanceBudget} from '../scripts/project-browser-engine.mjs';
import {capturesCutOff} from '../scripts/project-browser-check.mjs';
import {VISUAL_PROFILES,MATRIX_PROFILES} from '../scripts/project-visual-check.mjs';
import {describeProfiles,profileSetLabel,groupFindings,foldFindings,boundedJoin,remedyFor} from '../scripts/project-perception.mjs';

// Every fixture is synthetic: generic pages served by a local server.
async function withApp(handler,run){
 const server=createServer(typeof handler==='string'?(_request,response)=>{response.setHeader('content-type','text/html');response.end(handler);}:handler);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{return await run('http://127.0.0.1:'+server.address().port);}finally{await new Promise(resolve=>server.close(resolve));}
}
const cells=Array.from({length:9},(_,i)=>`<button data-cell="${i}" aria-label="Cell ${i}" onclick="this.textContent=this.textContent||'X'"></button>`).join('');
const board=(css,extra='')=>`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0}body{padding:24px;font:16px sans-serif;background:#0b0b0d;color:#f4f4f5}button{font:inherit;color:inherit;border:0;background:transparent;padding:0}#board{display:grid;grid-template-columns:repeat(3,72px);gap:8px;width:232px}#board>*{width:72px;height:72px;display:block}${css}</style></head><body><h1>Grid</h1><p id="status">Ready to play</p><div id="board">${cells}</div>${extra}</body></html>`;
const VISIBLE='#board button{border:2px solid #aaa;background:#333}',FAINT='#board button{background:rgba(255,255,255,.06)}';
const move={path:'/',scenarios:[{name:'Place a mark',steps:[{action:'expectVisible',selector:'#board'},{action:'click',selector:'[data-cell="0"]'},{action:'expectText',selector:'[data-cell="0"]',value:'X'}]}]};
const ids=list=>list.map(p=>p.id),pick=(...wanted)=>wanted.map(id=>MATRIX_PROFILES.find(p=>p.id===id));
const SAMPLE=pick('mobile-390-dark','mobile-390-dark-landscape','desktop-dark');
const receipt=(checks,contract)=>{assert.deepEqual(checks.map(check=>check.name),contract.scenarios.map(scenario=>scenario.name));for(const check of checks){assert.deepEqual(Object.keys(check),['name','passed','detail']);assert.ok(check.detail.length>=1&&check.detail.length<=2000,String(check.detail.length));}};

test('matrix profiles are data: the six capture profiles, then every phone profile turned sideways',()=>{
 assert.deepEqual(ids(VISUAL_PROFILES),['mobile-390-light','mobile-390-dark','mobile-430-light','mobile-430-dark','desktop-light','desktop-dark']);
 assert.equal(MATRIX_PROFILES.length,10);
 MATRIX_PROFILES.slice(0,6).forEach((entry,i)=>assert.equal(entry,VISUAL_PROFILES[i],'capture profiles keep their place and identity'));
 assert.deepEqual(MATRIX_PROFILES.slice(6),VISUAL_PROFILES.filter(p=>p.isMobile).map(p=>({...p,id:p.id+'-landscape',width:p.height,height:p.width})));
 assert.ok(MATRIX_PROFILES.slice(6).every(p=>p.isMobile&&p.width>p.height));
 assert.ok(Object.isFrozen(MATRIX_PROFILES)&&MATRIX_PROFILES.every(Object.isFrozen));
 assert.equal(new Set(ids(MATRIX_PROFILES)).size,10);assert.ok(ids(MATRIX_PROFILES).every(id=>/^[a-z0-9-]{1,64}$/.test(id)));
 // Wording is derived from whichever list is in force; no literal count.
 assert.equal(describeProfiles(MATRIX_PROFILES),'all 10 mobile/desktop light/dark portrait/landscape profiles');
 assert.equal(describeProfiles(VISUAL_PROFILES),'all 6 mobile/desktop light/dark profiles');
 assert.equal(describeProfiles(SAMPLE),'all 3 mobile/desktop dark portrait/landscape profiles');
 assert.equal(describeProfiles(pick('desktop-light')),'the desktop-light profile');
 assert.equal(profileSetLabel(ids(MATRIX_PROFILES),MATRIX_PROFILES),'all 10 profiles');
 assert.equal(profileSetLabel(ids(VISUAL_PROFILES),VISUAL_PROFILES),'all 6 profiles');
 assert.equal(profileSetLabel(ids(MATRIX_PROFILES.filter(p=>p.isMobile)),MATRIX_PROFILES),'all mobile profiles');
 assert.equal(profileSetLabel(ids(MATRIX_PROFILES.slice(6)),MATRIX_PROFILES),'all landscape phone profiles');
 assert.equal(profileSetLabel(ids(MATRIX_PROFILES.slice(0,4)),MATRIX_PROFILES),'all portrait phone profiles');
 assert.equal(profileSetLabel(['desktop-dark','desktop-light'],MATRIX_PROFILES),'all desktop profiles');
 assert.equal(profileSetLabel(ids(MATRIX_PROFILES.filter(p=>p.colorScheme==='dark')),MATRIX_PROFILES),'all dark profiles');
 assert.equal(profileSetLabel(['mobile-430-dark'],MATRIX_PROFILES),'mobile-430-dark');
 assert.equal(profileSetLabel(['desktop-dark','mobile-390-light'],MATRIX_PROFILES),'mobile-390-light, desktop-dark');
});

test('findings are grouped across profiles and folded into bounded, readable text',()=>{
 const issue=(element,detail,extra={})=>({code:'control-size',element,detail,...extra});
 const small='Control is 20×20px; 44px minimum for this viewport.',desk='Control is 20×20px; 24px minimum for this viewport.';
 const groups=groupFindings([
  {profile:'desktop-dark',issue:issue('#a',desk)},
  {profile:'mobile-390-dark-landscape',issue:issue('#a',small)},
  {profile:'mobile-390-dark',issue:issue('#a',small,{source:'target',action:'click',selector:'#a'})},
  {profile:'mobile-390-dark',issue:issue('#b',small)},{profile:'mobile-390-dark-landscape',issue:issue('#b',small)},
  {profile:'mobile-390-dark',issue:issue('#a',small)}
 ],ids(SAMPLE));
 assert.deepEqual(groups,[
  {code:'control-size',element:'#a',detail:desk,profiles:['desktop-dark'],source:'audit'},
  {code:'control-size',element:'#a',detail:small,profiles:['mobile-390-dark','mobile-390-dark-landscape'],source:'target',action:'click',selector:'#a'},
  {code:'control-size',element:'#b',detail:small,profiles:['mobile-390-dark','mobile-390-dark-landscape'],source:'audit'}
 ]);
 // A contract target is named by its approved selector; every segment ends with its remedy.
 const size=' '+remedyFor('control-size');
 assert.deepEqual(foldFindings(groups,SAMPLE),['desktop-dark: #a: '+desk+size,'all mobile profiles: #a, #b: '+small+size]);
 assert.deepEqual(foldFindings([{...groups[2],source:'target',action:'click',selector:'[data-x="b"]'}],SAMPLE),['all mobile profiles: [data-x="b"]: '+small+size]);
 const many=Array.from({length:7},(_,i)=>({code:'x',element:'#e'+i,detail:'Same finding.',profiles:ids(SAMPLE)}));
 assert.deepEqual(foldFindings(many,SAMPLE),['all 3 profiles: #e0, #e1, #e2, #e3 (+3 more): Same finding.']);
 assert.equal(remedyFor('x'),'');
 assert.equal(boundedJoin(['one','two','three'],100),'one; two; three');
 assert.equal(boundedJoin(['one','two','three'],13),'one (+2 more)');
 assert.equal(boundedJoin(['one','two','three','four'],18),'one; two (+2 more)');
 assert.equal(boundedJoin(['x'.repeat(50),'y'],20).length<=20,true);assert.match(boundedJoin(['x'.repeat(50),'y'],20),/^x+ \(\+1 more\)$/);
 assert.equal(boundedJoin(['x'.repeat(50)],20),'x'.repeat(10));
 for(const limit of [20,40,80,1900]){const text=boundedJoin(Array.from({length:60},(_,i)=>'segment number '+i),limit);assert.ok(text.length<=limit,text);}
});

test('time allowed scales with the contract and the profile list and never drops below the former fixed budgets',()=>{
 const contract=(scenarios,steps)=>({path:'/',scenarios:Array.from({length:scenarios},(_,i)=>({name:'Scenario '+i,steps:Array.from({length:steps},()=>({action:'expectVisible',selector:'#board'}))}))});
 assert.deepEqual(acceptanceBudget(contract(1,1)),{scenarios:1,steps:1,profiles:10,matrixMs:150_000,captureMs:75_000,controlMs:30_000,totalMs:255_000});
 const sizes=[[1,1],[2,5],[3,10],[5,10],[10,8],[20,5]].map(([scenarios,steps])=>acceptanceBudget(contract(scenarios,steps)));
 for(let i=1;i<sizes.length;i++)assert.ok(sizes[i].matrixMs>=sizes[i-1].matrixMs,JSON.stringify(sizes));
 assert.ok(sizes.every(budget=>budget.matrixMs>=150_000&&budget.captureMs>=75_000&&budget.totalMs===budget.controlMs+budget.matrixMs+budget.captureMs));
 // Each further step, scenario and profile adds its own allowance.
 const base=acceptanceBudget(contract(4,10)),step=acceptanceBudget(contract(4,11)),scenario=acceptanceBudget(contract(5,8));
 assert.ok(base.matrixMs>150_000);
 const perStep=(step.matrixMs-base.matrixMs)/(4*10),perScenario=(scenario.matrixMs-base.matrixMs)/10;
 assert.ok(perStep>=420,'at least three times the measured 0.14 s per measured step: '+perStep);assert.ok(perScenario>=2_400,'at least three times the measured 0.8 s per scenario: '+perScenario);
 assert.ok(acceptanceBudget(contract(4,10),{profiles:VISUAL_PROFILES}).matrixMs<base.matrixMs);
 assert.equal(acceptanceBudget(contract(4,10),{profiles:VISUAL_PROFILES}).profiles,6);
 // The largest contract the validator admits: 20 scenarios, 100 steps.
 const largest=acceptanceBudget(contract(20,5));assert.deepEqual([largest.scenarios,largest.steps],[20,100]);assert.ok(largest.totalMs<=20*60_000,String(largest.totalMs));
 assert.throws(()=>acceptanceBudget({path:'/',scenarios:[]}));
});

test('every scenario runs at every matrix viewport and theme, landscape included, and yields one check per scenario',{timeout:120_000},async()=>{
 const seen=new Map();
 const page=board(VISIBLE,'<script>fetch("/seen?"+innerWidth+"x"+innerHeight+"-"+(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"))</script>');
 const contract={path:'/',scenarios:[move.scenarios[0],{name:'Status is shown',steps:[{action:'expectText',selector:'#status',value:'Ready to play'}]}]};
 await withApp((request,response)=>{
  if(request.url.startsWith('/seen?')){const key=request.url.slice(6);seen.set(key,(seen.get(key)??0)+1);response.statusCode=204;response.end();return;}
  response.setHeader('content-type','text/html');response.end(page);
 },async origin=>{
  const checks=await runScenarioMatrix(contract,origin);
  receipt(checks,contract);
  assert.deepEqual(checks,contract.scenarios.map(scenario=>({name:scenario.name,passed:true,detail:'Approved rendered application assertions passed in all 10 mobile/desktop light/dark portrait/landscape profiles'})));
  assert.deepEqual([...seen].sort(),MATRIX_PROFILES.map(p=>[`${p.width}x${p.height}-${p.colorScheme}`,contract.scenarios.length]).sort());
  assert.ok(seen.has('844x390-dark')&&seen.has('932x430-light'));
  seen.clear();
  const six=await runScenarioMatrix(contract,origin,{profiles:VISUAL_PROFILES});
  assert.ok(six.every(check=>check.passed&&check.detail==='Approved rendered application assertions passed in all 6 mobile/desktop light/dark profiles'),JSON.stringify(six));
  assert.equal(seen.size,6);
 });
});

test('an invisible board and its cells are rejected in portrait and in landscape',{timeout:120_000},async()=>{
 await withApp(board(FAINT),async origin=>{
  const report=await runScenarioMatrixReport(move,origin);
  receipt(report.checks,move);
  assert.equal(report.checks[0].passed,false);
  // Each failing target is named by selector and profile set, with measured and required values and a remedy.
  const detail=report.checks[0].detail,measured=/Contract target is not perceivable: no legible text, no boundary with a 3:1 step and no 3:1 paint against its rendered backdrop \(boundary drawn along \d+% of its weakest edge, 60% required; \d+ px painted at 3:1, \d+ px required, strongest measured 1\.\d:1\)\. Remedy: give the element a fill or border with at least 3:1 contrast/;
  assert.match(detail,new RegExp('^Rendered visual acceptance failed: all 10 profiles: #board: '+measured.source));
  assert.match(detail,new RegExp('; all 10 profiles: \\[data-cell="0"\\]: '+measured.source));
  assert.match(detail,/; all 10 profiles: button Cell 0, button Cell 1, button Cell 2, button Cell 3 \(\+5 more\): Empty interactive control has no visible fill, border, icon or text\. Remedy: /);
  assert.ok(detail.length<=1900);
  assert.deepEqual(report.profiles,ids(MATRIX_PROFILES));assert.deepEqual(report.failures,[]);assert.deepEqual(report.platformFindings,[]);
  const targets=report.issues.filter(issue=>issue.source==='target');
  assert.deepEqual(targets.map(issue=>[issue.code,issue.element,issue.action,issue.selector,issue.attribution,issue.scenarios]),[
   ['imperceptible-target','#board','expectVisible','#board','project',['Place a mark']],
   ['imperceptible-target','button Cell 0','click','[data-cell="0"]','project',['Place a mark']]]);
  for(const issue of targets)assert.deepEqual(issue.profiles,ids(MATRIX_PROFILES),'portrait, landscape and desktop alike');
  assert.equal(report.issues.filter(issue=>issue.source==='audit'&&issue.code==='undiscernible-control').length,9);
  assert.ok(report.budgetMs>=150_000&&report.seconds>0);
  // Without pictures (perception:false, the deployed default) declared paint is taken at its word.
  const blind=await runScenarioMatrix(move,origin,{profiles:SAMPLE,perception:false});
  assert.deepEqual(blind,[{name:'Place a mark',passed:true,detail:'Approved rendered application assertions passed in all 3 mobile/desktop dark portrait/landscape profiles'}]);
 });
});

test('a defect that exists only on a phone held sideways fails the matrix and names those profiles',{timeout:120_000},async()=>{
 const landscapeOnly=VISIBLE+'@media (orientation:landscape) and (max-height:500px){#board button{border-color:#0b0b0d;background:#0b0b0d}}';
 await withApp(board(landscapeOnly),async origin=>{
  const report=await runScenarioMatrixReport(move,origin);
  receipt(report.checks,move);
  assert.equal(report.checks[0].passed,false);
  assert.match(report.checks[0].detail,/^Rendered visual acceptance failed: all landscape phone profiles: #board: Contract target is not perceivable.*; all landscape phone profiles: \[data-cell="0"\]: Contract target is not perceivable/);
  assert.doesNotMatch(report.checks[0].detail,/desktop|all 10 profiles|all mobile profiles/);
  const landscape=ids(MATRIX_PROFILES.slice(6));
  assert.ok(report.issues.length>0&&report.issues.every(issue=>JSON.stringify(issue.profiles)===JSON.stringify(landscape)),JSON.stringify(report.issues.map(issue=>issue.profiles)));
  // The six capture profiles alone cannot see it.
  assert.equal((await runScenarioMatrix(move,origin,{profiles:VISUAL_PROFILES}))[0].passed,true);
 });
});

test('functional failures name profile, step, action and selector, and keep the findings made before them',{timeout:120_000},async()=>{
 const page=board(VISIBLE,'<div id="tiny" style="width:20px;height:20px;border:2px solid #aaa;background:#333"></div><p class="twin">One</p><script>if(innerWidth>1000)document.body.insertAdjacentHTML("beforeend","<p class=\\"twin\\">Two</p>")</script>');
 const contract={path:'/',scenarios:[
  {name:'Operate then assert',steps:[{action:'click',selector:'#tiny'},{action:'expectVisible',selector:'.twin'}]},
  {name:'Board is shown',steps:[{action:'expectVisible',selector:'#board'}]}]};
 await withApp(page,async origin=>{
  const report=await runScenarioMatrixReport(contract,origin,{profiles:SAMPLE});
  receipt(report.checks,contract);
  const [first,second]=report.checks;
  assert.equal(first.passed,false);
  assert.match(first.detail,/^desktop-dark: step 2 expectVisible "\.twin": locator\.waitFor: Error: strict mode violation/);
  assert.ok(first.detail.endsWith('; Rendered visual acceptance failed: all mobile profiles: #tiny: Control is 20×20px; 44px minimum for this viewport.'+' Remedy: enlarge the hit area (padding or minimum width and height) to at least the stated size.'+'; desktop-dark: #tiny: Control is 20×20px; 24px minimum for this viewport.'+' Remedy: enlarge the hit area (padding or minimum width and height) to at least the stated size.'),first.detail);
  assert.deepEqual(second,{name:'Board is shown',passed:true,detail:'Approved rendered application assertions passed in all 3 mobile/desktop dark portrait/landscape profiles'});
  assert.equal(report.failures.length,1);
  const {message,...failure}=report.failures[0];
  assert.deepEqual(failure,{scenario:'Operate then assert',profiles:['desktop-dark'],step:2,action:'expectVisible',selector:'.twin'});
  assert.match(message,/strict mode violation/);assert.ok(message.length<=600);
  assert.deepEqual(report.issues.map(issue=>[issue.code,issue.element,issue.profiles,issue.source,issue.action,issue.selector,issue.scenarios]),[
   ['control-size','#tiny',['mobile-390-dark','mobile-390-dark-landscape'],'target','click','#tiny',['Operate then assert']],
   ['control-size','#tiny',['desktop-dark'],'target','click','#tiny',['Operate then assert']]]);
 });
});

test('long finding lists stay inside the receipt limit and say how much was left out',{timeout:120_000},async()=>{
 const links=Array.from({length:30},(_,i)=>`<a href="/" id="link-${i}" style="display:inline-block;color:#f4f4f5;width:${10+i}px;height:12px;overflow:hidden">Go to the destination with a long descriptive name number ${i}</a>`).join(' ');
 await withApp(board(VISIBLE,links),async origin=>{
  const report=await runScenarioMatrixReport(move,origin,{profiles:pick('mobile-390-dark')});
  receipt(report.checks,move);
  assert.equal(report.checks[0].passed,false);assert.ok(report.checks[0].detail.length<=1900);
  assert.match(report.checks[0].detail,/^Rendered visual acceptance failed: mobile-390-dark: #link-0: Control is 10×12px; 44px minimum for this viewport\. Remedy: [^;]+\.; mobile-390-dark: #link-1: /);
  assert.match(report.checks[0].detail,/ \(\+\d+ more\)$/);
  assert.equal(report.issues.length,24,'the engine keeps its per-scenario finding cap');
 });
});

test('running out of time is an explicit budget-exceeded failure in every affected profile, never a pass',{timeout:120_000},async()=>{
 const contract={path:'/',scenarios:[move.scenarios[0],{name:'Status is shown',steps:[{action:'expectText',selector:'#status',value:'Ready to play'}]}]};
 await withApp(board(VISIBLE),async origin=>{
  const none=await runScenarioMatrixReport(contract,origin,{timeout:1});
  receipt(none.checks,contract);
  for(const check of none.checks){
   assert.equal(check.passed,false);
   assert.match(check.detail,/budget-exceeded: the time allowed for rendered acceptance ran out before this profile started; no result was assumed/);
   assert.doesNotMatch(check.detail,/passed/);
  }
  assert.ok(none.failures.length>=2&&none.failures.every(failure=>failure.message.startsWith('budget-exceeded: ')&&failure.step===null));
  assert.deepEqual([...new Set(none.failures.flatMap(failure=>failure.profiles))].sort(),ids(MATRIX_PROFILES).sort());
  assert.equal(none.budgetMs,1);
  // Time runs out part-way: profiles that finished are not reported, the others fail.
  const partial=await runScenarioMatrixReport(contract,origin,{timeout:4_000});
  receipt(partial.checks,contract);
  for(const check of partial.checks){assert.equal(check.passed,false);assert.match(check.detail,/budget-exceeded: /);}
  const unfinished=new Set(partial.failures.flatMap(failure=>failure.profiles));
  assert.ok(partial.failures.every(failure=>failure.message.startsWith('budget-exceeded: ')),JSON.stringify(partial.failures));
  assert.ok(unfinished.has('mobile-430-dark-landscape')&&unfinished.size<10&&unfinished.size>0,[...unfinished].join());
 });
});

// ---- a limit that the end of the budget cut ----
// A page load, a step or a launch gets its own limit or what is left of the budget, whichever is less. The timer of a cut
// limit can fire a few milliseconds before the clock reaches the deadline. Every stand-in below times out at once, with
// the clock far from the deadline: only the limit it was given tells the two cases apart.
const timeout=(operation,ms)=>Object.assign(Error(`${operation}: Timeout ${Math.round(ms)}ms exceeded.`),{name:'TimeoutError'});
const LOCAL='http://127.0.0.1:9',CUT=5_000,ENOUGH=60_000,EXPIRED='budget-exceeded: the time allowed for rendered acceptance ran out ';
const press={path:'/',scenarios:[{name:'Press',steps:[{action:'click',selector:'#go'},{action:'expectText',selector:'#state',value:'Done'}]}]};
const standIn=({goto=async()=>null,click=async()=>{},innerText=async()=>'Done',request}={})=>({isConnected:()=>true,close:async()=>{},newContext:async()=>{
 let handler;
 return{routeWebSocket:async()=>{},close:async()=>{},route:async(_,handle)=>{handler=handle;},newPage:async()=>({
  on:()=>{},url:()=>LOCAL+'/',screenshot:async()=>Buffer.from([255,216,1]),
  goto:async(url,options)=>{for(const one of [request??[]].flat())await handler(one);return goto(options.timeout);},
  locator:()=>({waitFor:async()=>{},click:options=>click(options.timeout),innerText:options=>innerText(options.timeout)})})};
}});
const outcome=async(parts,limit,contract=press)=>{const signals=[],[check]=await runScenarios(contract,LOCAL,{browser:standIn(parts),timeout:limit,signals});return{detail:check.detail,passed:check.passed,expired:signals[0].expired};};

test('a page load or a step cut off by the end of the budget is an expired budget, whatever the clock says',async()=>{
 assert.deepEqual(await outcome({},CUT),{detail:'1 rendered application assertion(s) passed',passed:true,expired:false});
 for(const [operation,name] of [['goto','page.goto'],['click','locator.click'],['innerText','locator.innerText']]){
  const parts={[operation]:async limit=>{throw timeout(name,limit);}};
  // The budget left less than the operation may take.
  const cut=await outcome(parts,CUT);
  assert.match(cut.detail,new RegExp('^'+EXPIRED+'during this scenario; no result was assumed \\('+name.replace('.','\\.')+': Timeout (?:5000|49\\d\\d)ms exceeded\\.\\)$'));
  assert.deepEqual([cut.passed,cut.expired],[false,true]);
  // The operation had all the time it may take: the page did not answer.
  assert.deepEqual(await outcome(parts,ENOUGH),{detail:name+': Timeout 10000ms exceeded.',passed:false,expired:false});
  // Only a timeout is a matter of time.
  assert.deepEqual(await outcome({[operation]:async()=>{throw Error(name+': net::ERR_ABORTED');}},CUT),{detail:name+': net::ERR_ABORTED',passed:false,expired:false});
 }
});

test('a text that does not come in what the budget left is an expired budget, and in the full time of a step the page is wrong',async t=>{
 // The clock stops one millisecond before the deadline, where the waiting ends.
 const wait=async limit=>{
  let now=Date.now(),first,stopped=null;
  const clock=t.mock.method(Date,'now',()=>stopped??(first??=now,now++));
  try{return await outcome({innerText:async()=>{stopped=first+Math.min(limit,10_050)-1;return'Loading';}},limit);}finally{clock.mock.restore();}
 };
 const cut=await wait(CUT);
 assert.equal(cut.detail,EXPIRED+'during this scenario; no result was assumed (Rendered text does not equal approved expected value)');assert.equal(cut.expired,true);
 assert.deepEqual(await wait(ENOUGH),{detail:'Rendered text does not equal approved expected value',passed:false,expired:false});
});

test('a page that is closed when the budget ends is an expired budget, and so is any error once the clock has passed the end',async t=>{
 const start=Date.now();let now=start;t.mock.method(Date,'now',()=>now);
 const closed='locator.click: Target page, context or browser has been closed',told=EXPIRED+'during this scenario; no result was assumed ('+closed+')';
 // The timer closes the page while the clock still stands before the end.
 let end;const browser=standIn({click:()=>new Promise((_,fail)=>{end=()=>fail(Error(closed));})}),open=browser.newContext,signals=[];
 browser.newContext=async()=>({...await open(),close:async()=>end?.()});
 const [check]=await runScenarios(press,LOCAL,{browser,timeout:50,signals});
 assert.deepEqual([check.detail,signals[0].expired],[told,true]);
 const late=await outcome({click:async()=>{now=start+ENOUGH;throw Error(closed);}},ENOUGH);assert.deepEqual([late.detail,late.expired],[told,true]);
 now=start;assert.deepEqual(await outcome({click:async()=>{throw Error(closed);}},ENOUGH),{detail:closed,passed:false,expired:false});
});

test('a request that the budget cut off is an expired budget, and a request that fails is the failure of the page',async()=>{
 const request=(fetch,url=LOCAL+'/data')=>({request:()=>({url:()=>url,method:()=>'GET',headers:()=>({}),isNavigationRequest:()=>false,resourceType:()=>'fetch'}),abort:async()=>{},fetch:async options=>fetch(options.timeout)});
 const slow=request(async limit=>{throw timeout('route.fetch',limit);}),broken=request(async()=>{throw Error('connect ECONNREFUSED');});
 const cut=await outcome({request:slow},CUT);
 assert.deepEqual([cut.detail,cut.expired],[EXPIRED+'while the page was loading; no result was assumed',true]);
 for(const [parts,limit] of [[{request:slow},ENOUGH],[{request:broken},CUT],[{request:broken},ENOUGH]])assert.deepEqual(await outcome(parts,limit),{detail:'Local request failed',passed:false,expired:false});
 // A request the page must not make is its failure, whatever else the budget cut off.
 const forbidden=request(null,'https://outside.invalid/data');
 assert.deepEqual(await outcome({request:[slow,forbidden]},CUT),{detail:'External or unsupported request blocked',passed:false,expired:false});
});

test('the matrix and a unit read a cut limit the same way',async()=>{
 const browser=standIn({goto:async limit=>{throw timeout('page.goto',limit);}}),profiles=pick('desktop-dark');
 const matrix=async limit=>(await runScenarioMatrixReport(press,LOCAL,{browser,profiles,perception:false,timeout:limit})).failures.map(failure=>failure.message);
 const [message]=await matrix(CUT);assert.ok(message.startsWith(EXPIRED+'during this scenario; no result was assumed (page.goto: Timeout '),message);
 assert.deepEqual(await matrix(ENOUGH),['page.goto: Timeout 10000ms exceeded.']);
 const unit=async limit=>{const [result]=await runAcceptanceUnits(press,LOCAL,[{id:'x',kind:'scenario-matrix',profile:'desktop-dark',scenario:0}],{deadline:Date.now()+limit,minStartMs:0,launchBrowser:async()=>browser,controls:{'desktop-dark':{id:'desktop-dark',available:true,issues:[]}},perception:false});return[result.status,result.reason];};
 assert.deepEqual(await unit(CUT),['inconclusive','deadline']);assert.deepEqual(await unit(ENOUGH),['inconclusive','network']);
});

test('a browser that does not start in what the budget left is an expired budget, in the matrix and in a unit',{timeout:60_000},async t=>{
 const start=limit=>launchLocalChromium(async allowed=>{throw timeout('browserType.launch',allowed);},Date.now()+limit).catch(error=>[error.message.replace(/\d+/,'N'),error.expired]);
 assert.deepEqual(await start(CUT),['browserType.launch: Timeout Nms exceeded.',true]);
 assert.deepEqual(await start(ENOUGH),['browserType.launch: Timeout Nms exceeded.',undefined]);
 assert.equal(await launchLocalChromium(async()=>{throw Error('spawn ENOENT');},Date.now()+CUT).catch(error=>error.expired),undefined);
 const units=[{id:'x',kind:'control',profile:'desktop-dark'}],unit=async limit=>(await runAcceptanceUnits(press,LOCAL,units,{deadline:Date.now()+limit,minStartMs:0,launchBrowser:(_,deadline)=>launchLocalChromium(async allowed=>{throw timeout('browserType.launch',allowed);},deadline)}))[0].reason;
 assert.deepEqual([await unit(CUT),await unit(ENOUGH)],['deadline','browser']);
 // A real launch of a program that never answers and runs as long as its file exists, on a clock that never reaches the deadline.
 const directory=mkdtempSync(join(tmpdir(),'never-starts-')),executablePath=join(directory,'browser');
 try{
  writeFileSync(executablePath,'#!/bin/sh\nwhile [ -e "$0" ]; do sleep .2; done\n');chmodSync(executablePath,0o700);
  const now=Date.now();t.mock.method(Date,'now',()=>now);
  const report=await runScenarioMatrixReport(press,LOCAL,{executablePath,profiles:pick('desktop-dark'),timeout:1_000});
  assert.equal(report.failures.length,1);assert.match(report.failures[0].message,new RegExp('^'+EXPIRED+'in this profile; no result was assumed \\(browserType\\.launch: Timeout 1000ms exceeded'));
  // The deployed check starts a browser for every scenario, in a way of its own.
  const preview='https://fixture.vercel.app',deployed=await runScenarioMatrixReport(press,preview,{deployed:true,cookies:[{url:preview+'/'}],executablePath,profiles:pick('desktop-dark'),timeout:1_000});
  assert.equal(deployed.failures[0].message.slice(0,EXPIRED.length+16),report.failures[0].message.slice(0,EXPIRED.length+16));
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('a browser closed by the end of the budget before it gave a page is an expired budget, in the matrix and in a unit',async t=>{
 const now=Date.now();t.mock.method(Date,'now',()=>now);
 const closed='browser.newContext: Target page, context or browser has been closed',browser={isConnected:()=>true,close:async()=>{},newContext:()=>new Promise((_,fail)=>setTimeout(()=>fail(Error(closed)),120))};
 const matrix=async limit=>(await runScenarioMatrixReport(press,LOCAL,{browser,profiles:pick('desktop-dark'),perception:false,timeout:limit})).failures[0].message;
 assert.deepEqual([await matrix(30),await matrix(ENOUGH)],[EXPIRED+'in this profile; no result was assumed ('+closed+')',closed]);
 const unit=async limit=>(await runAcceptanceUnits(press,LOCAL,[{id:'x',kind:'scenario-matrix',profile:'desktop-dark',scenario:0}],{deadline:now+limit,minStartMs:0,launchBrowser:async()=>browser,controls:{'desktop-dark':{id:'desktop-dark',available:true,issues:[]}},perception:false}))[0].reason;
 assert.deepEqual([await unit(30),await unit(ENOUGH)],['deadline','browser']);
});

test('captures cut off by the time limit are no verdict, unless something else speaks against the page',()=>{
 const clean={issues:[],failures:[]},spent={issues:[],failures:[{message:EXPIRED+'before this profile started; no result was assumed'}]};
 const good={passed:true},bad={passed:false},kept={expired:false},cut={expired:true};
 assert.equal(capturesCutOff(clean,[good,bad],[kept,cut]),true);
 assert.equal(capturesCutOff(spent,[bad,bad],[cut,cut]),true);
 // Nothing was cut off.
 assert.equal(capturesCutOff(clean,[good,good],[kept,kept]),false);assert.equal(capturesCutOff(clean,[good,bad],[kept,kept]),false);
 // A defect of the page stays a failure.
 assert.equal(capturesCutOff(clean,[bad,bad],[kept,cut]),false);
 assert.equal(capturesCutOff({...clean,issues:[{code:'control-size'}]},[good,bad],[kept,cut]),false);
 assert.equal(capturesCutOff({...clean,failures:[{message:'Rendered text does not equal approved expected value'}]},[good,bad],[kept,cut]),false);
});
