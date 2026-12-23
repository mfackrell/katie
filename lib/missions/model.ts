import {assessmentVisualContent,type AssessmentVisualInput,type AssessmentVisualReceipt,type AcceptedAssessmentVisualContext} from '@/lib/projects/visual-acceptance';
import {executiveChoices} from '@/lib/projects/organization';
import {getAvailableProviders} from '@/lib/providers';
import {COMPACT_GAME_INSTRUCTION} from '@/lib/projects/game-specification-transport';
import {loadFullBenchmarkBinding} from '../../scripts/benchmark/full-project-gate.mjs';
import {missionReviewFormat,type ReviewFormat} from './review-format';
import {boundedModelSupported,rejectedBeforeInference} from '@/lib/orchestration/request-rejection';
import {jsonObjectInput} from './json-object-input';
import {shouldFallbackIncompleteReview} from './review-fallback.mjs';
import {GAME_SPECIFICATION_EXECUTION_RULES} from '@/lib/projects/game-specification-format';
import {projectPlanOutput} from '@/lib/projects/contract';
import { zodTextFormat } from 'openai/helpers/zod';
import {orchestrationChoices,orchestrationFailure,type OrchestrationChoice} from '@/lib/orchestration/routing';
import {boundedProvider} from '@/lib/orchestration/bounded-provider';
import { createHash, randomUUID } from 'node:crypto';
import { rpc } from './store';
import {finishMissionCall} from './provider-receipt';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import { calculate,planSchema,missionDeliverableSchema,missionRevisionPatchSchema,parseJSON,RESEARCH_TOOL_TOKENS_PER_CALL,type Claim } from './types';
import {MissionAdmissionError,explainAdmissionDenial,missionExecutionDeadline,missionAttemptTimeout,fitsMissionEnvelope,missionInputLimit,missionOutputLimit,assertSpecificationStageCapacity,specificationRoutingOutputFloor,specificationRetryOutputLimit,researchToolCalls,thinkingCapacity,thinkingRoom,THINKING_ROOM,PATCH_THINKING_ROOM,type MissionCapacity} from './request-budget';

const calculator={type:'function',name:'calculate',description:'Execute a deterministic arithmetic calculation. Numbers must come from supplied evidence or explicitly labeled assumptions.',strict:true,parameters:{type:'object',properties:{operation:{type:'string',enum:['add','subtract','multiply','divide','power']},values:{type:'array',items:{type:'number'},minItems:2,maxItems:12}},required:['operation','values'],additionalProperties:false}};
export class MissionModelFailure extends Error { constructor(message:string,readonly partial:Record<string,unknown>){super(message);this.name='MissionModelFailure';} }
// This is a local pre-send refusal, never evidence of a provider response.
// Only the immutable original assignment gets the additional owner-window fence.
class MissionBeforeProviderDispatchExpired extends Error {
 constructor(){super('Mission execution time window exhausted before dispatch; saved work remains intact');this.name='MissionBeforeProviderDispatchExpired';}
}
function originalMission79DispatchRemainingMs(claim:Claim,executionDeadline:number,now=Date.now()){
 if(claim.mission.project_id!=='fe9d2658-41e3-44c1-ae8e-a0cba98371fe'
   ||claim.mission.id!=='b7c2e557-83e1-41cb-b174-bdb0d77d12e5'
   ||claim.job.id!=='85e229aa-e571-43ef-9d4a-5cb64f4efcd1')return Infinity;
 const leaseUntil=Date.parse(claim.job.lease_until??'');
 const ownerCutoff=Date.parse(claim.mission.deadline??'');
 if(!Number.isFinite(leaseUntil)||!Number.isFinite(ownerCutoff)||!Number.isFinite(executionDeadline))return -Infinity;
 // Leave time for the provider handoff, never start it at or past a boundary.
 return Math.min(executionDeadline,leaseUntil,ownerCutoff)-now-5000;
}
export type ManagementModelResponse={text:string;hash:string;callId:string;requestHash:string;responseId:string;requestId:string;provider:string;model:string;status:string;output:unknown[];usage:unknown};
export type ModelResult={managementResponse?:ManagementModelResponse;visualReviewReceipt?:AssessmentVisualReceipt;text:string;sources:Array<{url:string;title:string}>;calculations:unknown[];model:string;provider?:string;routingReason?:string;attemptedModels?:string[];composerNotes?:string;requestedExecutionEffort?:string;specificationNormalization?:{candidateHash:string;expandedHash:string;operation:string;independentReviewRequired:boolean};revisionPatch?:{baseHash:string;resultHash:string;edits:Array<{before:string;after:string}>}};
type FullBinding={trial_id:string;account_id:string;benchmark_contract_hash:string;baseline_sha:string;model:string};
async function fullProjectBinding(claim:Claim):Promise<FullBinding|null>{
 if(!claim.mission.project_id)return null;
 return loadFullBenchmarkBinding(getSupabaseAdminClient(),claim.mission.project_id,process.env);
}
function fullBenchmarkAccounting(claim:Claim,ordinary=false){
 return {
  reserve:async(model:string,tokens:number,routing:boolean,callId=randomUUID())=>{
   if(!ordinary&&process.env.KATIE_BENCHMARK_PAID_EXECUTION!=='enabled')throw Error('Full benchmark paid execution is disabled');
   const receipt=await rpc<string|null>('benchmark_reserve_mission_call',{p_job:claim.job.id,p_lease:claim.job.lease,p_call:callId,p_model:model,p_tokens:tokens,p_routing:routing});
   if(!receipt)throw new MissionModelFailure('Full benchmark account denied atomic model-call admission',{admissionDenied:true,admissionReason:'atomic_benchmark_gate',requestedTokens:tokens});
   return callId;
  },
  finish:async(id:string,tokens:number|null)=>{await rpc('benchmark_finish_mission_call',{p_call:id,p_tokens:tokens});}
 };
}
export function isCreditExhaustion(error:unknown):boolean{
 const e=error as {status?:number;code?:string;error?:{code?:string;message?:string};message?:string}|null;
 const code=String(e?.code??e?.error?.code??'').toLowerCase();
 const message=String(e?.message??e?.error?.message??'').toLowerCase();
 return (e?.status===429||code==='insufficient_quota'||code==='billing_hard_limit_reached')&&
  (/credit|quota|balance|billing|insufficient/.test(message)||code==='insufficient_quota'||code==='billing_hard_limit_reached');
}
// Every stage and child mission routes against the active model registry. Only
// an unchanged, draft-blind review-contract response may be reused; the worker
// still validates its source provenance, and independently reviews the candidate.
async function trialProviderRequest<T>(
 claim:Claim,operation:'model-list'|'inference',requestHash:string,send:()=>Promise<T>,confirmedReceipt:(result:T)=>string|null,executionDeadline:number,
 capture?: (result:T)=>{text:string;status:string;model:string;output:unknown;usage:unknown},
):Promise<T>{
 const boundary={p_job:claim.job.id,p_lease:claim.job.lease};
 const request={p_job:claim.job.id,p_attempt:claim.job.lease,p_request:randomUUID(),p_operation:operation,p_hash:requestHash};
 try{
  if(!await rpc<boolean>('project_provider_request',request))throw Error('Trial provider admission denied');
 }catch{
  throw new MissionModelFailure('Trial provider admission could not be confirmed',{providerOutcomeUnresolved:true});
 }
 try{
  // Admission is not dispatch authorization after an arbitrary SQL/network delay.
  // An admitted but unsent original request retains its durable request fence;
  // the existing auditable mission stop prevents a duplicate paid inference.
  if(originalMission79DispatchRemainingMs(claim,executionDeadline)<1000)throw new MissionBeforeProviderDispatchExpired();
  const result=await send();
  const receipt=confirmedReceipt(result);
  if(!receipt)throw Error('Trial provider refused execution or returned an uncertain response');
  if(capture){
   // Preserve the exact response and its provider receipt before decision validation.
   const args={p_job:request.p_job,p_attempt:request.p_attempt,p_request:request.p_request,p_hash:request.p_hash,p_receipt:receipt,p_response:capture(result)};
   const persist=()=>rpc<boolean>('project_org_package_capture_response',args);
   const stored=await persist().catch(()=>persist()).catch(()=>false);
   if(!stored)throw Error('Paid package response checkpoint could not be confirmed');
  }else if(!await rpc<boolean>('project_provider_request',{...request,p_receipt:receipt}))
   throw Error('Trial provider result could not be confirmed');
  return result;
 }catch(error){
  // The committed fence is authoritative even if stopping the project fails.
  await rpc('project_provider_mission_stop',boundary).catch(()=>{});
  throw new MissionModelFailure(error instanceof Error?error.message:'Trial provider result is uncertain',{providerOutcomeUnresolved:true});
 }
}

export async function missionModel(claim:Claim,instruction:string,input:string,tools:'none'|'research'|'calculate'='none',reviewFormat?:ReviewFormat,visual?:AssessmentVisualInput):Promise<ModelResult>{
 const agent=claim.mission.team.find(a=>a.id===claim.job.agent_id);
 if(!agent)throw Error('Saved worker unavailable');
 if(tools==='research'&&!agent.config.research)throw Error('Research permission denied');
 if(!fitsMissionEnvelope(instruction,input,missionInputLimit(claim)))throw Error('Mission evidence exceeds bounded context. Narrow the objective or deliverable.');
 const checkpointStage=claim.job.role==='review'&&tools==='none'&&input.startsWith('AUTHORITATIVE_USER_TURNS:\n');
 const checkpointHash=checkpointStage?createHash('sha256').update(JSON.stringify({instruction,input,tools,...(reviewFormat?{reviewFormat}:{}),objective:claim.mission.objective,agent:claim.job.agent_id})).digest('hex'):null;
 const checkpoint=claim.job.payload?.reviewModelCheckpoint as {hash?:string;response?:ModelResult}|undefined;
 const savedReview=checkpointHash&&checkpoint?.hash===checkpointHash&&typeof checkpoint.response?.text==='string'
   &&typeof checkpoint.response.model==='string'&&Array.isArray(checkpoint.response.sources)&&Array.isArray(checkpoint.response.calculations)?checkpoint.response:null;
 const providerControlled=claim.mission.project_id
  ?await rpc<boolean>('project_provider_mode',{p_project:claim.mission.project_id}):false;
 const acceptedVisualReview=claim.mission.project_kind==='assessment'&&claim.job.role==='review'&&(claim.mission.project_evidence as {acceptedAssessmentAuthorizationId?:unknown}|null)?.acceptedAssessmentAuthorizationId!==undefined;
 if((visual||reviewFormat==='comparison_visual'||acceptedVisualReview)&&(!providerControlled||!visual||reviewFormat!=='comparison_visual'||tools!=='none'||claim.mission.project_kind!=='assessment'||claim.job.role!=='review'||claim.job.job_key!=='review'))throw Error('Screenshots are restricted to the authorized first assessment review');
 if(providerControlled){
  const boundary={p_job:claim.job.id,p_lease:claim.job.lease};
  if(claim.mission.project_kind==='management'&&tools!=='none')throw Error('Management tools must remain disabled');
  if(!await rpc<boolean>('project_provider_mission_live',boundary))throw Error('Trial assignment authority is unavailable');
  const visualContext=visual?await rpc<AcceptedAssessmentVisualContext|null>('project_org_accepted_assessment_visual_context',{p_project:claim.mission.project_id,...boundary}):null;
  if(visual&&(!visualContext||visualContext.projectId!==claim.mission.project_id||visualContext.authorizationId!==(claim.mission.project_evidence as {acceptedAssessmentAuthorizationId?:unknown}|null)?.acceptedAssessmentAuthorizationId))throw Error('Accepted assessment visual authority is unavailable');
  const visualTransport=visual&&visualContext?{...assessmentVisualContent(visualContext,visual),authorizationId:visualContext.authorizationId}:undefined;
  if(claim.mission.project_kind==='management'&&typeof (claim.mission.project_evidence as {packageExecutionAuthorizationId?:unknown}|null)?.packageExecutionAuthorizationId==='string'){
   const saved=await rpc<{text:string;status:string;model:string}|null>('project_org_package_saved_response',boundary);
   if(saved){if(saved.status!=='completed'||typeof saved.text!=='string'||!saved.text.trim())throw Error('Durable paid management response is incomplete; no paid replay permitted');
    return {text:saved.text,sources:[],calculations:[],model:saved.model,provider:'openai',routingReason:'Recovered exact durable paid management response'};}
  }
  if(savedReview)return savedReview;
  const executionDeadline=missionExecutionDeadline(claim);
  const provider=getAvailableProviders().find(candidate=>candidate.name==='openai');
  if(!provider)throw Error('Trial OpenAI connection unavailable');
  const models=await trialProviderRequest(claim,'model-list',createHash('sha256').update('openai:GET:/v1/models').digest('hex'),
   ()=>provider.listModels(),result=>Array.isArray(result)&&result.every(id=>typeof id==='string')?'model-catalog':null,executionDeadline);
  const modelId=['gpt-5.4','gpt-5.2','gpt-5'].find(id=>models.includes(id)&&boundedModelSupported(provider.name,id));
  if(!modelId)throw Error('No supported reasoning model is available through the trial connection');
  const choice={provider,modelId,reasoning:'Provider-account trial with a single bounded connection'};
  const result=await executeMissionModel(claim,instruction,input,tools,choice,executionDeadline,undefined,false,reviewFormat,false,false,false,true,visualTransport);
  const complete={...result,provider:provider.name,routingReason:choice.reasoning,attemptedModels:[provider.name+':'+modelId]};
  if(checkpointHash&&!await rpc<boolean>('checkpoint_mission_review_model',{p_id:claim.job.id,p_lease:claim.job.lease,p_hash:checkpointHash,p_response:complete}))
   throw Error('Worker no longer authorized to persist review checkpoint');
  return complete;
 }
 const fullBinding=await fullProjectBinding(claim);
 // One owner-approved project continuation binds research/specification/review
 // to a fixed verified-price transport. Actual atomic authorization remains
 // inside the canonical mission-call reservation, never this read.
 let continuation:{allowed_models:string[]}|null=null;
 if(claim.mission.project_id){
  const {data,error}=await getSupabaseAdminClient().from('project_continuation_authorizations')
   .select('allowed_models').eq('project_id',claim.mission.project_id)
   .maybeSingle<{allowed_models:string[]}>();
  // Older deployments/projects without this migration must fail closed for
  // this specific saved Task 4A, rather than silently using legacy free-dollar authority.
  if(error&&claim.mission.project_id==='6d1c29f1-b31e-47a5-aabb-cbcf1326f388')
   throw Error('Task 4A continuation financial admission unavailable');
  if(!error)continuation=data;
 }
 if(continuation&&tools==='research')
  throw Error('Task 4A continuation does not authorize paid live web tools; reuse the completed source research');
 const continuationModel=continuation?'openai:gpt-5.6-sol':null;
 if(continuationModel&&continuation&&!continuation.allowed_models.includes(continuationModel))
  throw Error('Continuation model is not on the owner-approved list');
 const ordinaryAuthority=claim.mission.project_id?await rpc<{bound:boolean;live:boolean;model:string}|null>('developer_bound_mission_authority',{p_mission:claim.mission.id}):null;
 const ordinary=Boolean(ordinaryAuthority?.bound);
 if(ordinary&&(!ordinaryAuthority?.live||ordinaryAuthority.model!=='gpt-5.3-codex'||process.env.KATIE_NATIVE_BENCHMARK_DISPATCH!=='enabled'))throw Error('Ordinary lifecycle authority is unavailable; no generic fallback permitted');
 const metered=Boolean(fullBinding)||ordinary;
 if(fullBinding&&process.env.KATIE_FULL_BENCHMARK_DISPATCH!=='enabled')
  throw Error('Full benchmark dispatch is disabled for this project; no generic model route is permitted');
 if(fullBinding&&(fullBinding.model!=='gpt-5.3-codex'||fullBinding.baseline_sha!=='0015bcdb8ac9ad94b7c74d1a4cd76737903b1319'))
  throw Error('Full benchmark frozen execution policy mismatch');
 if(fullBinding&&process.env.KATIE_BENCHMARK_PAID_EXECUTION!=='enabled')
  throw Error('Full benchmark paid execution is disabled');
 // Take Eleven's frozen tool profile has no premium/search tools. Its supplied
 // issue and contract are sufficient evidence for every DO phase.
 if(ordinary&&tools==='research')throw Error('Ordinary lifecycle research requires verified external-tool monetary authority; saved progress is preserved');
 if(claim.mission.project_kind==='management'&&tools!=='none')throw Error('Management tools must remain disabled');
 const effectiveTools=fullBinding?'none':tools;
 const executionDeadline=missionExecutionDeadline(claim);
 if(savedReview)return savedReview;
 let choices=await orchestrationChoices({objective:claim.mission.objective,instruction:
  `CURRENT EXECUTION STAGE: ${claim.job.role}. Available tools for THIS call: ${effectiveTools}. Complete input size: ${instruction.length+input.length} characters; select a model with sufficient context capacity. `+
  (['compose','revise'].includes(claim.job.role)?'Synthesize the saved worker evidence; research has already been delegated. Do not classify this as a new web search. ':'')+
  (claim.job.role==='review'?'Independently verify the saved work and original objective. ':'')+claim.job.instruction,
  management:claim.mission.project_kind==='management',projectPricing:Boolean(claim.mission.project_id)&&!metered&&!continuation,requestId:claim.job.id,accounting:metered?{
   reserve:async(model,tokens)=>{if(Date.now()>=executionDeadline-5000)throw Error('Mission execution time window exhausted before routing dispatch');await assertSpecificationStageCapacity(claim,tokens,specificationRoutingOutputFloor(claim,input));return fullBenchmarkAccounting(claim,ordinary).reserve(model,tokens,true);},
   finish:async(id,tokens,receipt)=>{
    if(receipt){if(!receipt.id||!receipt.usage)throw Error('Full routing provider receipt missing');await rpc('benchmark_reconcile_provider_usage',{p_call:id,p_provider_request:receipt.id,p_usage:receipt.usage,p_linked:true});}
    else await fullBenchmarkAccounting(claim,ordinary).finish(id,tokens);
   }
  }:{
   reserve:async(model,tokens)=>{if(Date.now()>=executionDeadline-5000)throw Error('Mission execution time window exhausted before routing dispatch');await assertSpecificationStageCapacity(claim,tokens,specificationRoutingOutputFloor(claim,input));const id=randomUUID();if(!await rpc<boolean>('reserve_mission_routing_call',{p_id:claim.job.id,p_lease:claim.job.lease,p_call:id,p_model:model,p_tokens:tokens}))throw Error('Worker no longer authorized or mission allowance exhausted');return id;},
   finish:async(id,tokens,receipt)=>{await finishMissionCall(id,tokens,claim.mission.project_id&&!continuation?receipt:undefined,executionDeadline);}
  },fixedModel:metered?{provider:'openai',modelId:'gpt-5.3-codex'}:continuationModel?{provider:'openai',modelId:'gpt-5.6-sol'}:undefined,research:effectiveTools==='research',review:claim.job.role==='review',
  // The server already knows specification writing is architecture/planning.
  // Avoid paying a second classifier to rediscover this known phase.
  planning:claim.job.role==='plan'||(claim.mission.project_kind==='specification'&&['compose','revise'].includes(claim.job.role)),
  synthesis:['compose','revise'].includes(claim.job.role)});
 if(claim.mission.project_kind==='management')choices=await executiveChoices(choices);
 // What did not bring a project further is asked of the next model of the ranking, and after the last one of the first again. Who reviews a text does not write it.
 const next=claim.mission.project_id&&!metered&&!continuation?await rpc<{turn:number;reviewers:string[]}|null>('project_model_turn',{p_job:claim.job.id}).catch(()=>null):null;
 if(next?.turn){
  const reviews=(c:OrchestrationChoice)=>next.reviewers.includes(c.provider.name+':'+c.modelId),others=choices.filter(c=>!reviews(c)),first=next.turn%(others.length||1);
  choices=[...others.slice(first),...others.slice(0,first),...choices.filter(reviews)];
 }
 const acceptanceInjection=Boolean(process.env.KATIE_ACCEPTANCE_MISSION_ID&&process.env.KATIE_ACCEPTANCE_MISSION_ID===claim.mission.id&&claim.job.role==='work'&&claim.mission.objective.startsWith('[SYNTHETIC PROVIDER FAILOVER ACCEPTANCE]')&&(claim.mission.project_evidence as {syntheticFaultAcceptance?:boolean}|null)?.syntheticFaultAcceptance===true);
 const attemptedModels:string[]=[];
 const failedProviders=new Set<string>();
 let last:unknown;
 let incomplete:Record<string,unknown>|undefined;
 let expandedOutputTokens:number|undefined;
 for(const choice of choices){
  if(failedProviders.has(choice.provider.name))continue;
  attemptedModels.push(choice.provider.name+':'+choice.modelId);
  try{
   let result:ModelResult;
   try{result=await executeMissionModel(claim,instruction,input,effectiveTools,choice,executionDeadline,expandedOutputTokens,acceptanceInjection&&attemptedModels.length===1,reviewFormat,metered,ordinary,Boolean(continuation));}
   catch(error){
    if(error instanceof MissionModelFailure&&typeof error.partial.partialText==='string')incomplete=error.partial;
    if(!(error instanceof MissionModelFailure)||error.partial.incompleteReason!=='max_output_tokens'||expandedOutputTokens)throw error;
    // The thought may have taken the room of the text, or all of it. The repetition thinks less, so it is worth its call
    // even where the text had the whole room already.
    const cutAt=Number(error.partial.outputTokenLimit);
    if(!error.partial.thinkingTokenLimit&&(!String(error.partial.partialText??'').trim()||cutAt>=12000))throw error;
    // One capacity correction on the selected model, within the same ledger and
    // wall-clock window. Never rotate through providers with an identical cap.
    // Where usage is only recorded it has the whole room at once: a complete text can need more than twice a small limit.
    const room=await rpc<MissionCapacity|null>('mission_call_capacity',{p_id:claim.job.id,p_lease:claim.job.lease}).catch(()=>null);
    // Never less than the answer had.
    expandedOutputTokens=Math.max(cutAt,room?.metered===true?12000:Math.min(12000,cutAt*2));
    result=await executeMissionModel(claim,instruction,input,effectiveTools,choice,executionDeadline,expandedOutputTokens,acceptanceInjection&&attemptedModels.length===1,reviewFormat,metered,ordinary,Boolean(continuation));
   }
   const complete={...result,requestedExecutionEffort:result.requestedExecutionEffort??(claim.job.role==='revise'&&typeof claim.job.payload.revisionPatchBaseHash==='string'?'low':['compose','revise'].includes(claim.job.role)&&claim.mission.project_kind!=='specification'?'medium':undefined),provider:choice.provider.name,routingReason:choice.reasoning,attemptedModels};
   if(checkpointHash&&!await rpc<boolean>('checkpoint_mission_review_model',{p_id:claim.job.id,p_lease:claim.job.lease,p_hash:checkpointHash,p_response:complete}))throw Error('Worker no longer authorized to persist review checkpoint');
   return complete;
  }catch(error){
   last=error;
   if(error instanceof MissionAdmissionError){
    if(!error.canTryAlternative){
     throw new MissionModelFailure(error.message,{...incomplete,admissionDenied:true,requestedTokens:error.requestedTokens,
      remainingTokens:error.capacity?.remainingTokens,admissionDiagnostic:error.admissionDiagnostic,attemptedModels});
    }
    console.info('[Missions] Candidate not admitted; no provider call made',{jobId:claim.job.id,model:choice.modelId,requested:error.requestedTokens,remaining:error.capacity?.remainingTokens});
    continue;
   }
   const detail=error instanceof Error?error.message:String(error);
   const truncated=error instanceof MissionModelFailure&&error.partial.incompleteReason==='max_output_tokens';
   const emptyTruncation=truncated&&!String(error.partial.partialText??'').trim();
   // Exhausting the same output cap is not a provider outage. Preserve the
   // response and diagnose capacity instead of buying the same failure six times.
   if(truncated&&!emptyTruncation)throw new MissionModelFailure(error.message,{...error.partial,attemptedModels});
   const incompleteReview=shouldFallbackIncompleteReview(claim.job.role,error);
   if(detail.startsWith('Mission state operation failed: ')||/allowance exhausted|no longer authorized|permission denied|Invalid tool|Unpermitted|tool arguments instead|execution time window/i.test(detail)||
      (error instanceof MissionModelFailure&&!truncated&&!incompleteReview&&
       !['server_error','rate_limit_exceeded','insufficient_quota'].includes(String(error.partial.providerErrorCode))))throw error;
   if(!emptyTruncation&&(await orchestrationFailure(choice,error)==='provider'||isCreditExhaustion(error)))failedProviders.add(choice.provider.name);
   console.warn('[Missions] Model attempt failed; trying next eligible provider',{jobId:claim.job.id,provider:choice.provider.name,model:choice.modelId,error:detail.slice(0,350)});
  }
 }
 if(last instanceof MissionAdmissionError)throw new MissionModelFailure('No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.',{...incomplete,admissionDenied:true,admissionReason:last.message,requestedTokens:last.requestedTokens,remainingTokens:last.capacity?.remainingTokens,admissionDiagnostic:last.admissionDiagnostic,attemptedModels});
 if(last instanceof MissionModelFailure)throw new MissionModelFailure(last.message,{...last.partial,attemptedModels,providerFailure:true});
 if(last instanceof Error)throw new MissionModelFailure(last.message,{...incomplete,attemptedModels,providerFailure:true});
 throw Error('No eligible orchestration model could execute this assignment');
}
async function executeMissionModel(claim:Claim,instruction:string,input:string,tools:'none'|'research'|'calculate',choice:OrchestrationChoice,executionDeadline:number,expandedOutputTokens?:number,injectSyntheticFailure=false,reviewFormat?:ReviewFormat,fullBenchmark=false,ordinary=false,fenced=false,providerControlled=false,visual?:ReturnType<typeof assessmentVisualContent>&{authorizationId:string}):Promise<ModelResult>{
 const selectedModel=choice.modelId;
 const managementEnvelope=!providerControlled&&!fullBenchmark&&!fenced&&Boolean(claim.mission.project_id)&&claim.mission.project_kind==='management'&&claim.job.role==='work'&&tools==='none';
 if(managementEnvelope)instruction=instruction.replace('Return ONLY a JSON array of management commands.','Return ONLY a JSON object with exactly one field "commands", whose value is the JSON array of management commands.')+'\nMANAGEMENT OUTPUT TRANSPORT: Return only {"commands":[...]} JSON. Preserve the existing command fields and authority requirements; the transport envelope grants no authority.';
 const gameSpecification=claim.mission.project_kind==='specification'&&(claim.mission.project_evidence as {projectProfile?:string}|null)?.projectProfile==='game';
 const specificationV2=(claim.mission.project_evidence as {specificationBudget?:{version?:number}}|null)?.specificationBudget?.version===2;
 const specificationPatch=typeof claim.job.payload?.specificationPatchBaseHash==='string';
 const targetedPatch=claim.job.role==='revise'&&typeof claim.job.payload.revisionPatchBaseHash==='string';
 const deliverableEnvelope=!targetedPatch&&claim.mission.project_kind!=='specification'&&['compose','revise'].includes(claim.job.role);
 if(targetedPatch)instruction+='\nTARGETED REVISION CONTRACT: Return only JSON with edits:[{before,after}] and composerNotes set to an empty string. Each before must be an exact unique span of the saved compose candidate. Make only the specified factual corrections, at most eight non-overlapping edits, together changing no more than 35% of the original text or 6000 original characters. Preserve all other source references and wording. The server applies these edits and independently reviews the COMPLETE resulting artifact. Never claim review passed.';
 if(deliverableEnvelope)instruction+='\nOUTPUT CONTRACT: Return ONLY JSON with exactly two string fields: {"deliverable":"the complete user-facing final artifact","composerNotes":"internal change notes, or empty"}. Put all revision commentary exclusively in composerNotes. The deliverable must stand alone within the user word limit: no word-count claims, appended change log, reviewer impersonation, or claim that review has already passed. The server independently reviews only the complete deliverable and persists your notes separately.';
 // A step that writes a specification also chooses the source it reads first; that answer is a short list, not a draft.
 const drafting=['compose','revise'].includes(claim.job.role)&&reviewFormat!=='source_selection';
 let outputTokens=expandedOutputTokens??Math.min(missionOutputLimit(claim,input),reviewFormat==='source_selection'?6000:Infinity);
 const client=boundedProvider(choice);
 // A decision, a plan, a review or a report is thought through before it is written. A few named corrections need little
 // thought, and so does the repetition of an answer that was cut off: it needs the room for its text. The choice of source
 // files is a short list, and a request with tools goes on in the same conversation; both stay as they are. An attempt that
 // follows one whose answer did not come in time thinks less too: the same request would be lost a second time.
 const namedCorrections=targetedPatch||specificationPatch,lost=/timed out/i.test(String(claim.job.result?.detail??''));
 const effort=namedCorrections||lost||expandedOutputTokens!==undefined?'low' as const:'medium' as const;
 const thinking=tools==='none'&&reviewFormat!=='source_selection'&&!providerControlled&&(!fullBenchmark||ordinary)&&!fenced
  ?await thinkingCapacity(claim,choice.provider.name,selectedModel):null;
 // An answer that broke off is lost, and the same request would break off again. Its repetition is told so, here and in the next attempt.
 if(thinking&&!namedCorrections&&(expandedOutputTokens!==undefined||claim.job.result?.incompleteReason==='max_output_tokens'))
  instruction+='\nThe last answer to this assignment was too long: it broke off before its end and could not be used. Write the complete answer again and clearly shorter: keep what the assignment requires and leave out the rest.';
 const sources:ModelResult['sources']=[],calculations:unknown[]=[];
 if(!fitsMissionEnvelope(instruction,input,missionInputLimit(claim)))throw Error('Mission evidence exceeds bounded context. Narrow the objective or deliverable.');
 let context:unknown[]=[{role:'user',content:visual?[{type:'input_text',text:input},...visual.content]:input}];
 let text='';
 const calculationDeadline=Math.min(executionDeadline,Date.now()+180_000);
 for(let turn=0;turn<(tools==='calculate'?4:1);turn++){
  if(tools==='calculate'&&Date.now()>calculationDeadline-10_000)throw Error('Calculation execution time allowance exhausted');
  const callId=randomUUID();
  const calculatorAvailable=tools==='calculate'&&turn<3&&calculations.length<8;
  const calculatorPhase=tools!=='calculate'?'':'\nUse the calculator whenever the assignment needs arithmetic; for qualitative analysis without arithmetic, return the complete analysis directly without a tool call. Return the COMPLETE assigned analysis as explanatory prose and tables when ready. Do not emit tool arguments as your final answer. '+(calculatorAvailable?`Request useful independent calculations together. At most ${8-calculations.length} additional calculator calls are available across ${3-turn} remaining tool turns; finish as soon as you have the needed results.`:'The calculator phase is finished. No tools remain; finish using the returned results and state any remaining limitation.');
  // The JSON-object transport must be named in the input itself; jsonObjectInput guarantees it.
  const request=jsonObjectInput({...((fullBenchmark||fenced)?{service_tier:'default'}:{}),model:selectedModel,instructions:instruction+(gameSpecification&&!specificationPatch&&drafting?GAME_SPECIFICATION_EXECUTION_RULES:'')+calculatorPhase+(tools==='research'?'\nUse live web search for this assignment and cite consulted primary pages with native inline URL citations. Use at most four native web calls. If the first query returns no results, broaden the query before concluding that research is unavailable. Return source-supported findings and explicitly identify gaps; do not substitute remembered URLs or claim uncited research.':'')+(gameSpecification&&specificationV2&&!specificationPatch&&drafting?'\n'+COMPACT_GAME_INSTRUCTION:''),input:context,max_output_tokens:outputTokens,store:false,executionEffort:targetedPatch?'low' as const:deliverableEnvelope?'medium' as const:undefined,...(thinking?{reasoning:{effort}}:{}),
   ...(managementEnvelope?{text:{format:{type:'json_object'}}}:reviewFormat?{text:{format:missionReviewFormat(reviewFormat)}}:targetedPatch||specificationPatch?{text:{format:zodTextFormat(missionRevisionPatchSchema,'mission_revision_patch')}}:claim.job.role==='plan'?{text:{format:zodTextFormat(planSchema,'mission_plan')}}:claim.mission.project_kind==='specification'&&['compose','revise'].includes(claim.job.role)?{text:{format:gameSpecification?{type:'json_object'}:zodTextFormat(projectPlanOutput,'project_specification')}}:deliverableEnvelope?{text:{format:zodTextFormat(missionDeliverableSchema,'mission_deliverable')}}:{}),
   ...(tools==='research'?{tools:[{type:'web_search',search_context_size:'low'}],include:['web_search_call.action.sources'],tool_choice:'required',max_tool_calls:4}:calculatorAvailable?{tools:[calculator],tool_choice:'auto'}:{}),
  });
  const countInput:Record<string,unknown>={...request};
  delete countInput.service_tier;delete countInput.max_output_tokens;delete countInput.store;delete countInput.max_tool_calls;delete countInput.include;
  const countingTimeout=Math.min(15000,executionDeadline-Date.now()-5000);
  if(countingTimeout<1000)throw Error('Mission execution time window exhausted before dispatch; saved work remains intact');
  let countFailure:{code:string;httpStatus?:number}|undefined;
  const counted=providerControlled?null:await client.post('/responses/input_tokens',{body:countInput,timeout:countingTimeout}).catch(error=>{
   const raw=error as {code?:unknown;status?:unknown}|null;
   // Provider error bodies and arbitrary code fields may include submitted
   // content. Retain only recognized non-sensitive error categories.
   const safeCodes=['invalid_request_error','authentication_error','permission_error','not_found_error','rate_limit_error','api_error','overloaded_error',
    'context_length_exceeded','model_not_found','insufficient_quota','billing_hard_limit_reached','unsupported_model','unsupported_operation',
    'invalid_argument','resource_exhausted','permission_denied','unauthenticated','not_found','deadline_exceeded','unavailable','internal',
    'timeout','request_timeout','ECONNRESET','ETIMEDOUT','ECONNREFUSED','ENOTFOUND'];
   countFailure={code:typeof raw?.code==='string'&&safeCodes.includes(raw.code)?raw.code:'token_count_unavailable',
    ...(typeof raw?.status==='number'&&Number.isInteger(raw.status)&&raw.status>=100&&raw.status<=599?{httpStatus:raw.status}:{})};
   console.info('[Missions] Input token count unavailable',{jobId:claim.job.id,provider:choice.provider.name,model:selectedModel,...countFailure});
   return null;
  });
  const validCount=Boolean(counted&&Number.isSafeInteger(counted.input_tokens)&&counted.input_tokens>=0);
  const inputTokens=validCount?counted!.input_tokens+256:Buffer.byteLength(JSON.stringify(request),'utf8');
  if(!providerControlled)outputTokens=await specificationRetryOutputLimit(claim,inputTokens,outputTokens,expandedOutputTokens!==undefined);
  // The larger text of a repetition is an offer: beside a long input it takes what one call has left, and never less than the first one asked for.
  if(thinking&&expandedOutputTokens!==undefined)outputTokens=Math.min(outputTokens,Math.max(missionOutputLimit(claim,input),thinking.remainingTokens-inputTokens));
  let thought=thinkingRoom(thinking,namedCorrections?PATCH_THINKING_ROOM:THINKING_ROOM,inputTokens+outputTokens);
  if(!thought)delete request.reasoning;
  request.max_output_tokens=outputTokens+thought;
  let searchCalls=tools==='research'?4:0;
  if(tools==='research'&&claim.mission.project_id&&!providerControlled&&!fullBenchmark){
   const capacity=await rpc<MissionCapacity>('mission_call_capacity',{p_id:claim.job.id,p_lease:claim.job.lease});
   searchCalls=capacity?.authorized?researchToolCalls(capacity.remainingTokens,inputTokens,outputTokens):0;
   if(searchCalls<1)throw new MissionAdmissionError(inputTokens+outputTokens+RESEARCH_TOOL_TOKENS_PER_CALL,capacity);
   if('max_tool_calls' in request)request.max_tool_calls=searchCalls;
  }
  const reserve=inputTokens+outputTokens+thought+searchCalls*RESEARCH_TOOL_TOKENS_PER_CALL;
  const inferenceTimeout=tools==='calculate'?Math.min(90_000,calculationDeadline-Date.now()-5000):missionAttemptTimeout(executionDeadline,outputTokens,Date.now(),thought>0);
  if(inferenceTimeout<1000)throw Error('Mission execution time window exhausted before dispatch; saved work remains intact');
  if(!providerControlled){
   await assertSpecificationStageCapacity(claim,reserve);
   let admitted:boolean|string;
   try{
    admitted=fullBenchmark
     ?await fullBenchmarkAccounting(claim,ordinary).reserve(choice.provider.name+':'+selectedModel,reserve,false,callId)
     :await rpc<boolean>('reserve_mission_call',{p_id:claim.job.id,p_lease:claim.job.lease,p_call:callId,p_model:choice.provider.name+':'+selectedModel,p_tokens:reserve});
   }catch(error){
    // Both SMART and delegated-resource triggers reject before inserting a
    // call. Preserve the measured refusal and try only the already-selected
    // alternatives that can pass the same unchanged native authorization.
    if(!fullBenchmark&&error instanceof Error&&[
     'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}',
     'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Delegated resource authority exhausted"}',
    ].includes(error.message))
     await explainAdmissionDenial(claim,reserve,{provider:choice.provider.name,model:selectedModel,
      countMethod:validCount?'provider':'conservative-bytes',countedInputTokens:validCount?counted!.input_tokens:null,
      inputTokens,outputTokens,reservedTokens:reserve,countFailure,
      nativeAdmission:error.message.includes('Delegated resource')?'delegated_resource':'smart_capacity'});
    throw error;
   }
   if(!admitted)await explainAdmissionDenial(claim,reserve);
  }
  const started=Date.now();
  let managementSettled=false;
  try{
   if(injectSyntheticFailure){console.warn('[Missions] Synthetic acceptance injection: provider quota failure before inference',{missionId:claim.mission.id,jobId:claim.job.id,provider:choice.provider.name,model:selectedModel});throw Object.assign(new Error('Synthetic quota failure for isolated acceptance mission'),{status:429,code:'insufficient_quota'});}
   const send=()=>{
    // Admission/token counting may have taken the entire remaining window.
    // Recompute immediately before inference, not before asynchronous RPCs.
    const now=Date.now();
    const timeout=Math.min(inferenceTimeout,missionAttemptTimeout(executionDeadline,outputTokens,now,thought>0),
     tools==='calculate'?calculationDeadline-now-5000:Infinity,
     originalMission79DispatchRemainingMs(claim,executionDeadline,now));
    if(timeout<1000)throw new MissionBeforeProviderDispatchExpired();
    return client.responses.create(request,{timeout});
   };
   const hash=()=>createHash('sha256').update(JSON.stringify(request)).digest('hex');
   let requestHash=hash();
   const response=providerControlled?await trialProviderRequest(claim,'inference',requestHash,send,result=>{
    const refused=(result.output??[]).some(item=>item&&typeof item==='object'&&'content' in item&&Array.isArray(item.content)&&item.content.some(block=>block?.type==='refusal'));
    const definitive=result.status==='completed'||result.status==='incomplete'&&result.incomplete_details?.reason==='max_output_tokens';
    return definitive&&!refused&&!result.error&&typeof result.id==='string'&&result.id.length>0?result.id:null;
   },executionDeadline,typeof (claim.mission.project_evidence as {packageExecutionAuthorizationId?:unknown}|null)?.packageExecutionAuthorizationId==='string'?(result=>({text:result.output_text??'',status:result.status??'unknown',model:selectedModel,output:result.output??[],usage:result.usage??null,...(visual?{visualInput:{authorizationId:visual.authorizationId,manifestHash:visual.manifestHash,imageHashes:visual.imageHashes}}:{})})):undefined):await send().catch(error=>{
    // A model that does not take this setting refuses the request before it starts and uses nothing. It is asked without it.
    const refused=error as {status?:unknown;param?:unknown;message?:unknown}|null;
    if(!thought||refused?.status!==400||!/reasoning/i.test(String(refused.param??refused.message)))throw error;
    thought=0;delete request.reasoning;requestHash=hash();
    return send();
   });
   if(providerControlled)console.info('[Trial model usage]',{jobId:claim.job.id,model:selectedModel,requestId:response.id,usage:response.usage});
   if((fullBenchmark||fenced)&&(response as {service_tier?:string}).service_tier!=='default')throw Error('Full provider service tier uncertain; reservation retained');
   let draftCheckpointFailed=false;
   if(gameSpecification&&specificationV2&&drafting){
    try{draftCheckpointFailed=!await rpc<boolean>('checkpoint_mission_specification_draft',{p_id:claim.job.id,p_lease:claim.job.lease,p_response:response.output_text??'',p_candidate:null,p_validation:'Provider response captured before semantic validation: '+response.status});}
    catch{draftCheckpointFailed=true;}
   }
   if(fullBenchmark){
    if(!response.id||!response.usage)throw Error('Full benchmark authoritative provider receipt missing');
    await rpc('benchmark_reconcile_provider_usage',{p_call:callId,p_provider_request:response.id,p_usage:response.usage,p_linked:true});
   }
   else if(!providerControlled)await finishMissionCall(callId,response.usage?.total_tokens??null,claim.mission.project_id&&!fenced?{
    id:response.id,usage:response.usage,provider:choice.provider.name,model:selectedModel,operation:'execution',
    nativeUsage:response.nativeUsage,requestId:response.requestId??response._request_id??undefined,serviceTier:response.service_tier,responseStatus:response.status,
   }:undefined,executionDeadline);
   if(managementEnvelope)managementSettled=true;
   let managementResponse:ManagementModelResponse|undefined;
   // Incomplete responses retain their existing partial-evidence/capacity
   // handling. A completed decision is captured before any command parsing.
   if(managementEnvelope&&response.status==='completed'){
    const rawText=response.output_text??'';
    managementResponse={text:rawText,hash:createHash('sha256').update(rawText,'utf8').digest('hex'),callId,requestHash,
     responseId:response.id??'',requestId:response.requestId??response._request_id??'',provider:choice.provider.name,model:selectedModel,
     status:response.status??'unknown',output:response.output??[],usage:response.usage??null};
    const checkpoint=()=>rpc<boolean>('checkpoint_mission_management_response',{p_id:claim.job.id,p_lease:claim.job.lease,p_call:callId,p_request_hash:requestHash,p_response:managementResponse});
    const stored=managementResponse.responseId.length>0&&managementResponse.requestId.length>0&&await checkpoint().catch(()=>checkpoint()).catch(()=>false);
    if(!stored)throw new MissionModelFailure('Paid management response could not be checkpointed; no retry authorized',{checkpointFailed:true,managementResponse});
   }
   if(draftCheckpointFailed)throw new MissionModelFailure('Provider specification response could not be checkpointed; no retry authorized',{checkpointFailed:true,partialText:response.output_text??''});
   if(response.status!=='completed')throw new MissionModelFailure('Model output incomplete: '+response.status,{responseStatus:response.status,incompleteReason:response.incomplete_details?.reason??null,outputTokenLimit:outputTokens,...(thought?{thinkingTokenLimit:thought}:{}),partialText:response.output_text??'',outputKinds:((response.output??[]) as Array<Record<string,unknown>>).flatMap(item=>Array.isArray(item.nativeAnthropic)?item.nativeAnthropic.map((block:Record<string,unknown>)=>String(block.type??'unknown')):[String(item.type??'unknown')]),provider:choice.provider.name,model:selectedModel,providerErrorCode:response.error?.code??null,providerErrorMessage:response.error?.message?.slice(0,600)??null});
   text=response.output_text?.trim()??'';
   const output=response.output as unknown as Array<Record<string,unknown>>;
   for(const item of output){for(const block of (Array.isArray(item.content)?item.content:[]) as Array<Record<string,unknown>>){for(const a of (Array.isArray(block.annotations)?block.annotations:[]) as Array<Record<string,unknown>>){if(a.type==='url_citation'&&typeof a.url==='string'&&/^https?:\/\//.test(a.url))sources.push({url:a.url,title:String(a.title??'')});}}}
   const calls=output.filter(x=>x.type==='function_call');
   if(calls.length){
    if(!calculatorAvailable)throw Error('Unpermitted calculator request');
    const remaining=8-calculations.length;
    const answers=calls.map((c,index)=>{
     if(c.name!=='calculate'||typeof c.arguments!=='string'||typeof c.call_id!=='string')throw Error('Invalid tool request');
     if(index>=remaining)return{type:'function_call_output',call_id:c.call_id,output:JSON.stringify({error:'Calculator call allowance exhausted; finish with available results, noting any missing calculations.'})};
     const result=calculate(JSON.parse(c.arguments));calculations.push(result);
     return{type:'function_call_output',call_id:c.call_id,output:JSON.stringify(result)};
    });
    context=[...context,...output,...answers];continue;
   }
   if(!text){
    if(managementResponse)throw new MissionModelFailure('Empty management model result; paid response remains checkpointed',{managementResponse});
    throw Error('Empty model result');
   }
   if(tools==='calculate'){
    if(text.length<500&&/"operation"\s*:/.test(text)&&/"values"\s*:/.test(text))throw Error('Calculation returned tool arguments instead of the assigned analysis');
    let value:unknown;try{value=JSON.parse(text);}catch{/* Prose is the expected final analysis. */}
    if(value&&typeof value==='object'&&'operation' in value&&'values' in value)throw Error('Calculation returned tool arguments instead of the assigned analysis');
   }
   if(tools==='research'){
    const linked=new Set(Array.from(text.matchAll(/https?:\/\/[^\s<>()\[\]]+/g),m=>m[0].replace(/[.,;:!?*_`]+$/g,'')));
    const consulted=new Set<string>();
    for(const item of output){if(item.type!=='web_search_call'||!item.action||typeof item.action!=='object')continue;const action=item.action as Record<string,unknown>;
     if((action.type==='open_page'||action.type==='find_in_page')&&typeof action.url==='string')consulted.add(action.url);
     for(const source of (Array.isArray(action.sources)?action.sources:[]) as Array<Record<string,unknown>>)if(source.type==='url'&&typeof source.url==='string')consulted.add(source.url);
    }
    for(const url of linked)if(consulted.has(url)&&!sources.some(s=>s.url===url))sources.push({url,title:''});
    if(!sources.length)throw new MissionModelFailure('Research returned no cited live sources',{text,sources,calculations,model:selectedModel,consultedSources:[...consulted],outputTypes:output.map(item=>String(item.type))});
   }
   if(deliverableEnvelope){
    try{const parsed=missionDeliverableSchema.parse(parseJSON(text));return{text:parsed.deliverable,composerNotes:parsed.composerNotes,sources,calculations,model:selectedModel,...(thought?{requestedExecutionEffort:effort}:{})};}
    catch{throw new MissionModelFailure('Invalid deliverable output contract; generated response remains saved.',{rejectedDeliverableResponse:text,deliverableContractFeedback:'Return only JSON with deliverable and composerNotes string fields. All user-facing content belongs in deliverable; internal change notes belong only in composerNotes.'});}
   }
   return{text,sources,calculations,model:selectedModel,...(thought?{requestedExecutionEffort:effort}:{}),...(managementResponse?{managementResponse}:{}),...(visual?{visualReviewReceipt:{authorizationId:visual.authorizationId,projectId:claim.mission.project_id!,assignmentId:claim.job.id,requestHash,providerReceipt:response.id!,manifestHash:visual.manifestHash,imageHashes:visual.imageHashes}}:{})};
  }catch(error){
   if(fullBenchmark)await fullBenchmarkAccounting(claim,ordinary).finish(callId,error instanceof MissionBeforeProviderDispatchExpired||rejectedBeforeInference(error)?0:null).catch(()=>{});
   else if(!providerControlled&&!managementSettled)await rpc('finish_mission_call',{p_call:callId,p_tokens:error instanceof MissionBeforeProviderDispatchExpired||rejectedBeforeInference(error)?0:null}).catch(()=>{});
   console.warn('[Missions] Provider attempt ended',{jobId:claim.job.id,callId,provider:choice.provider.name,model:selectedModel,durationMs:Date.now()-started,reservedTokens:reserve,countMethod:validCount?'provider':'conservative-bytes',error:error instanceof Error?error.message.slice(0,350):'Unknown provider failure'});
   throw error;
  }
 }
 throw Error('Calculation output did not complete within its call allowance');
}

