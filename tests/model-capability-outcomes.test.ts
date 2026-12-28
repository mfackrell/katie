import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCapabilityOutcomeReader, outcomeRuntimeConfiguration, verifyCapabilityOutcome,
  type ReviewedCapabilityOutcome } from "../lib/models/capability-outcomes";
import { canonicalJson, freezePreparedRequest } from "../lib/standalone-accounting/estimate";
import { runWithOrchestratorAccounting, runWithStandaloneAccounting } from "../lib/standalone-accounting/context";
import { refreshModelRegistry } from "../lib/models/registry";
import { readCapabilityRatingSnapshot, refreshCapabilityRatingMetadata, retainCapabilityRatingMetadata } from "../lib/models/capability-ratings";
import type { LlmProvider } from "../lib/providers/types";

// Synthetic records exercise admission only. They are never published as ratings.
const now = "2026-11-30T22:00:00.000Z", completed = "2026-11-29T12:00:00.000Z";
const scope = {userId:"fixture-owner",actorId:"fixture-actor",chatId:"fixture-chat",requestId:"new-request"};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const jsonHash = (value: unknown) => hash(canonicalJson(value));
function fixture(model = "gpt-6.2-astra") {
  const answer = "The fixture response contains a correct unit but a factual error.";
  const prepared = freezePreparedRequest("openai",model,"/v1/responses",
    {model,input:"Synthetic task",reasoning:{effort:"high"},max_output_tokens:200});
  const checkpoint = {status:200,statusText:"OK",headers:[],body:JSON.stringify({model,id:"fixture-receipt",status:"completed",output_text:answer})};
  const audit = {mode:"always",status:"completed_with_review_notes",finalHash:hash(answer),
    reviewer:{provider:"anthropic",modelId:"fixture-reviewer"},contractValidation:{verdict:"approve"},
    reviews:[{phase:"comparison",answerHash:hash(answer),review:{verdict:"revise",findings:"One factual check failed.",
      checks:[{id:"factual-support",passed:false,evidence:"Fixture fact does not match the source."},
        {id:"metric-meaning",passed:true,evidence:"Fixture quantities have correct units."}]}}]};
  const binding = {owner_id:scope.userId,actor_id:scope.actorId,chat_id:scope.chatId,request_id:"rated-request"};
  const records = {
    workflow:{...binding,status:"completed",checkpoints:{"routing-delivery-audit:v1":{provider:"openai",model,status:"pass"}}},
    attempt:{...binding,state:"settled",attempt_key:"chat:0",provider:"openai",model,resolved_model:null,
      prepared_hash:prepared.hash,prepared_payload:prepared,provider_receipt_id:"fixture-receipt",response_checkpoint:checkpoint},
    request:{request_id:binding.request_id,actor_id:scope.actorId,chat_id:scope.chatId,status:"completed",
      assistant_model:model,assistant_content:answer,assistant_message_id:"assistant-fixture",completed_at:completed,review_audit:audit},
  };
  const update: ReviewedCapabilityOutcome = {
    id:"synthetic-factual-review",provider:"openai",model_id:model,resolved_model_id:model,dimension:"factual_accuracy",
    ...binding,observed_at:completed,task_scope:"Synthetic financial-unit test only",response_sha256:hash(answer),
    response_attempt_key:"chat:0",prepared_sha256:prepared.hash,checkpoint_sha256:jsonHash(checkpoint),
    runtime_configuration:outcomeRuntimeConfiguration(prepared),kind:"review_checks",review_audit_sha256:jsonHash(audit),
    rubric:"Factual support and correct quantity meaning",check_ids:["factual-support","metric-meaning"],passed:1,
  };
  return {records,update};
}
const readerFor = (update: ReviewedCapabilityOutcome) => createCapabilityOutcomeReader({version:"synthetic-outcomes-v1",updates:[update]});

test("maintenance derives a scoped grade from actual hash-bound rubric outcomes, not successful delivery", async () => {
  const {update,records} = fixture(), reader = readerFor(update);
  assert.equal(verifyCapabilityOutcome(update,records,now),true);
  const metadata = await reader.refresh("openai",update.model_id,{},now,async () => records);
  const projected = runWithStandaloneAccounting(scope,()=>reader.read("openai",update.model_id,metadata,now))!;
  assert.equal(projected.ratings.factual_accuracy?.value,6); // one of two checks, not delivery status='pass'
  assert.equal(projected.ratings.factual_accuracy?.confidence,"low");
  assert.match(Object.values(projected.sources)[0].scope,/Synthetic financial-unit test only/);
  assert.match(Object.values(projected.sources)[0].scope,/not independent correctness proof/);
  assert.match(projected.ratings.factual_accuracy!.configuration,/high/);
  assert.doesNotMatch(JSON.stringify(projected),/fixture-owner|fixture-actor|fixture-chat|rated-request|Synthetic task/);
});

test("a model without public benchmarks can receive a separate scoped outcome after maintenance", async () => {
  const {update,records} = fixture("synthetic-model-with-no-benchmark"), reader = readerFor(update);
  const metadata = await reader.refresh("openai",update.model_id,
    refreshCapabilityRatingMetadata("openai",update.model_id,{},now),now,async()=>records);
  const publicSnapshot = readCapabilityRatingSnapshot("openai",update.model_id,metadata,now);
  assert.ok(publicSnapshot);
  assert.deepEqual(publicSnapshot.ratings,{});
  const privateSnapshot = runWithStandaloneAccounting(scope,()=>reader.read("openai",update.model_id,metadata,now));
  assert.equal(privateSnapshot?.ratings.factual_accuracy?.value,6);
});

test("private outcomes require the actual owner, actor and chat scope and exclude the current request", async () => {
  const {update,records} = fixture(), reader = readerFor(update);
  const metadata = await reader.refresh("openai",update.model_id,{},now,async () => records);
  assert.equal(reader.read("openai",update.model_id,metadata,now),undefined);
  assert.equal(runWithOrchestratorAccounting(()=>reader.read("openai",update.model_id,metadata,now)),undefined);
  for (const changed of [{userId:"another-owner"},{actorId:"another-actor"},{chatId:"another-chat"},{requestId:update.request_id}]) {
    assert.equal(runWithStandaloneAccounting({...scope,...changed},()=>reader.read("openai",update.model_id,metadata,now)),undefined);
  }
  await assert.rejects(runWithStandaloneAccounting(scope,()=>reader.refresh("openai",update.model_id,{},now)),/outside conversational/);
});

test("missing, unsettled, cross-owner, wrong-model and changed response or rubric evidence are rejected", () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => {f.records.workflow.owner_id="other";},
    (f: ReturnType<typeof fixture>) => {f.records.workflow.status="running";},
    (f: ReturnType<typeof fixture>) => {f.records.workflow.checkpoints["routing-delivery-audit:v1"].model="other-model";},
    (f: ReturnType<typeof fixture>) => {f.records.attempt.state="uncertain";},
    (f: ReturnType<typeof fixture>) => {f.records.attempt.model="other-model";},
    (f: ReturnType<typeof fixture>) => {f.records.attempt.provider_receipt_id="";},
    (f: ReturnType<typeof fixture>) => {f.records.attempt.response_checkpoint.body="{}";},
    (f: ReturnType<typeof fixture>) => {f.records.request.actor_id="other-actor";},
    (f: ReturnType<typeof fixture>) => {f.records.request.assistant_content+="changed";},
    (f: ReturnType<typeof fixture>) => {f.records.request.review_audit.reviews[0].review.checks[0].passed=true;},
    (f: ReturnType<typeof fixture>) => {f.update.runtime_configuration.effort="low";},
    (f: ReturnType<typeof fixture>) => {f.update.observed_at="2027-01-01T00:00:00Z";},
    (f: ReturnType<typeof fixture>) => {if (f.update.kind === "review_checks") f.update.passed=2;},
  ]) {
    const input = fixture(); change(input);
    assert.equal(verifyCapabilityOutcome(input.update,input.records,now),false);
  }
});

test("categorical feedback cannot become a grade; a literal dimension-specific 1–10 source can", async () => {
  const {update:review,records} = fixture();
  const feedbackText = "Factual accuracy: 3/10";
  const update: ReviewedCapabilityOutcome = {...review,id:"synthetic-user-grade",kind:"numeric_user_feedback",
    observed_at:"2026-11-29T12:01:00.000Z",feedback_message_id:"feedback-fixture",feedback_text_sha256:hash(feedbackText),value:3};
  const feedback = {id:update.feedback_message_id,actor_id:scope.actorId,chat_id:scope.chatId,role:"user",created_at:update.observed_at,content:feedbackText};
  const previousMessage = {id:records.request.assistant_message_id,actor_id:scope.actorId,chat_id:scope.chatId,role:"assistant",content:records.request.assistant_content,created_at:completed};
  const sources = {...records,feedback,previousMessage};
  assert.equal(verifyCapabilityOutcome(update,sources,now),true);
  const reader = readerFor(update);
  const metadata = await reader.refresh("openai",update.model_id,{},now,async()=>sources);
  assert.equal(runWithStandaloneAccounting(scope,()=>reader.read("openai",update.model_id,metadata,now))?.ratings.factual_accuracy?.value,3);
  for (const text of ["Great answer!","Wrong answer","👍","Factual accuracy: 9/10","Example: Factual accuracy: 3/10"]) {
    assert.equal(verifyCapabilityOutcome(update,{...sources,feedback:{...feedback,content:text}},now),false);
  }
  assert.equal(verifyCapabilityOutcome(update,{...sources,previousMessage:{...previousMessage,id:"different-answer"}},now),false);
  assert.equal(verifyCapabilityOutcome(update,{...sources,feedback:{...feedback,actor_id:"other-actor"}},now),false);
});

test("stored private provenance and grades cannot be altered or projected from malformed evidence", async () => {
  const {update,records} = fixture(), reader = readerFor(update);
  const original = await reader.refresh("openai",update.model_id,{},now,async()=>records);
  for (const mutate of [
    (row: Record<string,unknown>) => {row.rating={value:10};},
    (row: Record<string,unknown>) => {row.descriptor={id:update.id};},
    (row: Record<string,unknown>) => {row.verified_at="2027-01-01T00:00:00Z";},
    (row: Record<string,unknown>) => {row.descriptor_sha256="invented";},
    (row: Record<string,unknown>) => {delete row.rating;},
  ]) {
    const metadata = structuredClone(original);
    const saved = metadata.capability_rating_outcomes as {observations: Record<string,unknown>[]};
    mutate(saved.observations[0]);
    assert.equal(runWithStandaloneAccounting(scope,()=>reader.read("openai",update.model_id,metadata,now)),undefined);
  }
  const failed = await reader.refresh("openai",update.model_id,original,now,async()=>({...records,workflow:null}));
  assert.equal(runWithStandaloneAccounting(scope,()=>reader.read("openai",update.model_id,failed,now)),undefined);
  assert.equal(Object.keys(failed.capability_rating_outcome_history as object).length,1);
});

test("native maintenance loader reads bound workflow, receipt and completed request without inference", async () => {
  const {update,records} = fixture(), reader = readerFor(update);
  const prior = globalThis.__KATIE_SUPABASE_ADMIN_CLIENT__;
  const calls: string[] = [];
  globalThis.__KATIE_SUPABASE_ADMIN_CLIENT__ = {
    rpc: async (name: string,args: Record<string,unknown>) => {
      calls.push(name); assert.equal(args.p_owner,scope.userId); assert.equal(args.p_request,update.request_id);
      if(name==="standalone_workflow_summary")assert.equal(args.p_delivery,true);
      return {data:name === "standalone_workflow_summary" ? records.workflow : records.attempt,error:null};
    },
    from: (table: string) => {
      assert.equal(table,"chat_requests");
      const query = {select:()=>query,eq:()=>query,maybeSingle:async()=>({data:records.request,error:null})};
      return query;
    },
  } as unknown as typeof globalThis.__KATIE_SUPABASE_ADMIN_CLIENT__;
  try {
    const metadata = await reader.refresh("openai",update.model_id,{},now);
    assert.equal(runWithStandaloneAccounting(scope,()=>reader.read("openai",update.model_id,metadata,now))?.ratings.factual_accuracy?.value,6);
    assert.deepEqual(calls.sort(),["standalone_lookup_attempt","standalone_workflow_summary"]);
  } finally {globalThis.__KATIE_SUPABASE_ADMIN_CLIENT__=prior;}
});

test("ordinary discovery preserves matrix evidence verbatim and only maintenance materializes ratings", async () => {
  const prior = globalThis.__KATIE_SUPABASE_ADMIN_CLIENT__, previousFetch = globalThis.fetch;
  const saved = {capability_ratings:{updated_at:completed,marker:"prior"},capability_rating_outcomes:{marker:"private prior"}};
  const priorRow = {normalized_model_id:"gpt-6.2-astra",pricing_status:"missing",capability_status:"heuristic",source_metadata:saved};
  const writes: Array<Record<string,unknown>> = [];
  globalThis.fetch=async()=>new Response("{}",{status:200});
  globalThis.__KATIE_SUPABASE_ADMIN_CLIENT__ = {from:()=>{
    let columns="";
    const query = {select:(value:string)=>{columns=value;return query;},eq:()=>query,
      returns:async()=>({data:columns.startsWith("normalized_model_id,pricing_status")?[priorRow]:[],error:null}),
      upsert:async(rows: Array<Record<string,unknown>>)=>{writes.push(...rows);return {error:null};}};
    return query;
  }} as unknown as typeof globalThis.__KATIE_SUPABASE_ADMIN_CLIENT__;
  const providers = [{name:"openai",listModels:async()=>["gpt-6.2-astra"]}] as unknown as LlmProvider[];
  try {
    await refreshModelRegistry(providers);
    const ordinary = writes.at(-1)!.source_metadata as Record<string,unknown>;
    assert.deepEqual(ordinary.capability_ratings,saved.capability_ratings);
    assert.deepEqual(ordinary.capability_rating_outcomes,saved.capability_rating_outcomes);
    assert.equal(ordinary.capability_rating_evidence,undefined);
    await refreshModelRegistry(providers,{refreshCapabilityRatings:true});
    const maintained = writes.at(-1)!.source_metadata as Record<string,unknown>;
    assert.equal((maintained.capability_ratings as {version:string}).version,"capability-ratings-v1");
    await assert.rejects(runWithStandaloneAccounting(scope,()=>refreshModelRegistry(providers,{refreshCapabilityRatings:true})),/outside conversational/);
    assert.deepEqual(retainCapabilityRatingMetadata({new_fact:true},saved),{new_fact:true,...saved});
  } finally {globalThis.__KATIE_SUPABASE_ADMIN_CLIENT__=prior;globalThis.fetch=previousFetch;}
});

test("record only explicit reasoning settings from the actual provider payload",()=>{
  for(const payload of [{output_config:{effort:"max"}},{reasoning:{effort:"max"}},{reasoning_effort:"max"}])
    assert.deepEqual(outcomeRuntimeConfiguration({payload}),{effort:"max"});
  assert.deepEqual(outcomeRuntimeConfiguration({payload:{output_config:{format:{}}}}),{});
});
