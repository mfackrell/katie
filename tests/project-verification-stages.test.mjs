import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runVerificationStages,verifierLimits,VERIFIER_LIMITS} from '../scripts/project-ci.mjs';
import {inventory} from '../scripts/run-tests.mjs';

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

test('a candidate that does not come to an end has failed; a broken sandbox is inconclusive, never a candidate failure',async t=>{
 // A page that never ends its first rendering holds the production build for ever: only the limit of the stage ends it.
 const expired=await run(t,{npm:async task=>task==='ci:gate'?{status:null,signal:'SIGKILL',timedOut:true,tail:'Collecting page data ...'}:ok});
 assert.deepEqual(statuses(expired.result),{'game-model':'passed',typecheck:'passed',gate:'failed',browser:'passed',visual:'passed'});
 assert.deepEqual([expired.result.outcome,expired.result.exitCode],['failed',1]);
 assert.equal(expired.result.stages[2].detail,'npm run ci:gate did not end within 150 min and was stopped. Last output: Collecting page data ...');
 const sandbox=await run(t,{preflight:async()=>({status:1,timedOut:false,tail:'bwrap: setting up uid map: Permission denied'})});
 assert.deepEqual(statuses(sandbox.result),{'game-model':'inconclusive',typecheck:'inconclusive',gate:'inconclusive',browser:'inconclusive',visual:'inconclusive'});
 assert.equal(sandbox.result.outcome,'inconclusive');assert.deepEqual(sandbox.calls,[]);
 const budget=await run(t,{browser:async()=>({report:browserReport(false,'budget-exceeded: the time allowed ran out'),details:{matrix:{seconds:300,failures:[{message:'budget-exceeded: the time allowed for rendered acceptance ran out before this step'}],issues:[]},visual:{seconds:1}},visual:visual(true)})});
 assert.equal(statuses(budget.result).browser,'failed');assert.equal(budget.result.outcome,'failed');
 assert.match(budget.result.stages[3].detail,/No step failed by itself, but the approved scenarios did not end in the time they have\. The page has to answer faster\.$/);
 // The runner itself without a report says nothing about the page.
 const silent=await run(t,{browser:async()=>({report:{version:1,passed:false,checks:[{name:'browser runner',passed:false,detail:'Browser stage ended without a report.'}]},details:{expired:true},visual:null})});
 assert.equal(statuses(silent.result).browser,'inconclusive');
 // An engine of version 1 that never answers has failed; the sandbox that cannot start it has not.
 const engine=async error=>statuses((await run(t,{gameModel:()=>{throw Error(error);}})).result)['game-model'];
 assert.deepEqual([await engine('spawnSync bwrap ETIMEDOUT'),await engine('spawnSync bwrap ENOENT'),await engine('spawnSync bwrap EAGAIN')],['failed','inconclusive','inconclusive']);
 // A real candidate failure beside an inconclusive stage is still a failure.
 const mixed=await run(t,{npm:async task=>task==='typecheck'?{status:2,timedOut:false,tail:'error TS1'}:ok,preflight:async()=>ok,gameModel:()=>{throw Error('spawnSync bwrap EAGAIN');}});
 assert.deepEqual([statuses(mixed.result)['game-model'],mixed.result.outcome,mixed.result.exitCode],['inconclusive','failed',1]);
});

test('time limits are named settings with generous defaults and validated overrides',()=>{
 assert.deepEqual(verifierLimits({}),{typecheckMs:600_000,gateMs:9_000_000,buildMs:600_000});
 assert.equal(verifierLimits({KATIE_VERIFIER_GATE_MS:'2400000'}).gateMs,2_400_000);
 for(const bad of ['10','abc','99999999'])assert.throws(()=>verifierLimits({KATIE_VERIFIER_GATE_MS:bad}),/KATIE_VERIFIER_GATE_MS/);
});

test('the whole regression suite has room in the time of the repository gate',()=>{
 // The gate runs every test file one after the other. Estimated like the parts of the continuous integration
 // (scripts/ci/shards.mjs): a file without a measured time counts like the slower quarter of comparable files.
 const times=JSON.parse(readFileSync('scripts/ci/timings.json','utf8')),files=inventory(),slow=/postgres|browser|integration/;
 const quartile=list=>list.sort((a,b)=>a-b)[Math.floor(list.length*0.75)];
 const known=files.filter(file=>times[file]>0),most=quartile(known.map(file=>times[file])),heavy=quartile(known.filter(file=>slow.test(file)).map(file=>times[file]));
 const expected=files.reduce((sum,file)=>sum+(times[file]>0?times[file]:slow.test(file)?heavy:most),0);
 // A change of the repository keeps a fifth of the time free. The candidate and the release of a project run this test as
 // well and cannot change these numbers: they never fail here because others have added tests.
 const share=['pull_request','push','merge_group'].includes(process.env.GITHUB_EVENT_NAME)?0.8:0.95;
 assert.ok(expected<=share*VERIFIER_LIMITS.gateMs,`The suite needs about ${Math.round(expected/60000)} min and the gate of a project's verification allows ${VERIFIER_LIMITS.gateMs/60000}. Make the suite faster, or raise gateMs together with the limits around it.`);
});
