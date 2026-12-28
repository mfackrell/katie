import { createHash } from "node:crypto";
import manifest from "@/config/model-capability-outcomes.json";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { getAccountingScope } from "@/lib/standalone-accounting/context";
import { canonicalJson } from "@/lib/standalone-accounting/estimate";
import { capabilityOutcomeReceiptText, capabilityOutcomeReceiptIdentity, outcomeRuntimeConfiguration, CAPABILITY_FEEDBACK_LABELS } from "./capability-outcomes";
import type { CapabilityDimension, CapabilityRating, CapabilityRatingSource } from "./capability-ratings";
import { classifyCurrentTurnFeedback } from "@/lib/router/current-turn-feedback";
import { summarizeProviderOutcome } from "@/lib/providers/response-diagnostics";

type RecordValue = Record<string, unknown>;
const object=(value:unknown):RecordValue=>value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
const nonempty=(value:unknown):value is string=>typeof value === "string" && !!value.trim();
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const digest=(value:unknown)=>hash(canonicalJson(value));
const stamp=(value:unknown)=>typeof value === "string" ? Date.parse(value) : NaN;
const count=(value:unknown):value is number=>typeof value === "number" && Number.isSafeInteger(value) && value>=0;
const micro=(value:unknown):value is string=>typeof value === "string" && /^(0|[1-9]\d*)$/.test(value);
const DAY=86400000;
const VERSION="capability-learning-v1";
// Private retrospective review descriptors are stored alongside existing
// registry metadata. They are not owner-authored grades or delivery counts.
const conversationDimensions = ["conversational_intelligence","emotional_intelligence","contextual_continuity","instruction_following","creativity_humor"] as const;
type ConversationDimension = typeof conversationDimensions[number];
type ReviewScore = 0|1|2;
type ReviewedConversationAssessment = {
  version:"conversation-rubric-v1"; owner_id:string; actor_id:string; request_id:string;
  attempt_id:string; provider:string; resolved_model_id:string; prepared_sha256:string;
  checkpoint_sha256:string; response_sha256:string; reviewed_at:string;
  scores:Partial<Record<ConversationDimension,ReviewScore>>;
};
export type CapabilityLearningScope={owner_id:string;actor_id:string;reviewed_seed_attempt_ids?:string[]};
export type CapabilityLearningConfig={version:string;scopes:CapabilityLearningScope[];lookback_days:number;recent_attempt_pages:number;max_responses:number};
export type LearningSourceRecords={workflow:unknown;attempt:unknown;request:unknown;assistant:unknown;nextMessage?:unknown;reaction?:unknown};
type SourceFeedback={
  source:"message_reaction"|"adjacent_user_feedback"|"internal_review"|"provider_execution";
  source_id:string;observed_at:string;dimension:string;outcome:"positive"|"negative"|"ambiguous";
  confidence:string;excerpt:string;source_sha256:string;
  explicit_grade?:{dimension:CapabilityDimension;value:number};
};
export type MaintainedResponseObservation={
  kind:"saved_answer"|"provider_failure";
  owner_id:string;actor_id:string;chat_id:string;request_id:string;provider:string;requested_model_id:string;resolved_model_id:string;
  observed_at:string;verified_at:string;task_excerpt:string;source_intent:string;response_sha256?:string;assistant_message_id?:string;
  attempt_id:string;attempt_key:string;prepared_sha256:string;checkpoint_sha256:string;provider_receipt_id:string;
  runtime_configuration:RecordValue;feedback:SourceFeedback[];
  measurements:{input_tokens?:number;output_tokens?:number;cost_micro_usd?:string;provider_elapsed_ms?:number;server_to_saved_answer_ms?:number};
};
type StoredLearning={version:typeof VERSION;config_sha256:string;checked_at:string;observations:MaintainedResponseObservation[];sha256:string};
/** Safe projection for the authenticated owner/actor only. This never appears
 * in the unauthenticated /api/models projection or Developer Orchestrator. */
export type MaintainedModelEvidence={
  checked_at:string;
  feedback:Array<SourceFeedback & {request_id:string;provider:string;model:string;intent:string;task_excerpt:string;verified_at:string}>;
  measurements:Array<MaintainedResponseObservation["measurements"] & {effort?:string;delivery?:MaintainedResponseObservation["kind"];request_id:string;observed_at:string;verified_at:string;source_intent:string}>;
  sample_count:number;
  ratings:Partial<Record<CapabilityDimension,CapabilityRating>>;
  rating_sources:Record<string,CapabilityRatingSource>;
};
export type CapabilityLearningBatch={observations:MaintainedResponseObservation[];checked_at:string;failed_scopes:string[];inspected_attempts:number;inspected_attempt_ids:string[];rejected_responses:number};

function messageText(value:unknown):string|undefined {
  if (typeof value !== "string") return undefined;
  try {const parsed=object(JSON.parse(value));if (typeof parsed.text === "string") return parsed.text;} catch { /* plain text */ }
  return value;
}
function messageModel(row:RecordValue):unknown {
  try {return object(JSON.parse(String(row.content))).model ?? row.model;}catch{return row.model;}
}
function feedbackDimension(value:string):string {
  return ({continuity:"contextual_continuity",objective_fidelity:"instruction_following",accuracy:"factual_accuracy"} as Record<string,string>)[value] ?? "user_satisfaction";
}

/** Verification is performed by maintenance, before any observation is stored.
 * Successful delivery, selection frequency and continued conversation create
 * NO positive quality event and NO numerical capability grade. */
export function verifyMaintainedResponse(records:LearningSourceRecords,scope:CapabilityLearningScope,nowIso:string,lookbackDays=30):MaintainedResponseObservation|undefined {
  const workflow=object(records.workflow),attempt=object(records.attempt),request=object(records.request),assistant=object(records.assistant);
  const now=stamp(nowIso),completed=stamp(request.completed_at),prepared=object(attempt.prepared_payload);
  const sameScope=(row:RecordValue)=>row.owner_id===scope.owner_id && row.actor_id===scope.actor_id && row.chat_id===workflow.chat_id && row.request_id===workflow.request_id;
  const model=attempt.resolved_model ?? attempt.model;
  const receiptIdentity=capabilityOutcomeReceiptIdentity(attempt.response_checkpoint);
  if (!Number.isFinite(now) || !Number.isFinite(completed) || completed>now || completed<now-lookbackDays*DAY ||
      !sameScope(workflow) || workflow.status!=="completed" || !sameScope(attempt) || attempt.state!=="settled" ||
      ![attempt.provider,attempt.model,model,attempt.id,attempt.attempt_key,attempt.provider_receipt_id,workflow.chat_id,workflow.request_id].every(nonempty) ||
      request.status!=="completed" || request.actor_id!==scope.actor_id || request.chat_id!==workflow.chat_id || request.request_id!==workflow.request_id ||
      ![attempt.model,model].includes(request.assistant_model) || !nonempty(request.assistant_content) ||
      assistant.id!==request.assistant_message_id || assistant.actor_id!==scope.actor_id || assistant.chat_id!==workflow.chat_id || assistant.role!=="assistant" ||
      ![attempt.model,model].includes(messageModel(assistant)) ||
      assistant.model!==undefined&&assistant.model!==messageModel(assistant) || messageText(assistant.content)!==request.assistant_content ||
      !Number.isFinite(stamp(assistant.created_at)) || stamp(assistant.created_at)>completed ||
      capabilityOutcomeReceiptText(attempt.response_checkpoint)!==request.assistant_content ||
      receiptIdentity?.model!==model || receiptIdentity?.id!==attempt.provider_receipt_id ||
      prepared.provider!==attempt.provider || prepared.model!==attempt.model || prepared.hash!==attempt.prepared_hash ||
      digest({schemaVersion:prepared.schemaVersion,provider:prepared.provider,model:prepared.model,endpoint:prepared.endpoint,payload:prepared.payload})!==attempt.prepared_hash) return undefined;
  const delivery=object(object(workflow.checkpoints)["routing-delivery-audit:v1"]);
  if (Object.keys(delivery).length && (delivery.provider!==attempt.provider || ![attempt.model,model].includes(delivery.model))) return undefined;
  const responseHash=hash(request.assistant_content);
  const feedback:SourceFeedback[]=[];
  const reaction=object(records.reaction);
  if (reaction.message_id===assistant.id && reaction.actor_id===scope.actor_id && reaction.chat_id===workflow.chat_id &&
      stamp(reaction.updated_at)>=completed && stamp(reaction.updated_at)<=now &&
      ["like","love","dislike","laugh","surprised","sad","frustrated"].includes(String(reaction.reaction))) {
    feedback.push({source:"message_reaction",source_id:String(assistant.id),observed_at:String(reaction.updated_at),dimension:"user_satisfaction",
      outcome:reaction.reaction==="dislike" ? "negative" : ["like","love"].includes(String(reaction.reaction)) ? "positive" : "ambiguous",
      confidence:"direct_response_reaction; subjective",excerpt:String(reaction.reaction),source_sha256:digest(reaction)});
  }
  const next=object(records.nextMessage),text=messageText(next.content);
  // Loader supplies the immediate saved successor, including intervening
  // assistant/system messages. Never skip over a different message to blame a model.
  if (next.role==="user" && next.actor_id===scope.actor_id && next.chat_id===workflow.chat_id && nonempty(next.id) &&
      stamp(next.created_at)>completed && stamp(next.created_at)<=now && stamp(next.created_at)-completed<=90*60000 &&
      text && !/^\s*(?:new topic|change of subject|switching (?:topics|gears))\s*:/i.test(text)) {
    const classification=classifyCurrentTurnFeedback(text);
    const explicitGrade=Object.entries(CAPABILITY_FEEDBACK_LABELS).flatMap(([dimension,label])=>{
      for(let value=1;value<=10;value++)if(text.trim()===`${label}: ${value}/10`)return [{dimension:dimension as CapabilityDimension,value}];
      return [];
    })[0];
    // The classifier supplies a conservative categorical label, not a score.
    // Preserve the actual comment and uncertainty for the selection LLM.
    if (classification.polarity!=="none" || explicitGrade) feedback.push({source:"adjacent_user_feedback",source_id:next.id,
      observed_at:String(next.created_at),dimension:explicitGrade?.dimension ?? feedbackDimension(classification.dimension),outcome:explicitGrade ? "ambiguous" : classification.polarity as "positive"|"negative"|"ambiguous",
      confidence:explicitGrade ? "explicit user 1–10 grade; subjective, single task" : "explicit_adjacent_comment; target context-attributed, not independent correctness",
      excerpt:text.slice(0,240),source_sha256:digest(next),...(explicitGrade ? {explicit_grade:explicitGrade} : {})});
  }
  const audit=object(request.review_audit);
  if (audit.finalHash===responseHash && Array.isArray(audit.reviews)) {
    const last=object(audit.reviews.at(-1)),review=object(last.review);
    if (last.answerHash===responseHash && Array.isArray(review.checks)) {
      for (const raw of review.checks.slice(0,128)) {
        const check=object(raw);
        if (typeof check.passed!=="boolean" || !nonempty(check.id) || !nonempty(check.evidence)) continue;
        feedback.push({source:"internal_review",source_id:`review:${String(workflow.request_id)}:${check.id}`,observed_at:String(request.completed_at),
          dimension:"task_rubric",outcome:check.passed ? "ambiguous" : "negative",
          confidence:"internal_check; selection-biased, not independent correctness proof",
          excerpt:`${check.id}: ${check.passed ? "passed" : "failed"}; ${check.evidence}`.slice(0,240),source_sha256:digest({audit,check:check.id})});
      }
    }
  }
  const usage=object(attempt.usage),measurements:MaintainedResponseObservation["measurements"]={};
  if (count(usage.inputTokens)) measurements.input_tokens=usage.inputTokens;
  if (count(usage.outputTokens)) measurements.output_tokens=usage.outputTokens;
  if (micro(attempt.actual_microusd)) measurements.cost_micro_usd=attempt.actual_microusd;
  const elapsed=stamp(attempt.settled_at)-stamp(attempt.dispatched_at);
  if (Number.isFinite(elapsed) && elapsed>=0 && stamp(attempt.settled_at)<=now) measurements.provider_elapsed_ms=elapsed;
  const saved=completed-stamp(request.created_at);
  if (Number.isFinite(saved) && saved>=0) measurements.server_to_saved_answer_ms=saved;
  return {kind:"saved_answer",owner_id:scope.owner_id,actor_id:scope.actor_id,chat_id:String(workflow.chat_id),request_id:String(workflow.request_id),
    provider:String(attempt.provider),requested_model_id:String(attempt.model),resolved_model_id:String(model),observed_at:String(request.completed_at),verified_at:nowIso,
    task_excerpt:typeof object(workflow.request_body).message==="string" ? String(object(workflow.request_body).message).slice(0,160) : "",
    source_intent:typeof delivery.classifiedIntent==="string" ? delivery.classifiedIntent : "unknown",
    response_sha256:responseHash,assistant_message_id:String(assistant.id),attempt_id:String(attempt.id),attempt_key:String(attempt.attempt_key),
    prepared_sha256:String(attempt.prepared_hash),checkpoint_sha256:digest(attempt.response_checkpoint),provider_receipt_id:String(attempt.provider_receipt_id),
    runtime_configuration:outcomeRuntimeConfiguration(prepared),measurements,feedback};
}

/** A terminal, exact-version provider failure is an execution observation,
 * separate from a saved answer's quality. Financial pauses, missing receipts,
 * transport errors without a returned version and unknown outcomes are never
 * charged against a model's intelligence or converted to grades. */
export function verifyMaintainedFailure(records:LearningSourceRecords,scope:CapabilityLearningScope,nowIso:string,lookbackDays=30):MaintainedResponseObservation|undefined {
  const workflow=object(records.workflow),attempt=object(records.attempt),prepared=object(attempt.prepared_payload),cp=object(attempt.response_checkpoint);
  const identity=capabilityOutcomeReceiptIdentity(cp),model=attempt.resolved_model ?? attempt.model;
  const sameScope=(row:RecordValue)=>row.owner_id===scope.owner_id&&row.actor_id===scope.actor_id&&row.chat_id===workflow.chat_id&&row.request_id===workflow.request_id;
  if(!sameScope(workflow)||!sameScope(attempt)||!["failed","completed","paused"].includes(String(workflow.status))||attempt.state!=="settled"||
    ![attempt.id,attempt.attempt_key,attempt.provider,attempt.model,model,attempt.provider_receipt_id,workflow.chat_id,workflow.request_id].every(nonempty)||
    !Number.isFinite(stamp(nowIso))||!Number.isFinite(stamp(attempt.settled_at))||stamp(attempt.settled_at)>stamp(nowIso)||stamp(attempt.settled_at)<stamp(nowIso)-lookbackDays*DAY||
    identity?.model!==model||identity?.id!==attempt.provider_receipt_id||typeof cp.body!=="string"||cp.status!==200||
    prepared.provider!==attempt.provider||prepared.model!==attempt.model||prepared.hash!==attempt.prepared_hash||
    digest({schemaVersion:prepared.schemaVersion,provider:prepared.provider,model:prepared.model,endpoint:prepared.endpoint,payload:prepared.payload})!==attempt.prepared_hash)return undefined;
  const payload=object(prepared.payload),streaming=payload.stream===true||String(prepared.endpoint).includes(":streamGenerateContent");
  const result=summarizeProviderOutcome(cp.body,String(attempt.provider),String(prepared.endpoint),streaming,cp.status);
  if(!result.streamComplete||!result.normalizedFailureReason)return undefined;
  const storedOutcome=object(object(attempt.evidence).providerOutcome);
  if(storedOutcome.normalizedFailureReason!==result.normalizedFailureReason)return undefined;
  const delivery=object(object(workflow.checkpoints)["routing-delivery-audit:v1"]),usage=object(attempt.usage);
  const measurements:MaintainedResponseObservation["measurements"]={};
  if(count(usage.inputTokens))measurements.input_tokens=usage.inputTokens;
  if(count(usage.outputTokens))measurements.output_tokens=usage.outputTokens;
  if(micro(attempt.actual_microusd))measurements.cost_micro_usd=attempt.actual_microusd;
  const elapsed=stamp(attempt.settled_at)-stamp(attempt.dispatched_at);
  if(Number.isFinite(elapsed)&&elapsed>=0)measurements.provider_elapsed_ms=elapsed;
  return {kind:"provider_failure",owner_id:scope.owner_id,actor_id:scope.actor_id,chat_id:String(workflow.chat_id),request_id:String(workflow.request_id),
    provider:String(attempt.provider),requested_model_id:String(attempt.model),resolved_model_id:String(model),observed_at:String(attempt.settled_at),verified_at:nowIso,
    task_excerpt:typeof object(workflow.request_body).message==="string" ? String(object(workflow.request_body).message).slice(0,160) : "",
    source_intent:typeof delivery.classifiedIntent==="string" ? delivery.classifiedIntent : "unknown",attempt_id:String(attempt.id),attempt_key:String(attempt.attempt_key),
    prepared_sha256:String(attempt.prepared_hash),checkpoint_sha256:digest(cp),provider_receipt_id:String(attempt.provider_receipt_id),runtime_configuration:outcomeRuntimeConfiguration(prepared),measurements,
    feedback:[{source:"provider_execution",source_id:`attempt:${String(attempt.id)}`,observed_at:String(attempt.settled_at),dimension:"reliability",outcome:"ambiguous",
      confidence:"verified terminal provider failure; cause/configuration-specific, not a quality grade",
      excerpt:`${result.normalizedFailureReason}; ${result.providerIncompleteReason ?? result.providerFinishReason ?? result.providerResponseStatus ?? "unknown"}; runtime ${canonicalJson(outcomeRuntimeConfiguration(prepared))}`.slice(0,240),source_sha256:digest({checkpoint:cp,outcome:result})}]};
}

async function mapBounded<T,U>(values:T[],fn:(value:T)=>Promise<U>):Promise<U[]> {
  const result:U[]=new Array(values.length);let index=0;
  await Promise.all(Array.from({length:Math.min(2,values.length)},async()=>{while(index<values.length){const current=index++;result[current]=await fn(values[current]);}}));
  return result;
}
/** Existing owner-scoped, read-only ledger RPCs are used. No table grants,
 * bypasses, new jobs, paid calls, or request-time learning are introduced. */
async function loadRecentResponses(scope:CapabilityLearningScope,config:CapabilityLearningConfig,nowIso:string):Promise<{records:LearningSourceRecords[];inspected:number;attempt_ids?:string[]}> {
  const client=getSupabaseAdminClient();
  const rpc=async(name:string,args:RecordValue)=>{const result=await client.rpc(name,args);if(result.error)throw new Error(`capability_learning_${name}_unavailable`);return result.data;};
  let before:string|null=null,beforeId:string|null=null;
  // Reviewed historical seeds only backfill already identified exact receipts.
  // They receive the same scope/body/version verification as rolling discovery.
  const candidates:RecordValue[]=(scope.reviewed_seed_attempt_ids??[]).map(id=>({id}));
  // A receipt can leave the rolling activity window while its independent
  // assessment is still current. These IDs are discovery hints only. The
  // original scope, receipt, saved text and descriptor checks remain mandatory.
  // Project just the private review descriptors, never the full model metadata.
  const registry=await client.from("model_registry")
    .select("provider_name,model_id,assessments:source_metadata->capability_reviewed_assessments")
    .eq("is_active",true).limit(512).returns<{provider_name:string;model_id:string;assessments:unknown}>();
  if(registry.error) throw new Error("capability_learning_assessments_unavailable");
  const discovered=new Map<string,number>();
  for(const entry of registry.data??[]){
    if(!Array.isArray(entry.assessments)||entry.assessments.length>64)continue;
    for(const value of entry.assessments){
      const review=object(value),at=stamp(review.reviewed_at);
      if(review.version!=="conversation-rubric-v1"||review.owner_id!==scope.owner_id||review.actor_id!==scope.actor_id||
          review.provider!==entry.provider_name||review.resolved_model_id!==entry.model_id||
          !nonempty(review.request_id)||!nonempty(review.attempt_id)||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(review.attempt_id)||
          ![review.prepared_sha256,review.checkpoint_sha256,review.response_sha256].every(v=>typeof v==="string"&&/^[a-f0-9]{64}$/i.test(v))||
          !Number.isFinite(at)||at>stamp(nowIso)||at<stamp(nowIso)-config.lookback_days*DAY)continue;
      // Repeated descriptors confer no discovery priority.
      discovered.set(review.attempt_id,discovered.has(review.attempt_id)?-1:at);
    }
  }
  const room=Math.max(0,Math.min(24,Math.floor(config.max_responses/2),config.max_responses-candidates.length-1));
  for(const [id] of [...discovered].filter(([id,at])=>at>=0&&!scope.reviewed_seed_attempt_ids?.includes(id))
      .sort(([a,t],[b,u])=>u-t||a.localeCompare(b)).slice(0,room)) candidates.push({id});
  let inspected=0;
  // Exact categories which can produce the final saved text. Matching hashes
  // and saved identities, not a category name, establish final attribution.
  const generationCategories=new Set(["chat","required_review_revision","collaboration_synthesis","capability_lead","capability_finalization"]);
  for(let page=0;page<config.recent_attempt_pages;page++) {
    const raw=await rpc("standalone_recent_activity",{p_owner:scope.owner_id,p_actor:scope.actor_id,p_before:before,p_before_id:beforeId});
    if(!Array.isArray(raw)) throw new Error("capability_learning_recent_activity_invalid");
    const rows=raw.map(object);inspected+=rows.length;
    candidates.push(...rows.filter(row=>row.actor_id===scope.actor_id && row.state==="settled" && generationCategories.has(String(row.category)) &&
      stamp(row.created_at)>=stamp(nowIso)-config.lookback_days*DAY && stamp(row.created_at)<=stamp(nowIso)));
    const last=rows.at(-1);
    if(rows.length<25 || !last || stamp(last.created_at)<stamp(nowIso)-config.lookback_days*DAY || candidates.length>=config.max_responses) break;
    if(!nonempty(last.created_at)||!nonempty(last.id)) throw new Error("capability_learning_cursor_invalid");
    before=last.created_at;beforeId=last.id;
  }
  const workflowCache=new Map<string,Promise<unknown>>(),scopeCache=new Map<string,Promise<unknown>>();
  const selected=[...new Map(candidates.map(row=>[row.id,row])).values()].slice(0,config.max_responses);
  const records=await mapBounded(selected,async summary=>{
    const details=object(await rpc("standalone_attempt_details",{p_owner:scope.owner_id,p_attempt:summary.id}));
    const attempt=object(Array.isArray(details.attempts) ? details.attempts[0] : undefined);
    if(attempt.id!==summary.id||!nonempty(attempt.request_id)||!nonempty(attempt.chat_id)||attempt.owner_id!==scope.owner_id||attempt.actor_id!==scope.actor_id) return undefined;
    if(!scopeCache.has(attempt.chat_id)) scopeCache.set(attempt.chat_id,rpc("standalone_authorize_scope",{p_owner:scope.owner_id,p_actor:scope.actor_id,p_chat:attempt.chat_id}));
    if(await scopeCache.get(attempt.chat_id)!==true) return undefined;
    if(!workflowCache.has(attempt.request_id)) workflowCache.set(attempt.request_id,rpc("standalone_workflow_summary",{p_owner:scope.owner_id,p_request:attempt.request_id,p_delivery:true}));
    const [workflow,requestResult]=await Promise.all([workflowCache.get(attempt.request_id)!,
      client.from("chat_requests").select("request_id,actor_id,chat_id,status,assistant_model,assistant_content,assistant_message_id,created_at,completed_at,review_audit")
        .eq("actor_id",scope.actor_id).eq("chat_id",attempt.chat_id).eq("request_id",attempt.request_id).maybeSingle<RecordValue>()]);
    if(requestResult.error) throw new Error("capability_learning_request_unavailable");
    const request=object(requestResult.data);
    if(request.status!=="completed"||!nonempty(request.assistant_message_id)) return {workflow,attempt,request,assistant:{}};
    const assistantResult=await client.from("messages").select("id,actor_id,chat_id,role,content,created_at")
      .eq("actor_id",scope.actor_id).eq("chat_id",attempt.chat_id).eq("id",request.assistant_message_id).maybeSingle<RecordValue>();
    if(assistantResult.error) throw new Error("capability_learning_assistant_unavailable");
    const assistant=object(assistantResult.data);
    if(!nonempty(assistant.created_at)) return undefined;
    const [next,reaction]=await Promise.all([
      client.from("messages").select("id,actor_id,chat_id,role,content,created_at").eq("actor_id",scope.actor_id).eq("chat_id",attempt.chat_id)
        .gt("created_at",assistant.created_at).order("created_at",{ascending:true}).limit(1).returns<RecordValue>(),
      client.from("message_reactions").select("message_id,actor_id,chat_id,reaction,updated_at").eq("actor_id",scope.actor_id).eq("chat_id",attempt.chat_id)
        .eq("message_id",request.assistant_message_id).maybeSingle<RecordValue>(),
    ]);
    if(next.error||reaction.error) throw new Error("capability_learning_feedback_unavailable");
    return {workflow,attempt,request,assistant,nextMessage:next.data?.[0],reaction:reaction.data};
  });
  return {records:records.filter((value):value is NonNullable<typeof value>=>!!value),inspected,attempt_ids:selected.map(row=>String(row.id))};
}

/** Only already verified, current, same-scope receipts may support a reviewed
 * conversational grade. Never infer a grade from feedback, delivery or model
 * family. No transcript, reviewer identity claim, or new synchronous I/O. */
function matchingConversationReviews(rows:MaintainedResponseObservation[],metadata:RecordValue,nowIso:string) {
  const raw=metadata.capability_reviewed_assessments;
  const assessments=Array.isArray(raw)&&raw.length<=64 ? raw.map(object) : [];
  const matches=new Map<string,{row:MaintainedResponseObservation;review:ReviewedConversationAssessment}>();
  for(const row of rows){
    if(row.kind!=="saved_answer")continue;
    const found=assessments.filter(review=>review.version==="conversation-rubric-v1" &&
      review.owner_id===row.owner_id&&review.actor_id===row.actor_id&&review.request_id===row.request_id&&
      review.attempt_id===row.attempt_id&&review.provider===row.provider&&review.resolved_model_id===row.resolved_model_id&&
      review.prepared_sha256===row.prepared_sha256&&review.checkpoint_sha256===row.checkpoint_sha256&&
      !!row.response_sha256&&review.response_sha256===row.response_sha256&&
      Number.isFinite(stamp(review.reviewed_at))&&stamp(review.reviewed_at)>=stamp(row.observed_at)&&stamp(review.reviewed_at)<=stamp(nowIso)&&
      review.scores&&typeof review.scores==="object"&&!Array.isArray(review.scores)&&
      Object.entries(object(review.scores)).length>0&&Object.entries(object(review.scores)).every(([key,value])=>
        conversationDimensions.includes(key as ConversationDimension)&&(value===0||value===1||value===2)));
    // Duplicate/conflicting assessments are not counted twice.
    if(found.length===1)matches.set(row.attempt_id,{row,review:found[0] as ReviewedConversationAssessment});
  }
  return matches;
}

function reviewedConversationGrades(rows:MaintainedResponseObservation[],metadata:RecordValue,nowIso:string) {
  const matches=matchingConversationReviews(rows,metadata,nowIso);
  const ratings:MaintainedModelEvidence['ratings']={},rating_sources:MaintainedModelEvidence['rating_sources']={};
  for(const dimension of conversationDimensions){
    const relevant=[...matches.values()].filter(({review})=>review.scores[dimension]!==undefined);
    if(!relevant.length)continue;
    const latest=relevant.map(({row})=>row.observed_at).sort((a,b)=>stamp(b)-stamp(a))[0];
    const evidenceIds=relevant.map(({review})=>digest(review)).sort();
    const id="scoped-conversation-review:"+digest({dimension,evidenceIds});
    const aliases=[...new Set(relevant.map(({row})=>row.requested_model_id).filter(name=>name!==relevant[0].row.resolved_model_id))].sort();
    ratings[dimension]={value:Math.round(1+9*relevant.reduce((n,{review})=>n+review.scores[dimension]!,0)/(2*relevant.length)),
      confidence:"low",evidence_ids:evidenceIds,source_id:id,
      configuration:canonicalJson([...new Set(relevant.map(({row})=>canonicalJson(row.runtime_configuration)))].sort()),
      observed_at:latest,benchmark_model_version:relevant[0].row.resolved_model_id};
    rating_sources[id]={dimension,metric:"Retrospective independent conversation rubric",url:"",
      method:"0=failed, 1=partial, 2=met; round(1+9*sum/(2*n)); omit non-applicable dimensions",
      confidence:"low",scope:`Current owner/actor only. n=${relevant.length} reviewed real replies; selection-biased, not blinded or a controlled benchmark. Latest observation ${latest}. ${aliases.length?`Historical requests via ${aliases.join(", ")} resolved to this exact snapshot; relevant historical risk, NOT a current alias score. `:""}Compare task relevance; do not generalize to all users/tasks.`,
      configuration_caveat:"Exact saved response, frozen request and settled receipt hashes verified by existing learning maintenance; reviewed grade, not a delivery count."};
  }
  return {ratings,rating_sources};
}

export function createCapabilityLearningMaintainer(config:CapabilityLearningConfig) {
  if(!nonempty(config.version)||!Array.isArray(config.scopes)||config.scopes.some(scope=>!nonempty(scope.owner_id)||!nonempty(scope.actor_id)||
      scope.reviewed_seed_attempt_ids!==undefined&&(!Array.isArray(scope.reviewed_seed_attempt_ids)||scope.reviewed_seed_attempt_ids.length>8||
        scope.reviewed_seed_attempt_ids.some(id=>typeof id!=="string"||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))||new Set(scope.reviewed_seed_attempt_ids).size!==scope.reviewed_seed_attempt_ids.length)) ||
      !Number.isInteger(config.lookback_days)||config.lookback_days<1||config.lookback_days>30||
      !Number.isInteger(config.recent_attempt_pages)||config.recent_attempt_pages<1||config.recent_attempt_pages>8||
      !Number.isInteger(config.max_responses)||config.max_responses<1||config.max_responses>64) throw new Error("Invalid reviewed capability learning scope");
  const reviewed=structuredClone(config),configHash=digest({...reviewed,scopes:reviewed.scopes.map(({owner_id,actor_id})=>({owner_id,actor_id}))});
  const scopeKey=(scope:CapabilityLearningScope)=>`${scope.owner_id}:${scope.actor_id}`;
  return {
    async refresh(nowIso:string,load=loadRecentResponses):Promise<CapabilityLearningBatch> {
      if(getAccountingScope()) throw new Error("Capability learning maintenance must run outside conversational accounting");
      if(!Number.isFinite(stamp(nowIso))) throw new Error("Invalid maintenance timestamp");
      const batch:CapabilityLearningBatch={observations:[],checked_at:nowIso,failed_scopes:[],inspected_attempts:0,inspected_attempt_ids:[],rejected_responses:0};
      await Promise.all(reviewed.scopes.map(async scope=>{try{
        const result=await load(scope,reviewed,nowIso);batch.inspected_attempts+=result.inspected;
        batch.inspected_attempt_ids.push(...(result.attempt_ids ?? result.records.map(records=>String(object(records.attempt).id))));
        for(const records of result.records){const observed=verifyMaintainedResponse(records,scope,nowIso,reviewed.lookback_days) ?? verifyMaintainedFailure(records,scope,nowIso,reviewed.lookback_days);
          if(observed)batch.observations.push(observed);else batch.rejected_responses++;}
      }catch{batch.failed_scopes.push(scopeKey(scope));}}));
      return batch;
    },
    store(provider:string,modelId:string,metadata:RecordValue,batch:CapabilityLearningBatch):RecordValue {
      const prior=object(metadata.capability_learning);
      const priorValid=prior.version===VERSION&&prior.config_sha256===configHash&&Array.isArray(prior.observations)&&
        digest({version:prior.version,config_sha256:prior.config_sha256,checked_at:prior.checked_at,observations:prior.observations})===prior.sha256;
      const retained=priorValid ? (prior.observations as MaintainedResponseObservation[]).filter(row=>
        reviewed.scopes.some(scope=>scope.owner_id===row.owner_id&&scope.actor_id===row.actor_id)&&
        row.provider===provider&&row.resolved_model_id===modelId&&
        stamp(row.observed_at)>=stamp(batch.checked_at)-reviewed.lookback_days*DAY&&stamp(row.observed_at)<=stamp(batch.checked_at)&&
        Number.isFinite(stamp(row.verified_at))&&stamp(row.verified_at)<=stamp(batch.checked_at)&&
        (!batch.inspected_attempt_ids.includes(row.attempt_id)||batch.failed_scopes.includes(`${row.owner_id}:${row.actor_id}`))) : [];
      const current=batch.observations.filter(row=>row.provider===provider && row.resolved_model_id===modelId);
      const unique=new Map([...retained,...current].map(row=>[`${row.owner_id}:${row.actor_id}:${row.attempt_id}`,row]));
      const newest=(a:MaintainedResponseObservation,b:MaintainedResponseObservation)=>stamp(b.observed_at)-stamp(a.observed_at);
      const rows=[...unique.values()].sort(newest);
      if(rows.length>64){
        // Preserve reviewed evidence of all polarities before ordinary delivery
        // samples. Only exactly bound reviews and literal owner grades qualify.
        const matched=matchingConversationReviews(rows,metadata,batch.checked_at);
        const priority=(row:MaintainedResponseObservation)=>Number(matched.get(row.attempt_id)?.row===row||
          row.feedback.some(event=>!!event.explicit_grade && event.source==="adjacent_user_feedback" &&
            !!CAPABILITY_FEEDBACK_LABELS[event.explicit_grade.dimension]&&Number.isInteger(event.explicit_grade.value)&&
            event.explicit_grade.value>=1&&event.explicit_grade.value<=10&&
            event.excerpt.trim()===`${CAPABILITY_FEEDBACK_LABELS[event.explicit_grade.dimension]}: ${event.explicit_grade.value}/10`));
        rows.sort((a,b)=>priority(b)-priority(a)||newest(a,b));
      }
      // Measurements and feedback consumers still see the newest samples first.
      const observations=rows.slice(0,64).sort(newest);
      // A failed refresh never makes an old observation look newly checked.
      if(batch.failed_scopes.length===reviewed.scopes.length) return {...metadata,capability_learning_last_error_at:batch.checked_at};
      const body={version:VERSION,config_sha256:configHash,checked_at:batch.checked_at,observations};
      return {...metadata,capability_learning:{...body,sha256:digest(body)}};
    },
    read(provider:string,modelId:string,metadata:RecordValue,nowIso:string):MaintainedModelEvidence|undefined {
      const scope=getAccountingScope();if(scope?.kind!=="standalone")return undefined;
      if(!reviewed.scopes.some(row=>row.owner_id===scope.context.userId&&row.actor_id===scope.context.actorId))return undefined;
      const raw=object(metadata.capability_learning) as unknown as StoredLearning;
      if(raw.version!==VERSION||raw.config_sha256!==configHash||!Array.isArray(raw.observations)||
          !Number.isFinite(stamp(nowIso))||!Number.isFinite(stamp(raw.checked_at))||stamp(raw.checked_at)>stamp(nowIso)||stamp(raw.checked_at)<stamp(nowIso)-DAY ||
          digest({version:raw.version,config_sha256:raw.config_sha256,checked_at:raw.checked_at,observations:raw.observations})!==raw.sha256) return undefined;
      const rows=raw.observations.filter(row=>row.owner_id===scope.context.userId && row.actor_id===scope.context.actorId &&
        row.request_id!==scope.context.requestId && row.provider===provider && row.resolved_model_id===modelId &&
        Number.isFinite(stamp(row.verified_at))&&stamp(row.verified_at)<=stamp(raw.checked_at)&&stamp(row.verified_at)>=stamp(row.observed_at)&&
        stamp(row.observed_at)<=stamp(raw.checked_at)&&stamp(row.observed_at)>=stamp(nowIso)-reviewed.lookback_days*DAY);
      if(!rows.length)return undefined;
      const ratings:MaintainedModelEvidence['ratings']={},rating_sources:MaintainedModelEvidence['rating_sources']={};
      const grades=rows.flatMap(row=>row.feedback.filter(event=>event.explicit_grade).map(event=>({row,event})))
        .sort((a,b)=>stamp(b.event.observed_at)-stamp(a.event.observed_at));
      for(const {row,event} of grades){
        const grade=event.explicit_grade!;
        if(ratings[grade.dimension]||!CAPABILITY_FEEDBACK_LABELS[grade.dimension]||!Number.isInteger(grade.value)||grade.value<1||grade.value>10||
          event.source!=="adjacent_user_feedback"||event.excerpt.trim()!==`${CAPABILITY_FEEDBACK_LABELS[grade.dimension]}: ${grade.value}/10`)continue;
        const id=`scoped-user:${event.source_id}`;
        ratings[grade.dimension]={value:grade.value,confidence:"low",evidence_ids:[event.source_id],source_id:id,
          configuration:canonicalJson(row.runtime_configuration),observed_at:event.observed_at,benchmark_model_version:row.resolved_model_id};
        rating_sources[id]={dimension:grade.dimension,metric:"Explicit owner 1–10 grade of one saved Katie answer",url:"",
          method:"Literal dimension-specific user value; no sentiment conversion or inferred missing scores",confidence:"low",
          scope:`Current owner and Katie actor only; one task, subjective and selection-biased. Observed ${event.observed_at}. Task: ${row.task_excerpt || "unknown"}. Compare task relevance; not a global grade.`,
          configuration_caveat:`Exact receipt/version/prepared runtime. Last source verification ${row.verified_at}; not an independently controlled benchmark.`};
      }
      const reviewedGrades=reviewedConversationGrades(rows,metadata,nowIso);
      for(const [dimension,grade] of Object.entries(reviewedGrades.ratings)){
        const key=dimension as CapabilityDimension;
        // Preserve explicit owner grades; do not silently relabel them as an
        // independent evaluation or replace them with retrospective scoring.
        if(!ratings[key]&&grade){ratings[key]=grade;rating_sources[grade.source_id]=reviewedGrades.rating_sources[grade.source_id];}
      }
      return {checked_at:raw.checked_at,sample_count:rows.length,ratings,rating_sources,
        feedback:rows.flatMap(row=>row.feedback.filter(event=>event.source!=="internal_review"||event.outcome==="negative").map(event=>({...event,request_id:row.request_id,provider:row.provider,model:row.resolved_model_id,
          intent:row.source_intent,task_excerpt:row.task_excerpt,verified_at:row.verified_at}))).sort((a,b)=>stamp(b.observed_at)-stamp(a.observed_at)).slice(0,16),
        measurements:rows.slice(0,12).map(row=>({...row.measurements,
          ...(row.requested_model_id===row.resolved_model_id && typeof row.runtime_configuration?.effort==="string"
            ? {effort:row.runtime_configuration.effort.toLowerCase(),delivery:row.kind} : {}),
          request_id:row.request_id,observed_at:row.observed_at,verified_at:row.verified_at,source_intent:row.source_intent}))};
    },
  };
}

export const maintainedCapabilityLearning=createCapabilityLearningMaintainer(manifest.maintenance as CapabilityLearningConfig);
