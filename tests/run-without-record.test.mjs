import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {resolve} from 'node:path';
import {modules} from './helpers/load-project-modules.mjs';
import {recordedRefs,unrecordedRunStart,MAX_CHECKPOINT_REFS} from '../scripts/benchmark/native-wip-recovery.mjs';
import {checkpointEvidenceDigest} from '../scripts/benchmark/native-checkpoint-evidence.mjs';
import {NATIVE_RUN_POLICY} from '../scripts/benchmark/native-run-policy.mjs';

// A coding run that ends without a usable record. The server module, the diagnostics loader and every record validation
// run as written; only the database and GitHub are small fakes. The rules of the database are proven on PostgreSQL.
const repository='owner/repo',sha=letter=>letter.repeat(40),HOUR=NATIVE_RUN_POLICY.checkpointEvidence.unavailableAfterSeconds*1000;
function zip(name,text){
 const file=Buffer.from(name),body=Buffer.from(text),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(file.length,26);
 central.writeUInt32LE(0x02014b50);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(file.length,28);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+file.length,12);end.writeUInt32LE(local.length+file.length+body.length,16);
 return Buffer.concat([local,file,body,central,file,end]);
}
const digestOf=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const checks={build:'failure',test:'',review:'',repair:'',retest:'',final_review:''};
const blocked=(run,extra={})=>({version:1,repository,run_id:run,issue_number:7,pr_url:null,outcome:'BLOCKED',checks,...extra});
const DELIVERY={deliveryAuthorization:{kind:'delivery-authorization-v1'}};

// The server module is loaded once. Each world answers for it while one of its functions runs.
let current;
const loaded=modules({'@octokit/rest':{Octokit:class{constructor(){return current.github;}}},'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>current.db},
 [resolve('lib/agents/store')]:{readTask:async()=>structuredClone(current.task),agentRpc:async()=>null},
 '@/lib/projects/store':{getDevelopmentProjectContext:async()=>current.context,acceptanceBinding:()=>current.binding,projectRpc:async()=>null}})('@/lib/agents/development');
const serve=answers=>Object.fromEntries(['authenticatedLifecycleCheckpoint','reconcileDevelopment','prepareLifecycleOwnerProposal'].map(name=>[name,(...args)=>{current=answers;return loaded[name](...args);}]));

// Run 101 (approval A) left a record. Run 202 (approval B) started from it. Every test says what became of run 202.
function world({status='blocked',receipt=blocked(202),runs={},position,refs,baseline=null}={}){
 const ids={task:randomUUID(),project:randomUUID(),mission:randomUUID(),account:randomUUID(),actor:randomUUID()};
 const scopeHash='f'.repeat(64),contractHash='e'.repeat(64),allowedPaths=['app/play/'];
 const context={projectId:ids.project,scopeHash,contractHash,baselineSha:sha('1'),baseSha:sha('1'),allowedPaths,contract:{scenarios:[{name:'plays'}]}};
 const record={version:2,kind:'native-unverified-wip',verification:'unverified',phase:'implementation',authorityKind:'ordinary-developer',taskId:ids.task,projectId:ids.project,trialId:null,
  originalBaselineSha:sha('1'),baseSha:sha('1'),checkpointSha:sha('c'),completedCheckpointSha:sha('b'),sourceTreeSha:sha('d'),approvalId:'A',grantId:'gA',executionEpoch:1,runId:'101',runAttempt:'1',
  approvedScopeHash:scopeHash,approvedScope:{hash:scopeHash,allowedPaths,contractHash},lastCompleted:{checkpointSha:sha('b')},ref:`refs/tags/katie-wip/${ids.task}/101-1/3`};
 const start={...record,scopeHash,releaseSha:sha('7')};
 const task={id:ids.task,request_id:'agent:request',kind:'development',status,details:null,repository_id:randomUUID(),repository_full_name:repository,updated_at:'2026-12-01T00:00:00.000Z',
  external:{attempted:true,issueNumber:7,lifecycleProposalId:'lp',developerApprovalId:'B',developerDispatchSince:'2026-12-01T00:00:00.500Z',developerReleaseSha:sha('8'),...(receipt?{receipt}:{})}};
 const approval=(id,checkpoint)=>({id,task_id:ids.task,project_id:ids.project,trial_id:null,account_id:ids.account,actor_id:ids.actor,protocol_digest:'p',model:'m',consumed_at:'2026-12-01T00:01:00Z',
  developer_authority:{version:'ordinary-developer-v1',checkpoint,...DELIVERY}});
 const grant=(id,approvalId,epoch)=>({id,mission_assignment_id:ids.task,project_id:ids.project,trial_id:null,account_id:ids.account,execution_epoch:epoch,owner_actor_id:ids.actor,repository,protocol_digest:'p',model:'m',developer_approval_id:approvalId});
 const rows={work_projects:[{id:ids.project,approved_hash:scopeHash,approval_hash:scopeHash,active_mission_id:ids.mission}],mission_assignments:[{id:ids.task,mission_id:ids.mission}],
  project_runs:[{mission_id:ids.mission,project_id:ids.project,binding:{projectId:ids.project,baselineSha:sha('1'),baseSha:sha('1'),allowedPaths,contractHash,scopeHash}}],
  benchmark_native_spending_approvals:[approval('A',null),approval('B',start)],benchmark_execution_grants:[grant('gA','A',1),grant('gB','B',2)],repo_sync_runs:[{id:task.repository_id,repository_full_name:repository}]};
 const evidence=[],seen={rpc:[],requests:[],lists:0,writes:0,events:[]};
 const state={evidence,seen,rows,task,ids,context,record,start,position:position??{latest:{approvalId:'B',grantId:'gB',runId:'202',runAttempt:1,withoutRecord:true,startCheckpoint:start},withoutRecord:[{approvalId:'B',runId:'202',runAttempt:1}]},
  refs:refs??[['101-1/1',sha('0')],['101-1/3',sha('c')],['202-1/1',sha('9')],['202-1/2',sha('8')]],baseline};
 const workflowRun=(id,head,change={})=>({id,status:'completed',conclusion:'failure',event:'workflow_dispatch',repository:{full_name:repository},head_repository:{full_name:repository},head_branch:'main',head_sha:head,run_attempt:1,
  path:'.github/workflows/autonomous-development.yml',html_url:'https://github.com/owner/repo/actions/runs/'+id,created_at:'2026-12-01T00:00:30Z',updated_at:new Date(Date.now()-2*HOUR).toISOString(),artifacts:{},...change});
 const diagnostics=JSON.stringify({version:'bounded-execution-v1',taskId:ids.task,runId:'101',completed:false,wipCheckpoint:record,snapshots:[{label:'final',head:sha('b'),status:[]}],capacityObservations:[]});
 state.runs={101:workflowRun(101,sha('7'),{artifacts:{'native-execution-diagnostics':zip('native-metered-review.json.diagnostics.json',diagnostics)}}),202:workflowRun(202,sha('8'),runs[202]),...(runs.more??{})};
 const artifacts=run=>Object.entries(run.artifacts).map(([name,bytes],index)=>({id:run.id*10+index,name,expired:false,size_in_bytes:bytes.length,digest:digestOf(bytes),workflow_run:{id:run.id,head_sha:run.head_sha},...(run.artifact??{})}));
 const listing=run=>{const all=artifacts(run);return {total_count:run.total??all.length,artifacts:all};};
 const bytesOf=id=>{const run=state.runs[Math.floor(id/10)];return run.download??Object.values(run.artifacts)[id%10];};
 class GitHub{
  git={listMatchingRefs:async()=>({data:state.refs.map(([suffix,object])=>({ref:`refs/tags/katie-wip/${ids.task}/`+suffix,object:{sha:object}}))}),
   getCommit:async({commit_sha})=>({data:commit_sha===record.checkpointSha?{sha:commit_sha,tree:{sha:record.sourceTreeSha},parents:[{sha:record.completedCheckpointSha}],
     message:JSON.stringify(Object.fromEntries(Object.entries(record).filter(([key])=>key!=='checkpointSha'&&key!=='ref')))}:{sha:commit_sha,tree:{sha:sha('d')},parents:[],message:'{}'}})};
  actions={listWorkflowRuns:async()=>{seen.lists++;return {data:{workflow_runs:Object.values(state.runs).filter(run=>!run.old).sort((a,b)=>b.id-a.id)}};},
   getWorkflowRun:async({run_id})=>{seen.requests.push('run '+run_id);return {data:state.runs[run_id]};},
   listWorkflowRunArtifacts:async({run_id})=>({data:listing(state.runs[run_id])}),downloadArtifact:async({artifact_id})=>({data:bytesOf(artifact_id)})};
  async request(route){
   const path=route.slice('GET /repos/owner/repo/actions/'.length);let found;
   if(found=/^runs\/(\d+)$/.exec(path))return {data:state.runs[found[1]]};
   if(found=/^runs\/(\d+)\/artifacts\?per_page=100$/.exec(path))return {data:listing(state.runs[found[1]])};
   if(found=/^artifacts\/(\d+)\/zip$/.exec(path))return {data:bytesOf(Number(found[1]))};
   throw Error('unexpected GitHub request '+route);
  }
 }
 const absent=name=>({data:null,error:{message:JSON.stringify({code:'PGRST202',message:'Could not find the function public.'+name})}});
 const db={
  from(table){
   const filters={};const match=()=>(rows[table]??[]).filter(row=>Object.entries(filters).every(([key,value])=>row[key]===value));
   const q={select:()=>q,eq(column,value){filters[column]=value;return q;},limit:async()=>({data:match(),error:null}),
    order:()=>({limit:()=>({returns:async()=>({data:[],error:null})})}),insert:async row=>{seen.events.push([table,row.data.reason]);return {error:null};},
    maybeSingle:async()=>({data:match()[0]??null,error:null}),
    update:async patch=>{assert.equal(table,'agent_tasks');seen.writes++;Object.assign(task,patch);return {error:null};},
    updateReturning:async patch=>{assert.equal(table,'agent_tasks');if(filters.updated_at!==task.updated_at)return {data:[],error:null};seen.writes++;Object.assign(task,patch);return {data:[{id:task.id}],error:null};}};
   return q;
  },
  rpc:async(name,args)=>{
   seen.rpc.push(name);
   if(name==='developer_run_position')return state.position==='absent'?absent(name):state.position==='error'?{data:null,error:{message:'connection lost'}}:{data:structuredClone(state.position),error:null};
   if(name==='developer_first_run_baseline')return {data:state.baseline,error:null};
   if(name==='benchmark_lifecycle_snapshot')return {data:{authorityKind:'ordinary-developer',approvalId:'B',accountId:ids.account,ownerId:ids.actor,snapshotHash:'h',snapshot:{approval:{trial_id:null}},stable:{}},error:null};
   if(name==='developer_checkpoint_evidence_read'){const row=evidence.find(item=>item.p_run===args.p_run);return {data:row?{taskId:row.p_task,runId:row.p_run,runAttempt:row.p_attempt,status:row.p_status,releaseSha:row.p_release,checkpointSha:row.p_checkpoint,digest:row.p_digest,content:row.p_content,artifact:row.p_artifact}:null,error:null};}
   if(name==='developer_checkpoint_evidence_store'){
    // As in the database: only the run the saved receipt names, and a note is recorded once.
    if(task.external.receipt?.outcome!=='BLOCKED'||String(task.external.receipt.run_id)!==args.p_run)return {data:null,error:{message:'CHECKPOINT_EVIDENCE_INVALID: receipt'}};
    evidence.push(args);return {data:{stored:true,existing:false,status:args.p_status},error:null};}
   return {data:null,error:{message:'unexpected function '+name}};
  }};
 return Object.assign(state,{development:serve({github:new GitHub(),db,task,context,binding:{projectId:ids.project,contractHash,scenarioNames:['plays']}})});
}
const withToken=async work=>{const prior=process.env.GITHUB_TOKEN;process.env.GITHUB_TOKEN='fixture-only';try{return await work();}finally{if(prior===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=prior;}};

test('only the tags of runs without a record are left out, and only the latest such run moves the position',()=>{
 const task='22222222-2222-4222-8222-222222222222',ref=suffix=>({ref:`refs/tags/katie-wip/${task}/${suffix}`});
 const all=[ref('5-1/1'),ref('50-1/1'),ref('5-2/1'),ref('6-1/2')],runs={latest:null,withoutRecord:[{runId:'5',runAttempt:1}]};
 assert.deepEqual(recordedRefs(all,task,runs),[ref('50-1/1'),ref('5-2/1'),ref('6-1/2')],'the exact run and attempt');
 for(const none of [null,undefined,{latest:null,withoutRecord:[]}])assert.equal(recordedRefs(all,task,none),all,'nothing changes without such a run');
 // A failed save of the recorded run, or the end of its host from outside, may have left a later tag of that run. The
 // diagnostics say so: they name the failed save, or they hold no final state.
 const final={snapshots:[{label:'initial'},{label:'final'}]},ends={clean:final,failed:{...final,wipFailure:'NATIVE_WIP_CHECKPOINT_DENIED'},killed:{snapshots:[{label:'initial'}]}};
 const saved=(ref,end)=>({record:{ref:`refs/tags/katie-wip/${task}/${ref}`},diagnostics:ends[end]}),none={latest:null,withoutRecord:[]};
 const tags=['9-1/2','9-1/10','9-1/9','9-2/10','90-1/10','10-1/1'].map(ref);
 for(const end of ['failed','killed'])assert.deepEqual(recordedRefs(tags,task,none,saved('9-1/9',end)),['9-1/2','9-1/9','9-2/10','90-1/10','10-1/1'].map(ref),'only a later tag of the same run and attempt: '+end);
 for(const [runs,record] of [[none,saved('9-1/9','clean')],[none,null],[null,saved('9-1/9','failed')],[null,saved('9-1/9','killed')]])assert.equal(recordedRefs(tags,task,runs,record),tags);
 assert.deepEqual(recordedRefs(tags,task,{latest:null,withoutRecord:[{runId:'10',runAttempt:1}]},saved('9-1/9','killed')),['9-1/2','9-1/9','9-2/10','90-1/10'].map(ref),'a later run without a record as well');
 const stopped={id:task,external:{issueNumber:7,receipt:{run_id:9,outcome:'BLOCKED'}}},start={checkpointSha:sha('a'),runId:'4'};
 const latest=(change={})=>({latest:{runId:'9',withoutRecord:true,startCheckpoint:start,...change},withoutRecord:[]});
 const read=unrecordedRunStart(stopped,latest());
 assert.deepEqual(read,{start,task:{...stopped,external:{issueNumber:7,receipt:{run_id:4,outcome:'BLOCKED'}}}});assert.equal(stopped.external.receipt.run_id,9,'the saved task is not changed');
 for(const none of [null,{latest:null,withoutRecord:[]},latest({withoutRecord:false}),latest({withoutRecord:false,runId:null})])assert.equal(unrecordedRunStart(stopped,none),null);
 assert.throws(()=>unrecordedRunStart(stopped,latest({runId:'8'})),/the receipt does not name the latest granted run/);
 for(const startCheckpoint of [null,{...start,runId:''},{...start,checkpointSha:'main'},'text'])assert.throws(()=>unrecordedRunStart(stopped,latest({startCheckpoint})),/started from no recorded checkpoint/);
});

test('a later run without a record: the checkpoint it started from is authenticated in its place',()=>withToken(async()=>{
 const w=world(),read=await w.development.authenticatedLifecycleCheckpoint(w.task.id);
 assert.deepEqual(read.checkpoint,w.start,'exactly the checkpoint the approval of the dead run holds');
 assert.equal(read.record.checkpointSha,w.record.checkpointSha);assert.equal(read.task.external.receipt.run_id,202,'the receipt of the dead run stays the saved receipt');
 // The dispatcher authenticates the plan's next approval the same way.
 assert.deepEqual((await w.development.authenticatedLifecycleCheckpoint(w.task.id,'B')).checkpoint,w.start);
 // Two dead runs in a row: both started from the same record, and the tags of both are left out.
 const two=world({receipt:blocked(303),refs:[['101-1/3',sha('c')],['202-1/1',sha('9')],['303-1/4',sha('8')]]});
 two.position={latest:{approvalId:'C',grantId:'gC',runId:'303',runAttempt:1,withoutRecord:true,startCheckpoint:two.start},withoutRecord:[{approvalId:'C',runId:'303',runAttempt:1},{approvalId:'B',runId:'202',runAttempt:1}]};
 assert.deepEqual((await two.development.authenticatedLifecycleCheckpoint(two.task.id)).checkpoint,two.start);
 // Once the artifact of the earlier run is gone, its stored copy proves the same.
 const kept=world(),text=JSON.stringify({version:'bounded-execution-v1',taskId:kept.task.id,runId:'101',completed:false,wipCheckpoint:kept.record,snapshots:[{label:'final',head:sha('b'),status:[]}]});
 kept.runs[101].artifacts={};kept.evidence.push({p_task:kept.task.id,p_run:'101',p_attempt:1,p_status:'stored',p_release:sha('7'),p_checkpoint:sha('c'),p_digest:checkpointEvidenceDigest(text),p_content:text,p_artifact:null});
 assert.deepEqual((await kept.development.authenticatedLifecycleCheckpoint(kept.task.id)).checkpoint,kept.start);
}));

test('nothing else is accepted for a run without a record, and an unknown run keeps every rule',()=>withToken(async()=>{
 const refused=async(change,pattern,options)=>{const w=world(options);change(w);await assert.rejects(w.development.authenticatedLifecycleCheckpoint(w.task.id),pattern);};
 await refused(w=>{w.refs.push(['303-1/1',sha('5')]);},/Latest durable checkpoint changed/);
 await refused(w=>{w.position.withoutRecord=[];},/Latest durable checkpoint changed/);
 await refused(w=>{w.refs=w.refs.filter(([suffix])=>suffix.startsWith('202'));},/Recovery checkpoint inventory unavailable/);
 await refused(w=>{w.position.latest.startCheckpoint={...w.start,checkpointSha:sha('4')};},/differs from its authenticated evidence/);
 await refused(w=>{w.position.latest.startCheckpoint={...w.start,releaseSha:sha('4')};},/differs from its authenticated evidence/);
 await refused(w=>{w.position.latest.runId='203';},/the receipt does not name the latest granted run/);
 await refused(w=>{w.runs[101].head_branch='feature';},/untrusted recovery workflow run/);
 await refused(w=>{w.rows.benchmark_execution_grants[0].developer_approval_id='B';},/ordinary recovery authority mismatch/);
 // An answer that cannot be read is an error. A database without the function, a run nothing is recorded about and a
 // grant that named no run keep the old rule: the record of the receipt's own run is required.
 await refused(w=>{w.position='error';},/Granted runs of the task unavailable/);
 const old=/missing, expired or ambiguous trusted diagnostics/;
 await refused(w=>{w.position='absent';},old);
 await refused(w=>{w.position.latest.withoutRecord=false;w.position.withoutRecord=[];},old);
 await refused(w=>{Object.assign(w.position.latest,{withoutRecord:false,runId:null,runAttempt:null});w.position.withoutRecord=[];},old);
 // The saved work of many long runs keeps no task from going on. A list beyond every bound proves nothing, whoever left its tags.
 const many=count=>w=>{w.refs.push(...Array.from({length:count-w.refs.length},(_,index)=>['202-1/'+(index+3),sha('9')]));};
 await refused(many(MAX_CHECKPOINT_REFS),/Recovery checkpoint inventory unavailable/);
 for(const count of [1000,5000]){const w=world();many(count)(w);assert.deepEqual((await w.development.authenticatedLifecycleCheckpoint(w.task.id)).checkpoint,w.start);}
}));

test('a later tag that a failed save of the recorded run left behind never stops the task',()=>withToken(async()=>{
 const ended=(failure,change=()=>{})=>{
  const w=world({receipt:blocked(101),refs:[['101-1/1',sha('0')],['101-1/3',sha('c')],['101-1/4',sha('9')]]});
  w.position={latest:{approvalId:'A',grantId:'gA',runId:'101',runAttempt:1,withoutRecord:false,startCheckpoint:null},withoutRecord:[]};
  const text=JSON.stringify({version:'bounded-execution-v1',taskId:w.task.id,runId:'101',completed:false,wipCheckpoint:w.record,...(failure?{wipFailure:'NATIVE_WIP_CHECKPOINT_DENIED'}:{}),snapshots:[{label:'final',head:sha('b'),status:[]}]});
  w.runs[101].artifacts={'native-execution-diagnostics':zip('native-metered-review.json.diagnostics.json',text)};change(w);return w;};
 const w=ended(true);assert.deepEqual((await w.development.authenticatedLifecycleCheckpoint(w.task.id)).checkpoint,w.start);
 // Without the run's own word the newest tag must be the record, as before. The same holds for a tag of another run or
 // attempt, for a recorded tag that is gone, and for a database without the function.
 for(const refused of [ended(false),ended(true,w=>{w.refs.push(['404-1/1',sha('8')]);}),ended(true,w=>{w.refs.push(['101-2/1',sha('8')]);}),ended(true,w=>{w.refs=w.refs.filter(([suffix])=>suffix!=='101-1/3');}),ended(true,w=>{w.position='absent';})])
  await assert.rejects(refused.development.authenticatedLifecycleCheckpoint(refused.task.id),/Latest durable checkpoint changed/);
}));

test('a first run without a record goes back to the attested baseline; a tag of any other run still refuses',()=>withToken(async()=>{
 const start=w=>({kind:'first-run-baseline',version:1,taskId:w.task.id,projectId:w.ids.project,scopeHash:w.context.scopeHash,checkpointSha:sha('1'),runId:''});
 const first=refs=>{const w=world({refs});w.baseline=start(w);w.position.latest.startCheckpoint=w.baseline;return w;};
 const w=first([['202-1/1',sha('9')],['202-1/2',sha('8')]]);
 assert.deepEqual((await w.development.authenticatedLifecycleCheckpoint(w.task.id)).checkpoint,w.baseline);
 const other=first([['202-1/1',sha('9')],['404-1/1',sha('8')]]);
 await assert.rejects(other.development.authenticatedLifecycleCheckpoint(other.task.id),/A durable checkpoint exists for a task the database attests never ran/);
 const unlisted=first([['202-1/1',sha('9')]]);unlisted.position.withoutRecord=[];
 await assert.rejects(unlisted.development.authenticatedLifecycleCheckpoint(unlisted.task.id),/A durable checkpoint exists/);
 const plain=first([]);plain.position='absent';
 assert.deepEqual((await plain.development.authenticatedLifecycleCheckpoint(plain.task.id)).checkpoint,plain.baseline,'a database without the function keeps the first-run rule');
}));

const running=(change={},receipt=blocked(101))=>{const w=world({status:'submitted',receipt,runs:{202:change}});w.position={latest:{approvalId:'B',grantId:'gB',runId:'202',runAttempt:1,withoutRecord:false,startCheckpoint:w.start},withoutRecord:[]};return w;};
const completion=receipt=>({'agent-completion':zip('agent-result.json',JSON.stringify(receipt))});

test('the granted run is read by its number, however many runs came after it',()=>withToken(async()=>{
 const w=running({old:true,artifacts:completion({...blocked(202),stop:{kind:'infrastructure',phase:'implementation',continuable:true,detail:'x'}})});
 const updated=await w.development.reconcileDevelopment(structuredClone(w.task));
 assert.deepEqual([updated.status,updated.external.receipt.run_id,updated.external.receipt.stop],['blocked',202,'infrastructure']);
 assert.deepEqual([w.seen.lists,w.seen.requests],[0,['run 202']]);
 // GitHub counts whole seconds: a run created in the second of its claim is still the run that took the grant.
 const second=running({created_at:'2026-12-01T00:00:00Z',artifacts:completion(blocked(202))});
 assert.equal((await second.development.reconcileDevelopment(structuredClone(second.task))).external.receipt.run_id,202);
 // A run still in progress changes nothing. The saved receipt of the granted run is final for a stopped task.
 const open=running({status:'in_progress',conclusion:null});
 const waiting=await open.development.reconcileDevelopment(structuredClone(open.task));assert.deepEqual([waiting.status,waiting.external],['submitted',open.task.external]);
 const done=running({},blocked(202));done.task.status='blocked';
 assert.deepEqual(await done.development.reconcileDevelopment(structuredClone(done.task)),done.task);assert.equal(done.seen.writes,0);
 // Without that knowledge, and for the approval of another dispatch, the run is looked for among the latest runs as before.
 for(const change of [w=>{w.position='absent';},w=>{w.position.latest.approvalId='A';delete w.rows.benchmark_native_spending_approvals[1].developer_authority.deliveryAuthorization;},w=>{w.position.latest.runId=null;}]){
  const latest=running({artifacts:completion(blocked(202))});change(latest);
  assert.equal((await latest.development.reconcileDevelopment(structuredClone(latest.task))).external.receipt.run_id,202);assert.equal(latest.seen.lists,1);
 }
 // A verification, a provider run and an authorized recovery bring results of their own, never the one of that coding run.
 for(const [external,run] of [[{verificationSince:'2026-12-01T01:00:00Z'},204],[{providerExecutionRelease:sha('8')},202],[{checkpointRecoveryAuthorizationId:'C',checkpointRecoveryDispatchClaimedAt:'2026-12-01T00:00:00Z'},202]]){
  const other=running({artifacts:completion(blocked(202))});Object.assign(other.task.external,external);
  other.runs[204]={...other.runs[202],id:204,path:'.github/workflows/project-reverify.yml',created_at:'2026-12-01T01:00:30Z',artifacts:completion(blocked(204))};
  const result=await other.development.reconcileDevelopment(structuredClone(other.task));
  assert.deepEqual([result.external.receipt.run_id,other.seen.lists,other.seen.requests],[run,1,[]],JSON.stringify(external));
 }
}));

test('of two runs of one dispatch only the one that holds the grant brings the result',()=>withToken(async()=>{
 // The second run was denied because the first one held the grant, and its receipt is there first.
 const w=running({status:'in_progress',conclusion:null});w.runs[203]={...w.runs[202],id:203,status:'completed',conclusion:'failure',artifacts:completion(blocked(203))};
 const waiting=await w.development.reconcileDevelopment(structuredClone(w.task));
 assert.deepEqual([waiting.status,waiting.external],['submitted',w.task.external],'the receipt of the denied run is not the result');
 // While the holder of the grant cannot be read, no receipt is taken at all.
 const known=w.position,writes=w.seen.writes;w.position='error';
 await assert.rejects(w.development.reconcileDevelopment(structuredClone(w.task)),/Granted runs of the task unavailable/);assert.equal(w.seen.writes,writes);
 w.position=known;Object.assign(w.runs[202],{status:'completed',conclusion:'failure',artifacts:completion(blocked(202))});
 const done=await w.development.reconcileDevelopment(structuredClone(w.task));
 assert.deepEqual([done.status,done.external.receipt.run_id],['blocked',202]);
}));

test('a granted run that ended without a readable receipt becomes a stop the server observed, after an hour and only on complete evidence',()=>withToken(async()=>{
 const observed={...blocked(202),checks:{build:'',test:'',review:'',repair:'',retest:'',final_review:''},stop:'infrastructure',continuable:true};
 const torn=zip('agent-result.json','{"version":1,'),garbled=Buffer.from('not an archive');
 for(const change of [{},{conclusion:'cancelled'},{artifacts:{'agent-completion':torn}},{artifacts:{'agent-completion':garbled}},{artifacts:completion({...blocked(202),issue_number:8})}]){
  const w=running(change),updated=await w.development.reconcileDevelopment(structuredClone(w.task));
  const {stopDetail,...receipt}=updated.external.receipt;
  assert.equal(updated.status,'blocked');assert.deepEqual(receipt,observed);
  assert.deepEqual({...stopDetail,detail:null},{kind:'infrastructure',phase:'server-observed',continuable:true,detail:null});
  assert.match(stopDetail.detail,new RegExp('ended \\('+(change.conclusion??'failure')+'\\).*The server observed this end; the run did not report it'));
  assert.equal(updated.details,stopDetail.detail);assert.equal(updated.external.prUrl,null);assert.equal(updated.external.developerApprovalId,'B');
  // What the run left is recorded with it: nothing, so the run is one without a record.
  assert.deepEqual(w.evidence.map(row=>[row.p_run,row.p_attempt,row.p_status,row.p_reason]),[['202',1,'unavailable','artifact_missing']]);
 }
 // Not before the run is over for long enough, not from an incomplete listing, never while the bytes are not the archive.
 const early=running({updated_at:new Date(Date.now()-HOUR+60_000).toISOString()});
 assert.equal((await early.development.reconcileDevelopment(structuredClone(early.task))).status,'submitted');
 const partial=running({total:3});assert.equal((await partial.development.reconcileDevelopment(structuredClone(partial.task))).status,'submitted');
 for(const change of [{artifacts:completion(blocked(202)),download:garbled},{artifacts:{'agent-completion':garbled},artifact:{digest:undefined}}]){
  const unread=running(change);await assert.rejects(unread.development.reconcileDevelopment(structuredClone(unread.task)));assert.equal(unread.seen.writes,0);assert.equal(unread.task.status,'submitted');
 }
 // Without knowledge of the granted run nothing is ever observed: a missing receipt is waited for as before.
 const unknown=running({});unknown.position='absent';
 assert.equal((await unknown.development.reconcileDevelopment(structuredClone(unknown.task))).status,'submitted');
}));

test('a refused record of the latest granted run is only late until the database has recorded what the run left',()=>withToken(async()=>{
 // Run 202 left diagnostics that no reader accepts, or none that can be listed yet.
 const broken=(run,change={})=>zip('native-metered-review.json.diagnostics.json',JSON.stringify({version:'bounded-execution-v1',taskId:run.ids.task,runId:'202',completed:false,snapshots:[],...change}));
 const pending=(change=()=>{},recorded=false)=>{const w=world();w.position={latest:{approvalId:'B',grantId:'gB',runId:'202',runAttempt:1,recorded,withoutRecord:false,startCheckpoint:w.start},withoutRecord:[]};change(w);return w;};
 const ask=w=>w.development.authenticatedLifecycleCheckpoint(w.task.id).then(()=>assert.fail('nothing is authenticated'),error=>error);
 const record=(w,phase)=>({...w.record,runId:'202',approvalId:'B',grantId:'gB',phase,ref:`refs/tags/katie-wip/${w.ids.task}/202-1/2`});
 for(const change of [()=>{},w=>{w.runs[202].artifacts={'native-execution-diagnostics':broken(w,{wipFailure:'NATIVE_WIP_CHECKPOINT_DENIED'})};},
  // The loader reads these records. The evidence that their phase requires is missing, so recovery refuses them.
  ...['repair','review'].map(phase=>w=>{w.runs[202].artifacts={'native-execution-diagnostics':broken(w,{wipCheckpoint:record(w,phase)})};})]){
  const early=await ask(pending(change));assert.deepEqual([early.reason,early.detail],['run_evidence_pending',{runId:'202'}],'a typed impediment that names the run and hands nothing over');
  // Once it is recorded, the refusal itself is the answer. So it is for a grant that named no run.
  assert.match((await ask(pending(change,true))).message,/^NATIVE_WIP_RECOVERY_DENIED: /);
  const w=pending(w=>{change(w);w.position.latest.runId=null;});assert.match((await ask(w)).message,/^NATIVE_WIP_RECOVERY_DENIED: /);
  assert.equal(w.evidence.length,0,'nothing that recovery refuses is stored');
 }
 // GitHub that cannot be read, and a record that contradicts the database, are no evidence that is still to come.
 const dark=pending(w=>{Object.defineProperty(w.runs,'202',{get(){throw Error('socket hang up');}});});assert.match((await ask(dark)).message,/socket hang up/);
}));

// The check of the upkeep for a granted run nobody waits for any more, run as written.
const source=readFileSync('lib/agents/development.ts','utf8'),from=source.indexOf('async function recoverEndedRun('),slice=stripTypeScriptTypes(source.slice(from,source.indexOf('\n}\n',from)+3));
test('a proposal that could not be prepared is an impediment only while its task still needs one',()=>withToken(async()=>{
 // Another pass or the mission worker may have been faster: the task goes on, and nothing is owed to it.
 const later=new Date(Date.now()+HOUR).toISOString(),earlier=new Date(Date.now()-HOUR).toISOString(),decided={developerDispatchSince:undefined};
 const prepared=async({status,external={},approval={}})=>{
  const w=world({status});Object.assign(w.task.external,external);for(const [key,value] of Object.entries(w.task.external))if(value===undefined)delete w.task.external[key];
  Object.assign(w.rows.benchmark_native_spending_approvals[1],{consumed_at:null,revoked_at:null,deadline:later,...approval});
  const answer=await w.development.prepareLifecycleOwnerProposal(w.task.id).then(value=>value.state,error=>error.reason);
  return [answer,w.seen.events];
 };
 const recorded=['exception_supersession_failed',[['project_events','exception_supersession_failed']]],none=['none',[]];
 assert.deepEqual(await prepared({status:'blocked'}),recorded,'a stopped task needs its next step');
 for(const status of ['submitted','ready'])assert.deepEqual(await prepared({status}),none,status);
 assert.deepEqual(await prepared({status:'dispatching'}),none,'its dispatch is on its way');
 assert.deepEqual(await prepared({status:'dispatching',external:decided}),none,'its plan waits for the dispatch');
 for(const approval of [{deadline:earlier},{consumed_at:earlier},{revoked_at:earlier}])assert.deepEqual(await prepared({status:'dispatching',external:decided,approval}),recorded,'that plan allows no dispatch any more: '+Object.keys(approval));
 assert.deepEqual(await prepared({status:'dispatching',external:{...decided,developerApprovalId:undefined,receipt:undefined}}),recorded,'its first plan is not made yet');
}));

test('the upkeep reads an ended run once it is settled and writes only the row it read',()=>withToken(async()=>{
 const seen=[],world=(change={})=>({grantedDispatchRun:async()=>202,repository:async()=>({owner:'owner',repo:'repo'}),runSettled:run=>run.settled,getDevelopmentProjectContext:async()=>({projectId:'p'}),acceptanceBinding:context=>context,
  github:()=>({actions:{getWorkflowRun:async args=>{seen.push(args);return {data:{status:'completed',settled:true,...change.run}};}}}),
  reconcileDevelopment:async(...args)=>{seen.push(args.slice(1));return {status:'blocked'};},...change});
 const check=change=>new Function(...Object.keys(world(change)),slice+';return recoverEndedRun;')(...Object.values(world(change)));
 const task={id:'t',status:'submitted',updated_at:'seen',external:{}};
 assert.equal(await check()(task),true);assert.deepEqual(seen,[{owner:'owner',repo:'repo',run_id:202},[{projectId:'p'},undefined,'seen']],'the row that was read is named');
 seen.length=0;
 for(const run of [{status:'in_progress'},{settled:false}])assert.equal(await check({run})(task),false);
 assert.equal(seen.length,2,'one look at the run and nothing else');seen.length=0;
 for(const [other,change] of [[{...task,status:'blocked'}],[{...task,updated_at:undefined}],[task,{grantedDispatchRun:async()=>null}]])assert.equal(await check(change)(other),false);
 assert.equal(seen.length,0,'no run is known, or nothing is open: GitHub is not asked');
 assert.equal(await check({getDevelopmentProjectContext:async()=>null})(task),false);
 assert.equal(await check({reconcileDevelopment:async()=>({status:'submitted'})})(task),false,'nothing was recorded');
 // The save itself: a row that changed in the meantime is left alone.
 const w=running({});await assert.rejects(w.development.reconcileDevelopment(structuredClone(w.task),undefined,undefined,'an earlier state'),/changed while its run was read; nothing was overwritten/);
 assert.deepEqual([w.seen.writes,w.task.status],[0,'submitted']);
 assert.equal((await w.development.reconcileDevelopment(structuredClone(w.task),undefined,undefined,w.task.updated_at)).status,'blocked');
}));
