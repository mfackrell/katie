import {rpc} from './store';
import {measureDeliverable} from './review-length';
import {readOnlyRepositoryObjective,DEFAULT_WORK_OUTPUT_TOKENS,RESEARCH_TOOL_TOKENS_PER_CALL,type Claim} from './types';
import {SPECIFICATION_STAGE_TOKENS} from '@/lib/projects/specification-recovery';

export const CONTINUATION_SPECIFICATION_TOKENS={compose:30000,review:18000,revision:24000,review_again:18000} as const;
function specificationStages(claim:Claim){return (claim.mission.project_evidence as {specificationBudget?:{version?:number}}|null)?.specificationBudget?.version===2?CONTINUATION_SPECIFICATION_TOKENS:SPECIFICATION_STAGE_TOKENS;}
/** metered: the project's usage is recorded and never a limit (project_usage_metered); remainingTokens is then what one call can hold. */
export type MissionCapacity={authorized:boolean;remainingTokens:number;callsRemaining:number;routingCallsRemaining:number;metered?:boolean;reason?:string};
export const DEFAULT_MISSION_INPUT_LIMIT=48000;
export const PROJECT_MANAGEMENT_INPUT_LIMIT=96000;
/** The specification mission of a covered project (lib/projects/worker.ts marks it): its plan is revised until the independent review approves it. */
export const isPlanRevision=(mission:{project_kind?:unknown;project_evidence?:unknown})=>
 mission.project_kind==='specification'&&(mission.project_evidence as {planRevision?:unknown}|null)?.planRevision===true;
export function developmentPackageInputLimit(role:'compose'|'review',game:boolean):number{
 return role==='review'&&game?96000:DEFAULT_MISSION_INPUT_LIMIT;
}
/** What one request of a saved lifecycle assignment can hold, for the contract its lead gives it. PostgreSQL applies the
 * same rule (project_lifecycle_context_limit), and missionInputLimit never gives the same assignment less. */
export function lifecycleContextLimit(role:unknown,mission:{project_kind?:unknown;project_evidence?:unknown}|null|undefined):number{
 const evidence=mission?.project_evidence as {projectProfile?:unknown;gameContract?:unknown;gameRules?:unknown}|null|undefined;
 const present=(v:unknown)=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const gameSpecification=['compose','review','revise'].includes(String(role))&&mission?.project_kind==='specification'&&evidence?.projectProfile==='game';
 const gameAssessment=role==='review'&&mission?.project_kind==='assessment'&&(present(evidence?.gameContract)||present(evidence?.gameRules));
 return gameSpecification||gameAssessment?96000:DEFAULT_MISSION_INPUT_LIMIT;
}
/** What a request may hold. A report that its reviewer returned travels with that review: its request is composed for the
 * size of its first version and takes that of the review only where it cannot be shortened to it. */
export function missionInputLimit(claim:Claim):number {
 const returned=claim.job.role==='revise'&&Boolean(claim.mission.project_id)&&['development','assessment'].includes(claim.mission.project_kind??'');
 return returned?developmentPackageInputLimit('review',true):composedInputLimit(claim);
}
/** The size a request is composed for. */
export function composedInputLimit(claim:Claim):number {
 const evidence=claim.mission.project_evidence as {projectProfile?:string;gameContract?:unknown;gameRules?:unknown;savedSpecificationCheckpoint?:unknown;specificationRecovery?:unknown;repositoryReading?:unknown;organizationNodeId?:unknown;providerContinuationWindow?:unknown}|null;
 // Management evidence includes source history, current SMART contracts and
 // worker results. Reuse the existing evidence envelope only for a project-
 // bound management assignment; native claim/node and financial admission still
 // validate the actual reporting identity before inference. Raw tasks and
 // worker SMART admission retain their separate original bounds.
 const management=Boolean(claim.mission.project_id)&&claim.mission.project_kind==='management'&&claim.job.role==='work'&&
  typeof claim.job.payload?.organizationNodeId==='string'&&claim.job.payload.organizationNodeId.length>0&&
  evidence?.organizationNodeId===claim.job.payload.organizationNodeId&&evidence?.providerContinuationWindow==null;
 // Signed continuation windows keep their prior ceiling; the older signed
 // package exception below remains independently applicable.
 if(management)return PROJECT_MANAGEMENT_INPUT_LIMIT;
 const finalStage=['compose','review','revise'].includes(claim.job.role);
 // Immutable source excerpts, a full candidate and independently scoped live
 // traces must fit together. This changes input capacity, not token authority:
 // native counting and the existing fenced reservation still admit each call.
 const repositoryAudit=Boolean(claim.mission.repository_id)&&readOnlyRepositoryObjective(claim.mission.objective);
 const operationalAudit=/\baudit\b/i.test(claim.mission.objective)&&/\b(?:workflow|operational|assignment histor|execution record)/i.test(claim.mission.objective);
 // The review and the revision of a plan read its complete text beside the research and all earlier findings.
 const reviewedSpecificationStage=isPlanRevision(claim.mission)||['review','revise'].includes(claim.job.role)&&claim.mission.project_kind==='specification'&&Boolean(claim.mission.project_id||evidence?.savedSpecificationCheckpoint&&evidence?.specificationRecovery);
 // A specification is written and reviewed against the source of its repository; both fit one request with the plan.
 const readSpecification=claim.mission.project_kind==='specification'&&Boolean(evidence?.repositoryReading);
 // The independent review of a finished milestone or project reads the complete approved plan beside the report and the
 // receipts of the work. Keep compose output bounds unchanged; native token/$ admission is authoritative.
 const completionReview=claim.job.role==='review'&&Boolean(claim.mission.project_id||evidence?.gameContract||evidence?.gameRules)&&['development','assessment'].includes(claim.mission.project_kind??'');
 // Signed package evaluation must retain the complete current contract and evidence.
 // Use the existing large-input envelope only for this delegated management work.
 const packageManagement=Boolean(claim.mission.project_id)&&claim.mission.project_kind==='management'&&claim.job.role==='work'&&typeof (claim.mission.project_evidence as {packageExecutionAuthorizationId?:unknown}|null)?.packageExecutionAuthorizationId==='string';
 if(completionReview)return developmentPackageInputLimit('review',true);
 return packageManagement||finalStage&&((evidence?.projectProfile==='game'&&claim.mission.project_kind==='specification')||reviewedSpecificationStage||readSpecification||repositoryAudit||operationalAudit)?96000:DEFAULT_MISSION_INPUT_LIMIT;
}
/** Size the first audited deliverable for its full evidence-backed scope. A
 * known short word cap stays small; an unbounded audit must not buy a predictably
 * truncated draft before receiving the already-supported 12K output envelope. */
export function missionOutputLimit(claim:Claim,input:string):number {
 if(typeof claim.job.payload?.specificationPatchBaseHash==='string'||claim.job.role==='revise'&&typeof claim.job.payload?.revisionPatchBaseHash==='string')return 3000;
 if(['compose','revise'].includes(claim.job.role)){
  if(claim.mission.project_kind==='specification'&&(claim.mission.project_evidence as {projectProfile?:string}|null)?.projectProfile==='game')return (claim.mission.project_evidence as {specificationBudget?:{version?:number}})?.specificationBudget?.version===2?10000:16000;
  // The text of a plan repeats its final browser contract in the last milestone, so it is longer than the size that is
  // counted for it. specificationRetryOutputLimit offers this only where usage is no limit.
  if(claim.mission.project_kind==='specification')return 12000;
  const limit=measureDeliverable(claim.mission.objective,'').wordLimit;
  return composedInputLimit(claim)>48000&&(limit===null||limit>1200)?12000:6000;
 }
 if(claim.job.role==='review'){
  // The existing fixed project phase contract has six required checks. Keep
  // those checks complete without reserving a second long-form report.
  if(claim.mission.project_kind==='specification')return 5000;
  if(!input.startsWith('Independent assessment:\n'))return 5000;
  const limit=measureDeliverable(claim.mission.objective,'').wordLimit;
  // Short artifacts need a full comparison, not another report. Keep all
  // acceptance checks while reserving a proportional structured verdict.
  return limit!==null&&limit<=1200?6000:10000;
 }
 return DEFAULT_WORK_OUTPUT_TOKENS;
}
export function fitsMissionEnvelope(instruction:string,input:string,inputLimit=48000){return instruction.length<=48000&&input.length<=inputLimit;}

/** A rejected reservation is NOT a provider call or a failed mission. */
export class MissionAdmissionError extends Error {
 constructor(readonly requestedTokens:number,readonly capacity:MissionCapacity|null,readonly admissionDiagnostic?:Record<string,unknown>){
  super(capacity?.reason??(capacity?.authorized
   ? `Model request requires ${requestedTokens} reserved tokens; ${capacity.remainingTokens} remain in the authorized allowance.`
   : 'Worker no longer authorized or mission allowance exhausted'));
  this.name='MissionAdmissionError';
 }
 get canTryAlternative(){return this.capacity?.authorized===true&&this.capacity.callsRemaining>0&&this.capacity.remainingTokens>0;}
}
export function researchToolCalls(remaining:number,inputTokens:number,outputTokens:number):number{
 if(![remaining,inputTokens,outputTokens].every(Number.isSafeInteger)||inputTokens<0||outputTokens<1)return 0;
 return Math.max(0,Math.min(4,Math.floor((remaining-inputTokens-outputTokens)/RESEARCH_TOOL_TOKENS_PER_CALL)));
}
// A schema retry may reserve less output, never more authority. Keep a useful
// minimum and protect every later stage exactly as on the first attempt.
export function specificationRoutingOutputFloor(claim:Claim,input:string){
 return typeof claim.job.payload?.specificationPatchBaseHash==='string'?3000:schemaRetry(claim)||softwarePlan(claim)?SOFTWARE_PLAN_OUTPUT:missionOutputLimit(claim,input);
}
// The least output a plan without a game is written with, whatever its allowance.
const SOFTWARE_PLAN_OUTPUT=6000;
function softwarePlan(claim:Claim){
 return claim.mission.project_kind==='specification'&&['compose','revise'].includes(claim.job.role)&&
  (claim.mission.project_evidence as {projectProfile?:string}|null)?.projectProfile!=='game';
}
function schemaRetry(claim:Claim){
 return claim.mission.project_kind==='specification'&&claim.job.role==='compose'&&
  (claim.mission.project_evidence as {specificationBudget?:{version?:number};projectProfile?:string}|null)?.specificationBudget?.version===1&&
  (claim.mission.project_evidence as {projectProfile?:string}|null)?.projectProfile==='game'&&
  typeof claim.job.result?.rejectedSpecification==='string';
}
/** cutOff: the request repeats one whose answer was cut off, with the output that answer needs. */
export async function specificationRetryOutputLimit(claim:Claim,inputTokens:number,desired:number,cutOff=false){
 const modern=(claim.mission.project_evidence as {specificationBudget?:{version?:number}}|null)?.specificationBudget?.version===2,software=!cutOff&&softwarePlan(claim)&&desired>SOFTWARE_PLAN_OUTPUT;
 if(!schemaRetry(claim)&&!software&&!(modern&&['compose','revise'].includes(claim.job.role)))return desired;
 const stages=specificationStages(claim),minimum=typeof claim.job.payload?.specificationPatchBaseHash==='string'?3000:6000;
 const future=claim.job.role==='revise'?stages.review_again:stages.review+stages.revision+stages.review_again;
 const capacity=await rpc<(MissionCapacity&{stageRemainingTokens:number})|null>('specification_call_capacity',{p_id:claim.job.id,p_lease:claim.job.lease});
 // Where usage is only recorded, later stages have their own room and need none kept from this call.
 const protectedTokens=capacity?.metered===true?0:future;
 const available=capacity?.authorized?Math.min(capacity.stageRemainingTokens,capacity.remainingTokens-protectedTokens)-inputTokens:0;
 // More output for a plan without a game is an offer where usage is only recorded. A limit on usage can count what a
 // request asks for in ways that are not visible here, so such a project asks for what it always did.
 if(software)return capacity?.metered===true&&Number.isSafeInteger(available)?Math.max(SOFTWARE_PLAN_OUTPUT,Math.min(desired,available)):SOFTWARE_PLAN_OUTPUT;
 if(!Number.isSafeInteger(available)||available<minimum)throw new MissionAdmissionError(inputTokens+minimum+protectedTokens,capacity?{...capacity,reason:`Specification retry cannot fit: counted input ${inputTokens}, minimum output ${minimum}, stage remaining ${capacity.stageRemainingTokens}, mission remaining ${capacity.remainingTokens}, protected future stages ${protectedTokens}. No provider call was authorized.`}:capacity);
 return Math.min(desired,available);
}
export async function explainAdmissionDenial(claim:Claim,requestedTokens:number,diagnostic?:Record<string,unknown>):Promise<never>{
 const value=await rpc<MissionCapacity|null>('mission_call_capacity',{p_id:claim.job.id,p_lease:claim.job.lease});
 const capacity=value&&typeof value==='object'&&typeof value.authorized==='boolean'
  &&Number.isFinite(value.remainingTokens)&&Number.isFinite(value.callsRemaining)?value:null;
 throw new MissionAdmissionError(requestedTokens,capacity,diagnostic);
}
/** A paid draft/retry cannot consume the allowance for its required reviewers.
 * The DB still atomically reserves each native-counted request and aggregate cost. */
export async function assertSpecificationStageCapacity(claim:Claim,requestedTokens:number,executionFloor=0){
 const budget=(claim.mission.project_evidence as {specificationBudget?:{version?:number}}|null)?.specificationBudget;
 if(claim.mission.project_kind!=='specification'||![1,2].includes(budget?.version??0))return;
 const stage=claim.job.role==='revise'?'revision':claim.job.job_key==='review_again'?'review_again':claim.job.role;
 if(!['compose','review','revision','review_again'].includes(stage))throw Error('Specification mission has an unbudgeted inference stage');
 const stages=specificationStages(claim);
 const cap=stages[stage as 'compose'|'review'|'revision'|'review_again'];
 const future=stage==='compose'?stages.review+stages.revision+stages.review_again
  :stage==='review'?stages.revision+stages.review_again
  :stage==='revision'?stages.review_again:0;
 const capacity=await rpc<(MissionCapacity&{stageRemainingTokens:number})|null>('specification_call_capacity',{p_id:claim.job.id,p_lease:claim.job.lease});
 // A stage's share and the room kept for later stages divide a limited allowance; a metered project has none to divide.
 const metered=capacity?.metered===true,protectedTokens=metered?0:future;
 if(!metered&&requestedTokens+executionFloor>cap||!capacity?.authorized||!Number.isFinite(capacity.stageRemainingTokens)||capacity.stageRemainingTokens<requestedTokens+executionFloor||capacity.remainingTokens<requestedTokens+executionFloor+protectedTokens)
  throw new MissionAdmissionError(requestedTokens+executionFloor+protectedTokens,capacity?{...capacity,reason:`Specification ${stage} request needs ${requestedTokens} tokens plus ${executionFloor} execution-output headroom; stage allowance remaining ${capacity.stageRemainingTokens}, mission allowance remaining ${capacity.remainingTokens}, protected future stages ${protectedTokens}. No provider call was authorized.`}:capacity);
}
/** All retries within one worker invocation share its original wall-clock window.
 * Reserve two minutes for persistence/cleanup before the worker lease ends. The lease says how long that window is: six
 * minutes, and twelve where usage is recorded and no limit (claim_mission_work_release_epoch), because such a step thinks
 * before it writes. The route that runs the steps lives as long as the longer lease (app/api/internal/missions/run). */
export function missionExecutionDeadline(claim:Claim,now=Date.now()){
 const lease=Date.parse(claim.job.lease_until);
 const mission=Date.parse(claim.mission.deadline??'');
 return Math.min(Number.isFinite(lease)?Math.min(lease-120_000,now+600_000):now+240_000,Number.isFinite(mission)?mission-5000:Infinity);
}
export function missionAttemptTimeout(deadline:number,outputTokens:number,now=Date.now(),thinks=false){
 // Long structured drafts are not given the same timeout as a short classifier.
 // This does NOT extend the caller's overall runtime, lease, or project deadline.
 // A request that thinks may use all of its room, and models write 60 to 120 tokens a second. An answer that ends at its
 // limit is repeated with less thought; one whose request ends before it is lost, and its use stays unknown for an hour.
 // So it has the most that one request of this runtime waits for its answer: five minutes without a word.
 return Math.min(thinks?290_000:outputTokens>=12000?180_000:90_000,deadline-now-5000);
}
/** Room to think, on top of the room for the text: a model that reasons spends both out of one limit, the thought first. */
export const THINKING_ROOM=12_000,PATCH_THINKING_ROOM=4_000;
const LEAST_THINKING_ROOM=2_000;
/** OpenAI's reasoning models. In a request that names no effort they answer without any thought. */
const reasons=(provider:string,model:string)=>provider==='openai'&&/^(?:gpt-(?:[5-9]|[1-9]\d)|o[1-9])/i.test(model)&&!/chat/i.test(model);
/**
 * What a step may think before it answers, or null where its request stays as it is. Only where usage is recorded and no
 * limit: anywhere else the thought would take the place of the text. A question that finds no answer changes nothing.
 */
export async function thinkingCapacity(claim:Claim,provider:string,model:string):Promise<MissionCapacity|null>{
 if(!claim.mission.project_id||!reasons(provider,model))return null;
 const capacity=await rpc<MissionCapacity|null>('mission_call_capacity',{p_id:claim.job.id,p_lease:claim.job.lease}).catch(()=>null);
 return capacity?.metered===true?capacity:null;
}
/** The tokens added to the output of a request that needs `tokens` without them. 0: there is no room for a useful thought. */
export function thinkingRoom(capacity:MissionCapacity|null,wanted:number,tokens:number):number{
 const room=capacity?Math.min(wanted,capacity.remainingTokens-tokens):0;
 return Number.isSafeInteger(room)&&room>=LEAST_THINKING_ROOM?room:0;
}

