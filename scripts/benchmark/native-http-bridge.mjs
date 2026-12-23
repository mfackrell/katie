import {createNativeReasoningProvenance,nativeAdmissionDiagnostic} from './native-request-admission.mjs';
import {createServer} from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import {forwardAuthorizedModelRequest} from './authenticated-native-gateway.mjs';
import {assertNativeRequestTools} from './shared-native-policy.mjs';

// Fixed classifications only: never pass database messages, request content or
// credentials to the child or a recovery decision. Every bridge failure is fatal
// to automatic phase recovery; an HTTP denial is not a child interruption.
export function nativeGatewayFailureClass(error){
 const code=error?.message;
 if(['GATEWAY_EXECUTION_STOPPED','GATEWAY_TOKEN_INVALID'].includes(code))return 'authorization';
 if(['GATEWAY_AUTHORITY_UNREADABLE','GATEWAY_RESERVATION_UNANSWERED'].includes(code))return 'authority-unreadable';
 if(['GATEWAY_ADMISSION_DENIED','GATEWAY_REQUEST_EXCEEDS_GRANT','GATEWAY_OUTPUT_LIMIT_DENIED'].includes(code))return 'admission';
 if(code==='GATEWAY_PHASE_BUDGET_EXHAUSTED')return 'plan-exhausted';
 if(code==='GATEWAY_UNBOUNDED_INPUT_DENIED'||code==='BODY_TOO_LARGE'||error instanceof SyntaxError)return 'request-schema';
 if(code==='GATEWAY_UPSTREAM_UNCERTAIN')return 'upstream-uncertain';
 return 'gateway-failure';
}
// A writing round that has used its model requests ends like any finished turn. The bridge
// answers the next request itself: no provider is called, nothing is reserved or charged, and
// the cap on provider calls holds exactly. The work done so far is committed and verified by
// the lifecycle, and the plan's next round continues from it.
export const NATIVE_ROUND_END_NOTICE='Platform notice: this round has used all of its model requests, so no further command can run in it. The files changed so far are kept and are verified next.';
export function nativeRoundEndReply(model){
 const item={id:'msg_katie_round_end',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:NATIVE_ROUND_END_NOTICE,annotations:[],logprobs:[]}]};
 const response={id:'katie-round-end',object:'response',created_at:Math.floor(Date.now()/1000),model:typeof model==='string'?model.slice(0,120):'',status:'completed',output:[item],
  usage:{input_tokens:0,output_tokens:0,total_tokens:0}};
 const events=[['response.created',{type:'response.created',response:{...response,status:'in_progress',output:[]}}],
  ['response.output_item.added',{type:'response.output_item.added',output_index:0,item}],['response.output_item.done',{type:'response.output_item.done',output_index:0,item}],
  ['response.completed',{type:'response.completed',response}]];
 return {contentType:'text/event-stream',body:events.map(([event,data])=>'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n').join('')+'data: [DONE]\n\n'};
}
export function nativeChildInterruptionRetryable(outcome,gatewayFailure){
 return !gatewayFailure&&outcome?.code===null&&['SIGKILL','SIGHUP'].includes(outcome?.signal);
}

// Runs in the trusted execution host, outside the agent's mount namespace.
// The caller must supply a server-owned grant and DB client. This bridge
// deliberately does not forward model requests unless all dependencies exist.
export function createNativeHttpBridge({db,grantToken,trialId,executionEpoch,
 providerNamespace,upperTokens,upstream,recordReceipt,clientToken,fullMission=false,developerProjectId=null,task4a=false,successorEnvelope=null,onFailure=()=>{},phaseBudget=null,requireInputCount=false,beforeRequest=()=>{},providerExecutionForward,imageProvenance,roundEnd=()=>false}){
 if((!providerExecutionForward&&(!db||!grantToken||(!trialId&&!developerProjectId)||(trialId&&developerProjectId)||!upstream||!recordReceipt))||
    typeof clientToken!=='string'||clientToken.length<12)
  throw Error('NATIVE_GATEWAY_NOT_CONFIGURED');
 const reasoningProvenance=createNativeReasoningProvenance({usageOptional:Boolean(providerExecutionForward)});
 return createServer(async(req,res)=>{
  if(req.method!=='POST'||req.url!=='/v1/responses'){
   res.writeHead(404);res.end();return;
  }
  const provided=req.headers.authorization;
  const expected=Buffer.from(createHash('sha256').update(clientToken).digest());
  const received=typeof provided==='string'&&provided.startsWith('Bearer ')
   ?Buffer.from(createHash('sha256').update(provided.slice(7)).digest()):Buffer.alloc(32);
  if(!timingSafeEqual(expected,received)){
   onFailure('authorization');
   res.writeHead(401,{'cache-control':'no-store'});res.end();return;
  }
  let body=null;
  try{
   let raw='';
   for await(const chunk of req){
    raw+=chunk;
    if(raw.length>2_000_000)throw Error('BODY_TOO_LARGE');
   }
   body=JSON.parse(raw);
   assertNativeRequestTools(body);
   // Preserve completed tool writes BEFORE admission can reject the next call.
   // This callback has no authority to reserve tokens or issue execution grants.
   await beforeRequest();
   const result=providerExecutionForward?await providerExecutionForward(body,reasoningProvenance):await forwardAuthorizedModelRequest({
    db,grantToken,trialId,developerProjectId,task4a,executionEpoch,model:body.model,
    requestBody:body,upperTokens,successorEnvelope,upstream,providerNamespace,recordReceipt,reasoningProvenance,imageProvenance,
    fullMission:typeof fullMission==='function'?fullMission():fullMission,requireInputCount,phaseBudget
   });
   if(!result||typeof result.body!=='string')throw Error('UPSTREAM_RESPONSE_INVALID');
   res.writeHead(200,{'content-type':result.contentType||'application/json',
    'cache-control':'no-store'});
   res.end(result.body);
  }catch(error){
   // Only the per-round budget of a streamed request, and only where the host says the
   // round may end this way (a writing phase of a plan-governed run).
   if(error?.message==='GATEWAY_PHASE_BUDGET_EXHAUSTED'&&body?.stream===true&&roundEnd()===true){
    const reply=nativeRoundEndReply(body.model);
    if(process.env.KATIE_BENCHMARK_GATEWAY_DIAGNOSTICS==='enabled')console.error('NATIVE_GATEWAY_ROUND_END');
    res.writeHead(200,{'content-type':reply.contentType,'cache-control':'no-store'});
    res.end(reply.body);return;
   }
   onFailure(nativeGatewayFailureClass(error));
   if(process.env.KATIE_BENCHMARK_GATEWAY_DIAGNOSTICS==='enabled'){
    const code=String(error?.message||'UNKNOWN');
    if(/^NATIVE_|^GATEWAY_/.test(code))console.error('NATIVE_GATEWAY_DENIAL_CODE',code.slice(0,120));
    const diagnostic=nativeAdmissionDiagnostic(error);
    if(diagnostic)console.error('NATIVE_GATEWAY_ADMISSION_DIAGNOSTIC',JSON.stringify(diagnostic));
   }
   res.writeHead(403,{'content-type':'application/json','cache-control':'no-store'});
   res.end(JSON.stringify({error:{message:'GATEWAY_REQUEST_DENIED'}}));
  }
 });
}
