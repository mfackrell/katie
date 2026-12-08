import { NextRequest,NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import maintenanceManifest from "@/config/model-capability-outcomes.json";
import { authorizeStandaloneCaller } from "@/lib/standalone-accounting/auth";
import { runWithStandaloneAccounting } from "@/lib/standalone-accounting/context";
import { executeStandaloneWorkflow,cachedWorkflowValue } from "@/lib/standalone-accounting/workflow";
import { createStandaloneLedger } from "@/lib/standalone-accounting/ledger";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { getAvailableProviders } from "@/lib/providers";
import { filterProvidersBySharedHealth } from "@/lib/router/provider-health";
import { getRoutingRegistryByProvider } from "@/lib/models/registry";
import { assembleContext } from "@/lib/memory/assemble-context";
import {
  KATIE_EVALUATION_FIXTURES,EVALUATION_PLAN_KEY,EVALUATION_RESULTS_KEY,EVALUATION_ASSESSMENT_KEY,
  validateEvaluationChoices,prepareEvaluationPlan,publicEvaluationPreview,runControlledEvaluation,
  validateEvaluationAssessment,assessmentRequestId,evaluationDigest,isEvaluationHash,
  summarizeEvaluationAttempts,deriveEvaluationRecovery,type EvaluationPlan,type EvaluationResult,
} from "@/lib/models/capability-evaluation";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"cache-control":"no-store"}});
async function ownerScope(request:NextRequest,actorId:unknown,chatId:unknown){
  if(typeof actorId!=="string"||typeof chatId!=="string")throw new Error("Evaluation actor and conversation are required");
  const ownerId=await authorizeStandaloneCaller(request,actorId,chatId);
  if(!maintenanceManifest.maintenance.scopes.some(scope=>scope.owner_id===ownerId&&scope.actor_id===actorId))throw new Error("Evaluation access denied for this owner/actor");
  return {ownerId,actorId,chatId};
}
async function eligibleConfiguration(){
  const configured=getAvailableProviders(),health=await filterProvidersBySharedHealth(configured);
  if(!health.available)throw new Error("Provider health is unavailable");
  const registry=await getRoutingRegistryByProvider(health.providers);
  const models=[...registry.values()].flat().filter(row=>["verified","restricted"].includes(row.routing_eligibility)&&row.supports_text===true)
    .map(row=>({provider:row.provider_name,modelId:row.model_id,label:`${row.provider_name}: ${row.model_id}`}));
  return {providers:health.providers,models};
}
async function loadScopedWorkflow(ownerId:string,actorId:string,chatId:string,requestId:string){
  const result=await getSupabaseAdminClient().rpc("standalone_load_workflow",{p_owner:ownerId,p_request:requestId});
  if(result.error)throw new Error("Evaluation workflow unavailable");
  const workflow=object(result.data);
  if(workflow.owner_id!==ownerId||workflow.actor_id!==actorId||workflow.chat_id!==chatId||workflow.request_id!==requestId)throw new Error("Evaluation workflow not found for this owner and conversation");
  return workflow;
}
async function recoveryFor(scope:{ownerId:string;actorId:string;chatId:string},sourceRequestId:string){
  const source=await loadScopedWorkflow(scope.ownerId,scope.actorId,scope.chatId,sourceRequestId);
  const plan=object(object(source.checkpoints)[EVALUATION_PLAN_KEY]) as unknown as EvaluationPlan;
  if(!Array.isArray(plan.calls)||plan.calls.length<2||plan.calls.length>28)throw new Error("Invalid original evaluation plan");
  const client=getSupabaseAdminClient(),ledger=createStandaloneLedger();
  // The existing PostgREST client returns rows, not SDK count metadata.
  // Fetch one sentinel beyond the maximum expected count to detect extra attempts.
  const [rows,attempts]=await Promise.all([
    client.from("standalone_provider_attempts").select("id").eq("owner_id",scope.ownerId).eq("request_id",sourceRequestId).limit(plan.calls.length+1).returns<{id:string}>(),
    Promise.all(plan.calls.map(call=>ledger.lookupAttempt(scope.ownerId,sourceRequestId,"model_evaluation_answer_"+call.id+":0"))),
  ]);
  if(rows.error||!Array.isArray(rows.data))throw new Error("Original evaluation accounting unavailable");
  const rowIds=new Set(rows.data.map(row=>row?.id));
  if(rows.data.length!==plan.calls.length||rowIds.size!==plan.calls.length||
    attempts.some(attempt=>!attempt||typeof attempt.id!=="string"||!rowIds.has(attempt.id)))
    throw new Error("Original evaluation accounting changed; no call was authorized");
  return deriveEvaluationRecovery(source,attempts,rows.data.length);
}
function workflowRequest(request:NextRequest,requestId:string,body:Record<string,unknown>){
  const headers=new Headers(request.headers);headers.set("x-request-id",requestId);headers.set("content-type","application/json");
  return new NextRequest(request.url,{method:"POST",headers,body:JSON.stringify(body),signal:request.signal});
}
async function executionStatus(workflow:Record<string,unknown>){
  const checkpoints=object(workflow.checkpoints),plan=object(checkpoints[EVALUATION_PLAN_KEY]) as unknown as EvaluationPlan;
  const result=checkpoints[EVALUATION_RESULTS_KEY] as EvaluationResult|undefined;
  const answers=Object.entries(checkpoints).filter(([key])=>key.startsWith("capability-evaluation-answer:")).map(([,value])=>object(value));
  // Include settled charges even when response verification failed before an
  // answer checkpoint. Unknown/uncertain charges are displayed as unknown.
  const ledger=createStandaloneLedger();
  const attempts=Array.isArray(plan.calls)?await Promise.all(plan.calls.map(call=>ledger.lookupAttempt(String(workflow.owner_id),String(workflow.request_id),`model_evaluation_answer_${call.id}:0`))):[];
  const usage=summarizeEvaluationAttempts(attempts);
  const associated=await getSupabaseAdminClient().rpc("standalone_capability_evaluation_records",{
    p_owner:workflow.owner_id,p_actor:workflow.actor_id,p_source:workflow.request_id});
  const assessments=Array.isArray(associated.data)?associated.data.map(object).filter(row=>
    row.owner_id===workflow.owner_id&&row.actor_id===workflow.actor_id&&row.chat_id===workflow.chat_id&&
    object(row.assessment).sourceRequestId===workflow.request_id).map(row=>({requestId:row.request_id,...object(row.assessment)})):[];
  return {requestId:workflow.request_id,status:workflow.status,planHash:plan.planHash??null,progress:{completed:answers.length,total:plan.calls?.length??0},
    ...usage,assessments,assessmentRecorded:assessments.length>0,
    ...(associated.error?{assessmentStatus:"unavailable; saved assessments could not be checked"}:{}),
    ...(result?.version==="katie-evaluation-results-v1"?{packet:result.packet,packetSha256:result.packet.packetSha256,
      measurements:result.answers.map(answer=>({answerId:answer.answerId,inputTokens:answer.inputTokens,outputTokens:answer.outputTokens,
        actualMicrousd:answer.actualMicrousd,providerElapsedMs:answer.providerElapsedMs,executionElapsedMs:answer.executionElapsedMs,
        measurementScope:"controlled provider call; not submission-to-visible conversational response time"}))}:{}),
    ...(checkpoints[EVALUATION_ASSESSMENT_KEY]?{assessmentRecorded:true,assessment:checkpoints[EVALUATION_ASSESSMENT_KEY]}:{}),
    ...(typeof workflow.error==="string"?{error:workflow.error}: {})};
}

export async function GET(request:NextRequest){
  try{
    const {ownerId,actorId,chatId}=await ownerScope(request,request.nextUrl.searchParams.get("actorId"),request.nextUrl.searchParams.get("chatId"));
    const requestId=request.nextUrl.searchParams.get("requestId");
    if(requestId)return json(await executionStatus(await loadScopedWorkflow(ownerId,actorId,chatId,requestId)));
    const [config,available]=await Promise.all([createStandaloneLedger().readConfiguration(ownerId),eligibleConfiguration()]);
    return json({models:available.models,fixtures:KATIE_EVALUATION_FIXTURES.map(fixture=>({id:fixture.id,label:fixture.label})),
      maxSpendingMicrousd:config?.request_limit_microusd??null,
      note:"Paid experiments require an explicit conservative aggregate quote. Existing ordinary accounting remains reporting-only."});
  }catch(error){return json({error:error instanceof Error?error.message:"Evaluation access unavailable"},403);}
}

export async function POST(request:NextRequest){
  try{
    const raw=object(await request.json()),scope=await ownerScope(request,raw.actorId,raw.chatId);
    if(raw.operation==="assess"){
      if(typeof raw.sourceRequestId!=="string"||!isEvaluationHash(raw.packetSha256))return json({error:"Assessment source packet required"},400);
      const source=await loadScopedWorkflow(scope.ownerId,scope.actorId,scope.chatId,raw.sourceRequestId),checkpoints=object(source.checkpoints);
      const result=checkpoints[EVALUATION_RESULTS_KEY] as EvaluationResult|undefined;
      if(source.status!=="completed"||result?.version!=="katie-evaluation-results-v1")return json({error:"A completed receipt-backed evaluation is required before assessment"},409);
      const assessment=validateEvaluationAssessment(raw,result),requestId=assessmentRequestId(scope.ownerId,assessment);
      const body={actorId:scope.actorId,chatId:scope.chatId,operation:"assess",assessment,sourceRequestId:raw.sourceRequestId};
      return await executeStandaloneWorkflow(workflowRequest(request,requestId,body),body,async()=>{
        const saved=await cachedWorkflowValue(EVALUATION_ASSESSMENT_KEY,async()=>({assessment,assessmentSha256:evaluationDigest(assessment),
          ownerId:scope.ownerId,actorId:scope.actorId,chatId:scope.chatId,sourceRequestId:raw.sourceRequestId,recordedAt:new Date().toISOString(),
          provenance:"Owner-submitted provider-blind checklist. Assessor identity/independence is declared by the owner, not automatically authenticated as an external model receipt."}));
        return json({requestId,status:"completed",assessmentRecorded:true,assessmentSha256:saved.assessmentSha256,
          note:"Recorded without inference. Existing background registry maintenance re-verifies source receipts before updating scoped ratings."});
      });
    }
    if(raw.operation!=="preview"&&raw.operation!=="run")return json({error:"Use preview, run or assess"},400);
    const recovering=raw.recoverySourceRequestId!==undefined;
    if(recovering&&(typeof raw.recoverySourceRequestId!=="string"||!raw.recoverySourceRequestId))return json({error:"Original evaluation request required"},400);
    const residual=recovering?await recoveryFor(scope,String(raw.recoverySourceRequestId)):null;
    const choices=residual?.choices??validateEvaluationChoices(raw),requestId=choices.requestId??randomUUID();choices.requestId=requestId;
    if(residual&&raw.operation==="run"){
      const submitted=validateEvaluationChoices(raw);
      if(evaluationDigest(submitted)!==evaluationDigest(choices))return json({error:"Residual run changed its exact request, models, missing fixtures or remaining limit"},409);
    }
    const available=await eligibleConfiguration();
    if(choices.models.some(model=>!available.models.some(candidate=>candidate.provider===model.provider&&candidate.modelId===model.modelId)))return json({error:"Every exact model must remain eligible and its provider available"},409);
    const secret=process.env.INTERNAL_API_TOKEN??process.env.SUPABASE_SERVICE_ROLE_KEY;
    if(!secret)throw new Error("Evaluation blinding secret unavailable");
    if(raw.operation==="preview"){
      const context=residual?.context??await assembleContext(scope.actorId,scope.chatId);
      const plan=await runWithStandaloneAccounting({userId:scope.ownerId,actorId:scope.actorId,chatId:scope.chatId,requestId},()=>prepareEvaluationPlan(choices,context,available.providers,secret,residual?.recovery));
      return json(publicEvaluationPreview(plan));
    }
    if(!raw.requestId||!isEvaluationHash(raw.planHash))return json({error:"Run requires the preview's exact requestId and planHash"},400);
    const body={actorId:scope.actorId,chatId:scope.chatId,operation:"run",...choices,planHash:raw.planHash,...(residual?{recoverySourceRequestId:residual.recovery.sourceRequestId}:{})};
    return await executeStandaloneWorkflow(workflowRequest(request,requestId,body),body,async()=>{
      const plan=await cachedWorkflowValue(EVALUATION_PLAN_KEY,async()=>{
        const context=residual?.context??await assembleContext(scope.actorId,scope.chatId),prepared=await prepareEvaluationPlan(choices,context,available.providers,secret,residual?.recovery);
        if(prepared.planHash!==raw.planHash||prepared.blockers.length)throw new Error("Preview changed or quote is blocked; no paid evaluation call was sent. Preview again.");
        return prepared;
      });
      if(plan.planHash!==raw.planHash)throw new Error("Saved evaluation plan does not match this request");
      const result=await runControlledEvaluation(plan,available.providers);
      return json({requestId,status:"completed",planHash:plan.planHash,actualMicrousd:result.actualMicrousd,packet:result.packet,
        packetSha256:result.packet.packetSha256,measurements:result.answers.map(answer=>({answerId:answer.answerId,inputTokens:answer.inputTokens,
          outputTokens:answer.outputTokens,actualMicrousd:answer.actualMicrousd,providerElapsedMs:answer.providerElapsedMs,executionElapsedMs:answer.executionElapsedMs}))});
    });
  }catch(error){return json({error:error instanceof Error?error.message:"Evaluation unavailable"},400);}
}
