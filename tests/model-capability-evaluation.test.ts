import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import maintenance from "../config/model-capability-outcomes.json";
import * as ledgerModule from "../lib/standalone-accounting/ledger";
import * as pricingModule from "../lib/standalone-accounting/pricing-intake";
import * as workflowModule from "../lib/standalone-accounting/workflow";
import { PRICING_SNAPSHOT,type PricingSnapshot } from "../lib/standalone-accounting/pricing";
import { freezePreparedRequest,estimatePreparedRequest } from "../lib/standalone-accounting/estimate";
import { getAccountingScope,nextStandaloneAttempt,runWithStandaloneAccounting } from "../lib/standalone-accounting/context";
import { captureControlPlanePreparation,assertQuotedEvaluationAdmission } from "../lib/router/control-plane-economics";
import type { LedgerAttempt,LedgerConfiguration } from "../lib/standalone-accounting/types";
import type { ChatGenerateParams,LlmProvider } from "../lib/providers/types";
import { OpenAiProvider } from "../lib/providers/openai-provider";
import { GoogleProvider } from "../lib/providers/google-provider";
import { conversationCacheKey } from "../lib/providers/openai-cache";
import { EVALUATION_PLAN_KEY,EVALUATION_RESULTS_KEY,KATIE_EVALUATION_FIXTURES,evaluationDigest,evaluationTextHash,
  prepareEvaluationPlan,runControlledEvaluation,validateEvaluationChoices,validateEvaluationAssessment,evaluationRatings,
  summarizeEvaluationAttempts,assessmentRequestId,deriveEvaluationRecovery,type EvaluationPlan,type EvaluationResult } from "../lib/models/capability-evaluation";
import { verifyEvaluationEvidence,storeEvaluationEvidence,readEvaluationEvidence,type EvaluationEvidenceBatch } from "../lib/models/capability-evaluation-evidence";

const owner=maintenance.maintenance.scopes[0];
const identity={userId:owner.owner_id,actorId:owner.actor_id,chatId:"synthetic-chat",requestId:"11111111-2222-4333-8444-555555555555"};
const measuredAt="2026-12-03T12:00:00.000Z",assessedAt="2026-12-04T12:00:00.000Z";
const persona={name:"Katie",persona:"Synthetic test persona: keep conversational context and be precise."};
const choices=()=>validateEvaluationChoices({requestId:identity.requestId,models:[{provider:"openai",modelId:"gpt-4o-mini"},{provider:"anthropic",modelId:"claude-sonnet-5-5"}],fixtureIds:["casual-humor"],spendingLimitMicrousd:"2000000"});

function harness(t:TestContext,options:{incomplete?:boolean;exactIdentity?:boolean;cost?:(index:number,quoted:string)=>string}={}){
  const configuration:LedgerConfiguration={owner_id:identity.userId,timezone:"America/Chicago",per_call_limit_microusd:"2000000",request_limit_microusd:"2000000",budget_revision:3};
  let pricing:PricingSnapshot=PRICING_SNAPSHOT,sends=0;
  const attempts:LedgerAttempt[]=[],checkpoints:Record<string,unknown>={};
  const ledger={readConfiguration:async()=>configuration,lookupAttempt:async(_owner:string,_request:string,key:string)=>attempts.find(row=>row.attempt_key===key)??null} as unknown as ReturnType<typeof ledgerModule.createStandaloneLedger>;
  t.mock.method(ledgerModule,"createStandaloneLedger",()=>ledger);
  t.mock.method(pricingModule,"loadStandalonePricing",async()=>pricing);
  t.mock.method(workflowModule,"cachedWorkflowValue",async<T>(key:string,load:()=>Promise<T>):Promise<T>=>{
    if(Object.prototype.hasOwnProperty.call(checkpoints,key))return checkpoints[key] as T;
    const value=await load();checkpoints[key]=value;return value;
  });
  const providers=(["openai","anthropic"] as const).map(name=>({name,generate:async(params:ChatGenerateParams)=>{
    const endpoint=name==="openai"?"/v1/chat/completions":"/v1/messages";
    const prepared=freezePreparedRequest(name,params.modelId!,endpoint,{model:params.modelId,messages:[{role:"user",content:params.user}],system:params.persona,max_tokens:128});
    captureControlPlanePreparation(prepared); // Quotes terminate here: no attempt or provider call.
    const quote=estimatePreparedRequest(prepared,pricing);
    assertQuotedEvaluationAdmission({requestHash:prepared.hash,pricingVersion:pricing.version,reservedMicrousd:quote.reservationMicrousd!,budgetRevision:configuration.budget_revision});
    const admitted=nextStandaloneAttempt()!;sends++;
    const text=`Synthetic answer ${sends}: keep the same context.`,resolved=options.exactIdentity?params.modelId!:`${params.modelId}-exact-fixture-version`;
    const receiptId=`synthetic-receipt-${sends}`;
    const body=name==="openai"?{id:receiptId,model:resolved,choices:[{message:{content:text},finish_reason:options.incomplete?"length":"stop"}]}:
      {id:receiptId,model:resolved,content:[{type:"text",text}],stop_reason:options.incomplete?"max_tokens":"end_turn"};
    attempts.push({id:`synthetic-attempt-${sends}`,owner_id:identity.userId,actor_id:identity.actorId,chat_id:identity.chatId,request_id:identity.requestId,
      attempt_key:admitted.attemptKey,provider:name,model:params.modelId!,resolved_model:resolved,state:"settled",prepared_hash:prepared.hash,prepared_payload:prepared,
      pricing_version:pricing.version,budget_revision:configuration.budget_revision,reserved_microusd:quote.reservationMicrousd!,actual_microusd:options.cost?.(sends-1,quote.reservationMicrousd!)??"31",
      provider_receipt_id:receiptId,response_checkpoint:{status:200,statusText:"OK",headers:[],body:JSON.stringify(body)},usage:{inputTokens:21,outputTokens:9},
      dispatched_at:"2026-12-03T11:59:59.000Z",settled_at:measuredAt} as unknown as LedgerAttempt);
    return {text,model:resolved};
  }} as LlmProvider));
  return {configuration,attempts,checkpoints,providers,get sends(){return sends;},changePricing(){pricing={...pricing,version:"changed-price"};}};
}
async function completed(t:TestContext,fixtureIds=["casual-humor"]){
  const h=harness(t),selected={...choices(),fixtureIds};
  const plan=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan(selected,persona,h.providers,"synthetic-blinding-secret"));
  const result=await runWithStandaloneAccounting(identity,()=>runControlledEvaluation(plan,h.providers));
  return {h,plan,result};
}
function assessmentFor(result:EvaluationResult){
  return validateEvaluationAssessment({sourceRequestId:result.packet.sourceRequestId,packetSha256:result.packet.packetSha256,
    assessor:{id:"synthetic-independent-reviewer",kind:"human",method:"provider_blind_checklist",blinded:true},
    results:result.answers.map(answer=>({answerId:answer.answerId,answerSha256:answer.answerSha256,checks:KATIE_EVALUATION_FIXTURES.find(row=>row.id===answer.fixtureId)!.checks.map(check=>
      ({id:check.id,passed:true,evidenceQuote:"Synthetic answer",explanation:"Synthetic unit-test rubric judgment, not a real evaluation result."}))}))},result);
}
function evidenceFor(plan:EvaluationPlan,result:EvaluationResult){
  const assessment=assessmentFor(result),assessmentId=assessmentRequestId(identity.userId,assessment);
  const source={owner_id:identity.userId,actor_id:identity.actorId,chat_id:identity.chatId,request_id:identity.requestId,status:"completed",checkpoints:{[EVALUATION_PLAN_KEY]:plan,[EVALUATION_RESULTS_KEY]:result}};
  const record={owner_id:identity.userId,actor_id:identity.actorId,chat_id:identity.chatId,request_id:assessmentId,
    assessment:{ownerId:identity.userId,actorId:identity.actorId,chatId:identity.chatId,sourceRequestId:identity.requestId,
      assessment,assessmentSha256:evaluationDigest(assessment),recordedAt:assessedAt}};
  return {assessment,assessmentId,source,record};
}

test("preview freezes identical Katie inputs, conservative native quotes, provenance and zero paid calls",async t=>{
  const h=harness(t);
  const first=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan(choices(),persona,h.providers,"synthetic-blinding-secret"));
  const repeated=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan(choices(),persona,h.providers,"synthetic-blinding-secret"));
  assert.equal(h.sends,0);assert.equal(h.attempts.length,0);assert.equal(first.planHash,repeated.planHash);
  assert.deepEqual(first.blockers,[]);assert.equal(first.calls.length,2);assert.equal(first.calls[0].commonInputSha256,first.calls[1].commonInputSha256);
  assert.equal(first.personaSha256,evaluationTextHash(persona.persona));assert.equal(first.pricingVersion,PRICING_SNAPSHOT.version);
  const changed=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan(choices(),{...persona,persona:"Changed instructions"},h.providers,"synthetic-blinding-secret"));
  assert.notEqual(changed.planHash,first.planHash);
  const blocked=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan({...choices(),spendingLimitMicrousd:"1"},persona,h.providers,"synthetic-blinding-secret"));
  assert.ok(blocked.blockers.length);assert.equal(h.sends,0);
});

test("all seven fixtures quote through real adapters with exact dated models and bounded cache metadata",async t=>{
  harness(t);
  // Synthetic tariff fixture: this test exercises the real serialized provider
  // boundary, not discovery, a network pricing lookup or a paid model call.
  const base=PRICING_SNAPSHOT.models.find(row=>row.provider==="openai"&&row.model==="gpt-5-mini")!;
  const pricing={...PRICING_SNAPSHOT,models:[...PRICING_SNAPSHOT.models,{...base,model:"gpt-5-mini-2025-08-07"}]};
  t.mock.method(pricingModule,"loadStandalonePricing",async()=>pricing);
  const network=t.mock.method(globalThis,"fetch",async()=>{throw new Error("Quotation must not transmit or access the ledger");});
  const selected=validateEvaluationChoices({requestId:identity.requestId,
    models:[{provider:"openai",modelId:"gpt-5-mini-2025-08-07"},{provider:"google",modelId:"gemini-2.5-flash"}],
    fixtureIds:KATIE_EVALUATION_FIXTURES.map(fixture=>fixture.id),spendingLimitMicrousd:"2000000"});
  const plan=await runWithStandaloneAccounting(identity,async()=>{
    const result=await prepareEvaluationPlan(selected,persona,[new OpenAiProvider("fixture-not-a-real-key"),new GoogleProvider("fixture-not-a-real-key")],"synthetic-blinding-secret");
    const scope=getAccountingScope();assert.equal(scope?.kind,"standalone");
    assert.equal(scope?.kind==="standalone"?scope.counter.size:-1,0,"preview consumes no financial attempt ordinal");
    return result;
  });
  assert.deepEqual(plan.blockers,[]);assert.equal(plan.calls.length,14);
  assert.equal(network.mock.callCount(),0);
  assert.ok(BigInt(plan.reservedMicrousd)>0n&&BigInt(plan.reservedMicrousd)<=2_000_000n);
  for(const call of plan.calls){
    assert.equal(call.params.promptCacheKey,conversationCacheKey(identity.actorId,identity.chatId));
    assert.equal(call.params.promptCacheKey?.length,64);
    assert.ok(!call.params.promptCacheKey?.includes(identity.requestId),"raw request identity cannot exceed the provider's key limit");
    assert.match(call.requestHash,/^[a-f0-9]{64}$/);assert.ok(BigInt(call.reservedMicrousd)>0n);
  }
  for(const fixture of selected.fixtureIds){
    const calls=plan.calls.filter(call=>call.fixtureId===fixture);
    assert.equal(calls[0].commonInputSha256,calls[1].commonInputSha256,"both competitors receive identical Katie inputs");
  }
});

test("frozen paid workflow replays without another call and provides provider-blind answer hashes",async t=>{
  const {h,plan,result}=await completed(t);
  const replay=await runWithStandaloneAccounting(identity,()=>runControlledEvaluation(plan,h.providers));
  assert.deepEqual(replay,result);assert.equal(h.sends,2);assert.equal(result.actualMicrousd,"62");
  assert.doesNotMatch(JSON.stringify(result.packet),/gpt-4o-mini|claude-sonnet|openai|anthropic|actualMicrousd|providerElapsed/);
  assert.equal(result.packet.persona,persona.persona,"the blinded assessor receives the actual shared Katie instructions");
  assert.equal(result.answers[0].resolvedModelId,"gpt-4o-mini-exact-fixture-version");
  await assert.rejects(runWithStandaloneAccounting({...identity,actorId:"other-actor"},()=>runControlledEvaluation(plan,h.providers)),/identity mismatch/);
  const tampered={...plan,spendingLimitMicrousd:"3000000"};
  await assert.rejects(runWithStandaloneAccounting(identity,()=>runControlledEvaluation(tampered,h.providers)),/hash mismatch/);assert.equal(h.sends,2);
});

test("changed authorization or price blocks before inference",async t=>{
  const h=harness(t),plan=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan(choices(),persona,h.providers,"synthetic-blinding-secret"));
  h.configuration.budget_revision++;
  await assert.rejects(runWithStandaloneAccounting(identity,()=>runControlledEvaluation(plan,h.providers)),/authorization/);assert.equal(h.sends,0);
  h.configuration.budget_revision--;h.changePricing();
  await assert.rejects(runWithStandaloneAccounting(identity,()=>runControlledEvaluation(plan,h.providers)),/Pricing changed/);assert.equal(h.sends,0);
});

test("an early cost overrun blocks remaining quotes even while actual spend is below total cap",async t=>{
  const h=harness(t,{cost:(_index,quote)=>(BigInt(quote)+1n).toString()});
  const initial=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan(choices(),persona,h.providers,"synthetic-blinding-secret"));
  const {planHash:unused,...body}=initial;void unused;body.spendingLimitMicrousd=body.reservedMicrousd;
  const plan={...body,planHash:evaluationDigest(body)};
  await assert.rejects(runWithStandaloneAccounting(identity,()=>runControlledEvaluation(plan,h.providers)),/Remaining quoted calls/);
  assert.equal(h.sends,1);assert.ok(BigInt(h.attempts[0].actual_microusd!)<BigInt(plan.spendingLimitMicrousd));
  assert.equal(summarizeEvaluationAttempts(h.attempts).actualMicrousd,h.attempts[0].actual_microusd);
});

test("failed final-response verification preserves settled charges and no-send admission is not uncertain spending",async t=>{
  const h=harness(t,{incomplete:true}),plan=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan(choices(),persona,h.providers,"synthetic-blinding-secret"));
  await assert.rejects(runWithStandaloneAccounting(identity,()=>runControlledEvaluation(plan,h.providers)),/complete exact-model settled receipt/);
  assert.equal(h.sends,1);assert.equal(Object.keys(h.checkpoints).filter(key=>key.startsWith("capability-evaluation-answer:")).length,0);
  const summary=summarizeEvaluationAttempts([...h.attempts,{...h.attempts[0],attempt_key:"blocked",state:"reserved",actual_microusd:null,dispatched_at:null},
    {...h.attempts[0],attempt_key:"unknown",state:"uncertain",actual_microusd:null}]);
  assert.equal(summary.actualMicrousd,"31");assert.equal(summary.unknownCostAttempts,1);
  assert.equal(summary.usage[1].disposition,"blocked_no_send");assert.equal(summary.usage[1].actualMicrousd,null);
});

test("assessment requires every bound check and actual evidence quotes; unknown traits stay unknown",async t=>{
  const {result}=await completed(t),assessment=assessmentFor(result),first=result.answers[0];
  const valid=evaluationRatings(result,assessment,first.provider,first.resolvedModelId,assessedAt);
  assert.equal(valid.ratings.conversational_intelligence?.value,10);assert.equal(valid.ratings.conversational_intelligence?.observed_at,measuredAt);
  assert.equal(valid.ratings.reliability,undefined);assert.equal(valid.ratings.response_speed,undefined);assert.equal(valid.ratings.cost_efficiency,undefined);
  assert.match(Object.values(valid.sources)[0].scope,/assessed 2026-12-04/);
  const unassessed=structuredClone(assessment);unassessed.results[0].checks[0].passed=null;
  assert.equal(evaluationRatings(result,unassessed,first.provider,first.resolvedModelId,assessedAt).ratings.conversational_intelligence,undefined);
  const badQuote=structuredClone(assessment);badQuote.results[0].checks[0].evidenceQuote="This answer never said this";
  assert.throws(()=>validateEvaluationAssessment(badQuote,result),/ungrounded evidence/);
  assert.throws(()=>validateEvaluationAssessment({...assessment,packetSha256:"0".repeat(64)},result),/packet mismatch/);
  assert.throws(()=>validateEvaluationAssessment({...assessment,assessor:{...assessment.assessor,kind:"independent_model",provider:{name:"fake"},modelId:"fake"}},result),/identity/);
});

test("maintained evaluation ratings require exact ledger bodies, models, timestamps and authenticated owner scope",async t=>{
  const {h,plan,result}=await completed(t),{source,record,assessmentId}=evidenceFor(plan,result);
  const verified=verifyEvaluationEvidence(record,source,h.attempts,assessedAt);assert.equal(verified.length,2);
  assert.equal(verified[0].observedAt,measuredAt);assert.equal(verified[0].assessedAt,assessedAt);
  const batch:EvaluationEvidenceBatch={checkedAt:assessedAt,observations:verified,failedScopes:[],inspectedAssessments:[`${identity.userId}:${identity.actorId}:${assessmentId}`],rejected:0};
  const first=verified[0],metadata=storeEvaluationEvidence(first.provider,first.modelId,{},batch);
  assert.equal(readEvaluationEvidence(first.provider,first.modelId,metadata,assessedAt),undefined);
  const projected=runWithStandaloneAccounting({...identity,requestId:"later-request"},()=>readEvaluationEvidence(first.provider,first.modelId,metadata,assessedAt));
  assert.equal(projected?.ratings.conversational_intelligence?.value,10);assert.equal(projected?.ratings.conversational_intelligence?.confidence,"low");
  assert.equal(runWithStandaloneAccounting({...identity,userId:"other-owner",requestId:"later-request"},()=>readEvaluationEvidence(first.provider,first.modelId,metadata,assessedAt)),undefined);
  for(const patch of [{resolved_model:"different-version"},{actual_microusd:"999"},{settled_at:assessedAt},{prepared_hash:"0".repeat(64)}]){
    const changed=structuredClone(h.attempts);Object.assign(changed[0],patch);assert.deepEqual(verifyEvaluationEvidence(record,source,changed,assessedAt),[]);
  }
  assert.deepEqual(verifyEvaluationEvidence({...record,actor_id:"other-actor"},source,h.attempts,assessedAt),[]);
  assert.deepEqual(verifyEvaluationEvidence({...record,assessment:{...record.assessment,recordedAt:"2027-01-05T12:00:00.000Z"}},source,h.attempts,"2027-01-05T12:00:00.000Z"),[],"new assessment cannot freshen an expired original measurement");
});

test("bounded assessment discovery retains prior valid grades without refreshing their verification date",async t=>{
  const {h,plan,result}=await completed(t),{source,record,assessmentId}=evidenceFor(plan,result);
  const verified=verifyEvaluationEvidence(record,source,h.attempts,assessedAt),first=verified[0];
  const old=storeEvaluationEvidence(first.provider,first.modelId,{}, {checkedAt:assessedAt,observations:verified,failedScopes:[],inspectedAssessments:[],rejected:0});
  const later="2026-12-04T12:05:00.000Z",batch:EvaluationEvidenceBatch={checkedAt:later,observations:[],failedScopes:[],inspectedAssessments:[],rejected:0};
  const retained=storeEvaluationEvidence(first.provider,first.modelId,old,batch);
  const raw=retained.capability_evaluation_evidence as {observations:Array<{verifiedAt:string}>};assert.equal(raw.observations[0].verifiedAt,assessedAt);
  assert.ok(runWithStandaloneAccounting({...identity,requestId:"later-request"},()=>readEvaluationEvidence(first.provider,first.modelId,retained,later)));
  const removed=storeEvaluationEvidence(first.provider,first.modelId,old,{...batch,inspectedAssessments:[`${identity.userId}:${identity.actorId}:${assessmentId}`],rejected:1});
  assert.equal(runWithStandaloneAccounting({...identity,requestId:"later-request"},()=>readEvaluationEvidence(first.provider,first.modelId,removed,later)),undefined);
  assert.equal(getAccountingScope(),undefined,"background maintenance does not install conversation accounting");
});

test("missing-fixture recovery derives a single immutable residual quote from exact settled original evidence",async t=>{
  const h=harness(t,{exactIdentity:true}), selected={...choices(),fixtureIds:KATIE_EVALUATION_FIXTURES.filter(f=>f.id!=="casual-humor").map(f=>f.id)};
  const frozen={...persona,cacheablePersona:"Synthetic frozen cacheable instructions"};
  const plan=await runWithStandaloneAccounting(identity,()=>prepareEvaluationPlan(selected,frozen,h.providers,"synthetic-blinding-secret"));
  const result=await runWithStandaloneAccounting(identity,()=>runControlledEvaluation(plan,h.providers));
  const source={owner_id:identity.userId,actor_id:identity.actorId,chat_id:identity.chatId,request_id:identity.requestId,status:"completed",
    checkpoints:{[EVALUATION_PLAN_KEY]:plan,[EVALUATION_RESULTS_KEY]:result}};
  assert.equal(h.sends,12);
  const residual=deriveEvaluationRecovery(source,h.attempts,12);
  assert.deepEqual(residual.context,frozen);
  assert.deepEqual(residual.choices.models,selected.models);
  assert.deepEqual(residual.choices.fixtureIds,["casual-humor"]);
  assert.equal(residual.choices.spendingLimitMicrousd,"1999628");
  assert.equal(residual.recovery.settledMicrousd,"372");
  assert.equal(residual.recovery.sourcePlanHash,plan.planHash);
  assert.deepEqual(deriveEvaluationRecovery(source,h.attempts,12),residual);
  const nextIdentity={...identity,requestId:residual.choices.requestId!};
  const quoted=await runWithStandaloneAccounting(nextIdentity,()=>prepareEvaluationPlan(residual.choices,residual.context,h.providers,"synthetic-blinding-secret",residual.recovery));
  assert.equal(quoted.calls.length,2);assert.deepEqual(quoted.blockers,[]);
  assert.equal(quoted.spendingLimitMicrousd,"1999628");
  assert.deepEqual(quoted.recovery,residual.recovery);
  assert.equal(quoted.personaSha256,plan.personaSha256);
  assert.equal(h.sends,12,"recovery and quotation must send no paid calls");
  assert.throws(()=>deriveEvaluationRecovery(source,h.attempts,13),/incomplete or changed/);
  assert.throws(()=>deriveEvaluationRecovery(source,h.attempts.slice(1),12),/incomplete or changed/);
  const changed=structuredClone(h.attempts);changed[0].actual_microusd="32";
  assert.throws(()=>deriveEvaluationRecovery(source,changed,12),/incomplete or changed/);
  const wrong=structuredClone(source);wrong.chat_id="another-chat";
  assert.throws(()=>deriveEvaluationRecovery(wrong,h.attempts,12),/incomplete or changed/);
  const altered=structuredClone(source);altered.checkpoints[EVALUATION_PLAN_KEY].calls[0].params.persona="changed";
  assert.throws(()=>deriveEvaluationRecovery(altered,h.attempts,12),/incomplete or changed/);
});
