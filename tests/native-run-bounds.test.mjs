import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {executeNativeDevelopmentLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {readNativeDeliveryPlan,createNativeRunDeadline,createNativePhaseBudget,nativeStop,nativeStopError,classifyNativeStop,NATIVE_RUN_POLICY,nativeCapacityFunctionAbsent} from '../scripts/benchmark/native-run-policy.mjs';
import {readVerificationResult,boundVerificationResult,verificationRepairText,verificationReviewText,verificationInconclusive,verificationStopSummary} from '../scripts/benchmark/native-verification-summary.mjs';
import {forwardAuthorizedModelRequest} from '../scripts/benchmark/authenticated-native-gateway.mjs';
import {nativeGatewayFailureClass} from '../scripts/benchmark/native-http-bridge.mjs';
import {nativeWorkerRequestView} from '../scripts/benchmark/native-worker-request.mjs';

// Offline tests of the run order, plan bounds, typed stops and the pre-grant capacity gate.
// Every collaborator is a fake; no database, provider, GitHub or model access.
const host=readFileSync('scripts/benchmark/native-development-host.mjs','utf8');
const workflow=readFileSync('.github/workflows/autonomous-development.yml','utf8');
const sha=c=>c.repeat(40);
const plan=(change=()=>{})=>{
 const value={kind:'delivery-plan-v1',policyDigest:'d'.repeat(64),basis:{checkpoint:{runId:'41',sourceCommit:sha('a')}},
  native:{model:'example-model',phases:{implementation:{maxCalls:0,maxTokens:0},repair:{maxCalls:4,maxTokens:400},review:{maxCalls:2,maxTokens:200},final_review:{maxCalls:2,maxTokens:200}},
   rounds:{maxRepairs:2,maxReviews:2},maxCalls:4*2+2*2+2,maxTokens:400*2+200*2+200,maxDispatches:3,run:{timeoutSeconds:7200}}};
 change(value);return value;
};
const bounds=(change)=>readNativeDeliveryPlan({delivery:plan(change)});

// A lifecycle whose candidate passes verification after `failures` failed attempts.
function lifecycle({failures=0,options={},recovery,verdicts=['pass','pass']}={}){
 const events=[];let head=sha('a'),checks=0,commits=0,reviews=0;
 const run=()=>executeNativeDevelopmentLifecycle({qualifiedLifecycle:true,recovery,candidateIdentity:h=>h,
  runPhase:async(phase,findings,binding)=>{
   events.push({phase,findings,binding});
   if(phase==='implementation')return;
   if(phase==='repair'){head=sha(String('bcdef'[commits++%5]));return;}
   return {phase,reviewedHeadSha:binding.candidateHead,verdict:verdicts[reviews++]??'pass',findings:'independent findings'};
  },
  commitCandidate:async()=>head,
  verifyCandidate:async h=>{events.push({verify:h});return {head:h,passed:checks++>=failures,detail:'deterministic result '+checks};},
  ...options});
 return {run,events,phases:()=>events.filter(e=>e.phase).map(e=>e.phase)};
}

test('a candidate that failed deterministic verification goes straight to repair with the structured result, never to a paid review',async()=>{
 const l=lifecycle({failures:1});
 const result=await l.run();
 assert.deepEqual(l.phases(),['implementation','repair','final-review']);
 assert.equal(result.review,undefined,'no initial review of a failed candidate exists to falsify');
 assert.match(l.events.find(e=>e.phase==='repair').findings,/Trusted deterministic verification:\nFAILED/);
 assert.deepEqual(result.repairVerification,{before:{head:sha('a'),passed:false},after:{head:sha('b'),passed:true}});
 // the final review is of the exact verified head
 assert.equal(l.events.find(e=>e.phase==='final-review').binding.candidateHead,sha('b'));
});

test('resuming from a checkpoint verifies again first, without a model call, and a failure goes to repair',async()=>{
 const head=sha('a');
 for(const [failures,expected] of [[0,['final-review']],[1,['repair','final-review']]]){
  const l=lifecycle({failures,recovery:{phase:'final-review',completedCheckpointSha:head,lastCompleted:{verification:{head,passed:true},
   review:{phase:'review',reviewedHeadSha:head,verdict:'pass',findings:'saved'},adaptiveRepair:{version:2,nextAction:'final-review',candidateHead:head,iteration:0}}}});
  await l.run();
  assert.deepEqual(l.events[0],{verify:head},'verification is the first thing a resumed run does');
  assert.deepEqual(l.phases(),expected);
 }
});

test('a structured result is the only repair input; platform findings are excused and inconclusive stages never reach a worker',async()=>{
 const verifier={version:1,kind:'project-verification',headSha:sha('a'),passed:false,summary:'typecheck first',
  stages:[{id:'typecheck',status:'failed',failureCount:1,failures:[{file:'a.ts',line:3,column:1,code:'TS1',message:'bad'}]},{id:'browser',status:'skipped',reason:'no build'}],
  platformFindings:[{code:'overlap',element:'shared header',detail:'covers content',profiles:['p1','p2']}]};
 const bounded=boundVerificationResult(verifier);
 const verification={head:sha('a'),passed:false,detail:'raw',structured:bounded};
 const repair=verificationRepairText(verification),review=verificationReviewText(verification);
 assert.match(repair,/Stage typecheck FAILED/);assert.match(repair,/a\.ts:3:1/);assert.match(repair,/NOT defects of this project and NOT yours to fix/);
 assert.match(review,/Excused platform findings/);assert.match(review,/NOT a reason to request changes/);
 assert.ok(repair.length<=NATIVE_RUN_POLICY.repairFindingsLimit);
 const inconclusive=boundVerificationResult({...verifier,stages:[{id:'browser',status:'inconclusive',reason:'verifier lost its browser',failures:[]}]});
 assert.equal(verificationInconclusive({structured:inconclusive}),true);assert.equal(verificationInconclusive({structured:bounded}),false);
 assert.equal(verificationInconclusive({passed:false,kind:'infrastructure'}),false,'the legacy flag keeps its own denial');
 // the result is read from the verifier's file, otherwise from its output
 assert.equal(readVerificationResult({files:['/nonexistent'],output:'noise\n'+JSON.stringify(verifier)+'\ndone',headSha:sha('a')}).passed,false);
 assert.equal(readVerificationResult({output:JSON.stringify(verifier),headSha:sha('b')}),null,'bound to the verified head');
 const l=lifecycle({options:{verifyCandidate:async h=>({head:h,passed:false,detail:'x',structured:inconclusive})}});
 // The stop names the stage that stayed open and why.
 await assert.rejects(l.run(),error=>error.nativeStop.kind==='infrastructure'&&error.nativeStop.phase==='verification'&&classifyNativeStop({error})==='infrastructure'&&/nothing is concluded about the candidate\. browser: verifier lost its browser$/.test(error.message));
 assert.deepEqual(l.phases(),['implementation'],'an inconclusive verification is not repair input');
 assert.equal(verificationStopSummary(verification).failedStages[0],'typecheck');
});

test('a stage that failed is repaired although another one stayed open',async()=>{
 // The last checks of a real run ended like this: the suite had no result, and the page had text that nobody could read.
 const structured=boundVerificationResult({version:1,kind:'project-verification',headSha:sha('a'),passed:false,stages:[
  {id:'gate',status:'inconclusive',detail:"The verifier's 45 min limit for this stage expired."},
  {id:'browser',status:'failed',detail:'too faint',failureCount:1,failures:[{code:'text-contrast',element:'#hint',detail:'2.9:1 is below 4.5:1.'}]}],platformFindings:[]});
 for(const inconclusive of [undefined,true])assert.equal(verificationInconclusive({structured,...(inconclusive?{inconclusive}:{})}),false);
 let checks=0;
 const l=lifecycle({options:{verifyCandidate:async h=>checks++?{head:h,passed:true,detail:'ok'}:{head:h,passed:false,detail:'x',structured}}});
 await l.run();
 assert.deepEqual(l.phases(),['implementation','repair','final-review']);
 // A run outside a delivery plan (a provider trial, a benchmark arm, Task 4A) stops there as it always did, before any paid review.
 checks=0;const earlier=lifecycle({options:{verifyFirst:false,verifyCandidate:async h=>checks++?{head:h,passed:true,detail:'ok'}:{head:h,passed:false,detail:'x',structured}}});
 await assert.rejects(earlier.run(),error=>error.nativeStop?.kind==='infrastructure'&&/nothing is concluded about the candidate\. gate: The verifier's 45 min limit/.test(error.message));
 assert.deepEqual(earlier.phases(),['implementation']);
 const findings=l.events.find(event=>event.phase==='repair').findings;
 assert.match(findings,/\[text-contrast\] — element #hint — 2\.9:1 is below 4\.5:1\./);
 assert.match(findings,/Stages without a result, for reasons that are not in this candidate: gate \(The verifier's 45 min limit for this stage expired\.\)\. They are checked again after the repair\./);
});

test('plan rounds are counted across runs through the checkpoint record and end in plan_exhausted',async()=>{
 const b=bounds();
 // run 1: the candidate keeps failing; two repair rounds are allowed, the third repair is not
 let saved={};
 // the implementation slot is not part of this plan (checkpoint plan): resume at repair
 const head=sha('a');
 const resume=(lastCompleted)=>({phase:'repair',completedCheckpointSha:head,lastCompleted:{verification:{head,passed:false},adaptiveRepair:{version:2,nextAction:'repair',candidateHead:head,iteration:0},...lastCompleted}});
 const first=lifecycle({failures:99,recovery:resume({}),options:{bounds:b,onCompleted:e=>{saved={...saved,...e};}}});
 await assert.rejects(first.run(),error=>error.nativeStop?.kind==='plan_exhausted'&&error.nativeStop.phase==='repair');
 assert.deepEqual(first.phases(),['repair','repair'],'exactly the planned repair rounds were started');
 assert.equal(saved.nativeRounds.repairs,2);assert.equal(nativeStop({kind:'plan_exhausted',phase:'repair',detail:'x'}).continuable,false);
 // run 2 under the same plan resumes the count and starts nothing; a different plan starts again
 const again=lifecycle({failures:99,recovery:resume({nativeRounds:saved.nativeRounds}),options:{bounds:b}});
 await assert.rejects(again.run(),error=>error.nativeStop?.kind==='plan_exhausted');
 assert.deepEqual(again.phases(),[]);
 const other=lifecycle({failures:99,recovery:resume({nativeRounds:saved.nativeRounds}),options:{bounds:bounds(p=>{p.native.run.timeoutSeconds=9000;})}});
 await assert.rejects(other.run(),error=>error.nativeStop?.kind==='plan_exhausted');
 assert.equal(other.phases().length,2,'a new owner decision starts its own count');
});

test('no paid phase and no verification starts that cannot finish before the run deadline; work in progress is kept',async()=>{
 let now=1_000_000;
 // Enough time to start one verification (its floor plus the start margin) and a little more.
 const oneVerification=NATIVE_RUN_POLICY.verificationFloorSeconds+NATIVE_RUN_POLICY.verificationStartMarginSeconds;
 const runSeconds=oneVerification+600;
 const deadline=createNativeRunDeadline({startedAt:now,timeoutSeconds:runSeconds,now:()=>now});
 const head=sha('a');
 const resume={phase:'repair',completedCheckpointSha:head,lastCompleted:{verification:{head,passed:false},adaptiveRepair:{version:2,nextAction:'repair',candidateHead:head,iteration:0}}};
 // The first verification fits and the repair floor fits; the verification then uses all but 1500 s of the run.
 let verifications=0;
 const gated=lifecycle({failures:99,recovery:resume,options:{bounds:bounds(),deadline,
  verifyCandidate:async h=>{verifications++;now+=(runSeconds-1500)*1000;return {head:h,passed:false,detail:'still failing'};}}});
 await assert.rejects(gated.run(),error=>error.nativeStop?.kind==='run_time_exhausted');
 assert.equal(verifications,1,'the second verification would not finish before the deadline and is not started');
 assert.deepEqual(gated.phases(),['repair'],'the repair that started in time completed; no later paid phase was started');
 assert.equal(nativeStop({kind:'run_time_exhausted',phase:'repair',detail:'x'}).continuable,true);
});

test('the lifecycle hands every paid phase its plan caps for the gateway',async()=>{
 const b=bounds();
 const head=sha('a');
 const l=lifecycle({failures:1,recovery:{phase:'repair',completedCheckpointSha:head,lastCompleted:{verification:{head,passed:false},adaptiveRepair:{version:2,nextAction:'repair',candidateHead:head,iteration:0}}},options:{bounds:b}});
 await l.run();
 const repair=l.events.find(e=>e.phase==='repair'),final=l.events.find(e=>e.phase==='final-review');
 assert.deepEqual(repair.binding.caps,{maxCalls:4,maxTokens:400});assert.equal(repair.binding.budget,'repair');
 assert.equal(final.binding.budget,'final-review');assert.equal(final.binding.candidateHead,sha('b'),'the same-head binding is kept');
});

test('the checkpoint keeps the digest and small facts of the structured result, not the result itself',async()=>{
 const structured=boundVerificationResult({version:1,kind:'project-verification',headSha:sha('a'),passed:false,summary:'s',stages:[{id:'gate',status:'failed',failureCount:2,failures:[{task:'t',message:'m'}]}],platformFindings:[]});
 let saved;
 const l=lifecycle({failures:1,options:{verifyCandidate:async h=>({head:h,passed:false,detail:'d',structured}),onCompleted:e=>{saved=e;},maxRepairIterations:0}});
 await assert.rejects(l.run(),/NATIVE_MANAGEMENT_CORRECTION_REQUIRED/);
 assert.equal(saved.verification.structured,undefined);assert.match(saved.verification.structuredDigest,/^[a-f0-9]{64}$/);
 assert.deepEqual(saved.verification.failedStages,['gate']);assert.equal(saved.verification.failures,2);
});

test('phase caps: the gateway denies the request that would exceed a cap before any reservation exists',async()=>{
 const budget=createNativePhaseBudget();budget.begin({phase:'repair',budget:'repair',caps:{maxCalls:2,maxTokens:100000}});
 const reserved=[],receipts=[];
 const db={rpc:async(name,args)=>{if(name==='developer_gateway_execution_live')return {data:true};reserved.push(args.p_request_key);return {data:'operation-'+reserved.length};}};
 const request={db,grantToken:'t'.repeat(50),developerProjectId:'project',executionEpoch:1,model:'m',requestBody:{model:'m'},upperTokens:90000,providerNamespace:'ns',phaseBudget:budget,
  upstream:async()=>({providerRequestId:'p',actualTokens:10}),recordReceipt:async r=>receipts.push(r)};
 await forwardAuthorizedModelRequest(request);await forwardAuthorizedModelRequest(request);
 await assert.rejects(forwardAuthorizedModelRequest(request),e=>e.message==='GATEWAY_PHASE_BUDGET_EXHAUSTED'&&nativeGatewayFailureClass(e)==='plan-exhausted');
 assert.equal(reserved.length,2,'the third request reserved nothing');
 assert.equal(classifyNativeStop({gatewayFailure:'plan-exhausted'}),'plan_exhausted');
 // a refused reservation gives its slot back
 const second=createNativePhaseBudget();second.begin({phase:'review',budget:'review',caps:{maxCalls:1,maxTokens:100000}});
 const refusing={...request,phaseBudget:second,db:{rpc:async name=>name==='developer_gateway_execution_live'?{data:true}:{error:{message:'no'}}}};
 await assert.rejects(forwardAuthorizedModelRequest(refusing),/GATEWAY_ADMISSION_DENIED/);
 assert.equal(second.snapshot().calls,0);
});

// The pre-grant block of the host, run with fakes.
const pregrant=host.slice(host.indexOf('const planGated='),host.indexOf('if(proof.startupRecoveryId&&!productionRuntime)'));
const grantRefusal=host.slice(host.indexOf('if(planGated&&/^DELIVERY_CAPACITY_NOT_GUARANTEED'),host.indexOf('if(issueError||(providerExecution?'));
async function pregrantRun({rpc,authority,ordinary=true,task4a=false,providerExecution=false,grantError}){
 const logs=[],files=[],calls=[];
 const context={ordinary,task4a,providerExecution,approval:{developer_authority:authority},proof:{taskId:'task-1'},readNativeDeliveryPlan,nativeStop,nativeStopError,nativeCapacityFunctionAbsent,
  NATIVE_EXECUTION_EVIDENCE_VERSION:1,writeFileSync:(file,text)=>files.push([file,text]),
  console:{log:line=>logs.push(line)},process:{env:{KATIE_NATIVE_EVIDENCE_FILE:'/runner/tmp/evidence.json',RUNNER_TEMP:'/runner/tmp',GITHUB_RUN_ID:'77'}},
  db:{rpc:async(name,args)=>{calls.push([name,args]);return rpc(name,args);}},JSON,Buffer,String,Error,Object};
 context.issueError=grantError;
 let error;
 let regime;
 try{regime=JSON.parse(await vm.runInNewContext('(async()=>{'+pregrant+'\n'+(grantError?grantRefusal:'')+'\nreturn JSON.stringify({forecastRules,gated:Boolean(deliveryBounds)});})()',context));}catch(e){error=e;}
 return {error,logs,files,calls,regime};
}
const guaranteed={guaranteed:true,shortages:[],approvalId:'a',plan:{big:true}};

test('capacity is checked before the grant: guaranteed logs one line and goes on, anything else stops pregrant with nothing consumed',async()=>{
 const ok=await pregrantRun({authority:{delivery:plan()},rpc:async()=>({data:guaranteed})});
 assert.equal(ok.error,undefined);assert.deepEqual(ok.calls.map(c=>c[0]),['developer_delivery_capacity']);assert.equal(JSON.stringify(ok.calls[0][1]),'{"p_task":"task-1"}');
 assert.equal(ok.logs.length,1);assert.match(ok.logs[0],/^NATIVE_DELIVERY_CAPACITY=\{.*\}$/);assert.equal(ok.logs[0].includes('"plan"'),false,'the plan is not logged');
 for(const rpc of [async()=>({data:{guaranteed:false,shortages:[{ledger:'calls',required:5,available:1}]}}),async()=>({data:{shortages:[]}}),
  async()=>({data:null,error:{message:'function developer_delivery_capacity does not exist'}}),async()=>{throw Error('network down');}]){
  const r=await pregrantRun({authority:{delivery:plan()},rpc});
  assert.equal(r.error.nativeStop.kind,'capacity_not_guaranteed');assert.equal(r.error.nativeStop.phase,'pregrant');
  assert.deepEqual(r.calls.map(c=>c[0]),['developer_delivery_capacity'],'the grant is never requested');
  const diagnostics=JSON.parse(r.files[0][1]);assert.equal(diagnostics.stop.kind,'capacity_not_guaranteed');assert.equal(diagnostics.stop.continuable,true);assert.equal(diagnostics.runId,'77');
  assert.equal(r.files[0][0],'/runner/tmp/evidence.json.diagnostics.json');
 }
 assert.deepEqual(ok.regime,{forecastRules:false,gated:true});
 // with a plan, even a database that says the function is missing stops the run: fail closed
 for(const code of ['42883','PGRST202']){
  const r=await pregrantRun({authority:{delivery:plan()},rpc:async()=>({data:null,error:{code,message:'missing'}})});
  assert.equal(r.error.nativeStop.kind,'capacity_not_guaranteed');
 }
 // an approval without a plan never starts in a database that has the capacity function,
 // whatever the function answers, nor when the database cannot be asked
 for(const rpc of [async()=>({data:guaranteed}),async()=>({data:{guaranteed:false,shortages:[{ledger:'deliveryPlan',required:1,available:0}]}}),
  async()=>({data:null,error:{message:'permission denied'}}),async()=>({data:null,error:{code:'57014',message:'timeout'}}),async()=>{throw Error('network down');}]){
  const legacy=await pregrantRun({authority:{version:'ordinary-developer-v1'},rpc});
  assert.equal(legacy.error.nativeStop.kind,'capacity_not_guaranteed');assert.match(legacy.error.message,/no enforceable delivery plan/);
  assert.deepEqual(legacy.calls.map(c=>c[0]),['developer_delivery_capacity']);
 }
 // a declared but unusable plan is refused without asking
 for(const authority of [{delivery:{kind:'delivery-plan-v1'}},{delivery:'x'},{version:'ordinary-developer-v1',deliveryAuthorization:{kind:'delivery-authorization-v1'}}]){
  const broken=await pregrantRun({authority,rpc:async()=>({data:null,error:{code:'42883'}})});
  assert.equal(broken.error.nativeStop.kind,'capacity_not_guaranteed');assert.deepEqual(broken.calls,[]);
 }
 // only a database from before delivery plans (it answers that the function does not exist)
 // keeps the earlier forecast rules for an approval without a plan
 for(const code of ['42883','PGRST202']){
  const before=await pregrantRun({authority:{version:'ordinary-developer-v1'},rpc:async()=>({data:null,error:{code,message:'missing'}})});
  assert.equal(before.error,undefined);assert.deepEqual(before.regime,{forecastRules:true,gated:false});
  assert.deepEqual(before.logs,['NATIVE_DELIVERY_CAPACITY={"regime":"forecast","reason":"this database predates delivery plans"}']);assert.deepEqual(before.files,[]);
 }
 assert.equal(nativeCapacityFunctionAbsent({code:'42883'}),true);assert.equal(nativeCapacityFunctionAbsent({code:'PGRST202'}),true);
 for(const other of [null,undefined,{},{code:'42501'},{message:'function developer_delivery_capacity does not exist'},Error('42883')])assert.equal(nativeCapacityFunctionAbsent(other),false);
 // other authority kinds are not gated here and follow the forecast rules
 const provider=await pregrantRun({authority:{},providerExecution:true,rpc:async()=>({data:guaranteed})});
 assert.equal(provider.error,undefined);assert.deepEqual(provider.calls,[]);assert.deepEqual(provider.regime,{forecastRules:true,gated:false});
});

test('a grant refused for capacity stops the same way; any other refusal stays a denial',async()=>{
 const refused=await pregrantRun({authority:{delivery:plan()},rpc:async()=>({data:guaranteed}),grantError:{message:'DELIVERY_CAPACITY_NOT_GUARANTEED: {"guaranteed":false}'}});
 assert.equal(refused.error.nativeStop.kind,'capacity_not_guaranteed');
 const other=await pregrantRun({authority:{delivery:plan()},rpc:async()=>({data:guaranteed}),grantError:{message:'something else'}});
 assert.equal(other.error,undefined,'the generic claim rejection below still decides');
 assert.match(host,/const pauseForCapacity=\(phase,findings=''\)=>\{\n if\(!forecastRules\)return;/,'the mid-run forecast pause is not a decision point of a plan-gated run');
});

test('every blocked end writes a typed stop; deadline and plan stops are classified',()=>{
 assert.match(host,/diagnostics\.stop=nativeStop\(\{kind:classifyNativeStop\(\{error,gatewayFailure\}\)/);
 assert.match(host,/gatewayFailure\?\?='deadline'/);
 assert.equal(classifyNativeStop({gatewayFailure:'deadline'}),'run_time_exhausted');
 assert.equal(classifyNativeStop({error:Error('NATIVE_HOST_DENIED: deterministic verification interrupted'),gatewayFailure:'deadline'}),'run_time_exhausted');
 assert.equal(nativeStop({kind:'infrastructure',phase:'verification',detail:'d',verification:{passed:false,failedStages:['gate'],failures:2,summary:'s'}}).verification.failedStages[0],'gate');
});

test('the worker is told which cheap deterministic checks it can run and that the phase is not done until they pass',()=>{
 const context={contract:{scenarios:[]},allowedPaths:['src/'],game:{enginePath:'src/engine.ts',rules:{stateModel:{initialState:{}}},acceptance:{scenarios:[{kind:'model',steps:[{action:{type:'move'}}]}]}},gameFinal:true};
 const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);
 const body='<!-- katie-native-developer:aaa.bbb -->\n<!-- katie-project: '+Buffer.from(canonical(context)).toString('base64url')+' -->\nTask text\n';
 const view=nativeWorkerRequestView(body,JSON.parse(canonical(context)));
 assert.match(view.text,/LOCAL CHECKS BEFORE YOU STOP/);assert.match(view.text,/npx tsc --noEmit/);assert.match(view.text,/Do not finish while a check still reports a failure in a file of your write scope/);
 // A sandbox error in a file the worker may not change is never a reason to stop without repairing its own files.
 assert.match(view.text,/outside your write scope are not yours: never edit those files, and never stop or refuse because of them/);assert.match(view.text,/never justifies leaving your own files unrepaired/);assert.doesNotMatch(view.text,/not finished until both pass/);
 const plain={...context,game:undefined,gameFinal:undefined};delete plain.game;delete plain.gameFinal;
 const body2='<!-- katie-native-developer:aaa.bbb -->\n<!-- katie-project: '+Buffer.from(canonical(plain)).toString('base64url')+' -->\nTask text\n';
 assert.doesNotMatch(nativeWorkerRequestView(body2,JSON.parse(canonical(plain))).text,/LOCAL CHECKS BEFORE YOU STOP/,'only stated when the project registers a model');
});

test('workflow: job time, retention, staged modules and the typed stop in the completion receipt',()=>{
 // run.timeoutSeconds and the job limit agree: policy job seconds == build timeout-minutes
 assert.match(workflow,/timeout-minutes: 330\n/);
 assert.equal(NATIVE_RUN_POLICY.jobTimeoutSeconds,330*60);
 assert.equal(workflow.match(/retention-days: 30/g).length,3);
 assert.equal((workflow.match(/\{native-run-policy,native-checkpoint-evidence,native-verification-summary,native-runtime-capsule,/g)||[]).length,1);
 assert.match(workflow,/if: \$\{\{ always\(\) && \(github\.event_name == 'workflow_dispatch'/,'the report job runs after timeout or cancel');
 const filter=workflow.match(/stop_json="\$\(jq -ec --arg run "\$GITHUB_RUN_ID" '\n([\s\S]+?)\n\s+' "\$diagnostics"/)?.[1];assert.ok(filter);
 const extract=diagnostics=>{const r=spawnSync('jq',['-ec','--arg','run','77',filter],{input:JSON.stringify(diagnostics),encoding:'utf8'});return r.status===0?r.stdout.trim():null;};
 const stop=nativeStop({kind:'run_time_exhausted',phase:'repair',detail:'out of time',verification:{head:sha('a'),passed:false,failedStages:['gate'],failures:1,summary:'tail'}});
 assert.deepEqual(JSON.parse(extract({runId:'77',stop})),stop);
 assert.equal(extract({runId:'76',stop}),null,'only this run\'s diagnostics');
 assert.equal(extract({runId:'77',stop:{...stop,kind:'invented'}}),null);
 assert.equal(extract({runId:'77',stop:{...stop,phase:'Bad Phase'}}),null);
 assert.match(workflow,/\+ \(if \$stop == null then \{\} else \{stop: \$stop\} end\)/);
 assert.match(workflow,/"kind":"run_time_exhausted"/,'a cancelled or timed-out build still reports a typed stop');
 // the completion predicate accepts a repaired candidate that never had an initial review, only with its repair proof
 assert.match(workflow,/\(\.review == null or \.review\.verdict == "pass"/);
});
