import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,existsSync,renameSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import {createNativeWipCheckpointer} from '../scripts/benchmark/native-wip-checkpoint.mjs';
import {recoveryCompletedEvidence,prepareRecovery,recoveryRefs,recordedRefs,unrecordedRunStart,validateRecoveryRecords,loadRecoveryDiagnostics} from '../scripts/benchmark/native-wip-recovery.mjs';
import {checkpointEvidenceStore,checkpointEvidenceDigest} from '../scripts/benchmark/native-checkpoint-evidence.mjs';
import {classifyTask4aRecoveryHistory} from '../scripts/benchmark/ordinary-native-authority.mjs';
import {nativeCapacityFunctionAbsent} from '../scripts/benchmark/native-run-policy.mjs';
import {worktreeEvidence,sanitizeEvidence} from '../scripts/benchmark/native-execution-evidence.mjs';
import {projectMarker,contractHash} from '../scripts/project-context.mjs';

// The host's own statements, executed unchanged.
const host=readFileSync(new URL('../scripts/benchmark/native-development-host.mjs',import.meta.url),'utf8');
const between=(from,to)=>{const start=host.indexOf(from),end=host.indexOf(to,start);assert.ok(start>=0&&end>start,'the host has the statements from '+from);assert.equal(host.indexOf(from,start+1),-1,from+' occurs once');return host.slice(start,end);};
const line=start=>{const found=host.split('\n').filter(text=>text.startsWith(start));assert.equal(found.length,1,'one host statement starts with '+start);return found[0]+'\n';};
const position=between('const granted=ordinary?','if(providerExecution&&proof.recovery){');
const grant=between('const issueOrdinaryGrant=async()=>{','const grantId=');
// The checkpointer of the host with its own options, the save before every model request, and the discard after a turn.
const checkpointing=line('const snapshot=label=>')+between('const wip=createNativeWipCheckpointer({','// From here on the run has its checkpointer:');
const saveDiagnostics=between('const saveDiagnostics=()=>{',"snapshot('initial');saveDiagnostics();");
const afterTurn=line("  child=null;phaseEvidence.outcome=outcome;snapshot('after-'+phase);")+line('  if(planGated&&!reviewing)discardRefused(phase);')+'  saveDiagnostics();\n  preserveWip();\n';
assert.ok(host.includes(afterTurn),'the discard stands between the end of a turn and the saving of its work');
const commit=between('const commitCandidate=(label)=>{',"const sockdir=join(root,'sock')");
const instructions=line("  if(findings)writeFileSync(join(root,'review-findings.txt')");

const plain=value=>JSON.parse(JSON.stringify(value));
const release='a'.repeat(40);
// A bounded single-entry ZIP, matching the immutable GitHub artifact transport.
function archive(text){
 const name=Buffer.from('native-metered-review.json.diagnostics.json'),body=Buffer.from(text);
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(name.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(name.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+body.length,16);
 return Buffer.concat([local,name,body,central,name,end]);
}

// A real repository with a durable remote, and the trusted tools where the workflow puts them.
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'native-without-record-')),remote=join(root,'remote.git'),workspace=join(root,'runner');
 t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(workspace);mkdirSync(join(root,'project-tools'));
 for(const name of ['project-scope.mjs','recovery-scope.mjs','project-context.mjs','project-game-rules.mjs'])copyFileSync(join('scripts',name),join(root,'project-tools',name));
 const command=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
 const git=(...args)=>command(workspace,...args);
 const file=(path,contents)=>{mkdirSync(dirname(join(workspace,path)),{recursive:true});writeFileSync(join(workspace,path),contents);};
 command(root,'init','--bare','-q',remote);git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 file('README.md','trusted baseline');file('lib/shared.ts','trusted shared');git('add','.');git('commit','-qm','baseline');const start=git('rev-parse','HEAD');
 git('remote','add','origin',remote);git('push','-q','origin','HEAD:refs/heads/start');
 const contract={path:'/',scenarios:[{name:'state',steps:[{action:'expectText',selector:'#state',value:'Ready'}]}]};
 const context={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:start,baselineSha:start,allowedPaths:['app/pilot/'],contractHash:contractHash(contract),contract};
 const requestFile=join(root,'request');writeFileSync(requestFile,projectMarker(context));
 const project={id:context.projectId,approved_hash:'scope',approval_hash:'scope',active_mission_id:'mission'};
 const taskId='22222222-2222-4222-8222-222222222222';
 const rows=new Map([['mission_assignments:'+taskId,{id:taskId,mission_id:'mission'}],['project_runs:mission',{project_id:project.id,binding:{...context,scopeHash:'scope'}}]]);
 const identity=run=>{
  const approvalId='approval-'+run,grantId='grant-'+run,executionEpoch=Number(run)-200;
  rows.set('benchmark_native_spending_approvals:'+approvalId,{id:approvalId,task_id:taskId,project_id:project.id,trial_id:null,account_id:'account',consumed_at:'2026-10-31',actor_id:'owner',owner_id:'owner',protocol_digest:'protocol',model:'gpt-5.3-codex',developer_authority:{version:'ordinary-developer-v1'}});
  rows.set('benchmark_execution_grants:'+grantId,{id:grantId,mission_assignment_id:taskId,project_id:project.id,trial_id:null,account_id:'account',execution_epoch:executionEpoch,owner_actor_id:'owner',repository:'mfackrell/katie',protocol_digest:'protocol',model:'gpt-5.3-codex',deadline:'2026-10-30',developer_approval_id:approvalId});
  return {taskId,projectId:project.id,trialId:null,authorityKind:'ordinary-developer',approvalId,grantId,executionEpoch,approvedScopeHash:'scope',runId:run,runAttempt:'1'};
 };
 const readOne=async(table,_column,value)=>{const row=rows.get(table+':'+value);assert.ok(row,'no '+table+' row for '+value);return structuredClone(row);};
 const newRunner=()=>{rmSync(workspace,{recursive:true,force:true});command(root,'clone','-q','--branch','start',remote,workspace);git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');};
 return {root,remote,workspace,git,file,command,context,start,requestFile,project,taskId,identity,readOne,newRunner,refs:()=>recoveryRefs(workspace,taskId)};
}
// The state of the host once its checkpointer exists, for one run.
function hostState(f,run,extra={}){
 const identity=f.identity(run),context={process:{env:{RUNNER_TEMP:f.root,PATH:process.env.PATH,GITHUB_RUN_ID:run,GITHUB_RUN_ATTEMPT:'1'},cwd:()=>f.workspace},boundary:{root:f.workspace},requestFile:f.requestFile,root:f.root,join,execFileSync,rmSync,writeFileSync,
  worktreeEvidence,sanitizeEvidence,diagnosticSecrets:['synthetic-secret-value'],diagnostics:{taskId:f.taskId,runId:run,completed:false,phases:[],snapshots:[],scope:[]},saveDiagnostics:()=>{},planGated:true,
  createNativeWipCheckpointer,wipContext:f.context,project:f.project,ordinary:true,providerExecution:false,proof:{taskId:f.taskId,projectId:f.project.id,approvalId:identity.approvalId},executionEpoch:identity.executionEpoch,
  grantId:identity.grantId,recovery:null,activeWipPhase:null,trustedCheckpointSha:f.start,lastCompleted:{checkpointSha:f.start},checkpointBranch:'agent/issue-829-'+run+'-1',capacityObservations:[],capacityCompletedStages:new Set(),
  git:(...args)=>f.git(...args),console:{log:text=>context.log.push(text)},log:[],denied:message=>{throw Error('NATIVE_HOST_DENIED: '+message);},...extra};
 vm.createContext(context);
 // One statement list, so that a later turn sees what an earlier one changed. `request` is the save before a model request
 // in the middle of a turn, `turn` the end of a worker turn as the host handles it, `candidate` the commit that follows,
 // `told` the file the next turn reads.
 vm.runInContext(checkpointing+commit+`
globalThis.turn=(phase,reviewing=false)=>{let child={};const outcome={code:0},phaseEvidence={};activeWipPhase={phase,reviewFindings:'',...(reviewing?{boundary:true}:{})};
${afterTurn}};globalThis.request=phase=>{activeWipPhase={phase,reviewFindings:''};preserveWip();};globalThis.candidate=commitCandidate;globalThis.told=(phase,findings)=>{${instructions}};globalThis.saved=()=>diagnostics;`,context);
 return context;
}
const files=(f,commit)=>f.git('ls-tree','-r','--name-only',commit).split('\n');
const final=diagnostics=>{diagnostics.snapshots=[{label:'final',head:diagnostics.wipCheckpoint.completedCheckpointSha,unavailable:false,status:[]}];return diagnostics;};

test('a file outside the approved paths no longer ends the run: the work inside is saved and committed, the rest never leaves the runner',t=>{
 const f=fixture(t),h=hostState(f,'201');
 f.file('app/pilot/page.tsx','work');f.file('tests/pilot.test.mjs','misplaced');f.file('lib/shared.ts','changed');f.file('app/pilot/package.json','{}');f.file('AGENT_REQUEST.md','request');
 h.turn('implementation');
 assert.equal(h.diagnostics.wipFailure,undefined);assert.equal(h.diagnostics.discardFailure,undefined);
 assert.deepEqual(plain(h.diagnostics.discarded),[{phase:'implementation',count:3,paths:['app/pilot/package.json','lib/shared.ts','tests/pilot.test.mjs']}]);
 assert.deepEqual(files(f,h.diagnostics.wipCheckpoint.checkpointSha),['README.md','app/pilot/page.tsx','lib/shared.ts']);
 // The unchanged scope tools accept what remains, and only that is committed and pushed.
 const sha=h.candidate('candidate');
 assert.deepEqual(files(f,sha),['README.md','app/pilot/page.tsx','lib/shared.ts']);assert.equal(f.git('show',sha+':lib/shared.ts'),'trusted shared');
 assert.equal(f.command(f.remote,'rev-parse','refs/heads/agent/issue-829-201-1'),sha);assert.deepEqual(plain(h.diagnostics.scope),[{passed:true}]);
 assert.deepEqual(h.log,['NATIVE_CHANGES_PUT_BACK={"phase":"implementation","count":3}'],'the public log names no path');
});

test('a refused change in the middle of a turn is left out of the saved work, is never read, and does not end the run',t=>{
 const f=fixture(t),h=hostState(f,'201');
 f.file('app/pilot/page.tsx','half done');f.file('lib/shared.ts','changed for a moment');f.file('.env.local','synthetic-secret-value');f.file('app/pilot/package.json','{}');
 symlinkSync(join(f.root,'request'),join(f.workspace,'app/pilot/link.txt'));mkdirSync(join(f.workspace,'lib/many'));for(let i=0;i<201;i++)f.file('lib/many/'+i+'.txt','x');
 h.request('implementation');
 assert.equal(h.diagnostics.wipFailure,undefined);assert.equal(h.diagnostics.discarded,undefined,'nothing is put back while the worker still writes');
 assert.deepEqual(files(f,h.diagnostics.wipCheckpoint.checkpointSha),['README.md','app/pilot/page.tsx','lib/shared.ts']);
 assert.equal(f.git('show',h.diagnostics.wipCheckpoint.checkpointSha+':lib/shared.ts'),'trusted shared');assert.equal(readFileSync(join(f.workspace,'lib/shared.ts'),'utf8'),'changed for a moment');
 // A file inside the approved paths is still read and still refused when it holds a secret.
 f.file('app/pilot/page.tsx','synthetic-secret-value');assert.throws(()=>h.request('implementation'),/NATIVE_WIP_CHECKPOINT_DENIED/);assert.equal(f.refs().length,1);
 // A run without a delivery plan keeps its earlier rule: the first misplaced file ends it.
 f.file('app/pilot/page.tsx','half done');const other=hostState(f,'202',{planGated:false});assert.throws(()=>other.request('implementation'),/NATIVE_WIP_CHECKPOINT_DENIED/);
});

test('the next repair turn is told what was put back, a review is not, and the saved record keeps the original findings',t=>{
 const f=fixture(t),h=hostState(f,'201'),read=()=>readFileSync(join(f.root,'review-findings.txt'),'utf8');
 h.told('repair','Fix the board.');assert.equal(read(),'Fix the board.');
 f.file('app/pilot/page.tsx','work');f.file('lib/helper.ts','misplaced');h.turn('implementation');h.candidate('candidate');
 h.told('repair','Fix the board.');
 assert.match(read(),/^The host put back these changes because the paths are outside the approved scope or protected\..* keep everything the work needs inside the approved paths: \["lib\/helper\.ts"\]\n\nFix the board\.$/s);
 h.told('review','Verification passed.');assert.equal(read(),'Verification passed.');
 // Names are shortened, cleaned and bounded, whatever the worker wrote.
 for(let i=0;i<60;i++)f.file('lib/many/'+i+'\nsynthetic-secret-value.ts','misplaced');f.file('app/pilot/page.tsx','repaired');h.turn('repair');
 const last=plain(h.diagnostics.discarded).at(-1);assert.deepEqual([last.phase,last.count,last.paths.length],['repair',60,40]);
 assert.ok(!JSON.stringify(h.diagnostics.discarded).includes('synthetic-secret-value'));assert.equal(existsSync(join(f.workspace,'lib/many')),false);
 assert.equal(h.diagnostics.wipCheckpoint.reviewFindings,'');
});

test('a discard that fails approves nothing: the refused file is not saved and the scope tool refuses the candidate as before',t=>{
 const f=fixture(t),h=hostState(f,'201');
 h.execFileSync=(command,args,options)=>{if(args.includes('--discard-refused'))throw Object.assign(Error('tool failed'),{stderr:Buffer.from('synthetic-secret-value tool failed')});return execFileSync(command,args,options);};
 f.file('app/pilot/page.tsx','work');f.file('lib/helper.ts','misplaced');
 h.turn('implementation');
 assert.deepEqual([h.diagnostics.wipFailure,h.diagnostics.discardFailure],[undefined,'[REDACTED] tool failed']);
 assert.deepEqual(files(f,h.diagnostics.wipCheckpoint.checkpointSha),['README.md','app/pilot/page.tsx','lib/shared.ts']);
 assert.throws(()=>h.candidate('candidate'),/NATIVE_PROJECT_SCOPE_FAILED/);assert.equal(f.command(f.remote,'for-each-ref','--format=%(refname)','refs/heads/agent'),'');
 // A review writes nothing, and a run without a delivery plan keeps its earlier rules.
 const calls=[],other=hostState(f,'202',{planGated:false,execFileSync:(command,args,options)=>{calls.push(args);return execFileSync(command,args,options);}});
 rmSync(join(f.workspace,'lib/helper.ts'));other.turn('implementation');hostState(f,'203',{execFileSync:(command,args,options)=>{calls.push(args);return execFileSync(command,args,options);}}).turn('review',true);
 assert.ok(!calls.some(args=>args.includes('--discard-refused')));
});

// ---- The run after a run that left no record ----
// Run 201 stops in order and leaves its record. Run 202 starts from it, writes a file outside the approved paths that is
// put back, pushes a boundary and dies.
function killed(t){
 const f=fixture(t),first=hostState(f,'201');
 f.file('app/pilot/page.tsx','work of run 201');first.turn('implementation');const record=plain(first.diagnostics.wipCheckpoint);
 const text=JSON.stringify(final({...plain(first.diagnostics),wipCheckpoint:record}));
 f.newRunner();const second=hostState(f,'202');f.file('app/pilot/page.tsx','lost work of run 202');f.file('lib/outside.ts','outside');second.turn('implementation');
 assert.deepEqual(plain(second.diagnostics.discarded).map(({phase,paths})=>[phase,paths]),[['implementation',['lib/outside.ts']]]);
 assert.deepEqual(f.refs().map(({ref})=>ref.split('/').slice(-2).join('/')).sort(),['201-1/1','202-1/1']);
 const start={...record,scopeHash:'scope',runId:'201',releaseSha:release};
 return {...f,record,start,text,lost:second.diagnostics.wipCheckpoint.checkpointSha,
  runs:{latest:{approvalId:'approval-202',grantId:'grant-202',runId:'202',runAttempt:1,withoutRecord:true,startCheckpoint:start},withoutRecord:[{approvalId:'approval-202',runId:'202',runAttempt:1}]}};
}
// What the host of the next run decides before anything is granted. `runs` answers for the database, `artifacts` are the
// diagnostics GitHub still lists, `stored` is the copy the server kept.
async function begin(f,{runs=f.runs,receipt=202,checkpoint=f.start,artifacts={201:f.text},stored=null,first=null}={}){
 f.newRunner();const calls=[],identity=f.identity('203');
 const github=()=>async(path,binary)=>{
  const run=Number(path.match(/runs\/(\d+)/)?.[1]??0),listed=artifacts[run];
  if(binary)return archive(Object.values(artifacts)[0]);
  if(path.endsWith('/actions/runs/'+run))return {id:run,status:'completed',conclusion:'failure',event:'workflow_dispatch',path:'.github/workflows/autonomous-development.yml',head_branch:'main',repository:{full_name:'mfackrell/katie'},head_repository:{full_name:'mfackrell/katie'},head_sha:release,run_attempt:1};
  return {total_count:listed?1:0,artifacts:listed?[{id:456,name:'native-execution-diagnostics',expired:false,size_in_bytes:1000,workflow_run:{id:run,head_sha:release}}]:[]};
 };
 const context={ordinary:true,continuation:null,proof:{approvalId:identity.approvalId},providerExecution:false,boundary:{root:f.workspace},requestFile:f.requestFile,project:f.project,account:{id:'account'},ordinaryAuthority:{},
  approval:{id:identity.approvalId,previous_developer_approval_id:'approval-202',developer_authority:{version:'ordinary-developer-v1',checkpoint}},wipContext:f.context,
  task:{id:f.taskId,repository_full_name:'mfackrell/katie',external:{issueNumber:829,receipt:{issue_number:829,run_id:receipt,repository:'mfackrell/katie',outcome:'BLOCKED'}}},
  process:{env:{GITHUB_REPOSITORY:'mfackrell/katie',RUNNER_TEMP:f.root,GITHUB_SHA:release}},join,readOne:f.readOne,denied:message=>{throw Error('NATIVE_HOST_DENIED: '+message);},
  nativeCapacityFunctionAbsent,classifyTask4aRecoveryHistory,recoveryRefs,recordedRefs,unrecordedRunStart,checkpointEvidenceStore,loadRecoveryDiagnostics,recoveryCompletedEvidence,validateRecoveryRecords,prepareRecovery,
  githubRecoveryReader:github,
  db:{rpc:async(name,args)=>{calls.push(name);
   if(name==='developer_run_position'){assert.deepEqual(plain(args),{p_task:f.taskId});return runs instanceof Error?{data:null,error:runs}:{data:runs,error:null};}
   if(name==='developer_checkpoint_evidence_read'){assert.equal(args.p_run,'201');return {data:stored,error:null};}
   if(name==='developer_first_run_baseline')return {data:first,error:null};
   assert.fail('unexpected '+name);}}};
 const decided=await vm.runInNewContext('(async()=>{\n'+position+'\nreturn {plan:recoveryPlan,first:firstRunStart};})()',context);
 return {...decided,restored:decided.plan?decided.plan.restore():null,calls};
}

test('a run after a killed run continues from the checkpoint that run started from',async t=>{
 const f=killed(t),run=await begin(f);
 assert.equal(run.restored.checkpointSha,f.record.checkpointSha);assert.equal(readFileSync(join(f.workspace,'app/pilot/page.tsx'),'utf8'),'work of run 201');
 assert.deepEqual([run.first,run.calls,existsSync(join(f.workspace,'lib/outside.ts'))],[false,['developer_run_position'],false]);
 // The record of run 201 may be older than GitHub's retention by now: the copy the server stored is the same evidence.
 const row={taskId:f.taskId,runId:'201',runAttempt:1,status:'stored',releaseSha:release,checkpointSha:f.record.checkpointSha,digest:checkpointEvidenceDigest(f.text),content:f.text,artifact:{id:456}};
 const kept=await begin(f,{artifacts:{},stored:row});assert.equal(kept.restored.checkpointSha,f.record.checkpointSha);
 await assert.rejects(begin(f,{artifacts:{},stored:{...row,content:f.text+' '}}),/stored checkpoint evidence does not match/);
});

test('nothing but the recorded fact opens this way, and every mismatch ends the run before anything is granted',async t=>{
 const f=killed(t),recorded={latest:{...f.runs.latest,withoutRecord:false},withoutRecord:[]};
 // The run is not recorded to be without a record: its own diagnostics are required, as today.
 await assert.rejects(begin(f,{runs:recorded}),/missing, expired or ambiguous trusted diagnostics|stored checkpoint evidence/);
 // A database from before this fact: exactly today's refusal, and the stored copy is not asked for.
 const old=Object.assign(Error('absent'),{code:'PGRST202'});
 await assert.rejects(begin(f,{runs:old}),/NATIVE_WIP_RECOVERY_DENIED: missing, expired or ambiguous trusted diagnostics/);
 await assert.rejects(begin(f,{runs:Object.assign(Error('timeout'),{code:'57014'})}),/NATIVE_HOST_DENIED: granted runs of the task unavailable/);
 // The receipt names another run, the approval holds another checkpoint, or the lost run started from nothing recorded.
 await assert.rejects(begin(f,{receipt:201}),/the receipt does not name the latest granted run/);
 await assert.rejects(begin(f,{checkpoint:{...f.start,checkpointSha:f.lost}}),/NATIVE_HOST_DENIED: the checkpoint before the run without a record differs from its evidence/);
 await assert.rejects(begin(f,{runs:{...f.runs,latest:{...f.runs.latest,startCheckpoint:{checkpointSha:f.record.checkpointSha}}}}),/started from no recorded checkpoint/);
 // A tag of a run the database does not list is never passed over.
 f.git('push','-q','origin',f.lost+':refs/tags/katie-wip/'+f.taskId+'/203-1/1');
 await assert.rejects(begin(f),/latest remote checkpoint lacks matching trusted evidence/);
});

test('a tag that a failed save or a killed host left after the record does not stop the next run',async t=>{
 // Run 201 left its record. A later save of the same run reached the repository, but its confirmation did not come back.
 const f=killed(t),own={latest:{approvalId:'approval-201',grantId:'grant-201',runId:'201',runAttempt:1,withoutRecord:false,startCheckpoint:{kind:'first-run-baseline'}},withoutRecord:[]};
 f.git('push','-q','origin',':refs/tags/katie-wip/'+f.taskId+'/202-1/1',f.lost+':refs/tags/katie-wip/'+f.taskId+'/201-1/2');
 const failed=JSON.stringify({...JSON.parse(f.text),wipFailure:'NATIVE_WIP_CHECKPOINT_DENIED'}),options={runs:own,receipt:201};
 // Its host may as well have been killed after that push: then its diagnostics hold no final state.
 const killedHost=JSON.stringify({...JSON.parse(f.text),snapshots:[{label:'initial',head:f.git('rev-parse','HEAD'),status:[]}]});
 for(const text of [failed,killedHost]){
  const run=await begin(f,{...options,artifacts:{201:text}});
  assert.equal(run.restored.checkpointSha,f.record.checkpointSha);assert.equal(readFileSync(join(f.workspace,'app/pilot/page.tsx'),'utf8'),'work of run 201');
 }
 // The run's own diagnostics must show it, and a tag of any other run still refuses.
 await assert.rejects(begin(f,options),/latest remote checkpoint lacks matching trusted evidence/);
 f.git('push','-q','origin',f.lost+':refs/tags/katie-wip/'+f.taskId+'/202-1/1');
 for(const text of [failed,killedHost])await assert.rejects(begin(f,{...options,artifacts:{201:text}}),/latest remote checkpoint lacks matching trusted evidence/);
});

test('a first run that was killed starts again from the attested baseline although it had pushed a boundary',async t=>{
 const f=fixture(t),lost=hostState(f,'201');f.file('app/pilot/page.tsx','lost work');lost.turn('implementation');assert.equal(f.refs().length,1);
 const baseline={kind:'first-run-baseline',checkpointSha:f.start,taskId:f.taskId};
 const runs={latest:{approvalId:'approval-201',grantId:'grant-201',runId:'201',runAttempt:1,withoutRecord:true,startCheckpoint:baseline},withoutRecord:[{approvalId:'approval-201',runId:'201',runAttempt:1}]};
 const again=await begin({...f,runs,start:baseline},{receipt:201,artifacts:{},first:{...baseline}});
 assert.deepEqual([again.plan,again.first],[null,true]);assert.equal(existsSync(join(f.workspace,'app/pilot/page.tsx')),false);
 // Without the fact the pushed boundary still refuses a fresh start.
 await assert.rejects(begin({...f,runs:{latest:{...runs.latest,withoutRecord:false},withoutRecord:[]},start:baseline},{receipt:201,artifacts:{},first:{...baseline}}),/first-run baseline is not attested/);
});

test('a host that is killed while it writes its diagnostics leaves the earlier file whole',t=>{
 const root=mkdtempSync(join(tmpdir(),'native-diagnostics-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const evidence=join(root,'review.json'),kept=()=>JSON.parse(readFileSync(evidence+'.diagnostics.json','utf8'));
 const context={evidencePath:evidence,process:{env:{RUNNER_TEMP:root}},diagnostics:{runId:'201',phases:['one']},writeFileSync,renameSync};vm.createContext(context);
 vm.runInContext(saveDiagnostics+'globalThis.save=saveDiagnostics;',context);
 context.save();assert.deepEqual(kept().phases,['one']);
 // The process ends after some bytes of the next version.
 context.diagnostics.phases.push('two');context.writeFileSync=(file,text,options)=>{writeFileSync(file,text.slice(0,10),options);throw Error('killed');};
 assert.throws(()=>context.save(),/killed/);assert.deepEqual(kept().phases,['one']);
 context.writeFileSync=writeFileSync;context.save();assert.deepEqual(kept().phases,['one','two']);assert.equal(existsSync(evidence+'.diagnostics.json.part'),false);
 // Only the runner's own folder is written, as before.
 context.evidencePath='/elsewhere/review.json';context.writeFileSync=()=>assert.fail('nothing is written elsewhere');context.save();
});

test('the grant records the run that receives it, and an older database issues it as it always did',async()=>{
 const run=async answer=>{const calls=[];
  const context={providerExecution:false,ordinary:true,proof:{approvalId:'approval',taskId:'task'},tokenDigest:token=>'digest of '+token,grantToken:'token',nativeCapacityFunctionAbsent,
   process:{env:{GITHUB_SHA:release,GITHUB_RUN_ID:'203',GITHUB_RUN_ATTEMPT:'2'}},db:{rpc:async(name,args)=>{calls.push([name,plain(args)]);return answer(name);}}};
  const result=await vm.runInNewContext('(async()=>{'+grant+';return {grantResult,issueError};})()',context);return {calls,...result};};
 const args={p_approval:'approval',p_task:'task',p_digest:'digest of token',p_release:release};
 const bound=await run(()=>({data:{grantId:'g',executionEpoch:3},error:null}));
 assert.deepEqual(bound.calls,[['developer_issue_run_grant',{...args,p_run:'203',p_attempt:2}]]);assert.equal(bound.grantResult.grantId,'g');
 const older=await run(name=>name==='developer_issue_run_grant'?{data:null,error:{code:'PGRST202'}}:{data:{grantId:'g',executionEpoch:3},error:null});
 assert.deepEqual(older.calls.map(([name])=>name),['developer_issue_run_grant','developer_issue_execution_grant']);assert.deepEqual(older.calls[1][1],args);
 // Any other failure is final: an approval is asked for its one grant exactly once.
 const refused=await run(()=>({data:null,error:{code:'P0001',message:'DELIVERY_CAPACITY_NOT_GUARANTEED'}}));
 assert.equal(refused.calls.length,1);assert.equal(refused.issueError.message,'DELIVERY_CAPACITY_NOT_GUARANTEED');
});
