import {createNativeReasoningProvenance,nativeAdmissionDiagnostic} from './native-request-admission.mjs';
import {createServer} from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import {forwardAuthorizedModelRequest} from './authenticated-native-gateway.mjs';
import {assertNativeRequestTools,NATIVE_ROUND_END_NOTICE,NATIVE_REPLY_CUT_NOTICE,NATIVE_CONVERSATION_FULL_NOTICE,NATIVE_PICTURE_NOTICE,NATIVE_OUTPUT_LEFT_OUT_NOTICE,NATIVE_REPEATED_OUTPUT_NOTICE} from './shared-native-policy.mjs';
import {providerCreditExhausted} from './native-run-policy.mjs';
import {NATIVE_CONVERSATION_FULL_NEW_SESSION} from './shared-native-phase.mjs';
export {NATIVE_ROUND_END_NOTICE};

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
 if(code==='GATEWAY_UPSTREAM_UNCERTAIN')return providerCreditExhausted(error.cause?.providerCode)?'provider-credit':'upstream-uncertain';
 return 'gateway-failure';
}
// A writing round that has used its model requests ends like any finished turn. The bridge
// answers the next request itself: no provider is called, nothing is reserved or charged, and
// the cap on provider calls holds exactly. The work done so far is committed and verified by
// the lifecycle, and the plan's next round continues from it.
export const nativeRoundEndReply=model=>nativeNoticeReply(model,NATIVE_ROUND_END_NOTICE,'round_end');
// Any notice of the platform: a complete reply that asks for no command, so the turn ends. `inputTokens` is what the
// conversation holds when the platform knows it; the SDK plans its summaries with it.
export function nativeNoticeReply(model,text,name,inputTokens=0){
 const item={id:'msg_katie_'+name,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[],logprobs:[]}]};
 const response={id:'katie-'+name.replaceAll('_','-'),object:'response',created_at:Math.floor(Date.now()/1000),model:typeof model==='string'?model.slice(0,120):'',status:'completed',output:[item],
  usage:{input_tokens:inputTokens,output_tokens:0,total_tokens:inputTokens}};
 const events=[['response.created',{type:'response.created',response:{...response,status:'in_progress',output:[]}}],
  ['response.output_item.added',{type:'response.output_item.added',output_index:0,item}],['response.output_item.done',{type:'response.output_item.done',output_index:0,item}],
  ['response.completed',{type:'response.completed',response}]];
 return {contentType:'text/event-stream',body:events.map(([event,data])=>'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n').join('')+'data: [DONE]\n\n'};
}
// The provider answered with a server error, or its answer broke off. What such a request used is unknown, so it keeps its
// reservation and is never sent again. The same holds when the database did not answer a reservation; when it did not say
// whether the grant is live, nothing was asked yet. A reply that took too long and a run that was stopped are not meant here,
// nor is an account that cannot pay: it gives the same answer to every new request.
export function nativeRequestUnanswered(error){
 const asked=error?.message==='GATEWAY_UPSTREAM_UNCERTAIN',cause=asked?error.cause:error;
 if(providerCreditExhausted(cause?.providerCode))return false;
 return /^GATEWAY_(?:PROVIDER_HTTP_5\d\d|AUTHORITATIVE_RECEIPT_MISSING|AUTHORITY_UNREADABLE|RESERVATION_UNANSWERED)$/.test(cause?.message)||asked&&typeof cause?.code==='string'&&/^E(?!RR_)[A-Z_]+$/.test(cause.code);
}
// A request without tools is the SDK's own: it asks for a summary of a long conversation, and whatever answers it is all
// that the session knows afterwards. A notice would become that memory, and the phase would never see it. When there is
// too much to summarize, the outputs of the oldest commands are left out. Where that is not enough, the SDK gets the
// provider's own error for it: it leaves out the beginning of the conversation and asks again.
const asksForSummary=body=>!body?.tools?.length;
const tooLong=error=>error?.message==='GATEWAY_REQUEST_EXCEEDS_GRANT'||error?.requestTooLarge===true;
const isOutput=item=>['function_call_output','custom_tool_call_output'].includes(item?.type);
const withoutOldestOutput=body=>{
 const oldest=Array.isArray(body?.input)?body.input.findIndex(item=>isOutput(item)&&JSON.stringify(item.output).length>JSON.stringify(NATIVE_OUTPUT_LEFT_OUT_NOTICE).length):-1;
 return oldest<0?null:{...body,input:body.input.map((item,index)=>index===oldest?{...item,output:NATIVE_OUTPUT_LEFT_OUT_NOTICE}:item)};
};
// The SDK keeps the last message of the answer as its summary. Without one (reasoning only, a refusal, a call), it takes the
// last thing that the model had said before, and with it every fact would be gone without a word about where the work is.
const holdsMessage=body=>body.split('\n').some(line=>{
 let event;try{event=line.startsWith('data: {')?JSON.parse(line.slice(6)):null;}catch{return false;}
 return event?.type==='response.output_item.done'&&event.item?.type==='message'&&Array.isArray(event.item.content)&&event.item.content.some(part=>part?.type==='output_text'&&part.text?.trim());
});
function nativeTooLongReply(model){
 const response={id:'katie-too-long',object:'response',created_at:Math.floor(Date.now()/1000),model:typeof model==='string'?model.slice(0,120):'',status:'failed',output:[],
  error:{code:'context_length_exceeded',message:'The conversation is longer than one request may be.'}};
 return {contentType:'text/event-stream',body:'event: response.failed\ndata: '+JSON.stringify({type:'response.failed',response})+'\n\n'};
}
// The SDK offers a tool that opens a picture and cannot leave it out. What it opened stands in every later request of the
// session, so a denial would end the round for one look at a file.
const withoutOpenedPictures=body=>!Array.isArray(body?.input)?body:{...body,input:body.input.map(item=>
 ['function_call_output','custom_tool_call_output'].includes(item?.type)&&Array.isArray(item.output)&&item.output.some(part=>part?.type==='input_image')
  ?{...item,output:item.output.map(part=>part?.type==='input_image'?{type:'input_text',text:NATIVE_PICTURE_NOTICE}:part)}:item)};
// Of a command that was repeated with the same output, only the first output is sent. The answer depends on nothing but what
// stands before it, so the beginning of the conversation stays the same from request to request and the provider's cache holds.
export function withoutRepeatedOutputs(body){
 if(!Array.isArray(body?.input))return body;
 const commands=new Map(),seen=new Set();
 return {...body,input:body.input.map(item=>{
  if(['function_call','custom_tool_call'].includes(item?.type))commands.set(item.call_id,item.name+'\0'+(item.arguments??item.input));
  if(!isOutput(item)||typeof item.output!=='string'||!commands.has(item.call_id))return item;
  // The SDK writes the time a command took above its output.
  const at=item.output.indexOf('\nOutput:\n'),output=at<0?item.output:item.output.slice(at),key=commands.get(item.call_id)+'\0'+output;
  if(output.length<=2*NATIVE_REPEATED_OUTPUT_NOTICE.length||!seen.has(key)){seen.add(key);return item;}
  return {...item,output:NATIVE_REPEATED_OUTPUT_NOTICE};
 })};
}
export function nativeChildInterruptionRetryable(outcome,gatewayFailure){
 return !gatewayFailure&&outcome?.code===null&&['SIGKILL','SIGHUP'].includes(outcome?.signal);
}

// Runs in the trusted execution host, outside the agent's mount namespace.
// The caller must supply a server-owned grant and DB client. This bridge
// deliberately does not forward model requests unless all dependencies exist.
// `worker` (NATIVE_WORKER, plan-governed runs only): how much one reply may hold. The session of such a run goes on after
// a reply that was cut off and after a conversation that has no room left, so both reach it as a notice, not as a denial.
// It also goes on after a request that the provider or the database did not answer: after a pause the bridge asks with a new request, which
// has an admission, a reservation and a place in the round of its own.
export function createNativeHttpBridge({db,grantToken,trialId,executionEpoch,
 providerNamespace,upperTokens,upstream,recordReceipt,clientToken,fullMission=false,developerProjectId=null,task4a=false,successorEnvelope=null,onFailure=()=>{},phaseBudget=null,requireInputCount=false,beforeRequest=()=>{},providerExecutionForward,imageProvenance,roundEnd=()=>false,worker=null}){
 if((!providerExecutionForward&&(!db||!grantToken||(!trialId&&!developerProjectId)||(trialId&&developerProjectId)||!upstream||!recordReceipt))||
    typeof clientToken!=='string'||clientToken.length<12)
  throw Error('NATIVE_GATEWAY_NOT_CONFIGURED');
 const reasoningProvenance=createNativeReasoningProvenance({usageOptional:Boolean(providerExecutionForward),ownEvents:Boolean(worker)});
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
  const notice=(reply,diagnostic)=>{
   if(process.env.KATIE_BENCHMARK_GATEWAY_DIAGNOSTICS==='enabled')console.error(diagnostic);
   res.writeHead(200,{'content-type':reply.contentType,'cache-control':'no-store'});
   res.end(reply.body);
  };
  try{
   let raw='';
   for await(const chunk of req){
    raw+=chunk;
    if(raw.length>2_000_000)throw Error('BODY_TOO_LARGE');
   }
   body=JSON.parse(raw);
   assertNativeRequestTools(body);
   if(worker)body=withoutOpenedPictures(body);
   // The request for a summary may lose its oldest outputs, so there every output stays.
   if(worker&&!asksForSummary(body))body=withoutRepeatedOutputs(body);
   // Preserve completed tool writes BEFORE admission can reject the next call.
   // This callback has no authority to reserve tokens or issue execution grants.
   await beforeRequest();
   const ask=()=>forwardAuthorizedModelRequest({
    db,grantToken,trialId,developerProjectId,task4a,executionEpoch,model:body.model,
    requestBody:body,upperTokens,successorEnvelope,upstream,providerNamespace,recordReceipt,reasoningProvenance,imageProvenance,
    fullMission:typeof fullMission==='function'?fullMission():fullMission,requireInputCount,phaseBudget,replyTokens:worker?.replyTokens??null,...(worker&&asksForSummary(body)?{smallestReply:worker.handoffTokens}:{})
   });
   let result=null;
   if(providerExecutionForward)result=await providerExecutionForward(body,reasoningProvenance);
   else for(let attempt=0;;attempt++)try{result=await ask();break;}catch(error){
    const shorter=worker&&asksForSummary(body)&&tooLong(error)?withoutOldestOutput(body):null;
    if(shorter){body=shorter;attempt--;continue;}
    const pause=worker?.pauses?.[attempt];
    if(pause===undefined||!nativeRequestUnanswered(error))throw error;
    if(process.env.KATIE_BENCHMARK_GATEWAY_DIAGNOSTICS==='enabled')console.error('NATIVE_GATEWAY_ASKED_ANEW',String((error.cause??error).message).slice(0,120),error.cause?.providerCode??'');
    await new Promise(resolve=>setTimeout(resolve,pause*1000));
    if(res.destroyed)throw error;
   }
   if(!result||typeof result.body!=='string')throw Error('UPSTREAM_RESPONSE_INVALID');
   // The provider was called and its usage is settled; only the reply is unusable.
   if(worker&&body.stream===true&&(result.cut===true||asksForSummary(body)&&!holdsMessage(result.body)))return notice(nativeNoticeReply(body.model,asksForSummary(body)?NATIVE_CONVERSATION_FULL_NEW_SESSION.trim():NATIVE_REPLY_CUT_NOTICE,'reply_cut',result.usage?.input_tokens),'NATIVE_GATEWAY_REPLY_CUT');
   res.writeHead(200,{'content-type':result.contentType||'application/json',
    'cache-control':'no-store'});
   res.end(result.body);
  }catch(error){
   // Only the per-round budget of a streamed request, and only where the host says the
   // round may end this way (a writing phase of a plan-governed run).
   if(error?.message==='GATEWAY_PHASE_BUDGET_EXHAUSTED'&&body?.stream===true&&roundEnd()===true)return notice(nativeRoundEndReply(body.model),'NATIVE_GATEWAY_ROUND_END');
   // Refused before anything was reserved: the conversation is larger than one request may be.
   if(worker&&body?.stream===true&&tooLong(error))return notice(asksForSummary(body)?nativeTooLongReply(body.model):nativeNoticeReply(body.model,NATIVE_CONVERSATION_FULL_NOTICE,'conversation_full'),'NATIVE_GATEWAY_CONVERSATION_FULL');
   onFailure(nativeGatewayFailureClass(error),error.cause?.providerCode);
   if(process.env.KATIE_BENCHMARK_GATEWAY_DIAGNOSTICS==='enabled'){
    const code=String(error?.message||'UNKNOWN');
    if(/^NATIVE_|^GATEWAY_/.test(code))console.error('NATIVE_GATEWAY_DENIAL_CODE',code.slice(0,120),error.cause?.providerCode??'');
    const diagnostic=nativeAdmissionDiagnostic(error);
    if(diagnostic)console.error('NATIVE_GATEWAY_ADMISSION_DIAGNOSTIC',JSON.stringify(diagnostic));
   }
   res.writeHead(403,{'content-type':'application/json','cache-control':'no-store'});
   res.end(JSON.stringify({error:{message:'GATEWAY_REQUEST_DENIED'}}));
  }
 });
}
