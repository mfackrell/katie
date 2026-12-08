import { createHash,createHmac,randomUUID } from "node:crypto";
import fixturesManifest from "@/config/katie-model-evaluation-fixtures.json";
import { getAccountingScope,runWithStandaloneActivity } from "@/lib/standalone-accounting/context";
import { createStandaloneLedger } from "@/lib/standalone-accounting/ledger";
import { loadStandalonePricing } from "@/lib/standalone-accounting/pricing-intake";
import { canonicalJson } from "@/lib/standalone-accounting/estimate";
import { cachedWorkflowValue } from "@/lib/standalone-accounting/workflow";
import { quoteSerializedRoutingRequest,executeSingleQuotedEvaluationRequest } from "@/lib/router/control-plane-economics";
import type { ChatGenerateParams,LlmProvider } from "@/lib/providers/types";
import { conversationCacheKey } from "@/lib/providers/openai-cache";
import type { LedgerAttempt } from "@/lib/standalone-accounting/types";
import type { CapabilityDimension,CapabilityRating,CapabilityRatingSource } from "./capability-ratings";
import { capabilityOutcomeReceiptIdentity,capabilityOutcomeReceiptText,outcomeRuntimeConfiguration } from "./capability-outcomes";

export const EVALUATION_PLAN_KEY="capability-evaluation-plan:v1";
export const EVALUATION_RESULTS_KEY="capability-evaluation-results:v1";
export const EVALUATION_ASSESSMENT_KEY="capability-evaluation-assessment:v1";
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
export const evaluationDigest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
export const evaluationTextHash=(value:string)=>createHash("sha256").update(value).digest("hex");
const hashPattern=/^[a-f0-9]{64}$/;
const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const moneyPattern=/^(0|[1-9]\d*)$/;
export type EvaluationModel={provider:LlmProvider["name"];modelId:string};
export type EvaluationCheck={id:string;dimension:CapabilityDimension;criterion:string};
export type EvaluationFixture={id:string;label:string;context:string;prompt:string;checks:EvaluationCheck[]};
export const KATIE_EVALUATION_FIXTURE_VERSION=fixturesManifest.version;
export const KATIE_EVALUATION_FIXTURES=fixturesManifest.fixtures as EvaluationFixture[];
export type EvaluationChoices={requestId?:string;models:EvaluationModel[];fixtureIds:string[];spendingLimitMicrousd:string};
export type EvaluationRecovery={sourceRequestId:string;sourcePlanHash:string;sourcePacketSha256:string;settledMicrousd:string;originalLimitMicrousd:string;receiptBindingsSha256:string};
export type EvaluationPlan={
  version:"katie-evaluation-plan-v1";requestId:string;ownerId:string;actorId:string;chatId:string;planHash:string;
  fixtureVersion:string;pricingVersion:string;budgetRevision:number;spendingLimitMicrousd:string;reservedMicrousd:string;blockers:string[];
  personaSha256:string;personaCharacters:number;fixtureIds:string[];models:EvaluationModel[];recovery?:EvaluationRecovery;
  calls:Array<{id:string;answerId:string;fixtureId:string;model:EvaluationModel;params:ChatGenerateParams;commonInputSha256:string;requestHash:string;reservedMicrousd:string;inputAllowance:number;outputAllowance:number}>;
};
export type EvaluationAnswer={
  answerId:string;fixtureId:string;text:string;answerSha256:string;commonInputSha256:string;provider:string;requestedModelId:string;resolvedModelId:string;
  attemptKey:string;attemptId:string;preparedSha256:string;checkpointSha256:string;providerReceiptId:string;pricingVersion:string;
  inputTokens:number;outputTokens:number;actualMicrousd:string;providerElapsedMs:number|null;executionElapsedMs:number;observedAt:string;runtimeConfiguration:Record<string,unknown>;
};
export type BlindedEvaluationPacket={
  version:"katie-blind-packet-v1";sourceRequestId:string;planHash:string;personaSha256:string;fixtureVersion:string;
  persona:string;
  fixtures:Array<{id:string;context:string;prompt:string;checks:EvaluationCheck[];answers:Array<{answerId:string;answerSha256:string;text:string}>}>;
  packetSha256:string;
};
export type EvaluationResult={version:"katie-evaluation-results-v1";planHash:string;answers:EvaluationAnswer[];packet:BlindedEvaluationPacket;actualMicrousd:string;completedAt:string};
export type EvaluationAssessment={
  version:"katie-evaluation-assessment-v1";sourceRequestId:string;packetSha256:string;
  assessor:{id:string;kind:"human"|"independent_model";provider?:string;modelId?:string;method:"provider_blind_checklist";blinded:true};
  results:Array<{answerId:string;answerSha256:string;checks:Array<{id:string;passed:boolean|null;evidenceQuote:string;explanation:string}>}>;
};

/** Financial reporting includes paid failures even when no answer was accepted.
 * A reserved admission rejected before dispatch is explicitly a no-send event. */
export function summarizeEvaluationAttempts(attempts:Array<LedgerAttempt|null>){
  let known=0n,unknown=0;
  const usage=attempts.flatMap(attempt=>{
    if(!attempt)return [];
    const noSend=["paused","reserved","cancelled"].includes(attempt.state)&&!attempt.dispatched_at;
    const measured=!noSend&&typeof attempt.actual_microusd==="string"&&moneyPattern.test(attempt.actual_microusd);
    if(measured)known+=BigInt(attempt.actual_microusd!);
    const unresolved=!noSend&&!measured&&(["dispatched","uncertain","settled"].includes(attempt.state)||Boolean(attempt.dispatched_at));
    if(unresolved)unknown++;
    return [{attemptKey:attempt.attempt_key,state:attempt.state,
      disposition:noSend?"blocked_no_send":unresolved?"provider_cost_unknown":measured?"settled_cost":"not_dispatched",
      inputTokens:attempt.usage?.inputTokens??null,outputTokens:attempt.usage?.outputTokens??null,
      actualMicrousd:measured?attempt.actual_microusd:null,providerReceiptId:attempt.provider_receipt_id}];
  });
  return {actualMicrousd:known.toString(),unknownCostAttempts:unknown,usage};
}

export function validateEvaluationChoices(input:unknown):EvaluationChoices {
  const body=object(input);
  if(!Array.isArray(body.models)||body.models.length<2||body.models.length>4||!Array.isArray(body.fixtureIds)||!body.fixtureIds.length||body.fixtureIds.length>KATIE_EVALUATION_FIXTURES.length||
    !body.fixtureIds.every(id=>typeof id==="string"&&KATIE_EVALUATION_FIXTURES.some(f=>f.id===id))||new Set(body.fixtureIds).size!==body.fixtureIds.length||
    typeof body.spendingLimitMicrousd!=="string"||!moneyPattern.test(body.spendingLimitMicrousd)||BigInt(body.spendingLimitMicrousd)<=0n||
    body.requestId!==undefined&&(typeof body.requestId!=="string"||!uuidPattern.test(body.requestId)))throw new Error("Invalid controlled evaluation choices");
  const models=body.models.map(raw=>{const model=object(raw);if(!["openai","anthropic","google","grok"].includes(String(model.provider))||typeof model.modelId!=="string"||!model.modelId.trim()||model.modelId.length>160)throw new Error("Invalid evaluation model");return {provider:model.provider as LlmProvider["name"],modelId:model.modelId};});
  if(new Set(models.map(model=>`${model.provider}:${model.modelId}`)).size!==models.length)throw new Error("Duplicate evaluation model");
  return {models,fixtureIds:body.fixtureIds as string[],spendingLimitMicrousd:body.spendingLimitMicrousd,...(body.requestId ? {requestId:String(body.requestId)} : {})};
}

export async function prepareEvaluationPlan(choices:EvaluationChoices,context:Pick<ChatGenerateParams,"name"|"persona"|"cacheablePersona">,
  providers:LlmProvider[],secret:string,recovery?:EvaluationRecovery):Promise<EvaluationPlan> {
  const scope=getAccountingScope();if(scope?.kind!=="standalone"||!secret)throw new Error("Evaluation preview requires verified owner context");
  const ledger=createStandaloneLedger(),configuration=await ledger.readConfiguration(scope.context.userId);
  if(!configuration)throw new Error("Owner accounting configuration unavailable");
  const pricing=await loadStandalonePricing(ledger),requestId=choices.requestId ?? randomUUID();
  const blockers:string[]=[],cap=BigInt(choices.spendingLimitMicrousd);
  // The historical accounting directive is reporting-only. This is the explicit
  // experiment limit, not a claim that ordinary ledger quotes enforce a cap.
  if(configuration.request_limit_microusd!==null&&cap>BigInt(configuration.request_limit_microusd))blockers.push("Experiment limit exceeds the owner's existing configured request amount; additional authorization is required.");
  const calls:EvaluationPlan["calls"]=[];
  for(const fixtureId of choices.fixtureIds){
    const fixture=KATIE_EVALUATION_FIXTURES.find(row=>row.id===fixtureId)!;
    const common:ChatGenerateParams={name:context.name,persona:context.persona,...(context.cacheablePersona ? {cacheablePersona:context.cacheablePersona} : {}),
      summary:fixture.context,history:[],user:fixture.prompt,routingMode:"best_answer",promptCacheKey:conversationCacheKey(scope.context.actorId,scope.context.chatId)};
    const commonHash=evaluationDigest(common);
    for(const [index,model] of choices.models.entries()){
      const provider=providers.find(row=>row.name===model.provider),params={...common,modelId:model.modelId};
      const quote=provider ? await quoteSerializedRoutingRequest(provider,params,pricing) : null;
      const id=`${fixtureId}-${index}`,answerId=createHmac("sha256",secret).update(`${requestId}:${id}`).digest("hex").slice(0,24);
      if(!quote||quote.status!=="estimated"||quote.reservationMicrousd===null){blockers.push(`${model.provider}:${model.modelId} / ${fixtureId}: no complete supported serialized quote`);continue;}
      if(configuration.per_call_limit_microusd!==null&&BigInt(quote.reservationMicrousd)>BigInt(configuration.per_call_limit_microusd))blockers.push(`${model.provider}:${model.modelId}: quoted call exceeds the existing configured call amount`);
      calls.push({id,answerId,fixtureId,model,params,commonInputSha256:commonHash,requestHash:quote.request_hash,reservedMicrousd:quote.reservationMicrousd,inputAllowance:quote.inputTokens,outputAllowance:quote.outputAllowance});
    }
  }
  const reserved=calls.reduce((sum,call)=>sum+BigInt(call.reservedMicrousd),0n);
  if(reserved>cap)blockers.push("The sum of all conservatively quoted planned calls exceeds the explicit experiment limit.");
  const body={version:"katie-evaluation-plan-v1" as const,requestId,ownerId:scope.context.userId,actorId:scope.context.actorId,chatId:scope.context.chatId,
    fixtureVersion:fixturesManifest.version,pricingVersion:pricing.version,budgetRevision:configuration.budget_revision,
    spendingLimitMicrousd:choices.spendingLimitMicrousd,reservedMicrousd:reserved.toString(),blockers,
    personaSha256:evaluationTextHash(context.persona),personaCharacters:context.persona.length,fixtureIds:[...choices.fixtureIds],models:structuredClone(choices.models),calls,...(recovery?{recovery}: {})};
  return {...body,planHash:evaluationDigest(body)};
}

/** Recover only fixtures omitted from a completed, receipt-backed original comparison.
 * This is not a new spending authorization. The source plan and all its original
 * attempts must match, and every retry uses a single deterministic workflow ID. */
export function deriveEvaluationRecovery(source:Record<string,unknown>,attempts:Array<LedgerAttempt|null>,attemptCount:number){
  const checkpoints=object(source.checkpoints);
  const plan=checkpoints[EVALUATION_PLAN_KEY] as EvaluationPlan|undefined;
  const result=checkpoints[EVALUATION_RESULTS_KEY] as EvaluationResult|undefined;
  const reject=()=>{throw new Error("Original evaluation recovery evidence is incomplete or changed; no call was authorized");};
  if(source.status!=="completed"||!plan||!result||plan.version!=="katie-evaluation-plan-v1"||
    result.version!=="katie-evaluation-results-v1"||plan.recovery||plan.fixtureVersion!==KATIE_EVALUATION_FIXTURE_VERSION||
    plan.requestId!==source.request_id||plan.ownerId!==source.owner_id||plan.actorId!==source.actor_id||plan.chatId!==source.chat_id)return reject();
  const {planHash,...body}=plan;
  const original=validateEvaluationChoices({requestId:plan.requestId,models:plan.models,fixtureIds:plan.fixtureIds,spendingLimitMicrousd:plan.spendingLimitMicrousd});
  const missing=KATIE_EVALUATION_FIXTURES.filter(fixture=>!original.fixtureIds.includes(fixture.id)).map(fixture=>fixture.id);
  if(!missing.length||plan.blockers.length||evaluationDigest(body)!==planHash||result.planHash!==planHash||
    plan.calls.length!==original.models.length*original.fixtureIds.length||plan.calls.length!==result.answers.length||
    attempts.length!==plan.calls.length||attemptCount!==plan.calls.length||
    canonicalJson(makeBlindedEvaluationPacket(plan,result.answers))!==canonicalJson(result.packet))return reject();
  const context=(({name,persona,cacheablePersona})=>({name,persona,...(cacheablePersona?{cacheablePersona}: {})}))(plan.calls[0].params);
  if(evaluationTextHash(context.persona)!==plan.personaSha256||context.persona.length!==plan.personaCharacters)return reject();
  const seen=new Set<string>(),answerIds=new Set<string>(),receiptIds=new Set<string>(),bindings:unknown[]=[];
  let settled=0n;
  for(const call of plan.calls){
    const fixture=KATIE_EVALUATION_FIXTURES.find(row=>row.id===call.fixtureId);
    const index=original.models.findIndex(row=>row.provider===call.model.provider&&row.modelId===call.model.modelId);
    const key=call.fixtureId+":"+index;
    const {modelId,...common}=call.params;
    const attemptKey="model_evaluation_answer_"+call.id+":0";
    const answer=result.answers.find(row=>row.answerId===call.answerId);
    const attempt=attempts.find(row=>row?.attempt_key===attemptKey);
    if(!fixture||!original.fixtureIds.includes(call.fixtureId)||index<0||call.id!==call.fixtureId+"-"+index||
      seen.has(key)||answerIds.has(call.answerId)||!answer||!attempt||receiptIds.has(attempt.id)||
      modelId!==call.model.modelId||canonicalJson(common)!==canonicalJson({...context,summary:fixture.context,history:[],user:fixture.prompt,routingMode:"best_answer",promptCacheKey:conversationCacheKey(plan.actorId,plan.chatId)})||
      evaluationDigest(common)!==call.commonInputSha256||answer.commonInputSha256!==call.commonInputSha256||answer.fixtureId!==call.fixtureId||
      answer.provider!==call.model.provider||answer.requestedModelId!==call.model.modelId||answer.resolvedModelId!==call.model.modelId||
      answer.attemptKey!==attemptKey||answer.attemptId!==attempt.id||answer.answerSha256!==evaluationTextHash(answer.text)||
      attempt.owner_id!==plan.ownerId||attempt.actor_id!==plan.actorId||attempt.chat_id!==plan.chatId||attempt.request_id!==plan.requestId||
      attempt.state!=="settled"||attempt.provider!==call.model.provider||attempt.model!==call.model.modelId||
      (attempt.resolved_model??attempt.model)!==call.model.modelId||attempt.prepared_hash!==call.requestHash||
      answer.preparedSha256!==call.requestHash||attempt.pricing_version!==plan.pricingVersion||answer.pricingVersion!==plan.pricingVersion||
      !attempt.provider_receipt_id||attempt.provider_receipt_id!==answer.providerReceiptId||
      evaluationDigest(attempt.response_checkpoint)!==answer.checkpointSha256||
      typeof attempt.actual_microusd!=="string"||!moneyPattern.test(attempt.actual_microusd)||attempt.actual_microusd!==answer.actualMicrousd||
      attempt.usage?.inputTokens!==answer.inputTokens||attempt.usage?.outputTokens!==answer.outputTokens||attempt.settled_at!==answer.observedAt)return reject();
    const receipt=capabilityOutcomeReceiptIdentity(attempt.response_checkpoint);
    const prepared=object(attempt.prepared_payload);
    if(receipt?.id!==attempt.provider_receipt_id||receipt?.model!==call.model.modelId||
      capabilityOutcomeReceiptText(attempt.response_checkpoint)!==answer.text||
      evaluationDigest({schemaVersion:prepared.schemaVersion,provider:prepared.provider,model:prepared.model,endpoint:prepared.endpoint,payload:prepared.payload})!==call.requestHash)return reject();
    seen.add(key);answerIds.add(call.answerId);receiptIds.add(attempt.id);
    settled+=BigInt(attempt.actual_microusd);
    bindings.push({attemptId:attempt.id,attemptKey,receiptId:attempt.provider_receipt_id,preparedSha256:call.requestHash,checkpointSha256:answer.checkpointSha256,actualMicrousd:attempt.actual_microusd});
  }
  const limit=BigInt(original.spendingLimitMicrousd);
  if(settled.toString()!==result.actualMicrousd||settled>=limit)return reject();
  const hash=evaluationDigest({kind:"katie-evaluation-missing-fixtures-v1",ownerId:plan.ownerId,sourceRequestId:plan.requestId});
  const requestId=hash.slice(0,8)+"-"+hash.slice(8,12)+"-5"+hash.slice(13,16)+"-8"+hash.slice(17,20)+"-"+hash.slice(20,32);
  const choices=validateEvaluationChoices({requestId,models:original.models,fixtureIds:missing,spendingLimitMicrousd:(limit-settled).toString()});
  const recovery:EvaluationRecovery={sourceRequestId:plan.requestId,sourcePlanHash:planHash,sourcePacketSha256:result.packet.packetSha256,
    settledMicrousd:settled.toString(),originalLimitMicrousd:limit.toString(),receiptBindingsSha256:evaluationDigest(bindings)};
  return {choices,context,recovery};
}

export function publicEvaluationPreview(plan:EvaluationPlan){
  return {requestId:plan.requestId,planHash:plan.planHash,reservedMicrousd:plan.reservedMicrousd,spendingLimitMicrousd:plan.spendingLimitMicrousd,
    blockers:plan.blockers,...(plan.recovery?{recovery:plan.recovery}:{}),personaSha256:plan.personaSha256,personaCharacters:plan.personaCharacters,fixtureVersion:plan.fixtureVersion,pricingVersion:plan.pricingVersion,
    calls:plan.calls.map(call=>({fixtureId:call.fixtureId,provider:call.model.provider,modelId:call.model.modelId,inputAllowance:call.inputAllowance,outputAllowance:call.outputAllowance,reservedMicrousd:call.reservedMicrousd,requestHash:call.requestHash})),
    costCaveat:"Conservative serialized-call reservations include full allowed output/reasoning and assume no cache savings. They are estimates, not guarantees about a provider's invoice. Unplanned continuations/retries are blocked; actual settled costs are reported separately."};
}
export function makeBlindedEvaluationPacket(plan:EvaluationPlan,answers:EvaluationAnswer[]):BlindedEvaluationPacket {
  const body={version:"katie-blind-packet-v1" as const,sourceRequestId:plan.requestId,planHash:plan.planHash,personaSha256:plan.personaSha256,fixtureVersion:plan.fixtureVersion,
    persona:plan.calls[0]?.params.persona??"",
    fixtures:plan.fixtureIds.map(id=>{const fixture=KATIE_EVALUATION_FIXTURES.find(row=>row.id===id)!;return {id,context:fixture.context,prompt:fixture.prompt,checks:fixture.checks,
      answers:answers.filter(answer=>answer.fixtureId===id).map(answer=>({answerId:answer.answerId,answerSha256:answer.answerSha256,text:answer.text})).sort((a,b)=>a.answerId.localeCompare(b.answerId))};})};
  return {...body,packetSha256:evaluationDigest(body)};
}
export async function runControlledEvaluation(plan:EvaluationPlan,providers:LlmProvider[]):Promise<EvaluationResult> {
  const scope=getAccountingScope();if(scope?.kind!=="standalone"||scope.context.userId!==plan.ownerId||scope.context.actorId!==plan.actorId||scope.context.chatId!==plan.chatId||scope.context.requestId!==plan.requestId)throw new Error("Evaluation workflow identity mismatch");
  if(plan.blockers.length||BigInt(plan.reservedMicrousd)>BigInt(plan.spendingLimitMicrousd)||plan.calls.length!==plan.models.length*plan.fixtureIds.length)throw new Error("Evaluation quote is blocked");
  const {planHash,...body}=plan;if(evaluationDigest(body)!==planHash)throw new Error("Evaluation plan hash mismatch");
  const saved=await cachedWorkflowValue(EVALUATION_PLAN_KEY,async()=>plan);
  if(saved.planHash!==plan.planHash)throw new Error("Evaluation replay changed its frozen plan");
  const ledger=createStandaloneLedger(),answers:EvaluationAnswer[]=[];
  for(const [callIndex,call] of plan.calls.entries()){
    const answer=await cachedWorkflowValue(`capability-evaluation-answer:${call.id}`,async()=>{
      const configuration=await ledger.readConfiguration(plan.ownerId);
      const spent=answers.reduce((sum,row)=>sum+BigInt(row.actualMicrousd),0n),remaining=plan.calls.slice(callIndex).reduce((sum,row)=>sum+BigInt(row.reservedMicrousd),0n);
      if(!configuration||configuration.budget_revision!==plan.budgetRevision||
        configuration.request_limit_microusd!==null&&BigInt(plan.spendingLimitMicrousd)>BigInt(configuration.request_limit_microusd)||
        configuration.per_call_limit_microusd!==null&&BigInt(call.reservedMicrousd)>BigInt(configuration.per_call_limit_microusd)||
        spent+remaining>BigInt(plan.spendingLimitMicrousd))throw new Error("Remaining quoted calls no longer fit the experiment authorization; no further call was sent");
      const currentPricing=await loadStandalonePricing(ledger);
      if(currentPricing.version!==plan.pricingVersion)throw new Error("Pricing changed after preview; no new evaluation call was sent");
      const provider=providers.find(row=>row.name===call.model.provider);if(!provider)throw new Error("Evaluation provider unavailable");
      const activity=`model_evaluation_answer_${call.id}`,started=performance.now();
      const response=await runWithStandaloneActivity(activity,()=>executeSingleQuotedEvaluationRequest({requestHash:call.requestHash,pricingVersion:plan.pricingVersion,
        reservedMicrousd:call.reservedMicrousd,budgetRevision:plan.budgetRevision},()=>provider.generate(call.params)),"Owner-authorized controlled Katie model comparison");
      const attempt=await ledger.lookupAttempt(plan.ownerId,plan.requestId,`${activity}:0`),identity=capabilityOutcomeReceiptIdentity(attempt?.response_checkpoint);
      if(!attempt||attempt.state!=="settled"||attempt.owner_id!==plan.ownerId||attempt.actor_id!==plan.actorId||attempt.chat_id!==plan.chatId||attempt.request_id!==plan.requestId||
        attempt.provider!==call.model.provider||attempt.model!==call.model.modelId||attempt.prepared_hash!==call.requestHash||attempt.pricing_version!==plan.pricingVersion||
        !attempt.provider_receipt_id||identity?.id!==attempt.provider_receipt_id||identity.model!==(attempt.resolved_model??attempt.model)||
        capabilityOutcomeReceiptText(attempt.response_checkpoint)!==response.text||!response.text.trim()||!attempt.actual_microusd||!moneyPattern.test(attempt.actual_microusd))throw new Error("Evaluation response has no complete exact-model settled receipt; stop without retry");
      const input=attempt.usage?.inputTokens,output=attempt.usage?.outputTokens;
      if(typeof input!=="number"||!Number.isSafeInteger(input)||input<0||typeof output!=="number"||!Number.isSafeInteger(output)||output<0)throw new Error("Evaluation actual token usage unavailable");
      const elapsed=Date.parse(attempt.settled_at??"")-Date.parse(attempt.dispatched_at??"");
      return {answerId:call.answerId,fixtureId:call.fixtureId,text:response.text,answerSha256:evaluationTextHash(response.text),commonInputSha256:call.commonInputSha256,
        provider:attempt.provider,requestedModelId:attempt.model,resolvedModelId:identity.model,attemptKey:attempt.attempt_key,attemptId:attempt.id,
        preparedSha256:attempt.prepared_hash,checkpointSha256:evaluationDigest(attempt.response_checkpoint),providerReceiptId:attempt.provider_receipt_id,pricingVersion:attempt.pricing_version,
        inputTokens:input,outputTokens:output,actualMicrousd:attempt.actual_microusd,providerElapsedMs:Number.isFinite(elapsed)&&elapsed>=0?elapsed:null,
        executionElapsedMs:Math.round(performance.now()-started),observedAt:attempt.settled_at!,runtimeConfiguration:outcomeRuntimeConfiguration(attempt.prepared_payload)} satisfies EvaluationAnswer;
    });
    answers.push(answer);
    if(answers.reduce((sum,row)=>sum+BigInt(row.actualMicrousd),0n)>BigInt(plan.spendingLimitMicrousd))throw new Error("Actual provider charges exceeded the experiment estimate; remaining calls stopped");
  }
  const result:EvaluationResult={version:"katie-evaluation-results-v1",planHash:plan.planHash,answers,packet:makeBlindedEvaluationPacket(plan,answers),
    actualMicrousd:answers.reduce((sum,row)=>sum+BigInt(row.actualMicrousd),0n).toString(),completedAt:new Date().toISOString()};
  return cachedWorkflowValue(EVALUATION_RESULTS_KEY,async()=>result);
}

export function validateEvaluationAssessment(input:unknown,result:EvaluationResult):EvaluationAssessment {
  const raw=object(input),assessor=object(raw.assessor),packet=result.packet;
  const {packetSha256,...packetBody}=packet;
  if(packetSha256!==evaluationDigest(packetBody)||raw.sourceRequestId!==packet.sourceRequestId||raw.packetSha256!==packetSha256||
    typeof assessor.id!=="string"||!assessor.id.trim()||assessor.id.length>200||!["human","independent_model"].includes(String(assessor.kind))||
    assessor.method!=="provider_blind_checklist"||assessor.blinded!==true||assessor.kind==="independent_model"&&
      (typeof assessor.provider!=="string"||!assessor.provider.trim()||assessor.provider.length>100||typeof assessor.modelId!=="string"||!assessor.modelId.trim()||assessor.modelId.length>200)||
    !Array.isArray(raw.results)||raw.results.length!==result.answers.length)throw new Error("Assessment identity or blinded packet mismatch");
  const results:EvaluationAssessment["results"]=[],seen=new Set<string>();
  for(const value of raw.results){
    const row=object(value),answer=result.answers.find(candidate=>candidate.answerId===row.answerId),fixture=KATIE_EVALUATION_FIXTURES.find(f=>f.id===answer?.fixtureId);
    if(!answer||!fixture||seen.has(answer.answerId)||row.answerSha256!==answer.answerSha256||answer.answerSha256!==evaluationTextHash(answer.text)||
      !Array.isArray(row.checks)||row.checks.length!==fixture.checks.length)throw new Error("Assessment answer/hash/rubric mismatch");
    seen.add(answer.answerId);const checks:EvaluationAssessment["results"][number]["checks"]=[],checkIds=new Set<string>();
    for(const item of row.checks){const check=object(item);
      if(typeof check.id!=="string"||!fixture.checks.some(expected=>expected.id===check.id)||checkIds.has(check.id)||
        ![true,false,null].includes(check.passed as boolean|null)||typeof check.evidenceQuote!=="string"||check.evidenceQuote.length>2000||
        check.evidenceQuote!==""&&!answer.text.includes(check.evidenceQuote)||check.passed===true&&!check.evidenceQuote.trim()||
        typeof check.explanation!=="string"||!check.explanation.trim()||check.explanation.length>2000)throw new Error("Assessment check has unsupported or ungrounded evidence");
      checkIds.add(check.id);checks.push({id:check.id,passed:check.passed as boolean|null,evidenceQuote:check.evidenceQuote,explanation:check.explanation});
    }
    results.push({answerId:answer.answerId,answerSha256:answer.answerSha256,checks});
  }
  return {version:"katie-evaluation-assessment-v1",sourceRequestId:packet.sourceRequestId,packetSha256,
    assessor:{id:assessor.id,kind:assessor.kind as "human"|"independent_model",method:"provider_blind_checklist",blinded:true,
      ...(typeof assessor.provider==="string"?{provider:assessor.provider}:{}),...(typeof assessor.modelId==="string"?{modelId:assessor.modelId}:{})},results};
}

/** The evaluator's check judgments are owner-attested source evidence, not a
 * claim that an AI reviewer independently proved truth. Missing judgments never
 * enter the denominator. They prevent publication of that dimension instead. */
export function evaluationRatings(result:EvaluationResult,assessment:EvaluationAssessment,provider:string,modelId:string,assessedAt:string):{
  ratings:Partial<Record<CapabilityDimension,CapabilityRating>>;sources:Record<string,CapabilityRatingSource>
} {
  const validated=validateEvaluationAssessment(assessment,result),ratings:Partial<Record<CapabilityDimension,CapabilityRating>>={},sources:Record<string,CapabilityRatingSource>={};
  const selected=result.answers.filter(answer=>answer.provider===provider&&answer.resolvedModelId===modelId),byDimension=new Map<CapabilityDimension,Array<boolean|null>>();
  if(!Number.isFinite(Date.parse(assessedAt))||selected.some(answer=>!Number.isFinite(Date.parse(answer.observedAt))||Date.parse(answer.observedAt)>Date.parse(assessedAt)))return {ratings,sources};
  const measurementTimes=new Map<CapabilityDimension,string[]>();
  for(const answer of selected){const fixture=KATIE_EVALUATION_FIXTURES.find(f=>f.id===answer.fixtureId)!,review=validated.results.find(row=>row.answerId===answer.answerId)!;
    for(const check of fixture.checks){const values=byDimension.get(check.dimension)??[];values.push(review.checks.find(value=>value.id===check.id)!.passed);byDimension.set(check.dimension,values);
      measurementTimes.set(check.dimension,[...(measurementTimes.get(check.dimension)??[]),answer.observedAt]);}}
  if(new Set(selected.map(answer=>answer.fixtureId)).size>=3)byDimension.set("reliability",selected.map(answer=>{
    const checks=validated.results.find(row=>row.answerId===answer.answerId)!.checks;return checks.some(check=>check.passed===null)?null:checks.every(check=>check.passed===true);
  }));
  if(byDimension.has("reliability"))measurementTimes.set("reliability",selected.map(answer=>answer.observedAt));
  const assessmentHash=evaluationDigest(validated);
  for(const [dimension,values] of byDimension){
    if(!values.length||values.some(value=>value===null))continue;
    const measured=(measurementTimes.get(dimension)??[]).sort((a,b)=>Date.parse(a)-Date.parse(b)),observedAt=measured.at(-1)!;
    const value=Math.round(1+9*values.filter(Boolean).length/values.length),id=`katie-eval:${assessmentHash.slice(0,16)}:${dimension}`;
    ratings[dimension]={value,confidence:"low",evidence_ids:[assessmentHash,result.packet.packetSha256],source_id:id,
      configuration:`Katie persona ${result.packet.personaSha256}; ${[...new Set(selected.map(answer=>canonicalJson(answer.runtimeConfiguration)))].join("; ")}`,
      observed_at:observedAt,benchmark_model_version:modelId};
    sources[id]={dimension,metric:dimension==="reliability"?"Fully passing controlled fixtures / assessed fixtures":"Passed predefined Katie rubric checks / applicable checks",
      url:"",method:"round(1 + 9 * passed / applicable); any unassessed check leaves the dimension unknown",confidence:"low",
      scope:`${selected.length} controlled responses for the same owner/Katie actor. Measured ${measured[0]} through ${observedAt}; assessed ${assessedAt}. ${KATIE_EVALUATION_FIXTURES.filter(f=>selected.some(answer=>answer.fixtureId===f.id)).map(f=>f.id).join(", ")}. Assessor ${validated.assessor.id}; provider-blind method owner-attested, not independently authenticated. Subjective checks and small sample; not global superiority.`,
      configuration_caveat:"Identical captured persona and fixture input across competitors; exact settled response receipts. No speed/cost grade from an arbitrary calibration."};
  }
  return {ratings,sources};
}

export function assessmentRequestId(owner:string,assessment:EvaluationAssessment):string {
  const value=evaluationDigest({owner,assessment});return `${value.slice(0,8)}-${value.slice(8,12)}-5${value.slice(13,16)}-a${value.slice(17,20)}-${value.slice(20,32)}`;
}
export const isEvaluationHash=(value:unknown):value is string=>typeof value==="string"&&hashPattern.test(value);
