import {requireTask4aVerifierRestoration} from './task4a-verifier-recovery.mjs';
// Trusted host only. Recovery reads historical evidence; it never grants authority,
// reconciles charges, replays a request, or treats WIP as reviewed source.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,openSync,closeSync,mkdirSync,lstatSync,fstatSync,ftruncateSync,fchmodSync,writeSync,unlinkSync,rmdirSync,constants} from 'node:fs';
import {join} from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {isDeepStrictEqual} from 'node:util';
import {protectedGitConfig} from './native-trust-boundary.mjs';
import {checkpointEvidenceDigest,CHECKPOINT_EVIDENCE_LIMIT} from './native-checkpoint-evidence.mjs';
import {NATIVE_RUN_POLICY} from './native-run-policy.mjs';
import {verificationFacts} from './native-verification-summary.mjs';

const fail=reason=>{throw Error('NATIVE_WIP_RECOVERY_DENIED: '+reason);};
// Process-local evidence, issued only by the trusted host after record validation
// and source restoration. This is not an execution grant or a review attestation.
const verificationFirstCapabilities=new WeakMap();
const task4aCheckpoint='d2610d94289a0ba5aafcaa60598cae7c21507cfe';
const task4aRecoveryBinding=Object.freeze({
 version:1,kind:'native-unverified-wip',verification:'unverified',phase:'implementation',authorityKind:'ordinary-developer',
 taskId:'d0e41ff5-149e-4319-9e65-dcc605fb75da',projectId:'6d1c29f1-b31e-47a5-aabb-cbcf1326f388',trialId:null,
 checkpointSha:task4aCheckpoint,sourceTreeSha:'26869fb977fd29b4f96652b9de3d47e0f0e0ffeb',
 originalBaselineSha:'49c8a5f791e66c351436bb97839193b53d7a1cd1',baseSha:'49c8a5f791e66c351436bb97839193b53d7a1cd1',
 completedCheckpointSha:'49c8a5f791e66c351436bb97839193b53d7a1cd1',
 approvalId:'ac443164-faf7-45be-96f1-cc93dfc85346',grantId:'939d9d7a-e101-4ec7-8af5-1561f1319b5f',executionEpoch:3,
 runId:'42443455661',runAttempt:'1',ref:'refs/tags/katie-wip/d0e41ff5-149e-4319-9e65-dcc605fb75da/42443455661-1/5',
 approvedScopeHash:'debdfd441a9bb6b1106d2e09c56b6e7a2c494ce81f23890e104a625c8633c685',
 approvedScope:{hash:'debdfd441a9bb6b1106d2e09c56b6e7a2c494ce81f23890e104a625c8633c685',allowedPaths:['app/project-pilots/task4a-preview-probe/'],contractHash:'e8b08da72779ae0d7e864ed57c5ecc76b03d1fce6ddc9e14815e9c4c3dff332e'}
});
export function createTask4aVerificationFirstCapability(record,recovery){
 if(record?.checkpointSha!==task4aCheckpoint)return null;
 for(const [key,value] of Object.entries(task4aRecoveryBinding))same(record[key],value,'verification-first '+key+' mismatch');
 same(record.reviewFindings,'','verification-first unexpected findings');
 same(record.lastCompleted,{checkpointSha:record.completedCheckpointSha,modelCall:{requestKey:'1ebf357e-4075-4b31-8d17-55891468b102',operationId:'6d51c3f4-a019-444b-ab87-9d424f1b25e2',actualTokens:13046,settlement:'settled'}},'verification-first completed evidence mismatch');
 same(recovery,{verification:'unverified',phase:record.phase,checkpointSha:record.checkpointSha,completedCheckpointSha:record.completedCheckpointSha,reviewFindings:record.reviewFindings,checkpointEvidence:record.lastCompleted,lastCompleted:record.lastCompleted},'verification-first restored evidence mismatch');
 const capability=Object.freeze({});
 verificationFirstCapabilities.set(capability,{recovery,snapshot:structuredClone(recovery),sourceTreeSha:record.sourceTreeSha});
 return capability;
}
export function createTask4aFailedVerifierCapability(record,recovery){
 requireTask4aVerifierRestoration(record,recovery);
 const capability=Object.freeze({});
 verificationFirstCapabilities.set(capability,{recovery,snapshot:structuredClone(recovery),sourceTreeSha:record.sourceTreeSha});
 return capability;
}
export function task4aVerificationFirstTree(recovery,capability){
 if(!capability&&recovery?.checkpointSha!==task4aCheckpoint)return null;
 const evidence=capability&&verificationFirstCapabilities.get(capability);
 if(!evidence||evidence.recovery!==recovery||!isDeepStrictEqual(evidence.snapshot,recovery))fail('verification-first trusted restoration capability missing or changed');
 return evidence.sourceTreeSha;
}
const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
const same=(actual,expected,reason)=>{if(!isDeepStrictEqual(actual,expected))fail(reason);};
const gitAt=workspace=>(...args)=>execFileSync('git',[...protectedGitConfig,...args],{
 cwd:workspace,encoding:'utf8',timeout:20000,maxBuffer:8*1024*1024,stdio:['pipe','pipe','pipe']}).trim();

function materialize(workspace,{path,content,mode,directoryOnly=false}){
 const descriptors=[];
 try{
  let fd=openSync(workspace,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);descriptors.push(fd);
  const parts=path.split('/'),leaf=parts.pop();
  for(const part of parts){
   const next=`/proc/self/fd/${fd}/${part}`;
   try{mkdirSync(next);}catch(error){if(error.code!=='EEXIST')throw error;}
   fd=openSync(next,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);descriptors.push(fd);
  }
  const target=`/proc/self/fd/${fd}/${leaf}`;
  let existing;try{existing=lstatSync(target);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(directoryOnly){
   if(!existing)return;
   if(!existing.isDirectory()||existing.isSymbolicLink())fail('unsafe recovery directory');
   // Never recursively delete: ignored/untracked or concurrently arrived work
   // makes the directory nonempty and must survive the failed restoration.
   try{rmdirSync(target);}catch(error){if(error.code!=='ENOTEMPTY'&&error.code!=='EEXIST')throw error;}
   return;
  }
  if(existing&&(!existing.isFile()||existing.nlink!==1))fail('unsafe existing recovery path');
  if(content===null){if(existing)unlinkSync(target);return;}
  fd=openSync(target,constants.O_WRONLY|constants.O_CREAT|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);descriptors.push(fd);
  const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1)fail('unsafe recovery destination');
  ftruncateSync(fd,0);let offset=0;while(offset<content.length)offset+=writeSync(fd,content,offset,content.length-offset);
  fchmodSync(fd,mode==='100755'?0o755:0o644);
 }finally{for(const fd of descriptors.reverse())closeSync(fd);}
}

// No filesystem extraction, arbitrary artifact path, or unbounded decompression.
// The exact diagnostics text is kept: durable evidence stores these bytes.
function recoveryArtifactText(zip){
 if(!Buffer.isBuffer(zip)||zip.length>8*1024*1024)fail('diagnostic archive exceeds bounds');
 const name='native-metered-review.json.diagnostics.json';let found=null;
 for(let p=Math.max(0,zip.length-65557);p<=zip.length-22;p++){
  if(zip.readUInt32LE(p)!==0x06054b50||p+22+zip.readUInt16LE(p+20)!==zip.length)continue;
  let offset=zip.readUInt32LE(p+16);const count=zip.readUInt16LE(p+10);
  if(count!==1)fail('ambiguous diagnostic archive');
  if(offset+46>zip.length||zip.readUInt32LE(offset)!==0x02014b50)fail('invalid diagnostic archive');
  const method=zip.readUInt16LE(offset+10),size=zip.readUInt32LE(offset+20),unpacked=zip.readUInt32LE(offset+24);
  const length=zip.readUInt16LE(offset+28),local=zip.readUInt32LE(offset+42);
  if(zip.subarray(offset+46,offset+46+length).toString()!==name||size>8*1024*1024||unpacked>8*1024*1024||local+30>zip.length||zip.readUInt32LE(local)!==0x04034b50)fail('invalid diagnostic entry');
  const start=local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
  if(start+size>zip.length)fail('truncated diagnostic archive');
  const compressed=zip.subarray(start,start+size);
  const bytes=method===0?compressed:method===8?inflateRawSync(compressed,{maxOutputLength:8*1024*1024}):null;
  if(!bytes||bytes.length!==unpacked||found!==null)fail('invalid diagnostic compression');
  found=bytes.toString('utf8');
 }
 if(found===null)fail('diagnostics unavailable; retain checkpoint and recover trusted run evidence');
 return found;
}
export function readRecoveryArtifact(zip){
 const value=JSON.parse(recoveryArtifactText(zip));
 if(!value)fail('diagnostics unavailable; retain checkpoint and recover trusted run evidence');
 return value;
}

export function githubRecoveryReader(repository){
 if(repository!=='mfackrell/katie')fail('repository mismatch');
 return (path,binary=false)=>{
  if(!path.startsWith(`/repos/${repository}/actions/`))fail('invalid evidence endpoint');
  // Job logs contain runner ANSI formatting. Keep the original bytes in a
  // private pipe for hashing. Never send raw logs (including failures) to a TTY.
  const rawLog=binary&&/^\/repos\/mfackrell\/katie\/actions\/jobs\/[1-9]\d*\/logs$/.test(path);
  const options={timeout:30000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe']};
  let bytes;
  try{bytes=execFileSync('gh',['api',path,...(rawLog?['--allow-escape-sequences']:[])],options);}
  catch(error){
   if(!rawLog||error.status!==1||error.stdout?.length||
      !/^unknown flag: --allow-escape-sequences\s/m.test(error.stderr?.toString()??''))
    fail('GitHub evidence read failed');
   try{bytes=execFileSync('gh',['api',path],options);}
   catch{fail('private GitHub job log read failed');}
  }
  return binary?bytes:JSON.parse(bytes.toString('utf8'));
 };
}

// GitHub states the digest of every archive it stores in this form. Other bytes are an incomplete download.
export const artifactDigest=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');

// ---- Runs without a record --------------------------------------------------
// `runs` is the database's own answer (developer_run_position): the latest granted run of the task with the
// checkpoint it started from, and every granted run that is recorded to have left no usable record.
// Such a run may have pushed tags. Nothing authenticates them, so they are never evidence; every other tag stays.
// `saved` is the authenticated record the task continues from, with the diagnostics that hold it. A host pushes the tag
// before it writes the record. When its diagnostics name a failed save, or show that the host never reached its end,
// a tag after the recorded one may exist. It has no record either and is left out.
export function recordedRefs(refs,taskId,runs,saved=null){
 const gone=(runs?.withoutRecord??[]).map(run=>`refs/tags/katie-wip/${taskId}/${run.runId}-${run.runAttempt}/`);
 const cut=runs&&saved?.record&&(saved.diagnostics?.wipFailure||!finalSnapshots(saved.diagnostics).length);
 const own=cut?/^(refs\/tags\/katie-wip\/.+\/)([1-9][0-9]*)$/.exec(saved.record.ref??''):null;
 const unsaved=ref=>own&&ref.startsWith(own[1])&&/^[1-9][0-9]*$/.test(ref.slice(own[1].length))&&BigInt(ref.slice(own[1].length))>BigInt(own[2]);
 return gone.length||own?refs.filter(({ref})=>!gone.some(prefix=>ref.startsWith(prefix))&&!unsaved(ref)):refs;
}
// When the latest granted run left no usable record, the position of the task is the checkpoint that run started
// from. That checkpoint names the run whose record is authenticated in its place, so the task is read as if its
// receipt named that run. Null when the latest run is no such run: then nothing changes.
export function unrecordedRunStart(task,runs){
 const latest=runs?.latest;
 if(latest?.withoutRecord!==true)return null;
 if(String(task.external?.receipt?.run_id??'')!==latest.runId)fail('the receipt does not name the latest granted run');
 const start=latest.startCheckpoint;
 if(!start||typeof start!=='object'||!sha(start.checkpointSha)||!/^[1-9][0-9]*$/.test(String(start.runId??'')))
  fail('the run that left no record started from no recorded checkpoint');
 return {start,task:{...task,external:{...task.external,receipt:{...task.external.receipt,run_id:Number(start.runId)}}}};
}

// The saved service-owned receipt selects a completed, trusted workflow run.
// Unsigned Git tags alone are never an authenticity anchor.
function receiptRunId({task,repository}){
 const receipt=task.external?.receipt,runId=String(receipt?.run_id??'');
 if(!/^[1-9][0-9]*$/.test(runId)||receipt.repository!==repository||receipt.outcome!=='BLOCKED'||
    !Number.isSafeInteger(receipt.issue_number)||receipt.issue_number!==Number(task.external.issueNumber))fail('failed same-task run receipt required');
 return runId;
}
// The receipt is BLOCKED (receiptRunId). The workflow itself can still end with success, when its report job only states a failed
// check of a later job.
const trustedRecoveryRun=(run,runId,repository)=>String(run?.id)===runId&&run.status==='completed'&&['success','failure','cancelled','timed_out'].includes(run.conclusion)&&
 ['workflow_dispatch','issues'].includes(run.event)&&run.path==='.github/workflows/autonomous-development.yml'&&run.head_branch==='main'&&
 run.repository?.full_name===repository&&run.head_repository?.full_name===repository&&sha(run.head_sha)&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>=1;
async function recoveryInventory({task,repository,github}){
 const runId=receiptRunId({task,repository});
 const run=await github(`/repos/${repository}/actions/runs/${runId}`);
 if(!trustedRecoveryRun(run,runId,repository))fail('untrusted recovery workflow run');
 const list=await github(`/repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`);
 if(!Array.isArray(list.artifacts)||list.total_count>100)fail('ambiguous recovery artifacts');
 const matches=list.artifacts.filter(a=>a.name==='native-execution-diagnostics');
 return {run,runId,matches,list};
}
// The copy the service stored from the run's own artifact. It is accepted only
// for the authenticated run it names: same task, run, attempt and release, the
// same artifact while GitHub still lists it, and content matching its digest.
// Every validation applied to a downloaded artifact is applied to it afterwards.
async function storedRecoveryDiagnostic({task,run,runId,matches,store}){
 let row;
 try{row=await store.read({taskId:task.id,runId,runAttempt:run.run_attempt});}
 catch{fail('stored checkpoint evidence unavailable');}
 if(!row||row.status!=='stored')fail('missing, expired or ambiguous trusted diagnostics');
 if(row.taskId!==task.id||String(row.runId)!==runId||row.runAttempt!==run.run_attempt||row.releaseSha!==run.head_sha||
    typeof row.content!=='string'||Buffer.byteLength(row.content,'utf8')>CHECKPOINT_EVIDENCE_LIMIT||
    typeof row.digest!=='string'||checkpointEvidenceDigest(row.content)!==row.digest||
    matches.length===1&&row.artifact?.id!==matches[0].id)fail('stored checkpoint evidence does not match the trusted run');
 let diagnostics;
 try{diagnostics=JSON.parse(row.content);}catch{fail('stored checkpoint evidence does not match the trusted run');}
 if(!diagnostics||diagnostics.taskId!==task.id||String(diagnostics.runId)!==runId||typeof diagnostics.completed!=='boolean')fail('diagnostics do not identify unfinished same-task WIP');
 if((diagnostics.wipCheckpoint?.checkpointSha??null)!==(row.checkpointSha??null))fail('stored checkpoint evidence does not match the trusted run');
 return {run,runId,diagnostics,artifactId:Number.isSafeInteger(row.artifact?.id)?row.artifact.id:null,
  artifactSha256:typeof row.artifact?.sha256==='string'?row.artifact.sha256:null,content:row.content,source:'stored'};
}
async function loadTrustedRecoveryDiagnostic(input,inventory){
 const {task,repository,github}=input;
 const {run,runId,matches,list}=inventory??await recoveryInventory(input);
 const retained=input.retainedArchive;
 if(retained&&(retained.runId!=='47856811505'||retained.id!==16076411669||
    retained.release!=='bc0057cd468d05b22423e50d3312c63d03cc8791'||retained.attempt!==1||
    retained.expiresAt!=='2026-12-14T15:42:22Z'||typeof retained.bytes!=='string'||retained.bytes.length>4600||
    retained.sha256!=='96e1e5a26bc25f58c83d0ad1acc368bf3b2c4aab947573e0905fc75868198666'))
   fail('unexpected retained archive identity');
 const archived=retained&&Date.now()>=Date.parse(retained.expiresAt)&&
  retained.runId===runId&&retained.release===run.head_sha&&retained.attempt===run.run_attempt&&
  list.total_count===list.artifacts.length&&(!matches.length||matches.length===1&&matches[0].expired===true);
 // Durable evidence: the artifact is used while it exists. Once GitHub's complete
 // listing shows it gone or expired, the copy stored from that artifact is used.
 const store=!retained&&typeof input.evidence?.read==='function'?input.evidence:null;
 if(store&&list.total_count===list.artifacts.length&&(!matches.length||matches.length===1&&matches[0].expired===true))
  return storedRecoveryDiagnostic({task,run,runId,matches,store});
 if(matches.length>1||(!matches.length&&!archived)||matches.some(a=>!Number.isSafeInteger(a.id)||
    a.size_in_bytes>8*1024*1024||(!archived&&a.expired)||String(a.workflow_run?.id)!==runId||
    a.workflow_run?.head_sha!==run.head_sha||retained&&a.id!==retained.id))fail('missing, expired or ambiguous trusted diagnostics');
 const artifactId=archived?retained.id:matches[0].id;
 let archive;
 try{
  archive=archived?Buffer.from(retained.bytes,'base64'):await github(`/repos/${repository}/actions/artifacts/${artifactId}/zip`,true);
  if(!archived&&typeof matches[0].digest==='string'&&matches[0].digest!==artifactDigest(archive))throw Error('recovery artifact download is incomplete');
 }catch(error){
  // The artifact is listed but cannot be read right now; a verified stored copy is the same evidence.
  if(!store)throw error;
  let stored;
  try{stored=await storedRecoveryDiagnostic({task,run,runId,matches,store});}catch{throw error;}
  return stored;
 }
 const artifactSha256=createHash('sha256').update(archive).digest('hex');
 if(retained&&(!Number.isSafeInteger(artifactId)||retained.sha256!==artifactSha256))fail('retained archive digest mismatch');
 const content=recoveryArtifactText(archive);
 let diagnostics;
 // A host that died while it wrote its diagnostics leaves a truncated text. It proves nothing and never will.
 try{diagnostics=JSON.parse(content);}catch{fail('diagnostics are not a complete record');}
 if(!diagnostics)fail('diagnostics unavailable; retain checkpoint and recover trusted run evidence');
 // A run that completed its native work and was stopped by a later step of its workflow left its finished candidate. The
 // task is unfinished all the same, because its receipt is BLOCKED.
 if(diagnostics.taskId!==task.id||String(diagnostics.runId)!==runId||typeof diagnostics.completed!=='boolean')fail('diagnostics do not identify unfinished same-task WIP');
 return {run,runId,diagnostics,artifactId,artifactSha256,content,artifactBytes:archive.length,source:archived?'retained':'artifact'};
}
const evidenceRow=(task,loaded,source)=>({taskId:task.id,runId:loaded.runId,runAttempt:loaded.run.run_attempt,status:'stored',
 releaseSha:loaded.run.head_sha,checkpointSha:loaded.diagnostics.wipCheckpoint?.checkpointSha??null,
 digest:checkpointEvidenceDigest(loaded.content),content:loaded.content,source,
 artifact:{id:loaded.artifactId,sha256:loaded.artifactSha256,bytes:loaded.artifactBytes}});

// evidence (optional): {read, store?} from checkpointEvidenceStore. With read,
// the stored copy replaces an artifact that no longer exists. With store, an
// artifact that authenticated is kept so that later readers do not depend on it.
export async function loadRecoveryDiagnostics({task,repository,github,emptyBaselineSha=null,evidence=null}){
 const loaded=await loadTrustedRecoveryDiagnostic({task,repository,github,evidence});
 const validated=validateDiagnostic(loaded,emptyBaselineSha);
 if(loaded.source==='artifact'&&evidence?.store){
  // A record that recovery refuses is never stored: a stored record stays the record of its run for ever.
  try{if(validated.record)usableCompletedEvidence(validated.record,validated.diagnostics);await evidence.store(evidenceRow(task,loaded,'workflow-artifact'));}catch{/* best effort: the artifact itself authenticated */}
 }
 return validated;
}

// Server upkeep. Stores the authenticated diagnostics of the task's blocked
// run while its artifact still exists, so that nothing later depends on the
// artifact's retention. Authentication is the same as for recovery; a run
// that can never provide diagnostics is noted once (only after the run has
// been settled for a while, so a listing delay is never mistaken for absence).
// `github` must raise transport failures as ordinary errors: they are retried.
export async function captureRecoveryEvidence({task,repository,github,evidence,now=Date.now(),policy=NATIVE_RUN_POLICY}){
 let runId;
 try{runId=receiptRunId({task,repository});}catch{return {status:'skipped',reason:'receipt'};}
 const run=await github(`/repos/${repository}/actions/runs/${runId}`);
 if(String(run?.id)!==runId||run.status!=='completed')return {status:'skipped',reason:'run_not_completed'};
 if(!sha(run.head_sha)||!Number.isSafeInteger(run.run_attempt)||run.run_attempt<1)return {status:'skipped',reason:'run_unidentified'};
 // A run that was started again has a record of its own: what an earlier attempt left says nothing about it.
 if(await evidence.read({taskId:task.id,runId,runAttempt:run.run_attempt}))return {status:'existing'};
 const settledAt=Date.parse(run.updated_at);
 const settled=Number.isFinite(settledAt)&&now-settledAt>=policy.checkpointEvidence.unavailableAfterSeconds*1000;
 const unavailable=async reason=>{
  if(!settled)return {status:'skipped',reason};
  await evidence.store({taskId:task.id,runId,runAttempt:run.run_attempt,status:'unavailable',releaseSha:run.head_sha,source:'workflow-artifact',reason});
  return {status:'unavailable',reason};
 };
 if(!trustedRecoveryRun(run,runId,repository))return unavailable('run_untrusted');
 const list=await github(`/repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`);
 if(!Array.isArray(list?.artifacts)||list.total_count>100)return unavailable('artifacts_ambiguous');
 const matches=list.artifacts.filter(a=>a.name==='native-execution-diagnostics');
 if(!matches.length)return list.total_count===list.artifacts.length?unavailable('artifact_missing'):{status:'skipped',reason:'artifact_listing_incomplete'};
 if(matches.length>1)return unavailable('artifact_ambiguous');
 if(matches[0].expired)return unavailable('artifact_expired');
 let loaded;
 try{loaded=await loadTrustedRecoveryDiagnostic({task,repository,github},{run,runId,matches,list});}
 catch(error){
  const message=String(error?.message??'');
  if(!message.startsWith('NATIVE_WIP_RECOVERY_DENIED: ')||/read failed$/.test(message))throw error;
  return unavailable('diagnostics_rejected');
 }
 if(loaded.diagnostics.wipCheckpoint){
  try{const {record,diagnostics}=validateDiagnostic(loaded,null);usableCompletedEvidence(record,diagnostics);}catch{return unavailable('checkpoint_rejected');}
 }
 const row=evidenceRow(task,loaded,'workflow-artifact');
 const result=await evidence.store(row);
 return {status:'stored',digest:row.digest,existing:result?.existing===true};
}
// The state of the workspace that a host writes when it ends. A host that was stopped from outside never wrote it.
const finalSnapshots=diagnostics=>diagnostics?.snapshots?.filter(snapshot=>snapshot.label==='final')??[];
function validateDiagnostic({run,runId,diagnostics},emptyBaselineSha){
 const final=finalSnapshots(diagnostics);
 if(!diagnostics.wipCheckpoint){
  // A failed attempt can legitimately have produced no work. Only authenticated
  // evidence of a clean original baseline establishes that; missing refs alone
  // never authorize restarting implementation. The caller must also see no refs.
  if(sha(emptyBaselineSha)&&!diagnostics.wipFailure&&Array.isArray(diagnostics.phases)&&final.length===1&&
     final[0].head===emptyBaselineSha&&!final[0].unavailable&&Array.isArray(final[0].status)&&
     final[0].status.every(path=>path==='?? AGENT_REQUEST.md')&&
     !diagnostics.phases?.some(p=>['review','repair','final-review'].includes(p.phase))&&
     !diagnostics.verification?.length)return {record:null,diagnostics};
  fail('diagnostics do not identify unfinished same-task WIP');
 }
 const record=diagnostics.wipCheckpoint;
 if(record.runId!==runId||record.runAttempt!==String(run.run_attempt))fail('checkpoint run attempt mismatch');
 // A host that was stopped from outside keeps the work it saved: its last record counts without a final state. When it had
 // just committed a candidate, that candidate is not known here and the same work is finished again.
 // The same holds for a host whose later save failed: the last record is the newest work that is proven.
 if(final.length>1||final.length===1&&!diagnostics.wipFailure&&(!sha(final[0].head)||final[0].unavailable||final[0].head!==record.completedCheckpointSha))
  fail('unfinished WIP is unproven or superseded by a completed checkpoint; do not repeat completed engineering');
 return {record,diagnostics,run};
}


// Evidence inspection only. A rejected dirty snapshot is neither a recoverable
// checkpoint nor a clean-baseline admission denial. Do not restore its bytes,
// waive its scope rejection, or issue authority based on this inspection.
// The caller must supply the separately authenticated earlier retained WIP.
export async function loadRejectedRetainedCheckpointDiagnostics({task,repository,github,retainedWip,retainedArchive}){
 const {run,runId,diagnostics,artifactId,artifactSha256}=await loadTrustedRecoveryDiagnostic({task,repository,github,retainedArchive});
 const wip=retainedWip,scope=wip?.approvedScope;
 const recovery=diagnostics.recovery,phases=diagnostics.phases;
 const final=diagnostics.snapshots?.filter(s=>s.label==='final')??[];
 const paths=scope?.allowedPaths;
 if(wip?.version!==2||wip.kind!=='native-unverified-wip'||wip.verification!=='unverified'||
    wip.phase!=='implementation'||wip.authorityKind!=='ordinary-developer'||wip.taskId!==task.id||
    !sha(wip.checkpointSha)||!sha(wip.completedCheckpointSha)||wip.checkpointSha===wip.completedCheckpointSha||
    String(wip.runId)===runId||typeof wip.approvedScopeHash!=='string'||scope?.hash!==wip.approvedScopeHash||
    !Array.isArray(paths)||!paths.length||paths.some(p=>typeof p!=='string'||!p)||
    diagnostics.version!=='bounded-execution-v1'||diagnostics.wipCheckpoint||
    diagnostics.wipFailure!=='NATIVE_WIP_CHECKPOINT_DENIED'||diagnostics.failure!=='NATIVE_WIP_CHECKPOINT_DENIED'||
    diagnostics.wipFailureDetail||diagnostics.lifecycleEvidence||diagnostics.verification?.length||
    recovery?.verification!=='unverified'||recovery.phase!=='implementation'||
    recovery.checkpointSha!==wip.checkpointSha||recovery.completedCheckpointSha!==wip.completedCheckpointSha||
    !Array.isArray(phases)||phases.length!==1||phases[0].phase!=='implementation'||
    phases[0].terminalEvent!=='turn.failed'||phases[0].outcome?.code!==1||
    final.length!==1||final[0].unavailable||final[0].head!==wip.completedCheckpointSha||
    !Array.isArray(final[0].status)||!final[0].status.length||final[0].status.length>200)
  fail('exact rejected retained implementation diagnostic required');
 // The historic host recorded porcelain status, not file contents. Accept
 // only the observed, unambiguous modified/untracked form; reject rename,
 // quoted, escaped and ambiguous paths rather than inferring a source tree.
 const inventory=final[0].status.map(line=>{
  if(typeof line!=='string'||! /^( M |\?\? )[A-Za-z0-9_.\-/]+$/.test(line))
   fail('ambiguous rejected checkpoint inventory');
  const path=line.slice(3);
  if(path.startsWith('/')||path.split('/').some(p=>!p||p==='.'||p==='..'))
   fail('invalid rejected checkpoint path');
  return {status:line.slice(0,2),path};
 });
 if(new Set(inventory.map(p=>p.path)).size!==inventory.length)fail('duplicate rejected checkpoint path');
 const unauthorized=inventory.filter(({path})=>!paths.some(p=>path===p||p.endsWith('/')&&path.startsWith(p)));
 if(!unauthorized.length)fail('rejected checkpoint scope violation not established');
 return {kind:'rejected-retained-checkpoint-diagnostic',runId,runAttempt:run.run_attempt,
  releaseSha:run.head_sha,artifactId,artifactSha256,diagnosticsDigest:retainedDigest(diagnostics),
  retainedCheckpointSha:wip.checkpointSha,baselineSha:wip.completedCheckpointSha,
  inventory,unauthorized};
}

// An owner-approved retained-capacity successor has TWO authenticated sources:
// the earlier immutable WIP and the latest unchanged-source paid failure.
// Never substitute the newer failed receipt for the earlier WIP artifact.
// This is a read-only, pregrant step in the trusted native host.
const retainedCanonical=value=>Array.isArray(value)?'['+value.map(retainedCanonical).join(',')+']':
 value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+retainedCanonical(value[k])).join(',')+'}':JSON.stringify(value);
const retainedDigest=value=>createHash('sha256').update(retainedCanonical(value)).digest('hex');
// GitHub's text response strips one UTF-8 BOM. gh api returns the original
// bytes. Do not trim, decode/re-encode or normalize any other log content.
function jobLogDigest(log){
 const bytes=Buffer.from(log);
 return createHash('sha256').update(bytes.subarray(bytes[0]===239&&bytes[1]===187&&bytes[2]===191?3:0)).digest('hex');
}

// Run 47247852476's seven-day ZIP expired after its exact checkpoint and
// diagnostic digest were committed by the owner and used by run 47856811505.
// This alternate proof applies ONLY to that consumed, implementation-only
// receipt. The caller independently checks the Git object/ref, lineage,
// latest rejected archive and all settled calls. No synthetic diagnostics.
export async function loadRetainedImplementationEvidence(input){
 const {task,repository,github,consumedApproval:parent}=input;
 const inventory=await recoveryInventory(input);
 const {matches,list,run,runId}=inventory;
 if(matches.length||!parent||runId!=='47247852476'){
  const loaded=validateDiagnostic(await loadTrustedRecoveryDiagnostic(input,inventory),null);
  return {...loaded,retainedDiagnosticsDigest:retainedDigest(loaded.diagnostics)};
 }
 const proof=parent.developer_authority?.retainedCapacityEvidence;
 const wip=proof?.retainedWip;
 if(repository!=='mfackrell/katie'||String(task.external.issueNumber)!=='1238'||task.external.receipt.issue_number!==1238||
    list.total_count!==list.artifacts.length||list.artifacts.some(a=>a.id===15793138605)||
    run.conclusion!=='failure'||run.event!=='workflow_dispatch'||run.run_attempt!==1||
    run.head_sha!=='b41f92549d49ffb955d110117d5b49f18602e623'||
    Date.now()<=Date.parse('2026-12-11T01:59:32Z')||
    parent.id!=='2ca9cca8-9cc4-4664-8169-b94d032b1ae5'||!parent.consumed_at||parent.revoked_at||
    parent.developer_proposal_id!=='b34cbee1ebcb6806fcaaba86ea0583bd4d33068eb3b46fd7d5cd9378cc1331db'||
    !wip||retainedDigest(proof)!=='29c4c0b990ff53328327c310bb56505d835fea96e83c899c33bb05e78bdeb2ea'||
    task.id!==wip.taskId||parent.task_id!==task.id||parent.project_id!==wip.projectId||
    wip.phase!=='implementation'||wip.verification!=='unverified'||wip.runId!==runId||
    retainedDigest(parent.developer_authority.checkpoint??null)!==retainedDigest(wip))
  fail('expired implementation archive lacks exact consumed owner evidence');
 const root='/repos/'+repository+'/actions/';
 const jobs=await github(root+'runs/'+runId+'/jobs?filter=all&per_page=100');
 const builds=jobs.jobs?.filter(j=>j.name==='build');
 const build=builds?.[0];
 if(!Array.isArray(jobs.jobs)||jobs.total_count!==jobs.jobs.length||jobs.total_count>100||
    builds?.length!==1||build.id!==144755614881||String(build.run_id)!==runId||build.run_attempt!==1||
    build.head_sha!==run.head_sha||build.status!=='completed'||build.conclusion!=='failure'||
    !build.steps?.some(s=>s.name==='Preserve bounded native execution diagnostics'&&s.conclusion==='success'))
  fail('original implementation build evidence changed');
 // Full job log binds the capacity stop, seven-day retention, upload ID
 // 15793138605 and the original archive SHA-256, independently of the DB.
 const log=await github(root+'jobs/'+build.id+'/logs',true);
 if(jobLogDigest(log)!=='7397466048b4caf9aeba5f98130ef7e1bb022c057ea5c76f6116329a5bff5d81')
  fail('original implementation upload receipt changed');
 const {scopeHash,releaseSha,...record}=wip;
 if(scopeHash!==record.approvedScopeHash||releaseSha!==run.head_sha)fail('expired implementation projection differs');
 return {record,run,diagnostics:null,retainedDiagnosticsDigest:proof.retainedDiagnosticsDigest};
}

// Only a database-operator release handoff can link an unconsumed claim to
// a repaired runner. Recheck the actual terminal run and the full log on
// both sides of dispatch. A missing receipt or uncertain run never qualifies.
export async function verifyPregrantTransport({transport,task,approval,proof,github,repository}){
 const source=approval.developer_authority?.releaseSha;
 const failure=transport?.failedReceipt;
 if(repository!=='mfackrell/katie'||!transport||transport.approvalId!==approval.id||
    transport.taskId!==task.id||transport.projectId!==approval.project_id||
    transport.source!==source||!sha(source)||!sha(transport.target)||transport.target===source||
    transport.target!==proof.releaseSha||transport.target!==task.external.developerReleaseSha||
    task.external.pregrantTransportRun!==49313328182||failure?.run_id!==49313328182||
    failure.outcome!=='BLOCKED'||failure.pr_url!==null||failure.repository!==repository||
    failure.issue_number!==task.external.issueNumber||failure.issue_number!==1238||
    approval.consumed_at||approval.revoked_at||!transport.archive)
  fail('pregrant transport binding changed');
 const root='/repos/'+repository+'/actions/';
 const run=await github(root+'runs/'+failure.run_id);
 if(run.id!==failure.run_id||run.run_attempt!==1||run.status!=='completed'||run.conclusion!=='failure'||
    run.event!=='workflow_dispatch'||run.path!=='.github/workflows/autonomous-development.yml'||
    run.head_branch!=='main'||run.head_sha!==source||run.repository?.full_name!==repository||run.head_repository?.full_name!==repository)
  fail('pregrant workflow changed');
 const jobs=await github(root+'runs/'+run.id+'/jobs?filter=all&per_page=100');
 const builds=jobs.jobs?.filter(j=>j.name==='build'),job=builds?.[0];
 if(!Array.isArray(jobs.jobs)||jobs.total_count!==jobs.jobs.length||jobs.total_count>100||builds.length!==1||
    job.id!==151736489631||job.run_id!==run.id||job.head_sha!==source||job.run_attempt!==1||
    job.status!=='completed'||job.conclusion!=='failure'||
    !job.steps?.some(s=>s.name==='Run approved native Developer through trusted gateway'&&s.conclusion==='failure')||
    !job.steps?.some(s=>s.name==='Create draft pull request'&&s.conclusion==='skipped'))
  fail('pregrant build evidence changed');
 const log=await github(root+'jobs/'+job.id+'/logs',true);
 if(jobLogDigest(log)!=='e25bee755dfaf96673a9c4fb5f7488450c42db89292fdc0aad837b8d8a42c7c9'||
    !log.includes('the response contains terminal escape sequences; pass --allow-escape-sequences')||
    !log.includes('Error: Command failed: gh api /repos/mfackrell/katie/actions/jobs/146759901474/logs'))
  fail('pregrant log evidence changed');
 return transport.archive;
}

export async function loadRetainedOrdinaryRecoveryDiagnostics({task,repository,github,approval,project,context,refs,proof,snapshot,readOne,transport}){
 const authority=approval.developer_authority,marker=authority?.retainedCapacityAmendment,evidence=authority?.retainedCapacityEvidence;
 const saved=snapshot?.snapshot,wip=evidence?.retainedWip,latest=evidence?.latestFailure;
 const parent=await readOne('benchmark_native_spending_approvals','id',approval.previous_developer_approval_id);
 const offer=await readOne('benchmark_lifecycle_proposals','id',approval.developer_proposal_id);
 const decision=await readOne('benchmark_lifecycle_decisions','proposal_id',offer.id);
 const retainedArchive=task.external?.pregrantTransportRun!==undefined
  ?await verifyPregrantTransport({transport,task,approval,proof,github,repository}):null;
 const authorizedRelease=retainedArchive?transport.source:proof.releaseSha;
 if(marker?.version!=='authenticated-retained-wip-capacity-v1'||evidence?.kind!=='authenticated-retained-wip-capacity'||evidence.version!==1||
    !wip||!latest||wip.version!==2||wip.kind!=='native-unverified-wip'||wip.phase!=='implementation'||wip.verification!=='unverified'||
    !['authenticated-clean-baseline','authenticated-rejected-checkpoint'].includes(latest.kind)||latest.version!==1||
    proof.authorityKind!=='ordinary-developer'||proof.approvalId!==approval.id||authorizedRelease!==authority.releaseSha||
    proof.taskId!==task.id||proof.projectId!==project.id||proof.accountId!==approval.account_id||
    approval.consumed_at||approval.revoked_at||!parent.consumed_at||parent.revoked_at||parent.id!==latest.approvalId||
    parent.task_id!==task.id||parent.project_id!==project.id||parent.owner_id!==approval.owner_id||
    parent.account_id!==approval.account_id||approval.task_id!==task.id||approval.project_id!==project.id||
    Date.parse(approval.deadline)<=Date.now()||
    saved?.approval?.id!==approval.id||snapshot.ownerId!==approval.owner_id||snapshot.accountId!==approval.account_id||
    project.status!=='running'||project.active_mission_id!==saved.mission?.id||saved.mission?.status!=='running'||
    saved.assignment?.id!==task.id||saved.assignment?.status!=='waiting_external'||
    task.external?.developerApprovalId!==approval.id||task.external?.developerReleaseSha!==proof.releaseSha||
    !task.external?.developerDispatchSince||task.external?.lifecycleProposalId!==offer.id||
    marker.proposalId!==offer.id||offer.owner_id!==approval.owner_id||offer.task_id!==task.id||
    offer.project_id!==project.id||offer.snapshot_hash!==authority.snapshotHash||
    decision.owner_id!==approval.owner_id||decision.proposal_id!==offer.id||decision.decision!=='approved'||decision.developer_approval_id!==approval.id||
    saved.grants?.some(g=>g.developer_approval_id===approval.id)||
    marker.capacitySourceStateHash!==evidence.capacitySourceStateHash||
    wip.taskId!==task.id||wip.projectId!==project.id||wip.authorityKind!=='ordinary-developer'||wip.trialId!==null||
    latest.taskId!==task.id||latest.projectId!==project.id||latest.accountId!==approval.account_id||
    wip.scopeHash!==project.approved_hash||wip.approvedScopeHash!==proof.scopeHash||
    latest.scopeHash!==proof.scopeHash||latest.contractHash!==context.contractHash||
    wip.completedCheckpointSha!==context.baseSha||latest.baselineSha!==context.baseSha||
    String(task.external.receipt?.run_id)!==latest.runId||wip.runId===latest.runId||
    !sha(wip.releaseSha)||!sha(wip.checkpointSha)||!sha(latest.releaseSha)||
    !Array.isArray(refs)||refs.length!==1||refs[0].ref!==wip.ref||refs[0].checkpointSha!==wip.checkpointSha)
   fail('exact authenticated retained owner successor required');
 if(approval.deadline!==parent.deadline){
  const window=await readOne('project_execution_windows','id',approval.id),proposed=offer.proposal?.proposed,stamp=Date.parse;
  if(!window||proposed?.windowStartsAt!=='authenticated_commit'||proposed.durationSeconds!==86400||proposed.expiresAt!==null||
   window.id!==approval.id||window.project_id!==approval.project_id||window.owner_id!==approval.owner_id||window.release_sha!==authorizedRelease||
   stamp(window.prior_cutoff)!==stamp(parent.deadline)||stamp(window.cutoff)!==stamp(approval.deadline)||
   stamp(window.cutoff)-stamp(window.authorized_at)!==86400000||stamp(project.deadline)!==stamp(approval.deadline)||stamp(saved.mission?.deadline)!==stamp(approval.deadline))
   fail('retained owner execution-window receipt differs');
 }else if(offer.proposal?.proposed?.windowStartsAt==='authenticated_commit')fail('retained owner execution window not renewed');
 for(const [actual,expected,label] of [[offer.checkpoint,evidence,'retained owner offer'],[authority.checkpoint,wip,'retained approved WIP'],
   [parent.developer_authority?.checkpoint,wip,'historical parent WIP']])
  if(retainedDigest(actual)!==retainedDigest(expected))fail(label+' differs');
 if(retainedDigest(task.external.receipt)!==latest.receiptHash)fail('latest retained failed receipt changed');
 // Reconcile the immutable accounting digest used by the owner offer, rather
 // than trusting an unsigned tag or a newly synthesized paid history.
 const calls=saved.calls,grants=saved.grants;
 if(!Array.isArray(calls)||!calls.length||calls.length>2000||calls.some(c=>c.state!=='settled')||
    !Array.isArray(grants))fail('complete settled retained history required');
 const sourceGrant=grants.filter(g=>g.developer_approval_id===parent.id);
 if(sourceGrant.length!==1||sourceGrant[0].id!==latest.grantId||
    sourceGrant[0].execution_epoch!==latest.executionEpoch||sourceGrant[0].revoked_at)
  fail('latest retained grant changed');
 const grant=Object.fromEntries(Object.entries(sourceGrant[0]).filter(([k])=>!['stopped_at','revoked_at','token_digest'].includes(k)));
 const missionCalls=[];
 for(const call of calls){
  if(!call.legacy_mission_call_id)fail('retained call lacks its original mission projection');
  missionCalls.push(await readOne('mission_calls','id',call.legacy_mission_call_id));
 }
 const sorted=rows=>[...rows].sort((a,b)=>String(a.id).localeCompare(String(b.id)));
 if(retainedDigest({approval:parent,grant,calls:sorted(calls),missionCalls:sorted(missionCalls)})!==latest.accountingDigest)
  fail('retained accounting changed since authenticated owner decision');
 // The newer artifact must still prove the unchanged baseline. Its precise
 // bytes and decoded diagnostics were both bound into the owner decision.
 let latestRun,latestArchive;
 const latestReader=async(path,binary=false)=>{
  const value=await github(path,binary);
  if(path==='/repos/'+repository+'/actions/runs/'+latest.runId&&!binary)latestRun=value;
  if(binary)latestArchive=createHash('sha256').update(value).digest('hex');
  return value;
 };
 if(latest.kind==='authenticated-rejected-checkpoint'){
  const actual=await loadRejectedRetainedCheckpointDiagnostics({task,repository,github:latestReader,retainedWip:wip,retainedArchive});
  if(retainedArchive&&!latestArchive)latestArchive=actual.artifactSha256;
  if(retainedDigest(actual)!==retainedDigest(latest.diagnostic)||latestRun?.head_sha!==latest.releaseSha||
   latestRun.run_attempt!==latest.runAttempt||latestArchive!==latest.diagnostic.artifactSha256||
   latest.history?.code!=='NATIVE_WIP_CHECKPOINT_DENIED'||latest.history.runId!==latest.runId||
   !Number.isSafeInteger(latest.history.jobId)||latest.history.jobId<1||
   evidence.lineage?.kind!=='consumed-retained-owner-lineage'||evidence.lineage.approvalId!==parent.id||
   evidence.lineage.retainedCheckpointSha!==wip.checkpointSha)
   fail('latest rejected retained diagnostic changed');
  const logs=await github('/repos/'+repository+'/actions/jobs/'+latest.history.jobId+'/logs',true);
  if(jobLogDigest(logs)!==latest.history.logDigest)fail('latest rejected request log changed');
 }else{
 const newer=await loadRecoveryDiagnostics({task,repository,github:latestReader,emptyBaselineSha:latest.baselineSha});
 if(newer.record!==null||latestRun?.head_sha!==latest.releaseSha||latestRun.run_attempt!==latest.runAttempt||
    latestArchive!==latest.artifactSha256||retainedDigest(newer.diagnostics)!==latest.diagnosticsDigest)
  fail('latest unchanged-source retained diagnostic changed');
 }
 const earlierTask={...task,external:{...task.external,receipt:{...task.external.receipt,run_id:Number(wip.runId)}}};
 const earlier=await loadRetainedImplementationEvidence({task:earlierTask,repository,github,
  consumedApproval:latest.kind==='authenticated-rejected-checkpoint'?parent:null});
 const {scopeHash:projectedScope,releaseSha:projectedRelease,...original}=wip;
 if(!earlier.record||projectedScope!==proof.scopeHash||earlier.run?.head_sha!==projectedRelease||
    (earlier.record.releaseSha!==undefined&&earlier.record.releaseSha!==projectedRelease))
  fail('retained historical workflow release changed');
 const {releaseSha:rawRelease,...rawRecord}=earlier.record;
 if(retainedDigest(rawRecord)!==retainedDigest(original)||earlier.retainedDiagnosticsDigest!==evidence.retainedDiagnosticsDigest)
  fail('retained original checkpoint diagnostic changed');
 return earlier;
}

export function recoveryCompletedEvidence(record,diagnostics){
 const last=structuredClone(record.lastCompleted);
 if(last?.adaptiveRepair?.version===2){
  const full=diagnostics?.lifecycleEvidence;
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const hydrate=(saved,value,field,pending=false)=>{
   const hashKey=field+'Digest';
   if(!value||typeof (value[field]??'')!=='string'||(value[field]??'').length>12000||
      (!pending&&digest(value[field]??'')!==saved[hashKey]))fail('full lifecycle evidence missing or altered');
   const expected={...value};
   if(Object.hasOwn(saved,'visualEvidenceDigest')){
    if(!value.visualEvidence||digest(value.visualEvidence)!==saved.visualEvidenceDigest)fail('full lifecycle visual evidence missing or altered');
    delete expected.visualEvidence;expected.visualEvidenceDigest=saved.visualEvidenceDigest;
   }
   // The checkpoint keeps the structured verifier result as its digest and small facts
   // (compactNativeEvidence); the full result is authenticated against that digest.
   if(Object.hasOwn(saved,'structuredDigest')){
    if(value.structured===undefined||digest(value.structured)!==saved.structuredDigest)fail('full lifecycle verification result missing or altered');
    delete expected.structured;expected.structuredDigest=saved.structuredDigest;Object.assign(expected,verificationFacts(value.structured));
   }
   const omit=o=>Object.fromEntries(Object.entries(o).filter(([k])=>k!==field&&k!==hashKey));
   same(omit(expected),omit(saved),'full lifecycle candidate or verdict mismatch');
   return pending?saved:structuredClone(value);
  };
  for(const key of ['verification','review','initialReview']){
   const saved=last[key];if(!saved)continue;
   const value=full?.[key],field=key==='verification'?'detail':'findings';
   // A pending checkpoint predates the verifier's failure output. Authenticate
   // its own saved detail; later diagnostics still identify the same candidate.
   const pending=key==='verification'&&last.adaptiveRepair.nextAction==='verification'&&saved.pending===true&&saved.passed===false;
   if(pending&&(saved.head!==record.completedCheckpointSha||typeof saved.detail!=='string'||saved.detail.length>12000||
      digest(saved.detail)!==saved.detailDigest))fail('pending verification checkpoint missing or altered');
   last[key]=hydrate(saved,value,field,pending);
  }
  if(last.lifecycle&&['review','finalReview'].some(key=>last.lifecycle[key]?.findingsDigest)){
   const value=full?.lifecycle;
   if(!value)fail('full completion lifecycle missing');
   const restored={...last.lifecycle};
   for(const key of ['review','finalReview'])restored[key]=hydrate(last.lifecycle[key],value[key],'findings');
   same(restored,value,'full completion lifecycle mismatch');last.lifecycle=restored;
  }
  return last;
 }
 if(record.phase!=='repair'||last?.review&&last?.verification)return last;
 // Original PR #902 checkpoints retain this evidence in diagnostics rather than
 // lastCompleted. Authenticate that artifact first; never rewrite Git metadata.
 const reviews=diagnostics?.phases?.filter(p=>p.phase==='review'&&p.outcome?.code===0&&p.outcome.signal===null&&p.terminalEvent==='turn.completed')??[];
 const verifications=diagnostics?.verification?.filter(v=>v.head===record.completedCheckpointSha)??[];
 if(last?.phase!=='review'||reviews.length!==1||verifications.length!==1||
    !/^(PASS|CHANGES_REQUESTED)(?:\s|$)/.test(reviews[0].finalMessage??'')||
    !record.reviewFindings?.startsWith(reviews[0].finalMessage)||
    !diagnostics.phases.slice(diagnostics.phases.indexOf(reviews[0])+1).some(p=>p.phase==='repair'))fail('legacy completed review evidence unavailable or ambiguous');
 const delimiter=' Trusted deterministic verification: ',at=record.reviewFindings.indexOf(delimiter);
 if(at<1)fail('legacy full reviewer findings unavailable');
 return {...last,review:{phase:'review',verdict:/^PASS(?:\s|$)/.test(reviews[0].finalMessage)?'pass':'changes_requested',findings:record.reviewFindings.slice(0,at)},verification:verifications[0]};
}

export async function validateRecoveryRecords({record,task,context,project,trialId,authorityKind,accountId,readOne,completedEvidence=record.lastCompleted}){
 if(![1,2].includes(record.version)||record.kind!=='native-unverified-wip'||record.verification!=='unverified'||
    !(record.version===2?['implementation','review','repair','final-review','do_completion']:['implementation','repair']).includes(record.phase)||!sha(record.checkpointSha)||!sha(record.completedCheckpointSha)||!sha(record.sourceTreeSha))fail('invalid WIP identity');
 for(const [value,expected,label] of [[record.taskId,task.id,'task'],[record.projectId,project.id,'project'],
  [record.trialId,trialId,'trial'],[record.originalBaselineSha,context.baselineSha,'baseline'],[record.baseSha,context.baseSha,'base'],
  [record.approvedScopeHash,project.approved_hash,'scope hash'],[record.approvedScope,{hash:project.approved_hash,allowedPaths:context.allowedPaths,contractHash:context.contractHash},'scope and contract']])same(value,expected,label+' mismatch');
 const assignment=await readOne('mission_assignments','id',task.id);
 const run=await readOne('project_runs','mission_id',assignment.mission_id);
 const binding=run.binding;
 if(!binding||project.approved_hash!==project.approval_hash||project.active_mission_id!==assignment.mission_id||run.project_id!==project.id)fail('authoritative project binding unavailable');
 for(const key of ['projectId','baselineSha','baseSha','allowedPaths','cumulativePaths','contractHash'])same(context[key],binding[key],'authoritative '+key+' mismatch');
 same(binding.scopeHash,project.approved_hash,'authoritative scope hash mismatch');
 const approval=await readOne('benchmark_native_spending_approvals','id',record.approvalId);
 const grant=await readOne('benchmark_execution_grants','id',record.grantId);
 if(approval.task_id!==task.id||approval.project_id!==project.id||approval.trial_id!==trialId||approval.account_id!==accountId||!approval.consumed_at||
    grant.mission_assignment_id!==task.id||grant.project_id!==project.id||grant.trial_id!==trialId||grant.account_id!==accountId||
    grant.execution_epoch!==record.executionEpoch||grant.owner_actor_id!==approval.actor_id||grant.repository!==task.repository_full_name||
    grant.protocol_digest!==approval.protocol_digest||grant.model!==approval.model)fail('historical grant binding mismatch');
 if(authorityKind==='ordinary-developer'){
  if(record.authorityKind!==authorityKind||trialId!==null||approval.developer_authority?.version!=='ordinary-developer-v1'||grant.developer_approval_id!==approval.id)fail('ordinary recovery authority mismatch');
 }else if(record.authorityKind||approval.developer_authority||grant.developer_approval_id)fail('benchmark recovery authority mismatch');
 const last=requirePhaseEvidence(record,completedEvidence,authorityKind);
 if(last.modelCall){
  const call=await readOne('benchmark_budget_calls','id',last.modelCall.operationId);
  const missionCall=await readOne('mission_calls','id',last.modelCall.requestKey);
  // A new host can be interrupted before its first paid admission. In that case
  // the last completed request still belongs to a prior, unchanged grant.
  const callGrant=missionCall.lease===grant.id?grant:await readOne('benchmark_execution_grants','id',missionCall.lease);
  if(call.account_id!==accountId||call.request_key!==last.modelCall.requestKey||call.legacy_mission_call_id!==missionCall.id||
     call.actual_tokens!==last.modelCall.actualTokens||call.state!==last.modelCall.settlement||!['settled','overrun'].includes(call.state)||
     missionCall.job_id!==task.id||callGrant.mission_assignment_id!==task.id||callGrant.project_id!==project.id||
     callGrant.account_id!==accountId||callGrant.trial_id!==trialId||callGrant.owner_actor_id!==grant.owner_actor_id||
     callGrant.repository!==grant.repository||callGrant.model!==grant.model||!Number.isSafeInteger(callGrant.execution_epoch)||
     callGrant.execution_epoch>grant.execution_epoch)fail('historical model-call evidence mismatch');
  if(authorityKind==='ordinary-developer'){
   const callApproval=callGrant.id===grant.id?approval:await readOne('benchmark_native_spending_approvals','id',callGrant.developer_approval_id);
   if(!callGrant.developer_approval_id||callApproval.developer_authority?.version!=='ordinary-developer-v1'||callApproval.account_id!==accountId||callApproval.task_id!==task.id||callApproval.project_id!==project.id||callApproval.owner_id!==approval.owner_id)fail('ordinary historical call authority mismatch');
  }
 }
 return record;
}
// What the phase of a record requires of its completed work. This reads nothing but the record and its evidence.
function requirePhaseEvidence(record,last,authorityKind){
 if(!last||last.checkpointSha!==record.completedCheckpointSha)fail('completed checkpoint evidence missing');
 if(!last.modelCall&&record.phase==='repair')fail('repair call evidence missing');
 const adaptive=last.adaptiveRepair;
 // Under a delivery plan deterministic verification decides first: a candidate that failed it is
 // repaired without a review of its own. The completed evidence of such a repair is the finished,
 // failed verification bound to the candidate; a recorded review may belong to an earlier candidate.
 // Every other repair, and every benchmark recovery, still requires the review of its candidate.
 const verificationDriven=authorityKind==='ordinary-developer'&&adaptive?.version===2&&adaptive.nextAction==='repair'&&
  last.verification?.head===record.completedCheckpointSha&&last.verification.passed===false&&last.verification.pending!==true;
 if(adaptive?.version===2){
  const action=adaptive.nextAction;
  if(!['implementation','verification','review','final-review','repair','complete'].includes(action)||
     adaptive.candidateHead!==record.completedCheckpointSha||!Number.isSafeInteger(adaptive.iteration)||adaptive.iteration<0||
     !Number.isSafeInteger(adaptive.stagnant)||adaptive.stagnant<0||!Array.isArray(adaptive.seen)||adaptive.seen.length>16||
     adaptive.seen.some(value=>typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value)))fail('invalid adaptive continuation state');
  if(!last.verification||last.verification.head!==record.completedCheckpointSha||typeof last.verification.passed!=='boolean')fail('adaptive verification binding missing');
  const pending=adaptive.pendingRepair;
  if(pending&&(!Number.isSafeInteger(pending.iteration)||![adaptive.iteration,adaptive.iteration+1].includes(pending.iteration)||
     !sha(pending.source)||!sha(pending.before?.head)||typeof pending.before?.passed!=='boolean'||
     !Array.isArray(pending.priorFindings)||pending.priorFindings.length>32||pending.priorFindings.some(f=>typeof f!=='string'||f.length>240)||
     pending.iteration===adaptive.iteration+1&&(action!=='repair'||pending.before.head!==record.completedCheckpointSha)))fail('invalid pending repair evidence');
  if(action==='verification'&&last.verification.pending!==true)fail('pending verification evidence missing');
  if(['review','final-review','repair','complete'].includes(action)&&last.verification.pending)fail('unfinished verification cannot be accepted');
  if(['repair','complete'].includes(action)&&!verificationDriven&&(!last.review||last.review.reviewedHeadSha!==record.completedCheckpointSha||
     !['review','final-review'].includes(last.review.phase)||!['pass','changes_requested'].includes(last.review.verdict)||
     typeof last.review.findings!=='string'||!last.review.findings.trim()))fail('completed adaptive review binding missing');
  if(action==='complete'&&(last.review.phase!=='final-review'||last.review.verdict!=='pass'||!last.verification.passed))fail('adaptive completion evidence missing');
  if(action==='repair'&&last.review?.verdict==='pass'&&last.verification.passed)fail('adaptive repair evidence inconsistent');
 }
 if(record.version===2&&['review','final-review','do_completion'].includes(record.phase)){
  if(!last.modelCall||!last.verification||last.verification.head!==record.completedCheckpointSha||typeof last.verification.passed!=='boolean')fail('completed boundary verification evidence missing');
  // Under a delivery plan a candidate that failed deterministic verification is repaired without a review, and the
  // repaired candidate that passes it goes straight to its final review: a run that ends there has completed no review yet.
  const firstReviewIsFinal=authorityKind==='ordinary-developer'&&record.phase==='final-review'&&adaptive?.version===2&&adaptive.nextAction==='final-review'&&
   last.repairPerformed===true&&!last.review&&!last.initialReview&&last.verification.passed===true;
  if(record.phase!=='review'&&!firstReviewIsFinal&&(!last.review||!['pass','changes_requested'].includes(last.review.verdict)))fail('completed boundary review evidence missing');
  if(record.phase==='do_completion'&&(!last.lifecycle||last.lifecycle.candidateHead!==record.completedCheckpointSha||last.lifecycle.finalReview?.verdict!=='pass'||!last.verification.passed))fail('completed final review evidence missing');
 }
 if(record.phase==='repair'&&verificationDriven){
  // The repair input is produced again from a fresh verification of the restored candidate.
  if(last.phase!=='review'||typeof record.reviewFindings!=='string')fail('completed verification evidence required for repair');
 }else if(record.phase==='repair'){
  if(last.adaptiveRepair&&last.review?.reviewedHeadSha!==record.completedCheckpointSha)fail('repair reviewer candidate binding mismatch');
  if(last.phase!=='review'||!last.review||!['review','final-review'].includes(last.review.phase)||!['pass','changes_requested'].includes(last.review.verdict)||
     typeof last.review.findings!=='string'||!last.review.findings.trim()||typeof record.reviewFindings!=='string'||!record.reviewFindings.trim()||
     !last.verification||last.verification.head!==record.completedCheckpointSha||typeof last.verification.passed!=='boolean'||
     (last.review.verdict==='pass'&&last.verification.passed))fail('completed review and verification evidence required for repair');
 }
 return last;
}
// The completed work of a record that the next run can continue. A stored record stays the position of its run for ever,
// so the evidence store takes no other one. A provider run has no metered calls and a judge of its own for its record
// (provider-execution-recovery.mjs), so nothing is said about it here.
export const usableCompletedEvidence=(record,diagnostics)=>record.authorityKind==='provider-execution'?undefined:
 requirePhaseEvidence(record,recoveryCompletedEvidence(record,diagnostics),record.authorityKind);

// The saved positions of one task, over all of its runs. They are immutable, so a task that reached the bound could never be
// continued again: it lies far above what the plans of one task can leave. GitHub returns such a list whole.
export const MAX_CHECKPOINT_REFS=20000;
export function recoveryRefs(workspace,taskId){
 if(!/^[a-f0-9-]{36}$/.test(taskId))fail('invalid task identity');
 const output=gitAt(workspace)('ls-remote','--refs','origin',`refs/tags/katie-wip/${taskId}/*`);
 const refs=output?output.split('\n').map(line=>{const [checkpointSha,ref]=line.split(/\s+/);return {checkpointSha,ref};}):[];
 if(refs.length>=MAX_CHECKPOINT_REFS)fail('checkpoint selection exceeds bounds');
 return refs;
}

const approved=(context,path)=>context.allowedPaths.some(p=>path===p||p.endsWith('/')&&path.startsWith(p));
function savedSource(git,workspace,context,commit,only=()=>true){
 // Materialize raw Git blobs, never checkout/smudge/process filters or working
 // tree encodings selected by unreviewed attributes. This also restores files
 // in the completed implementation that the interrupted repair did not touch.
 const paths=git('diff','--no-ext-diff','--no-renames','--name-only','-z',context.baseSha,commit).split('\0').filter(path=>path&&only(path));
 if(paths.length>200)fail('recovery source count exceeds bounds');
 let bytes=0;
 return paths.map(path=>{
  if(/[\x00-\x1f\x7f\\]/.test(path)||path.split('/').some(p=>!p||p==='.'||p==='..')||
     !approved(context,path))fail('unsafe recovery source path');
  const entry=git('ls-tree','-z',commit,'--',path).split('\t')[0];
  if(!entry)return {path,content:null};
  const [mode,type,blob]=entry.split(' ');
  // A baseline file replaced by a directory must be removed before its new
  // descendant blobs are written. Git does not otherwise track directories.
  if(mode==='040000'&&type==='tree'&&sha(blob))return {path,content:null};
  if(!['100644','100755'].includes(mode)||type!=='blob'||!sha(blob))fail('unsafe recovery source type');
  const content=execFileSync('git',[...protectedGitConfig,'cat-file','blob',blob],{cwd:workspace,timeout:20000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']});
  bytes+=content.length;if(bytes>4*1024*1024)fail('recovery source bytes exceed bounds');
  return {path,content,mode};
 });
}
function writeSource(workspace,context,files){
 const deleted=files.filter(file=>file.content===null).sort((a,b)=>b.path.length-a.path.length);
 for(const file of deleted)materialize(workspace,file);
 const directories=new Set();
 for(const {path} of deleted){
  const parts=path.split('/');parts.pop();
  while(parts.length){const parent=parts.join('/');
   if(context.allowedPaths.some(p=>p.endsWith('/')&&(parent+'/'===p||parent.startsWith(p))))directories.add(parent);
   parts.pop();
  }
 }
 for(const path of [...directories].sort((a,b)=>b.length-a.length))materialize(workspace,{path,directoryOnly:true});
 for(const file of files.filter(file=>file.content!==null))materialize(workspace,file);
}

// Validate both complete trees in a private index before changing HEAD or files.
// Read-only history/ref fetching is harmless on rejection. Only a fresh runner
// with no source edits is eligible; never overwrite another recovery attempt.
export function prepareRecovery({workspace,tempRoot,toolsRoot,requestFile,context,record,refs,completedEvidence=record.lastCompleted}){
 record=structuredClone(record);completedEvidence=structuredClone(completedEvidence);
 const git=gitAt(workspace),prefix=`refs/tags/katie-wip/${record.taskId}/`;
 const entries=refs.map(entry=>{
  const match=entry.ref.startsWith(prefix)&&entry.ref.slice(prefix.length).match(/^([1-9][0-9]*)-([1-9][0-9]*)\/([1-9][0-9]*)$/);
  if(!match||!sha(entry.checkpointSha))fail('invalid checkpoint ref');
  return {...entry,run:BigInt(match[1]),attempt:BigInt(match[2]),sequence:BigInt(match[3])};
 });
 entries.sort((a,b)=>a.run!==b.run?(a.run>b.run?-1:1):a.attempt!==b.attempt?(a.attempt>b.attempt?-1:1):a.sequence>b.sequence?-1:1);
 if(!entries.length||entries[0].ref!==record.ref||entries[0].checkpointSha!==record.checkpointSha)fail('latest remote checkpoint lacks matching trusted evidence');
 if(git('rev-parse','HEAD')!==context.baseSha||git('diff','--name-only')||git('diff','--cached','--name-only')||
    git('ls-files','--others','--exclude-standard','-z').split('\0').filter(p=>p&&p!=='AGENT_REQUEST.md').length)fail('recovery requires a clean original runner baseline');
 git('fetch','--no-tags','origin',record.ref);
 if(git('rev-parse','FETCH_HEAD')!==record.checkpointSha)fail('remote checkpoint changed during recovery');
 const raw=git('show','-s','--format=%B',record.checkpointSha);
 if(Buffer.byteLength(raw)>24000)fail('checkpoint metadata exceeds bounds');
 const {checkpointSha:_,ref:__,...metadata}=record;
 same(JSON.parse(raw),metadata,'checkpoint metadata was forged or altered');
 same(git('rev-parse',record.checkpointSha+'^{tree}'),record.sourceTreeSha,'checkpoint tree mismatch');
 if(completedEvidence.adaptiveRepair?.version===2&&['verification','review','final-review','complete'].includes(completedEvidence.adaptiveRepair.nextAction)&&
    record.sourceTreeSha!==git('rev-parse',record.completedCheckpointSha+'^{tree}'))fail('completed candidate contains unverified source modifications');
 const pendingRepair=completedEvidence.adaptiveRepair?.pendingRepair;
 if(pendingRepair){
  same(git('rev-parse',pendingRepair.before.head+'^{tree}'),pendingRepair.source,'pending repair source mismatch');
  git('merge-base','--is-ancestor',pendingRepair.before.head,record.completedCheckpointSha);
 }
 const parents=git('show','-s','--format=%P',record.checkpointSha).split(' ');
 if(parents.length>2||parents[0]!==record.completedCheckpointSha)fail('completed checkpoint ancestry mismatch');
 git('merge-base','--is-ancestor',context.baseSha,record.completedCheckpointSha);
 git('merge-base','--is-ancestor',context.baselineSha,record.completedCheckpointSha);
 const scratch=mkdtempSync(join(tempRoot,'recovery-index-'));
 try{
  const env={...process.env,GIT_INDEX_FILE:join(scratch,'index')};
  for(const commit of [...new Set([record.completedCheckpointSha,record.checkpointSha])]){
   execFileSync('git',[...protectedGitConfig,'read-tree',commit],{cwd:workspace,env,timeout:20000,stdio:'pipe'});
   // An interrupted initial implementation may have no completed source yet.
   if(record.phase==='implementation'&&(commit===context.baseSha||record.version===2&&record.completedCheckpointSha===context.baseSha&&record.sourceTreeSha===git('rev-parse',context.baseSha+'^{tree}')))continue;
   for(const tool of ['project-scope.mjs','recovery-scope.mjs'])execFileSync(process.execPath,[join(toolsRoot,tool),requestFile],{cwd:workspace,env,timeout:20000,stdio:'pipe'});
  }
 }catch{fail('checkpoint fails unchanged cumulative scope gates');}
 finally{rmSync(scratch,{recursive:true,force:true});}
 const files=savedSource(git,workspace,context,record.checkpointSha);
 return Object.freeze({record:structuredClone(record),restore(){
  // No provider session or Git commit is created. The trusted completed commit
  // remains HEAD; unfinished source stays unstaged and explicitly unverified.
  if(git('rev-parse','HEAD')!==context.baseSha||git('diff','--name-only')||git('diff','--cached','--name-only')||
     git('ls-files','--others','--exclude-standard','-z').split('\0').filter(p=>p&&p!=='AGENT_REQUEST.md').length)fail('runner changed after recovery validation');
  writeSource(workspace,context,files);
  // Index-only read-tree and compare-and-swap HEAD preserve candidate ancestry
  // without executing any checkout helpers. WIP is never promoted to HEAD.
  git('read-tree',record.completedCheckpointSha);
  git('update-ref','HEAD',record.completedCheckpointSha,context.baseSha);
  return {verification:'unverified',phase:record.phase,checkpointSha:record.checkpointSha,completedCheckpointSha:record.completedCheckpointSha,
   reviewFindings:record.reviewFindings,checkpointEvidence:structuredClone(record.lastCompleted),lastCompleted:structuredClone(completedEvidence)};
 }});
}

// A new attempt of a project continues the source its previous attempt saved: the files within the approved paths are
// written into the clean baseline, unstaged and unverified, before the first worker starts. False when there are none.
export function continueEarlierAttempt({workspace,context,commit}){
 const git=gitAt(workspace);
 if(!sha(commit))fail('invalid earlier attempt');
 if(git('rev-parse','HEAD')!==context.baseSha||git('diff','--name-only')||git('diff','--cached','--name-only')||
    git('ls-files','--others','--exclude-standard','-z').split('\0').filter(p=>p&&p!=='AGENT_REQUEST.md').length)fail('an earlier attempt requires a clean original runner baseline');
 const files=savedSource(git,workspace,context,commit,path=>approved(context,path));
 writeSource(workspace,context,files);
 return files.length>0;
}
