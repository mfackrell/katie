// Trusted host only. The Codex child never receives this provider credential.
// Buffer one bounded Responses event stream until a terminal receipt exists;
// unknown/partial responses keep their reservation for later reconciliation.
import {createHash} from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import {providerCreditExhausted} from './native-run-policy.mjs';
export const NATIVE_MONETARY_CONTROL_VERSION='atomic-exposure-v1';
export const NATIVE_INPUT_COUNT_VERSION='provider-input-count-v1';
// The built-in fetch gives a reply up after five minutes without a byte, and a model that reasons can be silent for longer.
// This one waits as long as its signal lets it, and keeps the quiet connection alive. It follows no redirect. Every request
// has its own connection: one that the provider closes while it is used again would lose a request that nobody may repeat.
export const patientFetch=(target,{method,headers,body,signal})=>new Promise((resolve,reject)=>{
 const request=(target.protocol==='http:'?http:https).request(target,{agent:false,method,headers:{...headers,'content-length':Buffer.byteLength(body)},signal},response=>{
  const parts=[];response.on('data',part=>parts.push(part));response.on('error',reject);
  response.on('end',()=>resolve({ok:response.statusCode>=200&&response.statusCode<300,status:response.statusCode,
   headers:{get:name=>response.headers[name.toLowerCase()]??null},text:async()=>Buffer.concat(parts).toString('utf8')}));
 });
 request.on('socket',socket=>socket.setKeepAlive(true,30000));request.on('error',reject);request.end(body);
});
// `replySeconds`: how long one reply may take. `pauses`: the seconds after which a request is sent again that the provider
// refused with 429, unless the account cannot pay for it: only that refusal proves that nothing was generated. What a 5xx or an answer that broke off used is
// unknown (rejectedBeforeInference in lib/orchestration/request-rejection.ts says the same), so neither is asked for again.
// `beforeRepeat` of a call runs after every pause and ends the call when it throws.
export function createResponsesProvider({apiKey,fetchImpl=fetch,baseUrl='https://api.openai.com',usageOptional=false,signal,replySeconds=120,pauses=[]}){
 if(typeof apiKey!=='string'||apiKey.length<20)throw Error('GATEWAY_PROVIDER_KEY_REQUIRED');
 const target=new URL('/v1/responses',baseUrl);
 if(target.origin!=='https://api.openai.com'||target.username||target.password)
   throw Error('GATEWAY_UNAPPROVED_PROVIDER_ORIGIN');
 const timeout=ms=>signal?AbortSignal.any([signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms);
 const patiently=async(ask,refused,beforeRepeat=async()=>{})=>{
  for(let attempt=0;;attempt++){
   const response=await ask();
   if(!await refused(response)||attempt>=pauses.length)return response;
   await new Promise(resolve=>setTimeout(resolve,pauses[attempt]*1000));
   await beforeRepeat();
  }
 };
 const provider=async(body,{beforeRepeat}={})=>{
  if(body.service_tier!==undefined&&body.service_tier!=='default')throw Error('GATEWAY_SERVICE_TIER_DENIED');
  body={...body,service_tier:'default'};
  let refusalCode=null;
  const resp=await patiently(()=>fetchImpl(target,{
   method:'POST',redirect:'error',
   headers:{authorization:'Bearer '+apiKey,'content-type':'application/json'},
   body:JSON.stringify(body),signal:timeout(replySeconds*1000)
  }),async response=>{
   if(response.status!==429)return false;
   try{const {error}=JSON.parse(await response.text());refusalCode=[error?.code,error?.type].find(providerCreditExhausted)??null;}catch{refusalCode=null;}
   return refusalCode===null;
  },beforeRepeat);
  if(!resp.ok)throw Object.assign(Error('GATEWAY_PROVIDER_HTTP_'+resp.status),{providerCode:refusalCode});
  const raw=await resp.text();
  if(raw.length>16_000_000)throw Error('GATEWAY_RESPONSE_TOO_LARGE');
  const frames=raw.split(/\n\n/);
  // An answer that holds no receipt often says why in an event of its own; only the provider's code for it is kept.
  let terminal=null,providerCode=null;
  const unanswered=()=>Object.assign(Error('GATEWAY_AUTHORITATIVE_RECEIPT_MISSING'),{providerCode});
  const failed=value=>{const code=value?.response?.error?.code??value?.error?.code??value?.error?.type??(value?.type==='error'?value.code:null);if(typeof code==='string'&&/^[a-z0-9_.-]{1,64}$/i.test(code))providerCode=code;};
  if((resp.headers.get('content-type')||'').includes('application/json')){
   let parsed;try{parsed=JSON.parse(raw)}catch{throw Error('GATEWAY_AUTHORITATIVE_RECEIPT_MISSING')}
   if(['completed','incomplete'].includes(parsed?.status))terminal=parsed;else failed(parsed);
  }
  for(const frame of frames){
   const event=frame.split(/\r?\n/).find(line=>line.startsWith('data: '));
   if(!event||event==='data: [DONE]')continue;
   let parsed;try{parsed=JSON.parse(event.slice(6));}catch{continue;}
   if(['response.completed','response.incomplete'].includes(parsed?.type))terminal=parsed.response;
   else if(['response.failed','error'].includes(parsed?.type))failed(parsed);
  }
  // Never synthesize token counts or a provider request id.
  const observedUsage=Number.isSafeInteger(terminal?.usage?.total_tokens)&&terminal.usage.total_tokens>=0;
  if(!terminal||typeof terminal.id!=='string'||(!usageOptional&&!observedUsage))
   throw unanswered();
  if(terminal.service_tier!=='default')throw Error('GATEWAY_PROVIDER_TIER_UNCERTAIN');
  const refusal=terminal.incomplete_details?.reason==='content_filter'||Array.isArray(terminal.output)&&terminal.output.some(item=>Array.isArray(item?.content)&&item.content.some(part=>part?.type==='refusal'));
  if(usageOptional&&(!terminal.id||terminal.error||
     !(refusal||terminal.status==='completed'||terminal.status==='incomplete'&&terminal.incomplete_details?.reason==='max_output_tokens')))
   throw unanswered();
  // The reply ended at its own limit: complete as a receipt, but the client cannot use it.
  const cut=terminal.status==='incomplete'&&terminal.incomplete_details?.reason==='max_output_tokens';
  return {providerRequestId:terminal.id,actualTokens:observedUsage?terminal.usage.total_tokens:null,
   usage:terminal.usage,body:raw,contentType:resp.headers.get('content-type')||'text/event-stream',...(usageOptional?{refusal}:{}),...(cut?{cut}:{})};
 };
 provider.countInputTokens=async body=>{
  const requestHash=createHash('sha256').update(JSON.stringify(body)).digest('hex');
  // Context-bearing parameters from the provider's InputTokenCountParams.
  // Generation controls (stream/output cap/sampling/store/include/metadata)
  // are not count parameters and do not add input context.
  const fields=['model','input','instructions','tools','tool_choice','parallel_tool_calls','reasoning','text','truncation'];
  const payload=Object.fromEntries(fields.filter(key=>body[key]!==undefined).map(key=>[key,body[key]]));
  let response;
  // Counting generates nothing, so after a 5xx or without an answer it is simply asked again.
  const count=()=>fetchImpl(new URL('/v1/responses/input_tokens',target),{
   method:'POST',redirect:'error',headers:{authorization:'Bearer '+apiKey,'content-type':'application/json'},
   body:JSON.stringify(payload),signal:timeout(10000)
  });
  try{response=await patiently(()=>pauses.length?count().catch(()=>({ok:false,status:503})):count(),({status})=>status===429||status>=500);}catch{throw Error('GATEWAY_INPUT_COUNT_UNAVAILABLE');}
  if(!response.ok)throw Error('GATEWAY_INPUT_COUNT_UNAVAILABLE');
  let result;
  try{
   const raw=await response.text();
   if(raw.length>4096)throw Error();
   result=JSON.parse(raw);
  }catch{throw Error('GATEWAY_INPUT_COUNT_INVALID');}
  if(result?.object!=='response.input_tokens'||!Number.isSafeInteger(result.input_tokens)||result.input_tokens<0||result.input_tokens>120000)
   throw Object.assign(Error('GATEWAY_INPUT_COUNT_INVALID'),{requestTooLarge:result?.object==='response.input_tokens'&&result.input_tokens>120000});
  return {inputTokens:result.input_tokens,requestHash};
 };
 return provider;
}
export function createCanonicalReceiptWriter(db){
 if(!db||typeof db.rpc!=='function')throw Error('GATEWAY_RECEIPT_DB_REQUIRED');
 return async ({operationId,namespace,providerRequestId,actualTokens,usage})=>{
  const result=namespace==='openai-responses'
   ?await db.rpc('benchmark_reconcile_provider_usage',{p_call:operationId,p_provider_request:providerRequestId,p_usage:usage,p_linked:false})
   :await db.rpc('benchmark_reconcile_receipt',{
   p_call:operationId,p_namespace:namespace,
   p_provider_request:providerRequestId,p_actual:actualTokens
  });
  if(result.error||!['settled','overrun'].includes(result.data))
   throw Error('GATEWAY_LEDGER_RECEIPT_REJECTED');
  return result.data;
 };
}


