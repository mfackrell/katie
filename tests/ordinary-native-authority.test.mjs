import test from 'node:test';
import assert from 'node:assert/strict';
import {readOrdinaryNativeAuthority,readOrdinaryLifecycleCapacity,boundedRetainedNativePlan} from '../scripts/benchmark/ordinary-native-authority.mjs';
function fixture(){
 const binding={taskId:'task',projectId:'project',scopeHash:'a'.repeat(64),contractHash:'b'.repeat(64),baselineSha:'c'.repeat(40)};
 const proof={...binding,authorityKind:'ordinary-developer',accountId:'account',approvalId:'approval',releaseSha:'d'.repeat(40)};
 const approval={id:'approval',task_id:'task',project_id:'project',account_id:'account',owner_id:'owner',model:'gpt-5.3-codex',trial_id:null,continuation_id:null,deadline:new Date(Date.now()+3600000).toISOString(),developer_authority:{version:'ordinary-developer-v1'}};
 const project={id:'project',status:'running',phase:'development',approved_hash:binding.scopeHash};
 const account={id:'account',arm:'developer',trial_id:null,experiment_id:null,developer_project_id:'project',developer_task_id:'task'};
 const task={id:'task',external:{developerApprovalId:'approval',developerReleaseSha:proof.releaseSha}};
 const snapshot={authorityKind:'ordinary-developer',ownerId:'owner',accountId:'account',binding,model:approval.model,snapshot:{approval,grants:[]},position:{expiresAt:Date.now()+3600000,cumulativeTokens:180000,accountEncumberedTokens:55,developmentTokens:120000,developmentEncumberedTokens:55,completionTokens:60000,assessmentTokens:60000,developmentCalls:15,developmentConsumedCalls:11,completionCalls:4,assessmentCalls:4,assessmentConsumedCalls:0,ceilingMicrousd:'2000000'},exposureMicrousd:'1'};
 const db={rpc:async name=>{assert.equal(name,'benchmark_lifecycle_snapshot');return {data:snapshot,error:null};}};
 return {db,proof,approval,project,account,task,snapshot,releaseSha:proof.releaseSha,context:{baselineSha:binding.baselineSha,contractHash:binding.contractHash},phase:'repair'};
}
test('ordinary host authenticates explicit original authority without benchmark records',async()=>{
 const f=fixture();assert.equal(await readOrdinaryNativeAuthority(f),f.snapshot);
 for(const change of [f=>f.account.arm='full',f=>f.approval.trial_id='trial',f=>f.approval.consumed_at='now',f=>f.snapshot.ownerId='other',f=>f.task.external.developerReleaseSha='other',f=>f.snapshot.binding.scopeHash='other']){
  const bad=fixture();change(bad);await assert.rejects(readOrdinaryNativeAuthority(bad),/DENIED/);
 }
});
test('original Task 4A host rejects the historical ordinary handoff before database grant admission',async()=>{
 const f=fixture(),project='6d1c29f1-b31e-47a5-aabb-cbcf1326f388';
 f.project.id=project;f.proof.projectId=project;f.approval.project_id=project;
 f.account.developer_project_id=project;f.snapshot.binding.projectId=project;
 f.db.rpc=async()=>{throw Error('The old ordinary proof must be rejected before database lookup');};
 await assert.rejects(readOrdinaryNativeAuthority(f),/ORDINARY_NATIVE_AUTHORITY_DENIED/);
});

test('original Task 4A native host admits only a correctly bound and live continuation',async()=>{
 const f=fixture(),project='6d1c29f1-b31e-47a5-aabb-cbcf1326f388';
 const authority='405ea82c-6f52-49e5-babf-891ecac64d14';
 f.project.id=project;f.proof.projectId=project;f.approval.project_id=project;
 f.account.developer_project_id=project;f.snapshot.binding.projectId=project;
 f.proof.authorityKind='task4a-developer';f.proof.task4aContinuationId=authority;
 f.approval.developer_authority.task4aContinuationId=authority;
 let ready=false,calls=[];
 f.db.rpc=async(name,args)=>{
  calls.push(name);
  if(name==='benchmark_lifecycle_snapshot')return{data:f.snapshot,error:null};
  assert.equal(name,'task4a_native_authority_ready');
  assert.deepEqual(args,{p_project:project,p_task:f.task.id,p_authority:authority});
  return{data:ready,error:null};
 };
 await assert.rejects(readOrdinaryNativeAuthority(f),/ORDINARY_NATIVE_AUTHORITY_DENIED/);
 assert.deepEqual(calls,['benchmark_lifecycle_snapshot','task4a_native_authority_ready']);
 ready=true;calls=[];
 assert.equal(await readOrdinaryNativeAuthority(f),f.snapshot);
 assert.deepEqual(calls,['benchmark_lifecycle_snapshot','task4a_native_authority_ready']);
});

test('ordinary host forecasts eleven exhausted native calls without treating other capacity as a substitute',async()=>{
 const result=await readOrdinaryLifecycleCapacity(fixture());
 assert.equal(result.status,'insufficient');assert.ok(result.shortages.includes('nativeCalls'));
});

test('capacity successor requires a separate claim and retains every ordinary/native authority check',async()=>{
 const f=fixture(),project='6d1c29f1-b31e-47a5-aabb-cbcf1326f388',authority='capacity-successor';
 f.project.id=project;f.proof.projectId=project;f.approval.project_id=project;
 f.account.developer_project_id=project;f.snapshot.binding.projectId=project;
 f.proof.authorityKind='task4a-developer';f.proof.task4aContinuationId=authority;
 f.approval.developer_authority.task4aContinuationId=authority;
 f.approval.developer_authority.task4aCapacityRenewal={version:'capacity-only-v1'};
 let executionReady=false;const calls=[];
 f.db.rpc=async(name,args)=>{
  calls.push(name);
  if(name==='task4a_capacity_execution_ready'){
   assert.deepEqual(args,{p_approval:f.approval.id,p_release:f.releaseSha});return {data:executionReady,error:null};
  }
  if(name==='benchmark_lifecycle_snapshot')return {data:f.snapshot,error:null};
  assert.equal(name,'task4a_native_authority_ready');return {data:true,error:null};
 };
 await assert.rejects(readOrdinaryNativeAuthority(f),/ORDINARY_NATIVE_AUTHORITY_DENIED/);
 assert.deepEqual(calls,['task4a_capacity_execution_ready']);
 executionReady=true;calls.length=0;
 assert.equal(await readOrdinaryNativeAuthority(f),f.snapshot);
 assert.deepEqual(calls,['task4a_capacity_execution_ready','benchmark_lifecycle_snapshot','task4a_native_authority_ready']);
 f.snapshot.ownerId='foreign';await assert.rejects(readOrdinaryNativeAuthority(f),/ORDINARY_NATIVE_AUTHORITY_DENIED/);
});
test('missing snapshot preserves already known revoked authority',async()=>{
 const f=fixture();f.approval.revoked_at=new Date().toISOString();f.db.rpc=async()=>({error:'missing',data:null});
 const result=await readOrdinaryLifecycleCapacity(f);assert.ok(result.uncertainties.includes('ordinary_authoritative_snapshot_unavailable'));
 assert.equal(result.authorization.live,false);assert.equal(result.authorization.executionAuthorized,false);assert.equal(result.status,'insufficient');
});

test('ordinary forecast uses only reconciled measured multi-call phase observations',async()=>{
 const f=fixture();f.observations=[];f.snapshot.snapshot.calls=[];
 for(let i=0;i<3;i++){
  const operationIds=Array.from({length:3},(_,j)=>'call-'+i+'-'+j);
  f.snapshot.snapshot.calls.push(...operationIds.map(id=>({id,state:'settled',model:f.approval.model,provider_usage:{input_tokens:3,output_tokens:2}})));
  f.observations.push({id:'phase-'+i,stage:'repair',source:'verified_phase_receipts',cohort:f.project.approved_hash,binding:{projectId:f.project.id,scopeHash:f.project.approved_hash},completed:true,calls:3,inputTokens:9,outputTokens:6,seconds:5,operationIds});
 }
 const result=await readOrdinaryLifecycleCapacity(f);
 assert.equal(result.stages.find(s=>s.stage==='repair').metrics.calls.projected,3);
 f.observations[0].inputTokens=999;
 const invalid=await readOrdinaryLifecycleCapacity(f);assert.equal(invalid.stages.find(s=>s.stage==='repair').metrics.calls.projected,null);
});

function retainedPlanFixture(){
 const now=Date.now();
 return {now,pricing:{status:'verified',serviceTier:'default',verifiedAt:now,inputUsdPerMillion:'1.75',outputUsdPerMillion:'14'},
  position:{cumulativeTokens:570000,accountEncumberedTokens:94788,developmentTokens:510000,developmentEncumberedTokens:94788,completionTokens:60000,assessmentTokens:60000,developmentCalls:28,developmentConsumedCalls:8,completionCalls:4,ceilingMicrousd:'7980000',committedMicrousd:'223274',outstandingMicrousd:'0'},
  delegated:{version:'ordinary-delegated-forecast-v1',nativeRemaining:318937,packageMoneyRemainingMicrousd:'8776726'},
  stages:['implementation','initial_review','repair','final_review'].map(stage=>({stage,remainingUnits:1,minimumCalls:2,metrics:{calls:{projected:null}}})),
  calls:[18885,21198,18400,16000,18000,13000,12000,13580].map(reserved_tokens=>({state:'settled',reserved_tokens}))};
}
test('paid retained work fits the bounded whole-stage plan only within conservative delegated capacity',()=>{
 const f=retainedPlanFixture(),r=boundedRetainedNativePlan(f);
 assert.equal(r.status,'bounded_plan_fits');assert.equal(r.requiredCalls,13);
 assert.equal(r.requiredTokens,275574);assert.equal(r.remainingTokens,318937);
 assert.equal(r.contingencyTokens,43363);assert.equal(r.flexibleCalls,3);assert.equal(r.guaranteed,false);
 f.delegated.nativeRemaining=13937;
 const blocked=boundedRetainedNativePlan(f);
 assert.equal(blocked.status,'blocked');assert.ok(blocked.shortages.includes('nativeTokens'));
});
test('retained work reserves independent review and repair slots, rejects missing receipts or stale pricing',()=>{
 const f=retainedPlanFixture();
 f.position.developmentCalls=16;
 assert.ok(boundedRetainedNativePlan(f).shortages.includes('nativeCalls'));
 f.calls[0].state='unresolved';assert.equal(boundedRetainedNativePlan(f).status,'unavailable');
 f.calls[0].state='settled';f.pricing.verifiedAt-=86400001;assert.equal(boundedRetainedNativePlan(f).status,'unavailable');
});
test('paid SMART forecast uses locked delegated evidence and retains empirical uncertainty',async()=>{
 const f=fixture(),p=retainedPlanFixture();
 f.project.organization_version=1;f.approval.previous_developer_approval_id='prior';
 f.phase='implementation';Object.assign(f.snapshot.position,p.position);
 f.snapshot.snapshot.calls=p.calls;f.snapshot.pricing=p.pricing;
 f.snapshot.delegatedForecast={...p.delegated,nativeRemaining:13937};
 f.db.rpc=async(name,args)=>{assert.equal(name,'developer_package_forecast_snapshot');assert.deepEqual(args,{p_task:f.task.id});return {data:f.snapshot,error:null};};
 const result=await readOrdinaryLifecycleCapacity(f);
 assert.equal(result.nativePreflight.status,'blocked');
 assert.ok(result.nativePreflight.shortages.includes('nativeTokens'));
 assert.notEqual(result.status,'sufficient');
 f.db.rpc=async()=>({data:null,error:'unavailable'});
 assert.equal((await readOrdinaryLifecycleCapacity(f)).nativePreflight.status,'unavailable');
});
