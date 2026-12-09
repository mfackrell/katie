import {createHash} from 'node:crypto';
import {digest} from '@/lib/projects/contract';
import {loadRecoveryDiagnostics,loadRejectedRetainedCheckpointDiagnostics} from '../../scripts/benchmark/native-wip-recovery.mjs';
import {readDeveloperHandoff} from '../../scripts/benchmark/developer-dispatch-contract.mjs';
import {unpackDevelopmentRequest} from '../../scripts/request-envelope.mjs';

type Row=Record<string,unknown>;
type Reader=(path:string,binary?:boolean)=>Promise<unknown>;
export type NativePackageCleanBaselineInput={
 intent:'ordinary-package-capacity-correction';task:Row;context:Row;snapshot:Row;priorApproval?:Row;
 github:Reader;listWipRefs:()=>Promise<unknown>;readCommit:(sha:string)=>Promise<unknown>;
 readIssue:(number:number)=>Promise<unknown>;missionCalls:Row[];dispatchEvents:Row[];handoffKey:string;
};
export type NativePackageCleanBaselineProof={
 kind:'authenticated-clean-baseline';version:1;taskId:string;projectId:string;accountId:string;approvalId:string;
 grantId:string;executionEpoch:number;runId:string;runAttempt:number;releaseSha:string;baselineSha:string;
 sourceTreeSha:string;scopeHash:string;contractHash:string;diagnosticsDigest:string;artifactSha256:string;
 receiptHash:string;accountingDigest:string;settledCallIds:string[];settledTokens:number;
 admission:{code:'GATEWAY_ADMISSION_DENIED';reservationTokens:number;requestHash:string;runId:string;jobId:number;logDigest:string;inputTokens:number;opaqueTokens:number;outputTokens:number;protocolTokens:number};
};
const deny=(reason:string):never=>{throw Error('NATIVE_PACKAGE_CLEAN_BASELINE_DENIED: '+reason);};
const row=(value:unknown):Row=>value&&typeof value==='object'&&!Array.isArray(value)?value as Row:deny('record unavailable');
const rows=(value:unknown):Row[]=>Array.isArray(value)&&value.length<2000?value.map(row):deny('complete bounded inventory required');
const text=(value:unknown):string=>typeof value==='string'&&value.length>0?value:deny('identity unavailable');
const integer=(value:unknown):number=>Number.isSafeInteger(Number(value))&&Number(value)>=0&&value!==null&&value!==''?Number(value):deny('invalid accounting value');
const stamp=(value:unknown):number=>typeof value==='string'&&Number.isFinite(Date.parse(value))?Date.parse(value):deny('timestamp unavailable');
const same=(a:unknown,b:unknown,reason:string)=>{if(digest(a??null)!==digest(b??null))deny(reason);};

function nativeRequestHistory(logs:string,settledCalls:Row[]){
 if(typeof logs!=='string'||Buffer.byteLength(logs)>8*1024*1024)deny('bounded native job log required');
 const events=logs.split(/\r?\n/).flatMap(line=>{
  const match=line.match(/^\d{4}-\d\d-\d\dT[\d:.]+Z (NATIVE_GATEWAY_INPUT_COUNT|NATIVE_GATEWAY_DENIAL_CODE) (.+)$/);
  if(!match&&/(?:^|\s)NATIVE_GATEWAY_(?:INPUT_COUNT|DENIAL_CODE)(?:\s|$)/.test(line))deny('native diagnostic log malformed');
  return match?[{kind:match[1],text:match[2]}]:[];
 });
 const denials=events.filter(e=>e.kind==='NATIVE_GATEWAY_DENIAL_CODE');
 const terminal=events.at(-1)?.kind==='NATIVE_GATEWAY_DENIAL_CODE'?events.at(-1):null;
 if(denials.length>1||denials.length===1&&!terminal)deny('one terminal native capacity denial required');
 const counts=(terminal?events.slice(0,-1):events).map(event=>{
  const count:Row=(()=>{try{return row(JSON.parse(event.text));}catch{return deny('native count log malformed');}})();
  const inputTokens=integer(count.inputTokens),opaqueTokens=integer(count.opaqueHeadroom),outputTokens=integer(count.outputCap),protocolTokens=integer(count.protocolHeadroom),reservationTokens=integer(count.reservationTokens),requestHash=text(count.requestHash);
  if(protocolTokens!==1024||outputTokens<1||reservationTokens!==inputTokens+opaqueTokens+outputTokens+protocolTokens||
   reservationTokens>120000||!/^[a-f0-9]{64}$/.test(requestHash))deny('native request reservation differs');
  return {inputTokens,opaqueTokens,outputTokens,protocolTokens,reservationTokens,requestHash};
 });
 if(new Set(counts.map(c=>c.requestHash)).size!==counts.length)deny('ambiguous native request sequence');
 const ordered=[...settledCalls].sort((a,b)=>stamp(a.created_at)-stamp(b.created_at));
 if(ordered.some((call,index)=>call.state!=='settled'||integer(call.reserved_tokens)!==counts[index]?.reservationTokens))deny('native count history does not match settled source calls');
 return {counts,terminal,ordered};
}

export function parseNativeCapacityDenial(logs:string,settledCalls:Row[],inspectEligibility=false){
 const {counts,terminal}=nativeRequestHistory(logs,settledCalls);
 // Only a complete authenticated nonmatching history is ineligible. Unknown
 // errors and malformed/missing counts remain failures, never a fallback.
 if(inspectEligibility&&counts.length>=settledCalls.length&&counts.length<=settledCalls.length+1
  &&(!terminal&&counts.length===settledCalls.length||terminal&&[
   'GATEWAY_EXECUTION_STOPPED','GATEWAY_TOKEN_INVALID','GATEWAY_UNBOUNDED_INPUT_DENIED',
   'GATEWAY_UPSTREAM_UNCERTAIN','GATEWAY_PROVIDER_CONTEXT_DENIED','GATEWAY_PROVIDER_REFUSED',
   'GATEWAY_REQUEST_EXCEEDS_GRANT','GATEWAY_OUTPUT_LIMIT_DENIED'
  ].includes(terminal.text)))return null;
 if(counts.length!==settledCalls.length+1||terminal?.text!=='GATEWAY_ADMISSION_DENIED')deny('one terminal native capacity denial required');
 return {code:'GATEWAY_ADMISSION_DENIED' as const,...counts.at(-1)!,logDigest:createHash('sha256').update(logs).digest('hex')};
}

// A dirty checkpoint rejection has only already-settled requests, not a
// denied next reservation. Keep this evidence distinct from a clean-baseline
// capacity failure. The caller must independently authenticate the source
// grant, workflow attempt, artifact, original retained WIP and receipts.
export function parseNativeRejectedCheckpointHistory(logs:string,settledCalls:Row[]){
 const {counts,terminal,ordered}=nativeRequestHistory(logs,settledCalls);
 if(terminal?.text!=='NATIVE_WIP_CHECKPOINT_DENIED'||!ordered.length||counts.length!==ordered.length||
  new Set(ordered.map(call=>text(call.id))).size!==ordered.length||
  ordered.some(call=>integer(call.actual_tokens)<1||integer(call.actual_tokens)>integer(call.reserved_tokens)))
  deny('complete settled rejected checkpoint history required');
 return {code:'NATIVE_WIP_CHECKPOINT_DENIED' as const,
  logDigest:createHash('sha256').update(logs).digest('hex'),
  requests:counts.map((count,index)=>({...count,callId:text(ordered[index].id),actualTokens:integer(ordered[index].actual_tokens)})),
  maxObservedReservation:Math.max(...counts.map(count=>count.reservationTokens))};
}

/** Read-only evidence for the existing ordinary dispatcher. This is not a WIP
 * commit, resource amendment, execution grant, retry, or acceptance receipt. */
async function authenticatePaidFailureSource(input:NativePackageCleanBaselineInput,inspectEligibility=false,retainedRefs?:Row[],rejectedWip?:Row){
 if(rejectedWip&&(inspectEligibility||!retainedRefs?.length||input.priorApproval))deny('explicit retained rejected checkpoint source required');
 if(input.intent!=='ordinary-package-capacity-correction')deny('explicit ordinary package correction required');
 const task=structuredClone(input.task),context=structuredClone(input.context),snapshot=structuredClone(input.snapshot);
 const saved=row(snapshot.snapshot),project=row(saved.project),assignment=row(saved.assignment),mission=row(saved.mission);
 const current=row(saved.approval),approval=structuredClone(input.priorApproval??current),account=row(saved.account),binding=row(saved.binding);
 const external=row(task.external),taskId=text(task.id),projectId=text(context.projectId),accountId=text(account.id),approvalId=text(approval.id);
 const repository=text(task.repository_full_name),baselineSha=text(context.baselineSha),scopeHash=text(project.approved_hash),contractHash=text(context.contractHash);
 const manager=saved.capacityManager?row(saved.capacityManager):null;
 const managerActive=manager&&['assignmentId','missionId','sourceMissionId','principalId'].every(key=>typeof manager[key]==='string'&&/^[a-f0-9-]{36}$/.test(manager[key] as string))&&
  manager.sourceMissionId===mission.id&&project.active_mission_id===manager.missionId;
 if(snapshot.authorityKind!=='ordinary-developer'||repository!=='mfackrell/katie'||
  !['blocked','dispatching'].includes(String(task.status))||!['blocked','running'].includes(String(project.status))||
  task.kind!=='development'||assignment.id!==taskId||assignment.role!=='development'||mission.project_kind!=='development'||
  mission.id!==assignment.mission_id||mission.project_id!==projectId||project.id!==projectId||project.active_mission_id!==mission.id&&!managerActive||
  project.phase!=='development'||project.approval_hash!==scopeHash||!inspectEligibility&&context.baseSha!==baselineSha||
  !/^[a-f0-9]{40}$/.test(baselineSha)||!/^[a-f0-9]{64}$/.test(scopeHash)||!/^[a-f0-9]{64}$/.test(contractHash)||
  !Array.isArray(context.cumulativePaths)||!context.cumulativePaths.length||!Array.isArray(context.allowedPaths)||!context.allowedPaths.length)
  deny('original ordinary package binding differs');
 for(const key of ['projectId','baseSha','baselineSha','allowedPaths','cumulativePaths','contractHash'])same(context[key],binding[key],'saved '+key+' differs');
 same(binding.scopeHash,scopeHash,'saved approved scope differs');same(binding.contract,context.contract,'saved browser contract differs');
 same(digest(context.contract),contractHash,'browser contract hash differs');
 same(row(saved.task).id,taskId,'snapshot task differs');same(row(row(saved.task).external).receipt,external.receipt,'saved failed receipt differs');
 for(const key of ['taskId','projectId','scopeHash','baselineSha','contractHash'])same(row(snapshot.binding)[key],{taskId,projectId,scopeHash,baselineSha,contractHash}[key],'lifecycle '+key+' differs');
 if(approval.trial_id!==null||approval.continuation_id!==null||row(approval.developer_authority).version!=='ordinary-developer-v1'||
  approval.task_id!==taskId||approval.project_id!==projectId||approval.account_id!==accountId||!approval.consumed_at||approval.revoked_at||
  approval.repository!==repository||approval.owner_id!==snapshot.ownerId||approval.actor_id!==project.actor_id||approval.chat_id!==project.chat_id||
  account.arm!=='developer'||account.trial_id!==null||account.experiment_id!==null||account.developer_task_id!==taskId||account.developer_project_id!==projectId||account.owner_actor_id!==approval.actor_id||account.frozen_at||
  snapshot.accountId!==accountId||snapshot.approvalId!==current.id||current.account_id!==accountId||current.task_id!==taskId||current.project_id!==projectId||current.owner_id!==approval.owner_id||current.revoked_at||
  current.id!==approvalId&&current.previous_developer_approval_id!==approvalId)
  deny('ordinary source authority differs');
 same(row(approval.developer_authority).binding,binding,'original authority scope differs');
 const grants=rows(saved.grants),sourceGrants=grants.filter(g=>g.developer_approval_id===approvalId);
 if(sourceGrants.length!==1)deny('unique historical grant required');
 const grant=sourceGrants[0],grantId=text(grant.id),executionEpoch=integer(grant.execution_epoch);
 if(!executionEpoch||grant.revoked_at||grant.trial_id!==null||grant.account_id!==accountId||grant.mission_assignment_id!==taskId||grant.project_id!==projectId||
  grant.owner_actor_id!==approval.actor_id||grant.repository!==repository||grant.model!==approval.model||grant.protocol_digest!==approval.protocol_digest)
  deny('historical grant binding differs');
 const inventory=await input.listWipRefs();
 const refs:unknown[]=Array.isArray(inventory)&&inventory.length<1000?inventory:deny('bounded WIP inventory required');
 if(refs.length&&!inspectEligibility&&!retainedRefs)deny('existing WIP requires ordinary checkpoint recovery');
 if(retainedRefs)same(refs,retainedRefs,'retained WIP inventory changed');
 if(refs.some(value=>{const ref=row(value);return typeof ref.ref!=='string'||!ref.ref.startsWith('refs/tags/katie-wip/'+taskId+'/')||!/^[a-f0-9]{40}$/.test(String(row(ref.object).sha??''));}))deny('WIP inventory identity differs');
 let run:Row|undefined,artifactSha256='';
 const runId=String(row(external.receipt).run_id),runPath=`/repos/${repository}/actions/runs/${runId}`;
 const reader:Reader=async(path,binary)=>{
  const value=await input.github(path,binary);
  if(path===runPath&&!binary)run=structuredClone(row(value));
  if(binary){const bytes=Buffer.isBuffer(value)?value:deny('diagnostic archive unavailable');artifactSha256=createHash('sha256').update(bytes).digest('hex');}
  return value;
 };
 const rejected=rejectedWip?await loadRejectedRetainedCheckpointDiagnostics({task,repository,github:reader,retainedWip:rejectedWip}):null;
 const loaded=rejectedWip?null:await loadRecoveryDiagnostics({task,repository,github:reader,emptyBaselineSha:inspectEligibility?context.baseSha:baselineSha});
 if(rejectedWip){
  if(!rejected||rejected.runId!==runId||rejected.artifactSha256!==artifactSha256||rejected.baselineSha!==baselineSha||
   rejected.retainedCheckpointSha!==rejectedWip.checkpointSha||!run||!artifactSha256)deny('rejected checkpoint source differs');
 }else{
 const clean=loaded??deny('clean baseline diagnostics unavailable');
 if(inspectEligibility&&clean.record!==null){
  const record=row(clean.record);
  if(![1,2].includes(Number(record.version))||record.kind!=='native-unverified-wip'||record.verification!=='unverified'
   ||!(record.version===2?['implementation','review','repair','final-review','do_completion']:['implementation','repair']).includes(String(record.phase))
   ||!['checkpointSha','completedCheckpointSha','sourceTreeSha'].every(key=>typeof record[key]==='string'&&/^[a-f0-9]{40}$/.test(record[key] as string))
   ||record.taskId!==taskId||record.projectId!==projectId||record.authorityKind!=='ordinary-developer'||record.trialId!==null)
   deny('authenticated WIP diagnostic identity differs');
  return null;
 }
 if(refs.length&&!retainedRefs)deny('WIP inventory contradicts clean baseline diagnostics');
 if(inspectEligibility&&context.baseSha!==baselineSha)return null;
 if(clean.record!==null||!run||!artifactSha256)deny('clean original baseline was not authenticated');
 }
 const failedRun:Row=run??deny('failed run unavailable'),started=stamp(failedRun.created_at),finished=stamp(failedRun.updated_at),releaseSha=text(failedRun.head_sha);
 if(started>finished||stamp(grant.created_at)<started||stamp(grant.created_at)>finished||
  stamp(approval.consumed_at)<started||stamp(approval.consumed_at)>finished)deny('grant does not belong to failed run');
 const claims=input.dispatchEvents.filter(e=>e.event==='developer_native_dispatch_claimed'&&e.project_id===projectId&&row(e.data).approvalId===approvalId);
 if(claims.length!==1||row(claims[0].data).taskId!==taskId||row(claims[0].data).releaseSha!==releaseSha||stamp(claims[0].created_at)>started)
  deny('historical dispatch claim differs');
 const issueNumber=integer(external.issueNumber),issue=row(await input.readIssue(issueNumber)),owner=repository.split('/')[0];
 if(row(issue.user).login?.toString().toLowerCase()!==owner.toLowerCase())deny('original owner issue required');
 const body=unpackDevelopmentRequest(String(issue.body??''));
 if(!body.startsWith(`<!-- katie-managed-task:${taskId} -->\n`))deny('original issue task marker differs');
 const proof=readDeveloperHandoff(body,input.handoffKey,started);
 const successorHeader=current.id!==approvalId&&proof.approvalId===current.id;
 if(proof.authorityKind!=='ordinary-developer'||proof.taskId!==taskId||proof.projectId!==projectId||(!successorHeader&&proof.approvalId!==approvalId)||proof.accountId!==accountId||
  proof.scopeHash!==scopeHash||proof.contractHash!==contractHash||proof.baselineSha!==baselineSha||(!successorHeader&&proof.releaseSha!==releaseSha))
  deny('signed failed-run handoff differs');
 if(successorHeader){
  const currentClaims=input.dispatchEvents.filter(e=>e.event==='developer_native_dispatch_claimed'&&e.project_id===projectId&&row(e.data).approvalId===current.id);
  if(current.consumed_at||external.developerReleaseSha!==proof.releaseSha||currentClaims.length!==1||
   row(currentClaims[0].data).taskId!==taskId||row(currentClaims[0].data).releaseSha!==proof.releaseSha||stamp(currentClaims[0].created_at)<finished)
   deny('successor issue lacks exact current dispatch claim');
 }
 const calls=rows(saved.calls),missionCalls=structuredClone(input.missionCalls),byId=new Map(missionCalls.map(c=>[c.id,c]));
 if(!calls.length||calls.length!==missionCalls.length||byId.size!==missionCalls.length)deny('complete paid call history required');
 let settledTokens=0;const sourceCalls:Row[]=[];
 for(const call of calls){
  const native=byId.get(call.legacy_mission_call_id)??deny('linked mission call unavailable'),usage=row(call.provider_usage);
  const callGrant=grants.find(g=>g.id===native?.lease);
  if(!native||native.job_id!==taskId||call.request_key!==native.id||call.account_id!==accountId||call.state!=='settled'||
   call.model!==approval.model||!call.provider_request_id||!callGrant||callGrant.account_id!==accountId||callGrant.mission_assignment_id!==taskId||callGrant.project_id!==projectId||
   callGrant.owner_actor_id!==approval.actor_id||callGrant.repository!==repository||callGrant.model!==approval.model||callGrant.trial_id!==null||
   !callGrant.developer_approval_id||integer(callGrant.execution_epoch)>executionEpoch||
   integer(call.actual_tokens)!==integer(usage.input_tokens)+integer(usage.output_tokens)||(usage.total_tokens!==undefined&&integer(usage.total_tokens)!==integer(call.actual_tokens))||
   integer(native.actual_tokens)!==integer(call.actual_tokens))deny('settled provider call history differs');
  settledTokens+=integer(call.actual_tokens);
  if(native.lease===grantId){if(stamp(call.created_at)<started||stamp(call.created_at)>finished)deny('paid request outside failed run');sourceCalls.push(call);}
 }
 if(!sourceCalls.length||integer(account.spent_tokens)!==settledTokens||integer(mission.actual_tokens)!==settledTokens||
  integer(mission.calls)+integer(mission.routing_calls)!==missionCalls.length)deny('paid accounting snapshot differs');
 // Authenticate the complete all-attempt inventory before selecting the
 // attempt already bound to the failed-run diagnostics.
 const runAttempt=integer(failedRun.run_attempt);
 const jobListing=row(await input.github(`${runPath}/jobs?filter=all&per_page=100`)),jobs=rows(jobListing.jobs);
 if(integer(jobListing.total_count)!==jobs.length||jobs.length>100||new Set(jobs.map(job=>integer(job.id))).size!==jobs.length)deny('complete failed-run jobs required');
 if(jobs.some(job=>!integer(job.id)||String(job.run_id)!==runId||typeof job.run_attempt!=='number'||!Number.isSafeInteger(job.run_attempt)||job.run_attempt<1||job.run_attempt>runAttempt))deny('failed-run job attempt differs');
 const attemptJobs=jobs.filter(job=>job.run_attempt===runAttempt);
 if(!attemptJobs.length)deny('authenticated failed-run attempt missing');
 const failedBuilds=attemptJobs.filter(job=>job.name==='build'&&job.status==='completed'&&job.conclusion==='failure');
 if(failedBuilds.length!==1)deny('unique failed native build job required');
 const build=failedBuilds[0],jobId=integer(build.id);
 if(!jobId||stamp(grant.created_at)<stamp(build.started_at)||stamp(grant.created_at)>stamp(build.completed_at))deny('source grant outside native build job');
 const rawLogs=await input.github(`/repos/${repository}/actions/jobs/${jobId}/logs`,true);
 if(!Buffer.isBuffer(rawLogs)&&typeof rawLogs!=='string')deny('authenticated native job log unavailable');
 const logText=Buffer.isBuffer(rawLogs)?rawLogs.toString('utf8'):typeof rawLogs==='string'?rawLogs:deny('native job log unavailable');
 return {snapshot,approval,grant,taskId,projectId,accountId,approvalId,grantId,executionEpoch,runId,runAttempt,releaseSha,baselineSha,scopeHash,contractHash,
  artifactSha256,external,sourceCalls,settledTokens,calls,missionCalls,jobId,logText,loaded,rejected,successorHeader,current};
}

// Keep the existing capacity proof distinct from a rejected dirty checkpoint.
async function authenticateCapacityFailure(input:NativePackageCleanBaselineInput,inspectEligibility=false,retainedRefs?:Row[]){
 const source=await authenticatePaidFailureSource(input,inspectEligibility,retainedRefs);
 if(!source)return null;
 const {snapshot,approval,grant,taskId,projectId,accountId,approvalId,grantId,executionEpoch,runId,runAttempt,releaseSha,baselineSha,scopeHash,contractHash,
  artifactSha256,external,sourceCalls,settledTokens,calls,missionCalls,jobId,logText,successorHeader,current}=source;
 const loaded=source.loaded??deny('clean baseline diagnostics unavailable');
 const parsedAdmission=parseNativeCapacityDenial(logText,sourceCalls,inspectEligibility);
 if(!parsedAdmission)return null;
 const admission={...parsedAdmission,runId,jobId};
 const commit=row(await input.readCommit(baselineSha)),sourceTreeSha=text(row(commit.tree).sha);
 if(commit.sha!==baselineSha||!/^[a-f0-9]{40}$/.test(sourceTreeSha))deny('original baseline object differs');
 const finalRefs=await input.listWipRefs();if(!Array.isArray(finalRefs)||!retainedRefs&&finalRefs.length)deny('WIP appeared during proof preparation');
 if(retainedRefs)same(finalRefs,retainedRefs,'retained WIP inventory changed during proof preparation');
 const immutableGrant=Object.fromEntries(Object.entries(grant).filter(([key])=>!['stopped_at','revoked_at','token_digest'].includes(key)));
 const checkpoint:NativePackageCleanBaselineProof={kind:'authenticated-clean-baseline',version:1,taskId,projectId,accountId,approvalId,grantId,executionEpoch,
  runId,runAttempt,releaseSha,baselineSha,sourceTreeSha,scopeHash,contractHash,
  diagnosticsDigest:digest(loaded.diagnostics),artifactSha256,receiptHash:digest(external.receipt),admission,
  accountingDigest:digest({approval,grant:immutableGrant,calls:[...calls].sort((a,b)=>String(a.id).localeCompare(String(b.id))),missionCalls:[...missionCalls].sort((a,b)=>String(a.id).localeCompare(String(b.id)))}),
  settledCallIds:sourceCalls.map(c=>text(c.id)).sort(),settledTokens};
 if(successorHeader){
  const authority=row(current.developer_authority),marker=row(authority.packageResourceAmendment);
  const {capacitySourceStateHash,...source}=row(authority.checkpoint);
  if(marker.version!=='ordinary-package-native-capacity-v1'||typeof capacitySourceStateHash!=='string'||!/^[a-f0-9]{64}$/.test(capacitySourceStateHash)
   ||marker.capacitySourceStateHash!==capacitySourceStateHash)deny('successor native resource receipt differs');
  same(source,checkpoint,'successor source proof differs');
 }
 return {kind:'authenticated-clean-baseline' as const,record:null,checkpoint,diagnostics:loaded.diagnostics,snapshot};
}


// Keep the existing clean-baseline path strict. The distinct retained proof
// is evidence only; callers must never substitute its latest failure for WIP.
export async function authenticateNativePackageCleanBaseline(input:NativePackageCleanBaselineInput,inspectEligibility=false){
 return authenticateCapacityFailure(input,inspectEligibility);
}

export type RetainedNativeCapacityInput=Omit<NativePackageCleanBaselineInput,'intent'|'priorApproval'>&{
 intent:'ordinary-retained-wip-capacity-correction';
 historicalApprovals:Row[];
 executionWindow?:Row;
 historicalOffers?:Row[];
 historicalDecisions?:Row[];
};


/** Read-only lineage inspection for an already-consumed retained owner
 * amendment. Callers must supply complete, server-owned approval/offer/decision
 * rows. The earlier WIP, paid failure, and latest rejected checkpoint must still
 * be authenticated separately. This is not an admission or continuation.
 */
export function inspectConsumedRetainedOwnerLineage(input:{
 snapshot:Row;packageId:string;historicalApprovals:Row[];historicalOffers:Row[];historicalDecisions:Row[];
}){
 const snapshot=row(input.snapshot),saved=row(snapshot.snapshot),current=row(saved.approval);
 const authority=row(current.developer_authority),record=row(authority.checkpoint);
 const marker=row(authority.retainedCapacityAmendment),evidence=row(authority.retainedCapacityEvidence),failure=row(evidence.latestFailure);
 const binding=row(saved.binding),history=rows(input.historicalApprovals),offers=rows(input.historicalOffers),decisions=rows(input.historicalDecisions);
 const byId=new Map(history.map(a=>[a.id,a])),byOffer=new Map(offers.map(o=>[o.id,o])),byDecision=new Map(decisions.map(d=>[d.proposal_id,d]));
 if(history.length<4||history.length>100||byId.size!==history.length||byOffer.size!==offers.length||byDecision.size!==decisions.length||
  offers.length>100||decisions.length>100)deny('complete unique retained owner history required');
 same(byId.get(current.id),current,'current consumed approval differs from history');
 const renewal=row(byId.get(current.previous_developer_approval_id));
 const unused=row(byId.get(renewal.previous_developer_approval_id));
 const original=row(byId.get(record.approvalId));
 const chain=[original,unused,renewal,current];
 if(new Set(chain.map(a=>a.id)).size!==4||unused.previous_developer_approval_id!==original.id||
  !original.consumed_at||unused.consumed_at||!renewal.consumed_at||!current.consumed_at||
  snapshot.authorityKind!=='ordinary-developer'||snapshot.approvalId!==current.id||snapshot.ownerId!==current.owner_id||
  snapshot.accountId!==current.account_id||
  record.kind!=='native-unverified-wip'||record.version!==2||record.verification!=='unverified'||record.phase!=='implementation'||
  record.authorityKind!=='ordinary-developer'||record.trialId!==null||record.taskId!==current.task_id||
  record.projectId!==current.project_id||record.scopeHash!==binding.scopeHash||record.approvedScopeHash!==binding.scopeHash)
  deny('exact consumed retained approval lineage required');
 for(const approval of chain){
  const a=row(approval.developer_authority);
  if(approval.revoked_at||approval.trial_id!==null||a.version!=='ordinary-developer-v1'||
   ['task_id','project_id','account_id','owner_id','actor_id','chat_id','repository','model','protocol_digest'].some(key=>approval[key]!==current[key]))
   deny('retained owner lineage binding differs');
  same(a.binding,binding,'retained owner lineage scope differs');
  const offer=row(byOffer.get(approval.developer_proposal_id)),decision=row(byDecision.get(approval.developer_proposal_id));
  if(offer.id!==approval.developer_proposal_id||offer.owner_id!==approval.owner_id||offer.task_id!==approval.task_id||
   offer.project_id!==approval.project_id||offer.snapshot_hash!==a.snapshotHash||
   decision.proposal_id!==offer.id||decision.owner_id!==approval.owner_id||decision.decision!=='approved'||
   decision.developer_approval_id!==approval.id||
   stamp(decision.created_at)!==stamp(approval.created_at)||stamp(offer.created_at)>stamp(decision.created_at)||
   (approval.consumed_at&&stamp(approval.consumed_at)<stamp(decision.created_at)))
   deny('retained historical owner decision differs');
  same(offer.checkpoint,approval.id===current.id?evidence:a.checkpoint,'retained historical offer checkpoint differs');
 }
 if(stamp(original.consumed_at)>stamp(unused.created_at)||stamp(unused.created_at)>stamp(renewal.created_at)||
  stamp(renewal.consumed_at)>stamp(current.created_at))deny('retained owner lineage chronology differs');
 same(row(unused.developer_authority).checkpoint,record,'unused retained owner checkpoint differs');
 same(row(renewal.developer_authority).checkpoint,record,'renewed retained owner checkpoint differs');
 same(evidence.retainedWip,record,'consumed nested owner WIP differs');
 const currentOffer=row(byOffer.get(current.developer_proposal_id)),proposalEvidence=rows(row(currentOffer.proposal).evidence);
 const entry=row(proposalEvidence[0]);
 if(marker.version!=='authenticated-retained-wip-capacity-v1'||marker.packageId!==input.packageId||
  marker.proposalId!==currentOffer.id||evidence.kind!=='authenticated-retained-wip-capacity'||evidence.version!==1||
  marker.capacitySourceStateHash!==evidence.capacitySourceStateHash||!/^[a-f0-9]{64}$/.test(text(evidence.capacitySourceStateHash))||
  proposalEvidence.length!==1||entry.source!==evidence.kind||entry.packageId!==input.packageId||
  entry.sourceStateHash!==evidence.capacitySourceStateHash||
  failure.kind!=='authenticated-clean-baseline'||failure.version!==1||failure.approvalId!==renewal.id||
  failure.taskId!==current.task_id||failure.projectId!==current.project_id||failure.accountId!==current.account_id||
  failure.scopeHash!==binding.scopeHash||failure.contractHash!==binding.contractHash||
  failure.baselineSha!==record.completedCheckpointSha||String(failure.runId)===String(record.runId))
  deny('consumed nested owner amendment evidence differs');
 same(entry.checkpoint,evidence,'consumed nested proposal evidence differs');
 const grants=rows(saved.grants),grantFor=(approval:Row)=>{
  const matches=grants.filter(g=>g.developer_approval_id===approval.id);
  if(matches.length!==1)deny('unique consumed lineage grant required');
  const g=matches[0];
  if(g.account_id!==approval.account_id||g.project_id!==approval.project_id||g.mission_assignment_id!==approval.task_id||
   g.owner_actor_id!==approval.actor_id||g.repository!==approval.repository||g.model!==approval.model||
   g.protocol_digest!==approval.protocol_digest||g.trial_id!==null)deny('consumed lineage grant binding differs');
  return g;
 };
 const originalGrant=grantFor(original),renewalGrant=grantFor(renewal),currentGrant=grantFor(current);
 if(grants.some(g=>g.developer_approval_id===unused.id)||originalGrant.id!==record.grantId||
  originalGrant.execution_epoch!==record.executionEpoch||renewalGrant.id!==failure.grantId||
  renewalGrant.execution_epoch!==failure.executionEpoch||
  integer(originalGrant.execution_epoch)>=integer(renewalGrant.execution_epoch)||
  integer(renewalGrant.execution_epoch)>=integer(currentGrant.execution_epoch))
  deny('consumed lineage grant history differs');
 return {kind:'consumed-retained-owner-lineage' as const,approvalId:text(current.id),renewalApprovalId:text(renewal.id),
  unusedApprovalId:text(unused.id),originalApprovalId:text(original.id),retainedCheckpointSha:text(record.checkpointSha),
  priorFailureRunId:text(failure.runId),lineageDigest:digest({chain,offers:chain.map(a=>byOffer.get(a.developer_proposal_id)),
   decisions:chain.map(a=>byDecision.get(a.developer_proposal_id))})};
}

/** A later unchanged-source failure does not erase an earlier authorized WIP.
 * Authenticate both sources independently. No authority or dispatch mutation.
 * Only server-sourced, complete approval history is admissible. */
async function authenticateRetainedWipSource(input:RetainedNativeCapacityInput,consumedLineage?:ReturnType<typeof inspectConsumedRetainedOwnerLineage>){
 if(input.intent!=='ordinary-retained-wip-capacity-correction')deny('explicit retained capacity correction required');
 const saved=row(input.snapshot.snapshot),current=row(saved.approval),authority=row(current.developer_authority);
 const record=row(authority.checkpoint),binding=row(saved.binding),task=input.task,external=row(task.external);
 const account=row(saved.account),project=row(saved.project),grants=rows(saved.grants);
 const history=rows(input.historicalApprovals),byId=new Map(history.map(a=>[a.id,a]));
 if(byId.size!==history.length||history.length<2||history.length>100)deny('complete unique approval history required');
 const wipApproval=row(byId.get(record.approvalId)),prior=row(byId.get(current.previous_developer_approval_id));
 const runId=text(record.runId),latestRunId=String(row(external.receipt).run_id);
 if(record.version!==2||record.kind!=='native-unverified-wip'||record.verification!=='unverified'||record.phase!=='implementation'||
  record.authorityKind!=='ordinary-developer'||record.trialId!==null||record.taskId!==task.id||record.projectId!==project.id||
  record.baseSha!==binding.baseSha||record.originalBaselineSha!==binding.baselineSha||record.completedCheckpointSha!==binding.baseSha||
  record.approvedScopeHash!==binding.scopeHash||record.scopeHash!==binding.scopeHash||
  !/^[1-9][0-9]*$/.test(runId)||runId===latestRunId||
  !['checkpointSha','sourceTreeSha','releaseSha'].every(k=>typeof record[k]==='string'&&/^[a-f0-9]{40}$/.test(String(record[k])))||
  record.checkpointSha===record.completedCheckpointSha||!/^refs\/tags\/katie-wip\//.test(text(record.ref)))deny('retained immutable checkpoint identity differs');
 same(record.approvedScope,{hash:binding.scopeHash,allowedPaths:binding.allowedPaths,contractHash:binding.contractHash},'retained approved scope differs');
 same(row(record.lastCompleted).checkpointSha,record.completedCheckpointSha,'retained completed checkpoint differs');
 same(row(prior.developer_authority).checkpoint,record,'renewal changed the retained checkpoint');
 if(consumedLineage){
  if(consumedLineage.approvalId!==current.id||consumedLineage.renewalApprovalId!==prior.id||
   consumedLineage.originalApprovalId!==wipApproval.id||consumedLineage.retainedCheckpointSha!==record.checkpointSha||
   !prior.consumed_at||!wipApproval.consumed_at||!current.consumed_at||current.revoked_at)deny('consumed retained lineage differs');
 }else if(prior.consumed_at||prior.previous_developer_approval_id!==wipApproval.id||!wipApproval.consumed_at||
  !current.consumed_at||current.revoked_at||wipApproval.id===current.id)deny('retained renewal history differs');
 for(const approval of [current,prior,wipApproval]){
  if(approval.task_id!==task.id||approval.project_id!==project.id||approval.account_id!==account.id||
   approval.owner_id!==current.owner_id||approval.actor_id!==current.actor_id||approval.chat_id!==current.chat_id||
   approval.repository!==current.repository||approval.model!==current.model||approval.protocol_digest!==current.protocol_digest||
   approval.trial_id!==null||row(approval.developer_authority).version!=='ordinary-developer-v1')deny('retained approval binding differs');
  same(row(approval.developer_authority).binding,binding,'retained approval scope differs');
 }
 const oldGrants=grants.filter(g=>g.developer_approval_id===wipApproval.id);
 if(oldGrants.length!==1)deny('unique retained historical grant required');
 const oldGrant=oldGrants[0];
 if(oldGrant.id!==record.grantId||oldGrant.account_id!==account.id||oldGrant.project_id!==project.id||
  oldGrant.mission_assignment_id!==task.id||oldGrant.owner_actor_id!==current.actor_id||oldGrant.repository!==current.repository||
  oldGrant.model!==current.model||oldGrant.protocol_digest!==current.protocol_digest||
  oldGrant.trial_id!==null||oldGrant.execution_epoch!==record.executionEpoch)deny('retained historical grant differs');
 const refs=rows(await input.listWipRefs());
 if(refs.length!==1||refs[0].ref!==record.ref||!String(record.ref).startsWith('refs/tags/katie-wip/'+task.id+'/'+runId+'-'+record.runAttempt+'/')||
  row(refs[0].object).sha!==record.checkpointSha)deny('exact retained WIP ref required');
 const commit=row(await input.readCommit(text(record.checkpointSha)));
 if(commit.sha!==record.checkpointSha||row(commit.tree).sha!==record.sourceTreeSha)deny('retained WIP tree differs');
 const historicalTask={...task,external:{...external,receipt:{...row(external.receipt),run_id:Number(runId)}}};
 const earlierRunPath=`/repos/${text(current.repository)}/actions/runs/${runId}`;
 let earlierRun:Row|undefined;
 const earlier=await loadRecoveryDiagnostics({task:historicalTask,repository:text(current.repository),github:async(path:string,binary?:boolean)=>{
  const value=await input.github(path,binary);
  if(path===earlierRunPath&&!binary)earlierRun=structuredClone(row(value));
  return value;
 }});
 const earlierRecord=row(earlier.record);
 // scopeHash is projected into the approval by the existing lifecycle offer.
 const {scopeHash:projectedScope,releaseSha:projectedRelease,...immutableRecord}=record;
 if(projectedScope!==binding.scopeHash)deny('retained scope projection differs');
 // The original lifecycle adapter projects the workflow release into the
 // owner-approved record. The raw historical Git metadata may predate that
 // field. Compare every immutable source field, and bind the projected release
 // independently to the actual historical workflow.
 if(row(earlierRun).head_sha!==projectedRelease||
  (earlierRecord.releaseSha!==undefined&&earlierRecord.releaseSha!==projectedRelease))
  deny('retained run release differs');
 const rawRecord=Object.fromEntries(Object.entries(earlierRecord).filter(([key])=>key!=='releaseSha'));
 same(rawRecord,immutableRecord,'retained diagnostic checkpoint differs');
 // Match the immutable Git object metadata and first parent as the ordinary
 // lifecycle checkpoint verifier does. A matching tree alone is insufficient.
 const metadata=Object.fromEntries(Object.entries(earlierRecord).filter(([key])=>key!=='checkpointSha'&&key!=='ref'));
 if(!Array.isArray(commit.parents)||commit.parents.length!==1||row(commit.parents[0]).sha!==record.completedCheckpointSha)
  deny('retained WIP parent differs');
 let commitMetadata:unknown;
 try{commitMetadata=JSON.parse(text(commit.message));}catch{deny('retained WIP metadata unavailable');}
 same(commitMetadata,metadata,'retained WIP metadata differs');
 const earlierStart=stamp(row(earlierRun).created_at),earlierFinish=stamp(row(earlierRun).updated_at);
 if(earlierStart>earlierFinish||stamp(oldGrant.created_at)<earlierStart||stamp(oldGrant.created_at)>earlierFinish||
  stamp(wipApproval.consumed_at)<earlierStart||stamp(wipApproval.consumed_at)>earlierFinish)
  deny('retained historical grant does not belong to earlier run');
 return {record,refs,retainedDiagnosticsDigest:digest(earlier.diagnostics)};
}

export async function authenticateRetainedNativeCapacity(input:RetainedNativeCapacityInput){
 const {record,refs,retainedDiagnosticsDigest}=await authenticateRetainedWipSource(input);
 const latest=await authenticateCapacityFailure({...input,intent:'ordinary-package-capacity-correction'},false,refs)??deny('latest capacity failure unavailable');
 if(!latest||latest.checkpoint.executionEpoch<=integer(record.executionEpoch)||
  latest.checkpoint.baselineSha!==record.completedCheckpointSha)deny('latest unchanged-source capacity failure differs');
 return {kind:'authenticated-retained-wip-capacity' as const,version:1 as const,
  retainedWip:record,retainedDiagnosticsDigest,
  latestFailure:latest.checkpoint,snapshot:latest.snapshot};
}


export type RejectedRetainedInspectionInput=Omit<RetainedNativeCapacityInput,'intent'>&{
 intent:'ordinary-retained-rejected-checkpoint-inspection';packageId:string;historicalOffers:Row[];historicalDecisions:Row[];
};

/** Integrated read-only inspection of the earlier immutable WIP, consumed
 * owner lineage and later rejected implementation. This is not an approval,
 * resource amendment, restored source, grant, or dispatch capability.
 */
export async function inspectRejectedRetainedNativeCapacity(input:RejectedRetainedInspectionInput){
 if(input.intent!=='ordinary-retained-rejected-checkpoint-inspection')deny('explicit rejected checkpoint inspection required');
 const lineage=inspectConsumedRetainedOwnerLineage(input);
 const {record,refs,retainedDiagnosticsDigest}=await authenticateRetainedWipSource({...input,intent:'ordinary-retained-wip-capacity-correction'},lineage);
 const source=await authenticatePaidFailureSource({...input,intent:'ordinary-package-capacity-correction'},false,refs,record)??deny('latest rejected checkpoint unavailable');
 const rejected=source.rejected??deny('rejected checkpoint diagnostics unavailable');
 if(source.loaded||source.successorHeader||source.approvalId!==lineage.approvalId||source.executionEpoch<=integer(record.executionEpoch)||
  source.baselineSha!==record.completedCheckpointSha||source.runId===lineage.priorFailureRunId||
  rejected.runAttempt!==source.runAttempt||rejected.releaseSha!==source.releaseSha)
  deny('latest retained rejected checkpoint failure differs');
 const {snapshot,approval,grant,taskId,projectId,accountId,approvalId,grantId,executionEpoch,runId,runAttempt,releaseSha,baselineSha,scopeHash,contractHash,
  external,sourceCalls,settledTokens,calls,missionCalls,jobId,logText}=source;
 const history=parseNativeRejectedCheckpointHistory(logText,sourceCalls);
 const commit=row(await input.readCommit(baselineSha)),sourceTreeSha=text(row(commit.tree).sha);
 if(commit.sha!==baselineSha||!/^[a-f0-9]{40}$/.test(sourceTreeSha))deny('original baseline object differs');
 same(await input.listWipRefs(),refs,'retained WIP inventory changed during proof preparation');
 const immutableGrant=Object.fromEntries(Object.entries(grant).filter(([key])=>!['stopped_at','revoked_at','token_digest'].includes(key)));
 return {kind:'inspected-retained-rejected-checkpoint' as const,version:1 as const,lineage,
  retainedWip:record,retainedDiagnosticsDigest,latestFailure:{
   kind:'authenticated-rejected-checkpoint' as const,version:1 as const,taskId,projectId,accountId,approvalId,grantId,executionEpoch,runId,runAttempt,
   releaseSha,baselineSha,sourceTreeSha,scopeHash,contractHash,diagnostic:rejected,receiptHash:digest(external.receipt),
   history:{...history,runId,jobId},settledCallIds:sourceCalls.map(c=>text(c.id)).sort(),settledTokens,
   accountingDigest:digest({approval,grant:immutableGrant,calls:[...calls].sort((a,b)=>String(a.id).localeCompare(String(b.id))),missionCalls:[...missionCalls].sort((a,b)=>String(a.id).localeCompare(String(b.id)))})
  },snapshot};
}

/** Reauthenticate a retained-capacity successor before its one-shot claim.
 * The current approval is unconsumed. Its actual historical parent, not the
 * new approval, is the source of the earlier WIP and latest failed-run proof.
 * Project/account/call/issue/ref evidence is reread from the live sources.
 */
export async function authenticateRetainedCapacityDispatch(input:RetainedNativeCapacityInput,offer:Row,decision:Row,release:string){
 const snapshot=row(input.snapshot),saved=row(snapshot.snapshot),fresh=row(saved.approval);
 const authority=row(fresh.developer_authority),marker=row(authority.retainedCapacityAmendment),evidence=row(authority.retainedCapacityEvidence);
 const task=row(input.task),external=row(task.external),parent=row(input.historicalApprovals.find(a=>a.id===fresh.previous_developer_approval_id));
 const project=row(saved.project),assignment=row(saved.assignment),mission=row(saved.mission);
 if(marker.version!=='authenticated-retained-wip-capacity-v1'||evidence.kind!=='authenticated-retained-wip-capacity'||evidence.version!==1||
  fresh.consumed_at||fresh.revoked_at||parent.revoked_at||!parent.consumed_at||
  !/^[a-f0-9]{40}$/.test(release)||authority.releaseSha!==release||
  stamp(fresh.deadline)<=Date.now()||
  snapshot.approvalId!==fresh.id||snapshot.ownerId!==fresh.owner_id||snapshot.accountId!==fresh.account_id||
  task.status!=='dispatching'||external.developerApprovalId!==fresh.id||external.lifecycleProposalId!==offer.id||
  external.developerDispatchSince||external.developerReleaseSha||project.status!=='running'||project.active_mission_id!==mission.id||
  assignment.id!==task.id||assignment.mission_id!==mission.id||assignment.status!=='waiting_external'||
  mission.status!=='running'||fresh.task_id!==task.id||fresh.project_id!==project.id||
  fresh.account_id!==parent.account_id||fresh.owner_id!==parent.owner_id||
  offer.id!==marker.proposalId||offer.id!==fresh.developer_proposal_id||offer.owner_id!==fresh.owner_id||
  offer.task_id!==task.id||offer.project_id!==project.id||offer.snapshot_hash!==authority.snapshotHash||
  decision.proposal_id!==offer.id||decision.owner_id!==fresh.owner_id||
  decision.decision!=='approved'||decision.developer_approval_id!==fresh.id||
  rows(saved.grants).some(g=>g.developer_approval_id===fresh.id))
  deny('exact unclaimed retained owner successor required');
 const proposed=(offer.proposal as Row|undefined)?.proposed as Row|undefined;
 if(fresh.deadline!==parent.deadline){
  const window=input.executionWindow;
  if(!window||proposed?.windowStartsAt!=='authenticated_commit'||proposed.durationSeconds!==86400||proposed.expiresAt!==null||
   window.id!==fresh.id||window.project_id!==fresh.project_id||window.owner_id!==fresh.owner_id||window.release_sha!==release||
   stamp(window.prior_cutoff)!==stamp(parent.deadline)||stamp(window.cutoff)!==stamp(fresh.deadline)||
   stamp(window.cutoff)-stamp(window.authorized_at)!==86400000||stamp(project.deadline)!==stamp(fresh.deadline)||stamp(mission.deadline)!==stamp(fresh.deadline))
   deny('retained owner execution-window receipt differs');
 }else if(proposed?.windowStartsAt==='authenticated_commit')deny('retained owner execution window not renewed');
 same(offer.checkpoint,evidence,'owner-approved retained proof differs');
 same(authority.checkpoint,evidence.retainedWip,'approved original WIP differs');
 same(row(parent.developer_authority).checkpoint,evidence.retainedWip,'historical parent WIP differs');
 same(marker.capacitySourceStateHash,evidence.capacitySourceStateHash,'retained source state differs');
 same(digest(external.receipt),row(evidence.latestFailure).receiptHash,'latest failed receipt changed');
 // This is a read-only historical evidence view. Do not mutate the actual
 // current snapshot, prior approval, task, or any authorization.
 const historical={...snapshot,approvalId:parent.id,snapshot:{...saved,approval:parent}};
 const rejected=row(evidence.latestFailure).kind==='authenticated-rejected-checkpoint';
 const proof=rejected?await inspectRejectedRetainedNativeCapacity({...input,snapshot:historical,intent:'ordinary-retained-rejected-checkpoint-inspection',
  packageId:text(marker.packageId),historicalOffers:rows(input.historicalOffers),historicalDecisions:rows(input.historicalDecisions)}):
  await authenticateRetainedNativeCapacity({...input,snapshot:historical});
 const actual={kind:'authenticated-retained-wip-capacity' as const,version:1 as const,retainedWip:proof.retainedWip,
  retainedDiagnosticsDigest:proof.retainedDiagnosticsDigest,latestFailure:proof.latestFailure,
  capacitySourceStateHash:marker.capacitySourceStateHash,...('lineage' in proof?{lineage:proof.lineage}:{})};
 same(actual,evidence,'reauthenticated retained capacity evidence changed');
 return actual;
}
