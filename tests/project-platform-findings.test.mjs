import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {runScenarioMatrixReport,runControlAudit,runVisualChecks} from '../scripts/project-browser-engine.mjs';
import {MATRIX_PROFILES} from '../scripts/project-visual-check.mjs';
import {attributeIssues,formatPlatformFindings} from '../scripts/project-perception.mjs';

// Every fixture is synthetic: a generic application whose shared layout
// ("host chrome") wraps both the project route and the not-found response.
const PROFILES=['mobile-390-dark','mobile-390-dark-landscape','desktop-dark'].map(id=>MATRIX_PROFILES.find(p=>p.id===id));
const TINY='<a href="/elsewhere" id="shell-help" style="display:inline-block;width:14px;height:14px;overflow:hidden;color:#f4f4f5">Help</a>';
const layout=(chrome,content)=>`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0}body{padding:24px;font:16px sans-serif;background:#0b0b0d;color:#f4f4f5}button{font:16px sans-serif;min-width:96px;min-height:48px;border:2px solid #aaa;background:#333;color:#f4f4f5}</style></head><body><header>${chrome}</header><main>${content}</main></body></html>`;
const project='<h1>Counter</h1><p id="count">0</p><button id="add" type="button" onclick="document.getElementById(\'count\').textContent=\'1\'">Add one</button>';
const contract={path:'/project',scenarios:[{name:'Count once',steps:[{action:'expectVisible',selector:'#count'},{action:'click',selector:'#add'},{action:'expectText',selector:'#count',value:'1'}]}]};
async function withApp({chrome=TINY,content=project,notFoundStatus=404,notFoundChrome=chrome}={},run){
 const server=createServer((request,response)=>{
  response.setHeader('content-type','text/html');
  if(request.url==='/project'){response.end(layout(chrome,content));return;}
  response.statusCode=notFoundStatus;response.end(layout(notFoundChrome,'<h1>Page not found</h1>'));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{return await run('http://127.0.0.1:'+server.address().port);}finally{await new Promise(resolve=>server.close(resolve));}
}

test('attribution is one-for-one per profile, and inspection failures are never excused',()=>{
 const issue={code:'control-size',element:'#help',detail:'Control is 14×14px; 44px minimum for this viewport.'};
 const excused=[{...issue,profiles:['mobile-390-dark']}];
 assert.deepEqual(attributeIssues([issue],excused,'mobile-390-dark'),{project:[],platform:[issue]});
 assert.deepEqual(attributeIssues([issue,issue],excused,'mobile-390-dark'),{project:[issue],platform:[issue]},'a second identical finding is the candidate\'s');
 assert.deepEqual(attributeIssues([issue],excused,'desktop-dark'),{project:[issue],platform:[]},'another profile is not excused');
 assert.deepEqual(attributeIssues([{...issue,detail:'Control is 14×15px; 44px minimum for this viewport.'}],excused,'mobile-390-dark').platform,[]);
 const limit={code:'page-limit',element:'page',detail:'x'};
 assert.deepEqual(attributeIssues([limit],[{...limit,profiles:['mobile-390-dark']}],'mobile-390-dark').project,[limit]);
 assert.match(formatPlatformFindings(excused),/outside the candidate's scope/);assert.equal(formatPlatformFindings([]),'');
});

test('a host-chrome finding present on the control render is excused and listed as a platform finding',{timeout:180_000},async()=>{
 await withApp({},async origin=>{
  const control=await runControlAudit(origin,{profiles:PROFILES});
  assert.equal(control.available,true);assert.match(control.path,/^\/__control__\/[a-f0-9]{24}$/);
  assert.deepEqual(control.findings.map(f=>[f.code,f.element,f.profiles]),[['control-size','#shell-help',['mobile-390-dark','mobile-390-dark-landscape']],['control-size','#shell-help',['desktop-dark']]]);
  const unexcused=await runScenarioMatrixReport(contract,origin,{profiles:PROFILES});
  assert.equal(unexcused.checks[0].passed,false,'without the reference the chrome finding counts');
  const report=await runScenarioMatrixReport(contract,origin,{profiles:PROFILES,excused:control.findings});
  assert.equal(report.checks[0].passed,true,report.checks[0].detail);assert.deepEqual(report.issues,[]);
  assert.deepEqual(report.platformFindings.map(f=>[f.code,f.element,f.profiles]),[['control-size','#shell-help',['mobile-390-dark','mobile-390-dark-landscape']],['control-size','#shell-help',['desktop-dark']]]);
  // Captures are excused only in profiles the control render covered.
  const captures=await runVisualChecks(contract,origin,{excused:control.findings});
  const covered=new Set(PROFILES.map(p=>p.id));
  for(const capture of captures)assert.deepEqual([capture.passed,capture.issues.length,capture.platformIssues.length],covered.has(capture.id)?[true,0,1]:[false,1,0],capture.id);
  const full=await runControlAudit(origin);
  assert.ok((await runVisualChecks(contract,origin,{excused:full.findings})).every(c=>c.passed&&c.platformIssues.length===1));
 });
});

test('soundness: an identical defect added by the candidate still fails, and contract targets are never excused',{timeout:180_000},async()=>{
 // The candidate repeats the very same tiny link (same descriptor and detail) in its own content.
 await withApp({content:project+TINY.replace('id="shell-help"','id="shell-help" data-copy')},async origin=>{
  const control=await runControlAudit(origin,{profiles:PROFILES});
  const report=await runScenarioMatrixReport(contract,origin,{profiles:PROFILES,excused:control.findings});
  assert.equal(report.checks[0].passed,false);
  assert.match(report.checks[0].detail,/#shell-help: Control is 14×14px; 44px minimum for this viewport\. Remedy: /);
  assert.ok(report.platformFindings.length>0,'the original is still a platform finding');
 });
 // A contract step that operates the host-chrome link: its finding is the candidate's to answer for.
 await withApp({},async origin=>{
  const control=await runControlAudit(origin,{profiles:PROFILES});
  const operated={path:'/project',scenarios:[{name:'Open help',steps:[{action:'expectVisible',selector:'#count'},{action:'expectVisible',selector:'#shell-help'}]}]};
  const visible=await runScenarioMatrixReport(operated,origin,{profiles:PROFILES,excused:control.findings});
  assert.equal(visible.checks[0].passed,true,visible.checks[0].detail);
  const tapped={path:'/project',scenarios:[{name:'Open help',steps:[{action:'click',selector:'#shell-help'},{action:'goto',path:'/project'},{action:'expectVisible',selector:'#count'}]}]};
  const report=await runScenarioMatrixReport(tapped,origin,{profiles:PROFILES,excused:control.findings});
  assert.equal(report.checks[0].passed,false);
  assert.ok(report.issues.some(i=>i.source==='target'&&i.code==='control-size'&&i.selector==='#shell-help'),JSON.stringify(report.issues));
 });
});

test('without an obtainable control render nothing is excused',{timeout:180_000},async()=>{
 // The nonexistent path answers 200: not the application's not-found handling.
 await withApp({notFoundStatus:200},async origin=>{
  const control=await runControlAudit(origin,{profiles:PROFILES});
  assert.equal(control.available,false);assert.deepEqual(control.findings,[]);
  assert.ok(control.profiles.every(p=>!p.available&&/HTTP 200/.test(p.reason)),JSON.stringify(control.profiles));
  const report=await runScenarioMatrixReport(contract,origin,{profiles:PROFILES,excused:control.findings});
  assert.equal(report.checks[0].passed,false);assert.deepEqual(report.platformFindings,[]);
 });
});
