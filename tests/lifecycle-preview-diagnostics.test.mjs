import test from 'node:test';
import vm from 'node:vm';
import {MATRIX_PROFILES,VISUAL_PROFILES} from '../scripts/project-visual-check.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {previewTransport,preserveFinalBrowserEvidence,syntheticPreviewOrigin} from './helpers/lifecycle-preview-transport.mjs';

async function fixture(t,{passed=false,missing=false,malformed=false}={}){
 const root=mkdtempSync(join(tmpdir(),'final-browser-diagnostics-')),runtime=join(root,'runtime'),workspace=join(root,'workspace');
 for(const p of [runtime,workspace,join(runtime,'project-tools')])mkdirSync(p,{recursive:true});
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const context={projectId:'synthetic-project',contractHash:'b'.repeat(64),contract:{path:'/pilot',scenarios:[{name:'Recovered',steps:[{action:'expectText',selector:'#state',value:'Recovered'}]}]}};
 const headSha='a'.repeat(40),receipt={version:1,projectId:context.projectId,contractHash:context.contractHash,headSha,passed,checks:[{name:'Recovered',passed,detail:passed?'All frozen assertions passed':'Actual bounded failure detail from final browser runner'}]};
 // A real subprocess executes this explicit boundary double, never production
 // browser assertions. The transport must preserve its failure unchanged.
 writeFileSync(join(runtime,'project-tools/project-browser-check.mjs'),`import {writeFileSync} from 'node:fs';export async function checkProject(options){console.error('isolated runner stderr; Bearer fixture-secret-token');${malformed?"writeFileSync(options.output,'{malformed');return {passed:false};":missing?"process.exitCode=1;return null;":`const receipt=${JSON.stringify(receipt)};writeFileSync(options.output,JSON.stringify(receipt));return receipt;`}}`);
 const state={context,completion:{reviewedHeadSha:headSha},continued:{runtime,workspace}},trace=[];
 const real={verifyDeployedPreview:async(preview,contract,_project,_fetch,run)=>run(contract,syntheticPreviewOrigin,{deployed:true,cookies:[{url:syntheticPreviewOrigin+'/'}]})};
 const invoke=()=>previewTransport(real,{fixture:state,trace}).verifyDeployedPreview({url:syntheticPreviewOrigin+'/pilot',headSha},context.contract,context.projectId);
 return{root,runtime,workspace,state,trace,receipt,invoke};
}

test('failed final browser preserves exact receipt and bounded exit evidence through outer cleanup',async t=>{
 const f=await fixture(t);await assert.rejects(f.invoke(),error=>{
  assert.match(error.message,/Actual bounded failure detail/);assert.match(error.message,/isolated runner stderr/);assert.equal(error.actual,1);return true;
 });
 assert.equal(f.state.finalBrowser,undefined,'A failed browser never becomes accepted evidence');
 assert.doesNotMatch(f.state.finalBrowserAttempt.log,/fixture-secret-token/);assert.match(f.state.finalBrowserAttempt.log,/REDACTED/);
 assert.equal(f.state.finalBrowserAttempt.code,1);assert.equal(f.state.finalBrowserAttempt.signal,null);assert.equal(f.state.finalBrowserAttempt.timedOut,false);
 assert.deepEqual(f.state.finalBrowserAttempt.receipt,f.receipt);
 const destination=join(f.root,'uploaded');preserveFinalBrowserEvidence(f.runtime,destination,'adequate');
 rmSync(f.runtime,{recursive:true,force:true});rmSync(f.workspace,{recursive:true,force:true});
 assert.deepEqual(JSON.parse(readFileSync(join(destination,'adequate-final-project-browser.json'))),f.receipt);
 assert.deepEqual(JSON.parse(readFileSync(join(destination,'adequate-final-project-browser-attempt.json'))),f.state.finalBrowserAttempt);
 const source=readFileSync('tests/helpers/qualify-resource-lifecycle.mjs','utf8');
 assert.ok(source.indexOf('preserveFinalBrowserEvidence(result.runtime,destination,label)')>source.lastIndexOf('}finally{'),'The existing always-uploaded qualification artifact gets final evidence before cleanup');
});

test('missing final receipt retains nonzero exit and stderr without inventing checks',async t=>{
 const f=await fixture(t,{missing:true});await assert.rejects(f.invoke(),/isolated runner stderr/);
 assert.equal(f.state.finalBrowserAttempt.code,1);assert.equal(f.state.finalBrowserAttempt.receipt,undefined);assert.match(f.state.finalBrowserAttempt.receiptReadError,/ENOENT/);
 const destination=join(f.root,'uploaded');preserveFinalBrowserEvidence(f.runtime,destination,'adequate');
 assert.equal(existsSync(join(destination,'adequate-final-project-browser.json')),false);assert.ok(existsSync(join(destination,'adequate-final-project-browser-attempt.json')));
});

test('passing final browser keeps the same immutable receipt and acceptance behavior',async t=>{
 const f=await fixture(t,{passed:true});assert.deepEqual(await f.invoke(),f.receipt.checks);assert.deepEqual(f.state.finalBrowser,f.receipt);
 assert.equal(f.state.finalBrowserAttempt.code,0);assert.equal(f.trace.at(-1).boundary,'actual_local_final_browser');
});


test('malformed final receipt remains available without fabricated acceptance',async t=>{
 const f=await fixture(t,{malformed:true});await assert.rejects(f.invoke(),/receiptReadError/);
 assert.equal(f.state.finalBrowserAttempt.receipt,undefined);assert.equal(f.state.finalBrowser,undefined);
 const destination=join(f.root,'uploaded');preserveFinalBrowserEvidence(f.runtime,destination,'adequate');
 assert.equal(readFileSync(join(destination,'adequate-final-project-browser.json'),'utf8'),'{malformed');
});

test('shortage fixture requires the exact expected text failure in every profile of the matrix',()=>{
 const source=readFileSync('tests/helpers/qualify-resource-lifecycle.mjs','utf8');
 const statement=source.split('\n').find(line=>line.includes('assert.deepEqual(initialBrowser.checks,'));assert.ok(statement);
 const context={contract:{scenarios:[{name:'Recovered'}]}},every='all '+MATRIX_PROFILES.length+' profiles',detail=every+': step 1 expectText "#state": Rendered text does not equal approved expected value';
 const validate=checks=>vm.runInNewContext('const initialBrowser=JSON.parse(serialized);'+statement,{assert,MATRIX_PROFILES,VISUAL_PROFILES,context,serialized:JSON.stringify({checks})});
 const check={name:'Recovered',passed:false,detail};validate([check]);
 for(const changed of [{...check,passed:true},{...check,detail:'Rendered text does not equal approved expected value'},
  {...check,detail:detail.replace(every,'all '+(MATRIX_PROFILES.length-1)+' profiles')},{...check,detail:detail.replace(every,MATRIX_PROFILES.slice(1).map(p=>p.id).join(', '))},
  {...check,detail:detail.replace('Rendered text does not equal approved expected value','Chromium launch failed')},{...check,detail:detail.replace('step 1','step 2')},
  {...check,name:'Different assertion'}])assert.throws(()=>validate([changed]),{code:'ERR_ASSERTION'});
});

test('incremental acceptance answers every unit from one trusted receipt and its stored pictures',async t=>{
 const f=await fixture(t,{passed:true}),headSha=f.receipt.headSha,dir=join(f.runtime,'project-visual-'+headSha),prior=process.env.PROJECT_PREVIEW_BYPASS_SECRET;mkdirSync(dir);
 writeFileSync(join(dir,'manifest.json'),JSON.stringify({headSha,contractHash:f.receipt.contractHash,profiles:['one','two'].map(id=>({id,screenshot:{file:id+'.png'}}))}));
 for(const id of ['one','two'])writeFileSync(join(dir,id+'.png'),'picture-'+id);
 const units=['one','two'].flatMap(profile=>[{id:'control:'+profile,kind:'control',profile},{id:'scenario-matrix:'+profile+':0',kind:'scenario-matrix',profile,scenario:0},{id:'visual:'+profile,kind:'visual',profile}]),seen=[];
 const real={advanceDeployedPreview:async(preview,contract,_project,deps,purpose)=>{
  assert.equal(purpose,'browser_check');assert.equal(deps.store,store);
  const granted=await deps.request(syntheticPreviewOrigin+'/pilot',{headers:{'x-vercel-protection-bypass':process.env.PROJECT_PREVIEW_BYPASS_SECRET}});assert.equal(granted.status,302);
  await deps.runUnits(contract,syntheticPreviewOrigin,units,{deployed:true,cookies:[{url:syntheticPreviewOrigin+'/'}],onUnit:async result=>{seen.push(result);}});
  return{state:'complete'};
 }},store={};
 const progress=await previewTransport(real,{fixture:f.state,trace:f.trace}).advanceDeployedPreview({url:syntheticPreviewOrigin+'/pilot',headSha},f.state.context.contract,f.state.context.projectId,{store},'browser_check');
 assert.deepEqual(progress,{state:'complete'});
 assert.deepEqual(seen.map(r=>[r.unit.id,r.status,r.started]),units.map(u=>[u.id,'complete',true]));
 assert.deepEqual(seen.filter(r=>r.unit.kind==='scenario-matrix').map(r=>r.result),[{check:f.receipt.checks[0],record:null},{check:f.receipt.checks[0],record:null}]);
 assert.deepEqual(seen.filter(r=>r.unit.kind==='visual').map(r=>[r.result.id,String(r.result.image)]),[['one','picture-one'],['two','picture-two']]);
 assert.ok(seen.filter(r=>r.unit.kind==='control').every(r=>r.result.available===false&&r.result.issues.length===0),'The synthetic origin excuses nothing');
 assert.equal(f.trace.filter(e=>e.boundary==='actual_local_final_browser').length,1,'The candidate is checked once');
 assert.deepEqual(f.state.finalBrowser,f.receipt);assert.equal(process.env.PROJECT_PREVIEW_BYPASS_SECRET,prior);
});
