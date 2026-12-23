import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {loadRecoveryDiagnostics,captureRecoveryEvidence,loadRejectedRetainedCheckpointDiagnostics} from '../scripts/benchmark/native-wip-recovery.mjs';
import {checkpointEvidenceDigest,checkpointEvidenceStore} from '../scripts/benchmark/native-checkpoint-evidence.mjs';
import {NATIVE_RUN_POLICY} from '../scripts/benchmark/native-run-policy.mjs';

// A bounded single-entry ZIP, matching the GitHub artifact transport.
function archive(text){
 const name=Buffer.from('native-metered-review.json.diagnostics.json'),body=Buffer.from(text);
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(name.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(name.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+body.length,16);
 return Buffer.concat([local,name,body,central,name,end]);
}
const repository='mfackrell/katie',release='a'.repeat(40),completed='b'.repeat(40),checkpoint='c'.repeat(40);
// Stands in for the database functions; same rules as the migration (the SQL itself is covered by the PostgreSQL test).
function memoryStore({write=true}={}){
 const rows=[],calls={read:0,store:0};
 const store={rows,calls,async read({taskId,runId,runAttempt=null}){
  calls.read++;
  const found=rows.filter(row=>row.taskId===taskId&&row.runId===String(runId)&&(runAttempt===null||row.runAttempt===runAttempt))
   .sort((a,b)=>Number(b.status==='stored')-Number(a.status==='stored'));
  return found.length?structuredClone(found[0]):null;
 }};
 if(write)store.store=async evidence=>{
  calls.store++;
  if(evidence.status==='stored'&&checkpointEvidenceDigest(evidence.content)!==evidence.digest)throw Error('CHECKPOINT_EVIDENCE_DIGEST_MISMATCH');
  const existing=rows.find(row=>row.taskId===evidence.taskId&&row.runId===String(evidence.runId)&&row.runAttempt===evidence.runAttempt&&row.status===evidence.status);
  if(existing){if(existing.digest!==(evidence.digest??null))throw Error('CHECKPOINT_EVIDENCE_CONFLICT');return {stored:false,existing:true,status:existing.status};}
  rows.push({taskId:evidence.taskId,runId:String(evidence.runId),runAttempt:evidence.runAttempt,status:evidence.status,releaseSha:evidence.releaseSha,
   checkpointSha:evidence.checkpointSha??null,digest:evidence.digest??null,content:evidence.content??null,source:evidence.source,artifact:evidence.artifact??null,reason:evidence.reason??null});
  return {stored:true,existing:false,status:evidence.status};
 };
 return store;
}
function fixture({checkpointed=true}={}){
 const task={id:'22222222-2222-4222-8222-222222222222',repository_full_name:repository,external:{issueNumber:829,receipt:{issue_number:829,run_id:123,repository,outcome:'BLOCKED'}}};
 const record={version:2,kind:'native-unverified-wip',taskId:task.id,runId:'123',runAttempt:'1',checkpointSha:checkpoint,completedCheckpointSha:completed,phase:'implementation',lastCompleted:{checkpointSha:completed}};
 const diagnostics=checkpointed
  ?{version:'bounded-execution-v1',taskId:task.id,runId:'123',completed:false,wipCheckpoint:record,snapshots:[{label:'final',head:completed,status:[]}],note:'caf\u00e9 \u0000 \u2713'}
  :{version:'bounded-execution-v1',taskId:task.id,runId:'123',completed:false,phases:[],snapshots:[{label:'final',head:completed,status:['?? AGENT_REQUEST.md']}]};
 const state={text:JSON.stringify(diagnostics,null,1),run:{id:123,status:'completed',conclusion:'failure',event:'workflow_dispatch',path:'.github/workflows/autonomous-development.yml',head_branch:'main',
   repository:{full_name:repository},head_repository:{full_name:repository},head_sha:release,run_attempt:1,updated_at:'2026-01-01T00:00:00Z'},
  artifacts:[{id:456,name:'native-execution-diagnostics',expired:false,size_in_bytes:1000,workflow_run:{id:123,head_sha:release}}],total:null,downloads:0,downloadError:null};
 const github=async(path,binary)=>{
  if(binary){state.downloads++;if(state.downloadError)throw state.downloadError;return archive(state.text);}
  if(path.endsWith('/runs/123'))return structuredClone(state.run);
  return {total_count:state.total??state.artifacts.length,artifacts:structuredClone(state.artifacts)};
 };
 return {task,record,diagnostics,state,github,load:(evidence,extra={})=>loadRecoveryDiagnostics({task,repository,github,evidence,...extra})};
}
const later=Date.parse('2026-01-01T00:00:00Z')+NATIVE_RUN_POLICY.checkpointEvidence.unavailableAfterSeconds*1000;

test('an authenticated artifact is used while it exists and its exact bytes are kept durably',async()=>{
 const f=fixture(),store=memoryStore();
 const plain=await f.load(null),loaded=await f.load(store);
 assert.deepEqual(loaded,plain,'durable evidence never changes what an available artifact proves');
 assert.deepEqual(loaded.record,f.record);
 assert.equal(store.rows.length,1);
 const row=store.rows[0];
 assert.equal(row.content,f.state.text,'the diagnostics text is stored byte for byte');
 assert.equal(row.digest,checkpointEvidenceDigest(f.state.text));
 assert.deepEqual({taskId:row.taskId,runId:row.runId,runAttempt:row.runAttempt,status:row.status,releaseSha:row.releaseSha,checkpointSha:row.checkpointSha,source:row.source,artifactId:row.artifact.id,bytes:row.artifact.bytes},
  {taskId:f.task.id,runId:'123',runAttempt:1,status:'stored',releaseSha:release,checkpointSha:checkpoint,source:'workflow-artifact',artifactId:456,bytes:archive(f.state.text).length});
 assert.match(row.artifact.sha256,/^[a-f0-9]{64}$/);
 // Storing again is idempotent; a failing store never fails an authenticated recovery.
 await f.load(store);assert.equal(store.rows.length,1);
 const broken={read:store.read,store:async()=>{throw Error('database unavailable');}};
 assert.deepEqual(await f.load(broken),plain);
 // A reader without write access (the trusted host) never writes.
 const readOnly=memoryStore({write:false});
 assert.deepEqual(await f.load(readOnly),plain);assert.equal(readOnly.rows.length,0);
});

test('an expired or removed artifact is replaced by the stored copy, verified against the authenticated run',async()=>{
 const f=fixture(),store=memoryStore();
 const fresh=await f.load(store);
 for(const gone of [()=>{f.state.artifacts[0].expired=true;},()=>{f.state.artifacts=[];}]){
  gone();const before=f.state.downloads;
  await assert.rejects(f.load(null),/NATIVE_WIP_RECOVERY_DENIED: missing, expired or ambiguous trusted diagnostics/,'without durable evidence an expired artifact still denies recovery');
  assert.deepEqual(await f.load(store),fresh,'the stored copy yields the same authenticated record and diagnostics');
  assert.deepEqual(await f.load(memoryStoreFrom(store.rows,{write:false})),fresh,'the host needs read access only');
  assert.equal(f.state.downloads,before,'no artifact download is attempted');
 }
 assert.equal(store.rows.length,1,'reading the stored copy writes nothing');
 // The stored copy passes the same record validations as an artifact.
 const superseded=structuredClone(f.diagnostics);superseded.snapshots[0].head='d'.repeat(40);
 const text=JSON.stringify(superseded);
 const altered=memoryStoreFrom([{...store.rows[0],content:text,digest:checkpointEvidenceDigest(text)}]);
 await assert.rejects(f.load(altered),/unfinished WIP is unproven or superseded/);
 // An incomplete artifact listing proves nothing about absence.
 f.state.total=5;
 await assert.rejects(f.load(store),/missing, expired or ambiguous trusted diagnostics/);
});
function memoryStoreFrom(rows,options){const store=memoryStore(options);store.rows.push(...structuredClone(rows));return store;}

test('a stored copy that does not match its digest, run, attempt, release, artifact or task is refused',async()=>{
 const f=fixture(),store=memoryStore();
 await f.load(store);const good=store.rows[0];
 f.state.artifacts[0].expired=true;
 const refuse=async(change,pattern=/NATIVE_WIP_RECOVERY_DENIED: stored checkpoint evidence does not match the trusted run/)=>
  assert.rejects(f.load(memoryStoreFrom([{...structuredClone(good),...change}])),pattern);
 await refuse({content:good.content.replace('caf','CAF')});
 await refuse({digest:'0'.repeat(64)});
 await refuse({content:'{}',digest:checkpointEvidenceDigest('{}')},/diagnostics do not identify unfinished same-task WIP/);
 await refuse({releaseSha:'e'.repeat(40)});
 await refuse({artifact:{...good.artifact,id:999}});
 await refuse({checkpointSha:'e'.repeat(40)});
 await refuse({content:'not json',digest:checkpointEvidenceDigest('not json')});
 await refuse({content:'x'.repeat(8*1024*1024+1),digest:checkpointEvidenceDigest('x'.repeat(8*1024*1024+1))});
 await refuse({status:'unavailable'},/missing, expired or ambiguous trusted diagnostics/);
 // Rows of another attempt or task are never returned for this run.
 await assert.rejects(f.load(memoryStoreFrom([{...good,runAttempt:2}])),/missing, expired or ambiguous trusted diagnostics/);
 await assert.rejects(f.load(memoryStoreFrom([{...good,taskId:'33333333-3333-4333-8333-333333333333'}])),/missing, expired or ambiguous trusted diagnostics/);
 // A store that returns a foreign row anyway is still refused.
 const lying={read:async()=>({...structuredClone(good),runAttempt:2})};
 await assert.rejects(f.load(lying),/stored checkpoint evidence does not match the trusted run/);
 const other={read:async()=>({...structuredClone(good),taskId:'33333333-3333-4333-8333-333333333333'})};
 await assert.rejects(f.load(other),/stored checkpoint evidence does not match the trusted run/);
 await assert.rejects(f.load({read:async()=>{throw Error('database unavailable');}}),/stored checkpoint evidence unavailable/);
 await assert.rejects(f.load({read:async()=>null}),/missing, expired or ambiguous trusted diagnostics/);
 // The untrusted run itself is refused before any stored copy is considered.
 f.state.run.head_branch='feature';
 await assert.rejects(f.load(memoryStoreFrom([good])),/untrusted recovery workflow run/);
});

test('a listed artifact that cannot be downloaded falls back to a verified stored copy only',async()=>{
 const f=fixture(),store=memoryStore();
 const fresh=await f.load(store);
 f.state.downloadError=Error('socket hang up');
 assert.deepEqual(await f.load(store),fresh);
 await assert.rejects(f.load(memoryStore()),/socket hang up/,'without a stored copy the original failure is reported');
 await assert.rejects(f.load(memoryStoreFrom([{...store.rows[0],digest:'0'.repeat(64)}])),/socket hang up/);
 await assert.rejects(f.load(null),/socket hang up/);
});

test('a clean first-run stop is durable evidence of the untouched baseline',async()=>{
 const f=fixture({checkpointed:false}),store=memoryStore();
 const captured=await captureRecoveryEvidence({task:f.task,repository,github:f.github,evidence:store,now:later});
 assert.deepEqual({status:captured.status,existing:captured.existing},{status:'stored',existing:false});
 assert.equal(store.rows[0].checkpointSha,null);
 f.state.artifacts=[];
 const loaded=await f.load(store,{emptyBaselineSha:completed});
 assert.equal(loaded.record,null);assert.deepEqual(loaded.diagnostics,f.diagnostics);
 await assert.rejects(f.load(store),/diagnostics do not identify unfinished same-task WIP/,'without the trusted baseline a clean stop authenticates nothing');
});

test('upkeep stores evidence once and notes a permanently unavailable artifact only after the run has settled',async()=>{
 const f=fixture(),store=memoryStore();
 const capture=(now=later)=>captureRecoveryEvidence({task:f.task,repository,github:f.github,evidence:store,now});
 // A run that is still in progress is left for a later pass.
 f.state.run.status='in_progress';f.state.run.conclusion=null;
 assert.deepEqual(await capture(),{status:'skipped',reason:'run_not_completed'});
 f.state.run.status='completed';f.state.run.conclusion='failure';
 // A GitHub outage is retried, never recorded.
 f.state.downloadError=Error('socket hang up');
 await assert.rejects(capture(),/socket hang up/);assert.equal(store.rows.length,0);
 f.state.downloadError=null;
 const stored=await capture();
 assert.deepEqual({status:stored.status,digest:stored.digest,existing:stored.existing},{status:'stored',digest:checkpointEvidenceDigest(f.state.text),existing:false});
 assert.equal(store.rows[0].content,f.state.text);
 const downloads=f.state.downloads;
 assert.deepEqual(await capture(),{status:'existing'});
 assert.equal(f.state.downloads,downloads,'an existing row needs no download');
 // A run that was started again has a record of its own: neither a note nor a record of an earlier attempt stands for it.
 f.state.run.run_attempt=2;f.state.text=JSON.stringify({...f.diagnostics,wipCheckpoint:{...f.record,runAttempt:'2'}});
 for(const earlier of [store.rows[0],{...store.rows[0],status:'unavailable',checkpointSha:null,digest:null,content:null,reason:'artifact_missing'}]){
  const attempts=memoryStoreFrom([earlier]),look=()=>captureRecoveryEvidence({task:f.task,repository,github:f.github,evidence:attempts,now:later});
  assert.equal((await look()).status,'stored');assert.deepEqual(await look(),{status:'existing'});
  assert.deepEqual(attempts.rows.map(row=>[row.runAttempt,row.status]),[[1,earlier.status],[2,'stored']]);
 }

 const cases=[
  [s=>{s.artifacts[0].expired=true;},'artifact_expired'],
  [s=>{s.artifacts=[];},'artifact_missing'],
  [s=>{s.artifacts.push({...s.artifacts[0],id:457});},'artifact_ambiguous'],
  [s=>{s.total=101;},'artifacts_ambiguous'],
  [s=>{s.run.head_branch='feature';},'run_untrusted'],
  [s=>{s.text=JSON.stringify({taskId:'someone-else',runId:'123',completed:false});},'diagnostics_rejected'],
  [s=>{s.text=JSON.stringify({...JSON.parse(s.text),completed:'yes'});},'diagnostics_rejected'],
  // A host that died while it wrote its diagnostics leaves half a text.
  [s=>{s.text=s.text.slice(0,-40);},'diagnostics_rejected'],
  // The final state must be the one the record names, and there is only one.
  [s=>{s.text=JSON.stringify({...JSON.parse(s.text),snapshots:[{label:'final',head:checkpoint,status:[]}]});},'checkpoint_rejected'],
  [s=>{const d=JSON.parse(s.text);s.text=JSON.stringify({...d,snapshots:[...d.snapshots,...d.snapshots]});},'checkpoint_rejected'],
  // A record without the evidence that its phase requires would be refused by every later reader. It is not stored: a
  // stored record would stay the position of the task for ever.
  ...[r=>{r.phase='repair';},r=>{r.phase='review';},r=>{r.phase='final-review';},r=>{r.lastCompleted.checkpointSha=checkpoint;},r=>{delete r.lastCompleted;}]
   .map(alter=>[s=>{const d=JSON.parse(s.text);alter(d.wipCheckpoint);s.text=JSON.stringify(d);},'checkpoint_rejected'])
 ];
 for(const [change,reason] of cases){
  const g=fixture(),notes=memoryStore();change(g.state);
  const run=now=>captureRecoveryEvidence({task:g.task,repository,github:g.github,evidence:notes,now});
  assert.deepEqual(await run(later-1000),{status:'skipped',reason},reason+' is not recorded while the run may still be settling');
  assert.equal(notes.rows.length,0);
  assert.deepEqual(await run(later),{status:'unavailable',reason});
  assert.deepEqual(notes.rows.map(row=>({status:row.status,reason:row.reason,content:row.content,releaseSha:row.releaseSha,runAttempt:row.runAttempt})),
   [{status:'unavailable',reason,content:null,releaseSha:release,runAttempt:1}]);
  assert.deepEqual(await run(later),{status:'existing'});
 }
 // An incomplete listing is not proof of absence, and a foreign receipt is never looked up.
 const h=fixture(),none=memoryStore();h.state.artifacts=[];h.state.total=3;
 assert.deepEqual(await captureRecoveryEvidence({task:h.task,repository,github:h.github,evidence:none,now:later}),{status:'skipped',reason:'artifact_listing_incomplete'});
 h.task.external.receipt.outcome='READY';
 assert.deepEqual(await captureRecoveryEvidence({task:h.task,repository,github:async()=>{throw Error('must not be called');},evidence:none,now:later}),{status:'skipped',reason:'receipt'});
 assert.equal(none.rows.length,0);
});

test('a host that was killed keeps the work it saved, and a run that completed its work keeps its candidate',async()=>{
 for(const [label,change] of [
  ['no final state',s=>{s.run.conclusion='cancelled';s.text=JSON.stringify({...JSON.parse(s.text),snapshots:[{label:'initial',head:'d'.repeat(40),status:[]}]});}],
  ['completed, a later job failed',s=>{s.text=JSON.stringify({...JSON.parse(s.text),completed:true});}],
  ['completed, only the report says BLOCKED',s=>{s.run.conclusion='success';s.text=JSON.stringify({...JSON.parse(s.text),completed:true});}]
 ]){
  const f=fixture(),store=memoryStore();change(f.state);
  assert.equal((await captureRecoveryEvidence({task:f.task,repository,github:f.github,evidence:store,now:later})).status,'stored',label);
  assert.equal(store.rows[0].checkpointSha,checkpoint,label);
  const loaded=await f.load(store);assert.deepEqual(loaded.record,f.record,label);
  f.state.artifacts=[];assert.deepEqual(await f.load(store),loaded,label+': the stored copy proves the same');
 }
 // The task itself must be unfinished: a READY receipt selects no run.
 const ready=fixture();ready.task.external.receipt.outcome='READY';
 await assert.rejects(ready.load(null),/failed same-task run receipt required/);
 // A record that later readers refuse is never kept, even when the loader could read it.
 for(const phase of ['repair','review']){
  const f=fixture(),store=memoryStore();const d=JSON.parse(f.state.text);d.wipCheckpoint.phase=phase;f.state.text=JSON.stringify(d);
  assert.equal((await f.load(store)).record.phase,phase);assert.equal(store.rows.length,0);
 }
});

test('what a record must prove depends on the authority it names, for its storage as for its later use',async()=>{
 // Under a delivery plan a candidate that failed its checks is repaired without a review of its own: that work is kept.
 // A benchmark needs the review of its candidate, so the same record without that authority is not stored. A provider
 // run has a judge of its own for its record, which is stored as it always was.
 const detail='two stages failed';
 for(const [authorityKind,status] of [['ordinary-developer','stored'],[undefined,'unavailable'],['provider-execution','stored']]){
  const f=fixture(),store=memoryStore(),d=JSON.parse(f.state.text);
  Object.assign(d.wipCheckpoint,{authorityKind,phase:'repair',reviewFindings:'',lastCompleted:{checkpointSha:completed,phase:'review',modelCall:{sequence:2},
   verification:{head:completed,passed:false,detailDigest:createHash('sha256').update(JSON.stringify(detail)).digest('hex')},
   adaptiveRepair:{version:2,nextAction:'repair',candidateHead:completed,iteration:1,stagnant:1,seen:[],pendingRepair:null}}});
  d.lifecycleEvidence={verification:{head:completed,passed:false,detail}};f.state.text=JSON.stringify(d);
  await f.load(store);assert.equal(store.rows.length,status==='stored'?1:0,String(authorityKind));
  const upkeep=memoryStore();
  assert.equal((await captureRecoveryEvidence({task:f.task,repository,github:f.github,evidence:upkeep,now:later})).status,status,String(authorityKind));
  assert.deepEqual(upkeep.rows.map(row=>[row.status,row.reason,row.checkpointSha]),[status==='stored'?['stored',null,checkpoint]:['unavailable','checkpoint_rejected',null]]);
 }
});

test('bytes that are not the archive GitHub names are read again and never recorded as what a run left',async()=>{
 const f=fixture(),notes=memoryStore();
 const digest='sha256:'+createHash('sha256').update(archive(f.state.text)).digest('hex');
 const capture=()=>captureRecoveryEvidence({task:f.task,repository,github:f.github,evidence:notes,now:later});
 // The listing names the digest of the complete archive; the download was cut off.
 f.state.artifacts[0].digest=digest;const whole=f.state.text;f.state.text='{';
 await assert.rejects(capture(),/^Error: recovery artifact download is incomplete$/);assert.equal(notes.rows.length,0);
 await assert.rejects(f.load(null),/download is incomplete/);
 f.state.text=whole;assert.equal((await capture()).status,'stored');
 // A verified stored copy replaces a download that is incomplete, like one that fails.
 f.state.text='{';assert.deepEqual((await f.load(notes)).record,f.record);
});

test('the database access object sends exactly the documented arguments and exposes writes only on request',async()=>{
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push([name,args]);return name.endsWith('_pending')?{data:[{taskId:'t',runId:'1'},{bad:true}],error:null}:{data:name.endsWith('_read')?{status:'stored'}:{stored:true},error:null};}};
 const reader=checkpointEvidenceStore(db);
 assert.deepEqual(Object.keys(reader),['read']);
 assert.deepEqual(await reader.read({taskId:'t',runId:123}),{status:'stored'});
 const writer=checkpointEvidenceStore(db,{write:true});
 await writer.store({taskId:'t',runId:'123',runAttempt:1,status:'stored',releaseSha:release,checkpointSha:checkpoint,digest:'d',content:'{}',source:'workflow-artifact',artifact:{id:1}});
 assert.deepEqual(await writer.pending(5),[{taskId:'t',runId:'1'}]);
 assert.deepEqual(calls,[
  ['developer_checkpoint_evidence_read',{p_task:'t',p_run:'123',p_attempt:null}],
  ['developer_checkpoint_evidence_store',{p_task:'t',p_run:'123',p_attempt:1,p_status:'stored',p_release:release,p_checkpoint:checkpoint,p_digest:'d',p_content:'{}',p_source:'workflow-artifact',p_artifact:{id:1},p_reason:null}],
  ['developer_checkpoint_evidence_pending',{p_limit:5}]]);
 await assert.rejects(checkpointEvidenceStore({rpc:async()=>({data:null,error:{message:'boom\nsecond line'}})}).read({taskId:'t',runId:'1'}),/^Error: CHECKPOINT_EVIDENCE_UNAVAILABLE: boom second line$/);
});

test('historical retained-archive readers stay artifact-only and the general loader names no particular run',()=>{
 const source=readFileSync(new URL('../scripts/benchmark/native-wip-recovery.mjs',import.meta.url),'utf8');
 const loader=source.slice(source.indexOf('async function storedRecoveryDiagnostic'),source.indexOf('async function loadTrustedRecoveryDiagnostic'));
 const capture=source.slice(source.indexOf('export async function captureRecoveryEvidence'),source.indexOf('function validateDiagnostic'));
 for(const text of [loader,capture]){assert.ok(text.length>200);assert.doesNotMatch(text,/[0-9]{9,}|[a-f0-9]{40}/,'no run, artifact or commit identifiers');}
 assert.match(source,/const store=!retained&&typeof input\.evidence\?\.read==='function'\?input\.evidence:null;/);
 assert.equal(typeof loadRejectedRetainedCheckpointDiagnostics,'function');
 assert.match(source,/loadTrustedRecoveryDiagnostic\(\{task,repository,github,retainedArchive\}\)/,'the retained-archive reader passes no evidence store');
});
