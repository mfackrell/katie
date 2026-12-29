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

export async function validateRecoveryRecords({record,task,context,project,accountId,readOne,completedEvidence=record.lastCompleted}){
 if(![1,2].includes(record.version)||record.kind!=='native-unverified-wip'||record.verification!=='unverified'||
    !(record.version===2?['implementation','review','repair','final-review','do_completion']:['implementation','repair']).includes(record.phase)||!sha(record.checkpointSha)||!sha(record.completedCheckpointSha)||!sha(record.sourceTreeSha))fail('invalid WIP identity');
 for(const [value,expected,label] of [[record.taskId,task.id,'task'],[record.projectId,project.id,'project'],
  [record.trialId,null,'trial'],[record.originalBaselineSha,context.baselineSha,'baseline'],[record.baseSha,context.baseSha,'base'],
  [record.approvedScopeHash,project.approved_hash,'scope hash'],[record.approvedScope,{hash:project.approved_hash,allowedPaths:context.allowedPaths,contractHash:context.contractHash},'scope and contract']])same(value,expected,label+' mismatch');
 const assignment=await readOne('mission_assignments','id',task.id);
 const run=await readOne('project_runs','mission_id',assignment.mission_id);
 const binding=run.binding;
 if(!binding||project.approved_hash!==project.approval_hash||project.active_mission_id!==assignment.mission_id||run.project_id!==project.id)fail('authoritative project binding unavailable');
 for(const key of ['projectId','baselineSha','baseSha','allowedPaths','cumulativePaths','contractHash'])same(context[key],binding[key],'authoritative '+key+' mismatch');
 same(binding.scopeHash,project.approved_hash,'authoritative scope hash mismatch');
 const approval=await readOne('benchmark_native_spending_approvals','id',record.approvalId);
 const grant=await readOne('benchmark_execution_grants','id',record.grantId);
 if(approval.task_id!==task.id||approval.project_id!==project.id||approval.trial_id!==null||approval.account_id!==accountId||!approval.consumed_at||
    grant.mission_assignment_id!==task.id||grant.project_id!==project.id||grant.trial_id!==null||grant.account_id!==accountId||
    grant.execution_epoch!==record.executionEpoch||grant.owner_actor_id!==approval.actor_id||grant.repository!==task.repository_full_name||
    grant.protocol_digest!==approval.protocol_digest||grant.model!==approval.model)fail('historical grant binding mismatch');
 if(record.authorityKind!=='ordinary-developer'||approval.developer_authority?.version!=='ordinary-developer-v1'||grant.developer_approval_id!==approval.id)fail('ordinary recovery authority mismatch');
 const last=requirePhaseEvidence(record,completedEvidence);
 if(last.modelCall){
  const call=await readOne('benchmark_budget_calls','id',last.modelCall.operationId);
  const missionCall=await readOne('mission_calls','id',last.modelCall.requestKey);
  // A new host can be interrupted before its first paid admission. In that case
  // the last completed request still belongs to a prior, unchanged grant.
  const callGrant=missionCall.lease===grant.id?grant:await readOne('benchmark_execution_grants','id',missionCall.lease);
  if(call.account_id!==accountId||call.request_key!==last.modelCall.requestKey||call.legacy_mission_call_id!==missionCall.id||
     call.actual_tokens!==last.modelCall.actualTokens||call.state!==last.modelCall.settlement||!['settled','overrun'].includes(call.state)||
     missionCall.job_id!==task.id||callGrant.mission_assignment_id!==task.id||callGrant.project_id!==project.id||
     callGrant.account_id!==accountId||callGrant.trial_id!==null||callGrant.owner_actor_id!==grant.owner_actor_id||
     callGrant.repository!==grant.repository||callGrant.model!==grant.model||!Number.isSafeInteger(callGrant.execution_epoch)||
     callGrant.execution_epoch>grant.execution_epoch)fail('historical model-call evidence mismatch');
  const callApproval=callGrant.id===grant.id?approval:await readOne('benchmark_native_spending_approvals','id',callGrant.developer_approval_id);
  if(!callGrant.developer_approval_id||callApproval.developer_authority?.version!=='ordinary-developer-v1'||callApproval.account_id!==accountId||callApproval.task_id!==task.id||callApproval.project_id!==project.id||callApproval.owner_id!==approval.owner_id)fail('ordinary historical call authority mismatch');
 }
 return record;
}
// What the phase of a record requires of its completed work. This reads nothing but the record and its evidence.
function requirePhaseEvidence(record,last){
 if(!last||last.checkpointSha!==record.completedCheckpointSha)fail('completed checkpoint evidence missing');
 if(!last.modelCall&&record.phase==='repair')fail('repair call evidence missing');
 const adaptive=last.adaptiveRepair;
 // Under a delivery plan deterministic verification decides first: a candidate that failed it is
 // repaired without a review of its own. The completed evidence of such a repair is the finished,
 // failed verification bound to the candidate; a recorded review may belong to an earlier candidate.
 // Every other repair, and every benchmark recovery, still requires the review of its candidate.
 const verificationDriven=record.authorityKind==='ordinary-developer'&&adaptive?.version===2&&adaptive.nextAction==='repair'&&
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
  // Under a delivery plan a candidate that passes deterministic verification goes straight to its one review: a run that
  // ends there has completed no review yet.
  const firstReviewIsFinal=record.authorityKind==='ordinary-developer'&&record.phase==='final-review'&&adaptive?.version===2&&adaptive.nextAction==='final-review'&&
   !last.review&&!last.initialReview&&last.verification.passed===true;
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
// so the evidence store takes no other one.
export const usableCompletedEvidence=(record,diagnostics)=>
 requirePhaseEvidence(record,recoveryCompletedEvidence(record,diagnostics));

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
   unfinishedSource:record.sourceTreeSha!==git('rev-parse',record.completedCheckpointSha+'^{tree}'),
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
