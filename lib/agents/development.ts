import {authenticateTask4aVerifierRelease} from '../../scripts/benchmark/task4a-verifier-release.mjs';
import {task4aVerifierReader,validateTask4aVerifierCheckpoint} from '../../scripts/benchmark/task4a-verifier-recovery.mjs';
import {authenticateTask4aFailedRun,loadTask4aLinkedDiagnostics} from '../../scripts/benchmark/task4a-failed-run-link.mjs';
import {encodeDeveloperHandoff,readDeveloperHandoff,classifyDeveloperDispatchAuthority,type DeveloperDispatchPayload} from '../../scripts/benchmark/developer-dispatch-contract.mjs';
import type {LifecycleSnapshot,LifecycleOffer,LifecycleLive,DeliveryCapacity,DeliveryStoredProposal,DeliveryContinued,FirstRunBaseline,DispatchStop,GrantedRuns} from '@/lib/projects/lifecycle-owner-types';
import deliveryPolicy from '@/config/delivery-policy.json';
import {LifecycleImpediment,DISPATCH_LOST_EVENT,databaseMessage,databaseCode,impedimentOf,offerImpediment,continuationImpediment,impedimentBacksOff,latestImpediment,impedimentText,fruitlessDispatchWait,samePosition,movedPosition,endsWithDeployment,DISPATCH_PAUSE_EVENT,RUN_EVIDENCE_PENDING,RELEASE_UNQUALIFIED,recordLifecycleImpediment,recordDispatchRefusal,recordDispatchPause,creditPause,recordCreditPause,type SavedPosition} from '@/lib/projects/delivery-impediments';
import {announceLiveProposal,awaitsAnnouncement,type AnnouncementDb} from '@/lib/projects/proposal-announcement';
import {deliveryUpkeepAction,firstRunCandidate,awaitsDispatchClaim,dispatchClaimedAt,claimedDispatchApproval,creditStop,sizedByAnotherPolicy} from '@/lib/projects/delivery-upkeep';
import {awaitsDecision,commitOnStandingAuthorization,projectStandingAuthorization,standingAuthorization,type StandingChecks,type StandingDb,type StandingRebuild} from '@/lib/projects/standing-authorization';
import {sealNativeProductionRuntime} from '../../scripts/benchmark/native-runtime-capsule.mjs';
import {encodeProviderExecutionHandoff,readProviderExecutionHandoff,providerExecutionRequestHash,type ProviderCheckpointRecovery} from '../../scripts/benchmark/provider-execution-handoff.mjs';
import {loadRecoveryDiagnostics,usableCompletedEvidence,validateRecoveryRecords,loadRetainedOrdinaryRecoveryDiagnostics,captureRecoveryEvidence,recordedRefs,unrecordedRunStart,artifactDigest,MAX_CHECKPOINT_REFS} from '../../scripts/benchmark/native-wip-recovery.mjs';
import {checkpointEvidenceStore} from '../../scripts/benchmark/native-checkpoint-evidence.mjs';
import {NATIVE_RUN_POLICY,NATIVE_STOP_KINDS,nativeStopContinuable,nativeCapacityFunctionAbsent} from '../../scripts/benchmark/native-run-policy.mjs';
import {lifecycleProposalFromSnapshot,deliveryProposalFromSnapshot} from '../../scripts/benchmark/lifecycle-owner-proposal.mjs';
import {loadFullBenchmarkBinding} from '../../scripts/benchmark/full-project-gate.mjs';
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
import { encodeNativeHandoff, readNativeHandoff } from '../../scripts/benchmark/native-dispatch-contract.mjs';
import { z } from "zod";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { agentRpc, readTask } from "./store";
import type { AgentTask } from "./policy";
import { PATCH_EVIDENCE_BYTES } from "@/lib/missions/development-package-evidence";
import {loadRetainedReviewSettlement,retainedReviewSource} from './retained-review';
import {authenticateNativePackageCleanBaseline,authenticateRetainedNativeCapacity,authenticateRetainedCapacityDispatch,inspectRejectedRetainedNativeCapacity} from './native-package-capacity-checkpoint';
import {retainedNativePackageLifecycleProposal,rejectedRetainedNativePackageLifecycleProposal,type NativePackageCapacity} from '@/lib/projects/native-package-resources';
export {loadRetainedReviewSettlement} from './retained-review';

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
  providerExecutionEvidence:z.object({failure:z.string().max(400),findings:z.string().max(3200),verification:z.string().max(3200),
    candidateHead:z.string().regex(/^[a-f0-9]{40}$/).nullable(),responses:z.number().int().nonnegative(),
    observedTokens:z.number().int().nonnegative(),unknownUsage:z.number().int().nonnegative()}).strict().optional(),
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
export async function authenticatedLifecycleCheckpoint(taskId:string,approvedContinuation?:string,failedRunLink?:Record<string,unknown>,failedVerifier=false){
 const task=await readTask(taskId),context=await getDevelopmentProjectContext(taskId);
 if(!context||!task.repository_full_name||!['blocked','dispatching'].includes(task.status))throw Error('A blocked original development task is required');
 const db=getSupabaseAdminClient(),client=github();
 const one=async(table:string,id:string)=>{const r=await db.from(table).select('*').eq('id',id).maybeSingle<Record<string,unknown>>();if(r.error||!r.data)throw Error('Required lifecycle evidence unavailable');return r.data;};
 const project=await one('work_projects',context.projectId);
 const snap=await db.rpc<LifecycleSnapshot>('benchmark_lifecycle_snapshot',{p_task:taskId});
 if(snap.error||!snap.data)throw Error('Authoritative lifecycle snapshot unavailable');
 if(approvedContinuation&&(snap.data.authorityKind!=='ordinary-developer'||snap.data.approvalId!==approvedContinuation))throw Error('Continuation approval changed');
 const runs=!failedRunLink&&!failedVerifier&&snap.data.authorityKind==='ordinary-developer'?await grantedRuns(taskId):null;
 if(!failedRunLink&&!failedVerifier&&snap.data.authorityKind==='ordinary-developer'){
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
 const authenticatedReader=failedVerifier?await task4aVerifierReader(reader):reader;
 // When the latest granted run left no usable record, the task stands at the checkpoint that run started from. The
 // record of the run that saved this checkpoint is then authenticated in its place, by the same rules.
 const unrecorded=unrecordedRunStart(task,runs),source=unrecorded?.task??task;
 // The artifact is used while it exists and kept durably; once it expired the stored copy is verified instead.
 const {record,diagnostics,completedEvidence}=await (failedRunLink?loadTask4aLinkedDiagnostics({task,evidence:failedRunLink,github:reader}):loadRecoveryDiagnostics({task:source,repository:task.repository_full_name,github:authenticatedReader,evidence:checkpointEvidenceStore(db,{write:true})}))
  .then(loaded=>({...loaded,completedEvidence:loaded.record&&usableCompletedEvidence(loaded.record,loaded.diagnostics)})).catch(error=>{
   // What the latest granted run left cannot be used. Until the database has recorded that, the run may only be late.
   if(!unrecorded&&runs?.latest?.runId&&runs.latest.recorded===false&&/^NATIVE_WIP_RECOVERY_DENIED: /.test(error instanceof Error?error.message:''))
    throw new LifecycleImpediment(RUN_EVIDENCE_PENDING,{runId:runs.latest.runId});
   throw error;
  });
 if(!record)throw Error('Authenticated checkpoint required');
 await validateRecoveryRecords({record,completedEvidence,task,context,project,
  trialId:snap.data.snapshot.approval.trial_id,authorityKind:snap.data.authorityKind,accountId:snap.data.accountId,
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
 if(claimed===null||task.external.verificationSince||task.external.providerExecutionRelease||task.external.checkpointRecoveryAuthorizationId)return null;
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

// A capacity-denied package can have paid, settled work but no changed source.
// Authenticate that distinct state through the existing trusted diagnostics
// loader; it must never be represented as a fabricated WIP commit.
export async function authenticatedNativePackageCapacityCheckpoint(taskId:string,approvedContinuation?:string,inspectEligibility=false){
 if(inspectEligibility&&approvedContinuation)throw Error('Selected native package continuation requires strict authentication');
 const task=await readTask(taskId),context=await getDevelopmentProjectContext(taskId);
 if(!context||!task.repository_full_name)throw Error('Original native package context unavailable');
 const db=getSupabaseAdminClient(),client=github(),key=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
 // A run that left no usable record holds nothing a package correction could start from: in a covered project the manager
 // decides without one.
 if(inspectEligibility&&(await grantedRuns(taskId))?.latest?.withoutRecord&&(await db.rpc<boolean>('project_usage_metered',{p_project:context.projectId})).data===true)return null;
 if(!key||key.length<32)throw Error('Native package handoff authentication unavailable');
 const snap=await db.rpc<LifecycleSnapshot>('benchmark_lifecycle_snapshot',{p_task:taskId});
 if(snap.error||!snap.data||snap.data.authorityKind!=='ordinary-developer')throw Error('Authoritative native package snapshot unavailable');
 const latest=snap.data.snapshot.approval as Record<string,unknown>;
 let priorApproval:Record<string,unknown>|undefined;
 if(approvedContinuation){
  const authority=latest.developer_authority as {packageResourceAmendment?:{version?:unknown};checkpoint?:{kind?:unknown}}|undefined;
  if(latest.id!==approvedContinuation||snap.data.approvalId!==approvedContinuation||typeof latest.previous_developer_approval_id!=='string'
   ||authority?.packageResourceAmendment?.version!=='ordinary-package-native-capacity-v1'||authority.checkpoint?.kind!=='authenticated-clean-baseline')
   throw Error('Exact package capacity successor required');
  const previous=await db.from('benchmark_native_spending_approvals').select('*').eq('id',latest.previous_developer_approval_id).maybeSingle<Record<string,unknown>>();
  if(previous.error||!previous.data)throw Error('Original native package approval unavailable');priorApproval=previous.data;
 }
 const [calls,events]=await Promise.all([
  db.from('mission_calls').select('*').eq('job_id',taskId).order('id',{ascending:true}).limit(2000).returns<Record<string,unknown>>(),
  db.from('project_events').select('id,project_id,event,data,created_at').eq('project_id',context.projectId).eq('event','developer_native_dispatch_claimed').order('id',{ascending:true}).limit(2000).returns<Record<string,unknown>>()
 ]);
 if(calls.error||events.error||!calls.data||!events.data||calls.data.length>=2000||events.data.length>=2000)throw Error('Complete native package source receipts unavailable');
 const [owner,repo]=task.repository_full_name.split('/'),repository=task.repository_full_name;
 const evidence=await authenticateNativePackageCleanBaseline({intent:'ordinary-package-capacity-correction',task,context,
  snapshot:snap.data,priorApproval,missionCalls:calls.data,dispatchEvents:events.data,handoffKey:key,
  github:async(path,binary=false)=>{
   if(!path.startsWith('/repos/'+repository+'/actions/'))throw Error('Native package recovery endpoint rejected');
   const result=await client.request('GET '+path);
   return binary?(typeof result.data==='string'?Buffer.from(result.data):Buffer.from(result.data as ArrayBuffer)):result.data;
  },
  listWipRefs:async()=>(await client.git.listMatchingRefs({owner,repo,ref:'tags/katie-wip/'+taskId+'/'})).data,
  readCommit:async sha=>(await client.git.getCommit({owner,repo,commit_sha:sha})).data,
  readIssue:async issue=>(await client.issues.get({owner,repo,issue_number:issue})).data,
 },inspectEligibility);
 return evidence?{...evidence,snapshot:snap.data}:null;
}

// Shared read-only source; only the explicit rejected inspection supplies the additional RPC argument.
async function readRetainedNativePackageInspection(ownerId:string,taskId:string,failedManagerAssignmentId:string,packageId:string,rejected=false){
 const task=await readTask(taskId),context=await getDevelopmentProjectContext(taskId);
 if(!context||task.status!=='blocked'||task.repository_full_name!=='mfackrell/katie')throw Error('Original retained development context unavailable');
 const db=getSupabaseAdminClient(),client=github(),key=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
 if(!key||key.length<32)throw Error('Native package handoff authentication unavailable');
 const inspect=()=>db.rpc<{source:Record<string,unknown>;capacity:NativePackageCapacity;lifecycle:LifecycleSnapshot}>('project_retained_wip_capacity_inspect',{
  p_owner:ownerId,p_task:taskId,p_job:failedManagerAssignmentId,p_package:packageId,
  ...(rejected?{p_inspection:'rejected-checkpoint-inspection'}:{})
 });
 const initial=await inspect(),position=initial.data;
 if(initial.error||!position||position.lifecycle.authorityKind!=='ordinary-developer'||
  position.lifecycle.ownerId!==ownerId||position.source.taskId!==taskId||position.source.projectId!==context.projectId||
  position.source.assignmentId!==failedManagerAssignmentId||position.source.packageId!==packageId||
  position.capacity.taskId!==taskId||position.capacity.packageId!==packageId||
  position.capacity.approvalId!==position.lifecycle.approvalId||
  (rejected?position.source.inspectionKind!=='rejected-checkpoint-inspection':position.source.inspectionKind!==undefined))throw Error('Authoritative retained capacity inspection unavailable');
 const readHistory=async()=>{
 const [calls,events,approvals]=await Promise.all([
  db.from('mission_calls').select('*').eq('job_id',taskId).order('id',{ascending:true}).limit(2000).returns<Record<string,unknown>>(),
  db.from('project_events').select('id,project_id,event,data,created_at').eq('project_id',context.projectId).eq('event','developer_native_dispatch_claimed').order('id',{ascending:true}).limit(2000).returns<Record<string,unknown>>(),
  db.from('benchmark_native_spending_approvals').select('*').eq('task_id',taskId).eq('project_id',context.projectId).order('id',{ascending:true}).limit(101).returns<Record<string,unknown>>()
 ]);
 if(calls.error||events.error||approvals.error||!calls.data||!events.data||!approvals.data||
  calls.data.length>=2000||events.data.length>=2000||approvals.data.length>100)throw Error('Complete retained native history unavailable');
 return {historicalApprovals:approvals.data,missionCalls:calls.data,dispatchEvents:events.data};
 };
 const [owner,repo]=task.repository_full_name.split('/'),repository=task.repository_full_name;
 const input={task,context,snapshot:position.lifecycle,handoffKey:key,
  github:async(path:string,binary=false)=>{
   if(!path.startsWith('/repos/'+repository+'/actions/'))throw Error('Retained native recovery endpoint rejected');
   const result=await client.request('GET '+path);
   return binary?(typeof result.data==='string'?Buffer.from(result.data):Buffer.from(result.data as ArrayBuffer)):result.data;
  },
  listWipRefs:async()=>(await client.git.listMatchingRefs({owner,repo,ref:'tags/katie-wip/'+taskId+'/'})).data,
  readCommit:async(sha:string)=>(await client.git.getCommit({owner,repo,commit_sha:sha})).data,
  readIssue:async(issue:number)=>(await client.issues.get({owner,repo,issue_number:issue})).data
 };
 const recheck=async()=>{
  const rechecked=await inspect();
  if(rechecked.error||!rechecked.data||digest(rechecked.data)!==digest(position))throw Error('Retained native capacity source changed during authentication');
 };
 const readOwnerHistory=async(approvals:Record<string,unknown>[])=>{
  const ids=[...new Set(approvals.flatMap(a=>typeof a.developer_proposal_id==='string'?[a.developer_proposal_id]:[]))];
  if(!ids.length||ids.length>100)throw Error('Complete retained owner history unavailable');
  const [offers,decisions]=await Promise.all([
   db.from('benchmark_lifecycle_proposals').select('*').eq('task_id',taskId).eq('project_id',context.projectId).eq('owner_id',ownerId).in('id',ids).order('id',{ascending:true}).limit(101).returns<Record<string,unknown>>(),
   db.from('benchmark_lifecycle_decisions').select('*').eq('owner_id',ownerId).in('proposal_id',ids).order('proposal_id',{ascending:true}).limit(101).returns<Record<string,unknown>>()
  ]);
  if(offers.error||decisions.error||!offers.data||!decisions.data||offers.data.length>100||decisions.data.length>100)
   throw Error('Complete retained owner history unavailable');
  return {historicalOffers:offers.data,historicalDecisions:decisions.data};
 };
 return {position,input,readHistory,readOwnerHistory,recheck};
}

// Existing strict owner reader: the rejected mode is never passed by this
// path, and its authenticated-clean-baseline checkpoint shape is unchanged.
export async function authenticatedRetainedNativePackageCapacity(ownerId:string,taskId:string,failedManagerAssignmentId:string,packageId:string){
 const reader=await readRetainedNativePackageInspection(ownerId,taskId,failedManagerAssignmentId,packageId);
 const {position}=reader;
 const evidence=await authenticateRetainedNativeCapacity({intent:'ordinary-retained-wip-capacity-correction',...reader.input,...await reader.readHistory()});
 await reader.recheck();
 if(evidence.latestFailure.approvalId!==position.capacity.approvalId||
  evidence.latestFailure.runId!==position.capacity.failedRunId||
  evidence.latestFailure.settledTokens!==position.capacity.usage.nativeTokens)throw Error('Retained capacity receipts and delegated accounting differ');
 return {source:position.source,capacity:position.capacity,lifecycle:position.lifecycle,
  checkpoint:{kind:evidence.kind,version:evidence.version,retainedWip:evidence.retainedWip,
   retainedDiagnosticsDigest:evidence.retainedDiagnosticsDigest,latestFailure:evidence.latestFailure,
   capacitySourceStateHash:position.capacity.sourceStateHash}};
}

// Explicit server-owned rejected-state inspection. The caller must establish
// the authenticated owner. No offer, grant, decision or dispatch is returned.
export async function authenticatedRejectedRetainedNativePackageInspection(ownerId:string,taskId:string,failedManagerAssignmentId:string,packageId:string){
 const reader=await readRetainedNativePackageInspection(ownerId,taskId,failedManagerAssignmentId,packageId,true);
 const {position}=reader;
 const history=await reader.readHistory(),ownerHistory=await reader.readOwnerHistory(history.historicalApprovals);
 const evidence=await inspectRejectedRetainedNativeCapacity({intent:'ordinary-retained-rejected-checkpoint-inspection',packageId,
  ...reader.input,...history,...ownerHistory});
 const again=await reader.readHistory(),againOwner=await reader.readOwnerHistory(again.historicalApprovals);
 if(digest(again)!==digest(history)||digest(againOwner)!==digest(ownerHistory))throw Error('Retained native history changed during authentication');
 await reader.recheck();
 // The SQL delegated charge can include other admissions under the same
 // contract. It must not understate the authenticated native receipt charge.
 const conservativeNativeTokens=history.missionCalls.reduce((sum,call)=>sum+Math.max(Number(call.reserved_tokens),Number(call.actual_tokens)),0);
 if(evidence.latestFailure.approvalId!==position.capacity.approvalId||
  evidence.latestFailure.accountId!==position.capacity.accountId||evidence.latestFailure.scopeHash!==position.capacity.scopeHash||
  evidence.latestFailure.runId!==String(position.capacity.failedRunId)||
  evidence.latestFailure.settledTokens!==position.capacity.usage.nativeTokens||
  history.missionCalls.length!==position.capacity.usage.calls||
  !Number.isSafeInteger(conservativeNativeTokens)||conservativeNativeTokens>position.capacity.usage.smartTokens)
  throw Error('Rejected retained capacity receipts and delegated accounting differ');
 return {source:position.source,capacity:position.capacity,lifecycle:position.lifecycle,evidence,conservativeNativeTokens,
  checkpoint:{kind:'authenticated-retained-wip-capacity' as const,version:1 as const,retainedWip:evidence.retainedWip,
   retainedDiagnosticsDigest:evidence.retainedDiagnosticsDigest,latestFailure:evidence.latestFailure,lineage:evidence.lineage,
   capacitySourceStateHash:position.capacity.sourceStateHash}};
}

// Recheck the actual owner-approved successor using the current running
// original task binding and the two immutable historical sources.
async function authenticatedRetainedDispatch(taskId:string,approvalId:string,release:string){
 const task=await readTask(taskId),context=await getDevelopmentProjectContext(taskId);
 if(!context||task.repository_full_name!=='mfackrell/katie'||task.status!=='dispatching')throw Error('Retained successor task unavailable');
 const db=getSupabaseAdminClient(),client=github(),key=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
 if(!key||key.length<32)throw Error('Retained successor handoff unavailable');
 const inspect=()=>db.rpc<LifecycleSnapshot>('benchmark_lifecycle_snapshot',{p_task:taskId});
 const initial=await inspect(),snapshot=initial.data;
 if(initial.error||!snapshot||snapshot.authorityKind!=='ordinary-developer'||snapshot.approvalId!==approvalId)throw Error('Retained successor snapshot unavailable');
 const offerId=task.external.lifecycleProposalId;
 if(typeof offerId!=='string'||!offerId)throw Error('Retained owner proposal unavailable');
 const [calls,events,approvals,offer,decision,window]=await Promise.all([
  db.from('mission_calls').select('*').eq('job_id',taskId).order('id',{ascending:true}).limit(2000).returns<Record<string,unknown>>(),
  db.from('project_events').select('id,project_id,event,data,created_at').eq('project_id',context.projectId).eq('event','developer_native_dispatch_claimed').order('id',{ascending:true}).limit(2000).returns<Record<string,unknown>>(),
  db.from('benchmark_native_spending_approvals').select('*').eq('task_id',taskId).eq('project_id',context.projectId).order('id',{ascending:true}).limit(101).returns<Record<string,unknown>>(),
  db.from('benchmark_lifecycle_proposals').select('*').eq('id',offerId).maybeSingle<Record<string,unknown>>(),
  db.from('benchmark_lifecycle_decisions').select('*').eq('proposal_id',offerId).maybeSingle<Record<string,unknown>>(),
  db.from('project_execution_windows').select('*').eq('id',approvalId).maybeSingle<Record<string,unknown>>()
 ]);
 if(calls.error||events.error||approvals.error||offer.error||decision.error||window.error||!calls.data||!events.data||!approvals.data||
  !offer.data||!decision.data||calls.data.length>=2000||events.data.length>=2000||approvals.data.length>100)
  throw Error('Complete retained owner decision and history unavailable');
 const repository=task.repository_full_name,[owner,repo]=repository.split('/');
 let ownerHistory:{historicalOffers:Record<string,unknown>[];historicalDecisions:Record<string,unknown>[]}|undefined;
 if(((offer.data.checkpoint as {latestFailure?:{kind?:string}}|undefined)?.latestFailure)?.kind==='authenticated-rejected-checkpoint'){
  const ids=[...new Set(approvals.data.flatMap(a=>typeof a.developer_proposal_id==='string'?[a.developer_proposal_id]:[]))];
  if(!ids.length||ids.length>100)throw Error('Complete retained successor owner history unavailable');
  const [offers,decisions]=await Promise.all([
   db.from('benchmark_lifecycle_proposals').select('*').eq('task_id',taskId).eq('project_id',context.projectId).eq('owner_id',snapshot.ownerId).in('id',ids).order('id',{ascending:true}).limit(101).returns<Record<string,unknown>>(),
   db.from('benchmark_lifecycle_decisions').select('*').eq('owner_id',snapshot.ownerId).in('proposal_id',ids).order('proposal_id',{ascending:true}).limit(101).returns<Record<string,unknown>>()
  ]);
  if(offers.error||decisions.error||offers.data?.length!==ids.length||decisions.data?.length!==ids.length)throw Error('Complete retained successor owner history unavailable');
  ownerHistory={historicalOffers:offers.data,historicalDecisions:decisions.data};
 }
 const evidence=await authenticateRetainedCapacityDispatch({intent:'ordinary-retained-wip-capacity-correction',task,context,
  snapshot,historicalApprovals:approvals.data,missionCalls:calls.data,dispatchEvents:events.data,handoffKey:key,executionWindow:window.data??undefined,...ownerHistory,
  github:async(path,binary=false)=>{
   if(!path.startsWith('/repos/'+repository+'/actions/'))throw Error('Retained native recovery endpoint rejected');
   const result=await client.request('GET '+path);
   return binary?(typeof result.data==='string'?Buffer.from(result.data):Buffer.from(result.data as ArrayBuffer)):result.data;
  },
  listWipRefs:async()=>(await client.git.listMatchingRefs({owner,repo,ref:'tags/katie-wip/'+taskId+'/'})).data,
  readCommit:async sha=>(await client.git.getCommit({owner,repo,commit_sha:sha})).data,
  readIssue:async issue=>(await client.issues.get({owner,repo,issue_number:issue})).data
 },offer.data,decision.data,release);
 const rechecked=await inspect();
 if(rechecked.error||!rechecked.data||digest(rechecked.data)!==digest(snapshot))throw Error('Retained successor source changed during authentication');
 return evidence;
}

// One explicitly commissioned, proposed allocation. This is a server-side
// plan for the retained package, not a new grant or a general default.
// The reusable proof, proposal builder and locked SQL independently validate
// the live state; any drift requires a newly reconciled plan, not auto-sizing.
export async function prepareRetainedNativeOwnerProposal(ownerId:string,taskId:string){
 if(taskId!=='1801a8de-17d4-4707-a0d8-de22cc98cd0c')throw Error('No commissioned retained resource plan for this task');
 const original=await readTask(taskId),packageId='a5a5b658-8170-4a20-a56e-92f8c37c6b9e';
 const failedRun=String((original.external.receipt as {run_id?:unknown}|undefined)?.run_id);
 if(failedRun==='47856811505'){
  const jobId='c3c0c121-b2d3-4895-96c0-ff25a5303175';
  const {source,capacity,lifecycle,checkpoint}=await authenticatedRejectedRetainedNativePackageInspection(ownerId,taskId,jobId,packageId);
  if(source.projectId!=='5af9f23a-4746-475b-a7f4-87f19fb9e20a'||source.sourceMissionId!=='35dfc06b-13c2-4011-be1c-32a722074b18'||
   source.missionId!=='b40ee140-3c8b-4a29-8e0c-2b67036b11c6'||checkpoint.retainedWip.checkpointSha!=='c59c6501c6b455caf589600b7b909afea2da709b'||
   checkpoint.latestFailure.runId!==failedRun||checkpoint.latestFailure.approvalId!=='2ca9cca8-9cc4-4664-8169-b94d032b1ae5')
   throw Error('Commissioned rejected retained task changed');
  const proposal=rejectedRetainedNativePackageLifecycleProposal(lifecycle,capacity,checkpoint);
  if(!await qualifiedOrdinaryDevelopmentRelease())throw Error('Canonical production release unavailable');
  const saved=await getSupabaseAdminClient().rpc<LifecycleOffer>('project_retained_wip_offer',{p_owner:ownerId,p_task:taskId,p_job:jobId,p_package:packageId,p_proposal:proposal,p_checkpoint:checkpoint});
  if(saved.error||!saved.data)throw Error('Retained proposal changed before it could be saved');
  return {state:'pending',offer:saved.data};
 }
 const jobId='31b84740-d49b-449a-866c-7c1ec19135f3';
 const evidence=await authenticatedRetainedNativePackageCapacity(ownerId,taskId,jobId,packageId);
 const {source,capacity,lifecycle,checkpoint}=evidence;
 const pos=lifecycle.position;
 if(!capacity.window||capacity.window.minimumSeconds!==30600||capacity.window.durationSeconds!==86400)throw Error('Retained execution estimate or prior window changed');
 if(source.projectId!=='5af9f23a-4746-475b-a7f4-87f19fb9e20a'||
  source.sourceMissionId!=='35dfc06b-13c2-4011-be1c-32a722074b18'||
  source.missionId!=='476b0361-25b1-4ae4-9176-19dffaf5bbee'||
  checkpoint.retainedWip.checkpointSha!=='c59c6501c6b455caf589600b7b909afea2da709b'||
  checkpoint.latestFailure.baselineSha!=='7b0a415189ffd849bbaa645ce1bea499693bee94'||
  capacity.failedRunId!=='47674797391'||capacity.usage.nativeTokens!==94788||
  capacity.usage.smartTokens!==131063||capacity.usage.calls!==8||
  capacity.current.developmentTokens!==145000||capacity.bounds.maxDevelopmentTokens!==455902||
  capacity.bounds.maxPackageTokens!==515902||pos.committedMicrousd!=='223274'||
  pos.outstandingMicrousd!=='0'||pos.expiresAt!==Date.parse('2026-12-07T16:43:30.497Z')||
  checkpoint.latestFailure.admission.reservationTokens!==18885||
  capacity.pricing.rateMicrousdPerToken!==14||capacity.pricing.maxCeilingMicrousd!==9000000||
  capacity.pricing.perCallMicrousd!==1680000)
  throw Error('Commissioned retained capacity position changed; reconcile before presenting an offer');
 const proposal=retainedNativePackageLifecycleProposal(lifecycle,capacity,checkpoint,{
  previousContractHash:capacity.developmentContractHash,previousPackageHash:capacity.packageContractHash,
  developmentTokens:450000,developmentCalls:24,packageTokens:510000,
  reason:'Bounded remaining implementation, review, repair and final-review plan based on authenticated request reservations; no completion guarantee.'
 },{implementation:5,initialReview:3,repair:2,finalReview:3,flexibleCalls:3});
 const plan=(proposal.evidence[0] as {plan:{maxReservation:number;contingencyTokens:number}}).plan;
 if(proposal.proposed.cumulativeTokens!==570000||proposal.proposed.developmentTokens!==510000||
  proposal.proposed.developmentCalls!==28||proposal.proposed.windowStartsAt!=='authenticated_commit'||proposal.proposed.durationSeconds!==86400||proposal.proposed.completionTokens!==60000||
  proposal.proposed.completionCalls!==4||proposal.proposed.assessmentTokens!==60000||
  proposal.proposed.assessmentCalls!==4||proposal.proposed.ceilingMicrousd!=='7980000'||
  proposal.conservativeIncrementalMicrousd!=='7756726'||plan.maxReservation!==21198||plan.contingencyTokens!==43363)
  throw Error('Reconciled retained proposal differs from the commissioned terms');
 if(!await qualifiedOrdinaryDevelopmentRelease())throw Error('Canonical production release unavailable');
 const saved=await getSupabaseAdminClient().rpc<LifecycleOffer>('project_retained_wip_offer',{
  p_owner:ownerId,p_task:taskId,p_job:jobId,p_package:packageId,p_proposal:proposal,p_checkpoint:checkpoint
 });
 if(saved.error||!saved.data)throw Error('Retained proposal changed before it could be saved');
 return {state:'pending',offer:saved.data};
}

// Read-only dual-run proof. Never rewrites the authoritative latest receipt.
export async function authenticatedTask4aReplacementCheckpoint(){
 const task=await readTask('d0e41ff5-149e-4319-9e65-dcc605fb75da');
 const client=github();
 const evidence=await authenticateTask4aFailedRun({task,github:async(path:string,binary=false)=>{
  const r=await client.request('GET '+path);
  return binary?Buffer.from(r.data as ArrayBuffer):r.data;
 }});
 const saved=await authenticatedLifecycleCheckpoint(task.id,'d1f7d69c-850f-4ce4-88de-a70d4222e157',evidence);
 if(saved.record.checkpointSha!=='8e53ce01693303fc50daf5da1567e93e725f9b2d'||
    String(saved.record.runId)!=='42102615797'||
    saved.checkpoint.releaseSha!=='d530aa94dd8d9c2bc442b43b324ace312d0d62b9')
  throw Error('Original dual-run WIP proof changed');
 return {...saved,evidence:{...evidence,checkpointDigest:digest(saved.checkpoint)}};
}

// Original task UUID and public Git commit IDs; these are identifiers, not credentials.
const TASK4A_ORIGINAL_TASK_ID = 'd0e41ff5-149e-4319-9e65-dcc605fb75da';
const TASK4A_SAVED_WIP_COMMIT = '2667a81d4f18452e9ca59498c8805670b04cfe47';
const TASK4A_SOURCE_COMMIT = '3c148a4ea9a2f8bee9d35b7e430eee0f66ff58a0';
export async function authenticatedTask4aCapacityCheckpoint(approvedContinuation?:string){
 const e=await authenticatedLifecycleCheckpoint(TASK4A_ORIGINAL_TASK_ID,approvedContinuation);
 if(e.record.checkpointSha!==TASK4A_SAVED_WIP_COMMIT||e.checkpoint.releaseSha!==TASK4A_SOURCE_COMMIT)throw Error('Latest Task 4A checkpoint changed');
 const runs=await github().actions.listWorkflowRuns({owner:'mfackrell',repo:'katie',workflow_id:'autonomous-development.yml',created:'>=2026-11-07T19:20:08Z',per_page:100});
 if(runs.data.total_count!==1||runs.data.workflow_runs.length!==1||runs.data.workflow_runs[0].id!==42405698589)
  throw Error('Additional or ambiguous original execution history');
 return e;
}

// The final successor authenticates the latest settled run, never the older
// capacity checkpoint or an unverified Git tag.
export async function authenticatedTask4aFinalCheckpoint(approvedContinuation?:string){
 const e=await authenticatedLifecycleCheckpoint(TASK4A_ORIGINAL_TASK_ID,approvedContinuation);
 if(e.record.checkpointSha!=='d2610d94289a0ba5aafcaa60598cae7c21507cfe'||
  String(e.record.runId)!=='42443455661'||e.record.approvalId!=='ac443164-faf7-45be-96f1-cc93dfc85346'||
  e.checkpoint.releaseSha!=='c6320a8ec39c9a3749d2d3bc3b50f11e9368e5ed'||
  e.record.sourceTreeSha!=='26869fb977fd29b4f96652b9de3d47e0f0e0ffeb')throw Error('Final Task 4A checkpoint changed');
 return e;
}
export async function authenticatedTask4aVerifierCheckpoint(approvedContinuation?:string){
 const e=await authenticatedLifecycleCheckpoint(TASK4A_ORIGINAL_TASK_ID,approvedContinuation,undefined,true);
 const proof=validateTask4aVerifierCheckpoint(e.record,e.diagnostics);
 return {...e,checkpoint:{...e.checkpoint,...proof}};
}
export async function dispatchTask4aVerifierOnce(){return dispatchOrdinaryNativeDevelopment(TASK4A_ORIGINAL_TASK_ID,false,true,true,true);}

export async function dispatchTask4aFinalOnce(){return dispatchOrdinaryNativeDevelopment('d0e41ff5-149e-4319-9e65-dcc605fb75da',false,true,true);}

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
// How many of a task's newest dispatch claims decide how long it waits; the wait reaches its maximum well before.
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
 const summary={inspected:0,acted:0};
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
   if(looks++<limits.maxActionsPerPass)try{if(await recoverEndedRun(await readTask(task.id)))summary.acted++;}
   catch(error){console.warn('[Delivery upkeep] Ended run check failed',error instanceof Error?error.message:'Unknown failure');}
   continue;
  }
  if(checks>=limits.maxActionsPerPass)continue;
  checks++;summary.inspected++;
  try{if(await recoverLostDispatch(named.data,await readTask(task.id)))summary.acted++;}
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
 // The recorded dispatch claims of a task and what came of each decide how long it waits. An unread history is
 // neither "wait" nor "go on": the pass leaves the task alone.
 const dispatchPause=async(task:{id:string;external:unknown},projectId:string)=>{
  const history=(event:string)=>db.from('project_events').select('data,created_at').eq('project_id',projectId).eq('event',event)
   .eq('data->>taskId',task.id).order('created_at',{ascending:false}).limit(DISPATCH_CLAIMS_READ).returns<{data:{approvalId?:unknown;releaseSha?:unknown;runs?:unknown};created_at:string}>();
  const [claims,losses,pauses]=await Promise.all([history('developer_native_dispatch_claimed'),history(DISPATCH_LOST_EVENT),history(DISPATCH_PAUSE_EVENT)]);
  if(claims.error||losses.error||pauses.error){console.warn('[Delivery upkeep] Dispatch history could not be read');return Infinity;}
  const own=(approvals.data??[]).filter(approval=>approval.task_id===task.id);
  const row=(claims.data??[]).map(claim=>{
   // A claim whose approval was not read ends the row, like a run that brought the task forward.
   const index=own.findIndex(approval=>approval.id===claim.data.approvalId),approval=own[index],next=own[index-1];
   // A granted run is measured by the position the next approval starts from. What the latest one left behind is not
   // known yet (null), whatever stopped it.
   const fruitless=Boolean(approval)&&(approval.consumed_at===null||(next?samePosition(next,approval):null));
   return {claimedAt:Date.parse(claim.created_at),releaseSha:typeof claim.data.releaseSha==='string'?claim.data.releaseSha:null,fruitless,
    ran:!(losses.data??[]).some(loss=>loss.data.approvalId===claim.data.approvalId&&loss.data.runs===0)};
  }),wait=fruitlessDispatchWait(row,process.env.VERCEL_GIT_COMMIT_SHA??null,Date.now());
  // Before a wait after a granted run begins, the position that run left is read once. When it is another one than the
  // run started from, the run brought the task forward and nothing waits.
  const latest=own.find(approval=>approval.id===claims.data?.[0]?.data.approvalId);
  if(!(wait>0)||row[0].fruitless!==null||!latest||(pauses.data??[]).some(pause=>pause.data.approvalId===latest.id))return wait;
  summary.acted++;
  return movedPosition(latest,await stoppedPosition(task.id).catch(()=>null))?0:wait;
 };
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
  // What follows a dispatch that left the task where it was waits longer each time in a row. The wait is recorded
  // once with the time of the next attempt, so that it can be told from a task nobody continues.
  const ended=task.status==='blocked'?claimedDispatchApproval(task.external):null,credit=ended===null?null:creditStop(task.external);
  // An account that cannot pay refuses every run the same way: nothing is dispatched until it can, and then at once.
  if(credit!==null&&await creditStillMissing(task,authority.project_id,ended!,credit).catch(error=>{console.warn('[Delivery upkeep] Provider credit could not be checked',error instanceof Error?error.message:'Unknown failure');return true;}))continue;
  const wait=ended===null||credit!==null?0:await dispatchPause(task,authority.project_id);
  if(wait>0){
   if(Number.isFinite(wait))await recordDispatchPause({taskId:task.id,projectId:authority.project_id,approvalId:ended!,nextAttemptAt:new Date(Date.now()+wait).toISOString()});
   continue;
  }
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
     await commitOnStandingAuthorization(db as unknown as StandingDb,standingChecks,authority.owner_id,live);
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
    await commitOnStandingAuthorization(db as unknown as StandingDb,standingChecks,authority.owner_id,fresh.data);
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
// The original issue, task and implementation are reused. A durable single
// dispatch claim precedes the external write; uncertain acceptance never retries.
export async function dispatchProviderCheckpointRecovery(task:AgentTask,project:Context,lease:string){
 if(task.status!=='dispatching'||!task.external.checkpointRecoveryAuthorizationId||task.external.checkpointRecoveryDispatchClaimedAt)return task;
 const release=process.env.VERCEL_GIT_COMMIT_SHA,key=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
 if(process.env.VERCEL_ENV!=='production'||!release||!key||process.env.KATIE_NATIVE_BENCHMARK_DISPATCH!=='enabled')throw Error('Live signed checkpoint dispatcher unavailable');
 const offer=await agentRpc<{proof:ProviderCheckpointRecovery;cutoff:string;priorRelease:string;issueNumber:number}>('project_org_package_checkpoint_dispatch_offer',{p_task:task.id,p_lease:lease,p_release:release});
 if(offer.proof.authorizationId!==task.external.checkpointRecoveryAuthorizationId||offer.issueNumber!==Number(task.external.issueNumber)||offer.proof.priorRunId!==String((task.external.receipt as {run_id?:number}|undefined)?.run_id))throw Error('Exact original dispatch checkpoint required');
 const client=github(),binding=await repository(task);
 const [user,repo,issue,run]=await Promise.all([client.users.getAuthenticated(),client.repos.get(binding),client.issues.get({...binding,issue_number:offer.issueNumber}),client.actions.getWorkflowRun({...binding,run_id:Number(offer.proof.priorRunId)})]);
 if(user.data.type!=='User'||repo.data.owner.type!=='User'||user.data.login.toLowerCase()!==repo.data.owner.login.toLowerCase()||issue.data.user?.login!==repo.data.owner.login||
  run.data.status!=='completed'||run.data.conclusion!=='failure'||run.data.head_sha!==offer.priorRelease||run.data.path!=='.github/workflows/autonomous-development.yml'||run.data.head_branch!=='main'||run.data.repository.full_name!==binding.fullName||run.data.head_repository?.full_name!==binding.fullName)throw Error('Original owner-authored failed workflow identity changed');
 const oldBody=unpackDevelopmentRequest(issue.data.body??'');
 const originalDispatchTime=Date.parse(String(task.external.dispatchStartedAt));if(!Number.isFinite(originalDispatchTime))throw Error('Original dispatch time unavailable');
 const prior=readProviderExecutionHandoff(oldBody,key,originalDispatchTime);
 const header=oldBody.match(/<!-- katie-native-provider:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/);
 if(!header||prior.recovery||prior.taskId!==task.id||prior.projectId!==project.projectId||prior.scopeHash!==project.scopeHash||prior.contractHash!==project.contractHash||prior.baselineSha!==project.baselineSha||prior.releaseSha!==offer.priorRelease)throw Error('Original authenticated request changed');
 const request=oldBody.slice(oldBody.indexOf(header[0])+header[0].length).trim();
 if(providerExecutionRequestHash(request)!==prior.requestHash)throw Error('Original request digest changed');
 const proof={authorityKind:'provider-execution' as const,taskId:task.id,projectId:project.projectId,scopeHash:project.scopeHash,contractHash:project.contractHash,baselineSha:project.baselineSha,releaseSha:release,requestHash:prior.requestHash,expiresAt:Math.min(Date.now()+30*60*1000,Date.parse(offer.cutoff)),recovery:offer.proof};
 const capsule=sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',proof,key);
 const body=packDevelopmentRequest(marker(task)+'\n\n'+encodeProviderExecutionHandoff({...proof,productionRuntime:capsule},key)+'\n\n'+request,marker(task));
 const claimed=await agentRpc<AgentTask|false>('project_org_package_checkpoint_claim_dispatch',{p_task:task.id,p_lease:lease,p_authorization:offer.proof.authorizationId,p_release:release});
 if(!claimed)return readTask(task.id);
 try{
  await client.issues.update({...binding,issue_number:offer.issueNumber,body});
  await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(offer.issueNumber)}});
  return await save(claimed,'submitted','Owner-authorized final-review-only continuation dispatched.',claimed.external,lease);
 }catch{
  // A dispatch may have been accepted. The single claim remains consumed;
  // reconciliation, not another dispatch, is the only permitted next action.
  return readTask(task.id);
 }
}

export async function dispatchDevelopment(task: AgentTask, project?: Context, assignmentLease?:string) {
  if (task.status !== "dispatching") return task;
  if(task.external.attempted)return readTask(task.id);
  const persist=(current:AgentTask,status:string,detail:string|null,external=current.external)=>save(current,status,detail,external,assignmentLease);
  // Project metadata must eventually be appended by a DB-bound project
  // dispatcher. Ordinary/model-authored assignments cannot mint this authority.
  if (/<!--\s*(?:katie-project\b|katie-native-provider\b)/.test(task.input + '\n' + task.snapshot.instructions)) {
    return persist(task, "blocked", "Project metadata is not permitted in ordinary coding input. A DB-bound approved project dispatcher is required.");
  }
  let benchmarkHeader=''; let benchmarkModel=''; let benchmarkRepository='';let benchmarkContractHash='';
  let providerDeadline:string|null=null;
  // Benchmark engineering enters at the EXISTING durable dispatch boundary.
  // No alternate scheduler or issue path is authorized by this feature gate.
  const nativeDispatchEnabled=process.env.KATIE_NATIVE_BENCHMARK_DISPATCH==='enabled';
  const fullDispatchEnabled=process.env.KATIE_FULL_BENCHMARK_DISPATCH==='enabled';
  if(project){
    if(project.organizationVersion===1&&task.repository_full_name!=='mfackrell/katie')return persist(task,'blocked','This repository has no qualified native adapter for delegated project authority.');
    if(project.organizationVersion===1){
      const {data,error}=await getSupabaseAdminClient().from('project_provider_execution').select('deadline').eq('project_id',project.projectId).maybeSingle<{deadline:string}>();
      if(error)throw Error('Provider execution authority lookup failed closed');
      if(data){
        if(!nativeDispatchEnabled||project.projectId==='6d1c29f1-b31e-47a5-aabb-cbcf1326f388'||!(Date.parse(data.deadline)>Date.now()))
          throw Error('Provider execution authority is expired or incompatible with this project');
        providerDeadline=data.deadline;
      }
    }
    const fullBinding=providerDeadline?null:await loadFullBenchmarkBinding(getSupabaseAdminClient(),project.projectId,process.env);
    if(!providerDeadline&&!fullBinding&&task.repository_full_name==='mfackrell/katie'){
      if(project.projectId==='6d1c29f1-b31e-47a5-aabb-cbcf1326f388'){
        // Preparation is a no-op unless the *original* project has both an
        // authenticated continuation and a separately approved coding scope.
        const result=await getSupabaseAdminClient().rpc<boolean>('task4a_prepare_native_development',{
          p_project:project.projectId,p_task:task.id,p_scope:project.scopeHash,
          p_contract:project.contractHash,p_baseline:project.baselineSha
        });
        if(result.error||result.data!==true)return persist(task,'dispatching','Waiting for verified Task 4A owner, scope and native spending authority. No external work submitted.');
        return persist(task,'dispatching','Task 4A native authority prepared; existing authenticated dispatcher will submit the bounded development task.');
      }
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
    if(fullBinding){
      if(!fullDispatchEnabled||!nativeDispatchEnabled)
        throw Error('Full benchmark project is blocked unless both Full and trusted native dispatch are enabled');
      const {data:ownerApproval,error:ownerApprovalError}=await getSupabaseAdminClient()
        .from('benchmark_native_spending_approvals').select('id').eq('task_id',task.id)
        .eq('trial_id',fullBinding.trial_id).is('consumed_at',null).is('revoked_at',null).maybeSingle();
      if(ownerApprovalError)throw Error('Full task owner approval lookup failed closed');
      if(!ownerApproval)return persist(task,'dispatching','Waiting for task-specific owner approval in the Katie benchmark dashboard. No execution has been dispatched.');
      const {data:dispatch,error:dispatchError}=await getSupabaseAdminClient().rpc('benchmark_bind_full_development_dispatch',{
        p_task:task.id,p_project:project.projectId,p_scope_hash:project.scopeHash,
        p_project_contract_hash:project.contractHash
      });
      if(dispatchError||!dispatch)throw Error('Full benchmark dispatch could not bind approved task and spending authorization');
    }
  }
  if (project && nativeDispatchEnabled && !providerDeadline) {
    const {data:binding,error}=await getSupabaseAdminClient()
      .from('benchmark_development_dispatches')
      .select('task_id,trial_id,contract_hash,benchmark_contract_hash,baseline_sha,status')
      .eq('task_id',task.id).maybeSingle();
    if(error)throw Error('Benchmark development binding lookup failed closed');
    if(binding){
      const bound=binding as {trial_id:string;contract_hash:string;benchmark_contract_hash:string;baseline_sha:string;status:string};
      if(bound.contract_hash!==project.contractHash||
         bound.baseline_sha!==project.baselineSha||
         bound.status!=='qualified')
        throw Error('Benchmark dispatch rejected: approved task/contract mismatch');
      const {data:trial,error:trialError}=await getSupabaseAdminClient()
        .from('benchmark_three_arm_trials')
        .select('id,arm,contract_sha256,baseline_sha,owner_actor_id,state')
        .eq('id',bound.trial_id).maybeSingle();
      const t=trial as {arm:string;state:string;contract_sha256:string;baseline_sha:string;owner_actor_id:string}|null;
      if(trialError||!t||t.arm!=='full'||!['qualified','blocked'].includes(t.state)||
         t.contract_sha256!==bound.benchmark_contract_hash||
         t.baseline_sha!==project.baselineSha)
        throw Error('Benchmark dispatch rejected: trial authority mismatch');
      const {data:account,error:accountError}=await getSupabaseAdminClient()
        .from('benchmark_budget_accounts')
        .select('id,owner_actor_id,trial_id,frozen_at,cap_tokens,spent_tokens')
        .eq('trial_id',bound.trial_id).maybeSingle();
      const a=account as {id:string;trial_id:string;owner_actor_id:string;frozen_at:string|null;cap_tokens:number;spent_tokens:number}|null;
      if(accountError||!a||a.trial_id!==bound.trial_id||
         a.owner_actor_id!==t.owner_actor_id||a.frozen_at||Number(a.cap_tokens)!==350000||Number(a.spent_tokens)<0)
        throw Error('Benchmark dispatch rejected: missing or quarantined account');
      // A separately provisioned owner approval is required, not a qualified
      // trial flag or model-authored statement. The approval is task-specific.
      const {data:approved,error:approvalError}=await getSupabaseAdminClient()
        .from('benchmark_native_spending_approvals')
        .select('id,task_id,trial_id,account_id,actor_id,project_id,mission_assignment_id,repository,model,max_tokens,deadline,continuation_id')
        .eq('task_id',task.id).eq('trial_id',bound.trial_id)
        .is('consumed_at',null).is('revoked_at',null).maybeSingle();
      const approval=approved as {id:string;task_id:string;trial_id:string;account_id:string;
        actor_id:string;project_id:string;mission_assignment_id:string;repository:string;model:string;max_tokens:number;deadline:string;continuation_id?:string|null}|null;
      if(approvalError||!approval||approval.project_id!==project.projectId||
        approval.actor_id!==t.owner_actor_id||approval.account_id!==(account as {id?:string}).id||
        approval.mission_assignment_id!==task.id||approval.repository!=='mfackrell/katie'||
        approval.model!=='gpt-5.3-codex'||Number(approval.max_tokens)<Number(a?.cap_tokens)||
        new Date(approval.deadline).getTime()<=Date.now())
        throw Error('Benchmark native dispatch denied: no live task-specific owner spending approval');
      if(approval.continuation_id){
        const live=await getSupabaseAdminClient().rpc('benchmark_continuation_live',{p_id:approval.continuation_id,p_account:a.id,p_project:project.projectId});
        if(live.error||live.data!==true)throw Error('Continuation execution authority is not live');
      }else if(t.state!=='qualified')throw Error('Original benchmark trial is not qualified');
      const signingKey=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
      if(!signingKey||signingKey.length<32)
        throw Error('Benchmark handoff unavailable: trusted signing key not configured');
      if(process.env.KATIE_BENCHMARK_PAID_EXECUTION!=='enabled')
        throw Error('Full benchmark paid execution is disabled');
      const handoff={
        taskId:task.id,trialId:bound.trial_id,approvalId:approval.id,...(approval.continuation_id?{continuationId:approval.continuation_id}:{}),
        projectId:project.projectId,contractHash:project.contractHash,
        benchmarkContractHash:bound.benchmark_contract_hash,baselineSha:project.baselineSha,
        expiresAt:Math.min(Date.now()+30*60*1000,new Date(approval.deadline).getTime())
      };
      benchmarkHeader=encodeNativeHandoff({...handoff,...(process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT==='production'?{productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',handoff,signingKey)}:{})},signingKey);
      benchmarkModel=approval.model;benchmarkRepository=approval.repository;benchmarkContractHash=bound.benchmark_contract_hash;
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
    const routed=providerDeadline?{codingModel:'gpt-5.3-codex',reviewModel:'gpt-5.3-codex'}:benchmarkModel?{codingModel:benchmarkModel,reviewModel:benchmarkModel}:
      await chooseTrustedGithubModels(task.input+'\n'+task.snapshot.instructions);
    projectHeader='<!-- katie-project: '+Buffer.from(JSON.stringify(projectMarkerContext(project,routed,{benchmarkContractHash,...(providerDeadline?{providerExecution:true}:{})}))).toString('base64url')+' -->\n\n';
  }
  const requestBody = `${projectHeader}${approvedSource}${task.input}\n\n## Saved agent responsibilities\n${task.snapshot.instructions}\n\nDefinition version: ${task.definition_version}. Approved managed task: ${task.id}.\nUse the existing owner-only implementation, independent tests, review, bounded repair and draft PR workflow. No deployment or automatic merge.`;
  let providerExecutionRelease:string|null=null;
  if(providerDeadline&&project){
    const releaseSha=await qualifiedOrdinaryDevelopmentRelease();
    const key=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
    if(!releaseSha||!key)throw Error('Trusted provider execution release or signing authority unavailable');
    const proof={authorityKind:'provider-execution' as const,taskId:task.id,projectId:project.projectId,scopeHash:project.scopeHash,
      contractHash:project.contractHash,baselineSha:project.baselineSha,releaseSha,requestHash:providerExecutionRequestHash(requestBody),
      expiresAt:Math.min(Date.now()+30*60*1000,Date.parse(providerDeadline))};
    const productionRuntime=sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',proof,key);
    benchmarkHeader=encodeProviderExecutionHandoff({...proof,productionRuntime},key)+'\n\n';
    providerExecutionRelease=releaseSha;
  }
  const fullBody = `${marker(task)}\n\n${benchmarkHeader}${requestBody}`;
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
    if(benchmarkRepository&&benchmarkRepository!==binding.fullName)
      return persist(task,'blocked','Benchmark owner approval repository mismatch');
    try {
      const workflow = await client.actions.getWorkflow({ owner: binding.owner, repo: binding.repo, workflow_id: "autonomous-development.yml" });
      if (workflow.data.path !== ".github/workflows/autonomous-development.yml" || workflow.data.state !== "active") throw new Error("Workflow unavailable");
    } catch(error) { return persist(task, "blocked", "Blocked integration: the existing autonomous-development workflow is unavailable or disabled. No coding issue was submitted.",{...task.external,dispatchFailure:dispatchFailure(error)}); }
  } catch (error) { return persist(task, "blocked", error instanceof Error && error.message.startsWith("Blocked integration:") ? error.message : "Blocked integration: unable to verify authenticated repository owner.",{...task.external,dispatchFailure:dispatchFailure(error)}); }
  const claimed = project ? await agentRpc<boolean>("claim_project_dispatch", {p_id:task.id,p_lease:assignmentLease??null,p_hash:project.scopeHash}) : await agentRpc<boolean>("claim_agent_dispatch", { p_id: task.id });
  if (!claimed) return readTask(task.id);
  task = { ...task, external: { ...task.external, attempted: true,dispatchStartedAt:new Date().toISOString(), ...(project?{projectId:project.projectId}:{}), ...(providerExecutionRelease?{providerExecutionRelease}:{}) } };
  try {
    const issue = await client.issues.create({ owner: binding.owner, repo: binding.repo,
      title: providerExecutionRelease?`[agent] [provider-execution] Scoped project assignment ${task.id}`:`[agent] ${task.input.split("\n")[0].slice(0, 180)}`,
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

// One append-only capability restoration after a terminal, uncharged startup.
// GitHub verifies the receipt; SQL independently fences consent, scope and calls.
export async function recoverUnusedNativeStartup() {
 const release=process.env.VERCEL_GIT_COMMIT_SHA;
 if(process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT!=='production'||process.env.KATIE_FULL_BENCHMARK_DISPATCH!=='enabled'||
    process.env.KATIE_NATIVE_BENCHMARK_DISPATCH!=='enabled'||process.env.KATIE_BENCHMARK_PAID_EXECUTION!=='enabled'||!release||!/^[a-f0-9]{40}$/.test(release))return false;
 const db=getSupabaseAdminClient(),key=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
 if(!key||key.length<32)return false;
 const {data:rows,error}=await db.from('benchmark_native_spending_approvals').select('*').or('and(consumed_at.not.is.null,deadline.gt.'+new Date().toISOString()+')').is('revoked_at',null).limit(8).returns<{id:string;task_id:string;project_id:string;trial_id:string;continuation_id:string;deadline:string}>();
 if(error)throw Error('Native startup approval inspection failed');
 for(const a of rows??[]){
  const task=await readTask(a.task_id);
  const {data:latest,error:latestError}=await db.from('benchmark_startup_recoveries').select('id,prior_run,release_sha').eq('task_id',task.id).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle<{id:string;prior_run:number;release_sha:string}>();
  if(latestError)throw Error('Native startup recovery history unavailable');
  let pending=latest;
  if(pending){
   const {data:sent,error:sentError}=await db.from('benchmark_startup_recovery_dispatches').select('recovery_id').eq('recovery_id',pending.id).maybeSingle();
   if(sentError)throw Error('Native startup dispatch history unavailable');
   if(sent){
    const failed=receiptSchema.safeParse(task.external.receipt);
    if(task.status!=='blocked'||!failed.success||failed.data.run_id<=pending.prior_run||release===pending.release_sha)continue;
    pending=null; // A new verified failure needs a new immutable recovery link.
   }else if(pending.release_sha!==release)continue; // Never replay a prepared correction on different code.
  }
  if(task.status!=='blocked'&&!pending)continue;
  const c=await getDevelopmentProjectContext(task.id);if(!c||c.projectId!==a.project_id)continue;
  const saved=receiptSchema.safeParse(task.external.receipt);
  if(!saved.success||saved.data.outcome!=='BLOCKED'||saved.data.pr_url||saved.data.tested_head_sha||saved.data.reviewed_head_sha||saved.data.checks.build!=='failure')continue;
  const client=github(),binding=await repository(task),issue=Number(task.external.issueNumber);
  const {data:run}=await client.actions.getWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:saved.data.run_id});
  if(run.status!=='completed'||run.conclusion!=='failure'||run.repository.full_name!==binding.fullName||run.head_repository?.full_name!==binding.fullName||run.head_branch!=='main'||
     !['issues','workflow_dispatch'].includes(run.event)||run.path!=='.github/workflows/autonomous-development.yml'||run.head_sha===release)continue;
  const {data:main}=await client.repos.getCommit({owner:binding.owner,repo:binding.repo,ref:'main'});if(main.sha!==release)continue;
  const artifacts=await client.actions.listWorkflowRunArtifacts({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:20});
  const artifact=artifacts.data.artifacts.find(x=>x.name==='agent-completion'&&!x.expired&&x.size_in_bytes<=1_000_000);if(!artifact)continue;
  const downloaded=await client.actions.downloadArtifact({owner:binding.owner,repo:binding.repo,artifact_id:artifact.id,archive_format:'zip'});
  const receipt=parseCompletionReceipt(completionJson(Buffer.from(downloaded.data as ArrayBuffer)),binding.fullName,issue,run.id,run.conclusion,acceptanceBinding(c));
  if(digest(receipt)!==digest(saved.data))continue;
  const {data:existing}=await client.issues.get({owner:binding.owner,repo:binding.repo,issue_number:issue});
  const body=unpackDevelopmentRequest(existing.body??'');
  if(existing.user?.login.toLowerCase()!==binding.owner.toLowerCase()||!body.startsWith(marker(task)+'\n\n')||
    [...body.matchAll(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/g)].length!==1)continue;
  const {data:bound}=await db.from('benchmark_development_dispatches').select('*').eq('task_id',task.id).maybeSingle<{contract_hash:string;trial_id:string;benchmark_contract_hash:string}>();
  if(!bound||bound.contract_hash!==c.contractHash||bound.trial_id!==a.trial_id)continue;
  // Check the original authenticated authority even though its transport window expired.
  const prior=readNativeHandoff(body,key,0);
  if(prior.taskId!==task.id||prior.approvalId!==a.id||prior.trialId!==a.trial_id||prior.projectId!==c.projectId||prior.contractHash!==c.contractHash||prior.benchmarkContractHash!==bound.benchmark_contract_hash||prior.baselineSha!==c.baselineSha||prior.continuationId!==a.continuation_id)continue;
  const recovered=pending?{data:pending,error:null}:await db.rpc('benchmark_prepare_startup_recovery',{p_task:task.id,p_run:run.id,p_receipt:receipt,p_release:release});
  if(recovered.error)continue; // Races, charges and expired consent fail closed.
  const recovery=recovered.data as {id:string};if(!recovery?.id)continue;
  const handoff={taskId:task.id,trialId:a.trial_id,approvalId:a.id,projectId:a.project_id,continuationId:a.continuation_id,
    startupRecoveryId:recovery.id,contractHash:c.contractHash,benchmarkContractHash:bound.benchmark_contract_hash,baselineSha:c.baselineSha,
    expiresAt:Math.min(Date.now()+30*60*1000,Date.parse(a.deadline))};
  const header=encodeNativeHandoff({...handoff,productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',handoff,key)},key);
  const claimed=await db.rpc('benchmark_claim_startup_recovery_dispatch',{p_recovery:recovery.id});
  if(claimed.error||claimed.data!==true)return false;
  await client.issues.update({owner:binding.owner,repo:binding.repo,issue_number:issue,body:packDevelopmentRequest(body.replace(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/,header),marker(task))});
  await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(issue)}});
  return true;
 }
 return false;
}

// Resume only a verified pre-grant pricing failure under the same live approval.
async function recoverOwnerRenewalPregrant(db:ReturnType<typeof getSupabaseAdminClient>,key:string,release:string){
 const {data:rows,error}=await db.from('benchmark_development_renewals').select('id,approval_id,task_id,prior_run').order('created_at',{ascending:false}).limit(4).returns<{id:string;approval_id:string;task_id:string;prior_run:number}>();
 if(error)throw Error('Pregrant renewal inspection failed');
 for(const renewal of rows??[]){
  const {data:amended}=await db.from('benchmark_development_resource_amendments').select('id').eq('renewal_id',renewal.id).maybeSingle();if(amended)continue;
  const {data:sent}=await db.from('benchmark_development_renewal_dispatches').select('release_sha').eq('renewal_id',renewal.id).maybeSingle<{release_sha:string}>();
  if(!sent||sent.release_sha===release)continue;
  const {data:priorRecovery}=await db.from('benchmark_development_pregrant_recoveries').select('id,release_sha').eq('renewal_id',renewal.id).maybeSingle<{id:string;release_sha:string}>();
  if(priorRecovery){
   if(priorRecovery.release_sha!==release)continue;
   const {data:dispatched}=await db.from('benchmark_development_pregrant_dispatches').select('recovery_id').eq('recovery_id',priorRecovery.id).maybeSingle();if(dispatched)continue;
  }
  const unused=await db.rpc('benchmark_development_pregrant_unused',{p_renewal:renewal.id});if(unused.error||unused.data!==true)continue;
  const {data:a}=await db.from('benchmark_native_spending_approvals').select('*').eq('id',renewal.approval_id).maybeSingle<{id:string;task_id:string;project_id:string;trial_id:string;continuation_id:string;deadline:string}>();if(!a)continue;
  const task=await readTask(a.task_id);
  if(!['blocked','dispatching'].includes(task.status)||task.external.developmentRenewalId!==renewal.id)continue;
  const c=await getDevelopmentProjectContext(task.id);if(!c||c.projectId!==a.project_id)continue;
  const saved=receiptSchema.safeParse(task.external.receipt);if(!saved.success||saved.data.outcome!=='BLOCKED'||saved.data.run_id===renewal.prior_run||saved.data.pr_url||saved.data.tested_head_sha||saved.data.reviewed_head_sha)continue;
  const client=github(),binding=await repository(task),issue=Number(task.external.issueNumber);
  const {data:run}=await client.actions.getWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:saved.data.run_id});
  if(run.status!=='completed'||run.conclusion!=='failure'||run.event!=='workflow_dispatch'||run.path!=='.github/workflows/autonomous-development.yml'||run.head_sha!==sent.release_sha||run.head_branch!=='main'||run.repository.full_name!==binding.fullName||run.head_repository?.full_name!==binding.fullName)continue;
  const {data:main}=await client.repos.getCommit({owner:binding.owner,repo:binding.repo,ref:'main'});if(main.sha!==release)continue;
  const jobs=await client.actions.listJobsForWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:30});
  const build=jobs.data.jobs.find(j=>j.name==='build'&&j.status==='completed'&&j.conclusion==='failure');if(!build)continue;
  const logs=await client.actions.downloadJobLogsForWorkflowRun({owner:binding.owner,repo:binding.repo,job_id:build.id});
  const log=typeof logs.data==='string'?logs.data:Buffer.from(logs.data as ArrayBuffer).toString('utf8');
  if(Buffer.byteLength(log,'utf8')>2_000_000||!/Error: NATIVE_HOST_DENIED: model price evidence (?:unavailable|read unavailable \(attempts=3\)|read failed \(attempts=1\)|record missing|not verified)(?:\r?\n|$)/.test(log))continue;
  const artifacts=await client.actions.listWorkflowRunArtifacts({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:20});
  const artifact=artifacts.data.artifacts.find(x=>x.name==='agent-completion'&&!x.expired&&x.size_in_bytes<=1_000_000);if(!artifact)continue;
  const download=await client.actions.downloadArtifact({owner:binding.owner,repo:binding.repo,artifact_id:artifact.id,archive_format:'zip'});
  const receipt=parseCompletionReceipt(completionJson(Buffer.from(download.data as ArrayBuffer)),binding.fullName,issue,run.id,run.conclusion,acceptanceBinding(c));if(digest(receipt)!==digest(saved.data))continue;
  const {data:existing}=await client.issues.get({owner:binding.owner,repo:binding.repo,issue_number:issue});
  const body=unpackDevelopmentRequest(existing.body??'');
  if(existing.user?.login.toLowerCase()!==binding.owner.toLowerCase()||!body.startsWith(marker(task)+'\n\n')||[...body.matchAll(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/g)].length!==1)continue;
  const {data:bound}=await db.from('benchmark_development_dispatches').select('*').eq('task_id',task.id).maybeSingle<{contract_hash:string;trial_id:string;benchmark_contract_hash:string}>();if(!bound||bound.contract_hash!==c.contractHash||bound.trial_id!==a.trial_id)continue;
  const prior=readNativeHandoff(body,key,0);
  if(prior.taskId!==task.id||prior.approvalId!==a.id||prior.developmentRenewalId!==renewal.id||prior.pregrantRecoveryId||prior.trialId!==a.trial_id||prior.projectId!==c.projectId||prior.contractHash!==c.contractHash||prior.benchmarkContractHash!==bound.benchmark_contract_hash||prior.baselineSha!==c.baselineSha)continue;
  const prepared=await db.rpc('benchmark_prepare_development_pregrant_recovery',{p_renewal:renewal.id,p_run:run.id,p_receipt:receipt,p_failed_release:run.head_sha,p_release:release});
  const recovery=prepared.data as {id?:string}|null;if(prepared.error||!recovery?.id)return false;
  const handoff={taskId:task.id,trialId:a.trial_id,approvalId:a.id,projectId:a.project_id,continuationId:a.continuation_id,developmentRenewalId:renewal.id,pregrantRecoveryId:recovery.id,contractHash:c.contractHash,benchmarkContractHash:bound.benchmark_contract_hash,baselineSha:c.baselineSha,expiresAt:Math.min(Date.now()+30*60*1000,Date.parse(a.deadline))};
  const header=encodeNativeHandoff({...handoff,productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',handoff,key)},key);
  const claimed=await db.rpc('benchmark_claim_development_pregrant_dispatch',{p_recovery:recovery.id,p_release:release});if(claimed.error||claimed.data!==true)return false;
  await client.issues.update({owner:binding.owner,repo:binding.repo,issue_number:issue,body:packDevelopmentRequest(body.replace(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/,header),marker(task))});
  await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(issue)}});
  return true;
 }
 return false;
}

// One instrumented continuation of a terminal paid failure; historical request shape is unknown.
async function recoverOwnerRenewalPaidSuccessor(db:ReturnType<typeof getSupabaseAdminClient>,key:string,release:string){
 const {data:rows,error}=await db.from('benchmark_development_renewals').select('id,approval_id,task_id,prior_run').order('created_at',{ascending:false}).limit(4).returns<{id:string;approval_id:string;task_id:string;prior_run:number}>();
 if(error)throw Error('Pregrant renewal inspection failed');
 for(const renewal of rows??[]){
  const {data:amended}=await db.from('benchmark_development_resource_amendments').select('id').eq('renewal_id',renewal.id).maybeSingle();if(amended)continue;
  const {data:linked}=await db.from('benchmark_development_renewal_grants').select('grant_id').eq('renewal_id',renewal.id).maybeSingle<{grant_id:string}>();if(!linked)continue;
  const {data:pending}=await db.from('benchmark_development_paid_successors').select('id,release_sha').eq('renewal_id',renewal.id).maybeSingle<{id:string;release_sha:string}>();
  if(pending){if(pending.release_sha!==release)continue;const {data:sent}=await db.from('benchmark_development_paid_successor_dispatches').select('successor_id').eq('successor_id',pending.id).maybeSingle();if(sent)continue;}
  const capacity=await db.rpc('benchmark_development_paid_successor_capacity',{p_renewal:renewal.id,p_grant:linked.grant_id});if(capacity.error||capacity.data!==true)continue;
  const {data:a}=await db.from('benchmark_native_spending_approvals').select('*').eq('id',renewal.approval_id).maybeSingle<{id:string;task_id:string;project_id:string;trial_id:string;continuation_id:string;deadline:string}>();if(!a)continue;
  const task=await readTask(a.task_id);
  if(!['blocked','dispatching'].includes(task.status)||task.external.developmentRenewalId!==renewal.id)continue;
  const c=await getDevelopmentProjectContext(task.id);if(!c||c.projectId!==a.project_id)continue;
  const saved=receiptSchema.safeParse(task.external.receipt);if(!saved.success||saved.data.outcome!=='BLOCKED'||saved.data.run_id===renewal.prior_run||saved.data.pr_url||saved.data.tested_head_sha||saved.data.reviewed_head_sha)continue;
  const client=github(),binding=await repository(task),issue=Number(task.external.issueNumber);
  const {data:run}=await client.actions.getWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:saved.data.run_id});
  if(run.status!=='completed'||run.conclusion!=='failure'||run.event!=='workflow_dispatch'||run.path!=='.github/workflows/autonomous-development.yml'||run.head_sha!==String(task.external.pregrantRecoveryRelease??task.external.developmentRenewalRelease)||run.head_sha===release||run.head_branch!=='main'||run.repository.full_name!==binding.fullName||run.head_repository?.full_name!==binding.fullName)continue;
  const {data:main}=await client.repos.getCommit({owner:binding.owner,repo:binding.repo,ref:'main'});if(main.sha!==release)continue;
  const jobs=await client.actions.listJobsForWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:30});
  const build=jobs.data.jobs.find(j=>j.name==='build'&&j.status==='completed'&&j.conclusion==='failure');if(!build||!build.started_at||!build.completed_at)continue;
  const logs=await client.actions.downloadJobLogsForWorkflowRun({owner:binding.owner,repo:binding.repo,job_id:build.id});
  const log=typeof logs.data==='string'?logs.data:Buffer.from(logs.data as ArrayBuffer).toString('utf8');
  if(Buffer.byteLength(log,'utf8')>2_000_000||!/(?:^|\n)(?:[0-9T:.Z-]+\s+)?NATIVE_GATEWAY_DENIAL_CODE GATEWAY_UNBOUNDED_INPUT_DENIED\r?(?:\n|$)/.test(log))continue;
  // Read capability evidence from the exact trusted deployment commit, never from a caller flag.
  const sources=await Promise.all(['scripts/benchmark/native-request-admission.mjs','scripts/benchmark/native-http-bridge.mjs'].map(path=>client.repos.getContent({owner:binding.owner,repo:binding.repo,path,ref:release})));
  const code=sources.map(({data})=>!Array.isArray(data)&&data.type==='file'?Buffer.from(data.content,'base64').toString('utf8'):'');
  if(!/export const NATIVE_ADMISSION_DIAGNOSTICS_VERSION\s*=\s*['"]bounded-schema-v1['"]/.test(code[0])||!code[1].includes('nativeAdmissionDiagnostic')||!code[1].includes('KATIE_BENCHMARK_GATEWAY_DIAGNOSTICS')||!code[1].includes('NATIVE_GATEWAY_ADMISSION_DIAGNOSTIC'))continue;
  const artifacts=await client.actions.listWorkflowRunArtifacts({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:20});
  const artifact=artifacts.data.artifacts.find(x=>x.name==='agent-completion'&&!x.expired&&x.size_in_bytes<=1_000_000);if(!artifact)continue;
  const download=await client.actions.downloadArtifact({owner:binding.owner,repo:binding.repo,artifact_id:artifact.id,archive_format:'zip'});
  const receipt=parseCompletionReceipt(completionJson(Buffer.from(download.data as ArrayBuffer)),binding.fullName,issue,run.id,run.conclusion,acceptanceBinding(c));if(digest(receipt)!==digest(saved.data))continue;
  const {data:existing}=await client.issues.get({owner:binding.owner,repo:binding.repo,issue_number:issue});
  const body=unpackDevelopmentRequest(existing.body??'');
  if(existing.user?.login.toLowerCase()!==binding.owner.toLowerCase()||!body.startsWith(marker(task)+'\n\n')||[...body.matchAll(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/g)].length!==1)continue;
  const {data:bound}=await db.from('benchmark_development_dispatches').select('*').eq('task_id',task.id).maybeSingle<{contract_hash:string;trial_id:string;benchmark_contract_hash:string}>();if(!bound||bound.contract_hash!==c.contractHash||bound.trial_id!==a.trial_id)continue;
  const prior=readNativeHandoff(body,key,0);
  if(prior.taskId!==task.id||prior.approvalId!==a.id||prior.developmentRenewalId!==renewal.id||prior.paidSuccessorId||prior.continuationId!==a.continuation_id||prior.trialId!==a.trial_id||prior.projectId!==c.projectId||prior.contractHash!==c.contractHash||prior.benchmarkContractHash!==bound.benchmark_contract_hash||prior.baselineSha!==c.baselineSha)continue;
  const prepared=await db.rpc('benchmark_prepare_development_paid_successor',{p_renewal:renewal.id,p_grant:linked.grant_id,p_run:run.id,p_receipt:receipt,p_failed_release:run.head_sha,p_release:release,p_started:build.started_at,p_finished:build.completed_at,p_diagnostics:'bounded-schema-v1'});
  const recovery=prepared.data as {id?:string}|null;if(prepared.error||!recovery?.id)return false;
  const handoff={taskId:task.id,trialId:a.trial_id,approvalId:a.id,projectId:a.project_id,continuationId:a.continuation_id,developmentRenewalId:renewal.id,paidSuccessorId:recovery.id,contractHash:c.contractHash,benchmarkContractHash:bound.benchmark_contract_hash,baselineSha:c.baselineSha,expiresAt:Math.min(Date.now()+30*60*1000,Date.parse(a.deadline))};
  const header=encodeNativeHandoff({...handoff,productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',handoff,key)},key);
  const claimed=await db.rpc('benchmark_claim_development_paid_successor',{p_successor:recovery.id,p_release:release});if(claimed.error||claimed.data!==true)return false;
  await client.issues.update({owner:binding.owner,repo:binding.repo,issue_number:issue,body:packDevelopmentRequest(body.replace(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/,header),marker(task))});
  await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(issue)}});
  return true;
 }
 return false;
}

// Capability proof is fetched from the exact trusted deployed main commit.
export async function qualifiedDevelopmentAmendmentRelease(){
 const release=process.env.VERCEL_GIT_COMMIT_SHA;
 if(process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT!=='production'||!release||!/^[a-f0-9]{40}$/.test(release))return null;
 const client=github(),binding={owner:'mfackrell',repo:'katie'};
 const {data:main}=await client.repos.getCommit({...binding,ref:'main'});if(main.sha!==release)return null;
 const paths=['scripts/benchmark/native-provider-receipts.mjs','scripts/benchmark/authenticated-native-gateway.mjs','scripts/benchmark/native-development-host.mjs'];
 const sources=await Promise.all(paths.map(path=>client.repos.getContent({...binding,path,ref:release})));
 const code=sources.map(({data})=>!Array.isArray(data)&&data.type==='file'?Buffer.from(data.content,'base64').toString('utf8'):'');
 if(!/export const NATIVE_INPUT_COUNT_VERSION\s*=\s*['"]provider-input-count-v1['"]/.test(code[0])||!code[1].includes('countInputTokens')||!code[2].includes('NATIVE_INPUT_COUNT_VERSION')||!code[2].includes('resourceAmendmentId')||!code[0].includes("NATIVE_MONETARY_CONTROL_VERSION='atomic-exposure-v1'"))return null;
 return release;
}

export async function qualifiedCapacityRenewalRelease(){
 const release=await qualifiedAmendmentSuccessorRelease();if(!release)return null;
 const {data}=await github().repos.getContent({owner:'mfackrell',repo:'katie',path:'scripts/benchmark/native-development-host.mjs',ref:release});
 return !Array.isArray(data)&&data.type==='file'&&Buffer.from(data.content,'base64').toString('utf8').includes('const cumulativeCap=continuation.plan.version===6?625000:550000')?release:null;
}

// Owner consent binds a single terminal run; this never approves or spends by itself.
export async function qualifiedAmendmentSuccessorRelease(){
 const release=await qualifiedDevelopmentAmendmentRelease();if(!release)return null;
 const {data}=await github().repos.getContent({owner:'mfackrell',repo:'katie',path:'scripts/benchmark/native-development-host.mjs',ref:release});
 return !Array.isArray(data)&&data.type==='file'&&Buffer.from(data.content,'base64').toString('utf8').includes('NATIVE_EXECUTION_EVIDENCE_VERSION')?release:null;
}
export async function verifiedAmendmentSuccessorRun(projectId:string){
 const db=getSupabaseAdminClient();
 const {data:am}=await db.from('benchmark_development_resource_amendments').select('id,task_id,release_sha').eq('project_id',projectId).order('created_at',{ascending:false}).limit(1).maybeSingle<{id:string;task_id:string;release_sha:string}>();
 if(!am)throw Error('Amendment missing');
 const task=await readTask(am.task_id),saved=receiptSchema.parse(task.external.receipt),client=github(),binding=await repository(task);
 const c=await getDevelopmentProjectContext(task.id);if(!c||c.projectId!==projectId||task.external.resourceAmendmentId!==am.id)throw Error('Task binding differs');
 const {data:run}=await client.actions.getWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:saved.run_id});
 if(run.status!=='completed'||run.conclusion!=='failure'||run.event!=='workflow_dispatch'||run.path!=='.github/workflows/autonomous-development.yml'||run.head_sha!==(task.external.paidSuccessorRelease??am.release_sha)||run.head_branch!=='main'||run.repository.full_name!==binding.fullName||run.head_repository?.full_name!==binding.fullName)throw Error('Terminal run differs');
 const artifacts=await client.actions.listWorkflowRunArtifacts({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:20});
 const artifact=artifacts.data.artifacts.find(x=>x.name==='agent-completion'&&!x.expired&&x.size_in_bytes<=1_000_000);if(!artifact)throw Error('Terminal receipt missing');
 const downloaded=await client.actions.downloadArtifact({owner:binding.owner,repo:binding.repo,artifact_id:artifact.id,archive_format:'zip'});
 const receipt=parseCompletionReceipt(completionJson(Buffer.from(downloaded.data as ArrayBuffer)),binding.fullName,Number(task.external.issueNumber),run.id,run.conclusion,acceptanceBinding(c));
 if(digest(receipt)!==digest(saved))throw Error('Terminal receipt differs');
 const jobs=await client.actions.listJobsForWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:100});
 const build=jobs.data.jobs.find(j=>j.name==='build'&&j.conclusion==='failure');
 if(!build?.started_at||!build.completed_at)throw Error('Failed build timestamps missing');
 return {id:run.id,head_sha:run.head_sha,started_at:build.started_at,finished_at:build.completed_at};
}
async function dispatchOwnerAmendmentSuccessor(db:ReturnType<typeof getSupabaseAdminClient>,key:string,release:string){
 const {data:consents,error}=await db.from('benchmark_amendment_successor_consents').select('id,amendment_id,renewal_id,release_sha,deadline').eq('release_sha',release).limit(4).returns<{id:string;amendment_id:string;renewal_id:string;release_sha:string;deadline:string}>();
 if(error)throw Error('Successor consent status unavailable');
 // A release check reads main and four source files over GitHub. Do it
 // only for a live match, then recheck the deadline after the network calls.
 const pending=consents?.filter(sc=>sc.release_sha===release&&Date.parse(sc.deadline)>Date.now());
 if(!pending?.length||await qualifiedAmendmentSuccessorRelease()!==release)return false;
 for(const sc of pending){
  if(Date.parse(sc.deadline)<=Date.now())continue;
  const {data:s}=await db.from('benchmark_development_paid_successors').select('id,failed_run,receipt').eq('renewal_id',sc.renewal_id).single<{id:string;failed_run:number;receipt:unknown}>();if(!s)continue;
  const {data:sent}=await db.from('benchmark_development_paid_successor_dispatches').select('successor_id').eq('successor_id',s.id).maybeSingle();if(sent)continue;
  const {data:r}=await db.from('benchmark_development_renewals').select('approval_id,task_id').eq('id',sc.renewal_id).single<{approval_id:string;task_id:string}>();if(!r)continue;
  const {data:a}=await db.from('benchmark_native_spending_approvals').select('id,trial_id,project_id,continuation_id,deadline').eq('id',r.approval_id).single<{id:string;trial_id:string;project_id:string;continuation_id:string;deadline:string}>();if(!a)continue;
  const task=await readTask(r.task_id);if(task.status!=='dispatching'||task.external.ownerSuccessorConsentId!==sc.id||task.external.paidSuccessorId!==s.id)continue;
  await verifiedAmendmentSuccessorRun(a.project_id);
  const c=await getDevelopmentProjectContext(task.id);if(!c)continue;
  const client=github(),binding=await repository(task),issue=Number(task.external.issueNumber);
  const {data:existing}=await client.issues.get({owner:binding.owner,repo:binding.repo,issue_number:issue});
  const body=unpackDevelopmentRequest(existing.body??'');
  if(existing.user?.login.toLowerCase()!==binding.owner.toLowerCase()||!body.startsWith(marker(task)+'\n\n'))continue;
  const prior=readNativeHandoff(body,key,0);
  if(prior.taskId!==task.id||prior.resourceAmendmentId!==sc.amendment_id||prior.approvalId!==a.id||prior.projectId!==c.projectId||prior.continuationId!==a.continuation_id||prior.contractHash!==c.contractHash||prior.baselineSha!==c.baselineSha)continue;
  const handoff={taskId:task.id,trialId:a.trial_id,approvalId:a.id,projectId:a.project_id,continuationId:a.continuation_id,developmentRenewalId:sc.renewal_id,paidSuccessorId:s.id,contractHash:c.contractHash,benchmarkContractHash:prior.benchmarkContractHash,baselineSha:c.baselineSha,expiresAt:Math.min(Date.now()+30*60*1000,Date.parse(a.deadline))};
  const header=encodeNativeHandoff({...handoff,productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',handoff,key)},key);
  const claimed=await db.rpc('benchmark_claim_development_paid_successor',{p_successor:s.id,p_release:release});if(claimed.error||claimed.data!==true)return false;
  await client.issues.update({owner:binding.owner,repo:binding.repo,issue_number:issue,body:packDevelopmentRequest(body.replace(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/,header),marker(task))});
  await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(issue)}});
  return true;
 }
 return false;
}

async function dispatchOwnerResourceAmendment(db:ReturnType<typeof getSupabaseAdminClient>,key:string,release:string){
 const {data:rows,error}=await db.from('benchmark_development_resource_amendments').select('*').order('created_at',{ascending:false}).limit(4).returns<{id:string;renewal_id:string;approval_id:string;task_id:string;continuation_id:string;successor_id:string;failed_run:number;release_sha:string;receipt:unknown;lifecycle_proposal_id?:string;source_snapshot:{checkpoint?:{releaseSha:string};approval:{id:string};previousContinuation:{id:string};executedApproval?:{id:string};executedContinuation?:{id:string};successor:{release_sha:string}}}>();
 if(error)throw Error('Resource amendment inspection failed');
 if(!rows?.some(am=>am.release_sha===release)||await qualifiedDevelopmentAmendmentRelease()!==release)return false;
 for(const am of rows??[]){
  if(am.release_sha!==release)continue;
  const {data:sent}=await db.from('benchmark_development_amendment_dispatches').select('amendment_id').eq('amendment_id',am.id).maybeSingle();if(sent)continue;
  const ready=await db.rpc('benchmark_development_amendment_ready',{p_amendment:am.id,p_release:release});if(ready.error||ready.data!==true)continue;
  const {data:a}=await db.from('benchmark_native_spending_approvals').select('*').eq('id',am.approval_id).maybeSingle<{id:string;task_id:string;project_id:string;trial_id:string;continuation_id:string;deadline:string}>();if(!a)continue;
  const task=await readTask(am.task_id);if(task.status!=='dispatching'||task.external.resourceAmendmentId!==am.id)continue;
  const c=await getDevelopmentProjectContext(task.id);if(!c||c.projectId!==a.project_id)continue;
  const saved=receiptSchema.safeParse(task.external.receipt);if(!saved.success||saved.data.run_id!==am.failed_run||digest(saved.data)!==digest(am.receipt))continue;
  const client=github(),binding=await repository(task),issue=Number(task.external.issueNumber);
  const {data:run}=await client.actions.getWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:am.failed_run});
  if(run.status!=='completed'||!(am.lifecycle_proposal_id?['failure','cancelled','timed_out'].includes(run.conclusion??''):run.conclusion==='failure')||!(am.lifecycle_proposal_id?['issues','workflow_dispatch'].includes(run.event):run.event==='workflow_dispatch')||run.path!=='.github/workflows/autonomous-development.yml'||run.head_sha!==(am.lifecycle_proposal_id?am.source_snapshot.checkpoint?.releaseSha:am.source_snapshot.successor.release_sha)||run.head_branch!=='main'||run.repository.full_name!==binding.fullName||run.head_repository?.full_name!==binding.fullName)continue;
  const artifacts=await client.actions.listWorkflowRunArtifacts({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:20});
  const artifact=artifacts.data.artifacts.find(x=>x.name==='agent-completion'&&!x.expired&&x.size_in_bytes<=1_000_000);if(!artifact)continue;
  const downloaded=await client.actions.downloadArtifact({owner:binding.owner,repo:binding.repo,artifact_id:artifact.id,archive_format:'zip'});
  const receipt=parseCompletionReceipt(completionJson(Buffer.from(downloaded.data as ArrayBuffer)),binding.fullName,issue,run.id,run.conclusion,acceptanceBinding(c));if(digest(receipt)!==digest(saved.data))continue;
  const {data:existing}=await client.issues.get({owner:binding.owner,repo:binding.repo,issue_number:issue});
  const body=unpackDevelopmentRequest(existing.body??'');
  if(existing.user?.login.toLowerCase()!==binding.owner.toLowerCase()||!body.startsWith(marker(task)+'\n\n')||[...body.matchAll(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/g)].length!==1)continue;
  const {data:bound}=await db.from('benchmark_development_dispatches').select('*').eq('task_id',task.id).maybeSingle<{contract_hash:string;trial_id:string;benchmark_contract_hash:string}>();if(!bound||bound.contract_hash!==c.contractHash||bound.trial_id!==a.trial_id)continue;
  const prior=readNativeHandoff(body,key,0);
  if(prior.taskId!==task.id||prior.approvalId!==(am.source_snapshot.executedApproval??am.source_snapshot.approval).id||(!am.lifecycle_proposal_id&&(prior.paidSuccessorId!==am.successor_id||prior.resourceAmendmentId))||prior.continuationId!==(am.source_snapshot.executedContinuation??am.source_snapshot.previousContinuation).id||prior.trialId!==a.trial_id||prior.projectId!==c.projectId||prior.contractHash!==c.contractHash||prior.benchmarkContractHash!==bound.benchmark_contract_hash||prior.baselineSha!==c.baselineSha)continue;
  const handoff={taskId:task.id,trialId:a.trial_id,approvalId:a.id,projectId:a.project_id,continuationId:a.continuation_id,developmentRenewalId:am.renewal_id,resourceAmendmentId:am.id,contractHash:c.contractHash,benchmarkContractHash:bound.benchmark_contract_hash,baselineSha:c.baselineSha,expiresAt:Math.min(Date.now()+30*60*1000,Date.parse(a.deadline))};
  const header=encodeNativeHandoff({...handoff,productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',handoff,key)},key);
  const claimed=await db.rpc('benchmark_claim_development_amendment',{p_amendment:am.id,p_release:release});if(claimed.error||claimed.data!==true)return false;
  await client.issues.update({owner:binding.owner,repo:binding.repo,issue_number:issue,body:packDevelopmentRequest(body.replace(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/,header),marker(task))});
  await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(issue)}});
  return true;
 }
 return false;
}

// Dispatch only a separately authenticated, append-only owner development renewal.
export async function qualifiedTask4aVerifierHandoffRelease(){
 const release=process.env.VERCEL_GIT_COMMIT_SHA;
 if(process.env.VERCEL_ENV!=='production'||!release)throw Error('Production release unavailable');
 const client=github();
 return authenticateTask4aVerifierRelease(release,async path=>(await client.request('GET '+path)).data);
}

export async function qualifiedOrdinaryDevelopmentRelease(){
 const release=process.env.VERCEL_GIT_COMMIT_SHA;
 if(process.env.VERCEL_ENV!=='production'||!release||!/^[a-f0-9]{40}$/.test(release))return null;
 const client=github(),binding={owner:'mfackrell',repo:'katie'};
 const {data:main}=await client.repos.getCommit({...binding,ref:'main'});if(main.sha!==release)return null;
 const {data}=await client.repos.getContent({...binding,path:'scripts/benchmark/native-development-host.mjs',ref:release});
 return !Array.isArray(data)&&data.type==='file'&&Buffer.from(data.content,'base64').toString('utf8').includes('readOrdinaryNativeAuthority')?release:null;
}
// A failed transport consumed the signed issue header but never a grant.
// Verify that exact header, its terminal GitHub run, the operator handoff,
// and the original owner, WIP and accounting proof before resuming.
async function verifyRetainedTransport(task:AgentTask,context:Context,proof:DeveloperDispatchPayload,body:string,key:string){
 const db=getSupabaseAdminClient(),client=github(),repository='mfackrell/katie';
 const prior=readDeveloperHandoff(body,key,0);
 const {data:transport,error}=await db.rpc<{source:string;target:string;claimed:boolean}>('developer_pregrant_evidence',
  {p_approval:proof.approvalId,p_target:proof.releaseSha});
 if(error||!transport||transport.claimed!==false||transport.source!==prior.releaseSha||transport.target!==proof.releaseSha||
   prior.authorityKind!=='ordinary-developer'||proof.authorityKind!==prior.authorityKind||
   prior.approvalId!==proof.approvalId||prior.taskId!==task.id||prior.projectId!==context.projectId||
   prior.accountId!==proof.accountId||prior.scopeHash!==context.scopeHash||prior.contractHash!==context.contractHash||
   prior.baselineSha!==context.baselineSha)throw Error('Original pregrant handoff differs');
 const owner='mfackrell',repo='katie';
 const [snapshot,inventory,tags]=await Promise.all([
  db.rpc<LifecycleSnapshot>('benchmark_lifecycle_snapshot',{p_task:task.id}),
  client.actions.listWorkflowRuns({owner,repo,workflow_id:'autonomous-development.yml',event:'workflow_dispatch',
   created:'>=2026-12-14T14:47:47Z',per_page:100}),
  client.git.listMatchingRefs({owner,repo,ref:'tags/katie-wip/'+task.id+'/'})
 ]);
 const live=snapshot.data;
 if(snapshot.error||!live||live.approvalId!==proof.approvalId||live.revoked||live.frozen||
   inventory.data.total_count!==1||inventory.data.workflow_runs.length!==1||inventory.data.workflow_runs[0].id!==task.external.pregrantTransportRun||
   tags.data.length!==1||tags.data[0].object.type!=='commit')throw Error('Ambiguous pregrant execution history');
 const refs=tags.data.map(t=>({ref:t.ref,checkpointSha:t.object.sha}));
 const {record}=await loadRetainedOrdinaryRecoveryDiagnostics({
  task,context,proof,repository,transport,refs,snapshot:live,approval:live.snapshot.approval,project:live.snapshot.project,
  github:async(path:string,binary=false)=>{
   if(!path.startsWith('/repos/'+repository+'/actions/'))throw Error('Unexpected pregrant evidence endpoint');
   const r=await client.request('GET '+path);
   return binary?(typeof r.data==='string'?Buffer.from(r.data):Buffer.from(r.data as ArrayBuffer)):r.data;
  },
  readOne:async(table:string,column:string,id:string)=>{
   const r=await db.from(table).select('*').eq(column,id).maybeSingle<Record<string,unknown>>();
   if(r.error||!r.data)throw Error('Pregrant history unavailable');
   return r.data;
  }
 });
 const {checkpointSha,ref,...metadata}=record;
 const commit=await client.git.getCommit({owner,repo,commit_sha:checkpointSha});
 if(commit.data.sha!==checkpointSha||refs[0].ref!==ref||commit.data.tree.sha!==record.sourceTreeSha||
    commit.data.parents.length!==1||commit.data.parents[0]?.sha!==record.completedCheckpointSha||digest(JSON.parse(commit.data.message))!==digest(metadata))
  throw Error('Pregrant WIP metadata differs');
}

// What a first-run plan is dispatched through. A task for which nothing was ever granted may already have been
// dispatched; its next run then starts on the issue it has instead of a second one. The organization must admit native
// work of the task. An issue the task has must be the owner's, begin with the task marker, and carry a signed handoff of
// this task, project, account, scope, contract and baseline for an approval of this task. Answers the verified issue,
// null when the task has none, the typed reason why nothing is dispatched, or 'unchecked' for a database without the
// readiness function, where a first dispatch keeps the rule it always had.
async function firstRunDispatchIssue(input:{db:ReturnType<typeof getSupabaseAdminClient>;client:ReturnType<typeof github>;binding:{owner:string;repo:string};task:AgentTask;key:string;
 ordinary:boolean;accountId:string;context:{projectId:string;scopeHash:string;contractHash:string;baselineSha:string}}):Promise<'unchecked'|{issue:{number:number;url:string}|null}|{refusal:string;detail?:unknown}>{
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
  if(!input.ordinary||previous.authorityKind!=='ordinary-developer'||previous.taskId!==task.id||previous.projectId!==context.projectId||previous.accountId!==input.accountId||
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

async function dispatchOrdinaryNativeDevelopment(onlyTaskId?:string,replacement=false,capacityExecution=false,finalExecution=false,verifierExecution=false){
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
  // The scheduler cannot activate capacity. Only the explicit execution route
  // enters this mode after a separate exact owner execution consent.
  const capacityRenewal='task4aCapacityRenewal' in (a.developer_authority??{});
  const finalSuccessor='task4aFinalSuccessor' in (a.developer_authority??{});
  const verifierRecovery='task4aVerifierRecovery' in (a.developer_authority??{});
  if(verifierRecovery!==verifierExecution)continue;
  if(finalSuccessor!==finalExecution||capacityRenewal!==capacityExecution)continue;
  if(onlyTaskId&&a.task_id!==onlyTaskId)continue;
  if(!a.developer_authority||Date.parse(a.deadline)<=Date.now()||superseded.has(a.id))continue;
  // From here on every refusal is persisted once per approval as a typed reason (event and task detail).
  const refuse=(reason:string,detail?:unknown)=>recordDispatchRefusal(a,reason,detail);
  let refusal='task_or_project_binding_unavailable';
  let task:AgentTask,c:Awaited<ReturnType<typeof getDevelopmentProjectContext>>;
  let retainedEvidence:Awaited<ReturnType<typeof authenticatedRetainedDispatch>>|undefined;
  // The original post-paid owner consent deliberately leaves project/mission
  // BLOCKED until task4a_postpaid_claim validates all three immutable receipts.
  // Ordinary dispatch's scope loader requires RUNNING, making that claim
  // unreachable. Permit a read-only PRE-CLAIM binding only for the one original
  // Task 4A / saved-task / explicitly postpaid successor; all other tasks keep
  // their existing running-project requirement.
  const task4aPostpaidPreclaim=a.project_id==='6d1c29f1-b31e-47a5-aabb-cbcf1326f388'&&
    a.task_id==='d0e41ff5-149e-4319-9e65-dcc605fb75da'&&
    Boolean(a.previous_developer_approval_id)&&
    a.developer_authority?.task4aPostpaid?.version==='postpaid-same-task-v1';
  try{
   task=await readTask(a.task_id);
   if(a.developer_authority.deliveryAuthorization?.kind==='delivery-authorization-v1'){
    // Approval of a delivery authorization: capacity, lost-dispatch and release checks precede all dispatch evidence.
    const gate=await deliveryDispatchGate(a,task,release,refuse);
    if(gate==='continued')return true;
    if(gate!=='dispatch')continue;
   }else if(!a.previous_developer_approval_id&&firstRunCandidate(task.external)&&await planOwed(a.project_id))continue;
   c=await getDevelopmentProjectContext(task.id,!task4aPostpaidPreclaim);
   if(!c||c.projectId!==a.project_id){await refuse(refusal);continue;}
   refusal='checkpoint_evidence_unavailable';
   if(task4aPostpaidPreclaim){
    // Never widen ordinary dispatch or use a stale/changed scope. This only
    // admits inspection before the immutable SQL one-shot claim, which still
    // enforces blocked/blocked/failed/blocked, owner digests and payment limits.
    if(task.status!=='blocked'){await refuse('one_off_state_not_ready');continue;}
    const [{data:p,error:pe},{data:j,error:je}]=await Promise.all([
     db.from('work_projects').select('status,phase,approved_hash,approval_hash,active_mission_id')
       .eq('id',a.project_id).maybeSingle<{status:string;phase:string;approved_hash:string|null;approval_hash:string|null;active_mission_id:string|null}>(),
     db.from('mission_assignments').select('status,mission_id')
       .eq('id',task.id).maybeSingle<{status:string;mission_id:string}>()
    ]);
    if(pe||je||!p||!j||p.status!=='blocked'||p.phase!=='development'||
       p.approved_hash!==c.scopeHash||!p.approved_hash||p.approved_hash!==p.approval_hash||
       p.active_mission_id!==j.mission_id||j.status!=='failed'){await refuse('one_off_state_not_ready');continue;}
    const {data:m,error:me}=await db.from('agent_missions')
      .select('status,project_id').eq('id',j.mission_id)
      .maybeSingle<{status:string;project_id:string}>();
    if(me||!m||m.status!=='blocked'||m.project_id!==a.project_id){await refuse('one_off_state_not_ready');continue;}
   }
   if(a.previous_developer_approval_id){
    // One pre-provider Task 4A gate failure has no WIP checkpoint to recover.
    // Only the separately owner-consented, immutable replacement approval
    // may use the original issue. A proved package capacity correction has its
    // separate clean-baseline evidence; other ordinary successors retain WIP.
    const pregrant=c.projectId==='6d1c29f1-b31e-47a5-aabb-cbcf1326f388'&&
      a.developer_authority?.task4aRecovery?.version==='preinference-invalid-handoff-v1'&&
      a.developer_authority?.task4aPostpaid?.version!=='postpaid-same-task-v1';
    if(pregrant){
      const {data:ready,error}=await db.rpc<boolean>('task4a_pregrant_redispatch_ready',{
        p_task:task.id,p_approval:a.id
      });
      if(error||ready!==true){await refuse('one_off_state_not_ready');continue;}
    }else if(a.developer_authority.retainedCapacityAmendment?.version==='authenticated-retained-wip-capacity-v1'){
      if(task.status!=='dispatching'){await refuse('one_off_state_not_ready');continue;}
      if(task.external.pregrantTransportRun!==undefined){
       if(task.external.developerReleaseSha!==release||task.external.developerApprovalId!==a.id){await refuse('one_off_state_not_ready');continue;}
      }else{
       retainedEvidence=await authenticatedRetainedDispatch(task.id,a.id,release);
       if(digest(retainedEvidence.retainedWip)!==digest(a.developer_authority.checkpoint)){await refuse('checkpoint_changed');continue;}
      }
    }else if(a.developer_authority.packageResourceAmendment?.version==='ordinary-package-native-capacity-v1'&&
      (a.developer_authority.checkpoint as {kind?:unknown}|undefined)?.kind==='authenticated-clean-baseline'){
      // The package marker remains immutable history when a later owner
      // amendment binds a genuine WIP checkpoint. Authenticate the *current*
      // checkpoint through its own evidence path, not the inherited marker.
      const evidence=await authenticatedNativePackageCapacityCheckpoint(task.id,a.id);
      if(!evidence)throw Error('Selected native package continuation became ineligible');
      const checkpoint=a.developer_authority.checkpoint as Record<string,unknown>|undefined;
      const {capacitySourceStateHash,...source}=checkpoint??{};
      if(typeof capacitySourceStateHash!=='string'||!/^[a-f0-9]{64}$/.test(capacitySourceStateHash)||a.developer_authority.packageResourceAmendment.capacitySourceStateHash!==capacitySourceStateHash||digest(evidence.checkpoint)!==digest(source)){await refuse('checkpoint_changed');continue;}
    }else{
      const evidence=verifierRecovery?await authenticatedTask4aVerifierCheckpoint(a.id):finalSuccessor?await authenticatedTask4aFinalCheckpoint(a.id):capacityRenewal?await authenticatedTask4aCapacityCheckpoint(a.id):replacement?await authenticatedTask4aReplacementCheckpoint():await authenticatedLifecycleCheckpoint(task.id,a.id);
      if(capacityRenewal){
        if(digest(evidence.checkpoint)!==digest(a.developer_authority.checkpoint)){await refuse('checkpoint_changed');continue;}
      }else if(a.developer_authority?.task4aPostpaid?.version==='postpaid-same-task-v1'){
        if(evidence.record.checkpointSha!=='8e53ce01693303fc50daf5da1567e93e725f9b2d'||
          digest(evidence.checkpoint)!==(a.developer_authority.checkpoint as {digest?:string}|undefined)?.digest){await refuse('checkpoint_changed');continue;}
      }else if(digest(evidence.checkpoint)!==digest(a.developer_authority.checkpoint)){await refuse('checkpoint_changed');continue;}
    }
   }
  }catch(error){await refuse(refusal,error);continue;} // Ineligible or unavailable evidence denies this row, not unrelated approvals.
  const client=github(),binding=await repository(task);
  const [user,repo,workflow]=await Promise.all([client.users.getAuthenticated(),client.repos.get(binding),client.actions.getWorkflow({...binding,workflow_id:'autonomous-development.yml'})]);
  if(user.data.type!=='User'||repo.data.owner.type!=='User'||user.data.login.toLowerCase()!==repo.data.owner.login.toLowerCase()||binding.fullName!=='mfackrell/katie'||workflow.data.state!=='active'||workflow.data.path!=='.github/workflows/autonomous-development.yml'){await refuse('repository_identity_unverified');continue;}
  // The original Task 4A is never eligible for an ordinary grant, even
  // when an older owner decision mistakenly omitted its continuation binding.
  let authority:ReturnType<typeof classifyDeveloperDispatchAuthority>;
  try{authority=classifyDeveloperDispatchAuthority(c.projectId,a.developer_authority);}
  catch(error){await refuse('authority_classification_refused',error);continue;}
  const postpaid=authority.authorityKind==='task4a-developer'&&a.developer_authority?.task4aPostpaid?.version==='postpaid-same-task-v1';
  if(authority.authorityKind==='task4a-developer'&&!postpaid){
    const verified=await db.rpc<boolean>('task4a_native_authority_ready',{
      p_project:c.projectId,p_task:task.id,p_authority:authority.task4aContinuationId
    });
    if(verified.error||verified.data!==true){await refuse('one_off_state_not_ready');continue;}
  }
  const proof:DeveloperDispatchPayload={...authority,taskId:task.id,projectId:c.projectId,approvalId:a.id,accountId:a.account_id,scopeHash:c.scopeHash,contractHash:c.contractHash,baselineSha:c.baselineSha,releaseSha:release,expiresAt:Math.min(Date.now()+deliveryPolicy.upkeep.handoffValiditySeconds*1000,Date.parse(a.deadline))};
  const header=encodeDeveloperHandoff({...proof,productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',proof,key)},key);
  const source=c.originalUserOutcome&&c.approvedMilestone?c.originalUserOutcome+'\n'+JSON.stringify(c.approvedMilestone)+'\n':'';
  let body:string;
  try{
   const projectHeader=projectMarker(projectMarkerContext(c,{codingModel:a.model,reviewModel:a.model}));
   body=packDevelopmentRequest(marker(task)+'\n\n'+header+'\n'+projectHeader+'\n'+source+task.input+'\n\nSaved agent responsibilities:\n'+task.snapshot.instructions+'\nDefinition version: '+task.definition_version,marker(task));
  }catch(error){await refuse('request_unavailable',error);continue;} // A request that cannot be written denies this approval, not the ones after it.
  const issue=Number(task.external.issueNumber);
  const pregrantTransport=task.external.pregrantTransportRun!==undefined&&
    a.developer_authority?.retainedCapacityAmendment?.version==='authenticated-retained-wip-capacity-v1';
  let recoveredClaimedDispatch=false,postpaidClaimedDispatch=false,replacementClaimedDispatch=false,capacityClaimedDispatch=false;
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
   if(pregrantTransport){
     await verifyRetainedTransport(task,c,proof,priorBody,key);
   }else if(a.developer_authority?.parentCapacityProposal){
     // A successful WIP save replaces the older rejected-checkpoint
     // transport. Authenticate the issue from the last consumed grant.
     const previous=readDeveloperHandoff(priorBody,key,0);
     const saved=a.developer_authority.checkpoint as {kind?:string;approvalId?:string;releaseSha?:string;runId?:string}|undefined;
     if(authority.authorityKind!=='ordinary-developer'||previous.authorityKind!=='ordinary-developer'||
       saved?.kind!=='native-unverified-wip'||saved.runId!=='49347552887'||
       task.external.lifecycleProposalId!==a.developer_authority.parentCapacityProposal||
       task.external.developerApprovalId!==a.id||task.external.pregrantTransportRun!==undefined||
       previous.taskId!==task.id||previous.projectId!==c.projectId||previous.accountId!==a.account_id||
       previous.approvalId!==a.previous_developer_approval_id||previous.approvalId!==saved.approvalId||
       previous.scopeHash!==c.scopeHash||previous.contractHash!==c.contractHash||
       previous.baselineSha!==c.baselineSha||previous.releaseSha!==saved.releaseSha){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
   }else if(retainedEvidence){
     // The immutable owner decision covers one successor from the actual
     // retained WIP, with the latest failed-run handoff still on this issue.
     const previous=readDeveloperHandoff(priorBody,key,0),failure=retainedEvidence.latestFailure;
     if(authority.authorityKind!=='ordinary-developer'||previous.authorityKind!=='ordinary-developer'||
       previous.taskId!==task.id||previous.projectId!==c.projectId||previous.approvalId!==a.previous_developer_approval_id||
       previous.approvalId!==failure.approvalId||previous.accountId!==a.account_id||
       previous.scopeHash!==c.scopeHash||previous.contractHash!==c.contractHash||previous.baselineSha!==c.baselineSha||
       previous.releaseSha!==failure.releaseSha){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
   }else if(postpaid&&capacityRenewal){
     const previous=readDeveloperHandoff(priorBody,key,0);
     if(previous.authorityKind!=='task4a-developer'||previous.taskId!==task.id||previous.projectId!==c.projectId||
        previous.approvalId!==a.previous_developer_approval_id||previous.accountId!==a.account_id||previous.scopeHash!==c.scopeHash||
        previous.contractHash!==c.contractHash||previous.baselineSha!==c.baselineSha||
        previous.releaseSha!==(verifierExecution?'61184faf4628d6fd9172cde8f16428e01700468b':finalExecution?'c6320a8ec39c9a3749d2d3bc3b50f11e9368e5ed':'3c148a4ea9a2f8bee9d35b7e430eee0f66ff58a0')){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     const consent=await db.rpc<boolean>(verifierExecution?'task4a_verifier_execution_authorized':finalExecution?'task4a_final_execution_authorized':'task4a_capacity_execution_authorized',{p_release:release});
     if(consent.error||consent.data!==true){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     capacityClaimedDispatch=true;
   }else if(postpaid&&replacement){
     const evidence=await authenticatedTask4aReplacementCheckpoint();
     const previous=readDeveloperHandoff(priorBody,key,0);
     if(previous.authorityKind!=='task4a-developer'||previous.taskId!==task.id||
       previous.projectId!==c.projectId||previous.approvalId!==a.id||
       previous.accountId!==a.account_id||previous.scopeHash!==c.scopeHash||
       previous.contractHash!==c.contractHash||previous.baselineSha!==c.baselineSha||
       previous.releaseSha!=='25363d8cd0906e7915c4e0aa6443142a95a76c20'){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     const ready=await db.rpc<boolean>('task4a_replacement_authorized',{
       p_release:release,p_evidence:evidence.evidence
     });
     if(ready.error||ready.data!==true){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     replacementClaimedDispatch=true;
   }else if(postpaid){
     const priorReceipt=task.external.receipt as {outcome?:string;run_id?:number;pr_url?:string|null}|undefined;
     if(issue!==969||priorReceipt?.outcome!=='BLOCKED'||priorReceipt.run_id!==42102615797||
       priorReceipt.pr_url!==null){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     let previous:ReturnType<typeof readDeveloperHandoff>;
     try{previous=readDeveloperHandoff(priorBody,key,0);}catch{await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     if(previous.authorityKind!=='task4a-developer'||
       previous.taskId!==task.id||previous.projectId!==c.projectId||
       // The audited mistaken generic approval is the chain parent, but the
       // original signed issue still belongs to the historical paid approval.
       previous.approvalId!==(a.developer_authority?.task4aPostpaid?.genericConflictApprovalId===a.previous_developer_approval_id
         ?a.developer_authority.task4aPostpaid?.priorApprovalId:a.previous_developer_approval_id)||
       previous.accountId!==a.account_id||previous.scopeHash!==c.scopeHash||
       previous.contractHash!==c.contractHash||previous.baselineSha!==c.baselineSha||
       previous.releaseSha!==task.external.developerReleaseSha){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     const {data:offer,error:offerError}=await db.rpc<{
       ready:boolean;digest?:string;proposal?:{approvalId:string;
         authorityReceiptId:string;redispatchReceiptId:string}
     }>('task4a_postpaid_paid_proposal',{p_release:release});
     if(offerError||offer?.ready!==true||!offer.digest||
       offer.proposal?.approvalId!==a.id){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     const {data:events,error:eventsError}=await db.from('project_events')
       .select('id,event,data,created_at').eq('project_id',c.projectId)
       .in('event',['task4a_postpaid_owner_authorized',
         'task4a_postpaid_redispatch_authorized','task4a_postpaid_paid_authorized'])
       .returns<{id:string;event:string;created_at:string;data:{
         ownerId:string;consentDigest:string;newApprovalId?:string;
         redispatchReceiptId?:string;proposal?:unknown
       }}>();
     if(eventsError||!events||events.length!==3){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     const by=(event:string)=>events.find(e=>e.event===event);
     const authorityReceipt=by('task4a_postpaid_owner_authorized');
     const redispatchReceipt=by('task4a_postpaid_redispatch_authorized');
     const paidReceipt=by('task4a_postpaid_paid_authorized');
     if(!authorityReceipt||!redispatchReceipt||!paidReceipt||
       authorityReceipt.id!==offer.proposal.authorityReceiptId||
       authorityReceipt.data.newApprovalId!==a.id||
       authorityReceipt.data.consentDigest!==a.developer_authority.task4aPostpaid?.ownerDigest||
       redispatchReceipt.id!==offer.proposal.redispatchReceiptId||
       redispatchReceipt.data.ownerId!==authorityReceipt.data.ownerId||
       paidReceipt.data.ownerId!==authorityReceipt.data.ownerId||
       paidReceipt.data.redispatchReceiptId!==redispatchReceipt.id||
       paidReceipt.data.consentDigest!==offer.digest||
       JSON.stringify(paidReceipt.data.proposal)!==JSON.stringify(offer.proposal)){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     const failedRun=await client.actions.getWorkflowRun({
       owner:binding.owner,repo:binding.repo,run_id:42102615797
     });
     if(failedRun.data.status!=='completed'||failedRun.data.conclusion!=='failure'||
       failedRun.data.path!=='.github/workflows/autonomous-development.yml'||
       failedRun.data.head_branch!=='main'){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     // A cross-repository or truncated inventory can never permit another run.
     // Later genuine original-issue dispatches are a permanent single-claim stop.
     const runs=await client.actions.listWorkflowRunsForRepo({
       owner:binding.owner,repo:binding.repo,event:'workflow_dispatch',
       created:'>='+authorityReceipt.created_at,per_page:100
     });
     if(runs.data.total_count>100||runs.data.workflow_runs.some(run=>
       run.path==='.github/workflows/autonomous-development.yml')){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     postpaidClaimedDispatch=true;
   }else if(authority.authorityKind==='task4a-developer'&&
      a.developer_authority?.task4aRecovery?.version==='preinference-invalid-handoff-v1'){
     // The first issue rewrite succeeded, but GitHub rejected the malformed
     // workflow_dispatch *after* the existing SQL claim was consumed. The
     // currently signed issue is Task4A-bound, not the historical ordinary
     // approval. Never reset that claim or trust an unsigned retry.
     let priorProof:ReturnType<typeof readDeveloperHandoff>;
     try{priorProof=readDeveloperHandoff(priorBody,key,
       Date.parse(String(task.external.dispatchStartedAt??'')));}catch{await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     const failure=task.external.receipt as {outcome?:string;run_id?:number;pr_url?:string|null}|undefined;
     if(issue!==969||failure?.outcome!=='BLOCKED'||failure?.run_id!==41673059705||
       failure?.pr_url!==null||priorProof.projectId!==c.projectId||
       priorProof.taskId!==task.id||priorProof.scopeHash!==c.scopeHash||
       priorProof.contractHash!==c.contractHash||priorProof.baselineSha!==c.baselineSha){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     if(priorProof.authorityKind==='task4a-developer'){
       // The exact prior signed handoff remains on issue #969 after the
       // original dispatch failed. Owner-governed authority succession MUST
       // authenticate that signed old approval and the immutable renewal.
       const renewal=a.developer_authority?.task4aOwnerRenewal;
       if(renewal?.version==='blocked-dispatch-owner-v1'){
         if(priorProof.approvalId!==renewal.previousApprovalId||
            priorProof.task4aContinuationId!==renewal.previousContinuationId||
            priorProof.releaseSha!==task.external.developerReleaseSha||
            priorProof.accountId!==a.account_id||
            a.previous_developer_approval_id!==renewal.previousApprovalId||
            renewal.originalClaimId!=='283dd2c4-5bac-4804-b8ed-3358c22896b0'){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
         const {data:ownerRecovery,error:ownerRecoveryError}=await db.from('project_events')
           .select('id,data').eq('project_id',c.projectId)
           .eq('event','task4a_blocked_dispatch_owner_recovered')
           .maybeSingle<{id:string;data:{newNativeApprovalId:string;newContinuationId:string;previousNativeApprovalId:string;originalFailedClaimId:string;consentDigest:string;proposal:{productionReleaseSha:string}}}>();
         if(ownerRecoveryError||!ownerRecovery||
            ownerRecovery.data.newNativeApprovalId!==a.id||
            ownerRecovery.data.newContinuationId!==authority.task4aContinuationId||
            ownerRecovery.data.previousNativeApprovalId!==renewal.previousApprovalId||
            ownerRecovery.data.originalFailedClaimId!==renewal.originalClaimId||
            ownerRecovery.data.consentDigest!==renewal.consentDigest||
            ownerRecovery.data.proposal.productionReleaseSha!==renewal.productionReleaseSha){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
       }else if(priorProof.approvalId!==a.id||
                priorProof.task4aContinuationId!==authority.task4aContinuationId||
                priorProof.releaseSha!==task.external.developerReleaseSha||
                priorProof.accountId!==a.account_id){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
       // Recovery-only consent cannot authorize the native workflow. Require
       // the independent exact paid consent, with a freshly qualified digest.
       const {data:offer,error:offerError}=await db.rpc<{
        ready:boolean;digest?:string;proposal?:{originalClaimId:string;approvalId:string;
         recoveryReceiptId:string;recoveryDigest:string}
       }>('task4a_paid_execution_proposal',{p_release:release});
       if(offerError||offer?.ready!==true||!offer.digest||offer.proposal?.approvalId!==a.id){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
       const [{data:recovery,error:recoveryError},{data:paid,error:paidError}]=await Promise.all([
        db.from('project_events').select('id,data').eq('project_id',c.projectId)
         .eq('event','task4a_failed_dispatch_owner_authorized')
         .maybeSingle<{id:string;data:{consentDigest:string;originalClaimId:string;
          recoveryOnly:boolean;dispatchAuthorized:boolean}}>(),
        db.from('project_events').select('id,data').eq('project_id',c.projectId)
         .eq('event','task4a_failed_dispatch_paid_execution_authorized')
         .maybeSingle<{id:string;data:{consentDigest:string;recoveryReceiptId:string;
          recoveryConsentDigest:string;originalClaimId:string;proposal:unknown}}>()
       ]);
       if(recoveryError||paidError||!recovery||!paid||
          recovery.id!==offer.proposal.recoveryReceiptId||
          recovery.data.recoveryOnly!==true||recovery.data.dispatchAuthorized!==false||
          recovery.data.consentDigest!==offer.proposal.recoveryDigest||
          recovery.data.originalClaimId!==offer.proposal.originalClaimId||
          paid.data.recoveryReceiptId!==recovery.id||
          paid.data.recoveryConsentDigest!==recovery.data.consentDigest||
          paid.data.originalClaimId!==offer.proposal.originalClaimId||
          paid.data.consentDigest!==offer.digest||
          JSON.stringify(paid.data.proposal)!==JSON.stringify(offer.proposal)){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
       // GitHub acceptance is external to Postgres. A missing/partial run
       // inventory is uncertainty, NOT evidence permitting another dispatch.
       const runs=await client.actions.listWorkflowRunsForRepo({
        owner:binding.owner,repo:binding.repo,event:'workflow_dispatch',
        created:'>=2026-11-05T13:43:41Z',per_page:100
       });
       if(runs.data.total_count>100||runs.data.workflow_runs.some(run=>
          run.path==='.github/workflows/autonomous-development.yml')){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
       recoveredClaimedDispatch=true;
     }else if(priorProof.authorityKind==='ordinary-developer'){
       if(priorProof.approvalId!==a.previous_developer_approval_id){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
       const run=await client.actions.getWorkflowRun({...binding,run_id:41673059705});
       if(run.data.conclusion!=='failure'||run.data.status!=='completed'||
          run.data.head_sha!==task.external.developerReleaseSha||
          run.data.event!=='issues'){await refuse('one_off_predecessor_or_consent_mismatch');continue;}
     }else{await refuse('one_off_predecessor_or_consent_mismatch');continue;}

   }
  }else if(firstRun){
   const through=await firstRunDispatchIssue({db,client,binding,task,key,ordinary:authority.authorityKind==='ordinary-developer',accountId:a.account_id,context:c});
   if(through==='unchecked'){
    if(task.external.attempted||task.external.issueNumber){await refuse('first_dispatch_already_attempted');continue;}
   }else if('refusal' in through){await refuse(through.refusal,through.detail);continue;}
   else firstRunIssue=through.issue;
  }else if(task.external.attempted||task.external.issueNumber){await refuse('first_dispatch_already_attempted');continue;}
  const claim=pregrantTransport
   ?await db.rpc<boolean>('developer_claim_pregrant_transport',{p_approval:a.id,p_target:release})
   :capacityClaimedDispatch
   ?await db.rpc(verifierExecution?'task4a_verifier_execution_claim':finalExecution?'task4a_final_execution_claim':'task4a_capacity_execution_claim',{p_release:release})
   :replacementClaimedDispatch
   ?await db.rpc('task4a_replacement_claim',{p_release:release})
   :postpaidClaimedDispatch
   ?await db.rpc('task4a_postpaid_claim',{p_release:release})
   :recoveredClaimedDispatch
   ?await db.rpc('task4a_claim_failed_dispatch',{p_release:release})
   :await db.rpc('developer_claim_dispatch',{p_approval:a.id,p_release:release});
  if(claim.error||claim.data!==true){await refuse('claim_refused');continue;}
  const claimed=await readTask(task.id);
  // An uncertain external acceptance retains the single dispatch claim. Never retry creation automatically.
  if(a.previous_developer_approval_id&&!firstRun){
   try{
    await client.issues.update({...binding,issue_number:issue,body});
    await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(issue)}});
   }catch(error){await refuse('dispatch_transport_failed',error);throw error;}
   if(capacityClaimedDispatch){
    const sent=await db.rpc<boolean>(verifierExecution?'task4a_verifier_execution_submitted':finalExecution?'task4a_final_execution_submitted':'task4a_capacity_execution_submitted',{p_release:release});
    if(sent.error||sent.data!==true)throw Error('Capacity successor dispatch accepted but audit failed; no retry permitted');
   }else if(replacementClaimedDispatch){
    const sent=await db.rpc<boolean>('task4a_replacement_record_submitted',{p_release:release});
    if(sent.error||sent.data!==true)throw Error('Replacement accepted but audit failed; no retry permitted');
   }else if(postpaidClaimedDispatch){
    const sent=await db.rpc<boolean>('task4a_postpaid_record_submitted',{p_release:release});
    if(sent.error||sent.data!==true)throw Error('GitHub accepted same-task dispatch but audit failed; no retry allowed');
   }else if(recoveredClaimedDispatch){
    const sent=await db.rpc<boolean>('task4a_record_failed_dispatch_submitted',{p_release:release});
    if(sent.error||sent.data!==true)throw Error('GitHub accepted recovered dispatch; immutable receipt storage failed; no retry permitted');
   }else{
    await save(claimed,'submitted','Owner-authorized original task continuation dispatched.',{...claimed.external,attempted:true,developerDispatchRunPending:true});
   }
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
// Invoked only after a digest-bound original-owner consent. This is Katie's
// existing native dispatcher scoped to one exact saved development task.
export async function dispatchTask4aFailedDispatchOnce(){
 return dispatchOrdinaryNativeDevelopment('d0e41ff5-149e-4319-9e65-dcc605fb75da');
}
export async function dispatchTask4aPostpaidOnce(){
 return dispatchOrdinaryNativeDevelopment('d0e41ff5-149e-4319-9e65-dcc605fb75da');
}
export async function dispatchTask4aReplacementOnce(){
 return dispatchOrdinaryNativeDevelopment('d0e41ff5-149e-4319-9e65-dcc605fb75da',true);
}
export async function dispatchTask4aCapacityOnce(){
 return dispatchOrdinaryNativeDevelopment('d0e41ff5-149e-4319-9e65-dcc605fb75da',false,true);
}

export async function dispatchOwnerRenewedNativeDevelopment() {
 await storePendingCheckpointEvidence().catch(()=>0);
 if(await dispatchOrdinaryNativeDevelopment())return true;
 const release=process.env.VERCEL_GIT_COMMIT_SHA;
 if(process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT!=='production'||process.env.KATIE_FULL_BENCHMARK_DISPATCH!=='enabled'||
    process.env.KATIE_NATIVE_BENCHMARK_DISPATCH!=='enabled'||process.env.KATIE_BENCHMARK_PAID_EXECUTION!=='enabled'||!release||!/^[a-f0-9]{40}$/.test(release))return false;
 const db=getSupabaseAdminClient(),key=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
 if(!key||key.length<32)return false;
 if(await dispatchOwnerAmendmentSuccessor(db,key,release))return true;
 if(await dispatchOwnerResourceAmendment(db,key,release))return true;
 if(await recoverOwnerRenewalPaidSuccessor(db,key,release))return true;
 if(await recoverOwnerRenewalPregrant(db,key,release))return true;
 const {data:rows,error}=await db.from('benchmark_development_renewals').select('*').order('created_at',{ascending:false}).limit(8).returns<{id:string;approval_id:string;previous_approval_id:string;prior_run:number;receipt:unknown}>();
 if(error)throw Error('Development renewal inspection failed');
 for(const renewal of rows??[]){
  const {data:amended}=await db.from('benchmark_development_resource_amendments').select('id').eq('renewal_id',renewal.id).maybeSingle();if(amended)continue;
  const {data:sent}=await db.from('benchmark_development_renewal_dispatches').select('renewal_id').eq('renewal_id',renewal.id).maybeSingle();if(sent)continue;
  const {data:a}=await db.from('benchmark_native_spending_approvals').select('*').eq('id',renewal.approval_id).maybeSingle<{id:string;task_id:string;project_id:string;trial_id:string;continuation_id:string;deadline:string;consumed_at:string|null;revoked_at:string|null}>();
  if(!a||a.consumed_at||a.revoked_at||Date.parse(a.deadline)<=Date.now())continue;
  const task=await readTask(a.task_id);
  if(task.status!=='dispatching'||task.external.developmentRenewalId!==renewal.id)continue;
  const c=await getDevelopmentProjectContext(task.id);if(!c||c.projectId!==a.project_id)continue;
  const saved=receiptSchema.safeParse(task.external.receipt);
  if(!saved.success||saved.data.outcome!=='BLOCKED'||saved.data.pr_url||saved.data.tested_head_sha||saved.data.reviewed_head_sha||saved.data.checks.build!=='failure')continue;
  const client=github(),binding=await repository(task),issue=Number(task.external.issueNumber);
  const {data:run}=await client.actions.getWorkflowRun({owner:binding.owner,repo:binding.repo,run_id:saved.data.run_id});
  if(run.status!=='completed'||run.conclusion!=='failure'||run.repository.full_name!==binding.fullName||run.head_repository?.full_name!==binding.fullName||run.head_branch!=='main'||
     !['issues','workflow_dispatch'].includes(run.event)||run.path!=='.github/workflows/autonomous-development.yml'||run.head_sha===release)continue;
  const {data:main}=await client.repos.getCommit({owner:binding.owner,repo:binding.repo,ref:'main'});if(main.sha!==release)continue;
  const artifacts=await client.actions.listWorkflowRunArtifacts({owner:binding.owner,repo:binding.repo,run_id:run.id,per_page:20});
  const artifact=artifacts.data.artifacts.find(x=>x.name==='agent-completion'&&!x.expired&&x.size_in_bytes<=1_000_000);if(!artifact)continue;
  const downloaded=await client.actions.downloadArtifact({owner:binding.owner,repo:binding.repo,artifact_id:artifact.id,archive_format:'zip'});
  const receipt=parseCompletionReceipt(completionJson(Buffer.from(downloaded.data as ArrayBuffer)),binding.fullName,issue,run.id,run.conclusion,acceptanceBinding(c));
  if(digest(receipt)!==digest(saved.data))continue;
  const {data:existing}=await client.issues.get({owner:binding.owner,repo:binding.repo,issue_number:issue});
  const body=unpackDevelopmentRequest(existing.body??'');
  if(existing.user?.login.toLowerCase()!==binding.owner.toLowerCase()||!body.startsWith(marker(task)+'\n\n')||
    [...body.matchAll(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/g)].length!==1)continue;
  const {data:bound}=await db.from('benchmark_development_dispatches').select('*').eq('task_id',task.id).maybeSingle<{contract_hash:string;trial_id:string;benchmark_contract_hash:string}>();
  if(!bound||bound.contract_hash!==c.contractHash||bound.trial_id!==a.trial_id)continue;
  // Check the original authenticated authority even though its transport window expired.
  const prior=readNativeHandoff(body,key,0);
  if(prior.taskId!==task.id||prior.approvalId!==renewal.previous_approval_id||prior.trialId!==a.trial_id||prior.projectId!==c.projectId||prior.contractHash!==c.contractHash||prior.benchmarkContractHash!==bound.benchmark_contract_hash||prior.baselineSha!==c.baselineSha)continue;
  if(digest(receipt)!==digest(renewal.receipt)||run.id!==renewal.prior_run)continue;
  const handoff={taskId:task.id,trialId:a.trial_id,approvalId:a.id,projectId:a.project_id,continuationId:a.continuation_id,
    developmentRenewalId:renewal.id,contractHash:c.contractHash,benchmarkContractHash:bound.benchmark_contract_hash,baselineSha:c.baselineSha,
    expiresAt:Math.min(Date.now()+30*60*1000,Date.parse(a.deadline))};
  const header=encodeNativeHandoff({...handoff,productionRuntime:sealNativeProductionRuntime(process.env.SUPABASE_SERVICE_ROLE_KEY??'',handoff,key)},key);
  const claimed=await db.rpc('benchmark_claim_development_renewal_dispatch',{p_renewal:renewal.id,p_receipt:receipt,p_release:release});
  if(claimed.error||claimed.data!==true)return false;
  await client.issues.update({owner:binding.owner,repo:binding.repo,issue_number:issue,body:packDevelopmentRequest(body.replace(/<!-- katie-native-benchmark:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/,header),marker(task))});
  await client.actions.createWorkflowDispatch({owner:binding.owner,repo:binding.repo,workflow_id:'autonomous-development.yml',ref:'main',inputs:{issue_number:String(issue)}});
  return true;
 }
 return false;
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
  if(!task.external.ownerSuccessorConsentId&&task.external.resourceAmendmentId&&!task.external.resourceAmendmentSince)return persist(task,task.status,'Waiting for the owner-approved resource amendment dispatch; original failed attempts remain recorded.');
  if((!task.external.resourceAmendmentId||task.external.ownerSuccessorConsentId)&&task.external.paidSuccessorId&&!task.external.paidSuccessorSince)return persist(task,task.status,'Waiting for the single instrumented successor dispatch; prior paid calls and receipt remain preserved.');
  if(!task.external.resourceAmendmentId&&!task.external.paidSuccessorId&&task.external.pregrantRecoveryId&&!task.external.pregrantRecoverySince)return persist(task,task.status,'Waiting for verified pregrant recovery dispatch; original authority and receipt remain preserved.');
  if(task.external.developmentRenewalId&&!task.external.developmentRenewalSince)return persist(task,task.status,'Waiting for the owner-authorized renewal dispatch; the predecessor receipt remains preserved.');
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
    if(typeof task.external.providerExecutionRelease==='string'&&run.head_sha!==task.external.providerExecutionRelease)continue;
    if(task.external.checkpointRecoveryAuthorizationId&&(!task.external.checkpointRecoveryDispatchClaimedAt||run.event!=='workflow_dispatch'||Date.parse(run.created_at)<Date.parse(String(task.external.checkpointRecoveryDispatchClaimedAt))))continue;
    if(!task.external.ownerSuccessorConsentId&&typeof task.external.resourceAmendmentSince==='string'&&(new Date(run.created_at).getTime()<Date.parse(task.external.resourceAmendmentSince)||run.head_sha!==task.external.resourceAmendmentRelease||run.event!=='workflow_dispatch'))continue;
    if((!task.external.resourceAmendmentId||task.external.ownerSuccessorConsentId)&&typeof task.external.paidSuccessorSince==='string'&&(new Date(run.created_at).getTime()<Date.parse(task.external.paidSuccessorSince)||run.head_sha!==task.external.paidSuccessorRelease||run.event!=='workflow_dispatch'))continue;
    if(!task.external.resourceAmendmentId&&!task.external.paidSuccessorId&&typeof task.external.pregrantRecoverySince==='string'&&(new Date(run.created_at).getTime()<Date.parse(task.external.pregrantRecoverySince)||run.head_sha!==task.external.pregrantRecoveryRelease||run.event!=='workflow_dispatch'))continue;
    if (!task.external.resourceAmendmentId&&!task.external.paidSuccessorId&&!task.external.pregrantRecoveryId&&typeof task.external.developmentRenewalSince==='string' && (new Date(run.created_at).getTime()<Date.parse(task.external.developmentRenewalSince)||run.head_sha!==task.external.developmentRenewalRelease||run.event!=='workflow_dispatch'))continue;
    if (!task.external.developmentRenewalId && typeof task.external.startupRecoverySince==='string' && (new Date(run.created_at).getTime()<Date.parse(task.external.startupRecoverySince)||run.head_sha!==task.external.startupRecoveryRelease||run.event!=='workflow_dispatch'))continue;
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
    if(task.external.checkpointRecoveryAuthorizationId&&receipt.outcome==='READY'&&(receipt.tested_head_sha!==task.external.checkpointRecoveryCandidate||receipt.reviewed_head_sha!==task.external.checkpointRecoveryCandidate))throw Error('Recovered review did not retain the authorized original implementation');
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
    if(receipt.outcome!=='READY'&&project&&!task.external.providerExecutionRelease&&!receipt.providerExecutionEvidence){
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

// The same accepted implementation can survive an unsuccessful outer workflow.
// Persist this as settlement evidence, never as a fabricated READY receipt.
export async function retainedDevelopmentEvidence(task: AgentTask, project: ProjectAcceptanceBinding, browserAcceptance: unknown) {
  const settlement = await loadRetainedReviewSettlement(task, project);
  if (!settlement) throw Error('Authenticated retained review settlement required');
  const acceptance = projectAcceptanceSchema.parse(browserAcceptance);
  if (!acceptance.passed || acceptance.projectId !== project.projectId || acceptance.contractHash !== project.contractHash
    || acceptance.headSha !== settlement.candidateSha || acceptance.checks.length !== project.scenarioNames.length
    || acceptance.checks.some((check,i) => !check.passed || check.name !== project.scenarioNames[i])) {
    throw Error('Actual candidate-bound browser acceptance required for retained development');
  }
  const source = await retainedReviewSource(github(), await repository(task), settlement);
  return {...source,projectAcceptance:acceptance};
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
  if (task.status === 'blocked' && (task.external.receipt as {outcome?:unknown}|undefined)?.outcome === 'BLOCKED') {
    const settlement = await loadRetainedReviewSettlement(task, project);
    if (!settlement) throw Error('Head-bound project acceptance required before preview delivery');
    const client = github(), binding = await repository(task);
    await retainedReviewSource(client, binding, settlement);
    const deployments = await client.repos.listDeployments({owner:binding.owner,repo:binding.repo,sha:settlement.candidateSha,per_page:20});
    const deadline = Date.now()+45000;
    for (const deployment of deployments.data) {
      if (Date.now() >= deadline) break;
      if (deployment.creator?.login?.toLowerCase() !== 'vercel[bot]' || deployment.sha !== settlement.candidateSha
        || deployment.production_environment !== false || !/^preview(?:\s|$|[-_/])/i.test(deployment.environment)) continue;
      const {data:statuses} = await client.repos.listDeploymentStatuses({owner:binding.owner,repo:binding.repo,deployment_id:deployment.id,per_page:1});
      const status = statuses[0];
      const url = status?.state === 'success' && status.creator?.login?.toLowerCase() === 'vercel[bot]'
        ? immutablePreviewUrl(status.environment_url, approvedOrigins) : null;
      if (url && (!status.environment || status.environment === deployment.environment)) {
        // Re-read the authenticated checkpoint before returning external evidence.
        const after = await loadRetainedReviewSettlement(task,project);
        if (!after || digest(after) !== digest(settlement)) throw Error('Retained review settlement changed during preview verification');
        return {url,headSha:deployment.sha,deploymentId:deployment.id,statusId:status.id,provider:'vercel',immutable:true};
      }
    }
    return null;
  }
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




