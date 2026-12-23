import {assertTask4aSuccessorRequest} from './task4a-successor-envelope.mjs';
import {admitNativeRequest,nativeAdmissionError} from './native-request-admission.mjs';
import {createHash,randomUUID} from 'node:crypto';

const SMALLEST_REPLY=4096,PROTOCOL_HEADROOM=1024;

// Trusted gateway process only. Never supply its service-role DB client,
// provider credentials, or bearer grant to the native agent's shell environment.
export const tokenDigest=token=>{
 if(typeof token!=='string'||token.length<32)throw Error('GATEWAY_TOKEN_INVALID');
 return createHash('sha256').update(token).digest('hex');
};
export async function forwardAuthorizedModelRequest({
 db,grantToken,trialId,executionEpoch,model,requestBody,
 upperTokens,upstream,providerNamespace,recordReceipt,fullMission=false,reasoningProvenance,imageProvenance,requireInputCount=false,developerProjectId=null,task4a=false,successorEnvelope=null,phaseBudget=null,replyTokens=null,smallestReply=SMALLEST_REPLY
}){
 if(!db||typeof db.rpc!=='function'||typeof upstream!=='function'||
    typeof recordReceipt!=='function'||(!trialId&&!developerProjectId)||(trialId&&developerProjectId)||!providerNamespace||
    !Number.isSafeInteger(upperTokens)||upperTokens<=0||
    (task4a&&!developerProjectId)||!Number.isSafeInteger(executionEpoch)||executionEpoch<=0)
  throw Error('GATEWAY_CONFIGURATION_INVALID');
 // Every actual attempt has its own operation identity. No SDK turn-level
 // accounting and no "attested=true" substitute for DB reservation.
 // The question whether the grant is live changes nothing, so it is asked again when it was not answered. Without an
 // answer the call is refused like without a grant, but only the answer false is a stopped grant.
 const assertLive=async()=>{
  const question=()=>db.rpc(task4a?'task4a_native_live':developerProjectId?'developer_gateway_execution_live':'benchmark_gateway_execution_live',{
   p_digest:tokenDigest(grantToken),...(developerProjectId?{p_project:developerProjectId}:{p_trial:trialId}),p_epoch:executionEpoch
  });
  let live=await question();
  for(let attempt=1;live.error&&attempt<3;attempt++){await new Promise(resolve=>setTimeout(resolve,attempt*2000));live=await question();}
  if(live.error)throw Error('GATEWAY_AUTHORITY_UNREADABLE');
  if(live.data!==true)throw Error('GATEWAY_EXECUTION_STOPPED');
 };
 await assertLive();
 // Admission must cover the actual request, not an unrelated fixed allowance.
 // Conservatively bound text input by its UTF-8 byte count (a token cannot
 // span fewer than one byte), plus output and a protocol safety margin.
 // Nontext inputs require a separate verified tokenizer/cost bound.
 const syntheticFixture=upstream.nonbillableFixture===true;
 if(successorEnvelope&&(!task4a||!requireInputCount||syntheticFixture))throw Error('TASK4A_SUCCESSOR_COUNT_REQUIRED');
 if(!requestBody||typeof requestBody!=='object'||Array.isArray(requestBody))
  throw nativeAdmissionError('request-object',requestBody);
 // `replyTokens` (plan-governed runs): what one reply may hold, its reasoning included, where the request leaves room for it.
 const flexible=requestBody.max_output_tokens==null&&replyTokens!==null;
 let outputCap=flexible?Math.min(replyTokens,upperTokens):requestBody.max_output_tokens==null?SMALLEST_REPLY:requestBody.max_output_tokens;
 if(!syntheticFixture&&(!Number.isSafeInteger(outputCap)||outputCap<1||outputCap>upperTokens))
  throw Error('GATEWAY_OUTPUT_LIMIT_DENIED');
 const candidate={...requestBody,max_output_tokens:outputCap};
 const admission=syntheticFixture?{body:candidate}:admitNativeRequest(candidate,reasoningProvenance,imageProvenance);
 // Freeze a detached payload: count and inference use exactly this context,
 // even if the caller mutates its input while the count is pending.
 const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
 let boundedBody=freeze(JSON.parse(JSON.stringify(admission.body)));
 if(Buffer.byteLength(JSON.stringify(boundedBody),'utf8')>2_000_000)throw Error('GATEWAY_REQUEST_EXCEEDS_GRANT');
 // A long request leaves less room for the reply, but never less than the smallest one. Only the reply's own limit
 // changes: the context is the counted one.
 const fitReply=held=>{
  const room=Math.max(smallestReply,upperTokens-held-PROTOCOL_HEADROOM);
  if(flexible&&room<outputCap){outputCap=room;boundedBody=freeze({...boundedBody,max_output_tokens:room});}
 };
 if(!syntheticFixture&&typeof upstream.countInputTokens!=='function')fitReply(admission.plaintextBytes+admission.opaqueTokens);
 let admissionTokens=syntheticFixture?upperTokens:admission.plaintextBytes+admission.opaqueTokens+outputCap+PROTOCOL_HEADROOM;
 if((requireInputCount||admission.imageCount>0)&&typeof upstream.countInputTokens!=='function')throw Error('GATEWAY_INPUT_COUNT_UNAVAILABLE');
 if(!syntheticFixture&&typeof upstream.countInputTokens==='function'){
  const counted=await upstream.countInputTokens(boundedBody);
  const requestHash=createHash('sha256').update(JSON.stringify(boundedBody)).digest('hex');
  if(counted?.requestHash!==requestHash)throw Error('GATEWAY_INPUT_COUNT_INVALID');
  const inputTokens=counted.inputTokens;
  if(!Number.isSafeInteger(inputTokens)||inputTokens<0||inputTokens>120000)throw Error('GATEWAY_INPUT_COUNT_INVALID');
  // Retain opaque provenance as conservative extra headroom even though the
  // provider count includes request formatting and reasoning context. A worker that reasons hands back an item with
  // every reply: counted a second time at the size of a whole reply, a few of them would fill any request.
  const opaqueTokens=replyTokens===null?admission.opaqueTokens:0;
  fitReply(inputTokens+opaqueTokens);
  admissionTokens=successorEnvelope?assertTask4aSuccessorRequest({envelope:successorEnvelope,inputTokens,opaqueTokens,outputTokens:outputCap}):inputTokens+opaqueTokens+outputCap+PROTOCOL_HEADROOM;
  if(process.env.KATIE_BENCHMARK_GATEWAY_DIAGNOSTICS==='enabled')console.log('NATIVE_GATEWAY_INPUT_COUNT',JSON.stringify({inputTokens,opaqueHeadroom:opaqueTokens,outputCap,protocolHeadroom:PROTOCOL_HEADROOM,reservationTokens:admissionTokens,requestHash}));
 }
 if(!Number.isSafeInteger(admissionTokens)||admissionTokens>upperTokens)
  throw Error('GATEWAY_REQUEST_EXCEEDS_GRANT');
 const key=randomUUID();
 // Per-phase plan caps (calls, tokens): a request over the cap is denied before any reservation exists.
 phaseBudget?.admit(key,admissionTokens);
 const {data:id,error,status}=await db.rpc(task4a?'task4a_native_reserve':developerProjectId?'developer_native_reserve':fullMission?'benchmark_full_native_reserve':'benchmark_grant_reserve',{
  p_digest:tokenDigest(grantToken),...(developerProjectId?{p_project:developerProjectId}:{p_trial:trialId}),p_epoch:executionEpoch,
  p_request_key:key,p_model:model,p_tokens:admissionTokens
 });
 // Without an answer the reservation may exist: it stays counted, it is not asked for twice, and no call is made.
 if(error&&(status===0||status>=500))throw Error('GATEWAY_RESERVATION_UNANSWERED');
 if(error||typeof id!=='string'||!id){phaseBudget?.release(key);throw Error('GATEWAY_ADMISSION_DENIED');}
 try {
  // A refused request may be sent again after a pause: the grant must still be live then.
  const response=await upstream(boundedBody,{beforeRepeat:assertLive});
  if(typeof response?.providerRequestId!=='string'||
     !Number.isSafeInteger(response?.actualTokens)||response.actualTokens<0)
   throw Error('GATEWAY_PROVIDER_RECEIPT_UNKNOWN');
  await recordReceipt({requestKey:key,operationId:id,namespace:providerNamespace,
   providerRequestId:response.providerRequestId,actualTokens:response.actualTokens,usage:response.usage});
  phaseBudget?.settle(key,response.actualTokens);
  if(admission.imageCount>0)imageProvenance.accepted?.(admission.images);
  if(!syntheticFixture)reasoningProvenance?.remember(response,model,outputCap);
  return response;
 } catch(error){
  // A request may have reached its provider. Never release the hold as zero
  // without authoritative evidence of zero consumption.
  throw Object.assign(new Error('GATEWAY_UPSTREAM_UNCERTAIN'),{cause:error,operationId:id});
 }
}


