import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runVerificationStages,verifierLimits,VERIFIER_LIMITS} from '../scripts/project-ci.mjs';
import {NATIVE_RUN_POLICY} from '../scripts/benchmark/native-run-policy.mjs';

// Synthetic stage runners: no sandbox, no application. Each scenario decides
// what every stage reports and the test checks the classification.
const context={projectId:'11111111-1111-4111-8111-111111111111',baseSha:'a'.repeat(40),game:{enginePath:'lib/engine.ts'},gameFinal:true};
const ok={status:0,timedOut:false,tail:'ok'};
const visual=passed=>({profiles:[{id:'mobile-390-dark',passed,issues:passed?[]:[{code:'control-size',element:'#go',detail:'Control is 20×20px; 44px minimum for this viewport.'}]}]});
const browserReport=(passed,detail='1 rendered application assertion(s) passed')=>({version:1,passed,checks:[{name:'Scenario',passed,detail}]});
function fakes(overrides={}){
 const calls=[];
 return{calls,preflight:async()=>ok,gameModel:()=>{calls.push('game-model');return{passed:true};},
  npm:async task=>{calls.push(task);return ok;},unchanged:()=>{},built:()=>false,
  browser:async()=>{calls.push('browser');return{report:browserReport(true),details:{matrix:{seconds:4,failures:[],issues:[]},visual:{seconds:2},platformFindings:[{code:'control-size',element:'a Help',detail:'Control is 40×24px; 44px minimum for this viewport.',profiles:['mobile-390-dark']}],notes:[]},visual:visual(true)};},
  ...overrides};
}
async function run(t,overrides){
 const directory=mkdtempSync(join(tmpdir(),'verification-stages-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const output=join(directory,'project-acceptance.json'),runners=fakes(overrides);
 const result=await runVerificationStages({context,headSha:'b'.repeat(40),output,...runners});
 const written=JSON.parse(readFileSync(join(directory,'project-verification.json'),'utf8'));
 return{result,written,calls:runners.calls};
}
const statuses=result=>Object.fromEntries(result.stages.map(stage=>[stage.id,stage.status]));

test('every stage passes: outcome passed, exit code 0, platform findings carried, bounded structured file',async t=>{
 const {result,written,calls}=await run(t,{});
 assert.deepEqual(statuses(result),{'game-model':'passed',typecheck:'passed',gate:'passed',browser:'passed',visual:'passed'});
 assert.deepEqual([result.outcome,result.passed,result.exitCode,result.message],['passed',true,0,'Project verification passed']);
 assert.deepEqual(calls,['game-model','typecheck','ci:gate','browser']);
 assert.equal(written.kind,'project-verification');assert.equal(written.platformFindings.length,1);
 assert.deepEqual(written.limits,VERIFIER_LIMITS);
 for(const stage of written.stages){assert.deepEqual(Object.keys(stage),['id','status','seconds','detail']);assert.ok(stage.detail.length<=1200);}
});

test('a non-conforming model and a type error are both reported in one result; dependants are skipped with a reason',async t=>{
 const {result}=await run(t,{
  gameModel:()=>{throw Error('Registered game model acceptance failed: {"scenario":"win"}');},
  npm:async task=>{return task==='typecheck'?{status:2,timedOut:false,tail:'x'.repeat(5000)+'\nlib/a.ts(1,1): error TS2322'}:ok;},
 });
 assert.deepEqual(statuses(result),{'game-model':'failed',typecheck:'failed',gate:'skipped',browser:'skipped',visual:'skipped'});
 assert.deepEqual([result.outcome,result.exitCode],['failed',1]);
 assert.equal(result.message,'Isolated project CI failed: game-model, typecheck');
 assert.match(result.stages[1].detail,/error TS2322$/);assert.ok(result.stages[1].detail.length<=1200);
 assert.match(result.stages[3].detail,/requires a passing typecheck/);
});

test('a failed gate still yields browser findings through a separate production build; browser failure alone keeps its historical message',async t=>{
 const failing={report:browserReport(false,'Rendered visual acceptance failed: mobile-390-dark: #go: Control is 20×20px.'),details:{matrix:{seconds:3,failures:[],issues:[{code:'control-size'}]},visual:{seconds:1},platformFindings:[],notes:[]},visual:visual(false)};
 const gateFailed=await run(t,{npm:async task=>task==='ci:gate'?{status:1,timedOut:false,tail:'1 failing test'}:ok,browser:async()=>failing});
 assert.deepEqual(statuses(gateFailed.result),{'game-model':'passed',typecheck:'passed',gate:'failed',browser:'failed',visual:'failed'});
 assert.equal(gateFailed.result.message,'Isolated project CI failed: gate, browser, visual');
 const browserOnly=await run(t,{browser:async()=>failing});
 assert.deepEqual([browserOnly.result.outcome,browserOnly.result.exitCode,browserOnly.result.message],['failed',1,'Approved integrated browser acceptance failed']);
});

test('the verifier\'s own time limit or a broken sandbox is inconclusive, never a candidate failure',async t=>{
 const expired=await run(t,{npm:async task=>task==='ci:gate'?{status:null,signal:'SIGKILL',timedOut:true,tail:''}:ok});
 assert.deepEqual(statuses(expired.result),{'game-model':'passed',typecheck:'passed',gate:'inconclusive',browser:'passed',visual:'passed'});
 assert.deepEqual([expired.result.outcome,expired.result.exitCode],['inconclusive',3]);assert.match(expired.result.stages[2].detail,/100 min limit/);
 const sandbox=await run(t,{preflight:async()=>({status:1,timedOut:false,tail:'bwrap: setting up uid map: Permission denied'})});
 assert.deepEqual(statuses(sandbox.result),{'game-model':'inconclusive',typecheck:'inconclusive',gate:'inconclusive',browser:'inconclusive',visual:'inconclusive'});
 assert.equal(sandbox.result.outcome,'inconclusive');assert.deepEqual(sandbox.calls,[]);
 const budget=await run(t,{browser:async()=>({report:browserReport(false,'budget-exceeded: the time allowed ran out'),details:{matrix:{seconds:300,failures:[{message:'budget-exceeded: the time allowed for rendered acceptance ran out before this step'}],issues:[]},visual:{seconds:1}},visual:visual(true)})});
 assert.equal(statuses(budget.result).browser,'inconclusive');assert.equal(budget.result.outcome,'inconclusive');
 // A real candidate failure beside an inconclusive stage is still a failure.
 const mixed=await run(t,{npm:async task=>task==='typecheck'?{status:2,timedOut:false,tail:'error TS1'}:ok,preflight:async()=>ok,gameModel:()=>{throw Error('spawnSync bwrap ETIMEDOUT');}});
 assert.deepEqual([statuses(mixed.result)['game-model'],mixed.result.outcome,mixed.result.exitCode],['inconclusive','failed',1]);
});

test('whoever runs the verifier waits longer than its own limits, so that the stage that ran out of time is reported',()=>{
 const own=Object.values(VERIFIER_LIMITS).reduce((sum,ms)=>sum+ms/1000,0),browser=600;
 assert.ok(NATIVE_RUN_POLICY.verificationTimeoutSeconds>=own+browser,`${NATIVE_RUN_POLICY.verificationTimeoutSeconds} s for limits of ${own} s and the browser stages`);
 for(const workflow of ['autonomous-development','project-reverify']){
  const job=readFileSync(`.github/workflows/${workflow}.yml`,'utf8').split(/^  (?=[a-z-]+:$)/m).find(part=>part.startsWith('test:'));
  assert.match(job,/project-ci\.mjs/,workflow);
  // The job also installs what the verifier needs.
  assert.ok(Number(job.match(/^    timeout-minutes: (\d+)$/m)[1])*60>=NATIVE_RUN_POLICY.verificationTimeoutSeconds+600,workflow);
 }
});

test('time limits are named settings with generous defaults and validated overrides',()=>{
 assert.deepEqual(verifierLimits({}),{typecheckMs:600_000,gateMs:6_000_000,buildMs:600_000});
 assert.equal(verifierLimits({KATIE_VERIFIER_GATE_MS:'2400000'}).gateMs,2_400_000);
 for(const bad of ['10','abc','99999999'])assert.throws(()=>verifierLimits({KATIE_VERIFIER_GATE_MS:bad}),/KATIE_VERIFIER_GATE_MS/);
});
