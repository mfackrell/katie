import {readFileSync} from 'node:fs';
import ts from 'typescript';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {encodeDeveloperHandoff} from '../scripts/benchmark/developer-dispatch-contract.mjs';
import {loadRetainedOrdinaryRecoveryDiagnostics} from '../scripts/benchmark/native-wip-recovery.mjs';
const load=modules(),{digest}=load('@/lib/projects/contract');
const {authenticateNativePackageCleanBaseline:authenticate,parseNativeCapacityDenial:parseDenial,parseNativeRejectedCheckpointHistory:parseRejectedHistory}=load('@/lib/agents/native-package-capacity-checkpoint');
const clone=value=>JSON.parse(JSON.stringify(value));
function archive(value){
 const name=Buffer.from('native-metered-review.json.diagnostics.json'),body=Buffer.from(JSON.stringify(value));
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(name.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(name.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+body.length,16);
 return Buffer.concat([local,name,body,central,name,end]);
}
function fixture(){
 const taskId=randomUUID(),projectId=randomUUID(),accountId=randomUUID(),approvalId=randomUUID(),grantId=randomUUID(),missionId=randomUUID(),ownerId=randomUUID(),actorId=randomUUID(),chatId=randomUUID();
 const baselineSha='a'.repeat(40),releaseSha='b'.repeat(40),scopeHash='c'.repeat(64),runId='47229985534',jobId=144694212828;
 const contract={path:'/approved',scenarios:[{name:'approved',steps:[{action:'expectVisible',selector:'#approved'}]}]},contractHash=digest(contract);
 const binding={projectId,baseSha:baselineSha,baselineSha,allowedPaths:['app/approved/page.tsx'],cumulativePaths:['app/approved/'],scopeHash,contractHash,contract};
 const context={...binding},receipt={repository:'mfackrell/katie',issue_number:1238,run_id:Number(runId),outcome:'BLOCKED',pr_url:null};
 const task={id:taskId,kind:'development',status:'blocked',repository_full_name:'mfackrell/katie',external:{issueNumber:1238,receipt}};
 const approval={id:approvalId,task_id:taskId,project_id:projectId,account_id:accountId,owner_id:ownerId,actor_id:actorId,chat_id:chatId,trial_id:null,continuation_id:null,repository:'mfackrell/katie',model:'gpt-5.3-codex',protocol_digest:'original-protocol',consumed_at:'2026-12-03T23:45:09Z',revoked_at:null,developer_authority:{version:'ordinary-developer-v1',binding}};
 const grant={id:grantId,developer_approval_id:approvalId,mission_assignment_id:taskId,project_id:projectId,account_id:accountId,owner_actor_id:actorId,trial_id:null,repository:'mfackrell/katie',model:approval.model,protocol_digest:approval.protocol_digest,execution_epoch:1,created_at:'2026-12-03T23:45:09Z',stopped_at:null,revoked_at:null};
 const callCounts=[{input:7399,reserved:12519},{input:11957,reserved:17077},{input:13396,reserved:18516},{input:16078,reserved:21198}];
 const calls=callCounts.map((x,i)=>({id:randomUUID(),account_id:accountId,request_key:randomUUID(),model:approval.model,reserved_tokens:x.reserved,actual_tokens:x.input+837,state:'settled',provider_request_id:'resp-'+i,provider_usage:{input_tokens:x.input,output_tokens:837,total_tokens:x.input+837},created_at:`2026-12-03T23:45:${11+i*3}Z`}));
 const missionCalls=calls.map(c=>({id:c.request_key,job_id:taskId,lease:grantId,reserved_tokens:c.reserved_tokens,actual_tokens:c.actual_tokens}));
 calls.forEach((c,i)=>c.legacy_mission_call_id=missionCalls[i].id);const spent=calls.reduce((n,c)=>n+c.actual_tokens,0);
 const project={id:projectId,actor_id:actorId,chat_id:chatId,phase:'development',status:'blocked',active_mission_id:missionId,approved_hash:scopeHash,approval_hash:scopeHash};
 const snapshot={authorityKind:'ordinary-developer',ownerId,accountId,approvalId,binding:{taskId,projectId,scopeHash,baselineSha,contractHash},snapshot:{task:clone(task),approval,project,binding,assignment:{id:taskId,role:'development',mission_id:missionId},mission:{id:missionId,project_id:projectId,project_kind:'development',calls:4,routing_calls:0,actual_tokens:spent},account:{id:accountId,arm:'developer',trial_id:null,experiment_id:null,developer_task_id:taskId,developer_project_id:projectId,owner_actor_id:actorId,frozen_at:null,spent_tokens:spent},grants:[grant],calls}};
 const diagnostics={runId,taskId,completed:false,phases:[{phase:'implementation'}],snapshots:[{label:'final',head:baselineSha,status:[]}],capacityObservations:[],lifecycleEvidence:null};
 const run={id:Number(runId),run_attempt:1,status:'completed',conclusion:'failure',event:'issues',path:'.github/workflows/autonomous-development.yml',head_branch:'main',head_sha:releaseSha,repository:{full_name:'mfackrell/katie'},head_repository:{full_name:'mfackrell/katie'},created_at:'2026-12-03T23:43:51Z',updated_at:'2026-12-03T23:46:01Z'};
 const build={id:jobId,name:'build',run_id:Number(runId),run_attempt:1,status:'completed',conclusion:'failure',started_at:run.created_at,completed_at:run.updated_at};
 const artifact={id:12345,name:'native-execution-diagnostics',expired:false,size_in_bytes:5000,workflow_run:{id:Number(runId),head_sha:releaseSha}};
 const logs=[...callCounts.map((x,i)=>`2026-12-03T23:45:${11+i*3}.000Z NATIVE_GATEWAY_INPUT_COUNT ${JSON.stringify({inputTokens:x.input,opaqueHeadroom:0,outputCap:4096,protocolHeadroom:1024,reservationTokens:x.reserved,requestHash:String(i+1).repeat(64)})}`),`2026-12-03T23:45:47.147Z NATIVE_GATEWAY_INPUT_COUNT ${JSON.stringify({inputTokens:19413,opaqueHeadroom:0,outputCap:4096,protocolHeadroom:1024,reservationTokens:24533,requestHash:'5'.repeat(64)})}`,'2026-12-03T23:45:47.187Z NATIVE_GATEWAY_DENIAL_CODE GATEWAY_ADMISSION_DENIED'].join('\n');
 const handoffKey='fixture-only-key-'.repeat(4),issue={user:{login:'mfackrell'},body:`<!-- katie-managed-task:${taskId} -->\n\n`+encodeDeveloperHandoff({taskId,projectId,accountId,approvalId,authorityKind:'ordinary-developer',scopeHash,contractHash,baselineSha,releaseSha,expiresAt:Date.parse('2026-12-04T00:10:00Z')},handoffKey,Date.parse(run.created_at))};
 const state={run,build,jobListing:{total_count:1,jobs:[build]},requests:[],artifact,diagnostics,issue,logs,refs:[],commit:{sha:baselineSha,tree:{sha:'d'.repeat(40)}}};
 const input={intent:'ordinary-package-capacity-correction',task,context,snapshot,handoffKey,missionCalls,dispatchEvents:[{event:'developer_native_dispatch_claimed',project_id:projectId,data:{approvalId,taskId,releaseSha},created_at:'2026-12-03T23:43:30Z'}],listWipRefs:async()=>clone(state.refs),readIssue:async()=>state.issue,readCommit:async()=>state.commit,
  github:async(path,binary)=>{state.requests.push(path);if(path===`/repos/mfackrell/katie/actions/runs/${runId}/jobs?filter=all&per_page=100`)return state.jobListing;if(path.endsWith('/jobs?per_page=100'))throw Object.assign(Error('Attempt jobs endpoint failed'),{status:502});if(path.endsWith('/logs'))return Buffer.from(state.logs);if(path.endsWith('/artifacts?per_page=100'))return {total_count:1,artifacts:[state.artifact]};if(binary)return archive(state.diagnostics);return state.run;}};
 return {input,state,calls,grant,approval};
}

test('authenticated clean baseline binds real failed-run count, source grant and settled usage without inventing WIP',async()=>{
 const f=fixture(),before=clone(f.input.snapshot),result=await authenticate(f.input),p=result.checkpoint;
 assert.equal(result.kind,'authenticated-clean-baseline');assert.equal(result.record,null);assert.equal('checkpointSha' in p,false);assert.equal('ref' in p,false);
 assert.equal(p.admission.reservationTokens,24533);assert.equal(p.admission.inputTokens,19413);assert.equal(p.admission.outputTokens,4096);assert.equal(p.admission.protocolTokens,1024);assert.equal(p.admission.opaqueTokens,0);
 assert.equal(p.settledTokens,52178);assert.equal(p.settledCallIds.length,4);assert.equal(p.grantId,f.grant.id);assert.equal(p.receiptHash,digest(f.input.task.external.receipt));
 assert.deepEqual(f.input.snapshot,before);
});

test('proof stays stable after legitimate same-account successor and old-grant stop',async()=>{
 const f=fixture(),before=await authenticate(f.input);f.input.priorApproval=clone(f.approval);
 const successor={...clone(f.approval),id:randomUUID(),previous_developer_approval_id:f.approval.id,consumed_at:null};
 f.input.snapshot.snapshot.approval=successor;f.input.snapshot.approvalId=successor.id;f.grant.stopped_at='2026-12-03T23:47:00Z';
 f.input.task.status='dispatching';f.input.snapshot.snapshot.project.status='running';
 const after=await authenticate(f.input);assert.deepEqual(clone(after.checkpoint),clone(before.checkpoint));
});

test('authoritative responsible-manager snapshot preserves source proof and rejects unrelated active missions',async()=>{
 const f=fixture(),before=await authenticate(f.input),saved=f.input.snapshot.snapshot;
 saved.capacityManager={assignmentId:randomUUID(),missionId:randomUUID(),sourceMissionId:saved.mission.id,principalId:randomUUID()};saved.project.active_mission_id=saved.capacityManager.missionId;
 const during=await authenticate(f.input);assert.deepEqual(clone(during.checkpoint),clone(before.checkpoint));
 saved.capacityManager.sourceMissionId=randomUUID();await assert.rejects(authenticate(f.input),/binding differs/);
});

test('successor issue header needs its exact claim and unchanged authenticated predecessor proof',async()=>{
 const f=fixture(),prior=await authenticate(f.input),source=clone(f.approval),nextId=randomUUID(),nextRelease='f'.repeat(40);
 const capacitySourceStateHash='9'.repeat(64);
 const current={...clone(source),id:nextId,previous_developer_approval_id:source.id,consumed_at:null,developer_authority:{...source.developer_authority,checkpoint:{...clone(prior.checkpoint),capacitySourceStateHash},packageResourceAmendment:{version:'ordinary-package-native-capacity-v1',capacitySourceStateHash}}};
 f.input.priorApproval=source;f.input.snapshot.snapshot.approval=current;f.input.snapshot.approvalId=nextId;
 const p=prior.checkpoint;f.input.task.external.developerReleaseSha=nextRelease;f.state.issue.body=`<!-- katie-managed-task:${p.taskId} -->\n\n`+encodeDeveloperHandoff({taskId:p.taskId,projectId:p.projectId,accountId:p.accountId,approvalId:nextId,authorityKind:'ordinary-developer',scopeHash:p.scopeHash,contractHash:p.contractHash,baselineSha:p.baselineSha,releaseSha:nextRelease,expiresAt:Date.parse('2026-12-04T00:20:00Z')},f.input.handoffKey,Date.parse('2026-12-03T23:48:00Z'));
 await assert.rejects(authenticate(f.input),/current dispatch claim/);
 f.input.dispatchEvents.push({event:'developer_native_dispatch_claimed',project_id:p.projectId,data:{approvalId:nextId,taskId:p.taskId,releaseSha:nextRelease},created_at:'2026-12-03T23:48:00Z'});
 assert.deepEqual(clone((await authenticate(f.input)).checkpoint),clone(prior.checkpoint));
 current.developer_authority.checkpoint.admission.reservationTokens--;await assert.rejects(authenticate(f.input),/successor source proof differs/);
});

test('existing WIP, changed baseline, later work and ambiguous/untrusted failed artifacts fail closed',async()=>{
 for(const change of [
  f=>{f.state.refs=[{ref:'refs/tags/katie-wip/existing'}];},
  f=>{f.input.context.baseSha='e'.repeat(40);},
  f=>{f.state.diagnostics.snapshots[0].status=[' M app/approved/page.tsx'];},
  f=>{f.state.diagnostics.wipFailure='checkpoint failed';},
  f=>{f.state.diagnostics.phases.push({phase:'review'});},
  f=>{f.state.artifact.expired=true;},
  f=>{f.state.run.head_repository.full_name='attacker/katie';},
  f=>{f.state.commit.sha='e'.repeat(40);},
 ]){const f=fixture();change(f);await assert.rejects(authenticate(f.input),/DENIED/);}
 const f=fixture();let n=0;f.input.listWipRefs=async()=>++n===1?[]:[{ref:'new-wip'}];await assert.rejects(authenticate(f.input),/WIP appeared/);
});

test('wrong authority, lease, payment, issue signature and dispatch-run identity cannot produce proof',async()=>{
 for(const change of [
  f=>{f.approval.consumed_at=null;},f=>{f.approval.account_id=randomUUID();},f=>{f.grant.developer_approval_id=randomUUID();},
  f=>{f.grant.execution_epoch=0;},f=>{f.input.missionCalls[0].lease=randomUUID();},f=>{f.calls[0].state='unresolved';},
  f=>{f.calls[0].provider_usage.output_tokens++;},f=>{f.input.snapshot.snapshot.account.spent_tokens--;},
  f=>{f.state.issue.user.login='attacker';},f=>{f.state.issue.body=f.state.issue.body.replace('katie-native-developer:','katie-native-benchmark:');},
  f=>{f.state.issue.body=f.state.issue.body.replace('katie-managed-task:','untrusted-task:');},
  f=>{f.input.dispatchEvents[0].data.releaseSha='e'.repeat(40);},f=>{f.grant.created_at='2026-12-03T23:42:00Z';},
 ]){const f=fixture();change(f);await assert.rejects(authenticate(f.input));}
});

test('capacity diagnosis requires every actual count and one final authenticated admission denial',async()=>{
 const f=fixture();assert.equal(parseDenial(f.state.logs,f.calls).reservationTokens,24533);
 for(const log of [f.state.logs.replace('24533','24532'),f.state.logs.replace('GATEWAY_ADMISSION_DENIED','GATEWAY_REQUEST_DENIED'),f.state.logs.split('\n').slice(1).join('\n'),f.state.logs+'\n2026-12-03T23:45:48.000Z NATIVE_GATEWAY_DENIAL_CODE GATEWAY_ADMISSION_DENIED'])assert.throws(()=>parseDenial(log,f.calls),/DENIED/);
 const changed=clone(f.calls);changed[0].reserved_tokens--;assert.throws(()=>parseDenial(f.state.logs,changed),/settled source calls/);
 f.state.build.run_id++;await assert.rejects(authenticate(f.input),/failed-run job attempt/);
});

test('rejected retained checkpoint logs bind exactly the settled requests without inventing an admission denial',()=>{
 const f=fixture(),observed=[{input:7399,reserved:12519,actual:7481},{input:9898,reserved:15018,actual:10006},
  {input:11281,reserved:16401,actual:11390},{input:13153,reserved:18273,actual:16573}];
 const calls=clone(f.calls);
 observed.forEach((o,i)=>Object.assign(calls[i],{reserved_tokens:o.reserved,actual_tokens:o.actual}));
 const counts=observed.map((o,i)=>`2026-12-07T15:41:${35+i*3}.000Z NATIVE_GATEWAY_INPUT_COUNT ${JSON.stringify({
  inputTokens:o.input,opaqueHeadroom:0,outputCap:4096,protocolHeadroom:1024,reservationTokens:o.reserved,requestHash:String(i+1).repeat(64)})}`);
 const terminal='2026-12-07T15:42:22.0976595Z NATIVE_GATEWAY_DENIAL_CODE NATIVE_WIP_CHECKPOINT_DENIED';
 const logs=[...counts,terminal].join('\n'),before=clone(calls);
 const proof=parseRejectedHistory(logs,[...calls].reverse());
 assert.equal(proof.code,'NATIVE_WIP_CHECKPOINT_DENIED');
 assert.equal(proof.maxObservedReservation,18273);
 assert.equal(proof.requests.reduce((n,r)=>n+r.reservationTokens,0),62211);
 assert.equal(proof.requests.reduce((n,r)=>n+r.actualTokens,0),45450);
 assert.deepEqual(Array.from(proof.requests,r=>r.callId),calls.map(c=>c.id));
 assert.match(proof.logDigest,/^[a-f0-9]{64}$/);
 assert.equal('admission' in proof,false);
 assert.deepEqual(calls,before);
 assert.throws(()=>parseDenial(logs,calls),/DENIED/);
 assert.throws(()=>parseDenial(logs,calls,true),/DENIED/);
 for(const log of [
  counts.join('\n'),[...counts.slice(1),terminal].join('\n'),
  [...counts,counts[3],terminal].join('\n'),logs+'\n'+terminal,
  logs.replace('NATIVE_WIP_CHECKPOINT_DENIED','GATEWAY_ADMISSION_DENIED'),
  logs.replace('12519','12518'),logs.replace('2'.repeat(64),'1'.repeat(64)),
 ])assert.throws(()=>parseRejectedHistory(log,calls),/DENIED/);
 for(const change of [
  x=>{x[1].id=x[0].id;},x=>{x[0].state='unresolved';},x=>{x[0].reserved_tokens--;},
  x=>{x[0].actual_tokens=0;},x=>{x[0].actual_tokens=x[0].reserved_tokens+1;},
 ]){const bad=clone(calls);change(bad);assert.throws(()=>parseRejectedHistory(logs,bad),/DENIED/);}
});

test('complete all-attempt inventory selects only the authenticated attempt without unstable attempt endpoints',async()=>{
 for(const attempt of [1,2]){
  const f=fixture();f.state.run.run_attempt=attempt;f.state.build.run_attempt=attempt;
  f.state.jobListing.jobs.push({...f.state.build,id:f.state.build.id+1,name:'review',conclusion:'skipped'});f.state.jobListing.total_count=2;
  const before=await authenticate(f.input);f.state.requests=[];
  if(attempt===2){f.state.jobListing.jobs.unshift({...f.state.build,id:f.state.build.id+10,run_attempt:1});f.state.jobListing.total_count++;}
  const result=await authenticate(f.input);
  assert.equal(result.checkpoint.runAttempt,attempt);assert.equal(result.checkpoint.admission.jobId,f.state.build.id);
  assert.deepEqual(clone(result.checkpoint),clone(before.checkpoint),'Older attempt evidence cannot change the authenticated checkpoint');
  assert.deepEqual(f.state.requests.filter(path=>path.includes('/jobs?')),['/repos/mfackrell/katie/actions/runs/47229985534/jobs?filter=all&per_page=100']);
  assert.deepEqual(f.state.requests.filter(path=>path.endsWith('/logs')),[`/repos/mfackrell/katie/actions/jobs/${f.state.build.id}/logs`]);
 }
});

test('all-attempt inventory rejects future, missing, malformed, duplicate or incomplete jobs and propagates transport failure',async()=>{
 for(const change of [
  f=>{f.state.build.run_attempt=2;},f=>{delete f.state.build.run_attempt;},
  f=>{f.state.build.run_attempt=0;},f=>{f.state.build.run_attempt=1.5;},f=>{f.state.build.run_attempt='1';},
  f=>{f.state.run.run_attempt=2;},
  f=>{f.state.jobListing.jobs=[];f.state.jobListing.total_count=0;},
  f=>{f.state.jobListing.jobs.push({...f.state.build,id:f.state.build.id+1,name:'review',run_id:1});f.state.jobListing.total_count=2;},
  f=>{f.state.jobListing.jobs.push({...f.state.build,id:f.state.build.id+1,name:'review',run_attempt:2});f.state.jobListing.total_count=2;},
  f=>{f.state.jobListing.jobs.push({...f.state.build,name:'review'});f.state.jobListing.total_count=2;},
  f=>{f.state.run.run_attempt=2;f.state.build.run_attempt=2;f.state.jobListing.jobs.push({...f.state.build,run_attempt:1});f.state.jobListing.total_count=2;},
  f=>{f.state.build.id=0;},
  f=>{f.state.jobListing.total_count=2;},
  f=>{f.state.jobListing.jobs=Array.from({length:101},(_,i)=>({...f.state.build,id:f.state.build.id+i,name:i?'review':'build'}));f.state.jobListing.total_count=101;},
 ]){const f=fixture();change(f);await assert.rejects(authenticate(f.input),/failed-run job attempt|complete failed-run jobs|authenticated failed-run attempt missing/);}
 const f=fixture(),read=f.input.github,unavailable=Object.assign(Error('All-attempt jobs unavailable'),{status:502}),requests=[];
 f.input.github=async(path,binary)=>{requests.push(path);if(path.endsWith('/jobs?filter=all&per_page=100'))throw unavailable;return read(path,binary);};
 await assert.rejects(authenticate(f.input),error=>error===unavailable);
 assert.deepEqual(requests.filter(path=>path.includes('/jobs?')),['/repos/mfackrell/katie/actions/runs/47229985534/jobs?filter=all&per_page=100'],'Transport errors cannot trigger endpoint fallback or another attempt');
});

test('initial eligibility inspection preserves authenticated WIP and complete noncapacity failure handling',async()=>{
 const wip=fixture(),taskId=wip.input.task.id;
 wip.state.refs=[{ref:`refs/tags/katie-wip/${taskId}/47229985534-1/1`,object:{sha:'e'.repeat(40)}}];
 wip.state.diagnostics.wipCheckpoint={version:2,kind:'native-unverified-wip',verification:'unverified',phase:'implementation',taskId,projectId:wip.input.context.projectId,authorityKind:'ordinary-developer',trialId:null,runId:'47229985534',runAttempt:'1',checkpointSha:'e'.repeat(40),completedCheckpointSha:wip.input.context.baselineSha,sourceTreeSha:'d'.repeat(40)};
 assert.equal(await authenticate(wip.input,true),null);
 await assert.rejects(authenticate(wip.input),/existing WIP/,'Strict continuation does not inherit eligibility fallback');
 for(const change of [
  f=>{f.state.logs=f.state.logs.split('\n').slice(0,4).join('\n');},
  f=>{f.state.logs=f.state.logs.replace('GATEWAY_ADMISSION_DENIED','GATEWAY_PROVIDER_CONTEXT_DENIED');},
 ]){const f=fixture();change(f);assert.equal(await authenticate(f.input,true),null);await assert.rejects(authenticate(f.input),/terminal native capacity denial/);}
});

test('eligibility inspection still propagates authentication, unknown, malformed and transport failures',async()=>{
 for(const change of [
  f=>{f.state.artifact.expired=true;},f=>{f.state.run.head_repository.full_name='attacker/katie';},
  f=>{f.state.issue.user.login='attacker';},f=>{f.state.logs=f.state.logs.replace('GATEWAY_ADMISSION_DENIED','GATEWAY_NEW_UNKNOWN_ERROR');},
  f=>{f.state.logs=f.state.logs.replace('24533','24532');},f=>{f.state.logs=f.state.logs.split('\n').slice(1,4).join('\n');},
  f=>{f.state.logs=f.state.logs.split('\n').slice(0,4).join('\n')+'\n2026-12-03T23:45:47.187Z NATIVE_GATEWAY_DENIAL_CODE ';},
  f=>{f.state.logs=f.state.logs.replace('2026-12-03T23:45:47.187Z','invalid-timestamp');},
  f=>{f.input.github=async()=>{throw Error('transport unavailable');};},
 ]){const f=fixture();change(f);await assert.rejects(authenticate(f.input,true));}
 const wip=fixture();wip.state.diagnostics.wipCheckpoint={runId:'wrong',runAttempt:'1'};
 await assert.rejects(authenticate(wip.input,true),/checkpoint run attempt mismatch/);
 const malformed=fixture();malformed.state.diagnostics.wipCheckpoint={runId:'47229985534',runAttempt:'1',completedCheckpointSha:malformed.input.context.baselineSha};
 await assert.rejects(authenticate(malformed.input,true),/WIP diagnostic identity differs/);
});

test('the manager of a covered project decides without a checkpoint when the latest granted run is recorded to have left none',async()=>{
 const saved=['KATIE_NATIVE_HANDOFF_HMAC_KEY','GITHUB_TOKEN'].map(name=>[name,process.env[name]]);
 // The runner of the latest run was lost, so its workflow run lists no diagnostics that can be read.
 const look=async(runs,{covered=true,strict=false,lost=true}={})=>{
  const f=fixture(),i=f.input,table={mission_calls:i.missionCalls,project_events:i.dispatchEvents};f.state.artifact.expired=lost;
  Object.assign(process.env,{KATIE_NATIVE_HANDOFF_HMAC_KEY:i.handoffKey,GITHUB_TOKEN:'fixture-only'});
  const db={rpc:async(name,args)=>{
   if(name==='developer_run_position'){assert.deepEqual(clone(args),{p_task:i.task.id});return runs==='absent'?{data:null,error:{code:'PGRST202',message:'Could not find the function'}}:{data:runs,error:null};}
   if(name==='project_usage_metered'){assert.deepEqual(clone(args),{p_project:i.context.projectId});return covered===null?{data:null,error:{message:'unavailable'}}:{data:covered,error:null};}
   assert.equal(name,'benchmark_lifecycle_snapshot');return {data:i.snapshot,error:null};
  },from(name){const q={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,returns:async()=>({data:table[name],error:null}),then:(...then)=>q.returns().then(...then)};return q;}};
  class GitHub{
   request=async command=>({data:await i.github(command.slice(4),command.endsWith('/zip')||command.endsWith('/logs'))});
   git={listMatchingRefs:async()=>({data:await i.listWipRefs()}),getCommit:async({commit_sha})=>({data:await i.readCommit(commit_sha)})};
   issues={get:async n=>({data:await i.readIssue(n.issue_number)})};
  }
  const service=modules({'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
   '@/lib/agents/store':{readTask:async()=>i.task},'@/lib/projects/store':{getDevelopmentProjectContext:async()=>i.context}})('@/lib/agents/development');
  const result=await (strict?service.authenticatedNativePackageCapacityCheckpoint(i.task.id):service.authenticatedNativePackageCapacityCheckpoint(i.task.id,undefined,true)).catch(error=>error.message);
  return {result:typeof result==='string'?result:result&&result.kind,requests:f.state.requests.length};
 };
 const gone={runId:'47229985534',recorded:true,withoutRecord:true},unread=/missing, expired or ambiguous trusted diagnostics/;
 try{
  assert.deepEqual(await look({latest:gone,withoutRecord:[gone]}),{result:null,requests:0});
  // A run nothing is recorded about yet, the strict reader of an approved correction, every project that is not covered, a
  // cover that cannot be read and a database from before that knowledge keep their earlier answer.
  for(const [runs,options] of [[{latest:{...gone,recorded:false,withoutRecord:false},withoutRecord:[]}],[{latest:gone,withoutRecord:[gone]},{strict:true}],[{latest:gone,withoutRecord:[gone]},{covered:false}],[{latest:gone,withoutRecord:[gone]},{covered:null}],['absent']])
   assert.match((await look(runs,options)).result,unread);
  // So does a run that left its diagnostics, whatever an earlier run of the task left.
  assert.equal((await look({latest:{...gone,withoutRecord:false},withoutRecord:[{...gone,runId:'1'}]},{lost:false})).result,'authenticated-clean-baseline');
 }finally{for(const [name,value] of saved)if(value===undefined)delete process.env[name];else process.env[name]=value;}
});

test('a coding task with more calls than one answer of the database holds is read whole',async()=>{
 const saved=['KATIE_NATIVE_HANDOFF_HMAC_KEY','GITHUB_TOKEN'].map(name=>[name,process.env[name]]),MOST=1000;
 const f=fixture(),i=f.input,position=i.snapshot.snapshot,table={mission_calls:i.missionCalls,project_events:i.dispatchEvents};
 // Earlier runs of the task made most of its calls.
 const earlier={...clone(f.grant),id:randomUUID(),developer_approval_id:randomUUID()};position.grants.push(earlier);
 for(let n=0;n<2*MOST+300;n++){
  const key=randomUUID();
  f.calls.push({...clone(f.calls[0]),id:randomUUID(),request_key:key,legacy_mission_call_id:key,provider_request_id:'resp-earlier-'+n});
  i.missionCalls.push({...clone(i.missionCalls[0]),id:key,lease:earlier.id});
 }
 position.mission.calls=i.missionCalls.length;
 position.mission.actual_tokens=position.account.spent_tokens=f.calls.reduce((sum,call)=>sum+call.actual_tokens,0);
 // However many rows are asked for, an answer holds at most MOST of them and does not say that there are more.
 const db={rpc:async name=>({data:name==='benchmark_lifecycle_snapshot'?i.snapshot:name==='project_usage_metered'?true:null,error:null}),from(name){
  let first=0,count=MOST;
  const q={select:()=>q,eq:()=>q,order:()=>q,limit:n=>{count=n;return q;},range:(from,to)=>{first=from;count=to-from+1;return q;},
   returns:async()=>({data:clone([...table[name]].sort((a,b)=>String(a.id).localeCompare(String(b.id))).slice(first,first+Math.min(count,MOST))),error:null}),
   then:(...then)=>q.returns().then(...then)};return q;}};
 class GitHub{
  request=async command=>({data:await i.github(command.slice(4),command.endsWith('/zip')||command.endsWith('/logs'))});
  git={listMatchingRefs:async()=>({data:await i.listWipRefs()}),getCommit:async({commit_sha})=>({data:await i.readCommit(commit_sha)})};
  issues={get:async n=>({data:await i.readIssue(n.issue_number)})};
 }
 try{
  Object.assign(process.env,{KATIE_NATIVE_HANDOFF_HMAC_KEY:i.handoffKey,GITHUB_TOKEN:'fixture-only'});
  const {authenticatedNativePackageCapacityCheckpoint:read}=modules({'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
   '@/lib/agents/store':{readTask:async()=>i.task},'@/lib/projects/store':{getDevelopmentProjectContext:async()=>i.context}})('@/lib/agents/development');
  const {checkpoint}=await read(i.task.id,undefined,true);
  assert.deepEqual([checkpoint.kind,checkpoint.settledTokens,checkpoint.settledCallIds.length],['authenticated-clean-baseline',position.account.spent_tokens,4]);
  // One call that is missing in the task's own record is still a refusal.
  i.missionCalls.pop();
  await assert.rejects(read(i.task.id,undefined,true),/complete paid call history required/);
 }finally{for(const [name,value] of saved)if(value===undefined)delete process.env[name];else process.env[name]=value;}
});

test('dispatcher authenticates the current WIP rather than inherited clean-baseline recovery history',async()=>{
 const source=readFileSync('lib/agents/development.ts','utf8');
 const start=source.indexOf("}else if(a.developer_authority.packageResourceAmendment?.version==='ordinary-package-native-capacity-v1'");
 const end=source.indexOf('  }catch(error){await refuse(refusal,error);continue;} // Ineligible or unavailable evidence',start);
 assert.ok(start>=0&&end>start,'actual dispatch checkpoint selection must be present');
 const block=('if(false){}'+source.slice(start+1,end).trimEnd()).replace(/\n\s*}\s*$/,'');
 // Exercise the actual dispatch branches with the existing authenticators at
 // their boundary; no network, production state, or paid execution.
 const compiled=ts.transpileModule('async function check(a,task){for(const candidate of [a]){'+block+'\nreturn true;}return false;}',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const events=[];
 const marker={version:'ordinary-package-native-capacity-v1',capacitySourceStateHash:'f'.repeat(64)};
 const wip={kind:'native-unverified-wip',checkpointSha:'a'.repeat(40),verification:'unverified'};
 const clean={kind:'authenticated-clean-baseline',baselineSha:'b'.repeat(40)};
 let authenticatedWip=wip,authenticatedClean=clean;
 const refusals=[];
 const check=new Function('authenticatedNativePackageCapacityCheckpoint','authenticatedLifecycleCheckpoint','digest','verifierRecovery','finalSuccessor','capacityRenewal','replacement','refuse',compiled+'\nreturn check;')(
  async()=>{events.push('clean');return {checkpoint:authenticatedClean}},
  async()=>{events.push('wip');return {checkpoint:authenticatedWip}},
  digest,false,false,false,false,async reason=>{refusals.push(reason);});
 const approval=checkpoint=>({id:'successor',developer_authority:{packageResourceAmendment:marker,checkpoint}});
 assert.equal(await check(approval(wip),{id:'saved-task'}),true);
 assert.deepEqual(events.splice(0),['wip']);
 assert.equal(await check(approval({...clean,capacitySourceStateHash:marker.capacitySourceStateHash}),{id:'saved-task'}),true);
 assert.deepEqual(events.splice(0),['clean']);
 authenticatedWip={...wip,checkpointSha:'c'.repeat(40)};
 assert.equal(await check(approval(wip),{id:'saved-task'}),false,'Changed WIP must not dispatch');
 assert.deepEqual(events.splice(0),['wip']);
 assert.equal(await check(approval({...clean,capacitySourceStateHash:'9'.repeat(64)}),{id:'saved-task'}),false,'Mismatched clean-baseline provenance must not dispatch');
 assert.deepEqual(events.splice(0),['clean']);
 assert.deepEqual(refusals,['checkpoint_changed','checkpoint_changed'],'each denial is recorded with a typed reason');
});


const {authenticateRetainedNativeCapacity:authenticateRetained}=load('@/lib/agents/native-package-capacity-checkpoint');
function retainedFixture(){
 const f=fixture(),{input,state,approval,grant,calls}=f,saved=input.snapshot.snapshot;
 const oldRunId='47247852476',oldApprovalId=randomUUID(),priorApprovalId=randomUUID(),oldGrantId=randomUUID(),oldRelease='6'.repeat(40),checkpointSha='7'.repeat(40),treeSha='8'.repeat(40);
 const oldStart='2026-12-03T22:00:00Z',oldFinish='2026-12-03T22:01:00Z';
 const record={version:2,kind:'native-unverified-wip',verification:'unverified',phase:'implementation',
  authorityKind:'ordinary-developer',trialId:null,taskId:input.task.id,projectId:input.context.projectId,runId:oldRunId,runAttempt:'1',
  approvalId:oldApprovalId,grantId:oldGrantId,executionEpoch:1,baseSha:input.context.baseSha,
  originalBaselineSha:input.context.baselineSha,completedCheckpointSha:input.context.baseSha,
  checkpointSha,sourceTreeSha:treeSha,ref:'refs/tags/katie-wip/'+input.task.id+'/'+oldRunId+'-1/1',
  approvedScopeHash:input.context.scopeHash,approvedScope:{hash:input.context.scopeHash,allowedPaths:input.context.allowedPaths,contractHash:input.context.contractHash},
  lastCompleted:{checkpointSha:input.context.baseSha}};
 const oldApproval={...clone(approval),id:oldApprovalId,consumed_at:oldStart};
 const prior={...clone(approval),id:priorApprovalId,consumed_at:null,previous_developer_approval_id:oldApprovalId,
  developer_authority:{...clone(approval.developer_authority),checkpoint:{...clone(record),scopeHash:input.context.scopeHash,releaseSha:oldRelease}}};
 approval.previous_developer_approval_id=priorApprovalId;
 approval.developer_authority.checkpoint=clone(prior.developer_authority.checkpoint);
 grant.execution_epoch=2;
 const oldGrant={...clone(grant),id:oldGrantId,developer_approval_id:oldApprovalId,execution_epoch:1,created_at:oldStart};
 saved.grants.unshift(oldGrant);
 const oldCall={...clone(calls[0]),id:randomUUID(),request_key:randomUUID(),provider_request_id:'resp-historical',created_at:oldStart};
 oldCall.legacy_mission_call_id=oldCall.request_key;
 calls.unshift(oldCall);
 input.missionCalls.unshift({id:oldCall.request_key,job_id:input.task.id,lease:oldGrantId,reserved_tokens:oldCall.reserved_tokens,actual_tokens:oldCall.actual_tokens});
 saved.mission.calls++;saved.mission.actual_tokens+=oldCall.actual_tokens;saved.account.spent_tokens+=oldCall.actual_tokens;
 state.refs=[{ref:record.ref,object:{sha:checkpointSha}}];
 const oldRun={...clone(state.run),id:Number(oldRunId),head_sha:oldRelease,created_at:oldStart,updated_at:oldFinish};
 const oldDiagnostics={taskId:input.task.id,runId:oldRunId,completed:false,wipCheckpoint:clone(record),snapshots:[{label:'final',head:record.completedCheckpointSha}]};
 const oldArtifact={...clone(state.artifact),id:98765,workflow_run:{id:Number(oldRunId),head_sha:oldRelease}};
 const github=input.github;
 input.github=async(path,binary)=>{
  if(path.endsWith('/actions/runs/'+oldRunId))return oldRun;
  if(path.endsWith('/actions/runs/'+oldRunId+'/artifacts?per_page=100'))return {total_count:1,artifacts:[oldArtifact]};
  if(path.endsWith('/actions/artifacts/98765/zip'))return archive(oldDiagnostics);
  return github(path,binary);
 };
 const readCommit=input.readCommit;
 const {checkpointSha:ignoredSha,ref:ignoredRef,...metadata}=record;
 const oldCommit={sha:checkpointSha,tree:{sha:treeSha},parents:[{sha:record.completedCheckpointSha}],message:JSON.stringify(metadata)};
 input.readCommit=async sha=>sha===checkpointSha?oldCommit:readCommit(sha);
 input.intent='ordinary-retained-wip-capacity-correction';
 input.historicalApprovals=[oldApproval,prior,approval];
 return {...f,record,oldDiagnostics,prior,oldGrant,oldApproval,oldCommit};
}
test('retained capacity proof binds earlier immutable WIP and later unchanged-source failure without granting or overwriting authority',async()=>{
 const f=retainedFixture(),before=clone(f.input.snapshot);
 const proof=await authenticateRetained(f.input);
 assert.equal(proof.kind,'authenticated-retained-wip-capacity');
 assert.equal(proof.retainedWip.checkpointSha,f.record.checkpointSha);
 assert.equal(proof.latestFailure.runId,String(f.state.run.id));
 assert.equal(proof.latestFailure.admission.reservationTokens,24533);
 assert.equal(proof.latestFailure.settledCallIds.length,4);
 assert.equal(proof.latestFailure.settledTokens,f.input.snapshot.snapshot.account.spent_tokens);
 assert.deepEqual(f.input.snapshot,before);
 await assert.rejects(authenticate({...f.input,intent:'ordinary-package-capacity-correction'}),/existing WIP/);
});
test('retained capacity proof rejects changed, missing, ambiguous or fabricated historical source and latest paid evidence',async()=>{
 for(const change of [
  f=>{f.state.refs=[];},
  f=>{f.state.refs.push(clone(f.state.refs[0]));},
  f=>{f.state.refs[0].object.sha='9'.repeat(40);},
  f=>{f.prior.developer_authority.checkpoint.checkpointSha='9'.repeat(40);},
  f=>{f.prior.consumed_at='2026-12-03T23:00:00Z';},
  f=>{f.oldGrant.execution_epoch=99;},
  f=>{f.oldGrant.created_at='2026-12-03T21:59:59Z';},
  f=>{f.oldApproval.consumed_at='2026-12-03T22:01:01Z';},
  f=>{f.oldCommit.parents[0].sha='9'.repeat(40);},
  f=>{f.oldCommit.parents.push({sha:'9'.repeat(40)});},
  f=>{f.oldCommit.message='{}';},
  f=>{f.oldCommit.message='not checkpoint metadata';},
  f=>{f.oldDiagnostics.wipCheckpoint.sourceTreeSha='9'.repeat(40);},
  f=>{f.oldDiagnostics.wipCheckpoint.releaseSha='9'.repeat(40);},
  f=>{f.oldDiagnostics.snapshots[0].head='9'.repeat(40);},
  f=>{f.input.historicalApprovals.pop();f.input.historicalApprovals.shift();},
  f=>{f.state.diagnostics.snapshots[0].status=[' M app/approved/page.tsx'];},
  f=>{f.input.missionCalls[0].actual_tokens--;},
  f=>{f.input.dispatchEvents[0].data.releaseSha='9'.repeat(40);},
 ]){const f=retainedFixture();change(f);await assert.rejects(authenticateRetained(f.input),/DENIED/);}
 const f=retainedFixture();let reads=0;const list=f.input.listWipRefs;
 f.input.listWipRefs=async()=>++reads===3?[]:list();
 await assert.rejects(authenticateRetained(f.input),/retained WIP inventory changed/);
});


// Synthetic consent/claim fixture; no actual owner approval or paid call.
async function retainedSuccessorFixture(){
 const f=retainedFixture(),{input,state,approval}=f;
 const saved=input.snapshot.snapshot,deadline=new Date(Date.now()+3600000).toISOString();
 approval.deadline=deadline;
 const verified=await authenticateRetained(input);
 const evidence={kind:verified.kind,version:verified.version,retainedWip:verified.retainedWip,
  retainedDiagnosticsDigest:verified.retainedDiagnosticsDigest,latestFailure:verified.latestFailure,capacitySourceStateHash:'9'.repeat(64)};
 const release='f'.repeat(40),id=randomUUID(),offerId='a'.repeat(64),snapshotHash='b'.repeat(64);
 const fresh={...clone(approval),id,consumed_at:null,previous_developer_approval_id:approval.id,developer_proposal_id:offerId,
  developer_authority:{...clone(approval.developer_authority),releaseSha:release,snapshotHash,retainedCapacityEvidence:evidence,
   retainedCapacityAmendment:{version:'authenticated-retained-wip-capacity-v1',proposalId:offerId,capacitySourceStateHash:evidence.capacitySourceStateHash}}};
 const offer={id:offerId,owner_id:fresh.owner_id,task_id:fresh.task_id,project_id:fresh.project_id,snapshot_hash:snapshotHash,checkpoint:clone(evidence)};
 const decision={proposal_id:offerId,owner_id:fresh.owner_id,decision:'approved',developer_approval_id:id};
 input.historicalApprovals.push(fresh);
 Object.assign(saved.project,{status:'running'});saved.mission.status='running';saved.assignment.status='waiting_external';
 input.task.status='dispatching';
 Object.assign(input.task.external,{developerApprovalId:id,lifecycleProposalId:offerId});
 saved.task=clone(input.task);saved.approval=fresh;input.snapshot.approvalId=id;
 const proof={authorityKind:'ordinary-developer',approvalId:id,releaseSha:release,taskId:fresh.task_id,projectId:fresh.project_id,accountId:fresh.account_id,scopeHash:input.context.scopeHash};
 const readOne=async(table,column,value)=>{
  const data=table==='benchmark_native_spending_approvals'?input.historicalApprovals:
    table==='benchmark_lifecycle_proposals'?[offer]:table==='benchmark_lifecycle_decisions'?[decision]:
    table==='mission_calls'?input.missionCalls:[];
  const row=data.find(x=>x[column]===value);assert.ok(row,table+' '+column);return clone(row);
 };
 const hostInput={task:input.task,repository:'mfackrell/katie',github:input.github,approval:fresh,project:saved.project,
  context:input.context,refs:state.refs.map(r=>({ref:r.ref,checkpointSha:r.object.sha})),proof,snapshot:input.snapshot,readOne};
 return {...f,evidence,fresh,offer,decision,release,hostInput};
}
const {authenticateRetainedCapacityDispatch:authenticateSuccessor}=load('@/lib/agents/native-package-capacity-checkpoint');
test('real successor dispatcher reauthenticates both immutable artifacts before claim and denies changed owner consent',async()=>{
 const f=await retainedSuccessorFixture();
 const before=clone(f.input.snapshot);
 assert.deepEqual(clone(await authenticateSuccessor(f.input,f.offer,f.decision,f.release)),clone(f.evidence));
 assert.deepEqual(clone(f.input.snapshot),before);
 f.decision.decision='rejected';
 await assert.rejects(authenticateSuccessor(f.input,f.offer,f.decision,f.release),/exact unclaimed retained owner successor/);
 f.decision.decision='approved';f.state.diagnostics.snapshots[0].status=[' M app/approved/page.tsx'];
 await assert.rejects(authenticateSuccessor(f.input,f.offer,f.decision,f.release),/DENIED/);
});
test('trusted host selects the earlier original WIP only after exact successor consent and latest unchanged-source proof',async()=>{
 const f=await retainedSuccessorFixture(),h=f.hostInput;
 Object.assign(f.input.task.external,{developerReleaseSha:f.release,developerDispatchSince:new Date().toISOString()});
 const before=clone(f.input.snapshot);
 const result=await loadRetainedOrdinaryRecoveryDiagnostics(h);
 assert.deepEqual(result.record,f.record);
 assert.equal(result.run.id,Number(f.record.runId));
 assert.deepEqual(clone(f.input.snapshot),before,'Host evidence preparation does not consume the new approval');
 assert.equal(f.fresh.consumed_at,null);
 for(const change of [
  x=>{x.decision.decision='rejected';},
  x=>{x.offer.checkpoint.latestFailure.admission.reservationTokens++;},
  x=>{x.input.task.external.receipt.run_id++;},
  x=>{x.hostInput.refs[0].checkpointSha='f'.repeat(40);},
  x=>{x.hostInput.refs.push(clone(x.hostInput.refs[0]));},
  x=>{x.fresh.consumed_at=new Date().toISOString();},
  x=>{x.input.missionCalls[0].actual_tokens--;},
  x=>{x.state.diagnostics.snapshots[0].status=[' M app/approved/page.tsx'];},
  x=>{x.oldDiagnostics.wipCheckpoint.releaseSha='a'.repeat(40);},
  x=>{x.oldDiagnostics.wipCheckpoint.sourceTreeSha='a'.repeat(40);}
 ]){
  const invalid=await retainedSuccessorFixture();Object.assign(invalid.input.task.external,{developerReleaseSha:invalid.release,developerDispatchSince:new Date().toISOString()});
  change(invalid);await assert.rejects(loadRetainedOrdinaryRecoveryDiagnostics(invalid.hostInput),/NATIVE_WIP_RECOVERY_DENIED/);
 }
});
test('retained ordinary one-shot dispatcher rejects changed predecessor before the existing atomic dispatch claim',async()=>{
 const {runInNewContext}=await import('node:vm');
 const src=readFileSync('lib/agents/development.ts','utf8'),fn=src.indexOf('async function dispatchOrdinaryNativeDevelopment');
 const start=src.indexOf('  const issue=Number(task.external.issueNumber);',fn),end=src.indexOf('\n if(rows.data.length<8)',start);
 assert.ok(start>0&&end>start);
 const code=ts.transpileModule('(async()=>{for(const a of [approval]){'+src.slice(start,end)+'return false;})()',
  {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const f=await retainedSuccessorFixture(),events=[],refusals=[];let claimed=false,uncertain=false;
 const c=f.input.context,task=f.input.task,release=f.release;
 const previous={authorityKind:'ordinary-developer',taskId:task.id,projectId:c.projectId,approvalId:f.approval.id,
  accountId:f.approval.account_id,scopeHash:c.scopeHash,contractHash:c.contractHash,baselineSha:c.baselineSha,releaseSha:f.evidence.latestFailure.releaseSha};
 const context={task,release,c,key:'test-only',retainedEvidence:f.evidence,authority:{authorityKind:'ordinary-developer'},refuse:async reason=>{refusals.push(reason);},
  postpaid:false,finalExecution:false,verifierExecution:false,capacityRenewal:false,replacement:false,body:'new signed body',
  approval:f.fresh,binding:{owner:'mfackrell',repo:'katie'},marker:()=> 'task-marker',unpackDevelopmentRequest:x=>x,readDeveloperHandoff:()=>previous,
  readTask:async()=>task,save:async()=>events.push('save'),
  db:{rpc:async(name,args)=>{assert.equal(name,'developer_claim_dispatch');assert.equal(args.p_approval,f.fresh.id);assert.equal(args.p_release,release);
   events.push('claim');const accepted=!claimed;claimed=true;return {data:accepted,error:null};}},
  client:{issues:{get:async()=>({data:{user:{login:'mfackrell'},body:'task-marker\nprior signed request'}}),update:async()=>events.push('issue-update')},
   actions:{createWorkflowDispatch:async()=>{events.push('dispatch');if(uncertain)throw Error('uncertain GitHub acceptance');}}}};
 previous.releaseSha='0'.repeat(40);
 assert.equal(await runInNewContext(code,context),false);assert.deepEqual(events,[],'Changed historical handoff may not claim');
 previous.releaseSha=f.evidence.latestFailure.releaseSha;uncertain=true;
 await assert.rejects(runInNewContext(code,context),/uncertain GitHub acceptance/);
 assert.deepEqual(events,['claim','issue-update','dispatch']);
 events.length=0;
 assert.equal(await runInNewContext(code,context),false);assert.deepEqual(events,['claim'],'Uncertain external acceptance does not permit another dispatch');
 assert.deepEqual(refusals,['one_off_predecessor_or_consent_mismatch','dispatch_transport_failed','claim_refused'],'every refusal carries a typed reason');
});

test('retained pregrant transport verifies before its sole claim and cannot repeat uncertain delivery',async()=>{
 const {runInNewContext}=await import('node:vm');
 const src=readFileSync('lib/agents/development.ts','utf8'),fn=src.indexOf('async function dispatchOrdinaryNativeDevelopment');
 const start=src.indexOf('  const issue=Number(task.external.issueNumber);',fn),end=src.indexOf('\n if(rows.data.length<8)',start);
 assert.ok(start>0&&end>start);
 const code=ts.transpileModule('(async()=>{for(const a of [approval]){'+src.slice(start,end)+'return false;})()',
  {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const events=[],refusals=[],task={id:'task',external:{issueNumber:1238,pregrantTransportRun:123}};
 let verified=false,claimed=false;
 const context={task,c:{},proof:{},release:'b'.repeat(40),key:'test-only',body:'new signed body',refuse:async reason=>{refusals.push(reason);},
  approval:{id:'approval',previous_developer_approval_id:'parent',developer_authority:{retainedCapacityAmendment:{version:'authenticated-retained-wip-capacity-v1'}}},
  binding:{owner:'mfackrell',repo:'katie'},marker:()=> 'task-marker',unpackDevelopmentRequest:x=>x,
  verifyRetainedTransport:async()=>{events.push('verify');if(!verified)throw Error('changed');},
  readTask:async()=>task,save:async()=>events.push('save'),
  db:{rpc:async(name,args)=>{assert.equal(name,'developer_claim_pregrant_transport');assert.equal(args.p_approval,'approval');
   assert.equal(args.p_target,'b'.repeat(40));events.push('claim');const accept=!claimed;claimed=true;return {data:accept,error:null};}},
  client:{issues:{get:async()=>({data:{user:{login:'mfackrell'},body:'task-marker\nprior signed request'}}),update:async()=>events.push('issue-update')},
   actions:{createWorkflowDispatch:async()=>{events.push('dispatch');throw Error('uncertain GitHub acceptance');}}}};
 await assert.rejects(runInNewContext(code,context),/changed/);assert.deepEqual(events,['verify']);
 events.length=0;verified=true;
 await assert.rejects(runInNewContext(code,context),/uncertain GitHub acceptance/);
 assert.deepEqual(events,['verify','claim','issue-update','dispatch']);
 events.length=0;
 assert.equal(await runInNewContext(code,context),false);assert.deepEqual(events,['verify','claim']);
 assert.deepEqual(refusals,['dispatch_transport_failed','claim_refused']);
});


test('renewed retained successor requires the exact authenticated time receipt at dispatch and native host',async()=>{
 const f=await retainedSuccessorFixture(),saved=f.input.snapshot.snapshot,prior=f.approval.deadline;
 const stamp=new Date(Date.now()).toISOString(),deadline=new Date(Date.parse(stamp)+86400000).toISOString();
 f.fresh.deadline=deadline;saved.project.deadline=deadline;saved.mission.deadline=deadline;
 f.offer.proposal={proposed:{windowStartsAt:'authenticated_commit',durationSeconds:86400,expiresAt:null}};
 const window={id:f.fresh.id,project_id:f.fresh.project_id,owner_id:f.fresh.owner_id,release_sha:f.release,
  prior_cutoff:prior,cutoff:deadline,authorized_at:stamp};
 // The old approval must stay immutable; no grant yet exists.
 f.input.executionWindow=window;
 const before=clone(f.input.snapshot);
 assert.deepEqual(clone(await authenticateSuccessor(f.input,f.offer,f.decision,f.release)),clone(f.evidence));
 assert.deepEqual(clone(f.input.snapshot),before);
 assert.equal(f.approval.deadline,prior);
 f.input.executionWindow={...window,prior_cutoff:deadline};
 await assert.rejects(authenticateSuccessor(f.input,f.offer,f.decision,f.release),/execution-window receipt differs/);
 f.input.executionWindow=window;
 const h=f.hostInput,read=h.readOne;
 h.readOne=async(table,column,value)=>table==='project_execution_windows'?clone(f.input.executionWindow):read(table,column,value);
 Object.assign(f.input.task.external,{developerReleaseSha:f.release,developerDispatchSince:stamp});
 const result=await loadRetainedOrdinaryRecoveryDiagnostics(h);
 assert.deepEqual(result.record,f.record);
 assert.equal(f.fresh.consumed_at,null);
 f.input.executionWindow={...window,cutoff:new Date(Date.parse(deadline)+1000).toISOString()};
 await assert.rejects(loadRetainedOrdinaryRecoveryDiagnostics(h),/execution-window receipt differs/);
});


const {inspectConsumedRetainedOwnerLineage:inspectLineage}=load('@/lib/agents/native-package-capacity-checkpoint');
async function consumedNestedLineageFixture(){
 const f=await retainedSuccessorFixture(),{input,oldApproval,prior,approval,fresh,offer,decision,evidence}=f;
 const saved=input.snapshot.snapshot,packageId=randomUUID();
 const chain=[oldApproval,prior,approval,fresh];
 const created=['2026-12-03T21:59:00Z','2026-12-03T22:02:00Z','2026-12-03T23:43:00Z','2026-12-04T00:00:00Z'];
 fresh.consumed_at='2026-12-04T00:01:00Z';
 oldApproval.developer_authority.checkpoint={kind:'prior-original-proof'};
 fresh.developer_authority.retainedCapacityAmendment.packageId=packageId;
 const offers=[],decisions=[];
 for(let i=0;i<chain.length;i++){
  const a=chain[i];
  a.created_at=created[i];
  a.developer_proposal_id=i===3?offer.id:String(i+1).repeat(64);
  a.developer_authority.snapshotHash=i===3?offer.snapshot_hash:String(i+5).repeat(64);
  offers.push(i===3?{...offer,created_at:created[i],proposal:{evidence:[{source:evidence.kind,packageId,
   sourceStateHash:evidence.capacitySourceStateHash,checkpoint:clone(evidence)}]}}:
   {id:a.developer_proposal_id,owner_id:a.owner_id,task_id:a.task_id,project_id:a.project_id,
    snapshot_hash:a.developer_authority.snapshotHash,checkpoint:clone(a.developer_authority.checkpoint),created_at:created[i]});
  decisions.push(i===3?{...decision,created_at:created[i]}:
   {proposal_id:a.developer_proposal_id,owner_id:a.owner_id,decision:'approved',developer_approval_id:a.id,created_at:created[i]});
 }
 saved.grants.push({...clone(f.grant),id:randomUUID(),developer_approval_id:fresh.id,execution_epoch:3,created_at:fresh.consumed_at});
 return {...f,lineageInput:{snapshot:input.snapshot,packageId,historicalApprovals:chain,historicalOffers:offers,historicalDecisions:decisions}};
}
test('consumed nested retained owner lineage binds the prior renewal and unused ancestor to the original WIP without authorizing execution',async()=>{
 const f=await consumedNestedLineageFixture(),before=clone(f.lineageInput);
 const result=inspectLineage(f.lineageInput);
 assert.equal(result.kind,'consumed-retained-owner-lineage');
 assert.equal(result.approvalId,f.fresh.id);
 assert.equal(result.renewalApprovalId,f.approval.id);
 assert.equal(result.unusedApprovalId,f.prior.id);
 assert.equal(result.originalApprovalId,f.oldApproval.id);
 assert.equal(result.retainedCheckpointSha,f.record.checkpointSha);
 assert.equal(result.priorFailureRunId,String(f.state.run.id));
 assert.match(result.lineageDigest,/^[a-f0-9]{64}$/);
 // The fixture includes objects returned by the isolated VM; compare their
 // complete JSON data in the same realm without weakening the immutability assertion.
 assert.deepEqual(clone(f.lineageInput),before);
 // Existing ordinary clean-denial authentication cannot silently accept this
 // consumed nested successor as its immediate unused renewal predecessor.
 await assert.rejects(authenticateRetained(f.input),/retained renewal history differs/);
});
test('consumed nested lineage rejects stale evidence, missing links, changed owner decisions and grants',async()=>{
 for(const mutate of [
  f=>{f.fresh.consumed_at=null;},
  f=>{f.prior.consumed_at='2026-12-03T22:03:00Z';},
  f=>{f.fresh.previous_developer_approval_id=f.prior.id;},
  f=>{f.approval.previous_developer_approval_id=f.oldApproval.id;},
  f=>{f.lineageInput.historicalApprovals.shift();},
  f=>{f.lineageInput.historicalApprovals.push(clone(f.fresh));},
  f=>{f.lineageInput.historicalOffers[3].checkpoint.latestFailure.runId='999';},
  f=>{f.lineageInput.historicalOffers[3].proposal.evidence[0].packageId=randomUUID();},
  f=>{f.lineageInput.historicalDecisions[2].decision='rejected';},
  f=>{f.lineageInput.historicalDecisions[3].developer_approval_id=f.approval.id;},
  f=>{f.lineageInput.historicalDecisions[1].owner_id=randomUUID();},
  f=>{f.fresh.developer_authority.retainedCapacityAmendment.packageId=randomUUID();},
  f=>{f.approval.developer_authority.checkpoint.checkpointSha='9'.repeat(40);},
  f=>{f.input.snapshot.snapshot.grants.push({...clone(f.grant),developer_approval_id:f.prior.id});},
  f=>{f.input.snapshot.snapshot.grants.at(-1).execution_epoch=1;},
 ]){const f=await consumedNestedLineageFixture();mutate(f);assert.throws(()=>inspectLineage(f.lineageInput),/DENIED/);}
});


const {inspectRejectedRetainedNativeCapacity:inspectRejectedRetained}=load('@/lib/agents/native-package-capacity-checkpoint');
async function rejectedNestedFixture(){
 const f=await consumedNestedLineageFixture(),{input,state,fresh,lineageInput,record}=f;
 const saved=input.snapshot.snapshot,currentGrant=saved.grants.at(-1),runId='47856811505',jobId=146759901474;
 const started='2026-12-04T00:00:30Z',finished='2026-12-04T00:03:00Z';
 const run={...clone(state.run),id:Number(runId),head_sha:f.release,created_at:started,updated_at:finished};
 const build={...clone(state.build),id:jobId,run_id:run.id,started_at:started,completed_at:finished};
 const artifact={...clone(state.artifact),id:16076411669,workflow_run:{id:run.id,head_sha:run.head_sha}};
 const diagnostics={version:'bounded-execution-v1',taskId:input.task.id,runId,completed:false,failure:'NATIVE_WIP_CHECKPOINT_DENIED',
  wipFailure:'NATIVE_WIP_CHECKPOINT_DENIED',lifecycleEvidence:null,recovery:{verification:'unverified',phase:'implementation',
   checkpointSha:record.checkpointSha,completedCheckpointSha:record.completedCheckpointSha},
  phases:[{phase:'implementation',terminalEvent:'turn.failed',outcome:{code:1}}],
  snapshots:[{label:'final',head:record.completedCheckpointSha,status:[' M app/approved/page.tsx',' M app/approved/legacy.ts']}]};
 const latest=saved.calls.filter(c=>input.missionCalls.some(m=>m.id===c.request_key&&m.lease===f.grant.id)).map((c,i)=>{
  const next={...clone(c),id:randomUUID(),request_key:randomUUID(),provider_request_id:'resp-rejected-'+i,created_at:'2026-12-04T00:01:'+String(10+i*3).padStart(2,'0')+'Z'};
  next.legacy_mission_call_id=next.request_key;return next;
 });
 const logs=state.logs.split('\n').slice(0,latest.length).map(line=>line.replace(/^\S+ /,'2026-12-04T00:01:10.000Z '));
 logs.push('2026-12-04T00:01:50.000Z NATIVE_GATEWAY_DENIAL_CODE NATIVE_WIP_CHECKPOINT_DENIED');
 for(const c of latest){
  saved.calls.push(c);input.missionCalls.push({id:c.request_key,job_id:input.task.id,lease:currentGrant.id,reserved_tokens:c.reserved_tokens,actual_tokens:c.actual_tokens});
  saved.mission.calls++;saved.mission.actual_tokens+=c.actual_tokens;saved.account.spent_tokens+=c.actual_tokens;
 }
 input.task.status='blocked';saved.project.status='blocked';saved.mission.status='blocked';saved.assignment.status='failed';
 saved.capacityManager={assignmentId:randomUUID(),missionId:randomUUID(),sourceMissionId:saved.mission.id,principalId:randomUUID()};
 saved.project.active_mission_id=saved.capacityManager.missionId;
 input.task.external.receipt={...input.task.external.receipt,run_id:run.id,checks:{build:'failure'}};
 saved.task=clone(input.task);
 input.dispatchEvents.push({event:'developer_native_dispatch_claimed',project_id:fresh.project_id,
  data:{approvalId:fresh.id,taskId:fresh.task_id,releaseSha:f.release},created_at:'2026-12-04T00:00:20Z'});
 const issue={user:{login:'mfackrell'},body:'<!-- katie-managed-task:'+fresh.task_id+' -->\n\n'+encodeDeveloperHandoff({
  taskId:fresh.task_id,projectId:fresh.project_id,accountId:fresh.account_id,approvalId:fresh.id,authorityKind:'ordinary-developer',
  scopeHash:input.context.scopeHash,contractHash:input.context.contractHash,baselineSha:input.context.baselineSha,releaseSha:f.release,
  expiresAt:Date.parse('2026-12-04T00:10:00Z')},input.handoffKey,Date.parse(started))};
 const rejectedState={run,build,artifact,diagnostics,logs:logs.join('\n'),issue};
 const github=input.github;
 input.github=async(path,binary)=>{
  if(path.endsWith('/actions/runs/'+runId))return rejectedState.run;
  if(path.endsWith('/actions/runs/'+runId+'/artifacts?per_page=100'))return {total_count:1,artifacts:[rejectedState.artifact]};
  if(path.endsWith('/actions/artifacts/'+artifact.id+'/zip'))return archive(rejectedState.diagnostics);
  if(path.endsWith('/actions/runs/'+runId+'/jobs?filter=all&per_page=100'))return {total_count:1,jobs:[rejectedState.build]};
  if(path.endsWith('/actions/jobs/'+jobId+'/logs'))return Buffer.from(rejectedState.logs);
  return github(path,binary);
 };
 input.readIssue=async()=>rejectedState.issue;
 const rejectedInput={...input,...lineageInput,intent:'ordinary-retained-rejected-checkpoint-inspection'};
 return {...f,rejectedInput,rejectedState,latest,currentGrant};
}
test('integrated retained rejected inspection authenticates original Git WIP, consumed owner lineage, latest signed run and settled calls without admission',async()=>{
 const f=await rejectedNestedFixture(),before=clone(f.rejectedInput.snapshot),proof=await inspectRejectedRetained(f.rejectedInput);
 assert.equal(proof.kind,'inspected-retained-rejected-checkpoint');
 assert.equal(proof.lineage.approvalId,f.fresh.id);
 assert.equal(proof.retainedWip.checkpointSha,f.record.checkpointSha);
 assert.equal(proof.latestFailure.kind,'authenticated-rejected-checkpoint');
 assert.equal(proof.latestFailure.runId,String(f.rejectedState.run.id));
 assert.equal(proof.latestFailure.history.code,'NATIVE_WIP_CHECKPOINT_DENIED');
 assert.equal(proof.latestFailure.history.requests.length,f.latest.length);
 assert.deepEqual(clone(proof.latestFailure.settledCallIds),f.latest.map(c=>c.id).sort());
 assert.equal(proof.latestFailure.settledTokens,before.snapshot.account.spent_tokens);
 assert.equal('admission' in proof.latestFailure,false);
 assert.equal('checkpointSha' in proof.latestFailure,false);
 assert.deepEqual(clone(proof.latestFailure.diagnostic.unauthorized),[{status:' M',path:'app/approved/legacy.ts'}]);
 assert.deepEqual(clone(f.rejectedInput.snapshot),before);
 await assert.rejects(authenticateRetained(f.input),/retained renewal history differs/);
});
test('integrated rejected inspection fails closed for mismatched history, signed identity, dirty evidence, accounting or WIP',async()=>{
 for(const mutate of [
  f=>{f.lineageInput.historicalDecisions[3].decision='rejected';},
  f=>{f.rejectedState.issue.body='not a signed issue';},
  f=>{f.rejectedState.diagnostics.failure='GATEWAY_ADMISSION_DENIED';},
  f=>{f.rejectedState.diagnostics.snapshots[0].status=[' M app/approved/page.tsx'];},
  f=>{f.rejectedState.logs=f.rejectedState.logs.replace('NATIVE_WIP_CHECKPOINT_DENIED','GATEWAY_ADMISSION_DENIED');},
  f=>{f.latest[0].state='reserved';},
  f=>{f.currentGrant.created_at='2026-12-03T23:00:00Z';},
  f=>{f.state.refs.push(clone(f.state.refs[0]));},
 ]){const f=await rejectedNestedFixture();mutate(f);await assert.rejects(inspectRejectedRetained(f.rejectedInput));}
});

test('a missing historical ZIP cannot be replaced by an arbitrary consumed approval, incomplete list or transport error',async()=>{
 for(const mode of ['missing','partial','transport','expired']){
  const {rejectedInput:input}=await rejectedNestedFixture();
  const github=input.github;
  input.github=async(path,binary)=>{
   if(!path.endsWith('/47247852476/artifacts?per_page=100'))return github(path,binary);
   if(mode==='transport')throw Error('GitHub transport unavailable');
   if(mode==='expired'){
    const list=clone(await github(path,binary));list.artifacts[0].expired=true;return list;
   }
   return {total_count:mode==='missing'?0:1,artifacts:[]};
  };
  await assert.rejects(inspectRejectedRetained(input),mode==='transport'?/GitHub transport unavailable/:
   mode==='expired'?/missing, expired or ambiguous/:/lacks exact consumed owner evidence/);
 }
});

test('server rejected inspection uses only explicit read-only RPC and bound historical offers/decisions',async()=>{
 const previousKey=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY,previousToken=process.env.GITHUB_TOKEN;
 try{
  process.env.GITHUB_TOKEN='fixture-only';
  for(const mode of ['valid','strict','wrong-mode','missing-decision','drift','short-charge']){
   const f=await rejectedNestedFixture(),i=f.rejectedInput,s=i.snapshot,saved=s.snapshot;
   process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY=i.handoffKey;
   const ownerId=s.ownerId,taskId=i.task.id,projectId=i.context.projectId,jobId=saved.capacityManager.assignmentId,packageId=i.packageId;
   const conservative=i.missionCalls.reduce((n,c)=>n+Math.max(c.reserved_tokens,c.actual_tokens),0);
   const position={source:{inspectionKind:'rejected-checkpoint-inspection',taskId,projectId,assignmentId:jobId,packageId},
    capacity:{taskId,packageId,approvalId:s.approvalId,accountId:s.accountId,scopeHash:i.context.scopeHash,failedRunId:String(f.rejectedState.run.id),
     usage:{nativeTokens:saved.account.spent_tokens,smartTokens:mode==='short-charge'?conservative-1:conservative,calls:i.missionCalls.length}},lifecycle:s};
   if(mode==='wrong-mode')delete position.source.inspectionKind;
   const tables={mission_calls:i.missionCalls,project_events:i.dispatchEvents,benchmark_native_spending_approvals:i.historicalApprovals,
    benchmark_lifecycle_proposals:i.historicalOffers,benchmark_lifecycle_decisions:mode==='missing-decision'?i.historicalDecisions.slice(0,-1):i.historicalDecisions};
   let reads=0,historyReads=0;
   const db={rpc:async(name,args)=>{
    assert.equal(name,'project_retained_wip_capacity_inspect');
    assert.deepEqual(clone(args),{p_owner:ownerId,p_task:taskId,p_job:jobId,p_package:packageId,...(mode==='strict'?{}:{p_inspection:'rejected-checkpoint-inspection'})});
    reads++;
    if(mode==='strict')return {data:null,error:{message:'strict reader denied rejected state'}};
    return {data:clone(position),error:null};
   },from(table){
    assert.ok(table in tables);const filters=[],sort=[];
    const q={select(){return q;},eq(k,v){filters.push([k,v]);return q;},in(k,v){filters.push([k,clone(v)]);return q;},
     order(k){sort.push(k);return q;},limit(){return q;},async returns(){
      if(table==='benchmark_lifecycle_proposals'||table==='benchmark_lifecycle_decisions'){
       assert.ok(filters.some(([k,v])=>k==='owner_id'&&v===ownerId));
       assert.ok(filters.some(([k,v])=>k===(table==='benchmark_lifecycle_proposals'?'id':'proposal_id')&&Array.isArray(v)&&v.includes(f.fresh.developer_proposal_id)));
      }
      const result=clone(tables[table]);if(table==='benchmark_lifecycle_decisions'&&mode==='drift'&&++historyReads===2)result[0].decision='rejected';
      return {data:result,error:null};
     },then:(...then)=>q.returns().then(...then)};return q;
   }};
   class GitHub{
    request=async command=>{assert.ok(command.startsWith('GET /repos/mfackrell/katie/actions/'));return {data:await i.github(command.slice(4),true)};};
    git={listMatchingRefs:async()=>({data:await i.listWipRefs()}),getCommit:async({commit_sha})=>({data:await i.readCommit(commit_sha)})};
    issues={get:async n=>({data:await i.readIssue(n.issue_number)})};
   }
   const service=modules({'@octokit/rest':{Octokit:GitHub},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>db},
    '@/lib/agents/store':{readTask:async()=>i.task},'@/lib/projects/store':{getDevelopmentProjectContext:async()=>i.context}})('@/lib/agents/development');
   const args=[ownerId,taskId,jobId,packageId];
   if(mode==='strict'){await assert.rejects(service.authenticatedRetainedNativePackageCapacity(...args),/inspection unavailable/);assert.equal(reads,1);continue;}
   if(mode!=='valid'){await assert.rejects(service.authenticatedRejectedRetainedNativePackageInspection(...args));continue;}
   const before=clone(position),result=await service.authenticatedRejectedRetainedNativePackageInspection(...args);
   assert.equal(result.evidence.kind,'inspected-retained-rejected-checkpoint');
   assert.equal(result.conservativeNativeTokens,conservative);assert.equal(result.checkpoint.latestFailure.kind,'authenticated-rejected-checkpoint');
   assert.equal(reads,2);assert.deepEqual(clone(position),before);
  }
 }finally{
  if(previousKey===undefined)delete process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;else process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY=previousKey;
  if(previousToken===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=previousToken;
 }
});

test('rejected retained successor authenticates owner lineage and rejected diagnostics through the actual dispatcher and native host',async()=>{
 const f=await rejectedNestedFixture(),input=f.rejectedInput,saved=input.snapshot.snapshot,parent=clone(saved.approval);
 const p=await inspectRejectedRetained(input),evidence=clone({kind:'authenticated-retained-wip-capacity',version:1,retainedWip:p.retainedWip,
  retainedDiagnosticsDigest:p.retainedDiagnosticsDigest,latestFailure:p.latestFailure,lineage:p.lineage,capacitySourceStateHash:'9'.repeat(64)});
 const release='e'.repeat(40),id=randomUUID(),offerId='f'.repeat(64),snapshotHash='8'.repeat(64);
 const stamp=new Date().toISOString(),deadline=new Date(Date.parse(stamp)+86400000).toISOString();
 const fresh={...parent,id,consumed_at:null,deadline,previous_developer_approval_id:parent.id,developer_proposal_id:offerId,
  developer_authority:{...parent.developer_authority,releaseSha:release,snapshotHash,retainedCapacityEvidence:evidence,
   retainedCapacityAmendment:{version:'authenticated-retained-wip-capacity-v1',proposalId:offerId,packageId:input.packageId,capacitySourceStateHash:evidence.capacitySourceStateHash}}};
 const offer={id:offerId,owner_id:fresh.owner_id,task_id:fresh.task_id,project_id:fresh.project_id,snapshot_hash:snapshotHash,checkpoint:clone(evidence),
  proposal:{proposed:{windowStartsAt:'authenticated_commit',durationSeconds:86400,expiresAt:null}}};
 const decision={proposal_id:offerId,owner_id:fresh.owner_id,decision:'approved',developer_approval_id:id};
 const window={id,project_id:fresh.project_id,owner_id:fresh.owner_id,release_sha:release,prior_cutoff:parent.deadline,cutoff:deadline,authorized_at:stamp};
 input.executionWindow=window;input.historicalApprovals.push(fresh);input.historicalOffers.push(offer);input.historicalDecisions.push(decision);
 Object.assign(saved.project,{status:'running',active_mission_id:saved.mission.id,deadline});
 Object.assign(saved.mission,{status:'running',deadline});saved.assignment.status='waiting_external';
 input.task.status='dispatching';Object.assign(input.task.external,{developerApprovalId:id,lifecycleProposalId:offerId});
 delete input.task.external.developerDispatchSince;delete input.task.external.developerReleaseSha;
 saved.task=clone(input.task);saved.approval=fresh;input.snapshot.approvalId=id;
 const before=clone(input.snapshot);
 assert.deepEqual(clone(await authenticateSuccessor(input,offer,decision,release)),evidence);
 assert.deepEqual(clone(input.snapshot),before);
 const proof={authorityKind:'ordinary-developer',approvalId:id,releaseSha:release,taskId:fresh.task_id,projectId:fresh.project_id,accountId:fresh.account_id,scopeHash:input.context.scopeHash};
 const readOne=async(table,column,value)=>{
  const data=table==='benchmark_native_spending_approvals'?input.historicalApprovals:
   table==='benchmark_lifecycle_proposals'?input.historicalOffers:table==='benchmark_lifecycle_decisions'?input.historicalDecisions:
   table==='project_execution_windows'?[window]:table==='mission_calls'?input.missionCalls:[];
  const row=data.find(x=>x[column]===value);assert.ok(row,table+' '+column);return clone(row);
 };
 Object.assign(input.task.external,{developerReleaseSha:release,developerDispatchSince:stamp});
 const host={task:input.task,repository:'mfackrell/katie',github:input.github,approval:fresh,project:saved.project,context:input.context,
  refs:f.state.refs.map(r=>({ref:r.ref,checkpointSha:r.object.sha})),proof,snapshot:input.snapshot,readOne};
 const recovered=await loadRetainedOrdinaryRecoveryDiagnostics(host);
 assert.deepEqual(recovered.record,f.record);assert.notEqual(recovered.run.id,Number(evidence.latestFailure.runId));assert.equal(fresh.consumed_at,null);
 // The owner API sees GitHub's decoded text, the trusted host uses gh's raw bytes.
 const original=f.rejectedState.logs;
 f.rejectedState.logs='\uFEFF'+original;
 assert.deepEqual((await loadRetainedOrdinaryRecoveryDiagnostics(host)).record,f.record);
 f.rejectedState.logs='\uFEFF\uFEFF'+original;
 await assert.rejects(loadRetainedOrdinaryRecoveryDiagnostics(host),/latest rejected request log changed/);
 f.rejectedState.logs=original;
 f.rejectedState.logs+='\nchanged receipt';
 await assert.rejects(loadRetainedOrdinaryRecoveryDiagnostics(host),/latest rejected request log changed/);
});
