import test from 'node:test';
import vm from 'node:vm';
import {VISUAL_PROFILES} from '../scripts/project-visual-check.mjs';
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

test('shortage fixture requires the exact expected text failure in all six named profiles',()=>{
 const source=readFileSync('tests/helpers/qualify-resource-lifecycle.mjs','utf8');
 const statement=source.split('\n').find(line=>line.includes('assert.deepEqual(initialBrowser.checks,'));assert.ok(statement);
 const context={contract:{scenarios:[{name:'Recovered'}]}},detail=VISUAL_PROFILES.map(p=>p.id+': Rendered text does not equal approved expected value').join('; ');
 const validate=checks=>vm.runInNewContext('const initialBrowser=JSON.parse(serialized);'+statement,{assert,VISUAL_PROFILES,context,serialized:JSON.stringify({checks})});
 const check={name:'Recovered',passed:false,detail};validate([check]);
 for(const changed of [{...check,passed:true},{...check,detail:'Rendered text does not equal approved expected value'},
  {...check,detail:detail.replace('mobile-390-light: ','')},{...check,detail:detail.replace('desktop-dark: Rendered text does not equal approved expected value','desktop-dark: Chromium launch failed')},
  {...check,name:'Different assertion'}])assert.throws(()=>validate([changed]),{code:'ERR_ASSERTION'});
});
