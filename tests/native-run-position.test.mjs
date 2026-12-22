import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import {createNativeWipCheckpointer} from '../scripts/benchmark/native-wip-checkpoint.mjs';
import {recoveryCompletedEvidence,prepareRecovery,recoveryRefs,validateRecoveryRecords,loadRecoveryDiagnostics} from '../scripts/benchmark/native-wip-recovery.mjs';
import {executeNativeDevelopmentLifecycle} from '../scripts/benchmark/native-development-lifecycle.mjs';
import {worktreeEvidence,sanitizeEvidence} from '../scripts/benchmark/native-execution-evidence.mjs';
import {readNativeDeliveryPlan,nativeStop,classifyNativeStop,nativeStopError} from '../scripts/benchmark/native-run-policy.mjs';
import {projectMarker,contractHash} from '../scripts/project-context.mjs';

// The host's own statements, executed unchanged: its checkpoint functions, how it records what the lifecycle
// completed, what it does when the authority of a phase has ended, and how every run ends.
const host=readFileSync(new URL('../scripts/benchmark/native-development-host.mjs',import.meta.url),'utf8');
const line=start=>{const found=host.split('\n').filter(text=>text.startsWith(start));assert.equal(found.length,1,'one host statement starts with '+start);return found[0];};
const functions=(()=>{
 const text=host.slice(host.indexOf('const preserveWip=()=>{'));
 const end=['let runHandled=false;','const commitCandidate='].map(mark=>text.indexOf(mark)).find(at=>at>0);
 return text.slice(0,end);
})();
const snapshotOf=line('const snapshot=label=>');
const completed=line('  onCompleted:(evidence,full)=>').slice('  onCompleted:'.length,-'});'.length);
const authorityEnded=line('  if(phaseLiveError||phaseLive!==true){');
const runEnd=host.slice(host.indexOf(' try{preserveWip();}catch{'),host.indexOf(' // Upload only the exact capture'));
const finalState=line(" snapshot('final');saveDiagnostics();");
// The host prepares the run inside a guard of its own, opened once its checkpoint functions exist; the last handler
// of the file closes it.
const guardOpen=(()=>{const from=host.indexOf('let runHandled=false;'),to=host.indexOf('\n',host.indexOf('try{',from));return from<0?'':host.slice(from,to+1);})();
const preparationHandler=host.slice(host.lastIndexOf('\n}catch(error){\n'));

// A bounded single-entry ZIP, matching the immutable GitHub artifact transport.
function archive(value){
 const name=Buffer.from('native-metered-review.json.diagnostics.json'),body=Buffer.from(JSON.stringify(value));
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(name.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(name.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+body.length,16);
 return Buffer.concat([local,name,body,central,name,end]);
}
const plan={kind:'delivery-plan-v1',native:{model:'gpt-5.3-codex',phases:{implementation:{maxCalls:5,maxTokens:500},repair:{maxCalls:5,maxTokens:500},review:{maxCalls:5,maxTokens:500},final_review:{maxCalls:5,maxTokens:500}},
 rounds:{maxRepairs:1,maxReviews:1},run:{timeoutSeconds:3600},maxCalls:100,maxTokens:100000}};
const bounds=readNativeDeliveryPlan({delivery:plan});

// A real repository with a durable remote. `laterPackage` starts the run from source that earlier work packages
// delivered, so the commit the run starts from differs from the project's original baseline.
function fixture(t,{laterPackage=false}={}){
 const root=mkdtempSync(join(tmpdir(),'native-position-')),remote=join(root,'remote.git'),workspace=join(root,'runner');
 t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(workspace);
 const command=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
 const git=(...args)=>command(workspace,...args);
 const file=(path,contents)=>{mkdirSync(dirname(join(workspace,path)),{recursive:true});writeFileSync(join(workspace,path),contents);};
 command(root,'init','--bare','-q',remote);git('init','-q');git('config','user.name','Position fixture');git('config','user.email','position@example.invalid');
 file('README.md','trusted baseline');git('add','.');git('commit','-qm','baseline');const baseline=git('rev-parse','HEAD');
 if(laterPackage){file('app/pilot/first/a.mjs','delivered by an earlier package');git('add','.');git('commit','-qm','earlier package');}
 const start=git('rev-parse','HEAD');
 git('remote','add','origin',remote);git('push','-q','origin','HEAD:refs/heads/start');
 const contract={path:'/',scenarios:[{name:'state',steps:[{action:'expectText',selector:'#state',value:'Ready'}]}]};
 const context={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:start,baselineSha:baseline,
  allowedPaths:[laterPackage?'app/pilot/second/':'app/pilot/'],...(laterPackage?{cumulativePaths:['app/pilot/']}:{}),contractHash:contractHash(contract),contract};
 const source=laterPackage?'app/pilot/second/a.mjs':'app/pilot/a.mjs';
 const requestFile=join(root,'request');writeFileSync(requestFile,projectMarker(context));
 const project={id:context.projectId,approved_hash:'scope',approval_hash:'scope',active_mission_id:'mission'};
 const taskId='22222222-2222-4222-8222-222222222222';
 // The authority each run executed under: its own consumed approval and its own grant.
 const rows=new Map([['mission_assignments:'+taskId,{id:taskId,mission_id:'mission'}],['project_runs:mission',{project_id:project.id,binding:{...context,scopeHash:'scope'}}]]);
 const identity=run=>{
  const approvalId='approval-'+run,grantId='grant-'+run,executionEpoch=Number(run)-200;
  rows.set('benchmark_native_spending_approvals:'+approvalId,{id:approvalId,task_id:taskId,project_id:project.id,trial_id:null,account_id:'account',consumed_at:'2026-10-31',actor_id:'owner',owner_id:'owner',protocol_digest:'protocol',model:'gpt-5.3-codex',developer_authority:{version:'ordinary-developer-v1'}});
  rows.set('benchmark_execution_grants:'+grantId,{id:grantId,mission_assignment_id:taskId,project_id:project.id,trial_id:null,account_id:'account',execution_epoch:executionEpoch,owner_actor_id:'owner',repository:'mfackrell/katie',protocol_digest:'protocol',model:'gpt-5.3-codex',deadline:'2026-10-30',developer_approval_id:approvalId});
  return {taskId,projectId:project.id,trialId:null,authorityKind:'ordinary-developer',approvalId,grantId,executionEpoch,approvedScopeHash:'scope',runId:run,runAttempt:'1'};
 };
 const readOne=async(table,_column,value)=>{const row=rows.get(table+':'+value);assert.ok(row,'no '+table+' row for '+value);return structuredClone(row);};
 // The blocked task as the next run of it finds it: its receipt names the run whose diagnostics are authenticated.
 const blocked=run=>({id:taskId,repository_full_name:'mfackrell/katie',external:{issueNumber:829,receipt:{issue_number:829,run_id:Number(run),repository:'mfackrell/katie',outcome:'BLOCKED'}}});
 const evidence=diagnostics=>async(path,binary)=>{
  const run=Number(diagnostics.runId);
  if(binary)return archive(diagnostics);
  if(path.endsWith('/actions/runs/'+run))return {id:run,status:'completed',conclusion:'failure',event:'workflow_dispatch',path:'.github/workflows/autonomous-development.yml',head_branch:'main',repository:{full_name:'mfackrell/katie'},head_repository:{full_name:'mfackrell/katie'},head_sha:'a'.repeat(40),run_attempt:1};
  return {total_count:1,artifacts:[{id:456,name:'native-execution-diagnostics',expired:false,size_in_bytes:1000,workflow_run:{id:run,head_sha:'a'.repeat(40)}}]};
 };
 const refs=()=>recoveryRefs(workspace,taskId);
 const newRunner=()=>{rmSync(workspace,{recursive:true,force:true});command(root,'clone','-q','--branch','start',remote,workspace);};
 // What the next run of the task does before anything is granted: authenticate the stopped run's diagnostics,
 // validate its checkpoint against the recorded authority, and restore it into a new runner.
 const authenticate=async diagnostics=>{
  const loaded=await loadRecoveryDiagnostics({task:blocked(diagnostics.runId),repository:'mfackrell/katie',github:evidence(JSON.parse(JSON.stringify(diagnostics)))});
  assert.ok(loaded.record,'the diagnostics identify a checkpoint');
  const completedEvidence=recoveryCompletedEvidence(loaded.record,loaded.diagnostics);
  await validateRecoveryRecords({completedEvidence,record:loaded.record,task:blocked(diagnostics.runId),context,project,trialId:null,authorityKind:'ordinary-developer',accountId:'account',readOne});
  return {record:loaded.record,completedEvidence};
 };
 const restore=async diagnostics=>{
  const {record,completedEvidence}=await authenticate(diagnostics);newRunner();
  return prepareRecovery({completedEvidence,workspace,tempRoot:root,toolsRoot:resolve('scripts'),requestFile,context,record,refs:refs()}).restore();
 };
 return {root,remote,workspace,git,file,command,context,baseline,start,source,requestFile,project,taskId,identity,readOne,blocked,evidence,refs,newRunner,authenticate,restore};
}

// One run of the host from the point where its checkpointer exists to its end. `stage` is what happens in between.
function hostContext(f,{run,grantId,recovery=null,phase=null,lastCompleted,diagnostics={},globals={}}){
 const identity=f.identity(run),head=f.git('rev-parse','HEAD');
 const context={diagnostics:{taskId:f.taskId,runId:run,completed:false,phases:[],snapshots:[],...diagnostics},saves:0,grantId:grantId===undefined?identity.grantId:grantId,
  trustedCheckpointSha:head,activeWipPhase:phase,lastCompleted:lastCompleted??recovery?.checkpointEvidence??recovery?.lastCompleted??{checkpointSha:head},recovery,capacityRecovery:recovery,capacityNotRequiredStages:new Set(),
  boundary:{root:f.workspace},diagnosticSecrets:[],worktreeEvidence,sanitizeEvidence,nativeStop,classifyNativeStop,denied:message=>{throw Error('NATIVE_HOST_DENIED: '+message);},failure:null,phases:[],
  console:{log:text=>context.log.push(String(text))},log:[],...globals};
 context.saveDiagnostics=()=>{context.saves++;};
 context.wip=createNativeWipCheckpointer({workspace:f.workspace,tempRoot:f.root,toolsRoot:resolve('scripts'),requestFile:f.requestFile,context:f.context,identity,secrets:[],expectedHead:()=>context.trustedCheckpointSha});
 return context;
}
const plain=value=>value===undefined||value===null?null:JSON.parse(JSON.stringify(value));
const outcome=context=>({diagnostics:context.diagnostics,record:plain(context.diagnostics.wipCheckpoint),saves:context.saves,failure:context.failure,phases:plain(context.phases),
 armed:plain(context.activeWipPhase),log:context.log});
// A run that ends without the lifecycle having been reached, or after `stage` changed its state.
function endRun(f,options={}){
 const context=hostContext(f,options);
 vm.runInNewContext(snapshotOf+'\n'+functions+'\n'+(options.stage??'')+'\n'+runEnd+finalState,context);
 return outcome(context);
}
// A run of the actual lifecycle under a delivery plan whose first paid phase ends the run: `worker` is what the
// phase's process did to the workspace before it failed, `live:false` ends the phase's authority before it starts.
async function lifecycleRun(f,{worker=()=>{},live=true,deadline=null,...options}){
 const context=hostContext(f,options);
 Object.assign(context,{lifecycle:executeNativeDevelopmentLifecycle,bounds,deadline,worker,phaseLiveError:null,phaseLive:live,
  commitCandidate:async()=>assert.fail('no candidate is committed'),verifyCandidate:async()=>assert.fail('nothing is verified')});
 await vm.runInNewContext('(async()=>{\n'+snapshotOf+'\n'+functions+'\nconst onCompleted='+completed+';\ntry{\n'+
  ' await lifecycle({recovery,bounds,deadline,verifyFirst:true,qualifiedLifecycle:true,observations:[],commitCandidate,verifyCandidate,onCompleted,\n'+
  '  runPhase:async(phase,findings=\'\',options={})=>{\n   phases.push({phase,budget:options.budget??null});\n'+authorityEnded+'\n'+
  '   activeWipPhase={phase,reviewFindings:findings};await worker(phase);preserveWip();\n'+
  '   throw Error(\'NATIVE_HOST_DENIED: native \'+phase+\' failed; evidence retained\');\n  }});\n'+
  '}catch(error){failure=error;}finally{\n'+runEnd+finalState+'\n}\n})()',context);
 return outcome(context);
}
const tree=(f,commit)=>f.git('rev-parse',commit+'^{tree}');

const rounds=(implementations,repairs)=>({key:bounds.key,implementations,repairs,reviews:0,finals:0});

test('a granted run that changed nothing and reached no phase leaves one boundary checkpoint that the next run restores',async t=>{
 for(const laterPackage of [false,true]){
  const f=fixture(t,{laterPackage});
  if(laterPackage)assert.notEqual(f.context.baseSha,f.context.baselineSha);
  const run=endRun(f,{run:'201'}),record=run.record;
  assert.ok(record,'the run saved a checkpoint of its own');
  assert.deepEqual(f.refs(),[{checkpointSha:record.checkpointSha,ref:'refs/tags/katie-wip/'+f.taskId+'/201-1/1'}]);
  assert.deepEqual({version:record.version,kind:record.kind,verification:record.verification,phase:record.phase,runId:record.runId,runAttempt:record.runAttempt,approvalId:record.approvalId,grantId:record.grantId,
   originalBaselineSha:record.originalBaselineSha,baseSha:record.baseSha,completedCheckpointSha:record.completedCheckpointSha,sourceTreeSha:record.sourceTreeSha,reviewFindings:record.reviewFindings,lastCompleted:record.lastCompleted},
  {version:2,kind:'native-unverified-wip',verification:'unverified',phase:'implementation',runId:'201',runAttempt:'1',approvalId:'approval-201',grantId:'grant-201',
   originalBaselineSha:f.baseline,baseSha:f.start,completedCheckpointSha:f.start,sourceTreeSha:tree(f,f.start),reviewFindings:'',lastCompleted:{checkpointSha:f.start}});
  assert.equal(run.diagnostics.wipFailure,undefined);assert.equal(run.saves,2);
  // The diagnostics identify the checkpoint: exactly one final state, at the commit the checkpoint completed.
  assert.deepEqual(run.diagnostics.snapshots.map(({label,head,status})=>({label,head,status})),[{label:'final',head:f.start,status:[]}]);
  const restored=await f.restore(run.diagnostics);
  assert.deepEqual({phase:restored.phase,checkpointSha:restored.checkpointSha,completedCheckpointSha:restored.completedCheckpointSha,lastCompleted:restored.lastCompleted},
   {phase:'implementation',checkpointSha:record.checkpointSha,completedCheckpointSha:f.start,lastCompleted:{checkpointSha:f.start}});
  assert.equal(f.git('rev-parse','HEAD'),f.start);assert.equal(f.git('status','--porcelain'),'');
  // Without the checkpoint the same diagnostics prove nothing a later work package could continue from.
  const bare=Object.fromEntries(Object.entries(run.diagnostics).filter(([field])=>field!=='wipCheckpoint'));
  if(laterPackage)await assert.rejects(loadRecoveryDiagnostics({task:f.blocked('201'),repository:'mfackrell/katie',github:f.evidence(bare)}),/diagnostics do not identify unfinished same-task WIP/);
 }
});

test('a first phase that ended without writing anything leaves the same boundary, and unfinished source is preserved as before',async t=>{
 const f=fixture(t);
 // The phase was armed and its process ended: nothing to preserve, so the position of the run is recorded.
 const untouched=endRun(f,{run:'201',phase:{phase:'implementation',reviewFindings:''}});
 assert.ok(untouched.record,'the run saved a checkpoint of its own');
 assert.equal(untouched.record.version,2);assert.equal(untouched.record.phase,'implementation');assert.equal(untouched.record.sourceTreeSha,tree(f,f.start));
 assert.equal(f.refs().length,1);
 await f.authenticate(untouched.diagnostics);
 // Unfinished source: the existing checkpoint of the phase, and nothing beside it.
 f.file(f.source,'unfinished implementation');
 const dirty=endRun(f,{run:'202',phase:{phase:'implementation',reviewFindings:''}});
 assert.equal(dirty.record.version,1);assert.equal(dirty.record.phase,'implementation');assert.notEqual(dirty.record.sourceTreeSha,tree(f,f.start));
 assert.deepEqual(f.refs().map(entry=>entry.ref).sort(),['201-1/1','202-1/1'].map(name=>'refs/tags/katie-wip/'+f.taskId+'/'+name));
 assert.deepEqual(dirty.armed,{phase:'implementation',reviewFindings:''});
 const restored=await f.restore(dirty.diagnostics);
 assert.equal(restored.phase,'implementation');assert.equal(readFileSync(join(f.workspace,f.source),'utf8'),'unfinished implementation');
 // An interrupted attempt left source; the host preserved it and reset the workspace for the second attempt, which
 // wrote nothing. The preserved source stays the checkpoint of the run.
 f.newRunner();f.file(f.source,'interrupted attempt');
 const retried=endRun(f,{run:'203',phase:{phase:'implementation',reviewFindings:''},stage:'preserveWip();reset();',globals:{reset:()=>{f.git('reset','-q','--hard',f.start);f.git('clean','-qfd');}}});
 assert.equal(f.git('status','--porcelain'),'');assert.equal(retried.record.version,1);assert.notEqual(retried.record.sourceTreeSha,tree(f,f.start));
 assert.deepEqual(f.refs().map(entry=>entry.ref).sort(),['201-1/1','202-1/1','203-1/1'].map(name=>'refs/tags/katie-wip/'+f.taskId+'/'+name));
 await f.restore(retried.diagnostics);
 assert.equal(readFileSync(join(f.workspace,f.source),'utf8'),'interrupted attempt');
});

test('nothing is recorded without an execution grant, after a failed save, for a completed run, or once the workspace left its start',async t=>{
 const f=fixture(t),other='f'.repeat(40);
 const none=(label,options,prepare=()=>{})=>{
  prepare();const run=endRun(f,{run:'201',...options});
  assert.equal(run.record,null,label);assert.deepEqual(f.refs(),[],label);assert.equal(run.armed,null,label);
  if(!options.diagnostics?.wipFailure)assert.equal(run.diagnostics.wipFailure,undefined,label);
  return run;
 };
 // Provider execution holds no grant id; a run that was refused its grant never reaches this point at all.
 none('provider execution',{grantId:true});none('no grant',{grantId:null});
 assert.equal(none('failed save',{diagnostics:{wipFailure:'NATIVE_WIP_CHECKPOINT_DENIED'}}).diagnostics.wipFailure,'NATIVE_WIP_CHECKPOINT_DENIED');
 none('completed run',{diagnostics:{completed:true}});
 // A candidate was committed after the start: its own checkpoints describe the run.
 none('candidate committed',{stage:'trustedCheckpointSha='+JSON.stringify(other)+';'});
 // Source nobody restored and no phase wrote is not the position the run started from.
 none('unexplained source',{},()=>f.file(f.source,'source of unknown origin'));
 rmSync(join(f.workspace,'app'),{recursive:true,force:true});
 // The workspace no longer stands at the commit the run started from.
 f.file(f.source,'committed outside the trusted host');f.git('add','.');f.git('commit','-qm','moved');
 const moved=hostContext(f,{run:'201'});moved.trustedCheckpointSha=f.start;moved.lastCompleted={checkpointSha:f.start};
 vm.runInNewContext(snapshotOf+'\n'+functions+'\n'+runEnd+finalState,moved);
 assert.equal(moved.diagnostics.wipCheckpoint,undefined);assert.equal(moved.diagnostics.wipFailure,undefined);assert.equal(moved.activeWipPhase,null);assert.deepEqual(f.refs(),[]);
 f.git('reset','-q','--hard',f.start);
 // The same run with its grant, unfinished, at its start: the one case that is recorded.
 const granted=endRun(f,{run:'201'});
 assert.ok(granted.record,'the run saved a checkpoint of its own');assert.equal(f.refs().length,1);
 assert.deepEqual(granted.armed,{phase:'implementation',reviewFindings:'',boundary:true});
});

test('a save that fails is retained as a failure and never thrown past the end of the run',async t=>{
 const f=fixture(t);
 // The durable remote cannot be reached: the run still ends with its diagnostics and its final state.
 f.git('remote','set-url','origin',join(f.root,'missing.git'));
 const run=endRun(f,{run:'201'});
 assert.equal(run.diagnostics.wipFailure,'NATIVE_WIP_CHECKPOINT_DENIED');assert.equal(run.record,null);
 assert.deepEqual(run.diagnostics.snapshots.map(({label,head})=>({label,head})),[{label:'final',head:f.start}]);assert.ok(run.saves>=2);
 f.git('remote','set-url','origin',f.remote);assert.deepEqual(f.refs(),[]);
});

test('a successor that restored a checkpoint and stopped before any phase leaves its own checkpoint at the same position',async t=>{
 const f=fixture(t,{laterPackage:true});
 const first=endRun(f,{run:'201'});
 // The successor restored the unchanged start; it stops before its first phase.
 const second=endRun(f,{run:'202',recovery:await f.restore(first.diagnostics)});
 assert.ok(second.record,'the run saved a checkpoint of its own');
 assert.deepEqual({version:second.record.version,phase:second.record.phase,runId:second.record.runId,approvalId:second.record.approvalId,grantId:second.record.grantId,completedCheckpointSha:second.record.completedCheckpointSha,sourceTreeSha:second.record.sourceTreeSha,lastCompleted:second.record.lastCompleted},
  {version:2,phase:'implementation',runId:'202',approvalId:'approval-202',grantId:'grant-202',completedCheckpointSha:f.start,sourceTreeSha:tree(f,f.start),lastCompleted:{checkpointSha:f.start}});
 assert.notEqual(second.record.checkpointSha,first.record.checkpointSha);assert.equal(f.refs().length,2);
 // The next successor's phase wrote source and failed: the existing checkpoint of unfinished source.
 let recovery=await f.restore(second.diagnostics);
 f.file(f.source,'unfinished implementation');
 const third=endRun(f,{run:'203',recovery,phase:{phase:'implementation',reviewFindings:''}});
 assert.equal(third.record.version,1);assert.equal(third.record.runId,'203');
 // A run that restored that source and stopped before any phase continued it records it again as its own.
 recovery=await f.restore(third.diagnostics);
 assert.equal(readFileSync(join(f.workspace,f.source),'utf8'),'unfinished implementation');
 const fourth=endRun(f,{run:'204',recovery});
 assert.ok(fourth.record,'the run saved a checkpoint of its own');
 assert.deepEqual({version:fourth.record.version,phase:fourth.record.phase,runId:fourth.record.runId,completedCheckpointSha:fourth.record.completedCheckpointSha,sourceTreeSha:fourth.record.sourceTreeSha},
  {version:2,phase:'implementation',runId:'204',completedCheckpointSha:f.start,sourceTreeSha:third.record.sourceTreeSha});
 assert.deepEqual(fourth.armed,{phase:'implementation',reviewFindings:'',boundary:true});
 await f.restore(fourth.diagnostics);
 assert.equal(readFileSync(join(f.workspace,f.source),'utf8'),'unfinished implementation');assert.equal(f.git('rev-parse','HEAD'),f.start);
 assert.equal(f.refs().length,4);
});

test('a successor restored into an unfinished repair keeps that position, its findings and its completed evidence',async t=>{
 const f=fixture(t);
 // A completed implementation and its review; the repair that followed left unfinished source.
 f.file('app/pilot/a.mjs','implementation a');f.git('add','.');f.git('commit','-qm','completed implementation');
 const candidate=f.git('rev-parse','HEAD'),findings='CHANGES_REQUESTED Fix a\nTrusted deterministic verification: one deterministic finding';
 const lastCompleted={checkpointSha:candidate,modelCall:{requestKey:'historical-call',operationId:'historical-operation',actualTokens:120,settlement:'settled'},phase:'review',
  review:{phase:'review',verdict:'changes_requested',findings:'Fix a'},verification:{head:candidate,passed:false,detail:'one deterministic finding'}};
 f.file('app/pilot/a.mjs','unfinished repair a');
 const first=endRun(f,{run:'201',phase:{phase:'repair',reviewFindings:findings},lastCompleted});
 assert.equal(first.record.version,1);assert.equal(first.record.phase,'repair');
 // The paid review that preceded the repair, as the ledgers recorded it under the first run's grant.
 const call={'benchmark_budget_calls:historical-operation':{id:'historical-operation',account_id:'account',request_key:'historical-call',legacy_mission_call_id:'historical-call',actual_tokens:120,reserved_tokens:4096,state:'settled',provider_receipt_at:'retained'},
  'mission_calls:historical-call':{id:'historical-call',job_id:f.taskId,lease:'grant-201',actual_tokens:120,reserved_tokens:4096}};
 const withCall=async(table,column,value)=>call[table+':'+value]?structuredClone(call[table+':'+value]):f.readOne(table,column,value);
 const restore=async diagnostics=>{
  const loaded=await loadRecoveryDiagnostics({task:f.blocked(diagnostics.runId),repository:'mfackrell/katie',github:f.evidence(JSON.parse(JSON.stringify(diagnostics)))});
  const completedEvidence=recoveryCompletedEvidence(loaded.record,loaded.diagnostics);
  await validateRecoveryRecords({completedEvidence,record:loaded.record,task:f.blocked(diagnostics.runId),context:f.context,project:f.project,trialId:null,authorityKind:'ordinary-developer',accountId:'account',readOne:withCall});
  f.newRunner();
  return prepareRecovery({completedEvidence,workspace:f.workspace,tempRoot:f.root,toolsRoot:resolve('scripts'),requestFile:f.requestFile,context:f.context,record:loaded.record,refs:f.refs()}).restore();
 };
 const second=endRun(f,{run:'202',recovery:await restore(first.diagnostics)});
 assert.ok(second.record,'the run saved a checkpoint of its own');
 assert.deepEqual({version:second.record.version,phase:second.record.phase,runId:second.record.runId,grantId:second.record.grantId,reviewFindings:second.record.reviewFindings,completedCheckpointSha:second.record.completedCheckpointSha,sourceTreeSha:second.record.sourceTreeSha,lastCompleted:second.record.lastCompleted},
  {version:2,phase:'repair',runId:'202',grantId:'grant-202',reviewFindings:first.record.reviewFindings,completedCheckpointSha:candidate,sourceTreeSha:first.record.sourceTreeSha,lastCompleted});
 assert.match(second.record.reviewFindings,/^CHANGES_REQUESTED Fix a Trusted deterministic verification: /);
 const restored=await restore(second.diagnostics);
 assert.deepEqual({phase:restored.phase,reviewFindings:restored.reviewFindings,completedCheckpointSha:restored.completedCheckpointSha},{phase:'repair',reviewFindings:first.record.reviewFindings,completedCheckpointSha:candidate});
 assert.equal(f.git('rev-parse','HEAD'),candidate);assert.equal(readFileSync(join(f.workspace,'app/pilot/a.mjs'),'utf8'),'unfinished repair a');
});

test('before the implementation produced a candidate the lifecycle publishes only the round count of the plan',async()=>{
 const published=[],sha='a'.repeat(40);
 const stopped=recovery=>executeNativeDevelopmentLifecycle({recovery,bounds,verifyFirst:true,qualifiedLifecycle:true,
  runPhase:async phase=>{throw Error('NATIVE_HOST_DENIED: native '+phase+' failed; evidence retained');},commitCandidate:async()=>assert.fail('no candidate'),verifyCandidate:async()=>assert.fail('no verification'),
  onCompleted:evidence=>{published.push(JSON.parse(JSON.stringify(evidence)));}});
 const at=completed=>({phase:'implementation',completedCheckpointSha:sha,lastCompleted:{checkpointSha:sha,nativeRounds:completed}});
 await assert.rejects(stopped(null),/native implementation failed/);
 assert.deepEqual(published.splice(0),[{nativeRounds:rounds(1,0)}]);
 // Restored at the same position: the implementation takes the plan's next round and nothing else is claimed.
 await assert.rejects(stopped(at(rounds(1,0))),/native implementation failed/);
 assert.deepEqual(published.splice(0),[{nativeRounds:rounds(1,1)}]);
 // No round left: the stop is published the same way.
 await assert.rejects(stopped(at(rounds(1,1))),error=>error.nativeStop?.kind==='plan_exhausted'&&error.nativeStop.phase==='implementation');
 assert.deepEqual(published.splice(0),[{nativeRounds:rounds(1,1)}]);
 // Once a candidate exists the complete state is published as before.
 await assert.rejects(executeNativeDevelopmentLifecycle({recovery:null,bounds,verifyFirst:true,qualifiedLifecycle:true,runPhase:async()=>null,commitCandidate:async()=>sha,
  verifyCandidate:async()=>{throw Error('stopped after the candidate');},onCompleted:evidence=>{published.push(JSON.parse(JSON.stringify(evidence)));}}),/stopped after the candidate/);
 assert.deepEqual(published[0],{nativeRounds:rounds(1,0)});
 assert.deepEqual({phase:published[1].phase,nextAction:published[1].adaptiveRepair.nextAction,candidateHead:published[1].adaptiveRepair.candidateHead,head:published[1].verification.head,pending:published[1].verification.pending,nativeRounds:published[1].nativeRounds},
  {phase:'implementation',nextAction:'verification',candidateHead:sha,head:sha,pending:true,nativeRounds:rounds(1,0)});
 assert.equal(published.length,2);
});

test('under a delivery plan a checkpoint saved while the implementation round runs is accepted and resumed as an unfinished implementation',async t=>{
 const f=fixture(t);
 // The worker wrote source and its process failed.
 const first=await lifecycleRun(f,{run:'201',worker:()=>f.file(f.source,'unfinished implementation')});
 assert.match(first.failure.message,/native implementation failed/);assert.deepEqual(first.phases,[{phase:'implementation',budget:'implementation'}]);
 assert.equal(first.record.version,1);
 // The checkpoint is accepted: it claims nothing but the commit the run started from and the round the plan counted.
 const recovery=await f.restore(first.diagnostics);
 assert.deepEqual(first.record.lastCompleted,{checkpointSha:f.start,nativeRounds:rounds(1,0)});
 // The next run of the same plan continues the implementation in a repair round of the plan.
 const second=await lifecycleRun(f,{run:'202',recovery});
 assert.deepEqual(second.phases,[{phase:'implementation',budget:'repair'}]);
 assert.equal(second.record.runId,'202');assert.deepEqual(second.record.lastCompleted,{checkpointSha:f.start,nativeRounds:rounds(1,1)});
 // The plan has no round left: the run stops before any phase and still leaves its own checkpoint of that source.
 const third=await lifecycleRun(f,{run:'203',recovery:await f.restore(second.diagnostics)});
 assert.deepEqual(third.phases,[]);assert.deepEqual(third.failure.nativeStop,{kind:'plan_exhausted',phase:'implementation'});
 assert.ok(third.record,'the run saved a checkpoint of its own');
 assert.deepEqual({version:third.record.version,phase:third.record.phase,runId:third.record.runId,sourceTreeSha:third.record.sourceTreeSha,lastCompleted:third.record.lastCompleted},
  {version:2,phase:'implementation',runId:'203',sourceTreeSha:second.record.sourceTreeSha,lastCompleted:{checkpointSha:f.start,nativeRounds:rounds(1,1)}});
 await f.restore(third.diagnostics);
 assert.equal(readFileSync(join(f.workspace,f.source),'utf8'),'unfinished implementation');
});

test('under a delivery plan a first run that wrote nothing leaves an accepted boundary whether its authority, its worker or its time ended it',async t=>{
 const f=fixture(t,{laterPackage:true}),clean=tree(f,f.start);
 const boundary=(run,completed)=>{
  assert.ok(run.record,'the run saved a checkpoint of its own');
  assert.deepEqual({version:run.record.version,phase:run.record.phase,sourceTreeSha:run.record.sourceTreeSha,completedCheckpointSha:run.record.completedCheckpointSha,lastCompleted:run.record.lastCompleted},
   {version:2,phase:'implementation',sourceTreeSha:clean,completedCheckpointSha:f.start,lastCompleted:{checkpointSha:f.start,nativeRounds:completed}});
 };
 // The authority of the first phase ended before it started: the host's existing boundary, and no second record.
 const stopped=await lifecycleRun(f,{run:'201',live:false});
 assert.match(stopped.failure.message,/native phase authority stopped or expired/);assert.equal(f.refs().length,1);
 const recovery=await f.restore(stopped.diagnostics);
 boundary(stopped,rounds(1,0));
 // The worker's process failed without writing anything.
 const idle=await lifecycleRun(f,{run:'202',recovery});
 assert.deepEqual(idle.phases,[{phase:'implementation',budget:'repair'}]);boundary(idle,rounds(1,1));assert.equal(f.refs().length,2);
 await f.restore(idle.diagnostics);
 // No time left for the first phase: nothing started and no round was taken.
 const g=fixture(t),late=await lifecycleRun(g,{run:'201',deadline:{canStart:()=>({allowed:false,required:1800,remaining:10})}});
 assert.deepEqual(late.phases,[]);assert.deepEqual(late.failure.nativeStop,{kind:'run_time_exhausted',phase:'implementation'});
 assert.deepEqual(late.record.lastCompleted,{checkpointSha:g.start,nativeRounds:rounds(0,0)});assert.equal(late.record.version,2);
 const restored=await g.restore(late.diagnostics);
 assert.deepEqual(restored.lastCompleted,{checkpointSha:g.start,nativeRounds:rounds(0,0)});assert.equal(g.git('status','--porcelain'),'');
});

test('a run that fails while the host prepares it is recorded with its stop, its position and its final state',async t=>{
 // The host opens the guard as soon as its checkpoint functions exist and hands over to the run's own handlers
 // exactly where they start; both ends of a run record its position after the unfinished source of a phase.
 assert.match(host,/\nconst preserveRunPosition=\(\)=>\{\n(?: [^\n]*\n)+\};\n(?:\/\/[^\n]*\n)+let runHandled=false;\ntry\{\n/);
 assert.ok(host.includes('\nlet child=null,stopTimer=null,providerDeadlineTimer=null;\nrunHandled=true;\ntry{\n await new Promise(resolve=>server.listen(socket,resolve));'));
 assert.match(runEnd,/^ try\{preserveWip\(\);\}catch\{[^\n]*\}\n try\{preserveRunPosition\(\);\}catch\{[^\n]*\}\n$/);
 assert.match(preparationHandler,/^\n\}catch\(error\)\{\n(?: \/\/[^\n]*\n)+ if\(!runHandled\)\{\n[\s\S]*\n \}\n throw error;\n\}\n$/);
 assert.equal(host.split('preserveRunPosition();').length,3);
 const refused=line("if(!providerExecution&&(!Number.isSafeInteger(perRequestCap)||perRequestCap<=0))denied('invalid frozen request reservation');");
 const prepared=(f,options,stage)=>{
  const context=hostContext(f,options);Object.assign(context,{providerExecution:false,perRequestCap:0,stop:nativeStopError('run_time_exhausted','verification','no time left')});
  let thrown=null;
  try{vm.runInNewContext(snapshotOf+'\n'+functions+guardOpen+stage+preparationHandler,context);}catch(error){thrown=error;}
  return {...outcome(context),thrown};
 };
 const f=fixture(t,{laterPackage:true});
 // The host's own refusal while it prepares the run.
 const first=prepared(f,{run:'201'},refused);
 assert.equal(first.thrown.message,'NATIVE_HOST_DENIED: invalid frozen request reservation');
 assert.equal(first.diagnostics.failure,'NATIVE_HOST_DENIED: invalid frozen request reservation');
 assert.deepEqual(plain(first.diagnostics.stop),{kind:'scope_or_authority',phase:'implementation',continuable:false,detail:'NATIVE_HOST_DENIED: invalid frozen request reservation'});
 assert.deepEqual(first.log,['NATIVE_RUN_STOP={"kind":"scope_or_authority","phase":"implementation","continuable":false}']);
 assert.deepEqual({version:first.record.version,phase:first.record.phase,completedCheckpointSha:first.record.completedCheckpointSha,sourceTreeSha:first.record.sourceTreeSha},{version:2,phase:'implementation',completedCheckpointSha:f.start,sourceTreeSha:tree(f,f.start)});
 assert.deepEqual(first.diagnostics.snapshots.map(({label,head})=>({label,head})),[{label:'final',head:f.start}]);
 // A failure of the runner itself is one the system may continue; the restored successor records its own position.
 const second=prepared(f,{run:'202',recovery:await f.restore(first.diagnostics)},"throw Error('ENOSPC: no space left on device, mkdir');");
 assert.equal(second.thrown.message,'ENOSPC: no space left on device, mkdir');
 assert.deepEqual(plain(second.diagnostics.stop),{kind:'infrastructure',phase:'implementation',continuable:true,detail:'ENOSPC: no space left on device, mkdir'});
 assert.equal(second.record.runId,'202');assert.equal(f.refs().length,2);
 await f.restore(second.diagnostics);
 // A stop decided by trusted control code keeps its own kind and phase.
 const third=prepared(f,{run:'203',recovery:await f.restore(second.diagnostics)},'throw stop;');
 assert.deepEqual(plain(third.diagnostics.stop),{kind:'run_time_exhausted',phase:'verification',continuable:true,detail:'NATIVE_RUN_TIME_EXHAUSTED: no time left'});
 assert.equal(third.record.runId,'203');
 // Once the run's own handlers took over, this handler adds nothing to what they recorded.
 const fourth=prepared(f,{run:'204',recovery:await f.restore(third.diagnostics)},line('runHandled=true;')+"\nthrow Error('the run failed');");
 assert.equal(fourth.thrown.message,'the run failed');
 assert.deepEqual({failure:fourth.diagnostics.failure,stop:fourth.diagnostics.stop,snapshots:fourth.diagnostics.snapshots,record:fourth.record,log:fourth.log},{failure:undefined,stop:undefined,snapshots:[],record:null,log:[]});
 assert.equal(f.refs().length,3);
});
