// Development, deployment and the checks after it have distinct completion requirements. Development verifies what a change
// concerns and the complete suite once; a repair has to change the software to count as progress.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {executeNativeDevelopmentLifecycle,nativeProgressIdentity} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {relatedTests} from '../scripts/project-regression.mjs';
import {runVerificationStages,verifierArguments} from '../scripts/project-ci.mjs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const sha=n=>String(n).padStart(40,'0');
// `reviews` are the verdicts in their order, `suite` the results of the complete suite, `sources` what each candidate's software is.
async function run({reviews=[],suite=[true],sources=n=>n,recovery=null,checks=()=>true}={}){
 const calls=[],published=[];let head=0,repairs=0;
 const lifecycle=executeNativeDevelopmentLifecycle({recovery,
  runPhase:async phase=>{
   calls.push(phase);
   if(phase==='repair'){repairs++;return;}
   if(phase==='implementation')return;
   return {verdict:reviews.shift()??'pass',findings:'worded anew '+calls.length,reviewedHeadSha:recovery&&!repairs?recovery.completedCheckpointSha:sha(head)};
  },
  commitCandidate:()=>sha(++head),
  verifyCandidate:async at=>{calls.push('related');return {passed:checks(at),detail:'related'};},
  completeVerification:async()=>{calls.push('suite');const passed=suite.shift()??true;return {passed,detail:'suite'};},
  candidateIdentity:at=>at,progressIdentity:at=>'software '+sources(Number(at)),onCompleted:evidence=>published.push(evidence)});
 const outcome=await lifecycle.then(result=>({result}),error=>({error}));
 return {...outcome,calls,published};
}

test('every repair is verified with the related tests, and the complete suite runs once, after the final review passed',async()=>{
 const f=await run({reviews:['changes_requested','changes_requested','pass']});assert.ifError(f.error);
 assert.deepEqual(f.calls,['implementation','related','final-review','repair','related','final-review','repair','related','final-review','suite']);
});

test('a failure of the complete suite is repaired, and the repaired commit passes review and the suite before it is complete',async()=>{
 const f=await run({suite:[false,true]});assert.ifError(f.error);
 assert.deepEqual(f.calls.slice(-5),['suite','repair','related','final-review','suite']);
 assert.equal(f.result.candidateHead,sha(2));assert.equal(f.published.at(-1).verification.complete,true);
});

test('a run that ended before the complete suite goes on with it, without another paid review',async()=>{
 const head=sha(7),decision={verdict:'pass',findings:'good',reviewedHeadSha:head};
 const f=await run({recovery:{phase:'final-review',completedCheckpointSha:head,lastCompleted:{verification:{passed:true,head},review:decision,initialReview:decision,
  adaptiveRepair:{version:2,iteration:0,seen:[],stagnant:0,failureSignature:null,nextAction:'complete',candidateHead:head,pendingRepair:null}}}});
 assert.ifError(f.error);assert.deepEqual(f.calls,['related','suite']);
});

test('a repair that changed only documentation, or a reviewer who only words the rejection anew, is no progress',async()=>{
 const documents=await run({reviews:['changes_requested','changes_requested'],sources:()=>'the same'});
 assert.match(documents.error.message,/NO_PROGRESS/);assert.equal(documents.calls.filter(call=>call==='repair').length,1);
 const words=await run({reviews:Array(12).fill('changes_requested')});
 assert.match(words.error.message,/NO_PROGRESS/);assert.equal(words.calls.filter(call=>call==='repair').length,3);
 assert.equal(words.published.at(-1).stopReason,'no_meaningful_progress');
 // The documentation settled what was asked: the work is complete.
 assert.ifError((await run({reviews:['changes_requested','pass'],sources:()=>'the same'})).error);
});

test('a checkpoint saved during a repair names the source tree before it, which its recovery checks',async()=>{
 const f=await run({reviews:['changes_requested','pass']});assert.ifError(f.error);
 const pending=f.published.map(evidence=>evidence.adaptiveRepair?.pendingRepair).filter(Boolean);assert.ok(pending.length);
 for(const repair of pending){assert.equal(repair.source,sha(1));assert.equal(repair.before.head,sha(1));}
 assert.match(read('scripts/benchmark/native-wip-recovery.mjs'),/same\(git\('rev-parse',pendingRepair\.before\.head\+'\^\{tree\}'\),pendingRepair\.source/);
});

test('what counts as progress is everything but documentation, unless documentation is the work',()=>{
 const listing=(code,text)=>'100644 blob '+code+'\tlib/a.ts\n100644 blob '+text+'\tdocs/plan.md';
 assert.equal(nativeProgressIdentity(listing(1,1),'t1',['lib/']),nativeProgressIdentity(listing(1,2),'t2',['lib/']));
 assert.notEqual(nativeProgressIdentity(listing(1,1),'t1',['lib/']),nativeProgressIdentity(listing(2,1),'t2',['lib/']));
 assert.equal(nativeProgressIdentity(listing(1,1),'t1',['docs/']),'t1');
});

test('related tests are the changed ones and those that name a changed file',()=>{
 const sources=new Map(Object.entries({'tests/a.test.ts':"import {x} from '../lib/shop/cart';",'tests/b.test.mjs':"read('lib/shop/cart.ts')",'tests/c.test.ts':"import '@/lib/shop/basket'",'tests/d.test.mjs':''}));
 assert.deepEqual(relatedTests(sources,['lib/shop/cart.ts']),['tests/a.test.ts','tests/b.test.mjs']);
 assert.deepEqual(relatedTests(sources,['tests/d.test.mjs','docs/shop/notes.md','package.json']),['tests/d.test.mjs']);
 assert.deepEqual(relatedTests(sources,[]),[]);
});

test('the complete suite of a commit repeats none of the stages that the commit has passed',async()=>{
 const ran=[],stages=await runVerificationStages({context:{projectId:'p',baseSha:sha(1),contract:{scenarios:[]}},headSha:sha(2),scope:'suite',output:join(mkdtempSync(join(tmpdir(),'stages-')),'result.json'),
  preflight:async()=>({status:0}),gameModel:()=>null,npm:async task=>{ran.push(task);return {status:0};},unchanged:()=>{},built:()=>false,browser:async()=>{ran.push('browser');},
  regression:{steps:['typecheck','test','build'],suite:async()=>{ran.push('suite');return {status:'passed',detail:'All passed.'};}}});
 assert.deepEqual(ran,['suite']);assert.equal(stages.outcome,'passed');assert.equal(stages.scope,'suite');
 assert.deepEqual(stages.stages.map(stage=>stage.status),['skipped','skipped','passed','skipped','skipped']);
});

test('the verifier refuses arguments that it does not know',()=>{
 assert.deepEqual(verifierArguments(['--request','r','--output','o']),{request:'r',output:'o'});
 assert.deepEqual(verifierArguments(['--request','r','--output','o','--scope','related','--since',sha(1),'--tests','tests/a.test.ts,']),{request:'r',output:'o',scope:'related',since:sha(1),tests:['tests/a.test.ts']});
 for(const extra of [['--scope','none'],['--since','main'],['--scope'],['--fast','1']])assert.throws(()=>verifierArguments(['--request','r','--output','o',...extra]),/Usage/);
});

test('worker, reviewer, manager and planner are told what is due before a deployment, and that a check is not the outcome',()=>{
 const child=read('scripts/benchmark/native-development-child.mjs');
 assert.match(child,/Evidence that only a deployment can give .* is not due, also when the request, an earlier finding or an unresolved finding asks for it: it is never a defect of this work/);
 assert.match(child,/exists only so that a check finds it.* are defects, also when every check passes/);
 assert.match(child,/allowance\+phaseStandard\+functionStandard\+\(reviewing/,'every phase, not only the reviews');
 assert.match(read('lib/projects/completion.ts'),/PACKAGE_STAGE_RULE = .*Never reject an attempt for deployment evidence that cannot exist yet/);
 // Every instruction that asks a manager to judge a package carries it: the general one and the three of its stages.
 assert.equal(read('lib/projects/organization.ts').match(/PACKAGE_STAGE_RULE(?!,)/g).length,4);
 assert.doesNotMatch(read('lib/projects/organization.ts'),/only when every criterion is proven/);
 assert.match(read('lib/missions/worker.ts'),/exists only so that a check finds it, .* is a defect also when every check passes/);
 assert.match(read('lib/missions/worker.ts'),/Require every check due at this stage\. '\+PRODUCTION_EVIDENCE_RULE\+' Never count a future check as passed/);
 assert.match(read('lib/projects/start-capacity.ts'),/what only production can show is not due yet .* still open/);
 const plan=read('lib/missions/specification-repair-request.ts');
 assert.match(plan,/an element, a text or a style that this work would create only so that the contract finds it/);assert.match(plan,/begins with "After deployment:"/);
});

test('a native run verifies related tests, the suite once, and the clean machine does not repeat the suite',()=>{
 const host=read('scripts/benchmark/native-development-host.mjs'),workflow=read('.github/workflows/autonomous-development.yml');
 assert.match(host,/completeVerification:related\?head=>verifyCandidate\(head,'suite'\):null/);
 assert.match(workflow,/scope=full; if \[\[ "\$NATIVE" == true && "\$PROVIDER_EXECUTION" != true \]\]; then scope=related; fi/);
 assert.match(workflow,/--output "\$RUNNER_TEMP\/project-acceptance\.json" --scope "\$scope"/);
});

test('the review after a run learns what the run proved, and sees code and tests of an ordinary change',()=>{
 const workflow=read('.github/workflows/autonomous-development.yml'),development=read('lib/agents/development.ts'),worker=read('lib/missions/worker.ts');
 // A run repaired before its first review has one review, the final one: its receipt must not say that none ran.
 assert.doesNotMatch(workflow,/verdict \/\/ "not_run"/);assert.match(workflow,/\.review\.verdict \/\/ \.finalReview\.verdict/);
 assert.match(development,/patchBytes\+size<=PATCH_EVIDENCE_BYTES/);assert.match(development,/its independent reviewer read and passed the complete diff of reviewedHeadSha/);
 assert.match(worker,/left out of this evidence for its size is no missing test, result or review/);
});

test('nobody asks a file for the commit that holds it, which no repair could ever settle',()=>{
 const child=read('scripts/benchmark/native-development-child.mjs');
 assert.match(child,/phaseStandard=.*A file cannot name the commit that holds it.*names an earlier commit is never a defect, also when an earlier finding says so/);
 assert.match(read('lib/missions/worker.ts'),/A file cannot name the commit that holds it: .* is neither evidence nor a defect, and the receipts decide/);
});
