import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {VERIFIER_LIMITS} from '../scripts/project-ci.mjs';
import {NATIVE_RUN_POLICY,NATIVE_PLAN_PHASES,NATIVE_STOP_KINDS,readNativeDeliveryPlan,emptyNativeRounds,validNativeRounds,takeNativeRound,
 createNativePhaseBudget,createNativeRunDeadline,nativeStop,nativeStopContinuable,nativeStopError,classifyNativeStop} from '../scripts/benchmark/native-run-policy.mjs';

// A delivery-plan-v1 as the approval authority carries it. Numbers are arbitrary fixtures.
const plan=(change=()=>{})=>{
 const value={kind:'delivery-plan-v1',policyDigest:'d'.repeat(64),
  basis:{checkpoint:{runId:'41',sourceCommit:'a'.repeat(40),nextAction:'repair',repairIteration:1,verification:{passed:false,failedStages:['gate'],failures:2}}},
  native:{model:'example-model',phases:{implementation:{maxCalls:0,maxTokens:0},repair:{maxCalls:4,maxTokens:400},review:{maxCalls:2,maxTokens:200},final_review:{maxCalls:2,maxTokens:200}},
   rounds:{expectedRepairs:1,contingencyRepairs:1,maxRepairs:2,maxReviews:2},maxCalls:4*2+2*2+2,maxTokens:400*2+200*2+200,maxDispatches:3,run:{timeoutSeconds:7200}},
  stages:[],window:{seconds:172800},contingency:{statement:'fixture',repairs:1,managementTurns:0},totals:{maxTokens:1400,maxCalls:14}};
 change(value);return value;
};
const authority=(delivery,extra={})=>({version:'ordinary-developer-v1',delivery,...extra});

test('all run tunables live in one frozen policy object',()=>{
 assert.equal(Object.isFrozen(NATIVE_RUN_POLICY),true);
 for(const key of ['jobTimeoutSeconds','jobSetupAllowanceSeconds','shutdownGraceSeconds','verificationFloorSeconds','verificationTimeoutSeconds','verificationStartMarginSeconds','phaseObservedMarginPercent','phaseStartCeilingSeconds','stopDetailLimit','stopSummaryLimit','repairFindingsLimit','reviewFindingsLimit'])
  assert.ok(Number.isSafeInteger(NATIVE_RUN_POLICY[key])&&NATIVE_RUN_POLICY[key]>0,key);
 assert.deepEqual(Object.keys(NATIVE_RUN_POLICY.phaseStartFloorSeconds).sort(),Object.keys(NATIVE_PLAN_PHASES).sort());
 assert.ok(NATIVE_RUN_POLICY.jobTimeoutSeconds-NATIVE_RUN_POLICY.jobSetupAllowanceSeconds-NATIVE_RUN_POLICY.shutdownGraceSeconds>NATIVE_RUN_POLICY.verificationTimeoutSeconds,'a run can always hold at least one verification');
 // The verifier names the stage that did not end: its own limits and ten minutes for the browser stages end before the limits of its callers.
 const {timeoutSeconds}=JSON.parse(readFileSync('config/delivery-policy.json','utf8')).native.run,verification=NATIVE_RUN_POLICY.verificationTimeoutSeconds;
 // The gate runs as one command, or step by step: then its suite has suiteMs and each of its three other steps buildMs.
 const {typecheckMs,gateMs,suiteMs,buildMs}=VERIFIER_LIMITS,stages=600+(typecheckMs+Math.max(gateMs+buildMs,suiteMs+3*buildMs))/1000;
 for(const workflow of ['autonomous-development','project-reverify']){
  const job=/\n  test:\n[^]*?\n    timeout-minutes: (\d+)\n/.exec(readFileSync('.github/workflows/'+workflow+'.yml','utf8'))[1]*60;
  assert.ok(stages<=verification&&verification<job,`stages ${stages} s, verification ${verification} s, job ${job} s of ${workflow}`);
 }
 assert.ok(verification+NATIVE_RUN_POLICY.verificationStartMarginSeconds<=timeoutSeconds,'a planned run holds at least one verification');
 // After a repair there is time for another one, with the suite in several sandboxes.
 assert.ok(NATIVE_RUN_POLICY.verificationFloorSeconds<verification&&3*(NATIVE_RUN_POLICY.verificationFloorSeconds+NATIVE_RUN_POLICY.verificationStartMarginSeconds)<timeoutSeconds,'a planned run holds several of them');
});

// The host kills a verification that goes past its timeout, and then no stage says that it was slow. The browser stages have a
// budget that grows with the contract and is outside this sum: with a large contract the whole can still go past the timeout.
test('the time limits of the stages with a command or a game fit into one verification together',()=>{
 const {typecheckMs,gateMs,suiteMs,buildMs,gameMs,...others}=VERIFIER_LIMITS;assert.deepEqual(others,{},'a new limit belongs into this sum');
 // The gate is one command, or the suite and three other steps.
 for(const gate of [gateMs+buildMs,suiteMs+3*buildMs])assert.ok(gameMs+typecheckMs+gate<=NATIVE_RUN_POLICY.verificationTimeoutSeconds*1000);
});

test('the approved plan is read from the authority in either stored form; a legacy authority has none',()=>{
 assert.equal(readNativeDeliveryPlan({version:'ordinary-developer-v1'}),null);
 assert.equal(readNativeDeliveryPlan({delivery:null}),null);
 assert.equal(readNativeDeliveryPlan(null),null);
 const bare=readNativeDeliveryPlan(authority(plan()));
 assert.deepEqual(bare.phases,{implementation:{maxCalls:0,maxTokens:0},repair:{maxCalls:4,maxTokens:400},review:{maxCalls:2,maxTokens:200},'final-review':{maxCalls:2,maxTokens:200}});
 assert.deepEqual(bare.rounds,{implementations:0,maxRepairs:2,maxReviews:2,finalReviews:1});
 assert.deepEqual({timeoutSeconds:bare.timeoutSeconds,maxCalls:bare.maxCalls,maxTokens:bare.maxTokens,maxDispatches:bare.maxDispatches,ordinal:bare.ordinal,rootApprovalId:bare.rootApprovalId},
  {timeoutSeconds:7200,maxCalls:14,maxTokens:1400,maxDispatches:3,ordinal:null,rootApprovalId:null});
 assert.match(bare.key,/^[a-f0-9]{64}$/);
 // The same plan beside its owner-decision lineage, and wrapped inside it.
 const lineage={kind:'delivery-authorization-v1',proposalId:'p',rootApprovalId:'root-approval',ordinal:1,maxDispatches:3,planDigest:'e'.repeat(64)};
 const beside=readNativeDeliveryPlan(authority(plan(),{deliveryAuthorization:lineage}));
 const wrapped=readNativeDeliveryPlan(authority({...lineage,plan:plan(),window:{seconds:172800,endsAt:1}}));
 assert.equal(beside.key,wrapped.key,'both stored forms identify the same owner decision');
 assert.notEqual(beside.key,bare.key);
 assert.deepEqual({ordinal:beside.ordinal,root:beside.rootApprovalId,phases:beside.phases},{ordinal:1,root:'root-approval',phases:bare.phases});
 // A continuation of the same decision keeps the counters' identity; a new decision or a different plan does not.
 const continued=readNativeDeliveryPlan(authority(plan(),{deliveryAuthorization:{...lineage,ordinal:2}}));
 assert.equal(continued.key,beside.key);assert.equal(continued.ordinal,2);
 assert.notEqual(readNativeDeliveryPlan(authority(plan(),{deliveryAuthorization:{...lineage,rootApprovalId:'another-approval'}})).key,beside.key);
 assert.notEqual(readNativeDeliveryPlan(authority(plan(p=>{p.basis.checkpoint.runId='42';}),{deliveryAuthorization:lineage})).key,beside.key);
 assert.notEqual(readNativeDeliveryPlan(authority(plan(p=>{p.native.rounds.maxRepairs=3;p.native.rounds.contingencyRepairs=2;p.native.maxCalls+=4;p.native.maxTokens+=400;}),{deliveryAuthorization:lineage})).key,beside.key);
});

test('a plan that cannot be enforced is refused, never guessed',()=>{
 const invalid=[
  p=>{p.kind='delivery-plan-v0';},p=>{delete p.native;},p=>{p.native.model='';},p=>{delete p.native.phases.review;},
  p=>{p.native.phases.repair.maxCalls=1.5;},p=>{p.native.phases.repair.maxCalls=-1;},p=>{p.native.phases.repair.maxTokens='400';},
  p=>{p.native.phases.repair.maxTokens=0;},p=>{p.native.phases.implementation.maxTokens=5;},p=>{p.native.phases.review.maxTokens=1;},
  p=>{delete p.native.rounds;},p=>{p.native.rounds.maxRepairs=-1;},p=>{p.native.rounds.maxReviews=null;},
  p=>{delete p.native.run;},p=>{p.native.run.timeoutSeconds=59;},p=>{p.native.run.timeoutSeconds=2**60;},p=>{p.native.rounds.maxRepairs=2**52;},
  p=>{p.native.maxCalls=13;},p=>{p.native.maxTokens=1399;},p=>{delete p.native.maxCalls;}
 ];
 for(const change of invalid)assert.throws(()=>readNativeDeliveryPlan(authority(plan(change))),/^Error: NATIVE_DELIVERY_PLAN_INVALID$/);
 for(const delivery of ['plan',[],7,{kind:'delivery-authorization-v1'},{kind:'delivery-authorization-v1',plan:null}])assert.throws(()=>readNativeDeliveryPlan(authority(delivery)),/NATIVE_DELIVERY_PLAN_INVALID/);
 assert.throws(()=>readNativeDeliveryPlan(authority(plan(),{deliveryAuthorization:{kind:'other'}})),/NATIVE_DELIVERY_PLAN_INVALID/);
 assert.throws(()=>readNativeDeliveryPlan(authority(plan(),{deliveryAuthorization:{kind:'delivery-authorization-v1',ordinal:0}})),/NATIVE_DELIVERY_PLAN_INVALID/);
 // Totals above the phase caps are harmless (the caps still bound every instance).
 assert.equal(readNativeDeliveryPlan(authority(plan(p=>{p.native.maxCalls=99;p.native.maxTokens=9999;}))).maxCalls,99);
});

test('every started phase instance takes one slot of the plan, across runs, and the plan ends the work when none is left',()=>{
 const bounds=readNativeDeliveryPlan(authority(plan()));
 let rounds=null;const taken=[];
 const take=phase=>{const result=takeNativeRound(bounds,rounds,phase);if(result.allowed){rounds=result.rounds;taken.push(phase+':'+result.budget);}return result;};
 assert.deepEqual(take('repair').caps,{maxCalls:4,maxTokens:400});
 assert.deepEqual(rounds,{key:bounds.key,implementations:0,repairs:1,reviews:0,finals:0});
 assert.equal(validNativeRounds(rounds),true);
 // The counters travel through the checkpoint record: a later run continues the count.
 rounds=JSON.parse(JSON.stringify(rounds));
 assert.equal(take('final-review').budget,'final-review','the single final-review slot is used first');
 assert.equal(take('repair').allowed,true);
 assert.deepEqual(take('repair'),{allowed:false,rounds,budget:null,caps:null},'a third repair exceeds maxRepairs');
 assert.equal(take('final-review').budget,'review','further final reviews draw on the review rounds');
 assert.equal(take('review').allowed,true);
 assert.equal(take('review').allowed,false);assert.equal(take('final-review').allowed,false);
 assert.equal(take('implementation').allowed,false,'no implementation phase remains in this plan');
 assert.deepEqual(taken,['repair:repair','final-review:final-review','repair:repair','final-review:review','review:review']);
 assert.deepEqual(rounds,{key:bounds.key,implementations:0,repairs:2,reviews:2,finals:1});
 // The worst case of the slots is exactly what the plan totals promise.
 assert.equal(2*4+2*2+2,bounds.maxCalls);
 // Counters of another owner decision, or malformed ones, never carry over.
 const fresh=readNativeDeliveryPlan(authority(plan(p=>{p.basis.checkpoint.runId='77';})));
 assert.deepEqual(takeNativeRound(fresh,rounds,'repair').rounds,{key:fresh.key,implementations:0,repairs:1,reviews:0,finals:0});
 assert.deepEqual(takeNativeRound(bounds,{key:bounds.key,repairs:'2'},'repair').rounds.repairs,1);
 assert.equal(validNativeRounds({...rounds,extra:1}),false);assert.equal(validNativeRounds({...rounds,repairs:-1}),false);assert.equal(validNativeRounds(null),false);
 // A plan with an implementation phase: one implementation slot, a restarted implementation uses a repair round.
 const first=readNativeDeliveryPlan(authority(plan(p=>{p.native.phases.implementation={maxCalls:6,maxTokens:600};p.native.maxCalls+=6;p.native.maxTokens+=600;})));
 const one=takeNativeRound(first,null,'implementation');assert.equal(one.budget,'implementation');
 const again=takeNativeRound(first,one.rounds,'implementation');assert.equal(again.budget,'repair');assert.deepEqual(again.caps,{maxCalls:4,maxTokens:400});
 // Without a plan (authority kinds that have none) nothing is bounded here; the caller decides whether such a run may start.
 assert.deepEqual(takeNativeRound(null,null,'repair'),{allowed:true,rounds:null,budget:null,caps:null});
 assert.throws(()=>takeNativeRound(bounds,null,'deploy'),/NATIVE_PHASE_UNKNOWN/);
 assert.deepEqual(emptyNativeRounds('k'),{key:'k',implementations:0,repairs:0,reviews:0,finals:0});
});

test('the phase budget admits a call only inside both caps and counts unsettled reservations in full',()=>{
 const budget=createNativePhaseBudget();
 assert.equal(budget.begin({phase:'review',budget:'review',caps:null}),null);
 budget.admit('unbounded',10**9);assert.equal(budget.snapshot(),null,'no plan, no phase bound');
 budget.begin({phase:'repair',budget:'repair',caps:{maxCalls:3,maxTokens:1000}});
 budget.admit('a',400);
 assert.throws(()=>budget.admit('b',601),/^Error: GATEWAY_PHASE_BUDGET_EXHAUSTED$/,'400 held + 601 would exceed 1000');
 assert.equal(budget.snapshot().exhausted,'tokens');
 budget.settle('a',150);
 assert.deepEqual(budget.snapshot(),{phase:'repair',budget:'repair',maxCalls:3,maxTokens:1000,calls:1,settledTokens:150,heldTokens:0,exhausted:'tokens'});
 budget.admit('b',600);budget.admit('c',250);
 assert.equal(budget.snapshot().heldTokens,850);
 assert.throws(()=>budget.admit('d',1),/GATEWAY_PHASE_BUDGET_EXHAUSTED/,'the call cap is reached');
 // A reservation the ledger refused is returned; an unknown settlement keeps the whole reservation.
 budget.release('c');assert.deepEqual([budget.snapshot().calls,budget.snapshot().heldTokens],[2,600]);
 budget.settle('b',undefined);assert.equal(budget.snapshot().settledTokens,750);
 budget.admit('e',250);
 assert.throws(()=>budget.admit('e',1),/GATEWAY_PHASE_BUDGET_INVALID/,'a request key is admitted once');
 assert.throws(()=>budget.admit('f',0),/GATEWAY_PHASE_BUDGET_INVALID/);
 assert.equal(budget.end().calls,3);assert.equal(budget.snapshot(),null);
 // Each instance starts from zero.
 budget.begin({phase:'repair',budget:'repair',caps:{maxCalls:1,maxTokens:10}});
 budget.admit('g',10);assert.throws(()=>budget.admit('h',1),/GATEWAY_PHASE_BUDGET_EXHAUSTED/);assert.equal(budget.snapshot().exhausted,'calls');
 assert.throws(()=>budget.begin({phase:'x',budget:'x',caps:{maxCalls:-1,maxTokens:1}}),/NATIVE_PHASE_BUDGET_INVALID/);
 const zero=createNativePhaseBudget();zero.begin({phase:'review',budget:'review',caps:{maxCalls:0,maxTokens:0}});
 assert.throws(()=>zero.admit('a',1),/GATEWAY_PHASE_BUDGET_EXHAUSTED/);
});

test('the graceful deadline is the smaller of the plan and what the job allows; nothing starts that cannot finish',()=>{
 const policy=NATIVE_RUN_POLICY,ceiling=policy.jobTimeoutSeconds-policy.jobSetupAllowanceSeconds-policy.shutdownGraceSeconds;
 const verification=policy.verificationFloorSeconds+policy.verificationStartMarginSeconds,run=verification+900;
 let clock=1_000_000;const now=()=>clock;
 const planned=createNativeRunDeadline({startedAt:clock,timeoutSeconds:run,now});
 assert.equal(planned.deadlineAt,clock+run*1000);
 assert.equal(createNativeRunDeadline({startedAt:clock,timeoutSeconds:10**6,now}).deadlineAt,clock+ceiling*1000,'a plan can never outlast the job');
 assert.equal(createNativeRunDeadline({startedAt:clock,timeoutSeconds:run,authorityEndsAt:clock+3600*1000,now}).deadlineAt,clock+(3600-policy.shutdownGraceSeconds)*1000,'authority that ends earlier ends the run earlier');
 assert.deepEqual(planned.canStart('verification'),{allowed:true,required:verification,remaining:run});
 clock+=(run-verification)*1000;assert.equal(planned.canStart('verification').allowed,true);
 clock+=1000;assert.deepEqual(planned.canStart('verification'),{allowed:false,required:verification,remaining:verification-1});
 assert.equal(planned.canStart('review').allowed,true);
 clock+=(verification-policy.phaseStartFloorSeconds.review)*1000;
 assert.deepEqual(planned.canStart('review'),{allowed:false,required:policy.phaseStartFloorSeconds.review,remaining:policy.phaseStartFloorSeconds.review-1});
 // Measured phases raise the requirement above the floor, bounded by the ceiling.
 const observed=[{stage:'repair',seconds:2000},{stage:'repair',seconds:900},{stage:'initial_review',seconds:5000},{stage:'final_review',seconds:10}];
 assert.equal(planned.requiredSeconds('repair',observed),Math.ceil(2000*policy.phaseObservedMarginPercent/100));
 assert.equal(planned.requiredSeconds('review',observed),policy.phaseStartCeilingSeconds);
 assert.equal(planned.requiredSeconds('final-review',observed),policy.phaseStartFloorSeconds['final-review']);
 assert.equal(planned.requiredSeconds('implementation',observed),policy.phaseStartFloorSeconds.implementation);
 // A verification never needs more than the time after which it is stopped.
 assert.equal(createNativeRunDeadline({startedAt:clock,timeoutSeconds:run,policy:{...policy,verificationTimeoutSeconds:600},now}).requiredSeconds('verification'),600+policy.verificationStartMarginSeconds);
 assert.throws(()=>planned.requiredSeconds('deploy'),/NATIVE_PHASE_UNKNOWN/);
 assert.throws(()=>createNativeRunDeadline({startedAt:NaN,timeoutSeconds:60}),/NATIVE_RUN_DEADLINE_INVALID/);
 assert.throws(()=>createNativeRunDeadline({startedAt:1,timeoutSeconds:0}),/NATIVE_RUN_DEADLINE_INVALID/);
});

test('a stop is one of the contract reasons, bounded, and continuable only for transient reasons',()=>{
 assert.deepEqual([...NATIVE_STOP_KINDS],['capacity_not_guaranteed','plan_exhausted','no_progress','run_time_exhausted','infrastructure','scope_or_authority']);
 assert.deepEqual(NATIVE_STOP_KINDS.filter(nativeStopContinuable),['capacity_not_guaranteed','run_time_exhausted','infrastructure']);
 assert.equal(nativeStopContinuable('anything else'),false);
 const stop=nativeStop({kind:'plan_exhausted',phase:'repair',detail:'line one\nline two '+'x'.repeat(2000),
  verification:{head:'a'.repeat(40),passed:false,failedStages:['game-model','typecheck','Not A Stage',7],failures:3,summary:'s'.repeat(5000),extra:'dropped'}});
 assert.deepEqual(Object.keys(stop),['kind','phase','continuable','detail','verification']);
 assert.equal(stop.continuable,false);assert.equal(stop.detail.length,NATIVE_RUN_POLICY.stopDetailLimit);assert.doesNotMatch(stop.detail,/\n/);
 assert.deepEqual({...stop.verification,summary:stop.verification.summary.length},{head:'a'.repeat(40),passed:false,failedStages:['game-model','typecheck'],failures:3,summary:NATIVE_RUN_POLICY.stopSummaryLimit});
 assert.ok(JSON.stringify(stop).length<4000,'the stop fits a completion receipt');
 assert.deepEqual(nativeStop({kind:'run_time_exhausted',phase:'unknown phase',detail:''}),{kind:'run_time_exhausted',phase:'implementation',continuable:true,detail:'run_time_exhausted'});
 assert.equal(nativeStop({kind:'infrastructure',phase:'pregrant',detail:'x',verification:{passed:'no'}}).verification,undefined);
 assert.throws(()=>nativeStop({kind:'finished'}),/NATIVE_STOP_KIND_INVALID/);
 const error=nativeStopError('run_time_exhausted','verification','not enough time');
 assert.match(error.message,/^NATIVE_RUN_TIME_EXHAUSTED: not enough time$/);assert.deepEqual(error.nativeStop,{kind:'run_time_exhausted',phase:'verification'});
});

test('every failure of a run maps to exactly one reason; unknown denials are never continued automatically',()=>{
 const kind=(message,gatewayFailure=null)=>classifyNativeStop({error:message===null?null:Error(message),gatewayFailure});
 for(const code of NATIVE_STOP_KINDS)assert.equal(classifyNativeStop({error:nativeStopError(code,'repair','x')}),code);
 assert.equal(kind('NATIVE_PLAN_EXHAUSTED: no repair round left'),'plan_exhausted');
 assert.equal(kind('NATIVE_MANAGEMENT_CORRECTION_REQUIRED: bound reached'),'plan_exhausted');
 assert.equal(kind('NATIVE_HOST_DENIED: native repair failed; evidence retained','plan-exhausted'),'plan_exhausted');
 assert.equal(kind('NATIVE_REPAIR_NO_PROGRESS: repeated failure'),'no_progress');
 assert.equal(kind('NATIVE_CAPACITY_NOT_GUARANTEED: ledger'),'capacity_not_guaranteed');
 assert.equal(kind('NATIVE_HOST_DENIED: native review failed; evidence retained','deadline'),'run_time_exhausted');
 for(const failure of ['authorization','host-stop','admission','request-schema'])assert.equal(kind('NATIVE_HOST_DENIED: native repair failed; evidence retained',failure),'scope_or_authority');
 for(const failure of ['upstream-uncertain','gateway-failure','authority-unreadable'])assert.equal(kind('NATIVE_HOST_DENIED: native repair failed; evidence retained',failure),'infrastructure');
 assert.equal(kind('NATIVE_HOST_DENIED: native implementation failed; evidence retained'),'infrastructure','a crashed worker is not an authority failure');
 assert.equal(kind('NATIVE_VERIFICATION_INFRASTRUCTURE: verifier unavailable'),'infrastructure');
 assert.equal(kind('NATIVE_HOST_DENIED: deterministic verification interrupted'),'infrastructure');
 assert.equal(kind('NATIVE_PROJECT_SCOPE_FAILED'),'scope_or_authority');
 assert.equal(kind('NATIVE_WIP_RECOVERY_DENIED: checkpoint metadata was forged or altered'),'scope_or_authority');
 assert.equal(kind('NATIVE_HOST_DENIED: atomic owner execution claim rejected'),'scope_or_authority');
 assert.equal(kind('NATIVE_HOST_DENIED: anything not recognised'),'scope_or_authority');
 assert.equal(kind('TypeError: fetch failed'),'infrastructure');assert.equal(kind(null),'infrastructure');assert.equal(classifyNativeStop(),'infrastructure');
});
