import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import maintenance from "../config/model-capability-outcomes.json";
import * as auth from "../lib/standalone-accounting/auth";
import * as providers from "../lib/providers";
import * as health from "../lib/router/provider-health";
import * as registry from "../lib/models/registry";
import * as context from "../lib/memory/assemble-context";
import * as workflow from "../lib/standalone-accounting/workflow";
import * as ledger from "../lib/standalone-accounting/ledger";
import * as admin from "../lib/data/supabase/admin";
import * as evaluation from "../lib/models/capability-evaluation";
import { GET,POST } from "../app/api/internal/model-registry/evaluate/route";
import type { LlmProvider } from "../lib/providers/types";
import type { LedgerAttempt } from "../lib/standalone-accounting/types";

const scope=maintenance.maintenance.scopes[0],chatId="44444444-4444-4444-8444-444444444444",requestId="11111111-2222-4333-8444-555555555555";
const selected=[{provider:"openai",modelId:"gpt-4o-mini"},{provider:"anthropic",modelId:"claude-sonnet-5-5"}];
const body={actorId:scope.actor_id,chatId,models:selected,fixtureIds:["casual-humor"],spendingLimitMicrousd:"2000000"};
const request=(value:unknown)=>new NextRequest("https://example.test/api/internal/model-registry/evaluate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value)});
const query=(sourceId?:string,actorId=scope.actor_id)=>new NextRequest(`https://example.test/api/internal/model-registry/evaluate?${new URLSearchParams({actorId,chatId,...(sourceId?{requestId:sourceId}:{})})}`);

function setup(t:TestContext){
  const counts={providers:0,context:0,workflow:0,inference:0};
  t.mock.method(auth,"authorizeStandaloneCaller",async()=>scope.owner_id);
  t.mock.method(providers,"getAvailableProviders",()=>{counts.providers++;return selected.map(row=>({name:row.provider} as LlmProvider));});
  t.mock.method(health,"filterProvidersBySharedHealth",async(rows:LlmProvider[])=>({providers:rows,available:true} as Awaited<ReturnType<typeof health.filterProvidersBySharedHealth>>));
  t.mock.method(registry,"getRoutingRegistryByProvider",async()=>new Map(selected.map(row=>[row.provider,[{
    provider_name:row.provider,model_id:row.modelId,supports_text:true,routing_eligibility:"verified",
  }]])) as Awaited<ReturnType<typeof registry.getRoutingRegistryByProvider>>);
  t.mock.method(context,"assembleContext",async()=>{counts.context++;return {name:"Katie",persona:"Synthetic shared persona"} as Awaited<ReturnType<typeof context.assembleContext>>;});
  t.mock.method(workflow,"executeStandaloneWorkflow",async(_request:NextRequest,_body:Record<string,unknown>,run:()=>Promise<Response>)=>{counts.workflow++;return run();});
  t.mock.method(workflow,"cachedWorkflowValue",async<T>(_key:string,load:()=>Promise<T>)=>load());
  t.mock.method(evaluation,"runControlledEvaluation",async()=>{counts.inference++;throw new Error("No real evaluation inference is permitted in route tests");});
  return counts;
}

test("unauthenticated or mismatched owner/actor calls do zero provider, context, workflow or inference work",async t=>{
  const counts=setup(t);
  const authorized=t.mock.method(auth,"authorizeStandaloneCaller",async()=>{throw new Error("No verified owner session");});
  assert.equal((await GET(query())).status,403);assert.equal((await POST(request({...body,operation:"preview"}))).status,400);
  authorized.mock.mockImplementation(async()=>"different-owner");assert.equal((await GET(query())).status,403);
  authorized.mock.mockImplementation(async()=>scope.owner_id);assert.equal((await GET(query(undefined,"different-actor"))).status,403);
  assert.deepEqual(counts,{providers:0,context:0,workflow:0,inference:0});
});

test("run requires the frozen preview ID/hash and changed quoted inputs cannot start inference",async t=>{
  const counts=setup(t),previous=process.env.INTERNAL_API_TOKEN;process.env.INTERNAL_API_TOKEN="synthetic-route-test-secret";
  t.after(()=>{if(previous===undefined)delete process.env.INTERNAL_API_TOKEN;else process.env.INTERNAL_API_TOKEN=previous;});
  const plan={requestId,planHash:"b".repeat(64),blockers:[],reservedMicrousd:"100",spendingLimitMicrousd:"2000000"} as unknown as evaluation.EvaluationPlan;
  t.mock.method(evaluation,"prepareEvaluationPlan",async()=>plan);
  const missing=await POST(request({...body,operation:"run"}));assert.equal(missing.status,400);assert.equal(counts.workflow,0);
  const changed=await POST(request({...body,operation:"run",requestId,planHash:"a".repeat(64)}));
  assert.equal(changed.status,400);assert.match((await changed.json()).error,/Preview changed/);
  assert.equal(counts.workflow,1);assert.equal(counts.context,1);assert.equal(counts.inference,0);
  const blocked=await POST(request({...body,operation:"run",requestId,planHash:"b".repeat(64)}));
  assert.equal(blocked.status,400);assert.equal(counts.inference,1,"only the matching frozen plan reaches the mocked engine");
});

test("GET saved status includes partial paid costs and associated assessment while rejecting cross-chat workflow",async t=>{
  const counts=setup(t),plan={planHash:"c".repeat(64),calls:[{id:"paid"},{id:"unknown"},{id:"blocked"}]};
  const saved={owner_id:scope.owner_id,actor_id:scope.actor_id,chat_id:chatId,request_id:requestId,status:"failed",checkpoints:{[evaluation.EVALUATION_PLAN_KEY]:plan}};
  const associated={owner_id:scope.owner_id,actor_id:scope.actor_id,chat_id:chatId,request_id:"assessment-request",
    assessment:{sourceRequestId:requestId,recordedAt:"2026-12-04T12:00:00Z",assessmentSha256:"d".repeat(64)}};
  const rpc=t.mock.method(admin,"getSupabaseAdminClient",()=>({rpc:async(name:string,args:Record<string,unknown>)=>{
    assert.equal(args.p_owner,scope.owner_id);
    if(name==="standalone_load_workflow")return {data:saved,error:null};
    assert.equal(name,"standalone_capability_evaluation_records");assert.equal(args.p_actor,scope.actor_id);assert.equal(args.p_source,requestId);
    return {data:[associated,{...associated,chat_id:"someone-elses-chat"}],error:null};
  }} as unknown as ReturnType<typeof admin.getSupabaseAdminClient>));
  t.mock.method(ledger,"createStandaloneLedger",()=>({lookupAttempt:async(_owner:string,_request:string,key:string)=>({attempt_key:key,
    state:key.includes("paid")?"settled":key.includes("unknown")?"uncertain":"reserved",actual_microusd:key.includes("paid")?"120":null,
    dispatched_at:key.includes("blocked")?null:"2026-12-04T12:00:00Z",usage:{inputTokens:50,outputTokens:10},provider_receipt_id:null} as unknown as LedgerAttempt),
  } as unknown as ReturnType<typeof ledger.createStandaloneLedger>));
  const response=await GET(query(requestId));assert.equal(response.status,200);const status=await response.json();
  assert.deepEqual(status.progress,{completed:0,total:3});assert.equal(status.actualMicrousd,"120");assert.equal(status.unknownCostAttempts,1);
  assert.equal(status.usage[2].disposition,"blocked_no_send");assert.equal(status.assessmentRecorded,true);assert.equal(status.assessments.length,1);
  assert.equal(status.assessments[0].requestId,"assessment-request");assert.deepEqual(counts,{providers:0,context:0,workflow:0,inference:0});
  rpc.mock.mockImplementation(()=>({rpc:async()=>({data:{...saved,chat_id:"other-chat"},error:null})} as unknown as ReturnType<typeof admin.getSupabaseAdminClient>));
  assert.equal((await GET(query(requestId))).status,403);
});

test("residual preview/run uses original owner-scoped receipts and frozen context, never current context or replacement cap",async t=>{
  const counts=setup(t),previous=process.env.INTERNAL_API_TOKEN;process.env.INTERNAL_API_TOKEN="synthetic-route-test-secret";
  t.after(()=>{if(previous===undefined)delete process.env.INTERNAL_API_TOKEN;else process.env.INTERNAL_API_TOKEN=previous;});
  const residualId="22222222-3333-5444-8444-666666666666",planHash="e".repeat(64);
  const source={owner_id:scope.owner_id,actor_id:scope.actor_id,chat_id:chatId,request_id:requestId,status:"completed",
    checkpoints:{[evaluation.EVALUATION_PLAN_KEY]:{calls:[{id:"business-cash-0"},{id:"business-cash-1"}]}}};
  const recovery={sourceRequestId:requestId,sourcePlanHash:"a".repeat(64),sourcePacketSha256:"b".repeat(64),settledMicrousd:"89874",originalLimitMicrousd:"2000000",receiptBindingsSha256:"c".repeat(64)};
  const choices=evaluation.validateEvaluationChoices({...body,requestId:residualId,spendingLimitMicrousd:"1910126"});
  const originalContext={name:"Katie",persona:"Original frozen instructions",cacheablePersona:"Original frozen cacheable instructions"};
  const fakeAttempts=[{id:"attempt-0",attempt_key:"model_evaluation_answer_business-cash-0:0"},{id:"attempt-1",attempt_key:"model_evaluation_answer_business-cash-1:0"}] as LedgerAttempt[];
  let accountingRows:{id:string}[]|null=fakeAttempts.map(({id})=>({id}));
  const countQuery={select(columns:string){assert.equal(columns,"id");return this;},
    eq(column:string,value:string){if(column==="owner_id"){assert.equal(value,scope.owner_id);return this;}
      assert.equal(column,"request_id");assert.equal(value,requestId);return this;},
    limit(value:number){assert.equal(value,3);return this;},
    returns(){return Promise.resolve({data:accountingRows,error:null});}};
  t.mock.method(admin,"getSupabaseAdminClient",()=>({rpc:async(name:string,args:Record<string,unknown>)=>{
    assert.equal(name,"standalone_load_workflow");assert.equal(args.p_owner,scope.owner_id);assert.equal(args.p_request,requestId);
    return {data:source,error:null};},from:(table:string)=>{assert.equal(table,"standalone_provider_attempts");return countQuery;}} as unknown as ReturnType<typeof admin.getSupabaseAdminClient>));
  t.mock.method(ledger,"createStandaloneLedger",()=>({lookupAttempt:async(owner:string,sourceId:string,key:string)=>{
    assert.equal(owner,scope.owner_id);assert.equal(sourceId,requestId);return fakeAttempts.find(a=>a.attempt_key===key)??null;
  }} as unknown as ReturnType<typeof ledger.createStandaloneLedger>));
  t.mock.method(evaluation,"deriveEvaluationRecovery",(saved:Record<string,unknown>,attempts:Array<LedgerAttempt|null>,count:number)=>{
    assert.deepEqual(saved,source);assert.deepEqual(attempts,fakeAttempts);assert.equal(count,2);return {choices:structuredClone(choices),context:originalContext,recovery};
  });
  t.mock.method(evaluation,"prepareEvaluationPlan",async(actual:typeof choices,ctx:typeof originalContext,_providers:unknown,_secret:unknown,binding:typeof recovery)=>{
    assert.deepEqual(actual,choices);assert.deepEqual(ctx,originalContext);assert.deepEqual(binding,recovery);
    return {requestId:residualId,planHash,blockers:[],reservedMicrousd:"100",spendingLimitMicrousd:choices.spendingLimitMicrousd,recovery,
      calls:choices.models.map(model=>({fixtureId:"casual-humor",model,inputAllowance:10,outputAllowance:10,reservedMicrousd:"50",requestHash:"d".repeat(64)}))} as unknown as evaluation.EvaluationPlan;
  });
  for(const invalid of [null,[{id:"attempt-0"}],[{id:"attempt-0"},{id:"attempt-1"},{id:"extra-attempt"}],
    [{id:"attempt-0"},{id:"different-attempt"}],[{id:"attempt-0"},{id:"attempt-0"}]]){
    accountingRows=invalid;
    const blocked=await POST(request({actorId:scope.actor_id,chatId,operation:"preview",recoverySourceRequestId:requestId}));
    assert.equal(blocked.status,400);assert.match((await blocked.json()).error,/Original evaluation accounting/);
    assert.deepEqual(counts,{providers:0,context:0,workflow:0,inference:0});
  }
  accountingRows=fakeAttempts.map(({id})=>({id}));
  const preview=await POST(request({actorId:scope.actor_id,chatId,operation:"preview",recoverySourceRequestId:requestId}));
  assert.equal(preview.status,200);const data=await preview.json();
  assert.equal(data.requestId,residualId);assert.equal(data.spendingLimitMicrousd,"1910126");assert.equal(data.calls.length,2);
  assert.deepEqual(data.recovery,recovery);assert.equal(counts.context,0);assert.equal(counts.workflow,0);assert.equal(counts.inference,0);
  const exact={actorId:scope.actor_id,chatId,operation:"run",...choices,planHash,recoverySourceRequestId:requestId};
  const wrong=await POST(request({...exact,spendingLimitMicrousd:"2000000"}));
  assert.equal(wrong.status,409);assert.equal(counts.workflow,0);assert.equal(counts.inference,0);
  const changed=await POST(request({...exact,requestId}));
  assert.equal(changed.status,409);assert.equal(counts.workflow,0);assert.equal(counts.inference,0);
  const matching=await POST(request(exact));
  assert.equal(matching.status,400);assert.match((await matching.json()).error,/No real evaluation inference/);
  assert.equal(counts.context,0);assert.equal(counts.workflow,1);assert.equal(counts.inference,1);
  t.mock.method(auth,"authorizeStandaloneCaller",async()=>{throw new Error("No verified owner session");});
  const unauthorized=await POST(request(exact));assert.equal(unauthorized.status,400);assert.equal(counts.inference,1);
});
