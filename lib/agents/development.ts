import {encodeDeveloperHandoff,readDeveloperHandoff,type DeveloperDispatchPayload} from '../../scripts/benchmark/developer-dispatch-contract.mjs';
import type {LifecycleSnapshot,LifecycleOffer,LifecycleLive,DeliveryCapacity,DeliveryStoredProposal,DeliveryContinued,FirstRunBaseline,DispatchStop,GrantedRuns} from '@/lib/projects/lifecycle-owner-types';
import deliveryPolicy from '@/config/delivery-policy.json';
import {LifecycleImpediment,DISPATCH_LOST_EVENT,databaseMessage,databaseCode,impedimentOf,offerImpediment,continuationImpediment,impedimentBacksOff,latestImpediment,impedimentText,movedPosition,endsWithDeployment,DISPATCH_FAILURE_EVENT,RUN_EVIDENCE_PENDING,RELEASE_UNQUALIFIED,recordLifecycleImpediment,recordDispatchRefusal,creditPause,recordCreditPause,failureSignature,repeatedFailures,standsStill,operationFile,recordDispatchFailure,recordConditionChange,holdProject,repeatedFailureHold,type DispatchFailure,type SavedPosition} from '@/lib/projects/delivery-impediments';
import {announceLiveProposal,awaitsAnnouncement,type AnnouncementDb} from '@/lib/projects/proposal-announcement';
import {deliveryUpkeepAction,firstRunCandidate,awaitsDispatchClaim,dispatchClaimedAt,claimedDispatchApproval,creditStop,spendingStop,sizedByAnotherPolicy} from '@/lib/projects/delivery-upkeep';
import {awaitsDecision,commitOnStandingAuthorization,projectStandingAuthorization,standingAuthorization,type StandingChecks,type StandingDb,type StandingRebuild} from '@/lib/projects/standing-authorization';
import {sealNativeProductionRuntime} from '../../scripts/benchmark/native-runtime-capsule.mjs';
import {loadRecoveryDiagnostics,usableCompletedEvidence,validateRecoveryRecords,captureRecoveryEvidence,recordedRefs,unrecordedRunStart,artifactDigest,MAX_CHECKPOINT_REFS} from '../../scripts/benchmark/native-wip-recovery.mjs';
import {checkpointEvidenceStore} from '../../scripts/benchmark/native-checkpoint-evidence.mjs';
import {NATIVE_RUN_POLICY,NATIVE_STOP_KINDS,nativeStopContinuable,nativeCapacityFunctionAbsent,unsolvedProblem} from '../../scripts/benchmark/native-run-policy.mjs';
import {lifecycleProposalFromSnapshot,deliveryProposalFromSnapshot} from '../../scripts/benchmark/lifecycle-owner-proposal.mjs';
import {getDevelopmentProjectContext,acceptanceBinding,projectRpc,type Context} from '@/lib/projects/store';
import {closeSupersededExceptions} from '@/lib/projects/exception-closure';
import {digest} from '@/lib/projects/contract';
import {projectMarkerContext} from '@/lib/projects/start-capacity';
import {getAvailableProviders} from '@/lib/providers';
import {chooseProvider} from '@/lib/router/master-router';
import { Octokit } from "@octokit/rest";
import { inflateRawSync } from "node:zlib";
import { packDevelopmentRequest, unpackDevelopmentRequest } from '../../scripts/request-envelope.mjs';
import { projectMarker } from '../../scripts/project-context.mjs';
import { z } from "zod";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { agentRpc, readTask } from "./store";
import type { AgentTask } from "./policy";
import { PATCH_EVIDENCE_BYTES } from "@/lib/missions/development-package-evidence";

export const projectAcceptanceSchema = z.object({
  version: z.literal(1), projectId: z.string().uuid(), contractHash: z.string().regex(/^[a-f0-9]{64}$/),
  headSha: z.string().regex(/^[a-f0-9]{40}$/), passed: z.boolean(),
  checks: z.array(z.object({ name: z.string().trim().min(1).max(200), passed: z.boolean(), detail: z.string().trim().min(1).max(2000) }).strict()).min(1).max(20),
}).strict();
export type ProjectAcceptanceBinding = { projectId: string; contractHash: string; scenarioNames: string[]; packageScope?:{baseSha:string;paths:string[]} };
const visualReviewSchema=z.object({
 version:z.literal(1),projectId:z.string().uuid(),headSha:z.string().regex(/^[a-f0-9]{40}$/),contractHash:z.string().regex(/^[a-f0-9]{64}$/),manifestHash:z.string().regex(/^[a-f0-9]{64}$/),passed:z.boolean(),previousHeadSha:z.string().regex(/^[a-f0-9]{40}$/).optional(),
 profiles:z.array(z.object({id:z.enum(['mobile-390-light','mobile-390-dark','mobile-430-light','mobile-430-dark','desktop-light','desktop-dark']),screenshotSha256:z.string().regex(/^[a-f0-9]{64}$/),reviewImageSha256:z.string().regex(/^[a-f0-9]{64}$/),previousScreenshotSha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),passed:z.boolean(),findings:z.string().trim().min(1).max(1200),comparison:z.object({regression:z.boolean(),findings:z.string().trim().min(1).max(1200)}).strict().nullable()}).strict()).length(6)
}).strict();
// Typed stop of a blocked native run (CONTRACT: delivery plan, section 4). The
// workflow sends the object form in `stop`; the saved receipt carries the reason
// as text in `stop`, `continuable` beside it and the bounded detail in `stopDetail`.
const stopKindSchema=z.enum(NATIVE_STOP_KINDS as [string,...string[]]);
const stopSchema=z.object({kind:stopKindSchema,phase:z.string().regex(/^[a-z][a-z-]{0,39}$/),continuable:z.boolean(),detail:z.string().max(600),
  verification:z.object({head:z.string().regex(/^[a-f0-9]{40}$/).nullable(),passed:z.boolean(),
    failedStages:z.array(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)).max(12),failures:z.number().int().nonnegative(),summary:z.string().max(2400)}).strict().optional()}).strict();
const receiptSchema = z.object({
  version: z.literal(1), repository: z.string().max(200), run_id: z.number().int().positive(),
  issue_number: z.number().int().positive(), pr_url: z.string().max(500).nullable(), outcome: z.enum(["READY", "BLOCKED"]),
  checks: z.object({ build: z.string(), test: z.string(), review: z.string(), repair: z.string(), retest: z.string(), final_review: z.string() }).strict(),
  tested_head_sha:z.string().regex(/^[a-f0-9]{40}$/).nullable().optional(),
  reviewed_head_sha:z.string().regex(/^[a-f0-9]{40}$/).nullable().optional(),
  projectAcceptance: projectAcceptanceSchema.optional(),
  visualReview:visualReviewSchema.optional(),
  stop:z.union([stopKindSchema,stopSchema]).optional(),continuable:z.boolean().optional(),stopDetail:stopSchema.optional(),
}).strict();
export function parseCompletionReceipt(value: unknown, repo: string, issue: number, runId: number, conclusion: string | null, project?: ProjectAcceptanceBinding) {
  const {stop:reportedStop,continuable:reportedContinuable,stopDetail:reportedDetail,...receipt} = receiptSchema.parse(value);
  const typedStop=typeof reportedStop==='object'?reportedStop:reportedDetail;
  const stopKind=typeof reportedStop==='string'?reportedStop:typedStop?.kind;
  if(typedStop&&typedStop.kind!==stopKind||typeof reportedStop==='object'&&(reportedDetail||reportedContinuable!==undefined)||!stopKind&&reportedContinuable!==undefined)throw new Error("Receipt stop invalid");
  if (receipt.repository !== repo || receipt.issue_number !== issue || receipt.run_id !== runId) throw new Error("Receipt association invalid");
  if (receipt.pr_url && !new RegExp(`^https://github\.com/${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/pull/[1-9][0-9]*$`).test(receipt.pr_url)) throw new Error("Invalid receipt PR");
  const c = receipt.checks;
  const passed = c.build === "success" && ((c.repair === "skipped" && c.test === "true" && c.review === "pass" && ["", "skipped"].includes(c.retest) && ["", "skipped"].includes(c.final_review)) || (c.repair === "success" && c.retest === "true" && c.final_review === "pass"));
  const boundHeads=receipt.tested_head_sha===undefined&&receipt.reviewed_head_sha===undefined||typeof receipt.tested_head_sha==='string'&&receipt.tested_head_sha===receipt.reviewed_head_sha;
  const acceptance = receipt.projectAcceptance;
  const visual=receipt.visualReview;
  const visualPassed=!visual||Boolean(project)&&visual.passed&&visual.projectId===project!.projectId&&visual.contractHash===project!.contractHash&&visual.headSha===receipt.tested_head_sha&&visual.headSha===receipt.reviewed_head_sha&&new Set(visual.profiles.map(p=>p.id)).size===6&&visual.profiles.every(p=>p.passed&&(visual.previousHeadSha?visual.previousHeadSha!==visual.headSha&&p.previousScreenshotSha256&&p.comparison?.regression===false:p.comparison===null&&!p.previousScreenshotSha256));
  const browserPassed = !acceptance ? !project : Boolean(project) && acceptance.passed && acceptance.checks.every(check => check.passed)
    && acceptance.headSha === receipt.tested_head_sha && acceptance.headSha === receipt.reviewed_head_sha
    && new Set(acceptance.checks.map(check => check.name)).size === acceptance.checks.length
    && (!project || acceptance.projectId === project.projectId && acceptance.contractHash === project.contractHash
      && project.scenarioNames.length === acceptance.checks.length && project.scenarioNames.every((name, index) => name === acceptance.checks[index].name));
  const outcome = conclusion === "success" && receipt.outcome === "READY" && receipt.pr_url && passed && boundHeads && browserPassed && visualPassed ? "READY" as const : "BLOCKED" as const;
  // Only a blocked run has a stop. It may be continued without a new owner decision only when the
  // host reported it as continuable AND the reason is continuable by contract; anything else is terminal.
  const continuable=Boolean(stopKind)&&nativeStopContinuable(stopKind)&&(typedStop?typedStop.continuable:reportedContinuable)===true;
  return { ...receipt, outcome, ...(stopKind&&outcome==='BLOCKED'?{stop:stopKind,continuable,...(typedStop?{stopDetail:{...typedStop,continuable}}:{})}:{}) };
}
// Read one fixed JSON file in a bounded GitHub artifact. No filesystem extraction or shell.
export function completionJson(zip: Buffer, entryName = 'agent-result.json'): unknown {
  if (zip.length > 1_000_000) throw new Error("Artifact too large");
  for (let p = Math.max(0, zip.length - 65557); p <= zip.length - 22; p++) {
    if (zip.readUInt32LE(p) !== 0x06054b50) continue;
    let offset = zip.readUInt32LE(p + 16);
    const count = zip.readUInt16LE(p + 10);
    if (count > 10) throw new Error("Too many artifact entries");
    for (let n = 0; n < count; n++) {
      if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("Invalid artifact");
      const method = zip.readUInt16LE(offset + 10), size = zip.readUInt32LE(offset + 20), unpacked = zip.readUInt32LE(offset + 24);
      const nameLength = zip.readUInt16LE(offset + 28), extra = zip.readUInt16LE(offset + 30), comment = zip.readUInt16LE(offset + 32);
      const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString();
      const local = zip.readUInt32LE(offset + 42);
      offset += 46 + nameLength + extra + comment;
      if (name !== entryName) continue;
      if (size > 65536 || unpacked > 65536 || local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw new Error("Receipt exceeds bounds");
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      if (start + size > zip.length) throw new Error("Truncated receipt");
      const compressed = zip.subarray(start, start + size);
      const bytes = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed, { maxOutputLength: 65536 }) : null;
      if (!bytes || bytes.length !== unpacked) throw new Error("Invalid receipt compression");
      return JSON.parse(bytes.toString("utf8"));
    }
  }
  throw new Error("Completion receipt missing");
}
async function boundedGithubFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
  const response = await fetch(input, init);
  if (!response.body) return response;
  const limit = 8 * 1024 * 1024;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error("GitHub response exceeded bounds");
      chunks.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  return new Response(Buffer.concat(chunks), { status: response.status, statusText: response.statusText, headers: response.headers });
}
function github() {
  const token = process.env.GITHUB_TOKEN ?? process.env.GITHUB_PAT ?? process.env.GH_TOKEN;
  if (!token) throw new Error("Blocked integration: no existing server-side GitHub credential configured.");
  return new Octokit({ auth: token, request: { timeout: 15000, fetch: boundedGithubFetch } });
}

// The database answers that a function does not exist with its own code. This server's database client hands a
// refusal over as the REST layer's response body, so the code is read from that body as well.
const databaseFunctionAbsent=(error:{message?:string}|null|undefined)=>nativeCapacityFunctionAbsent(error)||nativeCapacityFunctionAbsent({code:databaseCode(error)});

// The granted runs of a task, and which of them left no usable record. Null for a database from before that knowledge:
// every rule then stays as it was. An answer that cannot be read is an error, never "no such run".
async function grantedRuns(taskId:string):Promise<GrantedRuns|null>{
 const read=await getSupabaseAdminClient().rpc<GrantedRuns|null>('developer_run_position',{p_task:taskId});
 if(read.error&&databaseFunctionAbsent(read.error))return null;
 if(read.error)throw Error('Granted runs of the task unavailable');
 return read.data;
}

// A task without a usable run has no checkpoint of its own: its first plan starts from the commit its first run starts
// from. The database attests that commit and that no granted run of the task left a usable record; the repository proves
// the commit exists and that no other run of the task left a durable checkpoint. Null when the database attests no
// first run.
async function firstRunEvidence(task:AgentTask,context:NonNullable<Awaited<ReturnType<typeof getDevelopmentProjectContext>>>,project:Record<string,unknown>,snapshot:LifecycleSnapshot,client:ReturnType<typeof github>,runs:GrantedRuns|null){
 const attested=await getSupabaseAdminClient().rpc<FirstRunBaseline|null>('developer_first_run_baseline',{p_task:task.id});
 // A database from before the first-run baseline: every task keeps exactly the rules it had.
 if(attested.error&&databaseFunctionAbsent(attested.error))return null;
 if(attested.error)throw Error('First-run baseline unavailable');
 const baseline=attested.data;
 if(!baseline)return null;
 // Only a task the database attests has no usable run is checked here; every other task keeps its existing checks.
 if(project.approved_hash!==context.scopeHash||project.approval_hash!==project.approved_hash)throw Error('Approved project scope is unavailable or changed');
 if(baseline.kind!=='first-run-baseline'||baseline.taskId!==task.id||baseline.projectId!==context.projectId||baseline.scopeHash!==context.scopeHash||
  baseline.checkpointSha!==context.baseSha||!/^[a-f0-9]{40}$/.test(baseline.checkpointSha)||baseline.runId!=='')throw Error('First-run baseline differs from the approved binding');
 const [owner,repo]=String(task.repository_full_name).split('/');
 const refs=await client.git.listMatchingRefs({owner,repo,ref:'tags/katie-wip/'+task.id+'/'});
 if(recordedRefs(refs.data,task.id,runs).length)throw Error('A durable checkpoint exists for a task the database attests never ran');
 const commit=await client.git.getCommit({owner,repo,commit_sha:baseline.checkpointSha});
 if(commit.data.sha!==baseline.checkpointSha)throw Error('First-run start commit unavailable');
 const record={taskId:task.id,projectId:context.projectId,originalBaselineSha:context.baselineSha,baseSha:context.baseSha,
  approvedScopeHash:context.scopeHash,approvedScope:{contractHash:context.contractHash,allowedPaths:context.allowedPaths},
  checkpointSha:baseline.checkpointSha,runId:''};
 return {task,context,snapshot,record,diagnostics:{capacityObservations:[] as unknown[]},checkpoint:baseline};
}

// Whether the approval a dispatching task awaits its dispatch claim for is the newest one and can no longer be
// claimed: unconsumed, unrevoked, never claimed and past its window. Nothing runs or can start for such a task.
function awaitsLapsedClaim(external:Record<string,unknown>,snapshot:LifecycleSnapshot){
 const stable=snapshot.stable as {approval?:{id?:unknown;consumed?:unknown;revoked?:unknown;deadline?:unknown};checkpoint?:{dispatchClaimed?:unknown}}|null|undefined;
 const approval=stable?.approval;
 return awaitsDispatchClaim(external)&&external.developerApprovalId===approval?.id&&approval?.consumed===false&&approval.revoked===false&&
  stable?.checkpoint?.dispatchClaimed===false&&typeof approval.deadline==='number'&&approval.deadline<=Date.now();
}

// Nonbillable: authenticate Task 1 evidence before proposing/approving authority.
// No provider request, dispatcher or mutation of historical recovery records.
export async function authenticatedLifecycleCheckpoint(taskId:string,approvedContinuation?:string){
 const task=await readTask(taskId),context=await getDevelopmentProjectContext(taskId);
 if(!context||!task.repository_full_name||!['blocked','dispatching'].includes(task.status))throw Error('A blocked original development task is required');
 const db=getSupabaseAdminClient(),client=github();
 const one=async(table:string,id:string)=>{const r=await db.from(table).select('*').eq('id',id).maybeSingle<Record<string,unknown>>();if(r.error||!r.data)throw Error('Required lifecycle evidence unavailable');return r.data;};
 const project=await one('work_projects',context.projectId);
 const snap=await db.rpc<LifecycleSnapshot>('benchmark_lifecycle_snapshot',{p_task:taskId});
 if(snap.error||!snap.data)throw Error('Authoritative lifecycle snapshot unavailable');
 if(approvedContinuation&&(snap.data.authorityKind!=='ordinary-developer'||snap.data.approvalId!==approvedContinuation))throw Error('Continuation approval changed');
 const runs=snap.data.authorityKind==='ordinary-developer'?await grantedRuns(taskId):null;
 if(snap.data.authorityKind==='ordinary-developer'){
  const first=await firstRunEvidence(task,context,project,snap.data,client,runs);
  if(first)return first;
 }
 const unusedRenewal=!approvedContinuation&&task.status==='dispatching'?snap.data.expiredUnusedRenewal:null;
 // A dispatching task whose awaited dispatch claim can no longer be made is at rest like a blocked one: its latest
 // checkpoint is authenticated the same way, and the database decides the position of whatever is proposed from it.
 const lapsedClaim=!approvedContinuation&&task.status==='dispatching'&&awaitsLapsedClaim(task.external,snap.data);
 if(task.status==='dispatching'&&!approvedContinuation&&!unusedRenewal&&!lapsedClaim)throw Error('A blocked original development task or exact expired unused renewal is required');
 let releaseSha='';
 const reader=async(path:string,binary=false)=>{
  if(!path.startsWith('/repos/'+task.repository_full_name+'/actions/'))throw Error('Recovery endpoint rejected');
  const result=await client.request('GET '+path);
  if(/\/actions\/runs\/\d+$/.test(path))releaseSha=String(result.data.head_sha??'');
  return binary?Buffer.from(result.data as ArrayBuffer):result.data;
 };
 // When the latest granted run left no usable record, the task stands at the checkpoint that run started from. The
 // record of the run that saved this checkpoint is then authenticated in its place, by the same rules.
 const unrecorded=unrecordedRunStart(task,runs),source=unrecorded?.task??task;
 // The artifact is used while it exists and kept durably; once it expired the stored copy is verified instead.
 const {record,diagnostics,completedEvidence}=await loadRecoveryDiagnostics({task:source,repository:task.repository_full_name,github:reader,evidence:checkpointEvidenceStore(db,{write:true})})
  .then(loaded=>({...loaded,completedEvidence:loaded.record&&usableCompletedEvidence(loaded.record,loaded.diagnostics)})).catch(error=>{
   // What the latest granted run left cannot be used. Until the database has recorded that, the run may only be late.
   if(!unrecorded&&runs?.latest?.runId&&runs.latest.recorded===false&&/^NATIVE_WIP_RECOVERY_DENIED: /.test(error instanceof Error?error.message:''))
    throw new LifecycleImpediment(RUN_EVIDENCE_PENDING,{runId:runs.latest.runId});
   throw error;
  });
 if(!record)throw Error('Authenticated checkpoint required');
 await validateRecoveryRecords({record,completedEvidence,task,context,project,
  accountId:snap.data.accountId,
  readOne:async(table:string,column:string,value:string)=>{const r=await db.from(table).select('*').eq(column,value).maybeSingle<Record<string,unknown>>();if(r.error||!r.data)throw Error('Recovery provenance unavailable');return r.data;}});
 const [owner,repo]=task.repository_full_name.split('/');
 const listed=await client.git.listMatchingRefs({owner,repo,ref:'tags/katie-wip/'+taskId+'/'});
 // Tags without a record prove nothing and are left out: those of a run without a record, and one that a failed save of
 // the recorded run left behind. Every other tag counts.
 const refs=recordedRefs(listed.data,taskId,runs,{record,diagnostics});
 if(!refs.length||listed.data.length>=MAX_CHECKPOINT_REFS)throw Error('Recovery checkpoint inventory unavailable');
 const ordered=refs.map(r=>{const suffix=r.ref.slice(('refs/tags/katie-wip/'+taskId+'/').length),m=suffix.match(/^(\d+)-(\d+)\/(\d+)$/);if(!m)throw Error('Invalid checkpoint reference');return {ref:r.ref,sha:r.object.sha,parts:m.slice(1).map(BigInt)};})
  .sort((a,b)=>{for(let i=0;i<3;i++)if(a.parts[i]!==b.parts[i])return a.parts[i]>b.parts[i]?-1:1;return 0;});
 if(ordered[0].sha!==record.checkpointSha||ordered[0].ref!==record.ref)throw Error('Latest durable checkpoint changed');
 const commit=await client.git.getCommit({owner,repo,commit_sha:record.checkpointSha});
 const metadata=Object.fromEntries(Object.entries(record).filter(([key])=>key!=='checkpointSha'&&key!=='ref'));
 if(commit.data.tree.sha!==record.sourceTreeSha||commit.data.parents[0]?.sha!==record.completedCheckpointSha||
  digest(JSON.parse(commit.data.message))!==digest(metadata))throw Error('Checkpoint metadata differs');
 const checkpoint={...record,scopeHash:record.approvedScopeHash,runId:String(record.runId),releaseSha};
 // The approval of the run without a record holds the checkpoint that run started from. It is exactly this one.
 if(unrecorded&&digest(checkpoint)!==digest(unrecorded.start))throw Error('The checkpoint before the run without a record differs from its authenticated evidence');
 if(unusedRenewal){
  const authority=snap.data.snapshot.approval as {developer_authority?:{checkpoint?:unknown}};
  if(digest(checkpoint)!==digest(authority.developer_authority?.checkpoint))throw Error('Expired unused approval checkpoint differs from authenticated retained evidence');
 }
 return {task,context,snapshot:snap.data,record,diagnostics,checkpoint};
}

// Durable checkpoint evidence. A blocked native run proves its unfinished work with
// diagnostics uploaded as a workflow artifact, and artifacts expire. The service
// authenticates the run exactly like recovery does and keeps the diagnostics text,
// so that later decisions never depend on the artifact's retention. Read-only on
// GitHub; nothing here grants authority or changes a task.
export async function storeCheckpointEvidence(task:AgentTask,now=Date.now()){
 if(!task.repository_full_name)return {status:'skipped' as const,reason:'repository'};
 const repositoryName=task.repository_full_name,client=github();
 const reader=async(path:string,binary=false)=>{
  if(!path.startsWith('/repos/'+repositoryName+'/actions/'))throw Error('Recovery endpoint rejected');
  const result=await client.request('GET '+path);
  return binary?Buffer.from(result.data as ArrayBuffer):result.data;
 };
 return captureRecoveryEvidence({task,repository:repositoryName,github:reader,evidence:checkpointEvidenceStore(getSupabaseAdminClient(),{write:true}),now});
}
// Periodic upkeep: blocked native tasks whose receipt names a run without stored evidence.
// Bounded per pass and rotated, so one unreadable run never starves the others.
export async function storePendingCheckpointEvidence(now=Date.now()){
 const settings=NATIVE_RUN_POLICY.checkpointEvidence;
 const pending=await checkpointEvidenceStore(getSupabaseAdminClient(),{write:true}).pending(settings.pendingLimit);
 let stored=0;
 for(let index=0;index<Math.min(settings.upkeepBatch,pending.length);index++){
  const item=pending[(Math.floor(now/60000)+index)%pending.length];
  try{if((await storeCheckpointEvidence(await readTask(item.taskId),now)).status==='stored')stored++;}
  catch{/* transient: the next pass asks again */}
 }
 return stored;
}
// A run that never received an execution grant consumed nothing and produced no checkpoint, whatever its receipt
// says: a failed installation, a failed read or a cancelled job reports no reason at all. The task then keeps the
// receipt of the earlier run that holds its checkpoint; replacing it would detach the task from the only evidence
// a continuation can be authenticated by.
function holdsEarlierCheckpoint(task:AgentTask,runId:number){
 const prior=task.external.receipt as {outcome?:string;run_id?:number}|undefined;
 return prior?.outcome==='BLOCKED'&&Number.isSafeInteger(prior.run_id)&&prior.run_id!==runId;
}
// The stop of a dispatch whose run ended without a grant, in the shape the database reads for the approval it names:
// the reason the run reported, or an interruption when it reported none.
function ungrantedDispatchStop(task:AgentTask,receipt:{stop?:string;continuable?:boolean;stopDetail?:{detail:string}},approvalId:string,runId:number):DispatchStop{
 return {kind:receipt.stop??'infrastructure',continuable:receipt.stop?receipt.continuable===true:true,phase:'dispatch',approvalId,
  claimedAt:String(task.external.developerDispatchSince),releaseSha:typeof task.external.developerReleaseSha==='string'?task.external.developerReleaseSha:null,
  detail:'Workflow run '+runId+' ended without an execution grant'+(receipt.stopDetail?.detail?': '+receipt.stopDetail.detail:'.')};
}

// The workflow run that took the execution grant of the dispatch a task's saved state names, or null while no run did.
// Two runs can belong to one dispatch, so an unread answer ends the look: the receipt of the other run is never taken.
async function grantedDispatchRun(task:AgentTask){
 const claimed=claimedDispatchApproval(task.external);
 if(claimed===null||task.external.verificationSince)return null;
 const latest=(await grantedRuns(task.id))?.latest;
 return latest?.approvalId===claimed&&latest.runId!==null?Number(latest.runId):null;
}
// Whether a completed run has been over long enough for everything it left to be listed.
const runSettled=(run:{updated_at:string})=>Date.now()-Date.parse(run.updated_at)>=NATIVE_RUN_POLICY.checkpointEvidence.unavailableAfterSeconds*1000;
// The receipt of a granted run that is over and left none that can be read. It says only what the server observed: the
// run ended. It names no check, no commit and no pull request, and its phase marks it as the server's observation.
const unreportedRun=(repository:string,issue:number,run:{id:number;conclusion:string|null})=>({version:1,repository,run_id:run.id,issue_number:issue,pr_url:null,outcome:'BLOCKED',
 checks:{build:'',test:'',review:'',repair:'',retest:'',final_review:''},stop:{kind:'infrastructure',phase:'server-observed',continuable:true,
  detail:'The workflow run ended ('+(run.conclusion??'no conclusion')+') and left no completion receipt that can be read. The server observed this end; the run did not report it.'}});
// A granted run that ended while nobody waited for it leaves its dispatch open. Its receipt is read now, or the end the
// server observes is recorded (reconcileDevelopment). Only the row that was read is written.
async function recoverEndedRun(task:AgentTask){
 const seen=(task as AgentTask&{updated_at?:unknown}).updated_at,runId=['dispatching','submitted'].includes(task.status)?await grantedDispatchRun(task):null;
 if(runId===null||typeof seen!=='string')return false;
 const {owner,repo}=await repository(task),run=(await github().actions.getWorkflowRun({owner,repo,run_id:runId})).data;
 if(run.status!=='completed'||!runSettled(run))return false;
 const context=await getDevelopmentProjectContext(task.id);
 return context!==null&&!['dispatching','submitted'].includes((await reconcileDevelopment(task,acceptanceBinding(context),undefined,seen)).status);
}

// ---- General delivery authorization: one owner decision covers the whole remaining delivery. ----
// The server builds the plan and attests evidence; every limit, amendment, window and continuation is
// derived and enforced by the database. Nothing below can start work or spend without that authority.
const SHA=/^[a-f0-9]{40}$/;
const RUN_CLOCK_MARGIN_MS=60_000;
type DispatchRefuse=(reason:string,detail?:unknown)=>Promise<unknown>;
type DeliveryApproval={id:string;task_id:string;project_id:string;previous_developer_approval_id:string|null;developer_authority:{releaseSha?:string;deliveryAuthorization?:{kind?:string}}};

// Size of the change already made against the approved baseline, as GitHub reports it (counts only).
async function deliveryChangeSize(repositoryFullName:string,baseSha:string,headSha:string){
 if(!SHA.test(baseSha)||!SHA.test(headSha))throw new LifecycleImpediment('change_size_unavailable',{cause:'commit_identity'});
 if(baseSha===headSha)return {changedFiles:0,changedLines:0};
 const [owner,repo]=repositoryFullName.split('/');
 const compared=await github().repos.compareCommitsWithBasehead({owner,repo,basehead:baseSha+'...'+headSha,per_page:1});
 const files=compared.data.files??[];
 return {changedFiles:files.length,changedLines:files.reduce((total,file)=>total+file.additions+file.deletions,0)};
}

// The newer release must be the bound one or a strict descendant of it, by GitHub's own ancestry.
async function releaseDescendsFrom(repositoryFullName:string,previous:string,next:string){
 if(!SHA.test(previous)||!SHA.test(next))return false;
 if(previous===next)return true;
 const [owner,repo]=repositoryFullName.split('/');
 const compared=await github().repos.compareCommitsWithBasehead({owner,repo,basehead:previous+'...'+next,per_page:1});
 return compared.data.status==='ahead'&&compared.data.behind_by===0&&compared.data.merge_base_commit?.sha===previous;
}

// System continuation under the unchanged owner decision: the next run, or rebinding to a newer release.
// The database decides and records both release commits; the server attests the checkpoint and the ancestry.
async function continueDelivery(input:{taskId:string;repositoryFullName:string;leafApprovalId:string|null;boundReleaseSha:string|null;release?:string|null}):Promise<DeliveryContinued>{
 const release=input.release??await qualifiedOrdinaryDevelopmentRelease();
 if(!release)throw new LifecycleImpediment(RELEASE_UNQUALIFIED);
 if(!input.boundReleaseSha||!SHA.test(input.boundReleaseSha))throw new LifecycleImpediment('release_binding_unknown');
 if(input.boundReleaseSha!==release){
  const descends=await releaseDescendsFrom(input.repositoryFullName,input.boundReleaseSha,release).catch(error=>{throw impedimentOf(error,'release_ancestry_unavailable');});
  if(!descends)throw new LifecycleImpediment('release_not_descendant',{previousReleaseSha:input.boundReleaseSha,releaseSha:release});
 }
 const evidence=await authenticatedLifecycleCheckpoint(input.taskId,input.leafApprovalId??undefined).catch(error=>{throw impedimentOf(error,'checkpoint_authentication_failed');});
 const continued=await getSupabaseAdminClient().rpc<DeliveryContinued>('developer_lifecycle_continue',{p_task:input.taskId,p_release:release,p_checkpoint:evidence.checkpoint});
 if(continued.error||!continued.data)throw continuationImpediment(databaseMessage(continued.error));
 return continued.data;
}

// The largest page of workflow runs the repository serves, and how many of them one filtered listing reaches.
const RUN_LISTING_PAGE=100,RUN_LISTING_PAGES=10;
// How many of a project's newest dispatch claims are read for a failure that repeats.
const DISPATCH_CLAIMS_READ=20;
// The position an approval starts its run from, read from its recorded checkpoint without the rest of that record.
const APPROVAL_POSITION=Object.entries({kind:'kind',version:'version',checkpointSha:'checkpointSha',completedSha:'completedCheckpointSha',treeSha:'sourceTreeSha',phase:'phase'})
 .map(([name,field])=>name+':developer_authority->checkpoint->>'+field).join(',')+',nextAction:developer_authority->checkpoint->lastCompleted->adaptiveRepair->>nextAction';
// The position a stopped task goes on from, authenticated now and read like the next approval will record it.
async function stoppedPosition(taskId:string):Promise<SavedPosition>{
 const at=(await authenticatedLifecycleCheckpoint(taskId)).checkpoint as Record<string,unknown>,text=(value:unknown)=>value===undefined||value===null?null:String(value);
 return {kind:text(at.kind),version:text(at.version),checkpointSha:text(at.checkpointSha),completedSha:text(at.completedCheckpointSha),treeSha:text(at.sourceTreeSha),phase:text(at.phase),
  nextAction:text((at.lastCompleted as {adaptiveRepair?:{nextAction?:unknown}}|null|undefined)?.adaptiveRepair?.nextAction)};
}

// How the claimed dispatch of a blocked task ended: the stop recorded for that approval, or the receipt of its run.
function endedStop(external:Record<string,unknown>,approvalId:string):{kind:string;phase:string;cause:string}{
 const lost=external.dispatchStop as DispatchStop|undefined;
 if(lost?.approvalId===approvalId)return {kind:lost.kind,phase:'dispatch',cause:lost.detail};
 const receipt=external.receipt as {stop?:string;stopDetail?:{phase?:string;detail?:string}}|undefined;
 return {kind:receipt?.stop??'unknown',phase:receipt?.stopDetail?.phase??'implementation',cause:receipt?.stopDetail?.detail??receipt?.stop??'The run ended without a reason.'};
}

// The files of the failed operation that differ between the release it failed on and the running one. Two commits never
// change, so each answer is kept. A listing that is not complete is no answer.
const operationChanges=new Map<string,string[]>();
export async function changedOperationFiles(failure:Pick<DispatchFailure,'kind'|'phase'|'cause'|'signature'|'releaseSha'>,release:string|null):Promise<string[]>{
 const from=failure.releaseSha;
 if(!from||!release||!SHA.test(from)||!SHA.test(release)||from===release)return [];
 const key=[from,release,failure.signature].join(' '),known=operationChanges.get(key);
 if(known)return known;
 const owner='mfackrell',repo='katie';
 const files=async(commit:string)=>{
  const listed=(await github().git.getTree({owner,repo,tree_sha:commit,recursive:'1'})).data;
  if(listed.truncated)throw Error('The files of a release could not be listed completely');
  return new Map(listed.tree.filter(entry=>entry.type==='blob'&&entry.path&&operationFile(failure,entry.path)).map(entry=>[entry.path!,entry.sha]));
 };
 const [before,after]=await Promise.all([files(from),files(release)]);
 const changed=[...new Set([...before.keys(),...after.keys()])].filter(path=>before.get(path)!==after.get(path)).sort();
 operationChanges.set(key,changed);
 return changed;
}

/**
 * Whether a blocked task must not be followed by another run, because its latest failure happened before and nothing
 * that could end it has changed. A failure is recorded once per dispatch. The first one is followed at once: it may be
 * transient. From the second identical one on, each change of the failed operation and each "continue" of the owner is
 * good for exactly one further run; otherwise the project stands still and says why. The rows belong to the project, so
 * a new dispatch, plan, task or process never starts the count again. An unread history throws: nothing is dispatched.
 */
async function standsOnFailure(task:{id:string;external:unknown},approval:{id:string;project_id:string;consumed_at:string|null}&SavedPosition,release:string|null):Promise<boolean>{
 const db=getSupabaseAdminClient(),projectId=approval.project_id,external=task.external as Record<string,unknown>;
 const history=<T>(event:string)=>db.from('project_events').select('data,created_at').eq('project_id',projectId).eq('event',event)
  .order('created_at',{ascending:false}).limit(DISPATCH_CLAIMS_READ).returns<{data:T;created_at:string}>();
 const [claims,recorded,words]=await Promise.all([history<{approvalId?:string;taskId?:string;releaseSha?:string}>('developer_native_dispatch_claimed'),history<DispatchFailure>(DISPATCH_FAILURE_EVENT),history<unknown>('resume')]);
 if(claims.error||recorded.error||words.error)throw Error('The dispatch history could not be read');
 const failures=new Map((recorded.data??[]).map(row=>[row.data.approvalId,row])),first=(claims.data??[]).findIndex(claim=>claim.data.approvalId===approval.id);
 let latest=failures.get(approval.id);
 if(!latest){
  const stop=endedStop(external,approval.id);
  // A dispatch without a grant saved nothing. A run whose saved position cannot be read shows no progress.
  const moved=approval.consumed_at!==null&&movedPosition(approval,await stoppedPosition(task.id).catch(()=>stoppedPosition(task.id)).catch(()=>null));
  const failure:DispatchFailure={taskId:task.id,approvalId:approval.id,...stop,signature:failureSignature(stop.kind,stop.phase,stop.cause),moved,
   releaseSha:claims.data?.[first]?.data.releaseSha??(typeof external.developerReleaseSha==='string'?external.developerReleaseSha:null),runUrl:typeof external.runUrl==='string'?external.runUrl:null};
  await recordDispatchFailure(projectId,failure);
  latest={data:failure,created_at:new Date().toISOString()};
 }
 const failure=latest.data,before=(claims.data??[]).slice(first+1).filter(claim=>claim.data.approvalId!==approval.id);
 // A dispatch without a recorded failure ends the row only when its task succeeded; otherwise nothing is known of it.
 const unknown=[...new Set(before.filter(claim=>!failures.has(String(claim.data.approvalId))).map(claim=>String(claim.data.taskId)))];
 const known=unknown.length?await db.from('agent_tasks').select('id,status').in('id',unknown).returns<{id:string;status:string}[]>():{data:[] as {id:string;status:string}[],error:null};
 if(known.error)throw Error('The earlier tasks could not be read');
 const succeeded=new Set(((known.data??[]) as {id:string;status:string}[]).filter(earlier=>['ready','merged','completed'].includes(earlier.status)).map(earlier=>earlier.id));
 const row=[failure,...before.flatMap(claim=>{const recorded=failures.get(String(claim.data.approvalId));return recorded?[recorded.data]:succeeded.has(String(claim.data.taskId))?[null]:[];})];
 const count=repeatedFailures(row);
 // A problem that two repairs did not solve has used its attempts within the run already.
 if(!unsolvedProblem(failure.cause)&&!standsStill(count))return false;
 if((words.data??[]).some(word=>Date.parse(word.created_at)>Date.parse(latest!.created_at))){await recordConditionChange(projectId,failure,{by:'owner'});return false;}
 // While the releases cannot be compared nothing is known to have changed.
 const files=await changedOperationFiles(failure,release).catch(error=>{console.warn('[Delivery upkeep] Releases could not be compared',error instanceof Error?error.message:'Unknown failure');return [];});
 if(files.length){await recordConditionChange(projectId,failure,{by:'release',fromRelease:failure.releaseSha,toRelease:release,files:files.slice(0,40)});return false;}
 const saved=[...row].reverse().find(entry=>entry?.moved);
 await holdProject({projectId,taskId:task.id,...repeatedFailureHold(failure,count,approval.completedSha?'code saved as commit '+approval.completedSha.slice(0,12)+(saved?.runUrl?' ('+saved.runUrl+')':'')+'.':'no code was written yet; the approved plan is saved.')});
 return true;
}

// Whether a task whose latest run the provider refused for want of credit still waits. The account is looked at with one
// tiny request of a workflow of its own, because only GitHub Actions holds the key of the coding runs. Without an answer
// it waits; the next look follows the recorded time.
const CREDIT_WORKFLOW='provider-credit-check.yml';
async function creditStillMissing(task:{id:string;repository_full_name:string|null},projectId:string,approvalId:string,providerCode:string):Promise<boolean>{
 const pause={taskId:task.id,projectId,approvalId,providerCode},held=await creditPause(projectId,approvalId);
 if(!held){await recordCreditPause(pause,null);return true;}
 const [owner,repo]=String(task.repository_full_name).split('/'),client=github();
 const {data}=await client.actions.listWorkflowRuns({owner:owner,repo:repo,workflow_id:CREDIT_WORKFLOW,event:'workflow_dispatch',branch:'main',status:'success',per_page:1});
 const run=data.workflow_runs[0];
 if(run&&Date.parse(run.created_at)>=Date.parse(held.since)){
  const jobs=await client.actions.listJobsForWorkflowRun({owner,repo,run_id:run.id,per_page:10});
  if(jobs.data.jobs.some(job=>job.name==='credit-available'&&job.conclusion==='success'))return false;
 }
 if(Date.now()<Date.parse(held.nextAttemptAt))return true;
 await recordCreditPause(pause,held);
 await client.actions.createWorkflowDispatch({owner:owner,repo:repo,workflow_id:CREDIT_WORKFLOW,ref:'main',inputs:{}});
 return true;
}

// Whether nothing was granted for an approval: it is unconsumed and no execution grant names it. Null when that
// cannot be read: a failed read is no answer, and no answer is never "nothing was granted".
async function approvalUngranted(approvalId:string):Promise<boolean|null>{
 const db=getSupabaseAdminClient();
 const approval=await db.from('benchmark_native_spending_approvals').select('id,consumed_at').eq('id',approvalId).maybeSingle<{id:string;consumed_at:string|null}>();
 if(approval.error||!approval.data)return null;
 if(approval.data.consumed_at!==null)return false;
 const grants=await db.from('benchmark_execution_grants').select('id').eq('developer_approval_id',approvalId).limit(1);
 return grants.error||!Array.isArray(grants.data)?null:grants.data.length===0;
}
async function dispatchUngranted(approvalId:string){return await approvalUngranted(approvalId)===true;}

// Whether a decided plan of the task still waits for its one dispatch claim, or whether that cannot be read.
async function planAwaitsClaim(task:AgentTask):Promise<boolean>{
 if(!awaitsDispatchClaim(task.external))return false;
 const approval=await getSupabaseAdminClient().from('benchmark_native_spending_approvals').select('deadline,consumed_at,revoked_at')
  .eq('id',String(task.external.developerApprovalId)).eq('task_id',task.id).maybeSingle<{deadline:string;consumed_at:string|null;revoked_at:string|null}>();
 return Boolean(approval.error)||Boolean(approval.data&&approval.data.consumed_at===null&&approval.data.revoked_at===null&&Date.parse(approval.data.deadline)>Date.now());
}

// Whether a coding task already goes on: its dispatch is on its way, or its newest approval can still be claimed. A step
// that failed because another pass or the mission worker was faster is no impediment: nothing is owed to that task.
async function goesOn(taskId:string):Promise<boolean>{
 const task=await readTask(taskId).catch(()=>null);
 return task!==null&&task.status!=='blocked'&&(task.status!=='dispatching'||claimedDispatchApproval(task.external)!==null||await planAwaitsClaim(task));
}

// Why the first plan of a task that never ran could not be made, as the upkeep recorded it since the task's first
// approval; null when nothing is recorded or a plan is decided. In a covered project the task stops with that reason
// like after a coding run. The upkeep goes on trying, and project_delivery_step_owed, which reads only stopped tasks,
// says when the manager decides instead.
async function firstPlanImpediment(task:AgentTask,projectId:string):Promise<{text:string|null;covered:boolean}|null>{
 if(!firstRunCandidate(task.external)||awaitsDispatchClaim(task.external))return null;
 const db=getSupabaseAdminClient();
 try{
  const newest=await db.from('benchmark_native_spending_approvals').select('owner_id,created_at,previous_developer_approval_id').eq('task_id',task.id).is('trial_id',null)
   .order('created_at',{ascending:false}).limit(1).maybeSingle<{owner_id:string;created_at:string;previous_developer_approval_id:string|null}>();
  if(newest.error)throw Error('The newest approval of the task is unavailable');
  if(!newest.data||newest.data.previous_developer_approval_id!==null)return null;
  const latest=await latestImpediment(projectId,task.id);
  if(!latest||!(Date.parse(latest.created_at)>Date.parse(newest.data.created_at)))return null;
  return {text:impedimentText(latest.data.reason,latest.data.detail??null),covered:await standingAuthorization(db as unknown as StandingDb,newest.data.owner_id,projectId)!==null};
 // Not known in this look: the task and its text stay as they are.
 }catch{return {text:task.details??null,covered:false};}
}

// The number and state of every development workflow run created between two instants (milliseconds), of every event.
// Null when the listing is incomplete: more runs than the repository serves for one listing, or pages that do not
// add up to the total it reports.
async function developmentRunsCreatedBetween(binding:{owner:string;repo:string},from:number,to:number){
 const created=new Date(Math.floor(from/1000)*1000).toISOString()+'..'+new Date(Math.ceil(to/1000)*1000).toISOString();
 const runs=new Map<number,string|null>();
 let total:number|null=null;
 for(let page=1;page<=RUN_LISTING_PAGES;page++){
  const listed=await github().actions.listWorkflowRuns({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',created,per_page:RUN_LISTING_PAGE,page});
  const count=listed.data.total_count,rows=listed.data.workflow_runs;
  if(!Number.isSafeInteger(count)||count<0||!Array.isArray(rows)||(total!==null&&count!==total))return null;
  total=count;
  for(const run of rows)runs.set(run.id,run.status);
  if(runs.size>=total||rows.length<RUN_LISTING_PAGE)break;
 }
 return total!==null&&runs.size===total&&total<RUN_LISTING_PAGE*RUN_LISTING_PAGES?[...runs]:null;
}

// Whether every one of these runs holds the execution grant of another open coding task. A run takes one grant only, so
// none of them can be the silent dispatch of this task: the coding runs of several projects are open at the same time.
async function heldByOtherTasks(task:AgentTask,runs:number[]){
 if(!runs.length)return true;
 const open=await getSupabaseAdminClient().from('agent_tasks').select('id').eq('kind','development').in('status',['dispatching','submitted']).limit(200).returns<{id:string}>();
 if(open.error||!Array.isArray(open.data))return false;
 const held=new Set<number>();
 for(const other of open.data)if(other.id!==task.id){const run=(await grantedRuns(other.id))?.latest?.runId;if(run)held.add(Number(run));}
 return runs.every(run=>held.has(run));
}

// A claimed dispatch that started no work and can no longer start any is recorded as a typed, continuable stop.
// Work only happens under an execution grant, and a run receives the grant only through the signed handoff of its
// dispatch, which expires handoffValiditySeconds after the claim. The dispatch is therefore lost when its approval
// is unconsumed and has no execution grant, the handoff window is over, and every workflow run created in that
// window is completed or works for another task: any other run that is still queued or in progress may be this dispatch;
// a completed run that never received the grant did no work; and after the signed handoff expired no run can receive it. Runs of every event
// count, and a listing that cannot be read completely decides nothing. The stop names the approval, so the database
// reads it as the stop of exactly that dispatch and decides whether the plan allows another run. The run receipt is
// never written here: a task with or without one is recovered the same way.
async function recoverLostDispatch(approval:DeliveryApproval,task:AgentTask){
 const seen=(task as AgentTask&{updated_at?:unknown}).updated_at,claimedAt=task.external.developerDispatchSince;
 if(!['dispatching','submitted'].includes(task.status)||task.external.developerApprovalId!==approval.id||!approval.previous_developer_approval_id||
  typeof seen!=='string'||typeof claimedAt!=='string')return false;
 const since=Date.parse(claimedAt),windowEnd=since+deliveryPolicy.upkeep.handoffValiditySeconds*1000+RUN_CLOCK_MARGIN_MS;
 if(!Number.isFinite(since)||!(Date.now()-since>deliveryPolicy.upkeep.lostDispatchSeconds*1000)||!(Date.now()>windowEnd))return false;
 // The database answers first: a granted dispatch is never lost, and a granted run in flight costs no repository call.
 if(!await dispatchUngranted(approval.id))return false;
 const binding=await repository(task);
 const runs=await developmentRunsCreatedBetween(binding,since-RUN_CLOCK_MARGIN_MS,windowEnd).catch(error=>{
  console.warn('[Delivery] Workflow runs of a claimed dispatch could not be listed',error instanceof Error?error.message:'Unknown failure');return null;});
 if(!runs||!await heldByOtherTasks(task,runs.filter(([,status])=>status!=='completed').map(([id])=>id)).catch(()=>false))return false;
 // Read again after the listing: a dispatch that was granted in the meantime is never recorded as lost.
 if(!await dispatchUngranted(approval.id))return false;
 const stop:DispatchStop={kind:'infrastructure',continuable:true,phase:'dispatch',approvalId:approval.id,claimedAt,
  releaseSha:typeof task.external.developerReleaseSha==='string'?task.external.developerReleaseSha:null,
  detail:'No execution grant was issued for the claimed dispatch, and every workflow run created while its signed handoff was valid is completed or works for another task.'};
 const db=getSupabaseAdminClient();
 // Only the exact row that was inspected: any concurrent transition leaves it untouched.
 const blocked=await db.from('agent_tasks').eq('id',task.id).eq('status',task.status).eq('updated_at',seen).updateReturning<{id:string}>({status:'blocked',
  details:'The claimed dispatch started no work and can no longer start any. The task is stopped at its last saved position and continues under the existing owner authorization where the plan allows another run.',
  external:{...task.external,dispatchStop:stop},updated_at:new Date().toISOString()},'id');
 if(blocked.error||blocked.data?.length!==1)return false;
 const noted=await db.from('project_events').insert({project_id:approval.project_id,event:DISPATCH_LOST_EVENT,
  data:{taskId:task.id,approvalId:approval.id,claimedAt,releaseSha:stop.releaseSha,runs:runs.length,stop}});
 if(noted.error)console.error('[Delivery] Lost dispatch not recorded',{approvalId:approval.id});
 return true;
}

// Gate for an approval issued by a delivery authorization, before any dispatch evidence is gathered.
// 'dispatch': proceed to the claim. 'continued': a newer approval now carries the authority. 'skip': nothing to do now.
async function deliveryDispatchGate(approval:DeliveryApproval,task:AgentTask,release:string,refuse:DispatchRefuse):Promise<'dispatch'|'continued'|'skip'>{
 const gate=await getSupabaseAdminClient().rpc<DeliveryCapacity>('developer_delivery_capacity',{p_task:approval.task_id});
 if(gate.error||!gate.data){await refuse('capacity_unavailable',{message:databaseMessage(gate.error).slice(0,300)});return 'skip';}
 // Superseded by a later approval of the same owner decision: history, not a refusal.
 if(gate.data.approvalId!==approval.id)return 'skip';
 const since=task.external.developerApprovalId===approval.id&&typeof task.external.developerDispatchSince==='string'?Date.parse(task.external.developerDispatchSince):NaN;
 if(Number.isFinite(since)){
  // Already claimed: in flight while its signed handoff can still start a run, lost when it stayed silent beyond that.
  if(Date.now()-since>deliveryPolicy.upkeep.lostDispatchSeconds*1000)await recoverLostDispatch(approval,task);
  return 'skip';
 }
 if(gate.data.guaranteed!==true){await refuse('capacity_not_guaranteed',{shortages:gate.data.shortages,retryable:gate.data.retryable===true});return 'skip';}
 if(approval.developer_authority.releaseSha!==release){
  // The qualified release moved since the authority was bound: rebind it under the same owner decision first.
  try{
   const moved=await continueDelivery({taskId:task.id,repositoryFullName:String(task.repository_full_name),leafApprovalId:approval.id,boundReleaseSha:approval.developer_authority.releaseSha??null,release});
   return moved.state==='continued'?'continued':'skip';
  }catch(error){
   const impediment=impedimentOf(error,'release_rebind_failed');
   await refuse('release_rebind_refused',{cause:impediment.reason,...(impediment.detail??{})});
   return 'skip';
  }
 }
 return 'dispatch';
}

/**
 * Builds the delivery plan for the remaining work of a blocked native development task and offers it to the owner.
 * Idempotent: the same state yields the same live proposal. A failure is persisted as the task's typed impediment
 * (deduplicated) and rethrown as a LifecycleImpediment; nothing is ever granted here.
 */
export async function prepareLifecycleOwnerProposal(taskId:string):Promise<{state:'pending';offer:LifecycleOffer}|{state:string;reasons:string[]}>{
 let snapshotHash:string|null=null,projectId:string|null=null,benchmarkArm=false;
 try{
  for(let attempt=0;;attempt++){
   // The plan sizes management from the exceptions that still need a decision: close the superseded ones first.
   const early=await getDevelopmentProjectContext(taskId).catch(()=>null);
   if(early)await closeSupersededExceptions(getSupabaseAdminClient(),early.projectId).catch(error=>{throw impedimentOf(error,'exception_supersession_failed');});
   const evidence=await authenticatedLifecycleCheckpoint(taskId).catch(error=>{throw impedimentOf(error,'checkpoint_authentication_failed');});
   snapshotHash=evidence.snapshot.snapshotHash;projectId=evidence.context.projectId;
   const db=getSupabaseAdminClient();
   // Forecast rules, never mixed with delivery plans: the benchmark arm, and a
   // database from before delivery plans (it can neither hold nor enforce one;
   // every migrated database has the capacity function, so an ordinary task
   // never takes this arm there). Any other probe failure stays an error.
   const predatesPlans=async()=>{const probe=await db.rpc('developer_delivery_capacity',{p_task:taskId});return Boolean(probe.error)&&nativeCapacityFunctionAbsent(probe.error);};
   if(evidence.snapshot.authorityKind!=='ordinary-developer'||await predatesPlans()){
    // The forecast-based proposal and its bounded validity are unchanged.
    benchmarkArm=true;
    const plan=lifecycleProposalFromSnapshot({snapshot:evidence.snapshot,record:evidence.record,observations:evidence.diagnostics.capacityObservations??[]});
    if(!plan.proposal)return {state:plan.state,reasons:plan.reasons??plan.assessment.uncertainties};
    const saved=await db.rpc<LifecycleOffer>('benchmark_lifecycle_offer',{p_task:taskId,p_proposal:plan.proposal,p_checkpoint:evidence.checkpoint});
    if(saved.error||!saved.data)throw Error('Proposal changed before it could be saved');
    return {state:'pending',offer:saved.data};
   }
   const change=await deliveryChangeSize(String(evidence.task.repository_full_name),String(evidence.record.originalBaselineSha),String(evidence.record.checkpointSha))
    .catch(error=>{throw impedimentOf(error,'change_size_unavailable');});
   const built=deliveryProposalFromSnapshot({snapshot:evidence.snapshot,record:evidence.record,checkpoint:evidence.checkpoint,
    observations:evidence.diagnostics.capacityObservations??[],change,policy:deliveryPolicy});
   const saved=await db.rpc<LifecycleOffer>('benchmark_lifecycle_offer',{p_task:taskId,p_proposal:built.proposal,p_checkpoint:evidence.checkpoint});
   if(!saved.error&&saved.data){
    // Terms the owner already refused are never proposed again; a changed state yields new terms.
    if(saved.data.decision==='rejected')throw new LifecycleImpediment('owner_rejected_these_terms',{proposalId:saved.data.id});
    return {state:'pending',offer:saved.data};
   }
   const refused=offerImpediment(databaseMessage(saved.error));
   // The state moved while the evidence was read: rebuild once from the new state.
   if(refused.reason==='snapshot_changed_during_offer'&&attempt===0)continue;
   throw refused;
  }
 }catch(error){
  if(benchmarkArm)throw error;
  if(await goesOn(taskId))return {state:'none',reasons:['The coding task went on while its proposal was prepared.']};
  const impediment=impedimentOf(error,'proposal_failed');
  if(!projectId)projectId=await getDevelopmentProjectContext(taskId).then(context=>context?.projectId??null,()=>null);
  await recordLifecycleImpediment({taskId,projectId,impediment,snapshotHash});
  throw impediment;
 }
}

export {deliveryUpkeepAction};

// What the server verifies before a delivery plan is committed, for the owner's click and for a standing authorization alike.
const standingChecks:StandingChecks&StandingRebuild={
 evidence:async taskId=>{
  const evidence=await authenticatedLifecycleCheckpoint(taskId).catch(error=>{throw impedimentOf(error,'checkpoint_authentication_failed');});
  return {ownerId:evidence.snapshot.ownerId,snapshotHash:evidence.snapshot.snapshotHash,checkpointDigest:digest(evidence.checkpoint)};
 },
 digest:checkpoint=>digest(checkpoint),
 release:()=>qualifiedOrdinaryDevelopmentRelease(),
 // prepareLifecycleOwnerProposal persists its own impediment; then no proposal is live to compare.
 rebuild:async taskId=>{
  const prepared=await prepareLifecycleOwnerProposal(taskId).catch(failure=>{if(!(failure instanceof LifecycleImpediment))throw failure;return null;});
  return prepared&&'offer' in prepared?prepared.offer.id:null;
 },
};

/**
 * Per-minute upkeep of delivery authorizations. Every blocked native development task of an active project, every
 * one that never started a run, and every one that awaits a dispatch claim its approval can no longer give, is either
 * continued under its existing owner decision (when the database
 * calls its stop continuable) or has exactly one live owner proposal. That proposal is committed at once when the owner's standing authorization
 * covers the project; otherwise it is announced once in the project's conversation. Reads are cheap; at most
 * `upkeep.maxActionsPerPass` tasks per pass are
 * authenticated through GitHub. Failures are persisted as typed impediments and retried with a growing delay.
 * A claimed dispatch that stayed silent beyond `upkeep.lostDispatchSeconds` is checked first, whether or not the
 * dispatcher still reads its approval (at most `upkeep.maxActionsPerPass` repository checks per pass, taken in
 * rotation); a dispatch found lost becomes a blocked task, which the next pass handles like every other.
 */
export async function maintainDeliveryAuthorizations(){
 // acted bounds what one pass tries; advanced counts only what brought a task further, so that its next step may be due.
 const summary={inspected:0,acted:0,advanced:0};
 if(process.env.KATIE_NATIVE_BENCHMARK_DISPATCH!=='enabled'||process.env.VERCEL_ENV!=='production')return summary;
 const db=getSupabaseAdminClient(),limits=deliveryPolicy.upkeep;
 const projects=await db.from('work_projects').select('id,active_mission_id').eq('phase','development').in('status',['blocked','running'])
  .order('updated_at',{ascending:false}).limit(limits.maxCandidatesPerPass).returns<{id:string;active_mission_id:string|null}>();
 if(projects.error)throw Error('Delivery upkeep cannot read active development projects');
 const missions=(projects.data??[]).map(project=>project.active_mission_id).filter((id):id is string=>typeof id==='string');
 if(!missions.length)return summary;
 const jobs=await db.from('mission_assignments').select('id').in('mission_id',missions).eq('role','development').limit(limits.maxCandidatesPerPass).returns<{id:string}>();
 if(jobs.error)throw Error('Delivery upkeep cannot read development assignments');
 if(!jobs.data?.length)return summary;
 const read=await db.from('agent_tasks').select('id,status,repository_full_name,external').in('id',jobs.data.map(job=>job.id)).eq('kind','development').in('status',['blocked','dispatching','submitted'])
  .order('id',{ascending:true}).limit(limits.maxCandidatesPerPass).returns<{id:string;status:string;repository_full_name:string|null;external:unknown}>();
 if(read.error)throw Error('Delivery upkeep cannot read blocked development tasks');
 // A claimed dispatch that stayed silent beyond the lost-dispatch age is checked here as well as by the dispatcher,
 // so it is found even when its approval lapsed and the dispatcher no longer reads it.
 const silent=(task:{status:string;external:unknown})=>{
  const claimed=task.status==='blocked'?null:dispatchClaimedAt(task.external);
  return claimed!==null&&Date.now()-claimed>limits.lostDispatchSeconds*1000;
 };
 // Bounded per pass and rotated, so a dispatch that cannot be decided yet never keeps the others from being checked.
 const claims=(read.data??[]).filter(silent),first=Math.floor(Date.now()/60000);
 let checks=0,looks=0;
 for(let index=0;index<claims.length&&(checks<limits.maxActionsPerPass||looks<limits.maxActionsPerPass);index++){
  const task=claims[(first+index)%claims.length];
  // The approval the task names as claimed; only the dispatch of a delivery authorization is checked here.
  const named=await db.from('benchmark_native_spending_approvals').select('id,task_id,project_id,previous_developer_approval_id,developer_authority')
   .eq('id',String((task.external as {developerApprovalId?:unknown}).developerApprovalId)).eq('task_id',task.id).maybeSingle<DeliveryApproval>();
  if(named.error||!named.data||named.data.developer_authority?.deliveryAuthorization?.kind!=='delivery-authorization-v1')continue;
  // The database answers first. A granted run in flight costs one look at that run, under a bound of its own; a run that
  // ended and was never reported is recorded now.
  if(!await dispatchUngranted(named.data.id)){
   if(looks++<limits.maxActionsPerPass)try{if(await recoverEndedRun(await readTask(task.id))){summary.acted++;summary.advanced++;}}
   catch(error){console.warn('[Delivery upkeep] Ended run check failed',error instanceof Error?error.message:'Unknown failure');}
   continue;
  }
  if(checks>=limits.maxActionsPerPass)continue;
  checks++;summary.inspected++;
  try{if(await recoverLostDispatch(named.data,await readTask(task.id))){summary.acted++;summary.advanced++;}}
  catch(error){console.warn('[Delivery upkeep] Lost dispatch check failed',error instanceof Error?error.message:'Unknown failure');}
 }
 // A dispatching task is the dispatcher's, unless it never started a run (then its first plan is made here) or it
 // awaits a dispatch claim (then it is planned here once the approval it waits for lapsed).
 const tasks={data:(read.data??[]).filter(task=>task.status==='blocked'||(task.status==='dispatching'&&(firstRunCandidate(task.external)||awaitsDispatchClaim(task.external))))};
 if(!tasks.data.length)return summary;
 // Only tasks that already hold Developer authority; the first authorization of a task is a separate owner flow.
 // A task that holds only its first approval and never ran gets its first plan here.
 const approvals=await db.from('benchmark_native_spending_approvals').select('id,owner_id,task_id,project_id,deadline,revoked_at,consumed_at,'+APPROVAL_POSITION).in('task_id',tasks.data.map(task=>task.id))
  .is('trial_id',null).or('developer_authority.not.is.null').order('created_at',{ascending:false}).limit(1000).returns<{id:string;owner_id:string;task_id:string;project_id:string;deadline:string;revoked_at:string|null;consumed_at:string|null}&SavedPosition>();
 if(approvals.error)throw Error('Delivery upkeep cannot read Developer authority');
 // Whether a standing authorization covers the project; null when that cannot be read. An unread answer is neither
 // "covered" nor "not covered": the pass leaves the task alone, and no impediment is bound to its state for it.
 const coverage=(authority:{owner_id:string;project_id:string})=>standingAuthorization(db as unknown as StandingDb,authority.owner_id,authority.project_id)
  .then(id=>id!==null,error=>{console.warn('[Delivery upkeep] Standing authorization could not be read',error instanceof Error?error.message:'Unknown failure');return null;});
 // The same impediment on an unchanged state waits for its retry delay. A missing deployment is no part of that state:
 // once production runs the head of main the step is made without waiting. Asked at most once per pass.
 let qualified:Promise<boolean>|null=null;
 const backsOff=async(authority:{project_id:string},taskId:string,snapshotHash:string|null)=>{
  const latest=await latestImpediment(authority.project_id,taskId);
  if(!impedimentBacksOff(latest,snapshotHash))return false;
  // The wait for what an ended run left is over as soon as that is recorded.
  if(latest!.data.reason===RUN_EVIDENCE_PENDING)return (await grantedRuns(taskId).catch(()=>null))?.latest?.recorded!==true;
  return !endsWithDeployment(latest!.data.reason)||!await(qualified??=qualifiedOrdinaryDevelopmentRelease().then(release=>release!==null,()=>false));
 };
 for(const task of tasks.data){
  if(summary.acted>=limits.maxActionsPerPass)break;
  const authority=approvals.data?.find(approval=>approval.task_id===task.id);
  if(!authority)continue;
  // A task that never ran is planned from its newest approval only while that approval is unrevoked; once its window
  // ended, only under the owner's standing authorization. Without one (or when it cannot be read) it stays as it is.
  if(firstRunCandidate(task.external)&&(authority.revoked_at!==null||(!(Date.parse(authority.deadline)>Date.now())&&await coverage(authority)!==true)))continue;
  // A task that awaits a dispatch claim is the dispatcher's while its newest approval is live. Once that approval
  // lapsed unclaimed, the task is planned here under the same gate: never when revoked, and only under the owner's
  // standing authorization (when it cannot be read, the task stays as it is for this pass).
  if(task.status==='dispatching'&&!firstRunCandidate(task.external)&&(authority.revoked_at!==null||Date.parse(authority.deadline)>Date.now()||await coverage(authority)!==true))continue;
  const ended=task.status==='blocked'?claimedDispatchApproval(task.external):null,credit=ended===null?null:creditStop(task.external);
  // An account that cannot pay refuses every run the same way: nothing is dispatched until it can, and then at once.
  if(credit!==null&&await creditStillMissing(task,authority.project_id,ended!,credit).catch(error=>{console.warn('[Delivery upkeep] Provider credit could not be checked',error instanceof Error?error.message:'Unknown failure');return true;}))continue;
  // The same failure under unchanged conditions is never dispatched again, whichever way the next run would come about.
  const failed=ended===null||credit!==null||spendingStop(task.external)?undefined:approvals.data?.find(approval=>approval.id===ended)??{...authority,id:ended,consumed_at:null};
  if(failed&&await standsOnFailure(task,failed,process.env.VERCEL_GIT_COMMIT_SHA??null).catch(error=>{console.warn('[Delivery upkeep] The failure of a run could not be judged',error instanceof Error?error.message:'Unknown failure');return true;}))continue;
  // No run starts for a project that has used its spending ceiling: it stands still with its saved work, and its owner is
  // told once. An answer that did not come is no permission.
  const ceiling=await db.rpc<object|null>('project_spending_hold',{p_project:authority.project_id});
  if(ceiling.error)console.warn('[Delivery upkeep] The spending of a project could not be read',ceiling.error.message);
  if(ceiling.error||ceiling.data)continue;
  summary.inspected++;
  let snapshotHash:string|null=null;
  try{
   const read=await db.rpc<LifecycleLive>('benchmark_lifecycle_live',{p_owner:authority.owner_id,p_task:task.id});
   if(read.error||!read.data)throw new LifecycleImpediment('authority_state_unavailable',{message:databaseMessage(read.error).slice(0,300)});
   const live=read.data;snapshotHash=live.snapshotHash;
   // The one dispatch of a blocked task's claimed approval is over; what the database asks for it is done in this pass.
   let action=deliveryUpkeepAction(live,process.env.VERCEL_GIT_COMMIT_SHA??null,task.status==='blocked'?claimedDispatchApproval(task.external):null);
   // The caps of a plan are the ones its policy gave it. Under the owner's standing authorization the next run is sized by
   // the policy this server runs: neither a decided plan nor an undecided proposal of another policy goes on. Without that
   // authorization the owner's decision, or the proposal the owner was asked about, stands.
   if(action==='continue'||awaitsDecision(live)){
    const plan=action==='continue'?(await db.rpc<DeliveryCapacity>('developer_delivery_capacity',{p_task:task.id})).data?.plan
     :(live.proposal?.proposal as Partial<DeliveryStoredProposal>|undefined)?.proposed?.delivery;
    if(sizedByAnotherPolicy(plan)&&await coverage(authority)===true)action='propose';
   }
   if(action==='wait'){
    if(!awaitsDecision(live))continue;
    const covered=await coverage(authority);
    // Coverage unknown: nothing is decided and nothing is announced in this pass.
    if(covered===null)continue;
    if(covered){
     // The owner's standing authorization commits the live plan at once: nothing is announced and nothing waits.
     if(await backsOff(authority,task.id,snapshotHash))continue;
     summary.acted++;
     // A proposal that no longer matches the authenticated state is rebuilt there; the next pass decides the new one.
     if(await commitOnStandingAuthorization(db as unknown as StandingDb,standingChecks,authority.owner_id,live)!=='none')summary.advanced++;
     continue;
    }
    // A proposal nobody was told about cannot be decided: the live one is announced once in the project's conversation.
    if(awaitsAnnouncement(live)&&!impedimentBacksOff(await latestImpediment(authority.project_id,task.id),snapshotHash))
     await announceLiveProposal(db as unknown as AnnouncementDb,live);
    continue;
   }
   // The same impediment on an unchanged state waits for its retry delay; any change of state is retried at once.
   if(await backsOff(authority,task.id,snapshotHash))continue;
   if(typeof action==='object')throw new LifecycleImpediment(action.impediment);
   summary.acted++;
   if(action==='continue'){
    try{
     await continueDelivery({taskId:task.id,repositoryFullName:String(task.repository_full_name),leafApprovalId:null,boundReleaseSha:live.continuation?.previousReleaseSha??null});
     summary.advanced++;
     continue;
    }catch(error){
     const refused=impedimentOf(error,'continuation_failed');
     // Only a stop the database says needs the owner becomes a proposal; everything else waits and is retried.
     if(refused.detail?.ownerDecisionRequired!==true)throw refused;
     action='propose';
    }
   }
   // prepareLifecycleOwnerProposal persists its own impediment.
   const prepared=await prepareLifecycleOwnerProposal(task.id).catch(error=>{if(!(error instanceof LifecycleImpediment))throw error;return null;});
   // A covered project does not wait a pass for its own plan: the proposal just prepared is committed at once.
   if(prepared&&'offer' in prepared&&await coverage(authority)===true){
    const fresh=await db.rpc<LifecycleLive>('benchmark_lifecycle_live',{p_owner:authority.owner_id,p_task:task.id});
    if(fresh.error||!fresh.data)throw new LifecycleImpediment('authority_state_unavailable',{message:databaseMessage(fresh.error).slice(0,300)});
    snapshotHash=fresh.data.snapshotHash;
    if(await commitOnStandingAuthorization(db as unknown as StandingDb,standingChecks,authority.owner_id,fresh.data)!=='none')summary.advanced++;
   }
  }catch(error){
   if(await goesOn(task.id))continue;
   const impediment=impedimentOf(error,'upkeep_failed');
   await recordLifecycleImpediment({taskId:task.id,projectId:authority.project_id,impediment,snapshotHash});
  }
 }
 return summary;
}
async function repository(task: AgentTask) {
  const { data, error } = await getSupabaseAdminClient().from("repo_sync_runs").select("repository_full_name").eq("id", task.repository_id).maybeSingle<{ repository_full_name: string }>();
  if (error || !data || data.repository_full_name !== task.repository_full_name || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(data.repository_full_name)) throw new Error("Blocked integration: connected repository unavailable.");
  const [owner, repo] = data.repository_full_name.split("/");
  return { owner, repo, fullName: data.repository_full_name };
}
async function save(task: AgentTask, status: string, details: string | null, external = task.external, assignmentLease?:string, seen?:string) {
  if(assignmentLease){
    const saved=await agentRpc<AgentTask | false>("save_project_development_dispatch",{p_id:task.id,p_lease:assignmentLease,p_status:status,p_detail:details,p_external:external});
    if(!saved)throw Error("Development dispatch worker lease is stale; saved execution evidence was not overwritten");
    return saved;
  }
  if(seen){
    // Only the exact row that was read: any concurrent transition leaves it untouched.
    const saved=await getSupabaseAdminClient().from("agent_tasks").eq("id",task.id).eq("request_id",task.request_id).eq("updated_at",seen).updateReturning<{id:string}>({status,details,external,updated_at:new Date().toISOString()},"id");
    if(saved.error||saved.data?.length!==1)throw Error("The development task changed while its run was read; nothing was overwritten");
    return { ...task, status, details, external };
  }
  const { error } = await getSupabaseAdminClient().from("agent_tasks").eq("id", task.id).eq("request_id", task.request_id).update({ status, details, external, updated_at: new Date().toISOString() });
  if (error) throw new Error("Unable to persist development status");
  return { ...task, status, details, external };
}
// The repository executor is a protected Codex action. Route separately for
// implementation and independent review, but accept only models compatible with
// this actual executor. Never silently hand GitHub write access to a text model.
export async function chooseTrustedGithubModels(objective:string){
 const providers=getAvailableProviders().filter(p=>p.name==='openai');
 if(!providers.length)throw Error('No configured provider supports the trusted GitHub coding executor');
 const decision=async(role:string)=>chooseProvider(role+' for authorized isolated GitHub software development\n'+objective.slice(0,3200),
   'Select a capable model for '+role+'. GitHub executor: Codex permission-profile, independent tests and review.',providers);
 const [coding,review]=await Promise.all([decision('implementation and debugging'),decision('independent code review')]);
 const models=(d:Awaited<ReturnType<typeof chooseProvider>>)=>[{provider:d.provider,modelId:d.modelId},...d.fallbackChain];
 const code=models(coding).find(x=>x.provider.name==='openai'&&/^gpt-\d+(?:\.\d+)?-codex(?:-(?:mini|max))?$/.test(x.modelId));
 const reviewer=models(review).find(x=>x.provider.name==='openai'&&/^gpt-\d+(?:\.\d+)?(?:-codex(?:-(?:mini|max))?)?$/.test(x.modelId));
 if(!code||!reviewer)throw Error('Router found no verified model for the protected coding and review tools');
 return {codingModel:code.modelId,reviewModel:reviewer.modelId};
}
function dispatchFailure(error:unknown){
 const e=error as {status?:number;message?:string;code?:string}|null;
 const transient=Boolean(e&&([429,500,502,503,504].includes(Number(e.status))||/timeout|timed out|connection|fetch failed|ECONNRESET/i.test(e.message??'')));
 return {kind:transient?'transient':'permanent',phase:'preflight',reason:typeof e?.message==='string'?e.message.slice(0,600):'GitHub preflight failed'};
}
const marker = (task: AgentTask) => `<!-- katie-managed-task:${task.id} -->`;

export async function dispatchDevelopment(task: AgentTask, project?: Context, assignmentLease?:string) {
  if (task.status !== "dispatching") return task;
  if(task.external.attempted)return readTask(task.id);
  const persist=(current:AgentTask,status:string,detail:string|null,external=current.external)=>save(current,status,detail,external,assignmentLease);
  // Project metadata must eventually be appended by a DB-bound project
  // dispatcher. Ordinary/model-authored assignments cannot mint this authority.
  if (/<!--\s*(?:katie-project\b|katie-native-)/.test(task.input + '\n' + task.snapshot.instructions)) {
    return persist(task, "blocked", "Project metadata is not permitted in ordinary coding input. A DB-bound approved project dispatcher is required.");
  }
  if(project){
    if(project.organizationVersion===1&&task.repository_full_name!=='mfackrell/katie')return persist(task,'blocked','This repository has no qualified native adapter for delegated project authority.');
    if(task.repository_full_name==='mfackrell/katie'){
      if(project.organizationVersion===1){
        const delegated=await getSupabaseAdminClient().rpc<boolean>('project_org_prepare_native',{p_task:task.id,p_lease:assignmentLease??null});
        // The preparation is one database transaction: when it fails, nothing was granted, nothing was sent and it can
        // be made again. A young task is prepared again at its next poll, so a timeout or a verification that is being
        // renewed does not end it. The responsible manager decides about a task that still cannot be prepared then,
        // and at once about a preparation the database answered with an exception for that manager. A task whose plan
        // was decided is already prepared: a failed repetition never takes that plan from it.
        if(delegated.error&&(Date.now()-Date.parse(task.created_at??'')<deliveryPolicy.upkeep.preparationRetrySeconds*1000||await planAwaitsClaim(task))){
          console.warn('[Native dispatch] Preparation failed and is made again',{task:task.id,reason:databaseMessage(delegated.error).slice(0,300)});
          return persist(task,'dispatching','The authority of this coding task could not be prepared yet. Nothing was sent; it is prepared again automatically.');
        }
        if(delegated.error||delegated.data!==true)return persist(task,'blocked','Delegated native capacity or scope is unavailable; the responsible manager must resolve the exception.');
        const impeded=await firstPlanImpediment(task,project.projectId);
        if(impeded)return persist(task,impeded.covered?'blocked':'dispatching',impeded.text);
        return persist(task,'dispatching','Native task authority derived from the original owner envelope and management delegation. Awaiting trusted dispatch.');
      }
      return persist(task,'dispatching','Waiting for authenticated original Developer resource authority and trusted native dispatch. No external work has been submitted.');
    }
  }
  let projectHeader='';
  let approvedSource = '';
  if(project){
    const saved=await getDevelopmentProjectContext(task.id,true);
    if(!saved||JSON.stringify(saved)!==JSON.stringify(project)||digest(project.contract)!==project.contractHash)throw Error('Project dispatch does not match approved DB binding');
    if (project.originalUserOutcome && project.approvedMilestone) {
      approvedSource = 'ORIGINAL USER OUTCOME (authoritative; do not replace with assistant summaries):\n' +
        project.originalUserOutcome + '\n\nAPPROVED MILESTONE (source-bound):\n' +
        JSON.stringify(project.approvedMilestone) + '\n\n';
    }
    const routed=await chooseTrustedGithubModels(task.input+'\n'+task.snapshot.instructions);
    projectHeader='<!-- katie-project: '+Buffer.from(JSON.stringify(projectMarkerContext(project,routed))).toString('base64url')+' -->\n\n';
  }
  const requestBody = `${projectHeader}${approvedSource}${task.input}\n\n## Saved agent responsibilities\n${task.snapshot.instructions}\n\nDefinition version: ${task.definition_version}. Approved managed task: ${task.id}.\nUse the existing owner-only implementation, independent tests, review, bounded repair and draft PR workflow. No deployment or automatic merge.`;
  const fullBody = `${marker(task)}\n\n${requestBody}`;
  let issueBody: string;
  try {
    issueBody = packDevelopmentRequest(fullBody, marker(task));
  } catch (error) {
    return persist(task, "blocked", error instanceof Error ? error.message : "Complete approved coding request cannot fit lossless transport");
  }
  let client: Octokit, binding: Awaited<ReturnType<typeof repository>>;
  try {
    client = github(); binding = await repository(task);
    const [user, repo] = await Promise.all([client.users.getAuthenticated(), client.repos.get(binding)]);
    if (user.data.type !== "User" || repo.data.owner.type !== "User" || user.data.login.toLowerCase() !== repo.data.owner.login.toLowerCase()) {
      return persist(task, "blocked", "Blocked integration: GitHub credential must authenticate as the repository's human owner. App, bot, organization-member and collaborator credentials cannot authorize this owner-only workflow.");
    }
    if (repo.data.owner.login.toLowerCase() !== binding.owner.toLowerCase()) return persist(task, "blocked", "Blocked integration: repository owner mismatch.");
    try {
      const workflow = await client.actions.getWorkflow({ owner: binding.owner, repo: binding.repo, workflow_id: "autonomous-development.yml" });
      if (workflow.data.path !== ".github/workflows/autonomous-development.yml" || workflow.data.state !== "active") throw new Error("Workflow unavailable");
    } catch(error) { return persist(task, "blocked", "Blocked integration: the existing autonomous-development workflow is unavailable or disabled. No coding issue was submitted.",{...task.external,dispatchFailure:dispatchFailure(error)}); }
  } catch (error) { return persist(task, "blocked", error instanceof Error && error.message.startsWith("Blocked integration:") ? error.message : "Blocked integration: unable to verify authenticated repository owner.",{...task.external,dispatchFailure:dispatchFailure(error)}); }
  const claimed = project ? await agentRpc<boolean>("claim_project_dispatch", {p_id:task.id,p_lease:assignmentLease??null,p_hash:project.scopeHash}) : await agentRpc<boolean>("claim_agent_dispatch", { p_id: task.id });
  if (!claimed) return readTask(task.id);
  task = { ...task, external: { ...task.external, attempted: true,dispatchStartedAt:new Date().toISOString(), ...(project?{projectId:project.projectId}:{}) } };
  try {
    const issue = await client.issues.create({ owner: binding.owner, repo: binding.repo,
      title: `[agent] ${task.input.split("\n")[0].slice(0, 180)}`,
      body: issueBody,
    });
    return persist(task, "submitted", "Owner-authored issue accepted. Workflow completion has not yet been verified.", { ...task.external,attempted: true, issueNumber: issue.data.number, issueUrl: issue.data.html_url, repository: binding.fullName });
  } catch {
    return persist(task, "dispatching", "External acceptance is uncertain. Refresh to reconcile the durable marker; this task will not automatically submit another issue.");
  }
}
// Infrastructure-only recovery: the original immutable PR is re-tested,
// never regenerated. A trusted GitHub test-job log must demonstrate that
// the test harness failed before candidate code or browser acceptance ran.
// The DB RPC checks the exact owner/chat/project/mission, receipt and scope
// under an advisory lock, and preserves coding cycles and earlier charges.
export async function retryImmutableProjectVerification(task: AgentTask, project: {
 id:string;actor_id:string;chat_id:string;active_mission_id:string|null;approved_hash:string|null;approval_hash:string|null;
}): Promise<boolean> {
 if(!project.active_mission_id||!project.approved_hash||project.approved_hash!==project.approval_hash||
   task.status!=='blocked'||task.external.projectId!==project.id)return false;
 const parsed=receiptSchema.safeParse(task.external.receipt);
 if(!parsed.success)return false;
 const receipt=parsed.data;
 const failedTrustedSetup=receipt.checks.review==='pass'&&receipt.checks.repair==='failure';
 const failedBrowserBootstrap=receipt.checks.review==='changes_requested'&&receipt.checks.repair==='skipped'&&
    typeof task.external.verificationSince==='string';
 if(receipt.outcome!=='BLOCKED'||receipt.checks.test!=='false'||(!failedTrustedSetup&&!failedBrowserBootstrap)||
    !receipt.pr_url||!receipt.tested_head_sha)return false;
 const issue=Number(task.external.issueNumber),prNumber=Number(receipt.pr_url.split('/').pop());
 if(!Number.isSafeInteger(issue)||issue<1||!Number.isSafeInteger(prNumber)||prNumber<1||
    receipt.issue_number!==issue||task.external.prUrl!==receipt.pr_url)return false;
 const client=github(),binding=await repository(task);
 const [pr,jobs,workflow]=await Promise.all([
  client.pulls.get({owner:binding.owner,repo:binding.repo,pull_number:prNumber}),
  client.actions.listJobsForWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:receipt.run_id,per_page:30}),
  client.actions.getWorkflow({owner:binding.owner,repo:binding.repo,workflow_id:'project-reverify.yml'}),
 ]);
 if(workflow.data.path!=='.github/workflows/project-reverify.yml'||workflow.data.state!=='active')return false;
 if(!pr.data.draft||pr.data.state!=='open'||pr.data.merged||pr.data.head.sha!==receipt.tested_head_sha||
   pr.data.head.repo?.full_name!==binding.fullName||pr.data.base.repo.full_name!==binding.fullName||
   pr.data.base.ref!=='main')return false;
 const testJob=jobs.data.jobs.find(j=>j.name==='test'&&j.conclusion==='success');
 if(!testJob)return false;
 let trustedInfrastructureFailure=false;
 if(failedTrustedSetup){
    const log=await client.actions.downloadJobLogsForWorkflowRun({owner:binding.owner,repo:binding.repo,job_id:testJob.id});
    const output=typeof log.data==='string'?log.data:Buffer.from(log.data as ArrayBuffer).toString('utf8');
    // Fail closed if verification failure isn't unmistakably about trusted setup.
    const setupFailure=/Isolated baseline npm installation failed|Trusted baseline dependency preparation failed/.test(output);
    const npmFailure=/npm error Exit handler never called|npm error code ENOTCACHED|Isolated baseline npm installation failed|Trusted baseline dependency preparation failed/.test(output);
    const viteCacheFailure=/ENOENT: no such file or directory, mkdir ['"]\/app\/node_modules\/\.vite['"]/.test(output)
      && /Vitest failed or did not produce a completion report/.test(output);
    trustedInfrastructureFailure=(setupFailure&&npmFailure)||viteCacheFailure;
 }else if(failedBrowserBootstrap){
    const artifacts=await client.actions.listWorkflowRunArtifacts({owner:binding.owner,repo:binding.repo,
      run_id:receipt.run_id,per_page:20});
    const browserArtifact=artifacts.data.artifacts.find(a=>a.name==='project-browser-test'&&!a.expired&&a.size_in_bytes<=1_000_000);
    if(browserArtifact){
      const binary=await client.actions.downloadArtifact({owner:binding.owner,repo:binding.repo,
        artifact_id:browserArtifact.id,archive_format:'zip'});
      const raw=completionJson(Buffer.from(binary.data as ArrayBuffer),'project-acceptance.json');
      const record=projectAcceptanceSchema.safeParse(raw);
      const bindingContext=await getDevelopmentProjectContext(task.id);
      trustedInfrastructureFailure=!!record.success && !!bindingContext &&
        record.data.passed===false && record.data.headSha===receipt.tested_head_sha &&
        record.data.projectId===project.id && record.data.contractHash===bindingContext.contractHash &&
        record.data.checks.length===1 && record.data.checks[0].name==='browser runner' &&
        record.data.checks[0].passed===false &&
        record.data.checks[0].detail==="EINVAL: invalid argument, chown '/tmp/fonts'";
    }
 }
 if(!trustedInfrastructureFailure)return false;
 const bindingContext=await getDevelopmentProjectContext(task.id);
 if(!bindingContext||bindingContext.projectId!==project.id||
    bindingContext.scopeHash!==project.approved_hash)return false;
 // The workflow exists on main and reuses the owner-authored issue, draft PR
 // and pinned SHA. No code-generation or repair job exists in this workflow.
 await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'project-reverify.yml',
  ref:'main',inputs:{issue_number:String(issue),pr_number:String(prNumber),expected_sha:receipt.tested_head_sha}});
 const saved=await projectRpc<{status:string}|null>(failedBrowserBootstrap
   ? 'retry_project_browser_bootstrap' : 'retry_project_verification',{
  p_id:project.id,p_actor:project.actor_id,p_chat:project.chat_id,
  p_mission:project.active_mission_id,p_issue:issue,p_run:receipt.run_id,p_pr:prNumber,p_head:receipt.tested_head_sha,
 });
 return saved?.status==='running';
}

export async function qualifiedOrdinaryDevelopmentRelease(){
 const release=process.env.VERCEL_GIT_COMMIT_SHA;
 if(process.env.VERCEL_ENV!=='production'||!release||!/^[a-f0-9]{40}$/.test(release))return null;
 const client=github(),binding={owner:'mfackrell',repo:'katie'};
 const {data:main}=await client.repos.getCommit({...binding,ref:'main'});if(main.sha!==release)return null;
 const {data}=await client.repos.getContent({...binding,path:'scripts/benchmark/native-development-host.mjs',ref:release});
 return !Array.isArray(data)&&data.type==='file'&&Buffer.from(data.content,'base64').toString('utf8').includes('readOrdinaryNativeAuthority')?release:null;
}

// What a first-run plan is dispatched through. A task for which nothing was ever granted may already have been
// dispatched; its next run then starts on the issue it has instead of a second one. The organization must admit native
// work of the task. An issue the task has must be the owner's, begin with the task marker, and carry a signed handoff of
// this task, project, account, scope, contract and baseline for an approval of this task. Answers the verified issue,
// null when the task has none, the typed reason why nothing is dispatched, or 'unchecked' for a database without the
// readiness function, where a first dispatch keeps the rule it always had.
async function firstRunDispatchIssue(input:{db:ReturnType<typeof getSupabaseAdminClient>;client:ReturnType<typeof github>;binding:{owner:string;repo:string};task:AgentTask;key:string;
 accountId:string;context:{projectId:string;scopeHash:string;contractHash:string;baselineSha:string}}):Promise<'unchecked'|{issue:{number:number;url:string}|null}|{refusal:string;detail?:unknown}>{
 const {db,client,binding,task,key,context}=input;
 const ready=await db.rpc<string|null>('project_org_native_ready',{p_task:task.id});
 if(ready.error&&databaseFunctionAbsent(ready.error))return 'unchecked';
 if(ready.error)return {refusal:'organization_readiness_unavailable',detail:{message:databaseMessage(ready.error).slice(0,300)}};
 if(ready.data!==null&&ready.data!==undefined)return {refusal:'organization_not_ready',detail:{reason:String(ready.data)}};
 try{
  const saved=Number(task.external.issueNumber);
  const number=Number.isSafeInteger(saved)&&saved>0?saved:(await markedIssue(client,binding,task))?.number;
  if(number===undefined)return {issue:null};
  const existing=await client.issues.get({...binding,issue_number:number});
  const priorBody=unpackDevelopmentRequest(existing.data.body??'');
  if(existing.data.user?.login.toLowerCase()!==binding.owner.toLowerCase()||!priorBody.startsWith(marker(task)+'\n'))return {refusal:'predecessor_issue_unavailable',detail:{cause:'author_or_marker'}};
  const previous=readDeveloperHandoff(priorBody,key,0);
  if(previous.authorityKind!=='ordinary-developer'||previous.taskId!==task.id||previous.projectId!==context.projectId||previous.accountId!==input.accountId||
   previous.scopeHash!==context.scopeHash||previous.contractHash!==context.contractHash||previous.baselineSha!==context.baselineSha)return {refusal:'predecessor_issue_unavailable',detail:{cause:'handoff_binding'}};
  const signed=await db.from('benchmark_native_spending_approvals').select('id').eq('id',previous.approvalId).eq('task_id',task.id).maybeSingle<{id:string}>();
  if(signed.error||!signed.data)return {refusal:'predecessor_issue_unavailable',detail:{cause:'handoff_approval'}};
  return {issue:{number,url:existing.data.html_url}};
 }catch(error){return {refusal:'predecessor_issue_unavailable',detail:error};}
}

/**
 * Whether the upkeep makes the first delivery plan of this project's coding task: it does so for every project a
 * standing authorization covers. The task's first approval names no plan, so its claim could only be refused; leaving it
 * alone keeps a refusal out of the record that nobody has to act on. An unread answer changes nothing.
 */
async function planOwed(projectId:string):Promise<boolean>{
 try{return await projectStandingAuthorization(getSupabaseAdminClient() as unknown as StandingDb,projectId)!==null;}catch{return false;}
}

async function dispatchOrdinaryNativeDevelopment(){
 if(process.env.KATIE_NATIVE_BENCHMARK_DISPATCH!=='enabled'||process.env.VERCEL_ENV!=='production')return false;
 const db=getSupabaseAdminClient(),key=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
 if(!key||key.length<32)return false;
 let release:string|null=null;
 const now=new Date().toISOString();
 // Traverse read-only pages so stale approvals cannot hide another task's authority.
 for(let offset=0;;offset+=8){
 const rows=await db.from('benchmark_native_spending_approvals').select('*').is('trial_id',null).is('consumed_at',null).is('revoked_at',null).or('deadline.gt.'+now).order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+7).returns<{id:string;task_id:string;project_id:string;account_id:string;model:string;deadline:string;previous_developer_approval_id:string|null;developer_authority:{checkpoint?:unknown;binding:unknown;releaseSha?:string;deliveryAuthorization?:{kind?:string};parentCapacityProposal?:string;retainedCapacityAmendment?:{version?:string};packageResourceAmendment?:{version?:string;capacitySourceStateHash?:string};task4aContinuationId?:string;task4aRecovery?:{version?:string};task4aOwnerRenewal?:{version?:string;previousApprovalId?:string;previousContinuationId?:string;originalClaimId?:string;consentDigest?:string;productionReleaseSha?:string};task4aPostpaid?:{version?:string;ownerDigest?:string;priorApprovalId?:string;priorGrantId?:string;genericConflictApprovalId?:string}}}>();
 if(rows.error)throw Error('Ordinary authority inspection unavailable');
 if(!rows.data?.length)return false;
 release??=await qualifiedOrdinaryDevelopmentRelease();if(!release)return false;
 // An approval that already has a successor is history: the claim refuses it, so nothing is inspected for it.
 const successors=await db.from('benchmark_native_spending_approvals').select('previous_developer_approval_id').in('previous_developer_approval_id',rows.data.map(row=>row.id)).returns<{previous_developer_approval_id:string}>();
 if(successors.error)throw Error('Ordinary authority inspection unavailable');
 const superseded=new Set((successors.data??[]).map(row=>row.previous_developer_approval_id));
 for(const a of rows.data){
  if(!a.developer_authority||Date.parse(a.deadline)<=Date.now()||superseded.has(a.id))continue;
  // From here on every refusal is persisted once per approval as a typed reason (event and task detail).
  const refuse=(reason:string,detail?:unknown)=>recordDispatchRefusal(a,reason,detail);
  let refusal='task_or_project_binding_unavailable';
  let task:AgentTask,c:Awaited<ReturnType<typeof getDevelopmentProjectContext>>;
  try{
   task=await readTask(a.task_id);
   if(a.developer_authority.deliveryAuthorization?.kind==='delivery-authorization-v1'){
    // Approval of a delivery authorization: capacity, lost-dispatch and release checks precede all dispatch evidence.
    const gate=await deliveryDispatchGate(a,task,release,refuse);
    if(gate==='continued')return true;
    if(gate!=='dispatch')continue;
   }else if(!a.previous_developer_approval_id&&firstRunCandidate(task.external)&&await planOwed(a.project_id))continue;
   c=await getDevelopmentProjectContext(task.id);
   if(!c||c.projectId!==a.project_id){await refuse(refusal);continue;}
   refusal='checkpoint_evidence_unavailable';
   if(a.previous_developer_approval_id){
    const evidence=await authenticatedLifecycleCheckpoint(task.id,a.id);
    if(digest(evidence.checkpoint)!==digest(a.developer_authority.checkpoint)){await refuse('checkpoint_changed');continue;}
   }
  }catch(error){await refuse(refusal,error);continue;} // Ineligible or unavailable evidence denies this row, not unrelated approvals.
  const client=github(),binding=await repository(task);
  const [user,repo,workflow]=await Promise.all([client.users.getAuthenticated(),client.repos.get(binding),client.actions.getWorkflow({...binding,workflow_id:'autonomous-development.yml'})]);
  if(user.data.type!=='User'||repo.data.owner.type!=='User'||user.data.login.toLowerCase()!==repo.data.owner.login.toLowerCase()||binding.fullName!=='mfackrell/katie'||workflow.data.state!=='active'||workflow.data.path!=='.github/workflows/autonomous-development.yml'){await refuse('repository_identity_unverified');continue;}
  const proof:DeveloperDispatchPayload={authorityKind:'ordinary-developer',taskId:task.id,projectId:c.projectId,approvalId:a.id,accountId:a.account_id,scopeHash:c.scopeHash,contractHash:c.contractHash,baselineSha:c.baselineSha,releaseSha:release,expiresAt:Math.min(Date.now()+deliveryPolicy.upkeep.handoffValiditySeconds*1000,Date.parse(a.deadline))};
  const header=encodeDeveloperHandoff({...proof,productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',proof,key)},key);
  const source=c.originalUserOutcome&&c.approvedMilestone?c.originalUserOutcome+'\n'+JSON.stringify(c.approvedMilestone)+'\n':'';
  let body:string;
  try{
   const projectHeader=projectMarker(projectMarkerContext(c,{codingModel:a.model,reviewModel:a.model}));
   body=packDevelopmentRequest(marker(task)+'\n\n'+header+'\n'+projectHeader+'\n'+source+task.input+'\n\nSaved agent responsibilities:\n'+task.snapshot.instructions+'\nDefinition version: '+task.definition_version,marker(task));
  }catch(error){await refuse('request_unavailable',error);continue;} // A request that cannot be written denies this approval, not the ones after it.
  const issue=Number(task.external.issueNumber);
  // The first plan of a task that never ran opens the task's first issue, like every first run. Its checkpoint, the
  // database's first-run baseline, was authenticated above; only an ordinary delivery decision carries one.
  // A later plan from the same baseline (nothing was granted for the task) is dispatched on the issue the task has.
  const firstRun=(a.developer_authority as {checkpoint?:{kind?:unknown}}|null|undefined)?.checkpoint?.kind==='first-run-baseline';
  let firstRunIssue:{number:number;url:string}|null=null;
  if(a.previous_developer_approval_id&&!firstRun){
   if(!Number.isSafeInteger(issue)||issue<1){await refuse('predecessor_issue_unavailable');continue;}
   const existing=await client.issues.get({...binding,issue_number:issue});
   const priorBody=unpackDevelopmentRequest(existing.data.body??'');
   if(existing.data.user?.login.toLowerCase()!==binding.owner.toLowerCase()||
     !priorBody.startsWith(marker(task)+'\n')){await refuse('predecessor_issue_unavailable');continue;}
  }else if(firstRun){
   const through=await firstRunDispatchIssue({db,client,binding,task,key,accountId:a.account_id,context:c});
   if(through==='unchecked'){
    if(task.external.attempted||task.external.issueNumber){await refuse('first_dispatch_already_attempted');continue;}
   }else if('refusal' in through){await refuse(through.refusal,through.detail);continue;}
   else firstRunIssue=through.issue;
  }else if(task.external.attempted||task.external.issueNumber){await refuse('first_dispatch_already_attempted');continue;}
  const claim=await db.rpc('developer_claim_dispatch',{p_approval:a.id,p_release:release});
  if(claim.error||claim.data!==true){await refuse('claim_refused');continue;}
  const claimed=await readTask(task.id);
  // An uncertain external acceptance retains the single dispatch claim. Never retry creation automatically.
  if(a.previous_developer_approval_id&&!firstRun){
   try{
    await client.issues.update({...binding,issue_number:issue,body});
    await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(issue)}});
   }catch(error){await refuse('dispatch_transport_failed',error);throw error;}
   await save(claimed,'submitted','Owner-authorized original task continuation dispatched.',{...claimed.external,attempted:true,developerDispatchRunPending:true});
  }else if(firstRunIssue){
   // The run of this dispatch is started by a workflow dispatch on the issue the task has. That is saved before
   // anything is sent, so the run is recognized whatever happens afterwards; when it cannot be saved, nothing is sent.
   let marked:AgentTask;
   try{marked=await save(claimed,claimed.status,claimed.details,{...claimed.external,developerDispatchEvent:'workflow_dispatch',issueNumber:firstRunIssue.number,issueUrl:firstRunIssue.url,repository:binding.fullName});}
   catch(error){await refuse('dispatch_transport_failed',error);throw error;}
   try{
    await client.issues.update({...binding,issue_number:firstRunIssue.number,body});
    await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(firstRunIssue.number)}});
   }catch(error){await refuse('dispatch_transport_failed',error);throw error;}
   await save(marked,'submitted','Owner-authorized original task continuation dispatched.',{...marked.external,attempted:true,developerDispatchRunPending:true});
  }else{
   const created=await client.issues.create({...binding,title:'[agent] '+task.input.split('\n')[0].slice(0,180),body}).catch(async error=>{await refuse('dispatch_transport_failed',error);throw error;});
   await save(claimed,'submitted','Original owner-authorized Developer task dispatched.',{...claimed.external,attempted:true,issueNumber:created.data.number,issueUrl:created.data.html_url,repository:binding.fullName});
  }
  return true;
 }
 if(rows.data.length<8)return false;
 }
}

export async function dispatchOwnerRenewedNativeDevelopment() {
 await storePendingCheckpointEvidence().catch(()=>0);
 return dispatchOrdinaryNativeDevelopment();
}

// The issue a task's first dispatch opened, found by the task marker among the owner's latest issues.
async function markedIssue(client:ReturnType<typeof github>,binding:{owner:string;repo:string},task:AgentTask){
  const issues = await client.issues.listForRepo({ owner: binding.owner, repo: binding.repo, state: "all", creator: binding.owner, per_page: 100, sort: "created", direction: "desc" });
  return issues.data.find(i => !i.pull_request && i.user?.login.toLowerCase() === binding.owner.toLowerCase() && i.title.startsWith("[agent]") && (i.body ?? "").length <= 65536 && i.body?.includes(marker(task)));
}

export async function reconcileDevelopment(task: AgentTask, project?: ProjectAcceptanceBinding, assignmentLease?:string, seen?:string) {
  const persist=(current:AgentTask,status:string,detail:string|null,external=current.external)=>save(current,status,detail,external,assignmentLease,seen);
  if(!project&&typeof task.external.projectId==='string'){const binding=await getDevelopmentProjectContext(task.id);if(!binding||binding.projectId!==task.external.projectId)throw Error('Saved project binding unavailable');project=acceptanceBinding(binding);}
  if(task.external.developerApprovalId&&!task.external.developerDispatchSince)return persist(task,task.status,'Waiting for the authenticated ordinary resource dispatch; original checkpoint and receipt remain preserved.');
  const deadline = Date.now() + 60_000;
  if (!["submitted", "dispatching", "ready", "blocked"].includes(task.status)) return task;
  const client = github(), binding = await repository(task);
  let issueNumber = Number(task.external.issueNumber);
  if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) {
    if (!task.external.attempted || task.status === "blocked") return task;
    const issue = await markedIssue(client, binding, task);
    if (!issue) {
      // A dispatch the native dispatcher claimed is never failed for good here. Whether it can still start work is
      // decided by the lost-dispatch check, which records a continuable stop.
      if(typeof task.external.developerDispatchSince==='string')return persist(task,'dispatching','No matching issue in the latest 100 owner issues. Acceptance remains uncertain; the claimed dispatch is checked again and continues under its plan once it can no longer start a run.');
      const since=Date.parse(String(task.external.dispatchStartedAt??task.external.verificationSince??''));
      const expired=!Number.isFinite(since)||Date.now()-since>30*60*1000;
      return persist(task, expired?'blocked':'dispatching', expired
        ?'External acceptance cannot be safely reconciled to the saved task marker. Inspect the repository issue history and restore the exact accepted issue identity; automatic resubmission is not authorized.'
        :'No matching issue in the latest 100 owner issues. Acceptance remains uncertain; automatic resubmission is disabled.',
        {...task.external,...(expired?{dispatchFailure:{kind:'permanent',phase:'reconciliation',reason:'Ambiguous external acceptance requires exact issue identity.'}}:{})});
    }
    issueNumber = issue.number;
    task = await persist(task, "submitted", "Reconciled accepted issue; awaiting verified workflow receipt.", { ...task.external, issueNumber, issueUrl: issue.html_url, repository: binding.fullName });
  }
  const verificationSince=typeof task.external.verificationSince==='string'
    ? Date.parse(task.external.verificationSince) : NaN;
  const verificationOnly=Number.isFinite(verificationSince);
  const workflowId=verificationOnly?'project-reverify.yml':'autonomous-development.yml';
  const workflowPath='.github/workflows/'+workflowId;
  // Only the run that took the execution grant of this dispatch can report it. When the database knows that run, it is
  // read by its number, however many runs came after it. Otherwise it is looked for among the latest runs.
  const granted = await grantedDispatchRun(task);
  const runs = granted !== null
    ? [(await client.actions.getWorkflowRun({ owner: binding.owner, repo: binding.repo, run_id: granted })).data]
    : (await client.actions.listWorkflowRuns({ owner: binding.owner, repo: binding.repo, workflow_id: workflowId, per_page: 20 })).data.workflow_runs;
  for (const run of runs) {
    if (Date.now() > deadline - 15_000) return persist(task, task.status, "Refresh reached its bounded time window before finding a verified receipt. The existing mission worker will check again.");
    // The saved receipt of a stopped or finished task already is the one of the granted run.
    if(granted!==null&&['blocked','ready'].includes(task.status)&&(task.external.receipt as {run_id?:number}|undefined)?.run_id===run.id)return task;
    if(granted===null&&typeof task.external.developerDispatchSince==='string'&&(new Date(run.created_at).getTime()<Date.parse(task.external.developerDispatchSince)||run.head_sha!==task.external.developerReleaseSha||(task.external.lifecycleProposalId&&(run.event!==(task.external.developerDispatchEvent==='workflow_dispatch'||task.external.receipt?'workflow_dispatch':'issues')||run.id===(task.external.receipt as {run_id?:number}|undefined)?.run_id))))continue;
    if (run.status !== "completed" || !["issues", "workflow_dispatch"].includes(run.event) || run.repository.full_name !== binding.fullName || run.head_branch !== "main" || run.head_repository?.full_name !== binding.fullName || run.path !== workflowPath || (verificationOnly && (run.event!=='workflow_dispatch'||new Date(run.created_at).getTime()<verificationSince))) continue;
    const artifacts = await client.actions.listWorkflowRunArtifacts({ owner: binding.owner, repo: binding.repo, run_id: run.id, per_page: 20 });
    const artifact = artifacts.data.artifacts.find(a => a.name === "agent-completion" && !a.expired && a.size_in_bytes <= 1_000_000);
    // Whether the granted run is over for long enough and its listing is complete: then a missing receipt never comes.
    const silent = granted !== null && runSettled(run) && artifacts.data.total_count === artifacts.data.artifacts.length;
    if (!artifact && !silent) continue;
    if (Date.now() > deadline - 15_000) return persist(task, task.status, "Refresh reached its bounded time window. No new completion status has been inferred.");
    let raw: unknown = null;
    if (artifact) {
      const bytes = Buffer.from((await client.actions.downloadArtifact({ owner: binding.owner, repo: binding.repo, artifact_id: artifact.id, archive_format: "zip" })).data as ArrayBuffer);
      // Only the complete archive proves that the receipt in it cannot be read; anything else is read again.
      try { raw = completionJson(bytes); } catch (error) { if (!silent || artifact.digest !== artifactDigest(bytes)) throw error; }
    }
    const parsed = receiptSchema.safeParse(raw);
    const reported = parsed.success && parsed.data.issue_number === issueNumber;
    if (!reported && !silent) continue;
    const receipt = parseCompletionReceipt(reported ? raw : unreportedRun(binding.fullName, issueNumber, run), binding.fullName, issueNumber, run.id, run.conclusion, project);
    // Whether the run ever received its execution grant is the database's answer and not the receipt's.
    const approvalId=receipt.outcome!=='READY'&&typeof task.external.developerApprovalId==='string'?task.external.developerApprovalId:null;
    const ungranted=approvalId===null?false:await approvalUngranted(approvalId);
    // Without that answer nothing is recorded: a receipt is never replaced on a doubt, and the next check asks again.
    if(ungranted===null)return persist(task,task.status,'The run ended. Whether it received its execution grant could not be read; its result is recorded at the next check.');
    const kept=ungranted&&holdsEarlierCheckpoint(task,run.id);
    if(kept&&task.status==='blocked'&&(task.external.ungrantedStop as {runId?:number}|undefined)?.runId===run.id)return task;
    const dispatchStop=ungranted?{dispatchStop:ungrantedDispatchStop(task,receipt,approvalId!,run.id)}:{};
    const updated=kept
      ? await persist(task,'blocked','The run stopped before any paid work ('+(receipt.stop??'no reason reported')+'). The preserved checkpoint and its receipt are unchanged.',
        {...task.external,ungrantedStop:{runId:run.id,runUrl:run.html_url,approvalId,stop:receipt.stop??null,continuable:receipt.continuable===true,detail:receipt.stopDetail?.detail??''},...dispatchStop})
      : await persist(task, receipt.outcome === "READY" ? "ready" : "blocked", receipt.outcome === "READY" ? "Draft ready for owner approval. No merge or deployment." : reported ? "Independent workflow tests or review blocked completion." : receipt.stopDetail!.detail, { ...task.external, runUrl: run.html_url, prUrl: receipt.pr_url, receipt, ...dispatchStop });
    // Keep the blocked run's diagnostics before its artifact can expire (best effort; periodic upkeep repeats it).
    if(receipt.outcome!=='READY'&&!kept&&Date.now()<=deadline-20_000)await storeCheckpointEvidence(updated).catch(()=>null);
    if(receipt.outcome!=='READY'&&project){
      // Nonbillable only: emit a recoverable owner proposal before any new execution.
      // Accounting/worker transitions may still be settling; owner reads revalidate.
      try{await prepareLifecycleOwnerProposal(updated.id);}catch{/* Preserve the terminal receipt; unavailable evidence never grants authority. */}
    }
    return updated;
  }
  if(verificationOnly && Date.now()-verificationSince>2*60*60*1000){
    return persist(task,'blocked','Verification-only workflow did not provide a valid tested/reviewed/browser receipt within two hours. Saved source and original project scope remain intact.');
  }
  return persist(task, task.status, verificationOnly
    ? 'Waiting for independent verification-only receipt on the unchanged approved code.'
    : 'No verified completion receipt among the latest 20 workflow runs. The existing mission worker will reconcile completion automatically.');
}

// Supply the coordinator with observed repository evidence after its trusted
// completion receipt passes. This is bounded, read-only verification; the
// workflow remains responsible for implementation, testing and code review.
export async function developmentEvidence(task: AgentTask, project?: ProjectAcceptanceBinding) {
  if(!project&&typeof task.external.projectId==='string'){const binding=await getDevelopmentProjectContext(task.id);if(!binding||binding.projectId!==task.external.projectId)throw Error('Saved project binding unavailable');project=acceptanceBinding(binding);}
  if(task.status!=="ready")throw new Error("Verified development receipt required");
  const client=github(),binding=await repository(task);
  const receipt=parseCompletionReceipt(task.external.receipt,binding.fullName,Number(task.external.issueNumber),Number((task.external.receipt as Record<string,unknown>)?.run_id),"success",project);
  if(receipt.outcome!=="READY"||receipt.pr_url!==task.external.prUrl)throw new Error("Draft receipt association invalid");
  const number=Number(receipt.pr_url!.split('/').pop());
  const {data:pr}=await client.pulls.get({owner:binding.owner,repo:binding.repo,pull_number:number});
  if(!pr.draft||pr.state!=="open"||pr.merged||pr.head.repo?.full_name!==binding.fullName||pr.base.repo.full_name!==binding.fullName||pr.changed_files>(project?100:30))throw new Error("Draft evidence unavailable or exceeds the configured changed-file verification limit");
  const jobs=await client.actions.listJobsForWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:receipt.run_id,per_page:20});
  const build=jobs.data.jobs.find(j=>j.name==="build"&&j.conclusion==="success");
  if(!build)throw new Error("Verified build job evidence unavailable");
  const jobLog=async(id:number)=>{const log=await client.actions.downloadJobLogsForWorkflowRun({owner:binding.owner,repo:binding.repo,job_id:id});return typeof log.data==='string'?log.data:Buffer.from(log.data as ArrayBuffer).toString('utf8');};
  let testedHead=receipt.tested_head_sha,reviewedHead=receipt.reviewed_head_sha;
  if(testedHead===undefined&&reviewedHead===undefined){
    // Legacy unrepaired runs record their immutable checkout in both native
    // job logs. Repaired legacy runs lack a trustworthy retest SHA.
    if(receipt.checks.repair!=='skipped')throw new Error('Legacy repaired receipt lacks an immutable tested head; revalidate with the updated workflow');
    const test=jobs.data.jobs.find(j=>j.name==='test'&&j.conclusion==='success'),review=jobs.data.jobs.find(j=>j.name==='review'&&j.conclusion==='success');
    if(!test||!review)throw new Error('Immutable test/review evidence unavailable');
    const checkoutHead=(log:string)=>{const lines=log.split(/\r?\n/),at=lines.findIndex(line=>/\[command\].*\bgit log -1 --format=%H\s*$/.test(line));const sha=at>=0?lines[at+1]?.match(/\b([a-f0-9]{40})\s*$/)?.[1]:null;if(!sha)throw new Error('Immutable checkout SHA unavailable');return sha;};
    const [testLog,reviewLog]=await Promise.all([jobLog(test.id),jobLog(review.id)]);
    testedHead=checkoutHead(testLog);reviewedHead=checkoutHead(reviewLog);
  }
  if(!testedHead||testedHead!==reviewedHead||pr.head.sha!==testedHead)throw new Error('Draft head does not match the immutable tested and reviewed commit');
  const [files,raw]=await Promise.all([
    client.repos.compareCommitsWithBasehead({owner:binding.owner,repo:binding.repo,basehead:pr.base.sha+'...'+testedHead,per_page:100}),jobLog(build.id),
  ]);
  if(files.data.files?.length!==pr.changed_files)throw new Error('Incomplete changed-file evidence');
  const excerpts=raw.split(/\r?\n/).filter(line=>/\bPASS:|Validation passed:|focused.{0,100}(?:passed|success)/i.test(line)&&!/console\.log|assert\./.test(line)).slice(0,8).map(line=>line.slice(0,500));
  let patchBytes=0;
  const changedFiles=files.data.files.map(file=>{
    const patch=file.patch;const size=patch?Buffer.byteLength(patch,"utf8"):0;
    const include=Boolean(patch)&&patchBytes+size<=PATCH_EVIDENCE_BYTES;if(include)patchBytes+=size;
    return{path:file.filename,status:file.status,additions:file.additions,deletions:file.deletions,...(include?{patch}:{patchUnavailable:true})};
  });
  let packageDelta:{baseSha:string;headSha:string;changedFiles:Array<{path:string}>}|undefined;
  if(project?.packageScope){
    const delta=await client.repos.compareCommitsWithBasehead({owner:binding.owner,repo:binding.repo,basehead:project.packageScope.baseSha+'...'+testedHead,per_page:100});
    if(!delta.data.files?.length||delta.data.files.length>=300||delta.data.status!=='ahead'||delta.data.merge_base_commit.sha!==project.packageScope.baseSha)throw Error('Incomplete or divergent package delta');
    const paths=delta.data.files.flatMap(f=>[f.filename,...(f.previous_filename?[f.previous_filename]:[])]);
    if(paths.some(path=>!project.packageScope!.paths.some(prefix=>path===prefix||prefix.endsWith('/')&&path.startsWith(prefix))))throw Error('Package diff escaped delegated paths');
    packageDelta={baseSha:project.packageScope.baseSha,headSha:testedHead,changedFiles:paths.map(path=>({path}))};
  }
  const {data:after}=await client.pulls.get({owner:binding.owner,repo:binding.repo,pull_number:number});
  if(!after.draft||after.state!=='open'||after.merged||after.head.sha!==testedHead||after.base.sha!==pr.base.sha||after.head.repo?.full_name!==binding.fullName||after.base.repo.full_name!==binding.fullName)throw new Error('Draft changed while collecting immutable verification evidence');
  return{pullRequest:pr.html_url,draft:pr.draft,branch:pr.head.ref,observedHeadSha:pr.head.sha,testedHeadSha:testedHead,reviewedHeadSha:reviewedHead,baseSha:pr.base.sha,changedFiles,...(packageDelta?{packageDelta}:{}),...(project?{projectAcceptance:receipt.projectAcceptance}:{}),...(receipt.visualReview?{visualReview:receipt.visualReview}:{}),
    validation:{buildJob:build.html_url,conclusion:build.conclusion,excerpts,note:"Selected build-log excerpts, not the full log. The run passed its complete verification, and its independent reviewer read and passed the complete diff of reviewedHeadSha. patchUnavailable marks a patch left out of this record for its size only; the complete changed-file list is retained."}};
}

// Delivery is evidence from GitHub's deployment/status APIs, never a URL
// invented by a model or a successful local browser check.
export function verifiedPreviewUrl(raw: unknown, approvedOrigins: readonly string[] = []): string | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    const vercel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/i.test(url.hostname);
    const configured = approvedOrigins.some(origin => {
      try { const allowed = new URL(origin); return allowed.protocol === 'https:' && allowed.origin === origin && !allowed.username && !allowed.password && url.origin === allowed.origin; }
      catch { return false; }
    });
    return vercel || configured ? url.href : null;
  } catch { return null; }
}
// A Vercel deployment URL has a provider-assigned nine-character nonce.
// The owner config fixes project/team names and captures that nonce; branch,
// project and custom aliases are not delivery evidence even if they are HTTPS.
export function immutablePreviewUrl(raw:unknown,approvedOrigins:readonly string[]=[]):string|null{
 const safe=verifiedPreviewUrl(raw,approvedOrigins),rule=process.env.PROJECT_PREVIEW_HOST_PATTERN;if(!safe||!rule||!rule.startsWith('^')||!rule.endsWith('$'))return null;
 try{const u=new URL(safe),nonce=new RegExp(rule).exec(u.hostname)?.[1];return u.href===u.origin+'/'&&u.hostname.endsWith('.vercel.app')&&!u.hostname.includes('-git-')&&typeof nonce==='string'&&/^[a-z0-9]{9}$/.test(nonce)?safe:null;}catch{return null;}
}
export async function developmentPreview(task: AgentTask, project: ProjectAcceptanceBinding, approvedOrigins: readonly string[] = []) {
  const receipt = parseCompletionReceipt(task.external.receipt, task.repository_full_name ?? '', Number(task.external.issueNumber), Number((task.external.receipt as Record<string, unknown>)?.run_id), 'success', project);
  if (task.status !== 'ready' || receipt.outcome !== 'READY' || !receipt.tested_head_sha) throw Error('Head-bound project acceptance required before preview delivery');
  const client = github(), binding = await repository(task);
  // Recheck live PR identity/head; an old READY receipt cannot bless a changed PR.
  const { data: pr } = await client.pulls.get({ owner: binding.owner, repo: binding.repo, pull_number: Number(receipt.pr_url!.split('/').pop()) });
  if (pr.state !== 'open' || !pr.draft || pr.merged || pr.head.sha !== receipt.tested_head_sha || pr.head.repo?.full_name !== binding.fullName || pr.base.repo.full_name !== binding.fullName) throw Error('Preview draft no longer matches verified project head');
  const deployments = await client.repos.listDeployments({ owner: binding.owner, repo: binding.repo, sha: receipt.tested_head_sha, per_page: 20 });
  const previewDeadline=Date.now()+45000;
  for (const deployment of deployments.data) {
    if(Date.now()>=previewDeadline)break;
    if (deployment.creator?.login?.toLowerCase()!=='vercel[bot]' || deployment.sha !== receipt.tested_head_sha || deployment.production_environment !== false || !/^preview(?:\s|$|[-_/])/i.test(deployment.environment)) continue;
    const statuses = await client.repos.listDeploymentStatuses({ owner: binding.owner, repo: binding.repo, deployment_id: deployment.id, per_page: 1 });
    const status = statuses.data[0];
    const url = status?.state === 'success' && status.creator?.login?.toLowerCase()==='vercel[bot]' ? immutablePreviewUrl(status.environment_url, approvedOrigins) : null;
    if (url && (!status.environment || status.environment === deployment.environment)) {
      const { data: after } = await client.pulls.get({ owner: binding.owner, repo: binding.repo, pull_number: pr.number ?? Number(receipt.pr_url!.split('/').pop()) });
      if (after.state !== 'open' || !after.draft || after.merged || after.head.sha !== receipt.tested_head_sha || after.head.repo?.full_name !== binding.fullName || after.base.repo.full_name !== binding.fullName) throw Error('Preview draft changed during delivery verification');
      return { url, headSha: deployment.sha, deploymentId: deployment.id, statusId: status.id, provider:'vercel',immutable:true };
    }
  }
  return null;
}
