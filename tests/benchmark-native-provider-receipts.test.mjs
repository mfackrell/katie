import test from 'node:test';
import assert from 'node:assert/strict';
import {createResponsesProvider,createCanonicalReceiptWriter}
 from '../scripts/benchmark/native-provider-receipts.mjs';
const key='synthetic-test-'+('k'.repeat(45));
const sse=(id,used)=>[
 'event: response.created\ndata: {}',
 'event: response.completed\ndata: '+JSON.stringify({type:'response.completed',
  response:{id,service_tier:'default',usage:{total_tokens:used}}}),
 'data: [DONE]',''
].join('\n\n');
test('provider receipt is derived from terminal Responses SSE, never request claims',async()=>{
 const provider=createResponsesProvider({apiKey:key,fetchImpl:async()=>new Response(sse('resp_real_fixture',19),
  {status:200,headers:{'content-type':'text/event-stream'}})});
 const receipt=await provider({model:'test',stream:true});
 assert.equal(receipt.providerRequestId,'resp_real_fixture');
 assert.equal(receipt.actualTokens,19);
});
test('partial stream preserves unknown charge instead of manufacturing zero',async()=>{
 const provider=createResponsesProvider({apiKey:key,fetchImpl:async()=>new Response(
  'event: response.created\ndata: {}\n\n',{status:200})});
 await assert.rejects(provider({model:'test'}),/AUTHORITATIVE_RECEIPT_MISSING/);
});
test('canonical receipt writer persists only settled or overrun states',async()=>{
 const seen=[];
 const writer=createCanonicalReceiptWriter({rpc:async(n,args)=>{seen.push([n,args]);return{data:'settled',error:null}}});
 assert.equal(await writer({operationId:'op-1',namespace:'synthetic',providerRequestId:'resp-1',actualTokens:7}),'settled');
 assert.equal(seen[0][0],'benchmark_reconcile_receipt');
 assert.equal(seen[0][1].p_actual,7);
 const denied=createCanonicalReceiptWriter({rpc:async()=>({data:null,error:{message:'denied'}})});
 await assert.rejects(denied({operationId:'op-1',namespace:'synthetic',providerRequestId:'resp-1',actualTokens:7}),/LEDGER_RECEIPT_REJECTED/);
});

test('incomplete terminal carries authoritative usage for reconciliation',async()=>{
 const payload='event: response.incomplete\ndata: '+JSON.stringify({type:'response.incomplete',response:{id:'resp_incomplete',status:'incomplete',service_tier:'default',usage:{total_tokens:4096}}})+'\n\n';
 const provider=createResponsesProvider({apiKey:key,fetchImpl:async()=>new Response(payload,{status:200})});
 const receipt=await provider({model:'test'});
 assert.equal(receipt.providerRequestId,'resp_incomplete');
 assert.equal(receipt.actualTokens,4096);
});

test('non-streaming JSON terminal preserves authoritative usage',async()=>{
 const provider=createResponsesProvider({apiKey:key,fetchImpl:async()=>new Response(JSON.stringify({id:'resp_json',status:'incomplete',service_tier:'default',usage:{total_tokens:18}}),{status:200,headers:{'content-type':'application/json'}})});
 const receipt=await provider({model:'test',stream:false});
 assert.equal(receipt.providerRequestId,'resp_json');
 assert.equal(receipt.actualTokens,18);
});

test('paid receipt writer sends complete provider usage to atomic evidence reconciliation',async()=>{
 const usage={input_tokens:12,output_tokens:7,total_tokens:19,input_tokens_details:{cached_tokens:4}};
 const provider=createResponsesProvider({apiKey:key,fetchImpl:async()=>Response.json({id:'resp_cost',status:'completed',service_tier:'default',usage})});
 const receipt=await provider({model:'gpt-5.3-codex'});assert.deepEqual(receipt.usage,usage);
 const events=[];const writer=createCanonicalReceiptWriter({rpc:async(name,args)=>{events.push({name,args});return{data:'settled',error:null}}});
 await writer({operationId:'operation',namespace:'openai-responses',...receipt});
 assert.equal(events[0].name,'benchmark_reconcile_provider_usage');assert.deepEqual(events[0].args.p_usage,usage);
 assert.equal(events[0].args.p_linked,false);
});


test('premium tiers are rejected before inference; unexpected returned tier keeps uncertainty',async()=>{
 let calls=0;const provider=createResponsesProvider({apiKey:key,fetchImpl:async(_url,options)=>{calls++;assert.equal(JSON.parse(options.body).service_tier,'default');return Response.json({id:'tier',status:'completed',service_tier:'priority',usage:{total_tokens:10}});}});
 await assert.rejects(provider({model:'gpt-5.3-codex',service_tier:'priority'}),/SERVICE_TIER_DENIED/);assert.equal(calls,0);
 await assert.rejects(provider({model:'gpt-5.3-codex'}),/PROVIDER_TIER_UNCERTAIN/);assert.equal(calls,1);
});
test('an answer without a receipt names the code that the provider gave, and nothing else of it',async()=>{
 const refused=async(body,type='text/event-stream')=>{
  const provider=createResponsesProvider({apiKey:key,fetchImpl:async()=>new Response(body,{status:200,headers:{'content-type':type}})});
  return provider({model:'test',stream:true}).then(()=>assert.fail('no receipt'),error=>{assert.equal(error.message,'GATEWAY_AUTHORITATIVE_RECEIPT_MISSING');return error.providerCode;});
 };
 const event=value=>'event: '+value.type+'\ndata: '+JSON.stringify(value)+'\n\n';
 assert.equal(await refused(event({type:'response.failed',response:{id:'resp_1',status:'failed',error:{code:'server_error',message:'private text'}}})),'server_error');
 assert.equal(await refused(event({type:'error',code:'rate_limit_exceeded',message:'private text'})),'rate_limit_exceeded');
 assert.equal(await refused(event({type:'error',error:{type:'insufficient_quota',message:'private text'}})),'insufficient_quota');
 assert.equal(await refused(JSON.stringify({status:'failed',error:{code:'server_error'}}),'application/json'),'server_error');
 assert.equal(await refused(event({type:'error',code:'a sentence, not a code'})),null);
 assert.equal(await refused('event: response.created\ndata: {}\n\n'),null);
});
