import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,cpSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,existsSync,renameSync,rmSync,symlinkSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import vm from 'node:vm';
import {createNativeWipCheckpointer} from '../scripts/benchmark/native-wip-checkpoint.mjs';
import {captureRecoveryEvidence,recoveryCompletedEvidence,prepareRecovery,recoveryRefs,recordedRefs,unrecordedRunStart,validateRecoveryRecords,loadRecoveryDiagnostics} from '../scripts/benchmark/native-wip-recovery.mjs';
import {checkpointEvidenceStore,checkpointEvidenceDigest} from '../scripts/benchmark/native-checkpoint-evidence.mjs';
import {classifyTask4aRecoveryHistory} from '../scripts/benchmark/ordinary-native-authority.mjs';
import {NATIVE_RUN_POLICY,classifyNativeStop,nativeCapacityFunctionAbsent,nativeStop,nativeStopError} from '../scripts/benchmark/native-run-policy.mjs';
import {verificationStopSummary} from '../scripts/benchmark/native-verification-summary.mjs';
import {protectedGitConfig} from '../scripts/benchmark/native-trust-boundary.mjs';
import {worktreeEvidence,sanitizeEvidence} from '../scripts/benchmark/native-execution-evidence.mjs';
import {projectMarker,contractHash} from '../scripts/project-context.mjs';
import {readVerificationResult,boundVerificationResult,verificationInconclusive} from '../scripts/benchmark/native-verification-summary.mjs';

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
const stopped=between(" diagnostics.failure=sanitizeEvidence(error.message,diagnosticSecrets);\n // Every blocked end",'  saveDiagnostics();\n  console.log(')+'}catch{}';
const verification=between(' const verifyCandidate=async(candidateHead)=>{',' // Ordinary projects use verified lifecycle checkpoints');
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
  git:(...args)=>f.git(...args),console:{log:text=>context.log.push(text)},log:[],denied:message=>{throw Error('NATIVE_HOST_DENIED: '+message);},
  protectedGitConfig,NATIVE_RUN_POLICY,nativeStop,nativeStopError,classifyNativeStop,verificationStopSummary,existsSync,readFileSync,mkdtempSync,cpSync,retainedVisualEvidence:null,gatewayFailure:null,readVerificationResult:()=>null,boundVerificationResult:()=>null,...extra};
 vm.createContext(context);
 // One statement list, so that a later turn sees what an earlier one changed. `request` is the save before a model request
 // in the middle of a turn, `turn` the end of a worker turn as the host handles it, `candidate` the commit that follows,
 // `told` the file the next turn reads.
 vm.runInContext(checkpointing+commit+`
globalThis.turn=(phase,reviewing=false)=>{let child={};const outcome={code:0},phaseEvidence={};activeWipPhase={phase,reviewFindings:'',...(reviewing?{boundary:true}:{})};
${afterTurn}};globalThis.request=phase=>{activeWipPhase={phase,reviewFindings:''};preserveWip();};globalThis.candidate=commitCandidate;globalThis.told=(phase,findings)=>{${instructions}};globalThis.saved=()=>diagnostics;
let stopPhase,child;globalThis.stopped=error=>{${stopped}return diagnostics.stop;};${verification}globalThis.verify=verifyCandidate;globalThis.save=phase=>{activeWipPhase={phase,reviewFindings:'',boundary:true};preserveWip();};
// How the host ends a run that failed.
globalThis.ended=()=>{try{preserveWip();}catch{}snapshot('final');return diagnostics;};`,context);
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
 // A later turn that misplaces another file is told about both.
 f.file('app/pilot/page.tsx','repaired once');f.file('tests/second.test.mjs','misplaced');h.turn('repair');h.told('repair','Fix the board.');
 assert.match(read(),/inside the approved paths: \["tests\/second\.test\.mjs","lib\/helper\.ts"\]\n\nFix the board\.$/s);
 assert.deepEqual(plain(h.diagnostics.discarded),[{phase:'implementation',count:1,paths:['lib/helper.ts']},{phase:'repair',count:1,paths:['tests/second.test.mjs']}]);
 // Names are shortened, cleaned and bounded, whatever the worker wrote.
 for(let i=0;i<60;i++)f.file('lib/many/'+i+'\nsynthetic-secret-value.ts','misplaced');f.file('app/pilot/page.tsx','repaired');h.turn('repair');
 const last=plain(h.diagnostics.discarded).at(-1);assert.deepEqual([last.phase,last.count,last.paths.length],['repair',60,40]);
 assert.ok(!JSON.stringify(h.diagnostics.discarded).includes('synthetic-secret-value'));assert.equal(existsSync(join(f.workspace,'lib/many')),false);
 assert.equal(h.diagnostics.wipCheckpoint.reviewFindings,'');
});

test('a run whose changes were all put back ends without progress and names them, because its plan allows none of them',t=>{
 const f=fixture(t),end=(h,run)=>{let error;try{h.candidate('candidate');}catch(thrown){error=thrown;}assert.ok(error,run);const {kind,phase,detail}=plain(h.stopped(error));return [kind,phase,detail];};
 const h=hostState(f,'201');f.file('lib/shared.ts','changed');f.file('components/board.tsx','needed');h.turn('implementation');
 assert.deepEqual(end(h,'outside only'),['no_progress','implementation','NATIVE_REPAIR_NO_PROGRESS: no file that the approved plan allows was changed. Changes outside of the approved paths were put back: components/board.tsx, lib/shared.ts']);
 // A run that changed nothing at all says nothing about its plan.
 const idle=hostState(f,'202');idle.turn('implementation');
 assert.deepEqual(end(idle,'nothing'),['scope_or_authority','implementation','NATIVE_PROJECT_SCOPE_FAILED: No file was changed: the candidate is identical to the approved baseline']);
 // What was put back is named whatever ends a run that also has work to keep.
 const both=hostState(f,'203');f.file('app/pilot/page.tsx','work');f.file('lib/helper.ts','misplaced');both.turn('implementation');both.candidate('candidate');
 assert.equal(plain(both.stopped(Error('NATIVE_REPAIR_NO_PROGRESS: repair left source unchanged'))).detail,'NATIVE_REPAIR_NO_PROGRESS: repair left source unchanged. Changes outside of the approved paths were put back: lib/helper.ts');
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

// A repository in the workspace whose own settings name a program. Git starts it when it looks into the repository.
function planted(f,folder){
 const place=join(f.workspace,folder),started=join(f.root,'started'),git=(...args)=>f.command(place,'-c','user.name=x','-c','user.email=x@example.invalid',...args);
 f.file(folder+'/run.mjs','x');git('init','-q');git('add','.');git('commit','-qm','x');f.file(folder+'/.git/watch','#!/bin/sh\ntouch '+started+'\n');chmodSync(join(place,'.git/watch'),0o755);git('config','core.fsmonitor',join(place,'.git/watch'));
 git('status','--porcelain');assert.equal(existsSync(started),true,'the program is a real one');rmSync(started);
 return ()=>existsSync(started);
}

test('a repository of its own outside the approved paths does not end the run, and the host never starts a program its settings name',t=>{
 const f=fixture(t),git=(...args)=>f.command(f.workspace,...protectedGitConfig,...args),h=hostState(f,'201',{git});
 f.file('app/pilot/page.tsx','work');const started=planted(f,'scratch/tool');
 h.request('implementation');h.turn('implementation');const sha=h.candidate('candidate');h.save('review');h.ended();
 assert.equal(started(),false);assert.deepEqual([h.diagnostics.wipFailure,h.diagnostics.discardFailure,existsSync(join(f.workspace,'scratch'))],[undefined,undefined,false]);
 assert.deepEqual(plain(h.diagnostics.discarded),[{phase:'implementation',count:1,paths:['scratch/tool/run.mjs']}]);assert.deepEqual(files(f,sha),['README.md','app/pilot/page.tsx','lib/shared.ts']);
 // Even when nothing puts it back, looking at the workspace starts nothing, and the scope tool refuses it.
 const other=hostState(f,'202',{git,trustedCheckpointSha:sha,execFileSync:(command,args,options)=>{if(args.includes('--discard-refused'))throw Error('tool failed');return execFileSync(command,args,options);}});
 f.file('app/pilot/page.tsx','more work');const again=planted(f,'scratch/tool');
 other.turn('implementation');assert.throws(()=>other.candidate('candidate'),/NATIVE_PROJECT_SCOPE_FAILED/);const end=other.ended();
 assert.equal(again(),false);assert.deepEqual(plain(end.snapshots.map(({label,head})=>[label,head])),['after-implementation','before-scope','final'].map(label=>[label,sha]));
 assert.ok(end.snapshots.at(-1).status.includes('A  scratch/tool'),'the state of the workspace still names it');
});

test('under a plan, new files that the tests of a candidate leave behind are no part of it; what lay there before stays',async t=>{
 const f=fixture(t),status=()=>f.git('status','--porcelain','--untracked-files=all');
 const verifier=tests=>()=>{const child=Object.assign(new EventEmitter(),{stdout:new EventEmitter(),stderr:new EventEmitter()});setImmediate(()=>{tests();child.emit('close',0);});return child;};
 f.file('app/pilot/page.tsx','work');writeFileSync(join(f.workspace,'.git/info/exclude'),'.next\n');
 const leave=()=>{for(const path of ['app/pilot/report.json','app/pilot/new/inner.txt','coverage/lcov.info','coverage/deep/er.txt',' README.md','.next/cache/build','kept/.gitignore'])f.file(path,path.endsWith('.gitignore')?'hidden.txt\n':'left');f.file('kept/hidden.txt','left');
  symlinkSync(join(f.root,'request'),join(f.workspace,'link'));f.command(f.root,'init','-q',join(f.workspace,'nested'));f.file('app/pilot/unfinished.ts','written again');};
 const h=hostState(f,'201',{spawn:verifier(leave)});h.turn('implementation');const sha=h.candidate('candidate');
 // An interrupted repair lies in the workspace: a new file and a changed one.
 f.file('app/pilot/unfinished.ts','an interrupted repair');f.file('app/pilot/page.tsx','half repaired');
 assert.equal((await h.verify(sha)).passed,true);
 assert.equal(status(),'M app/pilot/page.tsx\n?? app/pilot/unfinished.ts');assert.equal(existsSync(f.requestFile),true);
 // What the repository ignores is no part of any candidate, and the tools keep their caches there.
 assert.equal(existsSync(join(f.workspace,'.next/cache/build')),true);
 assert.equal(readFileSync(join(f.workspace,'README.md'),'utf8'),'trusted baseline');
 // Without such a repair the workspace is the candidate again. Only then does its review count, and only then can a later host use its record.
 rmSync(join(f.workspace,'app/pilot/unfinished.ts'));f.git('checkout','-q','--','app');h.spawn=verifier(()=>{f.file('app/pilot/report.json','left');f.file('coverage/lcov.info','left');});
 // However many there are: this list holds more than a megabyte of names.
 const many=hostState(f,'203',{trustedCheckpointSha:sha,spawn:verifier(()=>{for(let i=0;i<4500;i++)f.file('coverage/'+String(i).padStart(240,'x'),'');})});await many.verify(sha);assert.equal(status(),'');
 await h.verify(sha);assert.equal(status(),'');h.save('review');assert.equal(h.diagnostics.wipCheckpoint.sourceTreeSha,f.git('rev-parse',sha+'^{tree}'));
 // Every other kind of run keeps its rule.
 const other=hostState(f,'202',{planGated:false,trustedCheckpointSha:sha,spawn:h.spawn});await other.verify(sha);assert.equal(status(),'?? app/pilot/report.json\n?? coverage/lcov.info');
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
// GitHub, as the server and the next host read it.
const github=artifacts=>async(path,binary)=>{
 const run=Number(path.match(/runs\/(\d+)/)?.[1]??0),listed=artifacts[run];
 if(binary)return archive(Object.values(artifacts)[0]);
 if(path.endsWith('/actions/runs/'+run))return {id:run,status:'completed',conclusion:'failure',event:'workflow_dispatch',path:'.github/workflows/autonomous-development.yml',head_branch:'main',repository:{full_name:'mfackrell/katie'},head_repository:{full_name:'mfackrell/katie'},head_sha:release,run_attempt:1};
 return {total_count:listed?1:0,artifacts:listed?[{id:456,name:'native-execution-diagnostics',expired:false,size_in_bytes:1000,workflow_run:{id:run,head_sha:release}}]:[]};
};
const taskAfter=(f,receipt)=>({id:f.taskId,repository_full_name:'mfackrell/katie',external:{issueNumber:829,receipt:{issue_number:829,run_id:receipt,repository:'mfackrell/katie',outcome:'BLOCKED'}}});
// What the host of the next run decides before anything is granted. `runs` answers for the database, `artifacts` are the
// diagnostics GitHub still lists, `stored` is the copy the server kept.
async function begin(f,{runs=f.runs,receipt=202,checkpoint=f.start,artifacts={201:f.text},stored=null,first=null,authority={},external={},extra={}}={}){
 f.newRunner();const calls=[],identity=f.identity('203');
 const context={ordinary:true,continuation:null,proof:{approvalId:identity.approvalId},providerExecution:false,boundary:{root:f.workspace},requestFile:f.requestFile,project:f.project,account:{id:'account'},ordinaryAuthority:{},
  approval:{id:identity.approvalId,previous_developer_approval_id:'approval-202',developer_authority:{version:'ordinary-developer-v1',checkpoint,...authority}},wipContext:f.context,
  task:{...taskAfter(f,receipt),external:{...taskAfter(f,receipt).external,...external}},
  process:{env:{GITHUB_REPOSITORY:'mfackrell/katie',RUNNER_TEMP:f.root,GITHUB_SHA:release}},join,readOne:f.readOne,denied:message=>{throw Error('NATIVE_HOST_DENIED: '+message);},
  nativeCapacityFunctionAbsent,classifyTask4aRecoveryHistory,recoveryRefs,recordedRefs,unrecordedRunStart,checkpointEvidenceStore,loadRecoveryDiagnostics,recoveryCompletedEvidence,validateRecoveryRecords,prepareRecovery,
  githubRecoveryReader:()=>github(artifacts),
  db:{rpc:async(name,args)=>{calls.push(name);
   if(name==='developer_run_position'){assert.deepEqual(plain(args),{p_task:f.taskId});return runs instanceof Error?{data:null,error:runs}:{data:runs,error:null};}
   if(name==='developer_checkpoint_evidence_read'){assert.equal(args.p_run,'201');return {data:stored,error:null};}
   if(name==='developer_first_run_baseline')return {data:first,error:null};
   assert.fail('unexpected '+name);}},...extra};
 const decided=await vm.runInNewContext('(async()=>{\n'+position+'\nreturn {plan:recoveryPlan,first:firstRunStart};})()',context);
 return {...decided,restored:decided.plan?decided.plan.restore():null,calls};
}

test('a verifier that ended outside its stages says nothing about the candidate, and needs no file to say so',async t=>{
 const f=fixture(t),h=hostState(f,'201',{spawn:(_node,...rest)=>spawn(process.execPath,...rest)}),ends=code=>writeFileSync(join(f.root,'project-tools','project-ci.mjs'),"console.error('error: unable to write file: No space left on device');process.exitCode="+code+';\n');
 // The result of an earlier check of the same candidate is not that of this one.
 const earlier=join(f.root,'project-verification.json');writeFileSync(earlier,'{}');
 ends(3);await assert.rejects(h.verify(f.start),/^Error: NATIVE_HOST_DENIED: deterministic verification infrastructure failed before candidate tests: preparation$/);
 assert.equal(existsSync(earlier),false);
 // A conclusion without a list of stages is still one about the candidate.
 ends(1);assert.equal((await h.verify(f.start)).passed,false);
});

test('only a verifier that ended with 0 passes a candidate, and only its result for this commit is read',async t=>{
 const f=fixture(t),marker=join(f.root,'project-verification-failure.json');
 const h=hostState(f,'201',{spawn:(_node,...rest)=>spawn(process.execPath,...rest),readVerificationResult,boundVerificationResult,verificationInconclusive,NATIVE_RUN_POLICY:{...NATIVE_RUN_POLICY,verificationTimeoutSeconds:3}});
 const result=(statuses,headSha=f.start)=>JSON.stringify({version:1,kind:'project-verification',headSha,passed:statuses.every(status=>status==='passed'),stages:statuses.map((status,index)=>({id:['gate','browser'][index],status,seconds:1,detail:'said by the '+['gate','browser'][index]}))});
 // What the verifier writes, says and does at the end.
 const check=({file,says='',opens=false,end})=>{writeFileSync(join(f.root,'project-tools','project-ci.mjs'),"import {writeFileSync} from 'node:fs';\n"+(file?`writeFileSync(${JSON.stringify(join(f.root,'project-verification.json'))},${JSON.stringify(file)});\n`:'')+
  (opens?`writeFileSync(${JSON.stringify(marker)},'{"version":1,"kind":"infrastructure","stage":"browser"}');\n`:'')+`console.log(${JSON.stringify(says)});\n${end}\n`);return h.verify(f.start);};
 const passed=await check({file:result(['passed','passed']),end:'process.exitCode=0;'});assert.deepEqual([passed.passed,passed.inconclusive,passed.structured.stages.length],[true,undefined,2]);
 for(const code of [1,2,3,70])assert.equal((await check({file:result(['failed','passed']),end:`process.exitCode=${code};`})).passed,false,'exit code '+code);
 for(const code of [1,2,70]){const bare=await check({end:`process.exitCode=${code};`});assert.deepEqual([bare.passed,bare.structured],[false,undefined],'exit code '+code+' without a result');}
 // One that was killed, by whomever, that did not end in its time, or that the end of the run has stopped has said nothing, whatever it wrote.
 for(const end of ["process.kill(process.pid,'SIGKILL');","process.kill(process.pid,'SIGTERM');",'setTimeout(()=>{},20000);'])await assert.rejects(check({file:result(['passed','passed']),end}),/deterministic verification interrupted/);
 h.gatewayFailure='deadline';await assert.rejects(check({file:result(['passed','passed']),end:'process.exitCode=0;'}),/deterministic verification interrupted/);h.gatewayFailure=null;
 // The result of another commit is not that of this one. The printed line counts when the file is missing.
 assert.equal((await check({file:result(['failed','passed'],'f'.repeat(40)),end:'process.exitCode=1;'})).structured,undefined);
 assert.equal((await check({says:'PROJECT_VERIFICATION_RESULT '+result(['failed','passed']),end:'process.exitCode=1;'})).structured.stages[0].status,'failed');
 // The marker of an earlier check does not speak for this one, and beside a list of stages it adds nothing.
 writeFileSync(marker,'{"version":1,"kind":"infrastructure","stage":"browser"}');assert.equal((await check({end:'process.exitCode=1;'})).passed,false);
 const open=await check({file:result(['passed','inconclusive']),opens:true,end:'process.exitCode=3;'});assert.deepEqual([open.passed,open.inconclusive],[false,true]);
 assert.equal((await check({file:result(['failed','inconclusive']),end:'process.exitCode=1;'})).inconclusive,undefined);
});

test('the deadline of the run ends the check that is running, and nothing else does while its authority lives',async()=>{
 const timer=between(' let unreadableSince=null;\n stopTimer=setInterval(',' // Run the existing trusted deterministic/build/browser verifier');let tick,left=1;const killed=[],later=new Date(Date.now()+3600_000).toISOString();
 const h={setInterval:run=>{tick=run;return 1;},stopTimer:null,gatewayFailure:null,runDeadline:{remainingSeconds:()=>left},child:{kill:signal=>killed.push(signal)},providerExecution:false,providerAbort:null,grantId:'grant',proof:{projectId:'project'},NATIVE_RUN_POLICY,
  readOne:async table=>table==='work_projects'?{status:'running',deadline:later,approval_hash:'scope',approved_hash:'scope'}:{stopped_at:null,revoked_at:null,deadline:later}};
 vm.createContext(h);vm.runInContext(timer,h);
 await tick();assert.deepEqual([h.gatewayFailure,killed],[null,[]]);
 left=0;await tick();assert.deepEqual([h.gatewayFailure,killed],['deadline',['SIGKILL']]);
});

test('a run after a killed run continues from the checkpoint that run started from',async t=>{
 const f=killed(t),run=await begin(f);
 assert.equal(run.restored.checkpointSha,f.record.checkpointSha);assert.equal(readFileSync(join(f.workspace,'app/pilot/page.tsx'),'utf8'),'work of run 201');
 assert.deepEqual([run.first,run.calls,existsSync(join(f.workspace,'lib/outside.ts'))],[false,['developer_run_position'],false]);
 // The record of run 201 may be older than GitHub's retention by now: the copy the server stored is the same evidence.
 const row={taskId:f.taskId,runId:'201',runAttempt:1,status:'stored',releaseSha:release,checkpointSha:f.record.checkpointSha,digest:checkpointEvidenceDigest(f.text),content:f.text,artifact:{id:456}};
 const kept=await begin(f,{artifacts:{},stored:row});assert.equal(kept.restored.checkpointSha,f.record.checkpointSha);
 await assert.rejects(begin(f,{artifacts:{},stored:{...row,content:f.text+' '}}),/stored checkpoint evidence does not match/);
 // Whether the native work was completed must be stated, in a stored copy as in the artifact itself.
 for(const completed of [undefined,'false']){const content=JSON.stringify({...JSON.parse(f.text),completed});
  for(const options of [{artifacts:{},stored:{...row,content,digest:checkpointEvidenceDigest(content)}},{artifacts:{201:content}}])await assert.rejects(begin(f,options),/diagnostics do not identify unfinished same-task WIP/);}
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

test('a run whose push or save failed after its last save left that save: the server keeps it and the next run starts from it',async t=>{
 const own={latest:{approvalId:'approval-201',grantId:'grant-201',runId:'201',runAttempt:1,withoutRecord:false,startCheckpoint:{kind:'first-run-baseline'}},withoutRecord:[]};
 for(const refused of ['the push of the candidate','the first save of the candidate']){
  const f=fixture(t),h=hostState(f,'201');f.file('app/pilot/page.tsx','the whole implementation');h.turn('implementation');const saved=plain(h.diagnostics.wipCheckpoint);
  const away=()=>f.git('remote','set-url','origin',join(f.root,'nowhere.git'));
  if(refused==='the push of the candidate'){away();assert.throws(()=>h.candidate('candidate'));}
  else{h.candidate('candidate');away();assert.throws(()=>h.save('review'),/NATIVE_WIP_CHECKPOINT_DENIED/);}
  const end=plain(h.ended()),text=JSON.stringify(end),checkpoint={...saved,scopeHash:'scope',runId:'201',releaseSha:release};
  assert.equal(end.wipFailure,'NATIVE_WIP_CHECKPOINT_DENIED');assert.deepEqual(end.wipCheckpoint,saved);assert.notEqual(end.snapshots.at(-1).head,saved.completedCheckpointSha,'the workspace stands at the candidate that was not saved');
  const rows=[],kept=await captureRecoveryEvidence({task:taskAfter(f,201),repository:'mfackrell/katie',github:github({201:text}),evidence:{read:async()=>null,store:async row=>{rows.push(row);}}});
  assert.deepEqual([kept.status,rows.length,rows[0].status,rows[0].checkpointSha],['stored',1,'stored',saved.checkpointSha],refused);
  const run=await begin(f,{runs:own,receipt:201,checkpoint,artifacts:{201:text}});
  assert.equal(run.restored.checkpointSha,saved.checkpointSha);assert.equal(readFileSync(join(f.workspace,'app/pilot/page.tsx'),'utf8'),'the whole implementation');
  // Without a failed save, a workspace that stands at a later commit still refuses the older record.
  const {wipFailure,...clean}=end;await assert.rejects(begin(f,{runs:own,receipt:201,checkpoint,artifacts:{201:JSON.stringify(clean)}}),/unfinished WIP is unproven or superseded/);
 }
});

test('a dead run after a run whose host was killed: only the tags of the dead run are left out',async t=>{
 // Run 201 left its record although its host was killed. Run 202 died with a tag of its own.
 const f=killed(t),{snapshots,...rest}=JSON.parse(f.text),text=JSON.stringify({...rest,snapshots:[]});
 const run=await begin(f,{artifacts:{201:text}});assert.equal(run.restored.checkpointSha,f.record.checkpointSha);
 assert.equal(readFileSync(join(f.workspace,'app/pilot/page.tsx'),'utf8'),'work of run 201');
});

test('a retained package capacity and a linked evidence keep their earlier rules although a run without a record is known',async t=>{
 const f=killed(t),loaded=async()=>({record:f.record,diagnostics:JSON.parse(f.text),run:{id:201}}),never=()=>assert.fail('the other loader is not asked');
 const amended={authority:{retainedCapacityAmendment:{version:'authenticated-retained-wip-capacity-v1'}},extra:{loadRetainedOrdinaryRecoveryDiagnostics:loaded,loadTask4aLinkedDiagnostics:never,loadRecoveryDiagnostics:never}};
 const linked={external:{task4aReplacementClaimId:'claim',task4aReplacementAuthorizationId:'event'},extra:{loadTask4aLinkedDiagnostics:loaded,loadRetainedOrdinaryRecoveryDiagnostics:never,loadRecoveryDiagnostics:never,classifyTask4aRecoveryHistory:()=>({postpaid:true}),
  readOne:async(table,column,value)=>table==='project_events'?{event:'task4a_replacement_authorized',project_id:f.project.id,data:{proposal:{evidence:{}}}}:f.readOne(table,column,value),db:{rpc:async name=>({data:name==='developer_run_position'?f.runs:true,error:null})}}};
 // Their own loader decides about the start, whatever checkpoint the approval names.
 for(const options of [amended,linked])assert.equal((await begin(f,{...options,checkpoint:{kind:'retained'}})).restored.checkpointSha,f.record.checkpointSha);
 // A later tag of the recorded run still refuses, also when that run's diagnostics name a failed save.
 f.text=JSON.stringify({...JSON.parse(f.text),wipFailure:'NATIVE_WIP_CHECKPOINT_DENIED'});f.git('push','-q','origin',f.lost+':refs/tags/katie-wip/'+f.taskId+'/201-1/2');
 for(const options of [amended,linked])await assert.rejects(begin(f,options),/latest remote checkpoint lacks matching trusted evidence/);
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
