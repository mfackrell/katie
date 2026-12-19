import test,{mock} from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as admin from "../lib/data/supabase/admin";
import { createCapabilityLearningMaintainer,verifyMaintainedResponse,verifyMaintainedFailure,type CapabilityLearningConfig } from "../lib/models/capability-learning";
import { classifyCurrentTurnFeedback } from "../lib/router/current-turn-feedback";
import { summarizeProviderOutcome } from "../lib/providers/response-diagnostics";
import { capabilityOutcomeReceiptText,capabilityOutcomeReceiptIdentity } from "../lib/models/capability-outcomes";
import { freezePreparedRequest } from "../lib/standalone-accounting/estimate";
import { runWithStandaloneAccounting,runWithOrchestratorAccounting } from "../lib/standalone-accounting/context";
import { resolveRoutingEvidence } from "../lib/router/observed-evidence";
import { buildCandidateMetadata } from "../lib/router/model-intent";
import { compactRoutingCandidateProfiles } from "../lib/router/capability-matrix";
import type { RegistryRoutingModel } from "../lib/models/registry";
import { parseGrade, pickGrader, toAssessment } from "../lib/models/conversation-grading";

const now=new Date().toISOString();
const when=(ago:number)=>new Date(Date.parse(now)-ago).toISOString();
const scope={owner_id:"fixture-owner",actor_id:"fixture-actor"};
const accounting={userId:scope.owner_id,actorId:scope.actor_id,chatId:"new-conversation",requestId:"new-request"};
const config:CapabilityLearningConfig={version:"synthetic-learning",scopes:[scope],lookback_days:30,recent_attempt_pages:1,max_responses:4};
const sha=(text:string)=>createHash("sha256").update(text).digest("hex");
function fixture(){
  const answer="Synthetic answer with a claimed balance of 12.";
  const model="fixture-model-2026-12-01",requested="fixture-model";
  const prepared=freezePreparedRequest("openai",requested,"/v1/chat/completions",{model:requested,messages:[{role:"user",content:"Verify a balance"}],max_tokens:128});
  const checkpoint={status:200,body:JSON.stringify({id:"receipt-1",model,choices:[{message:{content:answer},finish_reason:"stop"}]})};
  const identity={...scope,chat_id:"original-conversation",request_id:"answered-request"};
  const records={
    workflow:{...identity,status:"completed",request_body:{message:"Verify the total, using the supplied numbers."},checkpoints:{"routing-delivery-audit:v1":{provider:"openai",model,classifiedIntent:"financial-analysis",status:"pass"}}},
    attempt:{...identity,id:"attempt-1",attempt_key:"chat:0",state:"settled",provider:"openai",model:requested,resolved_model:model,
      prepared_hash:prepared.hash,prepared_payload:prepared,provider_receipt_id:"receipt-1",response_checkpoint:checkpoint,
      usage:{inputTokens:44,outputTokens:12},actual_microusd:"123",dispatched_at:when(130000),settled_at:when(121000)},
    request:{request_id:identity.request_id,actor_id:scope.actor_id,chat_id:identity.chat_id,status:"completed",assistant_model:model,
      assistant_content:answer,assistant_message_id:"assistant-1",created_at:when(140000),completed_at:when(120000),review_audit:{} as Record<string,unknown>},
    assistant:{id:"assistant-1",actor_id:scope.actor_id,chat_id:identity.chat_id,role:"assistant",model,content:JSON.stringify({text:answer}),created_at:when(120500)},
    nextMessage:{id:"correction-1",actor_id:scope.actor_id,chat_id:identity.chat_id,role:"user",content:"Your calculation is wrong. The supplied total is 14, not 12.",created_at:when(90000)},
    reaction:{message_id:"assistant-1",actor_id:scope.actor_id,chat_id:identity.chat_id,reaction:"dislike",updated_at:when(80000)},
  };
  return {records,model,answer,requested};
}

test("maintenance binds explicit criticism to the exact final response and keeps speed/cost factual",async()=>{
  const {records,model,requested}=fixture(),maintainer=createCapabilityLearningMaintainer(config);
  const batch=await maintainer.refresh(now,async()=>({records:[records],inspected:1}));
  assert.equal(batch.observations.length,1);assert.equal(batch.rejected_responses,0);
  const observation=batch.observations[0];
  assert.equal(observation.requested_model_id,requested);assert.equal(observation.resolved_model_id,model);
  assert.equal(observation.feedback.length,2);assert.ok(observation.feedback.every(row=>row.outcome==="negative"));
  assert.equal(observation.feedback[1].dimension,"factual_accuracy");
  assert.match(observation.feedback[1].source_sha256,/^[0-9a-f]{64}$/);
  assert.deepEqual(observation.measurements,{input_tokens:44,output_tokens:12,cost_micro_usd:"123",provider_elapsed_ms:9000,server_to_saved_answer_ms:20000});
  const metadata=maintainer.store("openai",model,{},batch);
  const safe=runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,metadata,now));
  assert.equal(safe?.feedback[0].source_id,"assistant-1");
  assert.doesNotMatch(JSON.stringify(safe),/fixture-owner|fixture-actor|original-conversation|quality_score/);
  assert.deepEqual(safe?.ratings,{});
  assert.equal(runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",requested,metadata,now)),undefined,"snapshot evidence cannot be borrowed by moving alias");
  assert.equal(maintainer.read("openai",model,metadata,now),undefined,"public endpoint cannot read private evidence");
  assert.equal(runWithOrchestratorAccounting(()=>maintainer.read("openai",model,metadata,now)),undefined);
  for(const patch of [{userId:"wrong-owner"},{actorId:"wrong-actor"},{requestId:"answered-request"}])
    assert.equal(runWithStandaloneAccounting({...accounting,...patch},()=>maintainer.read("openai",model,metadata,now)),undefined);
  await assert.rejects(runWithStandaloneAccounting(accounting,()=>maintainer.refresh(now)),/outside conversational/);
});

test("real persisted message shape binds content.model without a nonexistent SQL model column",()=>{
  const {records,answer,model}=fixture();
  const {model:unused,...saved}=records.assistant;void unused;
  const persisted={...records,assistant:{...saved,content:JSON.stringify({text:answer,model,assets:[]})}};
  assert.equal(verifyMaintainedResponse(persisted,scope,now)?.resolved_model_id,model);
  assert.equal(verifyMaintainedResponse({...persisted,assistant:{...persisted.assistant,content:JSON.stringify({text:answer,model:"other-version"})}},scope,now),undefined);
});

test("explicit negated praise is dissatisfaction; third-party descriptions are not model feedback",()=>{
  for(const text of ["That is not helpful.","Your answer is not correct.","Your answer isn't correct.","That was not very helpful."])
    assert.equal(classifyCurrentTurnFeedback(text).polarity,"negative",text);
  for(const text of ["That was much better.","Your answer is correct.","That was helpful."])
    assert.equal(classifyCurrentTurnFeedback(text).polarity,"positive",text);
  assert.equal(classifyCurrentTurnFeedback("Your answer was not wrong.").polarity,"ambiguous");
  assert.equal(classifyCurrentTurnFeedback("That was better but you repeated the same mistake.").polarity,"ambiguous");
  assert.equal(classifyCurrentTurnFeedback("You said my colleague was terrible.").polarity,"none");
  assert.equal(classifyCurrentTurnFeedback("My boss is not helpful.").polarity,"none");
});

test("actual explicit Katie complaints stay categorical and do not classify personal-story quotations",()=>{
  const samples=["you are so NOT helpful katie","why the hell do you keep asking me about captions?????? we are supposed to be having a damn conversation.","stop being stupid katie"];
  for(const text of samples)assert.equal(classifyCurrentTurnFeedback(text).polarity,"negative",text);
  assert.equal(classifyCurrentTurnFeedback(samples[1]).dimension,"continuity");
  for(const text of ["My colleague said 'stop being stupid katie' to someone at work.","stop being stupid boss", "Why do you keep asking me about captions? I would like to understand the question."])
    assert.equal(classifyCurrentTurnFeedback(text).polarity,"none",text);
});

test("bounded discovery retains earlier verified criticism without freshening its source date",async()=>{
  const {records,model}=fixture(),maintainer=createCapabilityLearningMaintainer(config);
  const first=await maintainer.refresh(now,async()=>({records:[records],inspected:1}));
  const old=maintainer.store("openai",model,{},first);
  const later=when(-300000),empty=await maintainer.refresh(later,async()=>({records:[],inspected:200}));
  const retained=maintainer.store("openai",model,old,empty);
  const projected=runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,retained,later))!;
  assert.equal(projected.sample_count,1);assert.equal(projected.feedback[0].verified_at,now);
  assert.equal(projected.checked_at,later);
  const rejected=await maintainer.refresh(later,async()=>({records:[],inspected:1,attempt_ids:["attempt-1"]}));
  assert.equal(runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,maintainer.store("openai",model,old,rejected),later)),undefined,
    "a source which was actually inspected and is now invalid must be removed");
});

test("reviewed historical discovery seeds do not invalidate existing scoped evidence",async()=>{
  const {records,model}=fixture(),old=createCapabilityLearningMaintainer(config);
  const batch=await old.refresh(now,async()=>({records:[records],inspected:1})),metadata=old.store("openai",model,{},batch);
  const seeded=createCapabilityLearningMaintainer({...config,scopes:[{...scope,reviewed_seed_attempt_ids:["11111111-2222-4333-8444-555555555555"]}]});
  assert.ok(runWithStandaloneAccounting(accounting,()=>seeded.read("openai",model,metadata,now)));
  assert.throws(()=>createCapabilityLearningMaintainer({...config,scopes:[{...scope,reviewed_seed_attempt_ids:["not-an-attempt-id"]}]}),/Invalid reviewed/);
});

test("one failed owner scope cannot refresh another scope's retained verification date",async()=>{
  const second={owner_id:"second-owner",actor_id:"second-actor"};
  const maintainer=createCapabilityLearningMaintainer({...config,scopes:[scope,second]});
  const {records,model}=fixture();
  const initial=await maintainer.refresh(now,async current=>({records:current.owner_id===scope.owner_id ? [records] : [],inspected:1}));
  const old=maintainer.store("openai",model,{},initial),later=when(-60000);
  const other=structuredClone(records);Object.assign(other.workflow,second);Object.assign(other.attempt,second);
  other.request.actor_id=second.actor_id;other.assistant.actor_id=second.actor_id;other.nextMessage.actor_id=second.actor_id;other.reaction.actor_id=second.actor_id;
  other.attempt.id="second-attempt";
  const partial=await maintainer.refresh(later,async current=>{if(current.owner_id===scope.owner_id)throw Error("offline");return {records:[other],inspected:1};});
  const updated=maintainer.store("openai",model,old,partial);
  const retained=runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,updated,later))!;
  assert.equal(retained.feedback[0].verified_at,now);
});

test("literal user capability grades become low-confidence task-scoped cells without guessing missing dimensions",async()=>{
  const {records,model}=fixture(),maintainer=createCapabilityLearningMaintainer(config);
  records.nextMessage.content="Emotional intelligence: 2/10";
  const batch=await maintainer.refresh(now,async()=>({records:[records],inspected:1}));
  const metadata=maintainer.store("openai",model,{},batch);
  const projected=runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,metadata,now))!;
  assert.equal(projected.ratings.emotional_intelligence?.value,2);
  assert.equal(projected.ratings.emotional_intelligence?.benchmark_model_version,model);
  assert.equal(projected.ratings.emotional_intelligence?.confidence,"low");
  assert.equal(projected.ratings.conversational_intelligence,undefined);
  assert.match(Object.values(projected.rating_sources)[0].method,/no sentiment conversion/);
});

test("exact-version terminal response failures stay distinct from financial pauses and unknown transport outcomes",()=>{
  const {records,model}=fixture();
  records.workflow.status="failed";records.request.status="failed";records.request.assistant_content="";
  const body=JSON.stringify({id:"receipt-1",model,choices:[{message:{content:"Partial"},finish_reason:"length"}]});
  records.attempt.response_checkpoint.body=body;
  const outcome=summarizeProviderOutcome(body,"openai","/v1/chat/completions",false,200);
  const bound={...records,attempt:{...records.attempt,evidence:{providerOutcome:outcome}}};
  const result=verifyMaintainedFailure(bound,scope,now)!;
  assert.equal(result.kind,"provider_failure");assert.equal(result.feedback[0].dimension,"reliability");
  assert.equal(result.feedback[0].outcome,"ambiguous");assert.match(result.feedback[0].excerpt,/OUTPUT_TOKEN_EXHAUSTED/);
  assert.equal(result.assistant_message_id,undefined);assert.equal(result.response_sha256,undefined);
  assert.equal(verifyMaintainedFailure({...bound,attempt:{...bound.attempt,state:"paused"}},scope,now),undefined);
  assert.equal(verifyMaintainedFailure({...bound,attempt:{...bound.attempt,state:"uncertain"}},scope,now),undefined);
  assert.equal(verifyMaintainedFailure({...bound,attempt:{...bound.attempt,response_checkpoint:{status:503,body:"Unavailable"}}},scope,now),undefined);
  assert.equal(verifyMaintainedFailure({...bound,attempt:{...bound.attempt,resolved_model:"other-model"}},scope,now),undefined);
});

test("delivery and silent continuation never become praise or numeric ratings",()=>{
  const {records}=fixture();records.nextMessage.content="What is on my calendar tomorrow?";
  records.reaction.reaction="sad";
  const observed=verifyMaintainedResponse(records,scope,now)!;
  assert.equal(observed.feedback.length,1);assert.equal(observed.feedback[0].outcome,"ambiguous");
  assert.equal("ratings" in observed,false);
  records.reaction.reaction="not-a-reaction";
  assert.deepEqual(verifyMaintainedResponse(records,scope,now)!.feedback,[]);
});

test("mismatched version, saved body, scope, receipt, hashes and future observations are rejected",()=>{
  const changes:Array<(r:ReturnType<typeof fixture>["records"])=>void>=[
    r=>{r.workflow.owner_id="wrong-owner";},r=>{r.attempt.actor_id="wrong-actor";},
    r=>{r.attempt.resolved_model="other-version";},r=>{r.attempt.provider_receipt_id="other-receipt";},
    r=>{r.request.assistant_content+="transformed";},r=>{r.assistant.model="other-version";},
    r=>{r.request.completed_at=when(-1000);},r=>{r.attempt.prepared_hash="0".repeat(64);},
    r=>{r.attempt.state="uncertain";},r=>{r.request.request_id="other-request";},
  ];
  for(const change of changes){const {records}=fixture();change(records);assert.equal(verifyMaintainedResponse(records,scope,now),undefined);}
});

test("unrelated/new-topic/non-adjacent feedback is not attached and internal approval is not correctness",()=>{
  const {records,answer}=fixture();records.reaction.reaction="unknown";
  records.nextMessage.role="assistant";
  assert.deepEqual(verifyMaintainedResponse(records,scope,now)!.feedback,[]);
  records.nextMessage.role="user";records.nextMessage.content="New topic: your forecast is wrong";
  assert.deepEqual(verifyMaintainedResponse(records,scope,now)!.feedback,[]);
  records.request.review_audit={finalHash:sha(answer),reviews:[{answerHash:sha(answer),review:{checks:[
    {id:"arithmetic",passed:false,evidence:"Expected 14, observed 12."},
    {id:"presence",passed:true,evidence:"A number is present."},
  ]}}]};
  const events=verifyMaintainedResponse(records,scope,now)!.feedback;
  assert.deepEqual(events.map(row=>row.outcome),["negative","ambiguous"]);
  assert.ok(events.every(row=>row.source==="internal_review"));
});

test("maintained judge projection preserves a later failed check while omitting internal approval",async()=>{
  const {records,answer,model}=fixture(),maintainer=createCapabilityLearningMaintainer(config);
  records.reaction.reaction="unknown";records.nextMessage.content="Continue with the next topic.";
  records.request.review_audit={finalHash:sha(answer),reviews:[{answerHash:sha(answer),review:{checks:[
    ...Array.from({length:16},(_,index)=>({id:`presence-${index}`,passed:true,evidence:"An answer was delivered."})),
    {id:"verified-total",passed:false,evidence:"Expected 14, observed 12."},
  ]}}]};
  const batch=await maintainer.refresh(now,async()=>({records:[records],inspected:1}));
  assert.equal(batch.observations[0].feedback.length,17,"full verified check provenance stays in registry storage");
  const metadata=maintainer.store("openai",model,{},batch);
  const safe=runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,metadata,now))!;
  assert.equal(safe.feedback.length,1);assert.equal(safe.feedback[0].outcome,"negative");
  assert.match(safe.feedback[0].source_id,/verified-total$/);
  assert.equal(safe.feedback[0].excerpt,"verified-total: failed; Expected 14, observed 12.");
  assert.deepEqual(safe.ratings,{},"internal approval and failure checks do not manufacture numeric grades");
});

const sse=(events:unknown[])=>({status:200,body:events.map(event=>`data: ${typeof event==="string" ? event : JSON.stringify(event)}\n\n`).join("")});
test("nonstreaming incomplete or missing terminal metadata cannot masquerade as a completed answer",()=>{
  const pairs=[
    [{id:"r",model:"m",choices:[{message:{content:"Text"},finish_reason:"stop"}]},{id:"r",model:"m",choices:[{message:{content:"Text"},finish_reason:"length"}]}],
    [{id:"r",model:"m",status:"completed",output_text:"Text"},{id:"r",model:"m",status:"incomplete",output_text:"Text"}],
    [{id:"r",model:"m",stop_reason:"end_turn",content:[{type:"text",text:"Text"}]},{id:"r",model:"m",stop_reason:"max_tokens",content:[{type:"text",text:"Text"}]}],
    [{responseId:"r",modelVersion:"m",candidates:[{finishReason:"STOP",content:{parts:[{text:"Text"}]}}]},{responseId:"r",modelVersion:"m",candidates:[{finishReason:"MAX_TOKENS",content:{parts:[{text:"Text"}]}}]}],
  ];
  for(const [complete,incomplete] of pairs){assert.equal(capabilityOutcomeReceiptText({status:200,body:JSON.stringify(complete)}),"Text");assert.equal(capabilityOutcomeReceiptText({status:200,body:JSON.stringify(incomplete)}),undefined);}
  assert.equal(capabilityOutcomeReceiptText({status:200,body:JSON.stringify({id:"r",model:"m",output_text:"Text"})}),undefined);
});
test("complete receipts for all four text adapters bind streaming answers; partial/error streams cannot",()=>{
  const samples=[
    sse([{id:"r",model:"m",choices:[{index:0,delta:{content:"Hello"},finish_reason:null}]},{id:"r",model:"m",choices:[{index:0,delta:{content:" world"},finish_reason:"stop"}]},"[DONE]"]),
    sse([{type:"message_start",message:{id:"r",model:"m"}},{type:"content_block_start",index:0,content_block:{type:"text",text:"Hello"}},{type:"content_block_delta",index:0,delta:{type:"text_delta",text:" world"}},{type:"message_delta",delta:{stop_reason:"end_turn"}},{type:"message_stop"}]),
    sse([{type:"response.output_text.delta",delta:"Hello world"},{type:"response.completed",response:{id:"r",model:"m",status:"completed",output:[{type:"message",content:[{type:"output_text",text:"Hello world"}]}]}}]),
    sse([{responseId:"r",modelVersion:"m",candidates:[{content:{parts:[{text:"private reasoning",thought:true},{text:"Hello"}]}}]},{responseId:"r",modelVersion:"m",candidates:[{content:{parts:[{text:" world"}]},finishReason:"STOP"}]}]),
  ];
  for(const receipt of samples){assert.equal(capabilityOutcomeReceiptText(receipt),"Hello world");assert.deepEqual(capabilityOutcomeReceiptIdentity(receipt),{model:"m",id:"r"});}
  assert.equal(capabilityOutcomeReceiptText(sse([{id:"r",model:"m",choices:[{index:0,delta:{content:"Hello world"},finish_reason:null}]}])),undefined);
  assert.equal(capabilityOutcomeReceiptText(sse([{type:"message_start",message:{id:"r",model:"m"}},{type:"message_delta",delta:{stop_reason:"max_tokens"}},{type:"message_stop"}])),undefined);
  assert.equal(capabilityOutcomeReceiptText(sse([{type:"response.failed",response:{status:"failed"}}])),undefined);
  assert.equal(capabilityOutcomeReceiptText(sse([{responseId:"r",modelVersion:"m",candidates:[{content:{parts:[{text:"partial"}]},finishReason:"MAX_TOKENS"}]}])),undefined);
  assert.equal(capabilityOutcomeReceiptIdentity(sse([{id:"r",model:"m"},{id:"r",model:"changed"}])),undefined);
});

test("maintenance does not freshen failed reads and detects metadata tampering",async()=>{
  const {records,model}=fixture(),maintainer=createCapabilityLearningMaintainer(config);
  const batch=await maintainer.refresh(now,async()=>({records:[records],inspected:1}));
  const metadata=maintainer.store("openai",model,{},batch);
  const failed=await maintainer.refresh(when(-1000),async()=>{throw new Error("Source offline");});
  const retained=maintainer.store("openai",model,metadata,failed);
  assert.deepEqual(retained.capability_learning,metadata.capability_learning);
  assert.equal(runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,retained,when(-25*3600000))),undefined,"stale background snapshot is not current evidence");
  const tampered=structuredClone(metadata) as {capability_learning:{observations:Array<{resolved_model_id:string}>}};tampered.capability_learning.observations[0].resolved_model_id="changed";
  assert.equal(runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,tampered,now)),undefined);
});

test("consolidated judges receive maintained criticism and metrics with ZERO source queries or paid calls",async()=>{
  const {records,model}=fixture(),maintainer=createCapabilityLearningMaintainer(config);
  const batch=await maintainer.refresh(now,async()=>({records:[records],inspected:1}));
  const metadata=maintainer.store("openai",model,{},batch);
  const learned=runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,metadata,now))!;
  const registry=new Map([[`openai:${model}`,{provider_name:"openai",model_id:model,maintained_evidence:learned} as RegistryRoutingModel]]);
  const db=mock.method(admin,"getSupabaseAdminClient",()=>{throw new Error("No request-time evidence query permitted");});
  try{
    const result=await runWithStandaloneAccounting(accounting,()=>resolveRoutingEvidence([buildCandidateMetadata("openai",model,"general-text")],[],undefined,undefined,false,undefined,{mode:"consolidated",registryLookup:registry}));
    const quality=result.candidates[`openai:${model}`].quality;
    assert.equal(quality.feedback?.potentially_comparable?.length,2);
    assert.ok(quality.feedback?.potentially_comparable?.some(row=>row.source_id==="correction-1"&&row.outcome==="negative"));
    assert.equal(quality.feedback?.negative,0,"judge must assess source-task comparability before using criticism");
    const wire=compactRoutingCandidateProfiles([{provider:"openai",model,capabilities:null,context_limit_tokens:null,pricing:null,comparative_quality:quality}],registry);
    assert.match(JSON.stringify(wire),/correction-1/);assert.match(JSON.stringify(wire),/factual_accuracy/);
    assert.match(JSON.stringify(wire),/not submission-to-visible-answer latency/);
    assert.doesNotMatch(JSON.stringify(wire),/fixture-owner|fixture-actor|original-conversation/);
  }finally{db.mock.restore();}
});

test("retrospective review uses exact private settled evidence, not delivery or an alias score",async()=>{
  const {records,model,requested}=fixture();
  const maintainer=createCapabilityLearningMaintainer(config);
  const batch=await maintainer.refresh(now,async()=>({records:[records],inspected:1}));
  const row=batch.observations[0];
  const descriptor={version:"conversation-rubric-v1",owner_id:row.owner_id,actor_id:row.actor_id,request_id:row.request_id,
    attempt_id:row.attempt_id,provider:row.provider,resolved_model_id:row.resolved_model_id,
    prepared_sha256:row.prepared_sha256,checkpoint_sha256:row.checkpoint_sha256,response_sha256:row.response_sha256,
    reviewed_at:now,scores:{conversational_intelligence:0,contextual_continuity:1,instruction_following:2}};
  const metadata=maintainer.store("openai",model,{capability_reviewed_assessments:[descriptor]},batch);
  const read=(meta:Record<string,unknown>)=>runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,meta,now));
  const result=read(metadata)!;
  assert.equal(result.ratings.conversational_intelligence?.value,1);
  assert.equal(result.ratings.contextual_continuity?.value,6);
  assert.equal(result.ratings.instruction_following?.value,10);
  assert.equal(result.ratings.emotional_intelligence,undefined);
  assert.equal(result.ratings.creativity_humor,undefined);
  assert.equal(result.ratings.conversational_intelligence?.confidence,"low");
  assert.match(result.rating_sources[result.ratings.contextual_continuity!.source_id].scope,/n=1 reviewed real replies/);
  assert.match(result.rating_sources[result.ratings.contextual_continuity!.source_id].scope,/NOT a current alias score/);
  for(const change of [{response_sha256:"0".repeat(64)},{prepared_sha256:"0".repeat(64)},{actor_id:"other-actor"},{resolved_model_id:requested},{scores:{conversational_intelligence:3}}])
    assert.deepEqual(read({...metadata,capability_reviewed_assessments:[{...descriptor,...change}]})?.ratings,{});
  assert.deepEqual(read({...metadata,capability_reviewed_assessments:[descriptor,descriptor]})?.ratings,{});
  assert.equal(runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",requested,metadata,now)),undefined);
  assert.equal(maintainer.read("openai",model,metadata,now),undefined);
});

test("explicit repeated-topic correction is not a new task or third-party feedback",()=>{
  assert.equal(classifyCurrentTurnFeedback("Would you drop the topic already?").polarity,"negative");
  assert.equal(classifyCurrentTurnFeedback("I said YOU drop it.").dimension,"continuity");
  assert.equal(classifyCurrentTurnFeedback("I said YOU drop it.",false).polarity,"none");
  assert.equal(classifyCurrentTurnFeedback("My colleague said I should drop the subject.").polarity,"none");
});

const fixtureId=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
function savedReply(n:number){
  const {records,model,answer}=fixture();
  const {workflow,attempt,request,assistant,nextMessage,reaction}=records;
  workflow.request_id=attempt.request_id=request.request_id=fixtureId(1000+n);
  attempt.id=fixtureId(n);
  attempt.provider_receipt_id="receipt-"+n;
  attempt.response_checkpoint.body=JSON.stringify({id:attempt.provider_receipt_id,model,choices:[{message:{content:answer},finish_reason:"stop"}]});
  request.assistant_message_id=assistant.id=reaction.message_id=fixtureId(2000+n);
  nextMessage.id=fixtureId(3000+n);
  nextMessage.content="Continue with the next topic.";
  reaction.reaction="unknown";
  const age=(200-n)*60000;
  request.created_at=when(age+20000);request.completed_at=when(age);
  attempt.dispatched_at=when(age+10000);attempt.settled_at=when(age+1000);
  assistant.created_at=when(age+500);nextMessage.created_at=when(age-10000);
  return records;
}

function reviewedReply(records:ReturnType<typeof savedReply>){
  const row=verifyMaintainedResponse(records,scope,now)!;
  return {...scope,version:"conversation-rubric-v1",request_id:row.request_id,attempt_id:row.attempt_id,
    provider:row.provider,resolved_model_id:row.resolved_model_id,prepared_sha256:row.prepared_sha256,
    checkpoint_sha256:row.checkpoint_sha256,response_sha256:row.response_sha256,reviewed_at:now,
    scores:{contextual_continuity:1,emotional_intelligence:2}};
}

test("64 newer deliveries retain an exact review and an explicit owner grade without displacing recent measurements",async()=>{
  const {model}=fixture(),maintainer=createCapabilityLearningMaintainer({...config,max_responses:64});
  const reviewed=savedReply(1),graded=savedReply(2),descriptor=reviewedReply(reviewed);
  graded.nextMessage.content="Emotional intelligence: 2/10";
  const first=await maintainer.refresh(now,async()=>({records:[reviewed,graded],inspected:2}));
  const old=maintainer.store("openai",model,{capability_reviewed_assessments:[descriptor]},first);
  const later=when(-60000);
  const recent=Array.from({length:64},(_,i)=>savedReply(3+i));
  const next=await maintainer.refresh(later,async()=>({records:recent,inspected:recent.length}));
  const read=(meta:Record<string,unknown>)=>runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,meta,later))!;
  const stored=maintainer.store("openai",model,old,next);
  const retained=read(stored);
  assert.equal(retained.sample_count,64);
  assert.equal(retained.ratings.contextual_continuity?.value,6);
  assert.equal(retained.ratings.emotional_intelligence?.value,2,"explicit owner grade wins over the review");
  assert.equal(retained.ratings.contextual_continuity?.observed_at,reviewed.request.completed_at);
  assert.deepEqual(retained.measurements.map(row=>row.request_id),recent.slice(-12).reverse().map(row=>row.request.request_id));
  const again=maintainer.store("openai",model,stored,next);
  assert.deepEqual(read(again),retained,"replaying the same maintenance batch is idempotent");
  const invalidated=maintainer.store("openai",model,stored,{...next,inspected_attempt_ids:[...next.inspected_attempt_ids,reviewed.attempt.id]});
  assert.equal(read(invalidated).ratings.contextual_continuity,undefined,"a failed recheck revokes the prior assessment");
  for(const invalid of [[{...descriptor,checkpoint_sha256:"0".repeat(64)}],[descriptor,descriptor],
    [{...descriptor,actor_id:"other-actor"}],[{...descriptor,reviewed_at:when(-3600000)}]]){
    const crowded=maintainer.store("openai",model,{...old,capability_reviewed_assessments:invalid},next);
    assert.equal(read({...crowded,capability_reviewed_assessments:[descriptor]}).ratings.contextual_continuity,undefined,
      "an unmatched descriptor must not reserve a place in the bounded history");
  }
  const expiredAt=when(-30*86400000);
  const expired=await maintainer.refresh(expiredAt,async()=>({records:[],inspected:0}));
  const empty=maintainer.store("openai",model,stored,expired);
  assert.equal(runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,empty,expiredAt)),undefined);
});

test("maintenance rechecks bounded same-scope review receipts outside the activity window and rejects a substituted attempt",async()=>{
  const {model}=fixture(),reply=savedReply(10),substitute=savedReply(90);
  const approved=reviewedReply(reply),duplicate=reviewedReply(savedReply(4));
  const reviews=[
    {...reviewedReply(savedReply(1)),owner_id:"other-owner"},
    {...reviewedReply(savedReply(2)),actor_id:"other-actor"},
    {...reviewedReply(savedReply(3)),resolved_model_id:"other-model"},
    duplicate,duplicate,
    {...reviewedReply(savedReply(5)),reviewed_at:when(-60000)},
    {...reviewedReply(savedReply(6)),reviewed_at:when(31*86400000)},
    {...reviewedReply(savedReply(7)),response_sha256:"broken"},
    reviewedReply(savedReply(8)), // already an explicit seed
    approved,reviewedReply(savedReply(11)),{...reviewedReply(savedReply(12)),reviewed_at:when(60000)},
  ];
  const maintainer=createCapabilityLearningMaintainer({...config,scopes:[{...scope,reviewed_seed_attempt_ids:[fixtureId(8)]}]});
  const inspected:string[]=[];
  let authorized=true,registryError=false;
  const db=mock.method(admin,"getSupabaseAdminClient",()=>({
    from(table:string){
      return {
        select(columns:string){
          if(table==="model_registry")assert.equal(columns,"provider_name,model_id,assessments:source_metadata->capability_reviewed_assessments");
          return this;
        },
        limit(n:number){if(table==="model_registry")assert.equal(n,512);return this;},
        eq(name:string,value:unknown){if(table==="model_registry")assert.deepEqual([name,value],["is_active",true]);return this;},gt(){return this;},order(){return this;},
        async returns(){
          if(table==="model_registry")return {data:[{provider_name:"openai",model_id:model,assessments:reviews}],error:registryError};
          assert.equal(table,"messages");
          return {data:[]};
        },
        async maybeSingle(){
          if(table==="chat_requests")return {data:reply.request};
          if(table==="messages")return {data:reply.assistant};
          assert.equal(table,"message_reactions");
          return {data:null};
        },
      };
    },
    async rpc(name:string,args:Record<string,string>){
      assert.equal(args.p_owner,scope.owner_id);
      switch(name){
        case "standalone_recent_activity":
          return {data:[20,21].map(n=>({id:fixtureId(n),actor_id:scope.actor_id,state:"settled",category:"chat",created_at:when(1000*n)}))};
        case "standalone_attempt_details":
          inspected.push(args.p_attempt);
          return {data:{attempts:args.p_attempt===fixtureId(10)?[reply.attempt]:args.p_attempt===fixtureId(11)?[substitute.attempt]:[]}};
        case "standalone_authorize_scope":
          assert.equal(args.p_actor,scope.actor_id);assert.equal(args.p_chat,reply.workflow.chat_id);
          return {data:authorized};
        case "standalone_workflow_summary":
          assert.equal(args.p_request,reply.workflow.request_id);
          return {data:reply.workflow};
        default:throw new Error("Unexpected evidence query "+name);
      }
    },
  }) as unknown as ReturnType<typeof admin.getSupabaseAdminClient>);
  try{
    const batch=await maintainer.refresh(now);
    assert.deepEqual(batch.failed_scopes,[]);
    assert.deepEqual(inspected.sort(),[8,10,11,20].map(fixtureId),"one static seed, two scoped reviews and a recent slot");
    assert.deepEqual(batch.observations.map(row=>row.attempt_id),[reply.attempt.id]);
    const metadata=maintainer.store("openai",model,{capability_reviewed_assessments:reviews},batch);
    assert.equal(runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,metadata,now))?.ratings.contextual_continuity?.value,6);
    authorized=false;
    const denied=await maintainer.refresh(now);
    assert.deepEqual(denied.failed_scopes,[]);assert.deepEqual(denied.observations,[]);
    assert.equal(runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,maintainer.store("openai",model,metadata,denied),now)),undefined);
    registryError=true;
    const failed=await maintainer.refresh(when(-60000));
    assert.equal(failed.failed_scopes.length,1);
    assert.deepEqual(maintainer.store("openai",model,metadata,failed).capability_learning,metadata.capability_learning);
  }finally{db.mock.restore();}
});

test("an automatic cross-family grade binds to the exact saved reply and becomes a conversation rating",async()=>{
  const {records,model}=fixture();
  const maintainer=createCapabilityLearningMaintainer(config);
  const batch=await maintainer.refresh(now,async()=>({records:[records],inspected:1}));
  const observation=batch.observations[0];
  const grader=pickGrader("openai");
  assert.deepEqual(grader,{provider:"google",model:"gemini-2.5-flash"},"OpenAI replies are never graded by OpenAI");
  const grade=parseGrade('{"scores":{"conversational_intelligence":2,"emotional_intelligence":1,"contextual_continuity":2,"instruction_following":0},"reason":"Lectured instead of answering."}')!;
  const assessment=toAssessment({provider:"openai",model,observation},grade,grader,now);
  assert.equal(assessment.method,"automatic-cross-family-v1");
  assert.equal(assessment.reviewer,"google:gemini-2.5-flash");
  const metadata=maintainer.store("openai",model,{capability_reviewed_assessments:[assessment]},batch);
  const result=runWithStandaloneAccounting(accounting,()=>maintainer.read("openai",model,metadata,now))!;
  assert.equal(result.ratings.conversational_intelligence?.value,10);
  assert.equal(result.ratings.emotional_intelligence?.value,6);
  assert.equal(result.ratings.instruction_following?.value,1);
  assert.equal(result.ratings.creativity_humor,undefined,"omitted dimensions stay unmeasured");
});
