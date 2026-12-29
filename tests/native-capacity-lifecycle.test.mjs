import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {capacityProgress} from '../scripts/benchmark/native-capacity-forecast.mjs';
import {executeNativeDevelopmentLifecycle,compactNativeLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {createTask4aVerificationFirstCapability} from '../scripts/benchmark/native-wip-recovery.mjs';
import {classifyTask4aRecoveryHistory} from '../scripts/benchmark/ordinary-native-authority.mjs';
import {NATIVE_RUN_POLICY} from '../scripts/benchmark/native-run-policy.mjs';
import {syntheticVisualReview} from './helpers/synthetic-visual-transport.mjs';
const source=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
// Exercise the host's actual lifecycle control with nonbillable phase/verifier doubles.
const text=source.slice(source.indexOf(" const related=planGated"),source.indexOf(' if(!evidencePath'));
async function run({testResults=[true],verdicts=['pass','pass'],infrastructure=false,version6=true,ordinary=false,recovery=null,visual={},forecastRules=false,authority=null}={}){
 const phases=[],verifications=[],durable=[],forecasts=[];let callback,ci=0,decisions=0;
 const context={providerExecution:false,verificationFirstCapability:null,preserveWip:()=>durable.push(structuredClone(context.lastCompleted)),git:(...args)=>args[0]==='ls-tree'?args.at(-1):String(ci),ordinary,pauseForCapacity:()=>{},forecastCapacity:async phase=>{forecasts.push(capacityProgress({binding:{},phase,recovery:context.capacityRecovery,completedStages:[...context.capacityCompletedStages],notRequiredStages:[...context.capacityNotRequiredStages]}));},latestCapacityForecast:{status:'indeterminate'},capacityCompletedStages:new Set(),capacityNotRequiredStages:new Set(),recovery,capacityRecovery:recovery,lastCompleted:recovery?.lastCompleted??{},executeNativeDevelopmentLifecycle,compactNativeLifecycle,continuation:{plan:{capacityRenewal:version6}},root:'/temp',process:{execPath:'node',env:{RUNNER_TEMP:'/temp'}},boundary:{root:'/work'},requestFile:'/request',diagnostics:{capacityForecasts:[]},diagnosticSecrets:[],gatewayFailure:null,child:null,join:(...x)=>x.join('/'),rmSync:()=>{},sanitizeEvidence:x=>x,saveDiagnostics:()=>{},denied:x=>{throw Error('NATIVE_HOST_DENIED: '+x)},readFileSync:()=>{if(infrastructure)return '{"kind":"infrastructure"}';throw Error('missing');},commitCandidate:()=>('head-'+phases.length),safelyRunPhase:async(p,findings)=>{phases.push(p);if(p==='repair')assert.match(findings,/Trusted deterministic/);return {verdict:verdicts[decisions++]??'pass',findings:'independent findings'};},spawn:()=>{const pass=testResults[Math.min(ci++,testResults.length-1)];verifications.push(pass);return {stdout:{on:()=>{}},stderr:{on:()=>{}},once:(event,fn)=>{if(event==='close')queueMicrotask(()=>fn(pass?0:1));}}}};
 // This extracted control block does not include capture/phase admission. Stub
 // that boundary explicitly; native-visual-review tests missing-capture denial.
 // Names added by the plan bounds, typed stops and structured verification: no plan, no structured verifier file.
 Object.assign(context,{deliveryBounds:null,runDeadline:null,forecastRules,capacityObservations:[],stopPhase:'implementation',NATIVE_RUN_POLICY,readVerificationResult:()=>null,boundVerificationResult:()=>null});
 Object.assign(context,{retainedVisualEvidence:null,existsSync:()=>false,proof:{projectId:'synthetic-project',contractHash:'b'.repeat(64)}});
 // Names read by the fresh-authority rule: `authority` is a run under a delivery plan, with the approval
 // that recorded the restored checkpoint and the approval the run executes under.
 Object.assign(context,{planGated:Boolean(authority),priorVisualRecovery:authority?{record:{approvalId:authority.recorded}}:null});
 if(authority)context.proof.approvalId=authority.current;
 // Names read where a run under a plan removes what the verification left behind: this verifier leaves nothing.
 Object.assign(context,{protectedGitConfig:[],execFileSync:()=>''});
 // This candidate changes no test that the project started with.
 context.testChangesOf=()=>[];
 Object.assign(context,{nativeProgressIdentity:listing=>listing,wipContext:{baseSha:'a'.repeat(40),allowedPaths:[]}});
 // Implementation/repair return no review decision.
 context.safelyRunPhase=async(p,findings,binding)=>{if(p==='repair')for(const s of ['repair','verification','final_review'])context.capacityCompletedStages.delete(s);await context.forecastCapacity(p);phases.push(p);if(p==='repair')assert.match(findings,/Trusted deterministic/);if(p==='review'||p==='final-review')return {reviewedHeadSha:binding?.candidateHead,verdict:verdicts[decisions++]??'pass',findings:'independent findings',...(visual===false?{}:{visualEvidence:{...syntheticVisualReview({...context.proof,headSha:binding?.candidateHead}),...visual}})};};
 let error;try{await vm.runInNewContext('(async()=>{'+text+'})()',context);}catch(e){error=e.message;}
 return {phases,verifications,error,completed:context.lastCompleted,durable,forecasts};
}
test('deterministic failure reaches the same bounded repair even when initial source review passes',async()=>{
 // Changed deliberately (this test and the next two): a candidate that failed deterministic verification goes straight to repair, with no paid review.
 const r=await run({testResults:[false,true]});assert.deepEqual(r.phases,['implementation','repair','final-review']);assert.deepEqual(r.verifications,[false,true]);assert.equal(r.error,undefined);
});
test('the host retries a recorded stop without progress only under another approval of a delivery plan',async()=>{
 const head='a'.repeat(40);
 const stalled=()=>({phase:'repair',completedCheckpointSha:head,lastCompleted:{phase:'review',verification:{head,passed:false,detail:'failed'},repairPerformed:true,
  adaptiveRepair:{version:2,iteration:1,seen:[],stagnant:1,failureSignature:null,nextAction:'repair',candidateHead:head,pendingRepair:null},stopReason:'no_meaningful_progress'}});
 // The approval that recorded the stop, and any run outside a delivery plan, never repeats it.
 for(const options of [{authority:{recorded:'approval-1',current:'approval-1'}},{},{forecastRules:true,authority:{recorded:'approval-1',current:'approval-2'}}]){
  const refused=await run({recovery:stalled(),testResults:[false,true],...options});
  assert.match(refused.error,/retained terminal repair history/);assert.deepEqual(refused.phases,[]);assert.deepEqual(refused.verifications,[]);
 }
 // Newly issued authority: verified again, repaired from that result, reviewed.
 const retried=await run({recovery:stalled(),testResults:[false,true],authority:{recorded:'approval-1',current:'approval-2'}});
 assert.equal(retried.error,undefined);assert.deepEqual(retried.phases,['repair','final-review']);
 assert.deepEqual(retried.verifications,[false,true,true],'the last one is the complete suite, once');
});
test('a run under the earlier forecast rules keeps their order: every verified candidate is reviewed before any repair',async()=>{
 const failed=await run({testResults:[false,true],forecastRules:true});
 assert.deepEqual(failed.phases,['implementation','review','repair','final-review']);assert.deepEqual(failed.verifications,[false,true]);assert.equal(failed.error,undefined);
 const passed=await run({forecastRules:true});assert.deepEqual(passed.phases,['implementation','review','final-review']);assert.equal(passed.error,undefined);
 assert.match(source,/verifyFirst:!forecastRules,/);
});
test('a passed candidate receives one independent review; no unnecessary repair',async()=>{
 const r=await run();assert.deepEqual(r.phases,['implementation','final-review']);assert.equal(r.error,undefined);assert.ok(r.durable.some(s=>s.adaptiveRepair?.nextAction==='complete'&&s.review?.verdict==='pass'));
 for(const visual of [false,{passed:false},{headSha:'different-candidate'},{contractHash:'different-contract'}]){
  const rejected=await run({visual});assert.match(rejected.error,/actual candidate screenshot review required/);assert.deepEqual(rejected.phases,r.phases);
 }
});
test('failed repair and final re-review trigger another authorized correction',async()=>{
 const r=await run({testResults:[false,false,true]});assert.deepEqual(r.phases,['implementation','repair','repair','final-review']);assert.equal(r.error,undefined);
 const v=await run({verdicts:['changes_requested','pass']});assert.deepEqual(v.phases,['implementation','final-review','repair','final-review']);assert.equal(v.error,undefined);
});
test('baseline infrastructure failure never consumes a model repair',async()=>{
 const r=await run({infrastructure:true,testResults:[false]});assert.deepEqual(r.phases,['implementation']);assert.match(r.error,/infrastructure/);
});
test('new authority is explicit and never reuses automatic process retry',()=>{
 assert.match(source,/let ownerApprovedSuccessor=Boolean\(ordinary&&approval\.previous_developer_approval_id\)\|\|continuation\?\.plan\?\.capacityRenewal===true/);
 assert.match(source,/continuation.plan.version===6\?625000:550000/);
});



test('paused final review preserves deterministic repair proof and skips completed phases',async()=>{
 let last={},head='a'.repeat(40),checks=0;
 await assert.rejects(executeNativeDevelopmentLifecycle({qualifiedLifecycle:true,
  runPhase:async (phase,_findings,binding)=>{if(phase==='final-review')throw Error('synthetic capacity pause');return {phase,reviewedHeadSha:binding?.candidateHead,verdict:'pass',findings:'independent source review'};},
  commitCandidate:()=>{if(checks)head='b'.repeat(40);return head;},verifyCandidate:async()=>({passed:checks++>0}),onCompleted:e=>{last={...last,...e};}}),/capacity pause/);
 const phases=[],rechecked=[];
 const result=await executeNativeDevelopmentLifecycle({qualifiedLifecycle:true,recovery:{phase:'final-review',completedCheckpointSha:head,lastCompleted:last},
  runPhase:async (p,_findings,binding)=>{phases.push(p);return {reviewedHeadSha:binding?.candidateHead,verdict:'pass',findings:'independent final review'};},commitCandidate:()=>assert.fail('completed implementation replayed'),verifyCandidate:async h=>{rechecked.push(h);return {head:h,passed:true};}});
 // Changed deliberately: a resumed candidate is verified again (no model call) before its final review.
 assert.deepEqual(rechecked,[head]);assert.deepEqual(phases,['final-review']);assert.equal(result.repairPerformed,true);
 assert.deepEqual(result.repairVerification,{before:{head:'a'.repeat(40),passed:false},after:{head:'b'.repeat(40),passed:true}});
 const closure=await executeNativeDevelopmentLifecycle({recovery:{phase:'do_completion',lastCompleted:{lifecycle:result}},runPhase:()=>assert.fail('completed engineering replayed')});
 assert.deepEqual(closure,result);
});

test('authenticated clean-baseline predecessor retains bounded phase observations without source restoration',async()=>{
 const start=source.indexOf('let recoveryPlan=null,priorCapacityObservations=[]'),end=source.indexOf('let latestCapacityForecast',start);
 assert.ok(start>=0&&end>start);
 const observations=Array.from({length:70},(_,i)=>({id:'settled-phase-'+i}));
 const context={providerExecution:false,ordinary:false,grantedRuns:null,constrainedOrdinary:false,createTask4aVerificationFirstCapability,classifyTask4aRecoveryHistory,approval:{},priorRefs:[],task:{id:'original',external:{receipt:{outcome:'BLOCKED'}}},proof:{},wipContext:{baseSha:'a'.repeat(40),baselineSha:'a'.repeat(40)},process:{env:{GITHUB_REPOSITORY:'synthetic/repository'}},githubRecoveryReader:()=>({}),loadRecoveryDiagnostics:async input=>{assert.equal(input.emptyBaselineSha,'a'.repeat(40));return {record:null,diagnostics:{capacityObservations:observations}};},recoveryCompletedEvidence:()=>assert.fail('No source checkpoint exists'),validateRecoveryRecords:()=>assert.fail('No source checkpoint exists'),prepareRecovery:()=>assert.fail('No source checkpoint exists')};
 const run=()=>vm.runInNewContext('(async()=>{'+source.slice(start,end)+';return {recovery,capacityObservations};})()',context);
 const result=await run();assert.equal(result.recovery,null);assert.deepEqual(JSON.parse(JSON.stringify(result.capacityObservations)),observations.slice(-64));
 context.loadRecoveryDiagnostics=async()=>{throw Error('Untrusted predecessor artifact');};await assert.rejects(run(),/Untrusted predecessor artifact/);
});

test('ordinary first execution verifies before review and preserves failed-to-passed repair evidence',async()=>{
 const r=await run({ordinary:true,version6:false,testResults:[false,true]});
 assert.equal(r.error,undefined);assert.deepEqual(r.phases,['implementation','repair','final-review']);assert.deepEqual(r.verifications,[false,true]);
 assert.deepEqual(JSON.parse(JSON.stringify(r.completed.lifecycle.repairVerification)),{before:{head:'head-1',passed:false},after:{head:'head-2',passed:true}});
 const denied=await run({ordinary:true,version6:false,infrastructure:true,testResults:[false]});
 assert.deepEqual(denied.phases,['implementation']);assert.match(denied.error,/infrastructure/);
});

test('review without inspected candidate identity fails closed',async()=>{
 await assert.rejects(executeNativeDevelopmentLifecycle({runPhase:async()=>({verdict:'pass',findings:'unbound approval'}),commitCandidate:()=> 'a'.repeat(40),verifyCandidate:async()=>({passed:true})}),/CANDIDATE_MISMATCH/);
});
test('unchanged source cannot evade no-progress by rewording diagnostics',async()=>{
 let reviews=0,repairs=0;
 await assert.rejects(executeNativeDevelopmentLifecycle({candidateIdentity:()=> 'same-tree',commitCandidate:()=> 'a'.repeat(40),verifyCandidate:async()=>({passed:false,detail:'failure '+reviews}),runPhase:async(phase,_findings,binding)=>{
  if(phase==='repair'){repairs++;return;}if(phase==='implementation')return;
  return {reviewedHeadSha:binding.candidateHead,verdict:'changes_requested',findings:'Review wording '+(++reviews)};
 }}),/NO_PROGRESS/);assert.equal(repairs,1);
});
test('recovered final review followed by failed repaired verification cannot restore stale passing progress',async()=>{
 const head='head-0';
 const r=await run({recovery:{phase:'final-review',completedCheckpointSha:head,lastCompleted:{verification:{head,passed:true},review:{phase:'review',reviewedHeadSha:head,verdict:'pass',findings:'Initial review'},adaptiveRepair:{version:2,nextAction:'final-review',candidateHead:head,iteration:0,stagnant:0,seen:[]}}},testResults:[false,true],verdicts:['changes_requested','pass','pass']});
 // Changed deliberately: the restored candidate is verified again first; its stale passing result is not trusted,
 // so the failed re-verification goes straight to repair and the final review only sees the repaired, verified head.
 assert.equal(r.error,undefined);assert.deepEqual(r.phases,['repair','final-review','repair','final-review']);
 const reviews=r.forecasts.filter(f=>f.phase==='final_review');assert.equal(reviews.length,2);
 assert.ok(reviews.every(f=>f.completedStages.includes('verification')),'a review is only requested for a verified candidate');
 assert.ok(!r.forecasts.at(-1).notRequiredStages.includes('repair'),'Completed repairs cannot be relabeled not required');
});
