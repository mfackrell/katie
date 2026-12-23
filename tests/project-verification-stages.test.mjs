import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {boundVerificationResult,readVerificationResult,verificationRepairText,verificationStopSummary} from '../scripts/benchmark/native-verification-summary.mjs';
import {contractHash,projectMarker} from '../scripts/project-context.mjs';
import {checkedGameModel,runVerificationStages,verifierLimits,VERIFIER_LIMITS} from '../scripts/project-ci.mjs';
import {inventory} from '../scripts/run-tests.mjs';
import {nativeStop,NATIVE_RUN_POLICY} from '../scripts/benchmark/native-run-policy.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {rowGame} from './fixtures/played-games.mjs';

// Synthetic stage runners: no sandbox, no application. Each scenario decides
// what every stage reports and the test checks the classification.
const context={projectId:'11111111-1111-4111-8111-111111111111',baseSha:'a'.repeat(40),game:{enginePath:'lib/engine.ts'},gameFinal:true};
const ok={status:0,timedOut:false,tail:'ok'};
const visual=passed=>({profiles:[{id:'mobile-390-dark',passed,issues:passed?[]:[{code:'control-size',element:'#go',detail:'Control is 20×20px; 44px minimum for this viewport.'}]}]});
const browserReport=(passed,detail='1 rendered application assertion(s) passed')=>({version:1,passed,checks:[{name:'Scenario',passed,detail}]});
function fakes(overrides={}){
 const calls=[];
 return{calls,preflight:async()=>ok,gameModel:()=>{calls.push('game-model');return{passed:true};},
  npm:async task=>{calls.push(task);return ok;},unchanged:()=>{},unbuild:()=>{calls.push('unbuild');},built:()=>false,
  browser:async()=>{calls.push('browser');return{report:browserReport(true),details:{matrix:{seconds:4,failures:[],issues:[]},visual:{seconds:2},platformFindings:[{code:'control-size',element:'a Help',detail:'Control is 40×24px; 44px minimum for this viewport.',profiles:['mobile-390-dark']}],notes:[]},visual:visual(true)};},
  ...overrides};
}
async function run(t,overrides){
 const directory=mkdtempSync(join(tmpdir(),'verification-stages-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const output=join(directory,'project-acceptance.json'),runners=fakes(overrides),file=join(directory,'project-verification.json');
 const printed=[],log=console.log;console.log=line=>{printed.push(String(line));};
 let result;try{result=await runVerificationStages({context,headSha:'b'.repeat(40),output,...runners});}finally{console.log=log;}
 const [line]=printed.filter(text=>text.startsWith('PROJECT_VERIFICATION_RESULT ')),bytes=readFileSync(file);
 return{result,written:JSON.parse(bytes),bytes:bytes.length,line,file,calls:runners.calls};
}
const statuses=result=>Object.fromEntries(result.stages.map(stage=>[stage.id,stage.status]));
// What a run says about a result at its end: the server reads nothing else of it when it returns the plan.
const stopOf=file=>nativeStop({kind:'plan_exhausted',phase:'repair',detail:'no repair is left',verification:verificationStopSummary({passed:false,head:'b'.repeat(40),
 structured:boundVerificationResult(readVerificationResult({files:[file],headSha:'b'.repeat(40)}))})}).verification;

test('every stage passes: outcome passed, exit code 0, platform findings carried, bounded structured file',async t=>{
 const {result,written,calls}=await run(t,{});
 assert.deepEqual(statuses(result),{'game-model':'passed',typecheck:'passed',gate:'passed',browser:'passed',visual:'passed'});
 assert.deepEqual([result.outcome,result.passed,result.exitCode,result.message],['passed',true,0,'Project verification passed']);
 // A build that an earlier candidate has left in this checkout is removed before anything else.
 assert.deepEqual(calls,['unbuild','game-model','typecheck','ci:gate','browser']);
 assert.equal(written.kind,'project-verification');assert.equal(written.platformFindings.length,1);
 assert.deepEqual(written.limits,VERIFIER_LIMITS);
 for(const stage of written.stages){assert.deepEqual(Object.keys(stage),['id','status','seconds','detail']);assert.ok(stage.detail.length<=1200);}
});

test('a non-conforming model and a type error are both reported in one result; dependants are skipped with a reason',async t=>{
 const errors=Array.from({length:30},(_,i)=>`lib/a.ts(${i+1},7): error TS2322: Type 'string' is not assignable to type 'number'.\n  a second line of the same error`);
 const {result,file}=await run(t,{
  gameModel:()=>{throw Error('Registered game model acceptance failed: {"scenario":"win"}');},
  npm:async task=>{return task==='typecheck'?{status:2,timedOut:false,tail:'> typecheck\n'+errors.join('\n')+'\nlib/b.ts(1,1): error TS2322'}:ok;},
 });
 assert.deepEqual(statuses(result),{'game-model':'failed',typecheck:'failed',gate:'skipped',browser:'skipped',visual:'skipped'});
 assert.deepEqual([result.outcome,result.exitCode],['failed',1]);
 assert.equal(result.message,'Isolated project CI failed: game-model, typecheck');
 assert.match(result.stages[1].detail,/error TS2322$/);assert.ok(result.stages[1].detail.length<=1200);
 assert.match(result.stages[3].detail,/requires a passing typecheck/);
 // The end of the output has room for a few errors; the repair is told the others as well.
 assert.deepEqual([result.stages[1].failureCount,result.stages[1].failures[0]],[30,{file:'lib/a.ts',code:'TS2322',message:"Type 'string' is not assignable to type 'number'.",line:1,column:7}]);
 const text=verificationRepairText({passed:false,head:'b'.repeat(40),structured:boundVerificationResult(readVerificationResult({files:[file],headSha:'b'.repeat(40)}))});
 assert.ok(text.includes(" - lib/a.ts:1:7 — [TS2322] — Type 'string' is not assignable to type 'number'."),text);
});

test('a failed gate still yields browser findings through a separate production build; browser failure alone keeps its historical message',async t=>{
 const failing={report:browserReport(false,'Rendered visual acceptance failed: mobile-390-dark: #go: Control is 20×20px.'),details:{matrix:{seconds:3,failures:[],issues:[{code:'control-size'}]},visual:{seconds:1},platformFindings:[],notes:[]},visual:visual(false)};
 const gateFailed=await run(t,{npm:async task=>task==='ci:gate'?{status:1,timedOut:false,tail:'1 failing test'}:ok,browser:async()=>failing});
 assert.deepEqual(statuses(gateFailed.result),{'game-model':'passed',typecheck:'passed',gate:'failed',browser:'failed',visual:'failed'});
 assert.equal(gateFailed.result.message,'Isolated project CI failed: gate, browser, visual');
 assert.deepEqual(gateFailed.result.stages[4].failures,[{code:'control-size',element:'#go',detail:'Control is 20×20px; 44px minimum for this viewport.',profiles:['mobile-390-dark']}]);
 const browserOnly=await run(t,{browser:async()=>failing});
 assert.deepEqual([browserOnly.result.outcome,browserOnly.result.exitCode,browserOnly.result.message],['failed',1,'Approved integrated browser acceptance failed']);
});

test('a candidate that does not come to an end has failed; a broken sandbox is inconclusive, never a candidate failure',async t=>{
 // A page that never ends its first rendering holds the production build for ever: only the limit of the stage ends it.
 const expired=await run(t,{npm:async task=>task==='ci:gate'?{status:null,signal:'SIGKILL',timedOut:true,tail:'Collecting page data ...'}:ok});
 assert.deepEqual(statuses(expired.result),{'game-model':'passed',typecheck:'passed',gate:'failed',browser:'passed',visual:'passed'});
 assert.deepEqual([expired.result.outcome,expired.result.exitCode],['failed',1]);
 assert.equal(expired.result.stages[2].detail,'npm run ci:gate did not end within 135 min and was stopped. Last output: Collecting page data ...');
 const sandbox=await run(t,{preflight:async()=>({status:1,timedOut:false,tail:'bwrap: setting up uid map: Permission denied'})});
 assert.deepEqual(statuses(sandbox.result),{'game-model':'inconclusive',typecheck:'inconclusive',gate:'inconclusive',browser:'inconclusive',visual:'inconclusive'});
 assert.equal(sandbox.result.outcome,'inconclusive');assert.deepEqual(sandbox.calls,['unbuild']);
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

test('a browser that did not start says nothing about the page, and what it found before stays found',async t=>{
 const launch='browserType.launch: Target page, context or browser has been closed',issues=[{code:'text-contrast',element:'#hint',detail:'2.9:1',profiles:['mobile-390-dark']}];
 const check=(name,detail)=>({name,passed:false,detail}),browser=(checks,details)=>async()=>({report:{version:1,passed:false,checks},details,visual:null});
 const stages=async(...page)=>{const {result}=await run(t,{browser:browser(...page)});return [statuses(result).browser,result.outcome,result.exitCode];};
 // The disk is full when Chromium is unpacked, no namespace, or the isolated check was killed: no report and no details at all.
 for(const detail of ["ENOSPC: no space left on device, open '/tmp/chromium'",'Isolated acceptance failed: unshare: unshare failed: Operation not permitted','Isolated acceptance failed: '])
  assert.deepEqual(await stages([check('network isolation',detail)],null),['inconclusive','inconclusive',3],detail);
 const matrix=(failures,issues=[])=>({matrix:{seconds:3,failures,issues}});
 assert.deepEqual(await stages([check('Scenario',launch),check('browser runner',launch)],matrix([{message:launch}])),['inconclusive','inconclusive',3]);
 assert.deepEqual(await stages([check('browser runner','Local Next application did not start (exit=1, signal=null): bwrap: Creating new namespace failed')],{}),['inconclusive','inconclusive',3]);
 // One profile without a browser is no pass, even when nothing was found in the others.
 assert.deepEqual(await stages([check('Scenario','desktop-dark: '+launch)],matrix([{message:launch,profiles:['desktop-dark']}])),['inconclusive','inconclusive',3]);
 // The application itself does not start: this is the candidate's.
 assert.deepEqual(await stages([check('browser runner',"Local Next application did not start (exit=1, signal=null): Error: Cannot find module './engine'")],{}),['failed','failed',1]);
 // The captures did not come to an end after the scenarios had found something, because the browser was gone or the time was over.
 for(const expired of [false,true]){
  const {written}=await run(t,{browser:browser([check('Scenario','too faint'),check('browser runner',expired?'page.goto: net::ERR_CONNECTION_REFUSED':launch)],{...matrix([{message:launch}],issues),expired})});
  assert.deepEqual([written.outcome,written.stages[3].status,written.stages[3].failures.map(failure=>failure.code)],['failed','failed',['text-contrast']]);
 }
});

test('time limits are named settings with generous defaults and validated overrides',()=>{
 assert.deepEqual(verifierLimits({}),{typecheckMs:600_000,gateMs:8_100_000,suiteMs:5_400_000,buildMs:600_000,gameMs:420_000});
 assert.deepEqual(verifierLimits({KATIE_VERIFIER_GATE_MS:'2400000',KATIE_VERIFIER_SUITE_MS:'1200000',KATIE_VERIFIER_GAME_MS:'300000'}),{...VERIFIER_LIMITS,gateMs:2_400_000,suiteMs:1_200_000,gameMs:300_000});
 for(const bad of ['10','abc','99999999'])for(const name of ['KATIE_VERIFIER_GATE_MS','KATIE_VERIFIER_SUITE_MS','KATIE_VERIFIER_GAME_MS'])assert.throws(()=>verifierLimits({[name]:bad}),new RegExp(name));
});

const gameError=(failures,receipt)=>Object.assign(Error('Registered game checks failed: opponent-missed-win.'),{failures,receipt});
test('a failed game and a failed browser stage carry what failed, for the repair',async t=>{
 const missed={code:'opponent-missed-win',element:'level hard',scenario:'position win-now, playout 1',step:0,action:'{"type":"place","cell":8}',detail:'The level passed over a win.',evidence:'slowest move 3 ms',state:'{"cells":[]}'};
 const late={code:'model-scenario',scenario:'win-ends-play',step:1,difference:{path:'$.over',expected:'true',actual:'false'},detail:'The engine does not reach the registered state after this step.'};
 const matrix={seconds:4,failures:[{scenario:'opens',profiles:['mobile-390-dark'],step:2,action:'click',selector:'#new-game',message:'locator.click: Timeout 5000ms exceeded.'},{scenario:'opens',profiles:['desktop-1440-dark'],step:null,action:null,selector:null,message:'budget-exceeded: the time allowed for rendered acceptance ran out during this scenario'}],
  issues:[{code:'first-screen',element:'#board',detail:'Not entirely on the first screen: bottom edge 34 px outside the visible area of 844x334 px.',profiles:['mobile-landscape-light','mobile-landscape-dark'],attribution:'project',source:'target',action:'expectVisible',selector:'#board',scenarios:['opens','plays']},{code:'an-unknown-code',element:'#x',detail:'Something else.',profiles:['mobile-390-light'],scenarios:['opens']}]};
 const failing={report:browserReport(false,'mobile-390-dark: step 2 click "#new-game": Timeout'),details:{matrix,visual:{seconds:1},platformFindings:[],notes:[]},visual:visual(true)};
 const {result,written,line,file}=await run(t,{gameModel:()=>{throw gameError([missed,late]);},browser:async()=>failing});
 const [game,,,browser,captures]=written.stages;
 assert.deepEqual([game.status,game.detail,game.failureCount],['failed','Registered game checks failed: opponent-missed-win.',2]);
 // Only fields a reader knows: the state itself stays with the receipt and the local output.
 const {state,...known}=missed;assert.deepEqual(game.failures,[known,late]);assert.ok(state);
 assert.deepEqual([browser.status,browser.failureCount],['failed',3]);
 assert.deepEqual(browser.failures[0],{scenario:'opens',step:2,action:'click',selector:'#new-game',message:'locator.click: Timeout 5000ms exceeded.',profiles:['mobile-390-dark']});
 const {detail,...finding}=browser.failures[1];assert.deepEqual(finding,{scenario:'opens, plays',selector:'#board',code:'first-screen',element:'#board',profiles:['mobile-landscape-light','mobile-landscape-dark']});
 assert.match(detail,/^Not entirely on the first screen: bottom edge 34 px outside .* Remedy: size and arrange the page/);
 assert.equal(browser.failures[2].detail,'Something else.');
 assert.deepEqual(Object.keys(captures),['id','status','seconds','detail'],'a stage without failures keeps its four fields');
 // The line in the log says how many there are; the reader takes them from the file, and the repair text shows them.
 assert.doesNotMatch(line,/"failures"/);assert.match(line,/"id":"game-model"[^}]*"failureCount":2/);assert.equal(result.stages[0].failures.length,2);
 const structured=boundVerificationResult(readVerificationResult({files:[file],headSha:'b'.repeat(40)})),text=verificationRepairText({passed:false,head:'b'.repeat(40),structured});
 for(const part of ['[opponent-missed-win] — scenario "position win-now, playout 1" — step 0','element level hard','at $.over expected true but actual false','[first-screen]','evidence: slowest move 3 ms'])assert.ok(text.includes(part),part+' in '+text);
 const stop=stopOf(file);
 assert.deepEqual([stop.failedStages,stop.failures],[['game-model','browser'],5]);
 for(const part of ['Stages: game-model failed, typecheck passed','[opponent-missed-win] — scenario "position win-now, playout 1"','at $.over expected true but actual false','selector #new-game — locator.click: Timeout 5000ms exceeded.','[first-screen]'])
  assert.ok(stop.summary.includes(part),part+' in '+stop.summary);
});

test('forty long failures of a game and of its page stay inside the bounds of the printed line, of a stage and of the file',async t=>{
 const long='€'.repeat(3000),failures=Array.from({length:60},(_,i)=>({code:'opponent-allowed-loss',element:'level '+i,scenario:long,step:i,action:long,detail:long,evidence:long,difference:{path:long,expected:long,actual:long}}));
 const issues=Array.from({length:40},(_,i)=>({code:'first-screen',element:'#e'+i,detail:long,profiles:['mobile-390-dark'],scenarios:[long]})),failed=Array.from({length:40},(_,i)=>({scenario:long,profiles:['mobile-390-dark'],step:i+1,action:'click',selector:long,message:long}));
 const {written,bytes,line,file}=await run(t,{gameModel:()=>{throw gameError(failures);},browser:async()=>({report:browserReport(false,long),details:{matrix:{seconds:1,failures:failed,issues},visual:{seconds:1},platformFindings:[],notes:[]},visual:visual(true)})});
 assert.ok(line.length<8000,String(line.length));assert.ok(bytes<=200_000,String(bytes));
 const [game,,,browser]=written.stages;
 assert.deepEqual([game.failureCount,browser.failureCount],[60,80]);
 for(const {failures:kept} of [game,browser]){assert.ok(kept.length>5&&kept.length<=40,String(kept.length));for(const failure of kept)for(const text of [failure.scenario,failure.detail??failure.message,failure.evidence??'',failure.difference?.expected??''])assert.ok(text.length<=600);}
 assert.equal(game.failures[0].step,0);assert.equal(game.failures[0].scenario,'€'.repeat(599)+'…');
 // However long the findings of one stage are, the stop of the run names those of the other one too.
 const {summary}=stopOf(file);
 assert.ok(summary.length<=NATIVE_RUN_POLICY.stopSummaryLimit,String(summary.length));
 for(const part of ['Stage game-model FAILED: Registered game checks failed: opponent-missed-win. (60 failures','Stage browser FAILED'])assert.ok(summary.includes(part),part+' in '+summary);
 // Short failures are all kept, up to forty.
 const short=await run(t,{gameModel:()=>{throw gameError(failures.map(({element,step})=>({code:'opponent-allowed-loss',element,step,detail:'d'})));}});
 assert.deepEqual([short.written.stages[0].failures.length,short.written.stages[0].failureCount],[40,60]);
});

test('checks of a game that did not come to an end are inconclusive; findings are not, whatever they say',async t=>{
 // What such checks saw before they stopped is no verdict: nobody may repair a game because of it.
 const stopped=await run(t,{gameModel:()=>{throw Object.assign(Error('The game checks did not end within 420 s of wall time.'),{inconclusive:true,failures:[{code:'opponent-too-slow',detail:'seen before the end'}]});}});
 assert.deepEqual([statuses(stopped.result)['game-model'],stopped.result.outcome,stopped.result.exitCode],['inconclusive','inconclusive',3]);
 assert.deepEqual(Object.keys(stopped.written.stages[0]),['id','status','seconds','detail']);
 // An engine can throw an error with any text; that is no trouble of the machine.
 const thrown=await run(t,{gameModel:()=>{throw Object.assign(Error('Registered game checks failed: engine-threw. spawnSync bwrap ENOENT ETIMEDOUT'),{failures:[{code:'engine-threw',detail:'transition threw: Error: ENOENT'}]});}});
 assert.deepEqual([statuses(thrown.result)['game-model'],thrown.result.exitCode],['failed',1]);
 assert.equal(thrown.result.message,'Registered game checks failed: engine-threw. spawnSync bwrap ENOENT ETIMEDOUT');
});

test('a game registered in version 1 has the stage it always had',async t=>{
 const text='Registered game model acceptance failed: scenario model: Model disagreed with expected state at step 0 at $.count: expected 1, actual 99';
 const {written,line}=await run(t,{gameModel:()=>{throw Error(text);}});
 assert.deepEqual({...written.stages[0],seconds:0},{id:'game-model',status:'failed',seconds:0,detail:text});
 assert.match(line,/^PROJECT_VERIFICATION_RESULT \{"outcome":"failed","exitCode":1,"stages":\[\{"id":"game-model","status":"failed","seconds":[\d.]+,"detail":"Registered game model acceptance failed: /);
});

test('the receipt of a game is written next to the results when its checks pass and when they fail',t=>{
 const probe=spawnSync('bwrap',['--unshare-user','--ro-bind','/','/','true'],{encoding:'utf8',timeout:5000});
 if(probe.status!==0&&!process.env.CI){console.log('Model execution unavailable locally: '+String(probe.stderr||probe.error?.message||'namespace unavailable').trim());return;}
 const root=mkdtempSync(join(tmpdir(),'game-receipt-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dependencies=resolve('node_modules'),output=join(root,'project-acceptance.json'),file=join(root,'project-game-model.json');
 const checked=(game,files)=>{const workspace=mkdtempSync(join(root,'work-'));mkdirSync(join(workspace,'node_modules'));rmSync(file,{force:true});
  for(const [path,text] of Object.entries(files)){mkdirSync(dirname(join(workspace,path)),{recursive:true});writeFileSync(join(workspace,path),text);}
  const printed=[],log=console.log;console.log=line=>{printed.push(String(line));};
  let error=null;try{checkedGameModel({context:{...context,game,gameFinal:true},root:workspace,dependencies,headSha:'b'.repeat(40),output});}catch(thrown){error=thrown;}finally{console.log=log;}
  return {error,receipt:existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null,printed:printed.flatMap(line=>line.startsWith('REGISTERED_GAME_MODEL_RECEIPT ')?[JSON.parse(line.slice(30))]:[])};};
 const {game,files}=rowGame(),engine='lib/row/row-engine.mjs';
 const passed=checked(game,files);assert.equal(passed.error,null);assert.deepEqual([passed.receipt.version,passed.receipt.projectId,passed.receipt.headSha,passed.receipt.passed,passed.receipt.acceptanceVersion],[1,context.projectId,'b'.repeat(40),true,2]);assert.equal(passed.receipt.levels.length,2);
 // The log of the run shows what was looked at, too, as it does for version 1.
 assert.deepEqual(passed.printed.map(({passed:held,levels})=>[held,levels]),[[true,passed.receipt.levels]]);
 const failed=checked(game,{...files,[engine]:files[engine].replace('return run>=need;','return run>need;')});
 assert.equal(failed.error.message,'Registered game checks failed: model-scenario, opponent-beats-not-met.');assert.equal(failed.error.inconclusive,undefined);
 assert.equal(failed.receipt.passed,false);assert.deepEqual(failed.printed,[]);assert.equal(failed.receipt.findings['opponent-beats-not-met level hard'],1);
 // Version 1 keeps a receipt of a passed check only, with the fields it always had.
 const old=gameFixture().game,counter='export function transition(state,action){return action.type === "increment" ? {count:state.count+1} : state;}';
 const first=checked(old,{[old.enginePath]:counter});
 assert.deepEqual(Object.keys(first.receipt),['version','projectId','headSha','checkedAt','gameId','passed','modelChecks','browserChecks','readyToRelease','pendingAmbiguities']);assert.deepEqual(first.printed.map(({passed:held})=>held),[true]);
 const wrong=checked(old,{[old.enginePath]:counter.replace('+1','+2')});assert.match(wrong.error.message,/^Registered game model acceptance failed: scenario model: /);assert.equal(wrong.receipt,null);
});

// The gate of this repository runs step by step, its suite in several sandboxes (scripts/project-regression.mjs).
const BESIDE=1.65;
const stepwise=suite=>({steps:['typecheck','test','check:url','build','smoke'],suite});
test('the gate runs step by step: the suite within its own time, every other step once, the types not again',async t=>{
 const asked=[];
 const {result,calls}=await run(t,{regression:stepwise(async limit=>{asked.push(limit);return{status:'passed',detail:'All 673 test files passed, 4 at a time.',failures:[]};})});
 assert.deepEqual(statuses(result),{'game-model':'passed',typecheck:'passed',gate:'passed',browser:'passed',visual:'passed'});
 assert.deepEqual(calls,['unbuild','game-model','typecheck','check:url','build','smoke','browser']);assert.deepEqual(asked,[VERIFIER_LIMITS.suiteMs]);
 assert.equal(result.stages[2].detail,'All 673 test files passed, 4 at a time. npm run check:url passed. npm run build passed. npm run smoke passed.');
});

test('failed test files reach the repair by name, and the page is looked at all the same',async t=>{
 const failures=[{file:'tests/a.test.mjs',message:'test "nine squares": AssertionError: 1 !== 2'},{file:'tests/b.test.mjs',message:'test "first move": TypeError: x is undefined'}];
 const {result,written,line,file,calls}=await run(t,{regression:stepwise(async()=>({status:'failed',detail:'2 of 673 test files failed, each of them also when it ran alone: tests/a.test.mjs, tests/b.test.mjs.',failures}))});
 assert.deepEqual(statuses(result),{'game-model':'passed',typecheck:'passed',gate:'failed',browser:'passed',visual:'passed'});
 assert.deepEqual(calls,['unbuild','game-model','typecheck','build','browser']);
 assert.deepEqual([written.stages[2].failureCount,written.stages[2].failures],[2,failures]);assert.doesNotMatch(line,/"failures"/);
 const text=verificationRepairText({passed:false,head:'b'.repeat(40),structured:boundVerificationResult(readVerificationResult({files:[file],headSha:'b'.repeat(40)}))});
 assert.match(text,/Stage gate FAILED: 2 of 673 test files failed, each of them also when it ran alone/);
 assert.ok(text.includes(' - tests/a.test.mjs — test "nine squares": AssertionError: 1 !== 2\n - tests/b.test.mjs — test "first move": TypeError: x is undefined'),text);
});

test('a suite without a result decides nothing about the candidate; what fails beside it does',async t=>{
 const open=stepwise(async()=>({status:'inconclusive',detail:"The verifier's 60 min limit for this stage expired after 400 of 640 tasks.",failures:[]}));
 const undecided=await run(t,{regression:open});
 assert.deepEqual([statuses(undecided.result).gate,undecided.result.outcome,undecided.result.exitCode],['inconclusive','inconclusive',3]);
 assert.deepEqual(undecided.calls,['unbuild','game-model','typecheck','build','browser']);
 const beside=await run(t,{regression:open,browser:async()=>({report:browserReport(false,'too faint'),details:{matrix:{seconds:3,failures:[],issues:[{code:'text-contrast',element:'#hint',detail:'2.9:1',profiles:['mobile-390-dark']}]},visual:{seconds:1}},visual:visual(true)})});
 assert.deepEqual([statuses(beside.result).gate,statuses(beside.result).browser,beside.result.outcome],['inconclusive','failed','failed']);
});

test('a build that fails in the gate is not made a second time',async t=>{
 const {result,calls}=await run(t,{regression:stepwise(async()=>({status:'passed',detail:'All files passed.',failures:[]})),npm:async task=>task==='build'?{status:1,timedOut:false,tail:'Type error in page.tsx'}:ok});
 assert.deepEqual(statuses(result),{'game-model':'passed',typecheck:'passed',gate:'failed',browser:'skipped',visual:'skipped'});
 assert.equal(result.stages[2].detail,'npm run build exited with 1. Last output: Type error in page.tsx');
 assert.equal(result.stages[3].detail,'Skipped: no production build could be made (npm run build exited with 1).');
 assert.equal(calls.includes('browser'),false);
});

test('every finding on the page reaches the repair, not only the last ones',async t=>{
 const issues=Array.from({length:12},(_,i)=>({code:'text-contrast',element:'#e'+i,detail:'Contrast '+(i+1)/4+':1 is below 4.5:1.',profiles:['mobile-390-dark'],selector:'#e'+i,scenarios:['opens','plays']}));
 const matrix={seconds:4,failures:[{scenario:'opens',profiles:['mobile-390-dark'],step:2,action:'click',selector:'#new-game',message:'locator.click: Timeout 5000ms exceeded.'},{scenario:'opens',profiles:['desktop-1440-dark'],step:null,action:null,selector:null,message:'budget-exceeded: the time allowed for rendered acceptance ran out during this scenario'}],issues};
 const {written,file,line}=await run(t,{browser:async()=>({report:browserReport(false,'x'.repeat(5000)),details:{matrix,visual:{seconds:1},platformFindings:[],notes:[]},visual:visual(true)})});
 const browser=written.stages[3];assert.deepEqual([browser.status,browser.failureCount,browser.detail.length],['failed',13,1200]);
 assert.deepEqual(browser.failures[0],{scenario:'opens',action:'click',selector:'#new-game',message:'locator.click: Timeout 5000ms exceeded.',step:2,profiles:['mobile-390-dark']});
 assert.match(browser.failures[1].detail,/^Contrast 0\.25:1 is below 4\.5:1\. Remedy: change the text or backdrop colour/);
 const text=verificationRepairText({passed:false,head:'b'.repeat(40),structured:boundVerificationResult(readVerificationResult({files:[file],headSha:'b'.repeat(40)}))});
 for(let i=0;i<12;i++)assert.ok(text.includes('element #e'+i+' '),'#e'+i);
 assert.ok(line.length<8000);
});

test('forty long failures in two stages stay inside the bounds of the printed line, of a stage and of the file',async t=>{
 const long='€'.repeat(3000),files=Array.from({length:60},(_,i)=>({file:'tests/f'+i+'.test.mjs',message:long}));
 const issues=Array.from({length:40},(_,i)=>({code:'first-screen',element:'#e'+i,detail:long,profiles:['mobile-390-dark'],scenarios:[long]})),failed=Array.from({length:40},(_,i)=>({scenario:long,profiles:['mobile-390-dark'],step:i+1,action:'click',selector:long,message:long}));
 const {written,bytes,line}=await run(t,{regression:stepwise(async()=>({status:'failed',detail:long,failures:files})),browser:async()=>({report:browserReport(false,long),details:{matrix:{seconds:1,failures:failed,issues},visual:{seconds:1},platformFindings:[],notes:[]},visual:visual(true)})});
 assert.ok(line.length<8000,String(line.length));assert.ok(bytes<=200_000,String(bytes));
 const [,,gate,browser]=written.stages;assert.deepEqual([gate.failureCount,browser.failureCount],[60,80]);
 for(const {failures:kept} of [gate,browser]){assert.ok(kept.length>5&&kept.length<=40,String(kept.length));for(const failure of kept)assert.ok((failure.detail??failure.message).length<=600);}
});

test('the whole regression suite has room in the time it has in several sandboxes',()=>{
 // Estimated like the parts of the continuous integration (scripts/ci/shards.mjs): a file without a measured time counts like
 // the slower quarter of comparable files. The runners of the projects have four processors.
 const times=JSON.parse(readFileSync('scripts/ci/timings.json','utf8')),files=inventory(),slow=/postgres|browser|integration/;
 const quartile=list=>list.sort((a,b)=>a-b)[Math.floor(list.length*0.75)];
 const known=files.filter(file=>times[file]>0),most=quartile(known.map(file=>times[file])),heavy=quartile(known.filter(file=>slow.test(file)).map(file=>times[file]));
 const total=files.reduce((sum,file)=>sum+(times[file]>0?times[file]:slow.test(file)?heavy:most),0);
 // Beside each other the files take longer than alone: BESIDE is what a complete run on such a runner has shown.
 const expected=total/4*BESIDE;
 // A change of the repository keeps a fifth of the time free. The candidate and the release of a project run this test as
 // well and cannot change these numbers: they never fail here because others have added tests.
 const share=['pull_request','push','merge_group'].includes(process.env.GITHUB_EVENT_NAME)?0.8:0.95;
 assert.ok(expected<=share*VERIFIER_LIMITS.suiteMs,`The suite needs about ${Math.round(expected/60000)} min on four processors and the verification of a project allows ${VERIFIER_LIMITS.suiteMs/60000}. Make the suite faster, or raise suiteMs together with the limits around it.`);
});

test('the program ends with 1 only for a conclusion about the candidate; what stops it before its stages ends with 3',t=>{
 const directory=mkdtempSync(join(tmpdir(),'verification-exit-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.com',...args],{cwd:directory,encoding:'utf8',stdio:'pipe'}).trim();
 const commit=dependencies=>{writeFileSync(join(directory,'package.json'),JSON.stringify({dependencies}));git('add','package.json');git('commit','-qm','state');return git('rev-parse','HEAD');};
 git('init','-q');const base=commit({});commit({other:'1.0.0'});
 const contract={path:'/',scenarios:[{name:'state',steps:[{action:'expectText',selector:'#state',value:'Ready'}]}]},request=join(directory,'request.md');
 const run=baseSha=>{
  writeFileSync(request,projectMarker({version:1,projectId:context.projectId,baseSha,baselineSha:baseSha,allowedPaths:['app/pilot/'],contractHash:contractHash(contract),contract}));
  const {status,stderr}=spawnSync(process.execPath,[join(process.cwd(),'scripts/project-ci.mjs'),'--request',request,'--output',join(directory,'out.json')],{cwd:directory,encoding:'utf8'});return [status,stderr.trim()];
 };
 assert.deepEqual(run(base),[1,'The candidate changed a dependency manifest']);
 assert.deepEqual(run('f'.repeat(40)),[3,'Unable to compare the dependency manifests with the verified baseline']);
});
