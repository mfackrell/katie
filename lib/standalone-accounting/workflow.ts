import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authorizeStandaloneCaller } from './auth';
import { StandaloneAccountingError } from './ledger';
import { getSupabaseAdminClient } from '@/lib/data/supabase/admin';
import { assertCronAuth } from '@/lib/runpod/durable-results';
import { runWithStandaloneAccounting, standaloneAccountingCause, standaloneFailureDetails, standaloneTechnicalBlocker } from './context';
import { canonicalJson, type JsonValue } from './estimate';

type Workflow = {owner_id:string;actor_id:string;chat_id:string;request_id:string;request_hash:string;request_body:Record<string,unknown>;status:string;lease_token:string;created_at:string;checkpoints:Record<string,unknown>;claimed?:boolean;blocked?:string;result?:{body:string;status:number;headers:[string,string][]}};
const workflowScope = new AsyncLocalStorage<{workflow:Workflow;resumed:boolean}>();
export const currentStandaloneWorkflow = () => workflowScope.getStore();
export const STANDALONE_ROUTING_CONTRACT_CHECKPOINT = 'routing-decision-contract:v1';
export type StandaloneRoutingDecisionContract = 'two-stage-v1' | 'consolidated-four-judge-v1' | 'single-round-four-judge-v2' | 'single-round-four-judge-v3' | 'single-round-four-judge-v5' | 'single-round-four-judge-v6' | 'single-round-four-judge-v7' | 'single-round-four-judge-v8' | 'single-round-four-judge-v9' | 'single-round-four-judge-v10' | 'single-round-four-judge-v11' | 'single-round-four-judge-v12' | 'single-round-four-judge-v13' | 'single-round-four-judge-v14' | 'single-round-four-judge-v15' | 'single-round-four-judge-v16' | 'single-round-four-judge-v17';

/** Preserve each saved request's classifier/judge and recovery contract, along
 * with its attempt keys, instead of reinterpreting or retransmitting paid work
 * after a deployment. The marker is server-owned workflow state, never an
 * instruction or version supplied in the user's request. */
export function standaloneRoutingDecisionContract(): StandaloneRoutingDecisionContract {
  const scope = workflowScope.getStore();
  // Direct server/unit-test routing without a persisted workflow is new work.
  if (!scope) return 'single-round-four-judge-v17';
  const value = scope.workflow.checkpoints?.[STANDALONE_ROUTING_CONTRACT_CHECKPOINT];
  if (value === 'two-stage-v1' || value === 'consolidated-four-judge-v1' || value === 'single-round-four-judge-v2' || value === 'single-round-four-judge-v3' || value === 'single-round-four-judge-v5' || value === 'single-round-four-judge-v6' || value === 'single-round-four-judge-v7' || value === 'single-round-four-judge-v8' || value === 'single-round-four-judge-v9' || value === 'single-round-four-judge-v10' || value === 'single-round-four-judge-v11' || value === 'single-round-four-judge-v12' || value === 'single-round-four-judge-v13' || value === 'single-round-four-judge-v14' || value === 'single-round-four-judge-v15' || value === 'single-round-four-judge-v16' || value === 'single-round-four-judge-v17') return value;
  throw new StandaloneAccountingError('routing_contract_unavailable',
    'The saved routing decision contract is missing or unsupported.');
}
export function workflowMessageId(label:string):string|undefined {
  const scope = workflowScope.getStore();
  if (!scope) return undefined;
  const hex=createHash('sha256').update(`${scope.workflow.owner_id}:${scope.workflow.request_id}:${label}`).digest('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
export function workflowTimestamp():string { return workflowScope.getStore()?.workflow.created_at ?? new Date().toISOString(); }
export async function cachedWorkflowValue<T>(key:string,load:()=>Promise<T>):Promise<T> {
  const scope=workflowScope.getStore();if(!scope)return load();
  if(Object.prototype.hasOwnProperty.call(scope.workflow.checkpoints??{},key))return scope.workflow.checkpoints[key] as T;
  const value=await load();
  const saved=await rpc<T>('checkpoint_workflow',{p_owner:scope.workflow.owner_id,p_request:scope.workflow.request_id,p_lease:scope.workflow.lease_token,p_key:key,p_value:value??null});
  (scope.workflow.checkpoints??={})[key]=saved;return saved;
}
async function rpc<T>(name:string,args:Record<string,unknown>):Promise<T> {
  const {data,error}=await getSupabaseAdminClient().rpc<T>(`standalone_${name}`,args);
  if(error)throw new StandaloneAccountingError('workflow_unavailable',error.message);
  return data;
}

/** Cron may resume ONLY a persisted, owner-bound Qwen job which was paused
 * because RunPod was still processing. It cannot create work, approve spending,
 * change the request, or bypass the original actor/chat authorization. */
async function verifiedCronQwenOwner(actorId:string,chatId:string,requestId:string):Promise<string> {
  // The original ledger tables are intentionally not selectable by service_role.
  // Keep the existing cron bearer check in executeStandaloneWorkflow, and use
  // only the narrow security-definer lookup for a paused, accepted Qwen job.
  const {data:ownerId,error}=await getSupabaseAdminClient().rpc<string|null>(
    'standalone_verified_cron_qwen_owner',
    {p_actor:actorId,p_chat:chatId,p_request:requestId},
  );
  if(error||!ownerId)
    throw new StandaloneAccountingError('resume_denied','No paused Qwen workflow is eligible for automatic continuation.');
  return ownerId;
}

/** Persist original user input before any paid preparation. Each resume runs under
 * a fenced lease; completed provider responses replay from the attempt ledger. */
export async function executeStandaloneWorkflow(request:NextRequest,payload:Record<string,unknown>,execute:(request:NextRequest)=>Promise<Response>):Promise<Response> {
  return executeScopedStandaloneWorkflow(request,payload,execute);
}

/**
 * Private server-only entry for an already claimed reaction job. The owner
 * derives from the durable job and active actor/chat binding, not a request
 * header or a synthetic browser credential. All normal workflow admission,
 * durable attempt identity and security checks remain mandatory; finance is reporting-only.
 */
export async function executeVerifiedReactionReplyWorkflow(
  request:NextRequest,payload:Record<string,unknown>,
  execute:(request:NextRequest)=>Promise<Response>,jobId:number,
):Promise<Response> {
  const actorId=String(payload.actorId??''),chatId=String(payload.chatId??'');
  const requestId=request.headers.get('x-request-id')?.trim()??'';
  if(!Number.isSafeInteger(jobId)||jobId<=0||
      !/^[0-9a-f-]{36}$/i.test(actorId)||!/^[0-9a-f-]{36}$/i.test(chatId)||
      !/^[0-9a-f-]{36}$/i.test(requestId))
    throw new StandaloneAccountingError('reaction_authorization_denied','Invalid internal reaction request identity.');
  const {data:ownerId,error}=await getSupabaseAdminClient().rpc<string>(
    'standalone_verified_reaction_reply_owner',
    {p_job:jobId,p_actor:actorId,p_chat:chatId,p_request:requestId},
  );
  if(error||!ownerId)
    throw new StandaloneAccountingError('reaction_authorization_denied','No verified owner-bound reaction reply is eligible.');
  return executeScopedStandaloneWorkflow(request,payload,execute,ownerId);
}

async function executeScopedStandaloneWorkflow(
  request:NextRequest,payload:Record<string,unknown>,
  execute:(request:NextRequest)=>Promise<Response>,verifiedReactionOwner?:string,
):Promise<Response> {
  const actorId=String(payload.actorId??''),chatId=String(payload.chatId??'');
  const requestId=request.headers.get('x-request-id')?.trim();
  if(!requestId||!/^[A-Za-z0-9._:-]{1,128}$/.test(requestId))throw new StandaloneAccountingError('request_id_required','A stable original request ID is required before paid processing.');
  const resumed=payload.standaloneResume===true;
  const ownerId=verifiedReactionOwner
    ? verifiedReactionOwner
    : resumed&&assertCronAuth(request)
      ? await verifiedCronQwenOwner(actorId,chatId,requestId)
      : await authorizeStandaloneCaller(request,actorId,chatId);
  // A non-resume retry may reclaim an expired lease, so the browser resume flag
  // alone cannot distinguish new work from an older saved provider contract.
  // Reuse the existing owner-scoped loader; the fenced claim below remains the
  // authority for identity, original body/hash, cancellation and execution.
  const priorWorkflow=await rpc<Workflow|null>('load_workflow',{p_owner:ownerId,p_request:requestId});
  if(resumed) {
    const saved=priorWorkflow;
    if(!saved||saved.actor_id!==actorId||saved.chat_id!==chatId)throw new StandaloneAccountingError('resume_denied','Saved request not found for this owner and conversation.');
    payload=saved.request_body;
  }
  const hash=createHash('sha256').update(canonicalJson(payload as JsonValue)).digest('hex');
  const workflow=await rpc<Workflow>('claim_workflow',{p_owner:ownerId,p_actor:actorId,p_chat:chatId,p_request:requestId,p_hash:hash,p_body:payload,p_resume:resumed});
  if(!workflow.claimed) {
    if(workflow.status==='completed'&&workflow.result)return new Response(workflow.result.body,{status:workflow.result.status,headers:workflow.result.headers});
    return NextResponse.json({status:workflow.blocked??workflow.status,requestId,error:workflow.blocked==='approval_required'?'Approval required. Review the saved provider attempt in Usage.':workflow.blocked},{status:202});
  }
  const finish=async(status:'paused'|'completed'|'failed',result?:Workflow['result'],error?:string)=>rpc<Workflow>('finish_workflow',{p_owner:ownerId,p_request:requestId,p_lease:workflow.lease_token,p_status:status,p_result:result??null,p_error:error??null});
  const headers=new Headers(request.headers);headers.set('content-type','application/json');
  const original=new NextRequest(request.url,{method:'POST',headers,body:JSON.stringify(payload),signal:request.signal});
  try {
    return await workflowScope.run({workflow,resumed},()=>runWithStandaloneAccounting({userId:ownerId,actorId,chatId,requestId,resumed,signal:request.signal,activity:'chat',reason:'Original standalone user request'},async()=>{
      await cachedWorkflowValue<StandaloneRoutingDecisionContract>(STANDALONE_ROUTING_CONTRACT_CHECKPOINT,
        async()=>priorWorkflow ? 'two-stage-v1' : 'single-round-four-judge-v17');
      // Validate even a pre-existing marker before any application/provider
      // work. An unknown version must never silently choose a paid pipeline.
      standaloneRoutingDecisionContract();
      const response=await execute(original);
      // Consume in the originating scope even after HTTP return. The durable
      // result also makes reconnects independent of browser memory.
      const reader=response.body?.getReader();
      if(!reader) {await finish(response.ok?'completed':'failed');return response;}
      const ndjson=response.headers.get('content-type')?.includes('ndjson')??false;
      const chunks:Uint8Array[]=[];let byteLength=0;
      const record=(chunk:Uint8Array)=>{chunks.push(chunk);byteLength+=chunk.byteLength;};
      const collected=()=>{const bytes=new Uint8Array(byteLength);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}return bytes;};
      const settle=async(bytes:Uint8Array)=>{
        const body=new TextDecoder().decode(bytes);
        const events=ndjson ? body.split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}}) : [];
        let jsonError:unknown;try{jsonError=JSON.parse(body);}catch{/* Streaming body is parsed above. */}
        const technicalEvent=[...events,...(jsonError&&typeof jsonError==='object'?[jsonError]:[])].find(event=>
          (['accounting_pause','error','reasoning_error'].includes(event.type)||event.error)&&standaloneTechnicalBlocker(event.code));
        // Unsupported image-generation billing is not an approval the owner can grant.
        // The chat route emits a saved reasoning_error; finalize it as a failure.
        const terminalImageBilling=events.find(event=>event.type==='reasoning_error'&&event.code==='standalone_unsupported_billing');
        const technical=Boolean(technicalEvent||terminalImageBilling);
        const paused=!technical&&/"code":"standalone_runpod_in_progress"/.test(body);
        const executionFailure=events.find(event=>event.type==='error'||event.type==='reasoning_error');
        const failureMessage=(technicalEvent||terminalImageBilling) ? String((technicalEvent||terminalImageBilling).code)+': '+String((technicalEvent||terminalImageBilling).message??(technicalEvent||terminalImageBilling).error??'Image generation unavailable.').slice(0,1800) : executionFailure ? String(executionFailure.message??executionFailure.error??'Saved request execution failed.') : undefined;
        const result={body,status:response.status,headers:Array.from(response.headers.entries())};
        const finished=await finish(paused?'paused':response.ok&&!executionFailure&&!technical?'completed':'failed',result,failureMessage);
        if(finished.status==='paused'&&!paused&&!executionFailure&&!technical)
          return {type:'processing_update',stage:'recovery',requestId,message:'Saved provider work requires technical recovery; accounting does not authorize it.'};
        return null;
      };

      if(ndjson){
        // Do not wait for the entire standalone workflow before returning HTTP.
        // Forward bytes as generated while retaining an exact durable replay
        // and completing the accounting lease before the stream is closed.
        let disconnected=false;
        const passthrough=new ReadableStream<Uint8Array>({
          start(controller){
            void (async()=>{
              try{
                while(true){
                  const {value,done}=await reader.read();
                  if(done)break;
                  if(value){record(value);if(!disconnected)controller.enqueue(value);}
                }
                // The answer may already be visible in chat. Settlement must
                // remain mandatory, but its status is not a reason to hold the
                // saved answer in a temporary streaming bubble.
                if(!disconnected)controller.enqueue(new TextEncoder().encode(JSON.stringify({
                  type:'processing_update',stage:'accounting',message:'Finalizing the saved request and accounting.'
                })+'\n'));
                const notice=await settle(collected());
                if(notice&&!disconnected)controller.enqueue(new TextEncoder().encode(JSON.stringify(notice)+'\n'));
                if(!disconnected)controller.close();
              }catch(error){
                // A stream read or settlement failure must not silently count
                // as completed work or abandon an owner-fenced workflow.
                try{await finish('failed',undefined,standaloneFailureDetails(error));}
                catch(finishError){console.error('[Standalone Workflow] Failed to record stream failure',finishError);}
                if(!disconnected)controller.error(error);
              }
            })();
          },
          // A browser disconnect never cancels the source: paid generation
          // must reach its saved accounting/replay checkpoint.
          cancel(){disconnected=true;}
        });
        const headers=new Headers(response.headers);
        headers.set('Cache-Control','no-cache, no-transform');
        headers.set('X-Accel-Buffering','no');
        headers.delete('Content-Length');
        return new Response(passthrough,{status:response.status,headers});
      }

      while(true){const {value,done}=await reader.read();if(done)break;if(value)record(value);}
      const bytes=collected();
      const notice=await settle(bytes);
      if(notice)return NextResponse.json(notice,{status:402});
      return new Response(bytes,{status:response.status,headers:response.headers});
    }));
  } catch(error) {
    const cause=standaloneAccountingCause(error);
    const recoverable=cause?.code==='standalone_runpod_in_progress' ||
      cause?.code==='standalone_outcome_unknown';
    error=cause??error;
    const finished=await finish(recoverable?'paused':'failed',undefined,standaloneFailureDetails(error));
    // A pre-stream routing timeout can pause the durable workflow after the chat
    // receipt was claimed. Do not strand chat_requests in "processing" forever:
    // a verified standaloneResume may reclaim this receipt from the same workflow.
    if (standaloneAccountingCause(error)?.code === 'standalone_outcome_unknown' &&
        new URL(request.url).pathname === '/api/chat') {
      try {
        const {error: chatError}=await getSupabaseAdminClient().from('chat_requests')
          .eq('request_id',requestId).eq('actor_id',actorId).eq('chat_id',chatId).eq('status','processing')
          .update({status:'failed',error_message:'The saved request paused after a provider timeout. Resume the original request once its provider receipt is available; do not send a new request.',updated_at:new Date().toISOString()});
        if(chatError) console.warn('[Standalone Workflow] Unable to finalize paused chat receipt',{requestId,reason:chatError.message});
      } catch (chatError) {
        console.warn('[Standalone Workflow] Unable to finalize paused chat receipt',{requestId,reason:chatError instanceof Error?chatError.message:String(chatError)});
      }
    }
    if(finished.status==='paused'&&!recoverable)throw Object.assign(new StandaloneAccountingError('pending_attempt',`Saved request requires technical recovery: ${standaloneFailureDetails(error)}.`),{cause:error});
    throw error;
  }
}
