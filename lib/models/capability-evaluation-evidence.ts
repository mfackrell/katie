import manifest from "@/config/model-capability-outcomes.json";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { getAccountingScope } from "@/lib/standalone-accounting/context";
import { canonicalJson } from "@/lib/standalone-accounting/estimate";
import { CAPABILITY_DIMENSIONS,type CapabilityDimension,type CapabilityRating,type CapabilityRatingSource } from "./capability-ratings";
import { capabilityOutcomeReceiptIdentity,capabilityOutcomeReceiptText } from "./capability-outcomes";
import { EVALUATION_PLAN_KEY,EVALUATION_RESULTS_KEY,KATIE_EVALUATION_FIXTURE_VERSION,evaluationDigest,evaluationTextHash,evaluationRatings,validateEvaluationAssessment,makeBlindedEvaluationPacket,
  type EvaluationPlan,type EvaluationResult,type EvaluationAssessment } from "./capability-evaluation";

type RecordValue=Record<string,unknown>;
const object=(value:unknown):RecordValue=>value&&typeof value==="object"&&!Array.isArray(value)?value as RecordValue:{};
const VERSION="maintained-evaluation-evidence-v1";
const CONFIG_HASH=evaluationDigest(manifest.maintenance.scopes.map(({owner_id,actor_id})=>({owner_id,actor_id})));
type EvaluationObservation={ownerId:string;actorId:string;chatId:string;provider:string;modelId:string;sourceRequestId:string;assessmentRequestId:string;
  assessmentSha256:string;packetSha256:string;personaSha256:string;observedAt:string;assessedAt:string;verifiedAt:string;
  receiptBindings:Array<{attemptId:string;preparedSha256:string;checkpointSha256:string;answerSha256:string;providerReceiptId:string}>;
  ratings:Partial<Record<CapabilityDimension,CapabilityRating>>;sources:Record<string,CapabilityRatingSource>};
export type EvaluationEvidenceBatch={checkedAt:string;observations:EvaluationObservation[];failedScopes:string[];inspectedAssessments:string[];rejected:number};
const scopeKey=(owner:string,actor:string)=>`${owner}:${actor}`;

/** Reproduce each comparison from the durable original ledger, then derive
 * scores from the explicitly identified assessor's unchanged rubric checks. */
export function verifyEvaluationEvidence(record:RecordValue,source:RecordValue,attempts:unknown[],nowIso:string):EvaluationObservation[] {
  try{
    const wrapper=object(record.assessment),assessment=wrapper.assessment as EvaluationAssessment;
    const checkpoints=object(source.checkpoints),plan=checkpoints[EVALUATION_PLAN_KEY] as EvaluationPlan,result=checkpoints[EVALUATION_RESULTS_KEY] as EvaluationResult;
    if(source.status!=="completed"||source.owner_id!==record.owner_id||source.actor_id!==record.actor_id||source.chat_id!==record.chat_id||
      source.request_id!==wrapper.sourceRequestId||wrapper.ownerId!==record.owner_id||wrapper.actorId!==record.actor_id||wrapper.chatId!==record.chat_id||
      plan?.version!=="katie-evaluation-plan-v1"||result?.version!=="katie-evaluation-results-v1"||plan.fixtureVersion!==KATIE_EVALUATION_FIXTURE_VERSION||
      plan.ownerId!==source.owner_id||plan.actorId!==source.actor_id||plan.chatId!==source.chat_id||plan.requestId!==source.request_id||
      !Number.isFinite(Date.parse(nowIso))||typeof wrapper.recordedAt!=="string"||!Number.isFinite(Date.parse(wrapper.recordedAt))||Date.parse(wrapper.recordedAt)>Date.parse(nowIso)||Date.parse(wrapper.recordedAt)<Date.parse(nowIso)-30*86400000)return [];
    const {planHash,...planBody}=plan;
    if(evaluationDigest(planBody)!==planHash||result.planHash!==planHash||wrapper.assessmentSha256!==evaluationDigest(assessment)||
      result.answers.length!==plan.calls.length||plan.calls.length!==plan.models.length*plan.fixtureIds.length||
      canonicalJson(makeBlindedEvaluationPacket(plan,result.answers))!==canonicalJson(result.packet))return [];
    validateEvaluationAssessment(assessment,result);
    for(const answer of result.answers){
      const call=plan.calls.find(value=>value.answerId===answer.answerId),attempt=object(attempts.find(value=>object(value).attempt_key===answer.attemptKey));
      const prepared=object(attempt.prepared_payload),receipt=capabilityOutcomeReceiptIdentity(attempt.response_checkpoint);
      if(!call||call.fixtureId!==answer.fixtureId||call.model.provider!==answer.provider||call.model.modelId!==answer.requestedModelId||
        answer.commonInputSha256!==call.commonInputSha256||call.requestHash!==answer.preparedSha256||answer.answerSha256!==evaluationTextHash(answer.text)||
        attempt.owner_id!==source.owner_id||attempt.actor_id!==source.actor_id||attempt.chat_id!==source.chat_id||attempt.request_id!==source.request_id||
        attempt.state!=="settled"||attempt.id!==answer.attemptId||attempt.provider!==answer.provider||attempt.model!==answer.requestedModelId||
        (attempt.resolved_model??attempt.model)!==answer.resolvedModelId||receipt?.model!==answer.resolvedModelId||receipt?.id!==answer.providerReceiptId||attempt.provider_receipt_id!==answer.providerReceiptId||
        attempt.prepared_hash!==answer.preparedSha256||evaluationDigest(attempt.response_checkpoint)!==answer.checkpointSha256||
        evaluationDigest({schemaVersion:prepared.schemaVersion,provider:prepared.provider,model:prepared.model,endpoint:prepared.endpoint,payload:prepared.payload})!==answer.preparedSha256||
        capabilityOutcomeReceiptText(attempt.response_checkpoint)!==answer.text||attempt.actual_microusd!==answer.actualMicrousd||attempt.pricing_version!==answer.pricingVersion||
        answer.pricingVersion!==plan.pricingVersion||object(attempt.usage).inputTokens!==answer.inputTokens||object(attempt.usage).outputTokens!==answer.outputTokens||
        attempt.settled_at!==answer.observedAt||!Number.isFinite(Date.parse(answer.observedAt))||Date.parse(answer.observedAt)>Date.parse(wrapper.recordedAt as string)||
        Date.parse(answer.observedAt)<Date.parse(nowIso)-30*86400000)return [];
      const {modelId,...common}=call.params;
      if(modelId!==call.model.modelId||evaluationDigest(common)!==call.commonInputSha256||evaluationTextHash(call.params.persona)!==plan.personaSha256)return [];
      if(plan.calls.some(other=>other.fixtureId===call.fixtureId&&other.commonInputSha256!==call.commonInputSha256))return [];
    }
    const exactModels=[...new Map(result.answers.map(answer=>[`${answer.provider}:${answer.resolvedModelId}`,{provider:answer.provider,modelId:answer.resolvedModelId}])).values()];
    return exactModels.map(({provider,modelId})=>{
      const derived=evaluationRatings(result,assessment,provider,modelId,wrapper.recordedAt as string);
      const measured=result.answers.filter(answer=>answer.provider===provider&&answer.resolvedModelId===modelId).map(answer=>answer.observedAt).sort((a,b)=>Date.parse(a)-Date.parse(b));
      return {ownerId:String(record.owner_id),actorId:String(record.actor_id),chatId:String(record.chat_id),provider,modelId,sourceRequestId:String(source.request_id),
        assessmentRequestId:String(record.request_id),assessmentSha256:String(wrapper.assessmentSha256),packetSha256:result.packet.packetSha256,personaSha256:plan.personaSha256,
        observedAt:measured.at(-1)!,assessedAt:wrapper.recordedAt as string,verifiedAt:nowIso,receiptBindings:result.answers.filter(answer=>answer.provider===provider&&answer.resolvedModelId===modelId).map(answer=>({
          attemptId:answer.attemptId,preparedSha256:answer.preparedSha256,checkpointSha256:answer.checkpointSha256,answerSha256:answer.answerSha256,providerReceiptId:answer.providerReceiptId})),...derived};
    });
  }catch{return [];}
}

export async function refreshEvaluationEvidence(nowIso:string):Promise<EvaluationEvidenceBatch>{
  if(getAccountingScope())throw new Error("Evaluation evidence maintenance must stay outside conversational execution");
  const batch:EvaluationEvidenceBatch={checkedAt:nowIso,observations:[],failedScopes:[],inspectedAssessments:[],rejected:0};
  const client=getSupabaseAdminClient(),rpc=async(name:string,args:RecordValue)=>{const result=await client.rpc(name,args);if(result.error)throw new Error("Evaluation source unavailable");return result.data;};
  for(const scope of manifest.maintenance.scopes){try{
    const raw=await rpc("standalone_capability_evaluation_records",{p_owner:scope.owner_id,p_actor:scope.actor_id});
    if(!Array.isArray(raw))throw new Error("Evaluation source invalid");
    for(const item of raw.slice(0,16)){
      const record=object(item),wrapper=object(record.assessment);
      if(record.owner_id!==scope.owner_id||record.actor_id!==scope.actor_id||typeof record.request_id!=="string"){batch.rejected++;continue;}
      batch.inspectedAssessments.push(`${scopeKey(scope.owner_id,scope.actor_id)}:${record.request_id}`);
      if(typeof wrapper.sourceRequestId!=="string"){batch.rejected++;continue;}
      const source=object(await rpc("standalone_load_workflow",{p_owner:scope.owner_id,p_request:wrapper.sourceRequestId}));
      const result=object(object(source.checkpoints)[EVALUATION_RESULTS_KEY]);
      if(!Array.isArray(result.answers)||result.answers.length>28){batch.rejected++;continue;}
      const attempts=await Promise.all(result.answers.map(answer=>rpc("standalone_lookup_attempt",{p_owner:scope.owner_id,p_request:wrapper.sourceRequestId,p_key:object(answer).attemptKey})));
      const verified=verifyEvaluationEvidence(record,source,attempts,nowIso);
      if(!verified.length)batch.rejected++;else batch.observations.push(...verified);
    }
  }catch{batch.failedScopes.push(scopeKey(scope.owner_id,scope.actor_id));}}
  return batch;
}
export function storeEvaluationEvidence(provider:string,modelId:string,metadata:RecordValue,batch:EvaluationEvidenceBatch):RecordValue{
  if(batch.failedScopes.length===manifest.maintenance.scopes.length)return {...metadata,capability_evaluation_last_error_at:batch.checkedAt};
  const prior=object(metadata.capability_evaluation_evidence),{sha256,...body}=prior;
  const retained=prior.version===VERSION&&prior.configHash===CONFIG_HASH&&evaluationDigest(body)===sha256&&Array.isArray(prior.observations)?
    (prior.observations as EvaluationObservation[]).filter(row=>row.provider===provider&&row.modelId===modelId&&
      manifest.maintenance.scopes.some(scope=>scope.owner_id===row.ownerId&&scope.actor_id===row.actorId)&&
      Date.parse(row.observedAt)>=Date.parse(batch.checkedAt)-30*86400000&&Date.parse(row.observedAt)<=Date.parse(batch.checkedAt)&&
      Number.isFinite(Date.parse(row.verifiedAt))&&Date.parse(row.verifiedAt)<=Date.parse(batch.checkedAt)&&
      (!batch.inspectedAssessments.includes(`${scopeKey(row.ownerId,row.actorId)}:${row.assessmentRequestId}`)||batch.failedScopes.includes(scopeKey(row.ownerId,row.actorId)))):[];
  const current=batch.observations.filter(row=>row.provider===provider&&row.modelId===modelId);
  const unique=new Map([...retained,...current].map(row=>[`${scopeKey(row.ownerId,row.actorId)}:${row.assessmentRequestId}`,row]));
  const observations=[...unique.values()].sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt)||Date.parse(b.assessedAt)-Date.parse(a.assessedAt)).slice(0,32);
  const value={version:VERSION,configHash:CONFIG_HASH,checkedAt:batch.checkedAt,observations};
  return {...metadata,capability_evaluation_evidence:{...value,sha256:evaluationDigest(value)}};
}
export function readEvaluationEvidence(provider:string,modelId:string,metadata:RecordValue,nowIso:string):{
  ratings:Partial<Record<CapabilityDimension,CapabilityRating>>;sources:Record<string,CapabilityRatingSource>
}|undefined{
  const scope=getAccountingScope();if(scope?.kind!=="standalone"||!manifest.maintenance.scopes.some(row=>row.owner_id===scope.context.userId&&row.actor_id===scope.context.actorId))return undefined;
  const raw=object(metadata.capability_evaluation_evidence),{sha256,...body}=raw;
  if(raw.version!==VERSION||raw.configHash!==CONFIG_HASH||evaluationDigest(body)!==sha256||!Array.isArray(raw.observations)||typeof raw.checkedAt!=="string"||
    !Number.isFinite(Date.parse(nowIso))||!Number.isFinite(Date.parse(raw.checkedAt))||Date.parse(raw.checkedAt)>Date.parse(nowIso)||Date.parse(raw.checkedAt)<Date.parse(nowIso)-86400000)return undefined;
  const ratings:Partial<Record<CapabilityDimension,CapabilityRating>>={},sources:Record<string,CapabilityRatingSource>={};
  for(const entry of raw.observations){const row=entry as EvaluationObservation;
    if(row.ownerId!==scope.context.userId||row.actorId!==scope.context.actorId||row.provider!==provider||row.modelId!==modelId||row.sourceRequestId===scope.context.requestId||
      !Number.isFinite(Date.parse(row.verifiedAt))||Date.parse(row.verifiedAt)>Date.parse(raw.checkedAt)||!Number.isFinite(Date.parse(row.observedAt))||
      Date.parse(row.observedAt)>Date.parse(row.verifiedAt)||Date.parse(row.observedAt)<Date.parse(nowIso)-30*86400000)continue;
    for(const dimension of CAPABILITY_DIMENSIONS){const rating=row.ratings[dimension];
      if(ratings[dimension]||!rating||!Number.isInteger(rating.value)||rating.value<1||rating.value>10||rating.confidence!=="low"||rating.benchmark_model_version!==modelId||!row.sources[rating.source_id])continue;
      ratings[dimension]=structuredClone(rating);sources[rating.source_id]=structuredClone(row.sources[rating.source_id]);
    }
  }
  return Object.keys(ratings).length?{ratings,sources}:undefined;
}
