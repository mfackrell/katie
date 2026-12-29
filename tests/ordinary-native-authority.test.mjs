import test from 'node:test';
import assert from 'node:assert/strict';
import {readOrdinaryNativeAuthority,readOrdinaryLifecycleCapacity} from '../scripts/benchmark/ordinary-native-authority.mjs';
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


test('ordinary host forecasts eleven exhausted native calls without treating other capacity as a substitute',async()=>{
 const result=await readOrdinaryLifecycleCapacity(fixture());
 assert.equal(result.status,'insufficient');assert.ok(result.shortages.includes('nativeCalls'));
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

test('the forecast of a delegated package reads its own locked snapshot, and says so when that is unavailable',async()=>{
 const f=fixture();f.project.organization_version=1;f.approval.previous_developer_approval_id='prior';f.phase='implementation';
 f.db.rpc=async(name,args)=>{assert.equal(name,'developer_package_forecast_snapshot');assert.deepEqual(args,{p_task:f.task.id});return {data:f.snapshot,error:null};};
 assert.notEqual((await readOrdinaryLifecycleCapacity(f)).status,'sufficient');
 f.db.rpc=async()=>({data:null,error:'unavailable'});
 assert.ok((await readOrdinaryLifecycleCapacity(f)).uncertainties.includes('ordinary_authoritative_snapshot_unavailable'));
});
