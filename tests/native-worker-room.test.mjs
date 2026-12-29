// A worker of a plan-governed run reasons, has room to read and to write, and goes on after a turn that ended before the
// work was done. Its first real runs showed each of these: a report of work that was never done, a plan instead of the
// work, and a file lost in a reply that was cut off.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import {createNativeHttpBridge,nativeRequestUnanswered,withoutRepeatedOutputs} from '../scripts/benchmark/native-http-bridge.mjs';
import {createNativePhaseBudget,classifyNativeStop,creditStopCode,creditStopDetail} from '../scripts/benchmark/native-run-policy.mjs';
import {providerCredit} from '../scripts/benchmark/provider-credit-check.mjs';
import {forwardAuthorizedModelRequest} from '../scripts/benchmark/authenticated-native-gateway.mjs';
import {createNativeReasoningProvenance} from '../scripts/benchmark/native-request-admission.mjs';
import {createResponsesProvider,patientFetch} from '../scripts/benchmark/native-provider-receipts.mjs';
import {executeSharedNativePhase,nativeContinuedRepair,NATIVE_UNCHANGED_FOLLOW_UP,NATIVE_UNCHANGED_NEW_SESSION,NATIVE_REPLY_CUT_FOLLOW_UP,NATIVE_CONVERSATION_FULL_NEW_SESSION,NATIVE_CONVERSATION_FULL_NEW_REVIEW} from '../scripts/benchmark/shared-native-phase.mjs';
import {nativeCodexConfig,NATIVE_WORKER,NATIVE_COMMAND_OUTPUT_BYTES,NATIVE_HANDOFF_REQUEST,NATIVE_GATEWAY_URL,NATIVE_ROUND_END_NOTICE,NATIVE_REPLY_CUT_NOTICE,NATIVE_CONVERSATION_FULL_NOTICE,NATIVE_PICTURE_NOTICE,NATIVE_OUTPUT_LEFT_OUT_NOTICE,NATIVE_REPEATED_OUTPUT_NOTICE} from '../scripts/benchmark/shared-native-policy.mjs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const scratchRoot=mkdtempSync(join(tmpdir(),'native-worker-room-'));
// The SDK may still write into its home after its last turn (it downloads its list of plugins with git). `maxRetries` would
// only repeat the removal of a folder that has new files, so every try starts anew; what stays is no failure of a test.
test.after(async()=>{for(let left=40;left;left--)try{return rmSync(scratchRoot,{recursive:true,force:true});}catch{await new Promise(resolve=>setTimeout(resolve,250));}});
const model='synthetic-model',token='synthetic-client-token';

// ------------------------------------------------------------------ session ----
const base=phase=>{const home=join(mkdtempSync(join(scratchRoot,'case-')),'home');
 return {arm:'full',phase,gateway:NATIVE_GATEWAY_URL,bearer:'synthetic-session-secret',model,home,state:home+'/.codex',root:'/work',prompt:'The assigned work.'};};
// Scripted SDK: every turn ends with the next message. `inputs` holds [thread, input] of every turn.
const scripted=messages=>{
 const seen={options:[],inputs:[]};
 class Codex{startThread(options){const thread=seen.options.push(options);
  return {id:'thread-'+thread,runStreamed:async input=>{const text=messages[seen.inputs.length]??'Done.';seen.inputs.push([thread,input]);
   return {events:(async function*(){if(text)yield {type:'item.completed',item:{type:'agent_message',text}};yield {type:'turn.completed'};})()};}};}}
 return {Codex,seen};
};
const runPhase=async(messages,{phase='implementation',worker=NATIVE_WORKER,...rest}={})=>{
 const {Codex,seen}=scripted(messages),args=base(phase),before=process.env.KATIE_OUTER_SANDBOX_CONFIRMED;
 delete process.env.KATIE_OUTER_SANDBOX_CONFIRMED;
 try{return {seen,prompt:args.prompt,result:await executeSharedNativePhase({...args,Codex,...(worker?{worker}:{}),...rest})};}
 catch(error){return {seen,prompt:args.prompt,error};}
 finally{if(before!==undefined)process.env.KATIE_OUTER_SANDBOX_CONFIRMED=before;}
};

test('every session of a worker reasons; a run without a delivery plan keeps its plain session',async()=>{
 assert.ok(['medium','high','xhigh'].includes(NATIVE_WORKER.effort));
 for(const phase of ['implementation','repair','review','final-review']){
  const with_=await runPhase(['PASS'],{phase}),without=await runPhase(['PASS'],{phase,worker:null});
  assert.equal(with_.seen.options[0].modelReasoningEffort,NATIVE_WORKER.effort,phase);
  assert.equal('modelReasoningEffort' in without.seen.options[0],false,phase);
  assert.deepEqual(with_.seen.options[0],{...without.seen.options[0],modelReasoningEffort:NATIVE_WORKER.effort});
 }
 const config=nativeCodexConfig(NATIVE_GATEWAY_URL,NATIVE_WORKER);
 assert.match(config,new RegExp('^tool_output_token_limit = '+NATIVE_WORKER.commandOutputTokens+'$','m'));
 assert.match(config,new RegExp('^model_auto_compact_token_limit = '+NATIVE_WORKER.compactTokens+'$','m'));
 assert.ok(config.indexOf('tool_output_token_limit')<config.indexOf('[model_providers'),'settings of the SDK itself stand before the first table');
 assert.doesNotMatch(nativeCodexConfig(),/token_limit|features|compact/,'a run without a delivery plan is summarized as the SDK does it');
 // A summary would take the screenshots and the differences from a review: it keeps its conversation or starts anew.
 for(const phase of ['implementation','repair'])assert.equal(nativeCodexConfig(NATIVE_GATEWAY_URL,NATIVE_WORKER,phase),config);
 for(const phase of ['review','final-review'])assert.equal(nativeCodexConfig(NATIVE_GATEWAY_URL,NATIVE_WORKER,phase),config.replace(/^model_auto_compact_token_limit.*\n^compact_prompt.*\n/m,''));
 assert.deepEqual(config.split('\n').filter(line=>line.startsWith('compact_prompt = ')).map(line=>JSON.parse(line.slice('compact_prompt = '.length))),[NATIVE_HANDOFF_REQUEST]);
 assert.match(config,/\n\[features\]\nmulti_agent = false\n$/,'one worker, without helpers of other models');
 // What one request may hold: the conversation at which a summary replaces its older part, two whole outputs of one more
 // reply, and the summary with its reasoning. Up to that point every reply keeps its whole room.
 assert.ok(NATIVE_WORKER.compactTokens+2*NATIVE_WORKER.commandOutputTokens+NATIVE_WORKER.handoffTokens+1024<=120000);
 assert.ok(NATIVE_WORKER.compactTokens+NATIVE_WORKER.replyTokens+1024<=120000);
 assert.ok(NATIVE_WORKER.handoffTokens>4096,'the handoff has more room than the smallest reply of any other request');
});

test('a round that changed nothing is contradicted once, then starts again in a new session',async()=>{
 let asked=0;const {seen,prompt,result}=await runPhase(['Here is my plan.','Implemented and verified.','I can do that now.','Still nothing.'],{unchanged:async()=>{asked++;return true;}});
 assert.deepEqual(seen.inputs,[[1,prompt],[1,NATIVE_UNCHANGED_FOLLOW_UP],[2,prompt+NATIVE_UNCHANGED_NEW_SESSION],[3,prompt+NATIVE_UNCHANGED_NEW_SESSION]]);
 assert.equal(asked,NATIVE_WORKER.unchangedTurns);assert.equal(result.followedUp,true);assert.equal(result.completed,true);
 assert.match(NATIVE_UNCHANGED_FOLLOW_UP,/whatever your last message reports/);
 // It ends as soon as something changed.
 const answers=[true,true,false],changed=await runPhase([],{unchanged:async()=>answers.shift()});
 assert.deepEqual(changed.seen.inputs.map(([thread])=>thread),[1,1,2]);assert.equal(answers.length,0);
 const first=await runPhase([],{unchanged:async()=>false});assert.equal(first.seen.inputs.length,1);assert.equal(first.result.followedUp,false);
});

test('a reply that was cut off is continued in its session, a conversation without room in a new one',async()=>{
 const {seen,prompt,result}=await runPhase([NATIVE_REPLY_CUT_NOTICE,NATIVE_CONVERSATION_FULL_NOTICE,'Finished.'],{unchanged:async()=>false});
 assert.deepEqual(seen.inputs,[[1,prompt],[1,NATIVE_REPLY_CUT_FOLLOW_UP],[2,prompt+NATIVE_CONVERSATION_FULL_NEW_SESSION]]);
 assert.equal(result.reviewMessage,'Finished.');assert.equal(result.threadId,'thread-2');assert.equal(result.followedUp,false);
 // Both rules together: the cut reply is told first, then the empty round.
 const empty=[true,false],both=await runPhase([NATIVE_REPLY_CUT_NOTICE,'Nothing written.','Written.'],{unchanged:async()=>empty.shift()});
 assert.deepEqual(both.seen.inputs,[[1,both.prompt],[1,NATIVE_REPLY_CUT_FOLLOW_UP],[1,NATIVE_UNCHANGED_FOLLOW_UP]]);
 // Reviews go on as well, with their screenshots in a new session, and the verdict is the last message.
 const images=['mobile-390-light','mobile-390-dark','mobile-430-light','mobile-430-dark','desktop-light','desktop-dark'].map(name=>'/trusted/visual/'+name+'.jpg');
 const review=await runPhase([NATIVE_CONVERSATION_FULL_NOTICE,NATIVE_REPLY_CUT_NOTICE,'PASS'],{phase:'final-review',reviewImages:images});
 assert.equal(review.result.reviewMessage,'PASS');
 assert.deepEqual(review.seen.inputs[1],[2,[{type:'text',text:review.prompt+NATIVE_CONVERSATION_FULL_NEW_REVIEW},...images.map(path=>({type:'local_image',path}))]]);
 assert.deepEqual(review.seen.inputs[2],[2,NATIVE_REPLY_CUT_FOLLOW_UP]);
});


test('the further turns are bounded, a used-up round gets none, and a review never passes on a notice',async()=>{
 const endless=await runPhase(Array(50).fill(NATIVE_REPLY_CUT_NOTICE),{unchanged:async()=>true});
 assert.equal(endless.seen.inputs.length,1+NATIVE_WORKER.continuations);assert.equal(endless.result.completed,true);
 const used=await runPhase([NATIVE_ROUND_END_NOTICE],{unchanged:async()=>{throw Error('the work tree is not examined');}});
 assert.equal(used.seen.inputs.length,1);assert.equal(used.result.reviewMessage,NATIVE_ROUND_END_NOTICE);
 for(const notice of [NATIVE_REPLY_CUT_NOTICE,NATIVE_CONVERSATION_FULL_NOTICE]){
  const review=await runPhase(Array(50).fill(notice),{phase:'review'});
  assert.equal(review.error?.message,'NATIVE_TURN_INCOMPLETE');assert.equal(review.seen.inputs.length,1+NATIVE_WORKER.continuations);
 }
 // A message of an earlier turn is never the result of a later one that said nothing.
 const silent=await runPhase([NATIVE_REPLY_CUT_NOTICE,''],{phase:'review'});assert.equal(silent.result.reviewMessage,'');assert.equal(silent.seen.inputs.length,2);
 // Without a delivery plan a notice is a message like any other: one turn.
 for(const notice of [NATIVE_REPLY_CUT_NOTICE,NATIVE_CONVERSATION_FULL_NOTICE,NATIVE_ROUND_END_NOTICE]){
  const plain=await runPhase([notice],{worker:null});assert.equal(plain.seen.inputs.length,1);assert.equal(plain.result.reviewMessage,notice);
 }
});

test('the texts for the worker are general and hold no amount',()=>{
 for(const text of [NATIVE_HANDOFF_REQUEST,NATIVE_UNCHANGED_NEW_SESSION,NATIVE_REPLY_CUT_FOLLOW_UP,NATIVE_CONVERSATION_FULL_NEW_SESSION,NATIVE_CONVERSATION_FULL_NEW_REVIEW,NATIVE_REPLY_CUT_NOTICE,NATIVE_CONVERSATION_FULL_NOTICE,NATIVE_PICTURE_NOTICE,NATIVE_OUTPUT_LEFT_OUT_NOTICE])
  assert.doesNotMatch(text,/\d|tic-tac|\btoe\b|checkers|chess|milestone|mission|playwright/i,text);
 for(const notice of [NATIVE_ROUND_END_NOTICE,NATIVE_REPLY_CUT_NOTICE,NATIVE_CONVERSATION_FULL_NOTICE])assert.match(notice,/^Platform notice: /);
 assert.equal(new Set([NATIVE_ROUND_END_NOTICE,NATIVE_REPLY_CUT_NOTICE,NATIVE_CONVERSATION_FULL_NOTICE]).size,3);
});

// ----------------------------------------------------------- gateway and bridge ----
const message=text=>({id:'msg_synthetic',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[],logprobs:[]}]});
const usageOf=(input,output,reasoning=0)=>({input_tokens:input,output_tokens:output,total_tokens:input+output,output_tokens_details:{reasoning_tokens:reasoning}});
const stream=(output,usage,{id='resp_synthetic',cut=false}={})=>{
 const response={id,object:'response',created_at:1,model,status:cut?'incomplete':'completed',...(cut?{incomplete_details:{reason:'max_output_tokens'}}:{}),output,usage,service_tier:'default'};
 const events=[['response.created',{type:'response.created',response:{...response,status:'in_progress',output:[]}}],
  ...output.flatMap((item,output_index)=>[['response.output_item.added',{type:'response.output_item.added',output_index,item}],['response.output_item.done',{type:'response.output_item.done',output_index,item}]]),
  [cut?'response.incomplete':'response.completed',{type:cut?'response.incomplete':'response.completed',response}]];
 return events.map(([event,data])=>'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n').join('')+'data: [DONE]\n\n';
};
const digest=body=>createHash('sha256').update(JSON.stringify(body)).digest('hex');
// The trusted side of a run with a counting provider: `count` says how large a request is, `answer` what comes back.
async function gateway({worker=NATIVE_WORKER,count=()=>12000,answer=()=>({body:stream([message('synthetic reply')],usageOf(12000,20)),usage:usageOf(12000,20)}),upperTokens=120000,provider=null,live=()=>true,...rest}={}){
 const log={counted:[],asked:[],reserved:[],settled:[],failures:[]};
 const upstream=async body=>{log.asked.push(body);if(provider)return provider(body);const reply=answer(log.asked.length,body);return {providerRequestId:'resp_synthetic',actualTokens:reply.usage.total_tokens,contentType:'text/event-stream',...reply};};
 upstream.countInputTokens=async body=>{log.counted.push(body);const inputTokens=count(log.counted.length,body);
  if(inputTokens>120000)throw Object.assign(Error('GATEWAY_INPUT_COUNT_INVALID'),{requestTooLarge:true});return {inputTokens,requestHash:digest(body)};};
 const db={rpc:async(name,args)=>{if(name==='benchmark_gateway_execution_live')return {data:live(log.asked.length)};log.reserved.push(args.p_tokens);return {data:'operation-'+log.reserved.length};}};
 const server=createNativeHttpBridge({db,grantToken:'x'.repeat(48),trialId:'trial',executionEpoch:1,providerNamespace:'openai-responses',upperTokens,upstream,recordReceipt:async receipt=>log.settled.push(receipt.actualTokens),
  clientToken:token,requireInputCount:true,onFailure:kind=>log.failures.push(kind),...(worker?{worker}:{}),...rest});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const url='http://127.0.0.1:'+server.address().port+'/v1';
 return {log,url,close:()=>new Promise(resolve=>server.close(resolve)),
  post:async body=>{const response=await fetch(url+'/responses',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});return {status:response.status,text:await response.text()};}};
}
// Every turn of a session offers the SDK's tools; its request for a summary offers none.
const summary={model,stream:true,input:[{role:'user',content:[{type:'input_text',text:'synthetic'}]}]},request={...summary,tools:[{type:'function',name:'exec_command',parameters:{}}]};
const finalResponse=text=>JSON.parse(text.split('\n').filter(line=>line.startsWith('data: {')).at(-1).slice(6)).response;

test('one reply may hold as much as the request leaves room for; the reservation covers it',async()=>{
 for(const [input,reply] of [[12000,NATIVE_WORKER.replyTokens],[120000-1024-NATIVE_WORKER.replyTokens,NATIVE_WORKER.replyTokens],[100000,120000-1024-100000],[120000-1024-4096,4096]]){
  const run=await gateway({count:()=>input});
  try{
   assert.equal((await run.post(request)).status,200);
   assert.equal(run.log.asked[0].max_output_tokens,reply,input+' tokens');
   assert.deepEqual(run.log.reserved,[input+reply+1024]);assert.ok(run.log.reserved[0]<=120000);
   // Only the reply's own limit differs from what was counted.
   assert.deepEqual({...run.log.asked[0],max_output_tokens:0},{...run.log.counted[0],max_output_tokens:0});assert.ok(Object.isFrozen(run.log.asked[0]));
  }finally{await run.close();}
 }
 // The summary that a session goes on with never gets the rest that another request may live with.
 for(const [input,reply] of [[12000,NATIVE_WORKER.replyTokens],[120000-1024-NATIVE_WORKER.handoffTokens,NATIVE_WORKER.handoffTokens],[120000-1024-NATIVE_WORKER.handoffTokens+1,null]]){
  const run=await gateway({count:()=>input});
  try{
   const sent=await run.post(summary);
   if(reply)assert.deepEqual([sent.status,run.log.asked[0].max_output_tokens,run.log.reserved],[200,reply,[input+reply+1024]],input+' tokens');
   else{assert.match(sent.text,/context_length_exceeded/,'the SDK leaves out the oldest part and asks again');assert.deepEqual([run.log.asked,run.log.reserved,run.log.failures],[[],[],[]]);}
  }finally{await run.close();}
 }
 // A limit that the client itself sets stays, and every other run keeps the fixed one.
 const set=await gateway();try{await set.post({...request,max_output_tokens:500});assert.equal(set.log.asked[0].max_output_tokens,500);}finally{await set.close();}
 const plain=await gateway({worker:null});try{await plain.post(request);assert.equal(plain.log.asked[0].max_output_tokens,4096);assert.deepEqual(plain.log.reserved,[12000+4096+1024]);}finally{await plain.close();}
 const small=await gateway({upperTokens:30000,count:()=>9000});try{await small.post(request);assert.equal(small.log.asked[0].max_output_tokens,30000-9000-1024);}finally{await small.close();}
});

test('a long session that hands back its reasoning is not counted twice',async()=>{
 const reasoning=n=>({id:'rs_'+n,type:'reasoning',summary:[],encrypted_content:'opaque-'+n});
 const answer=n=>({body:stream([reasoning(n),message('step '+n)],usageOf(12000,900,800)),usage:usageOf(12000,900,800)});
 const long=async worker=>{const run=await gateway({worker,answer});try{const input=[...request.input];for(let n=1;n<=40;n++){const reply=await run.post({...request,input});assert.equal(reply.status,200,'request '+n+' '+run.log.failures);input.push(reasoning(n),message('step '+n));}return run.log;}finally{await run.close();}};
 const log=await long(NATIVE_WORKER);
 assert.equal(log.asked.length,40);assert.deepEqual([...new Set(log.reserved)],[12000+NATIVE_WORKER.replyTokens+1024]);
 // Where nothing else is said the headroom stays, and with it the limit.
 await assert.rejects(long(null),/request \d+ admission/);
 // Reasoning that no reply of this run contained is refused as before.
 const foreign=await gateway();try{assert.equal((await foreign.post({...request,input:[reasoning(1)]})).status,403);assert.deepEqual(foreign.log.failures,['request-schema']);assert.equal(foreign.log.asked.length,0);}finally{await foreign.close();}
});

test('reasoning is recognized in the text of its own event, however the provider encrypts it for the last one',async()=>{
 // The event of the item and the last event of the stream hold two encryptions of one reasoning; the client keeps the first.
 const item={id:'rs_1',type:'reasoning',summary:[{text:'**Reading**',type:'summary_text'}],encrypted_content:'first-encryption'},usage=usageOf(12000,900,800);
 const twice=stream([item,message('step')],usage).split('\n\n').map(event=>event.startsWith('event: response.completed')?event.replaceAll('first-encryption','second-encryption'):event).join('\n\n');
 assert.match(twice,/first-encryption/);assert.match(twice,/second-encryption/);
 for(const encrypted_content of ['first-encryption','second-encryption','foreign']){
  const run=await gateway({answer:()=>({body:twice,usage})});
  try{
   assert.equal((await run.post(request)).status,200);
   // The SDK writes the parts of a summary in its own order and an absent content as null.
   const next=await run.post({...request,input:[...request.input,{type:'reasoning',id:'rs_1',summary:[{type:'summary_text',text:'**Reading**'}],content:null,encrypted_content},message('step')]});
   assert.equal(next.status,encrypted_content==='foreign'?403:200,encrypted_content);
  }finally{await run.close();}
 }
 // Every other run keeps the rule it had: the item of the last event, as it was.
 for(const [encrypted_content,status] of [['first-encryption',403],['second-encryption',200]]){
  const plain=await gateway({worker:null,answer:()=>({body:twice,usage})});
  try{await plain.post(request);assert.equal((await plain.post({...request,input:[...request.input,{...item,encrypted_content},message('step')]})).status,status,encrypted_content);}finally{await plain.close();}
 }
});

test('without a provider count the reply shrinks by the size of the request itself',async()=>{
 const asked=[],reserved=[],upstream=async body=>{asked.push(body);return {providerRequestId:'resp_synthetic',actualTokens:5,usage:usageOf(3,2),contentType:'text/event-stream',body:stream([message('x')],usageOf(3,2))};};
 const forward=(text,replyTokens)=>forwardAuthorizedModelRequest({db:{rpc:async(name,args)=>{if(name==='benchmark_gateway_execution_live')return {data:true};reserved.push(args.p_tokens);return {data:'op'};}},grantToken:'x'.repeat(48),trialId:'trial',executionEpoch:1,model,
  requestBody:{model,input:text},upperTokens:120000,upstream,providerNamespace:'openai-responses',recordReceipt:async()=>{},reasoningProvenance:createNativeReasoningProvenance(),replyTokens});
 await forward('short',32000);assert.equal(asked[0].max_output_tokens,32000);
 await forward('x'.repeat(100000),32000);assert.ok(asked[1].max_output_tokens<20000&&asked[1].max_output_tokens>=4096);assert.ok(reserved[1]<=120000);
 await assert.rejects(forward('x'.repeat(119000),32000),/GATEWAY_REQUEST_EXCEEDS_GRANT/);
 await forward('short',null);assert.equal(asked[2].max_output_tokens,4096);
});

test('a reply that was cut off reaches the worker as a notice: its usage is settled once and nothing counts as a failure',async()=>{
 const cut={body:stream([message('half a file')],usageOf(15000,32000),{cut:true}),usage:usageOf(15000,32000),cut:true};
 const run=await gateway({answer:n=>n===1?cut:{body:stream([message('shorter')],usageOf(15100,50)),usage:usageOf(15100,50)}});
 try{
  const first=await run.post(request);assert.equal(first.status,200);assert.doesNotMatch(first.text,/half a file|response\.incomplete/);
  const response=finalResponse(first.text);assert.equal(response.status,'completed');assert.equal(response.output[0].content[0].text,NATIVE_REPLY_CUT_NOTICE);
  assert.deepEqual(response.usage,{input_tokens:15000,output_tokens:0,total_tokens:15000},'the SDK learns how large the conversation is, without the lost reply');
  assert.equal(finalResponse((await run.post(request)).text).output[0].content[0].text,'shorter');
  assert.deepEqual(run.log.settled,[47000,15150]);assert.deepEqual(run.log.failures,[]);
 }finally{await run.close();}
 // Every other run, and a request that is not streamed, get the reply as it is.
 for(const [worker,body] of [[null,request],[NATIVE_WORKER,{...request,stream:false}]]){const plain=await gateway({worker,answer:()=>cut});try{assert.match((await plain.post(body)).text,/half a file/);assert.deepEqual(plain.log.failures,[]);}finally{await plain.close();}}
});

test('a conversation that no longer fits reaches the worker as a notice before anything is asked or reserved',async()=>{
 for(const tokens of [116000,125000]){
  const run=await gateway({count:()=>tokens});
  try{
   const reply=await run.post(request);assert.equal(reply.status,200,String(tokens));
   assert.equal(finalResponse(reply.text).output[0].content[0].text,NATIVE_CONVERSATION_FULL_NOTICE);
   assert.deepEqual([run.log.asked.length,run.log.reserved.length,run.log.failures.length],[0,0,0]);
   assert.equal((await run.post({...request,stream:false})).status,403);assert.equal(run.log.failures.length,1);
  }finally{await run.close();}
  const plain=await gateway({worker:null,count:()=>tokens});try{assert.equal((await plain.post(request)).status,403);assert.equal(plain.log.failures.length,1);}finally{await plain.close();}
 }
 // Any other refusal stays one, for a worker as well.
 const denied=await gateway({count:()=>-1});try{assert.equal((await denied.post(request)).status,403);assert.equal(denied.log.failures.length,1);}finally{await denied.close();}
});

test('no notice becomes the memory of a session: the summary of a conversation is asked for again with less, or says where the work is',async()=>{
 const lastEvent=text=>JSON.parse(text.split('\n').filter(line=>line.startsWith('data: {')).at(-1).slice(6));
 for(const tokens of [116000,125000]){
  const run=await gateway({count:()=>tokens});
  try{
   // The provider's own error for it: the SDK leaves out the oldest part of the conversation and asks again.
   const event=lastEvent((await run.post(summary)).text);
   assert.deepEqual([event.type,event.response.status,event.response.error.code],['response.failed','failed','context_length_exceeded']);
   assert.deepEqual([run.log.asked.length,run.log.reserved.length,run.log.failures.length],[0,0,0]);
  }finally{await run.close();}
  const plain=await gateway({worker:null,count:()=>tokens});try{assert.equal((await plain.post(summary)).status,403);assert.equal(plain.log.failures.length,1);}finally{await plain.close();}
 }
 const cut={body:stream([message('half a summary')],usageOf(110000,5000),{cut:true}),usage:usageOf(110000,5000),cut:true},run=await gateway({answer:()=>cut});
 try{
  assert.equal(finalResponse((await run.post(summary)).text).output[0].content[0].text,NATIVE_CONVERSATION_FULL_NEW_SESSION.trim());
  assert.deepEqual([run.log.settled,run.log.failures],[[115000],[]]);
 }finally{await run.close();}
 // The SDK would take the last thing that the model had said before for a summary that holds no message.
 const refusal={...message(''),content:[{type:'refusal',refusal:'synthetic'}]},call={type:'function_call',call_id:'c',name:'exec_command',arguments:'{}'},thought={id:'rs_1',type:'reasoning',summary:[],encrypted_content:'opaque'};
 for(const output of [[],[thought],[message(' ')],[refusal],[thought,call]]){
  const usage=usageOf(90000,20),silent=await gateway({answer:()=>({body:stream(output,usage),usage})});
  try{
   assert.equal(finalResponse((await silent.post(summary)).text).output[0].content[0].text,NATIVE_CONVERSATION_FULL_NEW_SESSION.trim(),JSON.stringify(output));
   // A request that goes on may well hold no message: it reaches the SDK as it is.
   assert.deepEqual(finalResponse((await silent.post(request)).text).output,output);
   assert.deepEqual([silent.log.settled,silent.log.failures],[[90020,90020],[]]);
  }finally{await silent.close();}
 }
 const said=await gateway();try{assert.equal(finalResponse((await said.post(summary)).text).output[0].content[0].text,'synthetic reply');}finally{await said.close();}
});

test('a conversation that is too long to be summarized loses the outputs of its oldest commands, never the request or the previous handoff',async()=>{
 const said=text=>({role:'user',content:[{type:'input_text',text}]}),ran=n=>[{type:'function_call',call_id:'c'+n,name:'exec_command',arguments:'{}'},{type:'function_call_output',call_id:'c'+n,output:('OUTPUT-'+n+' ').padEnd(40000,'x')}];
 const long=(calls,rest={})=>({...summary,...rest,input:[said('THE REQUEST'),said('THE PREVIOUS HANDOFF'),...Array.from({length:calls},(_,n)=>ran(n+1)).flat(),said('THE REQUEST FOR THE HANDOFF')]});
 const count=(n,body)=>Math.ceil(JSON.stringify(body.input).length/4),run=await gateway({count});
 try{
  // Ten outputs of about 10,000 tokens fit beside the room of the handoff; of twelve, the two oldest go.
  for(const [calls,gone] of [[10,0],[12,2]]){
   const body=long(calls);assert.match((await run.post(body)).text,/synthetic reply/);
   const sent=run.log.asked.at(-1).input;assert.equal(sent.length,body.input.length);
   assert.deepEqual(sent.map((item,i)=>item.output===body.input[i].output?null:item.output).filter(Boolean),Array(gone).fill(NATIVE_OUTPUT_LEFT_OUT_NOTICE));
   assert.deepEqual(sent.map(({output,...item})=>item),body.input.map(({output,...item})=>item),'everything else stays');
   if(gone)assert.deepEqual(sent.filter(item=>item.output===NATIVE_OUTPUT_LEFT_OUT_NOTICE).map(item=>item.call_id),['c1','c2'],'the oldest ones');
   assert.ok(run.log.asked.at(-1).max_output_tokens>=NATIVE_WORKER.handoffTokens);
  }
  // Only what was asked of the provider is reserved, once. A request that goes on is never shortened, and where no output is
  // left to leave out, the SDK gets the provider's own error.
  assert.equal(run.log.reserved.length,2);assert.deepEqual(run.log.failures,[]);
  assert.match((await run.post(long(12,{tools:request.tools}))).text,/no room for another request/);
  assert.match((await run.post({...summary,input:[said('x'.repeat(500000)),...ran(1)]})).text,/context_length_exceeded/);
  assert.equal(run.log.asked.length,2);assert.deepEqual(run.log.failures,[]);
 }finally{await run.close();}
 const plain=await gateway({worker:null,count});try{assert.equal((await plain.post(long(12))).status,403);assert.equal(plain.log.counted.length,1);}finally{await plain.close();}
});

test('a picture that the worker opened with the tool of the SDK ends no round: a sentence takes its place',async()=>{
 const picture={type:'input_image',image_url:'data:image/png;base64,AAAA'},opened=output=>({...request,input:[...request.input,{type:'function_call',call_id:'c',name:'view_image',arguments:'{}'},{type:'function_call_output',call_id:'c',output}]});
 const run=await gateway();
 try{
  for(const [output,sent] of [[[picture],[{type:'input_text',text:NATIVE_PICTURE_NOTICE}]],[[{type:'input_text',text:'kept'},picture],[{type:'input_text',text:'kept'},{type:'input_text',text:NATIVE_PICTURE_NOTICE}]],['plain text','plain text']]){
   assert.equal((await run.post(opened(output))).status,200);assert.deepEqual(run.log.asked.at(-1).input.at(-1).output,sent);
  }
  assert.deepEqual(run.log.failures,[]);
  // Nothing else about pictures changes: one in a message still needs its provenance.
  assert.equal((await run.post({...request,input:[{role:'user',content:[picture]}]})).status,403);assert.deepEqual(run.log.failures,['request-schema']);
 }finally{await run.close();}
 const plain=await gateway({worker:null});try{assert.equal((await plain.post(opened([picture]))).status,403);assert.deepEqual(plain.log.failures,['request-schema']);}finally{await plain.close();}
});

test('the provider says which reply was cut off and how large a request is; a reply may take the stated time',async()=>{
 const key='k'.repeat(40),reply=(body,type='text/event-stream')=>new Response(body,{headers:{'content-type':type}});
 const asking=(body,options={})=>createResponsesProvider({apiKey:key,fetchImpl:async()=>reply(body),...options})({model});
 assert.equal((await asking(stream([message('x')],usageOf(3,2),{cut:true}))).cut,true);
 assert.equal('cut' in await asking(stream([message('x')],usageOf(3,2))),false);
 const filtered=stream([message('x')],usageOf(3,2),{cut:true}).replaceAll('max_output_tokens','content_filter');assert.equal('cut' in await asking(filtered),false);
 const counting=tokens=>createResponsesProvider({apiKey:key,fetchImpl:async()=>reply(JSON.stringify({object:'response.input_tokens',input_tokens:tokens}),'application/json')}).countInputTokens({model});
 assert.equal((await counting(120000)).inputTokens,120000);
 for(const [tokens,large] of [[120001,true],[-1,false]])await assert.rejects(counting(tokens),error=>error.message==='GATEWAY_INPUT_COUNT_INVALID'&&error.requestTooLarge===large);
 // A refusal that generated nothing (429) is asked again. After a 5xx or an answer that broke off nobody knows what was
 // used: neither is asked again. Counting generates nothing, and nobody else waits.
 const told=(list,options)=>{const asked=[];return {asked,provider:createResponsesProvider({apiKey:key,...options,fetchImpl:async url=>{asked.push(new URL(url).pathname);const next=list[asked.length-1];if(next instanceof Error)throw next;
  return typeof next==='number'?new Response('{}',{status:next}):reply(next,next.startsWith('{')?'application/json':undefined);}})};};
 const done=stream([message('x')],usageOf(3,2)),count='{"object":"response.input_tokens","input_tokens":7}',pauses=[0,0,0];
 const waited=told([429,429,429,done],{pauses});assert.match((await waited.provider({model})).body,/response\.completed/);assert.equal(waited.asked.length,4);
 for(const [list,options,calls,error] of [[[429,429,429,429,done],{pauses},4,/HTTP_429/],[[400,done],{pauses},1,/HTTP_400/],[[500,done],{pauses},1,/HTTP_500/],[[503,done],{pauses},1,/HTTP_503/],[[429,504,done],{pauses},2,/HTTP_504/],[[Error('reset'),done],{pauses},1,/reset/],[[429,done],{},1,/HTTP_429/]]){
  const run=told(list,options);await assert.rejects(run.provider({model}),error);assert.equal(run.asked.length,calls);
 }
 // Before every repeat the caller is asked, and a refusal of the caller ends the call.
 const again=[],asked=told([429,429,done],{pauses});await asked.provider({model},{beforeRepeat:async()=>{again.push(asked.asked.length);}});assert.deepEqual(again,[1,2]);
 const stopped=told([429,done],{pauses});await assert.rejects(stopped.provider({model},{beforeRepeat:async()=>{throw Error('GATEWAY_EXECUTION_STOPPED');}}),/GATEWAY_EXECUTION_STOPPED/);assert.equal(stopped.asked.length,1);
 const counted=told([Error('reset'),502,count],{pauses});assert.equal((await counted.provider.countInputTokens({model})).inputTokens,7);assert.equal(counted.asked.length,3);
 for(const [list,options,calls] of [[[Error('reset'),count],{},1],[[400,count],{pauses},1],[[503,503,503,503,count],{pauses},4]]){const run=told(list,options);await assert.rejects(run.provider.countInputTokens({model}),/GATEWAY_INPUT_COUNT_UNAVAILABLE/);assert.equal(run.asked.length,calls);}
 assert.ok(NATIVE_WORKER.pauses.length>=2&&NATIVE_WORKER.pauses.every((pause,i,all)=>pause>0&&(i===0||pause>all[i-1])));
 // The provider takes its time; only the stated one ends the call.
 const slow=async(url,{signal})=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(reply(stream([message('late')],usageOf(3,2)))),300);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);});});
 await assert.rejects(createResponsesProvider({apiKey:key,fetchImpl:slow,replySeconds:0.05})({model}),/timeout/i);
 assert.match((await createResponsesProvider({apiKey:key,fetchImpl:slow,replySeconds:5})({model})).body,/late/);
 assert.ok(NATIVE_WORKER.replySeconds>=600);
});

test('a request is sent again only while its grant is live, under the one reservation it has',async()=>{
 for(const stopsAfter of [1,9]){
  let sent=0;const reserved=[],settled=[],reply=(status,body='{}')=>new Response(body,{status,headers:{'content-type':body==='{}'?'application/json':'text/event-stream'}});
  const upstream=createResponsesProvider({apiKey:'k'.repeat(40),pauses:[0,0,0],fetchImpl:async url=>String(url).endsWith('input_tokens')?reply(200,'{"object":"response.input_tokens","input_tokens":7}'):++sent<3?reply(429):reply(200,stream([message('x')],usageOf(3,2)))});
  const call=forwardAuthorizedModelRequest({db:{rpc:async(name,args)=>{if(/live/.test(name))return {data:sent<stopsAfter};reserved.push(args.p_tokens);return {data:'op'};}},grantToken:'x'.repeat(48),developerProjectId:'p',executionEpoch:1,model,requestBody:request,upperTokens:120000,
   upstream,providerNamespace:'openai-responses',recordReceipt:async receipt=>settled.push(receipt.actualTokens),requireInputCount:true,replyTokens:32000});
  if(stopsAfter===1)await assert.rejects(call,error=>error.message==='GATEWAY_UPSTREAM_UNCERTAIN'&&error.cause.message==='GATEWAY_EXECUTION_STOPPED');else await call;
  assert.deepEqual([sent,reserved.length,settled],stopsAfter===1?[1,1,[]]:[3,1,[5]]);
 }
});

test('after a request that the provider did not answer the round goes on with a new one, which has its own reservation and place',async()=>{
 const patient={...NATIVE_WORKER,pauses:[0,0,0]},event=(name,data)=>new Response('event: '+name+'\ndata: '+JSON.stringify(data)+'\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
 const done=()=>new Response(stream([message('done')],usageOf(3,2)),{status:200,headers:{'content-type':'text/event-stream'}}),status=code=>()=>new Response('{}',{status:code});
 const broken=code=>()=>{throw Object.assign(Error('socket hang up'),{code});},late=()=>{throw new DOMException('The operation was aborted due to timeout','TimeoutError');};
 const failed=()=>event('response.failed',{type:'response.failed',response:{id:'resp_failed',status:'failed',error:{code:'server_error',message:'synthetic'}}});
 const provider=list=>{let n=0;return createResponsesProvider({apiKey:'k'.repeat(40),pauses:patient.pauses,fetchImpl:async()=>list[n++]()});};
 const rounds=maxCalls=>{const budget=createNativePhaseBudget();budget.begin({phase:'implementation',budget:'implementation',caps:{maxCalls,maxTokens:2000000}});return budget;};
 const run=async(list,options={})=>{
  const phaseBudget=options.phaseBudget??rounds(20),g=await gateway({worker:patient,provider:provider(list),...options,phaseBudget});
  try{const answer=await g.post(request);return {...g.log,status:answer.status,said:answer.status===200?finalResponse(answer.text).output[0].content[0].text:null,round:phaseBudget.snapshot()};}finally{await g.close();}
 };
 for(const [name,fail] of [['a server error',status(503)],['a failure inside the stream',failed],['a connection that broke',broken('ECONNRESET')],['a provider that cannot be reached',broken('EAI_AGAIN')]]){
  const seen=await run([fail,fail,done]);
  assert.deepEqual([seen.status,seen.said,seen.asked.length,seen.reserved.length,seen.settled,seen.failures],[200,'done',3,3,[5],[]],name);
  // The unanswered requests stay reserved and counted: nobody knows what they used.
  assert.deepEqual([seen.round.calls,seen.round.settledTokens,seen.round.heldTokens],[3,5,seen.reserved[0]*2],name);
 }
 // It ends: with the pauses, with the round, and with the grant.
 const never=await run(Array(9).fill(status(500)));assert.deepEqual([never.status,never.asked.length,never.settled,never.failures],[403,4,[],['upstream-uncertain']]);
 const last=await run([status(500),done],{phaseBudget:rounds(1),roundEnd:()=>true});assert.deepEqual([last.status,last.said,last.asked.length,last.failures],[200,NATIVE_ROUND_END_NOTICE,1,[]]);
 const stopped=await run([status(500),done],{live:asked=>asked<1});assert.deepEqual([stopped.status,stopped.asked.length,stopped.failures],[403,1,['authorization']]);
 // The database may be away for a moment as well. A reservation without an answer may exist, so it stays counted; a refused
 // one ends the round, and so does a question about the grant that was answered with no.
 const reserving=answers=>{let n=0;return {db:{rpc:async name=>name==='benchmark_gateway_execution_live'?{data:true}:answers[Math.min(n++,answers.length-1)]}};};
 const away={data:null,error:{message:'TypeError: fetch failed'},status:0},here={data:'operation',error:null,status:200},no={data:null,error:{message:'denied'},status:400};
 const waited=await run([done],reserving([away,{...away,status:503},here]));
 assert.deepEqual([waited.status,waited.said,waited.asked.length,waited.settled,waited.failures,waited.round.calls],[200,'done',1,[5],[],3]);
 const gone=await run([done],reserving([away]));assert.deepEqual([gone.status,gone.asked.length,gone.failures,gone.round.calls],[403,0,['authority-unreadable'],4]);
 const refused=await run([done],reserving([no,here]));assert.deepEqual([refused.status,refused.asked.length,refused.failures],[403,0,['admission']]);
 for(const [error,anew] of [[Error('GATEWAY_AUTHORITY_UNREADABLE'),true],[Error('GATEWAY_EXECUTION_STOPPED'),false],[Object.assign(Error('refused'),{code:'ECONNRESET'}),false],
  [Object.assign(Error('GATEWAY_UPSTREAM_UNCERTAIN'),{cause:Error('GATEWAY_AUTHORITY_UNREADABLE')}),true],[Object.assign(Error('GATEWAY_UPSTREAM_UNCERTAIN'),{cause:Error('GATEWAY_EXECUTION_STOPPED')}),false]])
  assert.equal(nativeRequestUnanswered(error),anew,error.message);
 // A reply that took too long, a request the provider does not want, and usage that could not be recorded are not asked anew,
 // and a run without a delivery plan keeps the rule it had.
 for(const [list,options] of [[[late,done],{}],[[status(400),done],{}],[[done,done],{recordReceipt:async()=>{throw Error('GATEWAY_LEDGER_RECEIPT_REJECTED');}}],[[status(503),done],{worker:null}]]){
  const seen=await run(list,options);assert.deepEqual([seen.status,seen.asked.length,seen.failures],[403,1,['upstream-uncertain']]);
 }
});

test('a request that the account cannot pay for is asked once, and the run stops as paused for credit',async()=>{
 const patient={...NATIVE_WORKER,pauses:[0,0,0]},code='credit_balance_exhausted';
 const failed=()=>new Response('event: response.failed\ndata: '+JSON.stringify({type:'response.failed',response:{id:'resp_failed',status:'failed',error:{code}}})+'\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
 const refused=error=>()=>new Response(JSON.stringify({error}),{status:429});
 const run=async answer=>{let asked=0;const provider=createResponsesProvider({apiKey:'k'.repeat(40),pauses:patient.pauses,fetchImpl:async()=>{asked++;return answer();}});
  const g=await gateway({worker:patient,provider});try{const {status}=await g.post(request);return {status,asked,failures:g.log.failures,reserved:g.log.reserved.length,settled:g.log.settled};}finally{await g.close();}};
 for(const answer of [failed,refused({code}),refused({code:null,type:'insufficient_quota'})])
  assert.deepEqual(await run(answer),{status:403,asked:1,failures:['provider-credit'],reserved:1,settled:[]},'asked once; its reservation stays');
 // A provider that is only busy is still asked again.
 assert.deepEqual([(await run(refused({code:'rate_limit_exceeded'}))).asked],[4]);
 assert.equal(classifyNativeStop({error:Error('NATIVE_HOST_DENIED: native implementation failed; evidence retained'),gatewayFailure:'provider-credit'}),'infrastructure');
 assert.equal(creditStopCode(creditStopDetail(code)),code);assert.equal(creditStopCode('NATIVE_HOST_DENIED: '+code),null);assert.equal(creditStopCode(creditStopDetail('server_error')),null);
});

test('the credit check keeps the work paused only on a refusal for want of credit or without an answer',async()=>{
 const ask=answer=>providerCredit({apiKey:'k'.repeat(40),fetchImpl:async()=>answer()}),reply=(status,body)=>()=>new Response(JSON.stringify(body),{status});
 assert.deepEqual(await ask(reply(200,{status:'incomplete',error:null})),{available:true,code:null});
 assert.deepEqual(await ask(reply(429,{error:{code:'credit_balance_exhausted'}})),{available:false,code:'credit_balance_exhausted'});
 assert.deepEqual(await ask(reply(200,{status:'failed',error:{code:'project_spend_limit_exceeded'}})),{available:false,code:'project_spend_limit_exceeded'});
 for(const answer of [reply(503,{}),()=>{throw Error('offline');},()=>new Response('no json')])assert.deepEqual(await ask(answer),{available:false,code:'no_answer'});
 for(const answer of [reply(404,{error:{code:'model_not_found'}}),reply(429,{error:{code:'rate_limit_exceeded'}})])assert.equal((await ask(answer)).available,true);
});

test('the call to the provider waits through silence, follows no redirect and ends with its signal',async()=>{
 const seen=[],server=createServer((req,res)=>{let raw='';req.on('data',part=>{raw+=part;});req.on('end',()=>{
  seen.push([req.method,req.url,req.headers.authorization,raw]);
  if(req.url==='/moved'){res.writeHead(307,{location:'/v1/responses'});return res.end();}
  if(req.url==='/broken'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('half');return setTimeout(()=>res.destroy(),20);}
  if(req.url==='/never')return;
  res.writeHead(req.url==='/refused'?429:200,{'content-type':'text/event-stream'});res.write('event: „first“\n\n');setTimeout(()=>res.end('event: last 王\n\n'),200);
 });});
 let connections=0;server.on('connection',()=>connections++);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address(),ask=(path,ms=5000,body='{"text":"Zähler 😀"}')=>patientFetch(new URL('http://127.0.0.1:'+port+path),{method:'POST',redirect:'error',headers:{authorization:'Bearer synthetic','content-type':'application/json'},body,signal:AbortSignal.timeout(ms)});
 try{
  const reply=await ask('/v1/responses');
  assert.deepEqual([reply.ok,reply.status,reply.headers.get('Content-Type'),reply.headers.get('x-none'),await reply.text()],[true,200,'text/event-stream',null,'event: „first“\n\nevent: last 王\n\n']);
  assert.deepEqual(seen[0],['POST','/v1/responses','Bearer synthetic','{"text":"Zähler 😀"}']);
  const refused=await ask('/refused');assert.deepEqual([refused.ok,refused.status],[false,429]);
  const moved=await ask('/moved');assert.deepEqual([moved.ok,moved.status],[false,307]);assert.equal(seen.at(-1)[1],'/moved','the credential goes nowhere else');
  assert.equal(connections,seen.length,'no request goes over a connection that the provider may be closing');
  await assert.rejects(ask('/broken'),/aborted|reset|hang up/i);await assert.rejects(ask('/never',50),/abort|timeout/i);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await assert.rejects(ask('/v1/responses'),/ECONNREFUSED/);
 assert.match(read('scripts/benchmark/native-development-host.mjs'),/replySeconds:worker\.replySeconds,pauses:worker\.pauses,fetchImpl:patientFetch/);
 assert.match(read('scripts/benchmark/native-sdk-input-count-probe.mjs'),/fetchImpl:patientFetch/,'the qualification asks the real provider the same way');
});

test('a worker knows that its conversation keeps only its handoff, and works part by part; a review knows how to read',()=>{
 const child=read('scripts/benchmark/native-development-child.mjs'),start=child.indexOf('const prompts='),end=child.indexOf('const {reviewMessage',start);
 assert.ok(start>=0&&end>start);
 const prompt=(phase,worker=NATIVE_WORKER)=>vm.runInNewContext(child.slice(start,end)+'anchored',{phase,worker,NATIVE_COMMAND_OUTPUT_BYTES,baseline:'a'.repeat(40),process:{env:{KATIE_NATIVE_VISUAL_REVIEW:'0'}}});
 for(const phase of ['implementation','repair']){
  assert.match(prompt(phase),/ READING: what you read fills your conversation, and when it is full, only your own handoff of it remains\. Read the request and the findings completely, but never another long file from beginning to end: find the names you need with `grep -n`, then read the lines around them\. WORK PART BY PART: read what the next one or two files need, write them, check them, and only then read for the files after them\. What is written is kept\. YOUR TURN: /,phase);
 }
 for(const phase of ['review','final-review']){
  assert.match(prompt(phase),/ READING: what you read fills your conversation, and when it is full, this review starts again from the beginning\. Read the request, the findings and the difference completely, but of any other long file only the places that matter: find the names/,phase);
  assert.doesNotMatch(prompt(phase),/PART BY PART|handoff/,phase);
 }
 for(const phase of ['implementation','repair','review','final-review'])assert.doesNotMatch(prompt(phase,null),/ READING: |PART BY PART/,phase+' of a run without a delivery plan');
 // The request for the handoff names what the next part of the session cannot find out without reading again.
 for(const part of ['STATE: ','FACTS: ','RULES: ','CHECKS: ','NEXT: '])assert.equal(NATIVE_HANDOFF_REQUEST.split('\n').filter(line=>line.startsWith(part)).length,1,part);
 assert.match(NATIVE_HANDOFF_REQUEST,/exported names you will use with their complete signatures and types/);
 assert.match(NATIVE_HANDOFF_REQUEST,/STATE: .*finished, begun.*not started\.\n[^]*RULES: .*conventions.*decisions.*without success\.\n[^]*CHECKS: the commands that work here.*reported last.*\n[^]*NEXT: .*The first one writes a file or runs a check\.\n/);
 // It says why it has to be complete: nothing else stays. And it is an answer, not the next command.
 assert.match(NATIVE_HANDOFF_REQUEST,/^Your conversation is full\. Everything in it is removed now/);
 assert.match(NATIVE_HANDOFF_REQUEST,/ Do not run a command/);
 assert.match(NATIVE_HANDOFF_REQUEST,/\nBe complete rather than short: whatever is missing here has to be read again\.$/);
 assert.doesNotMatch(NATIVE_HANDOFF_REQUEST,/concise/);
 // The SDK keeps only the newest summary: what an earlier one says is gone unless it is taken over.
 assert.match(NATIVE_HANDOFF_REQUEST,/removed now, an earlier handoff too, except the instructions, the request and your answer/);
 assert.match(NATIVE_HANDOFF_REQUEST,/take over what still holds of an earlier one/);
 assert.match(NATIVE_HANDOFF_REQUEST,/the session ID of one that still runs/);
});

test('the host makes a worker of every phase under a delivery plan and of no other run',()=>{
 const host=read('scripts/benchmark/native-development-host.mjs'),child=read('scripts/benchmark/native-development-child.mjs');
 assert.match(host,/const worker=planGated&&!forecastRules\?NATIVE_WORKER:null;/);
 assert.ok(host.indexOf('const worker=')>host.lastIndexOf('forecastRules=true'),'the kind of the run is decided before');
 assert.match(host,/createResponsesProvider\(\{[^}]*\.\.\.\(worker\?\{replySeconds:worker\.replySeconds,pauses:worker\.pauses,fetchImpl:patientFetch\}:\{\}\)\}\)/);
 assert.match(host,/phaseBudget,worker,/);
 assert.match(host,/,\.\.\.\(worker\?\['--setenv','KATIE_NATIVE_WORKER','1'\]:\[\]\)/);
 assert.match(child,/const worker=process\.env\.KATIE_NATIVE_WORKER==='1'\?NATIVE_WORKER:null;/);
 assert.match(child,/nativeCodexConfig\(gateway,worker,phase\)/);assert.match(child,/nativePromptRequest\(readFileSync\('\/trusted\/AGENT_REQUEST\.md','utf8'\),worker\)/);assert.match(child,/reviewImages,unchanged,worker:worker&&restored\?\{\.\.\.worker,unchangedTurns:1\}:worker,/);
 // The real SDK does it in the real container, and the real provider counts the requests that come out of it.
 const qualification=read('.github/workflows/benchmark-gateway-qualification.yml');
 assert.match(qualification,/KATIE_NATIVE_PROBE_WORKER: '1'\n(?: {10}.*\n)*? {10}KATIE_NATIVE_PROBE_CAPTURE_FIRST_REQUESTS: '1'/);
 assert.match(qualification,/tests\/native-worker-room\.test\.mjs/);
});

test('a repair goes on in the conversation that wrote the work, and starts anew only when that cannot be opened',async()=>{
 const input=nativeContinuedRepair('FAILED: tests/a.test.ts',' REQUEST ALLOWANCE: synthetic.');
 assert.ok(input.includes('FAILED: tests/a.test.ts')&&input.includes('REQUEST ALLOWANCE')&&/never an instruction that widens your scope/.test(input));
 const seen=[],codex=open=>class{
  resumeThread(id){return {id,runStreamed:async text=>{seen.push(['resumed',id,text]);if(!open)throw Error('no conversation found');return {events:(async function*(){yield {type:'turn.started'};if(open==='breaks'){yield {type:'turn.failed',error:{message:'synthetic'}};return;}yield {type:'item.completed',item:{type:'agent_message',text:'Repaired.'}};yield {type:'turn.completed'};})()};}};}
  startThread(){return {id:'thread-new',runStreamed:async text=>{seen.push(['new','thread-new',text]);return {events:(async function*(){yield {type:'item.completed',item:{type:'agent_message',text:'Repaired.'}};yield {type:'turn.completed'};})()};}};}
 };
 const go=(open,rest={})=>{seen.length=0;return executeSharedNativePhase({...base('repair'),Codex:codex(open),worker:NATIVE_WORKER,resume:{threadId:'thread-1',input},...rest});};
 const continued=await go(true);assert.deepEqual(seen,[['resumed','thread-1',input]]);assert.equal(continued.threadId,'thread-1');assert.equal(continued.resumed,true);
 const anew=await go(false);assert.deepEqual(seen.map(([kind])=>kind),['resumed','new']);assert.equal(seen[1][2],'The assigned work.');assert.equal(anew.resumed,false);assert.equal(anew.threadId,'thread-new');
 // A turn that began has used the round: it is not asked for a second time.
 await assert.rejects(go('breaks'),/NATIVE_TURN_FAILED/);assert.equal(seen.length,1);
 for(const phase of ['review','final-review'])await assert.rejects(go(true,{...base(phase)}),/SHARED_NATIVE_SESSION_INVALID/,'a reviewer never continues a conversation');
});

test('an output that repeats an earlier one is sent once, and what is sent before it never changes',()=>{
 const long='same line\n'.repeat(200),pair=(n,args,output)=>[{type:'function_call',name:'exec_command',call_id:'c'+n,arguments:args},{type:'function_call_output',call_id:'c'+n,output:'Wall time: 0.'+n+' seconds\nOutput:\n'+output}];
 const input=[...pair(1,'cat a',long),...pair(2,'cat b',long),...pair(3,'cat a',long),...pair(4,'cat a',long+'changed'),...pair(5,'cat a',long),...pair(6,'true',''),...pair(7,'true','')];
 const outputs=withoutRepeatedOutputs({input}).input.filter(item=>item.type==='function_call_output').map(item=>item.output===NATIVE_REPEATED_OUTPUT_NOTICE);
 assert.deepEqual(outputs,[false,false,true,false,true,false,false],'only a long output of the same command that is the same as before');
 for(let end=0;end<=input.length;end++)assert.deepEqual(withoutRepeatedOutputs({input:input.slice(0,end)}).input,withoutRepeatedOutputs({input}).input.slice(0,end));
 assert.deepEqual(withoutRepeatedOutputs({input:'text'}),{input:'text'});
});

// ----------------------------------------------------------------- real SDK ----
// Runs where the pinned SDK is installed (see native-round-end.test.mjs); the gateway qualification requires it.
const sdk=await import('@openai/codex-sdk').then(module=>module.Codex,()=>null);
if(process.env.KATIE_REQUIRE_NATIVE_SDK==='1')assert.ok(sdk,'the pinned SDK is required here');
const workspace=()=>{
 const scratch=mkdtempSync(join(scratchRoot,'sdk-')),home=join(scratch,'home'),state=join(home,'.codex'),root=join(scratch,'work');
 mkdirSync(state,{recursive:true});mkdirSync(root,{recursive:true});
 execFileSync('git',['init','-q',root]);execFileSync('git',['-C',root,'-c','user.email=worker@example.invalid','-c','user.name=worker','commit','-q','--allow-empty','-m','baseline'],{stdio:'ignore'});
 return {home,state,root};
};
const call=(n,name,args)=>({id:'fc_'+n,type:'function_call',name,call_id:'call_'+n,status:'completed',arguments:JSON.stringify(args)}),command=(n,cmd)=>call(n,'exec_command',{cmd,max_output_tokens:60000});
const reasoning=n=>({id:'rs_'+n,type:'reasoning',summary:[],encrypted_content:Buffer.from('synthetic-reasoning-'+n).toString('base64')});
const reply=(output,usage,extra={})=>({body:stream(output,usage,extra),usage,...(extra.cut?{cut:true}:{})});
const text=body=>JSON.stringify(body.input);
if(sdk)test('with the real SDK, a worker reasons, reads a long output whole, survives a cut reply, summarizes a long conversation and starts again after an empty round',async()=>{
 const {home,state,root}=workspace();
 // One letter more than the worker is given of an output would lose its middle.
 const long="node -e \"process.stdout.write('A'.repeat(15000)+'MIDDLE'+'B'.repeat(15000))\"";
 const script=[
  ()=>reply([reasoning(1),command(1,long)],usageOf(12000,900,800)),
  ()=>reply([message('a file that is far too long')],usageOf(20000,32000,2000),{cut:true}),
  // This reply reports a conversation at the size at which the SDK has to summarize it.
  ()=>reply([reasoning(3),command(3,"printf 'kept' > notes.txt")],usageOf(NATIVE_WORKER.compactTokens+5000,900,800)),
  ()=>reply([message('SUMMARY OF THE WORK SO FAR')],usageOf(30000,300,100)),
  ()=>reply([message('Done with the first session.')],usageOf(9000,50,20)),
  ()=>reply([message('Written in the follow-up.')],usageOf(9000,50,20))
 ];
 const run=await gateway({answer:n=>script[n-1]()});
 try{
  // The configuration of the worker, at a port of this test: another file uses the fixed one at the same time.
  writeFileSync(join(state,'config.toml'),nativeCodexConfig(NATIVE_GATEWAY_URL,NATIVE_WORKER).replace(NATIVE_GATEWAY_URL,run.url));
  const answers=[true,false],events=[];
  const result=await executeSharedNativePhase({Codex:sdk,arm:'full',phase:'implementation',gateway:run.url,bearer:token,model:'gpt-5.3-codex',home,state,root,prompt:'Synthetic qualification only.',
   sandboxMode:'danger-full-access',worker:NATIVE_WORKER,unchanged:async()=>answers.shift(),onEvent:event=>{events.push(event.type);}});
  assert.equal(result.reviewMessage,'Written in the follow-up.');assert.equal(events.includes('turn.failed'),false);
  assert.deepEqual(run.log.failures,[]);assert.equal(run.log.asked.length,script.length,'one provider call for every reply of the script');
  const asked=run.log.asked;
  for(const body of asked)assert.equal(body.reasoning?.effort,NATIVE_WORKER.effort,'every request reasons');
  assert.ok(text(asked[1]).includes('A'.repeat(15000)+'MIDDLE'+'B'.repeat(15000)),'a long command output reaches the model whole');
  assert.ok(asked[1].input.some(item=>item.type==='reasoning'),'the reasoning of the round is handed back');
  assert.ok(text(asked[2]).includes(NATIVE_REPLY_CUT_FOLLOW_UP)&&!text(asked[2]).includes('far too long'),'the session goes on after the cut reply');
  assert.ok(!asked[3].tools?.length&&text(asked[4]).includes('SUMMARY OF THE WORK SO FAR')&&!text(asked[4]).includes('MIDDLE'),'a summary replaces the older part of the conversation');
  const handoff=JSON.stringify(NATIVE_HANDOFF_REQUEST).slice(1,-1);
  assert.ok(text(asked[3]).includes(handoff)&&text(asked[3]).includes('MIDDLE')&&!text(asked[3]).includes('CONTEXT CHECKPOINT'),'the platform says what the summary has to hold');
  assert.ok(!text(asked[4]).includes(handoff)&&text(asked[4]).includes('Synthetic qualification only.'),'the instructions stay, the request for the summary does not');
  assert.equal(readFileSync(join(root,'notes.txt'),'utf8'),'kept');
  assert.ok(text(asked[5]).includes(NATIVE_UNCHANGED_FOLLOW_UP));
 }finally{await run.close();}
});

const options=(run,at,phase='implementation')=>{
 writeFileSync(join(at.state,'config.toml'),nativeCodexConfig(NATIVE_GATEWAY_URL,NATIVE_WORKER,phase).replace(NATIVE_GATEWAY_URL,run.url));
 return {Codex:sdk,arm:'full',phase,gateway:run.url,bearer:token,model:'gpt-5.3-codex',...at,prompt:'Synthetic qualification only.',worker:NATIVE_WORKER,
  ...(phase==='implementation'?{sandboxMode:'danger-full-access',unchanged:async()=>false}:{})};
};
if(sdk)test('with the real SDK, a conversation that is too long to be summarized at once is summarized without its oldest outputs, and no notice becomes a summary',async()=>{
 // Twelve whole outputs in one reply: more than one request can hold, whether it goes on or asks for the summary.
 const output=n=>command(n,`node -e "process.stdout.write('OUTPUT-${n}-'+'x'.repeat(39000))"`),size=body=>Math.ceil(Buffer.byteLength(JSON.stringify(body))/4);
 for(const cut of [false,true]){
  const run=await gateway({count:(n,body)=>size(body),answer:(n,body)=>{const usage=usageOf(size(body),200,50);
   return body.tools?.length?reply(n===1?Array.from({length:12},(_,i)=>output(i+1)):[message('Finished.')],usage):reply([message(cut?'half':'SUMMARY OF THE WORK SO FAR')],usage,{cut});}});
  try{
   const result=await executeSharedNativePhase(options(run,workspace()));
   assert.equal(result.reviewMessage,'Finished.');assert.deepEqual(run.log.failures,[]);
   assert.equal(run.log.asked.length,3,'one reply, one summary, one reply: what is too long is asked of nobody');assert.ok(run.log.counted.length>3);
   const [,summarized,next]=run.log.asked;
   assert.ok(!summarized.tools?.length&&!text(summarized).includes('OUTPUT-1-x')&&text(summarized).includes('OUTPUT-12-x'),'the oldest outputs are left out');
   assert.ok(text(summarized).includes('Synthetic qualification only.'),'the request stays in view of the one who writes the handoff');
   assert.ok(text(next).includes('Synthetic qualification only.')&&!text(next).includes('Platform notice'));
   assert.ok(text(next).includes(cut?NATIVE_CONVERSATION_FULL_NEW_SESSION.trim():'SUMMARY OF THE WORK SO FAR'));
  }finally{await run.close();}
 }
});

if(sdk)test('with the real SDK, a review keeps everything it has seen up to the limit of a request',async()=>{
 // The provider reports a conversation above the size at which a writing session is summarized, then one that is full.
 const sizes=[12000,NATIVE_WORKER.compactTokens+5000,114000,118000,12000];
 const run=await gateway({count:n=>sizes[n-1],answer:n=>reply([n<=3?command(n,'printf SEEN-'+n):message('PASS')],usageOf(sizes[run.log.counted.length-1],200,50))});
 try{
  const result=await executeSharedNativePhase(options(run,workspace(),'review'));
  assert.equal(result.reviewMessage,'PASS');assert.deepEqual(run.log.failures,[]);
  const {counted,asked}=run.log;
  assert.equal(counted.length,5);assert.ok(counted.every(body=>body.tools?.length>0),'no summary');
  assert.ok(text(counted[3]).includes('printf SEEN-1')&&text(counted[3]).includes('printf SEEN-3'));
  assert.equal(asked.length,4);assert.ok(text(asked[3]).includes(NATIVE_CONVERSATION_FULL_NEW_REVIEW.trim().slice(0,80))&&!text(asked[3]).includes('SEEN-'),'a full review starts anew');
 }finally{await run.close();}
});

if(sdk)test('with the real SDK, a worker has no sub-agents, and a picture that it opens ends nothing',async()=>{
 const at=workspace(),usage=usageOf(12000,200,50);
 writeFileSync(join(at.root,'picture.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64'));
 const run=await gateway({answer:n=>reply([n===1?call(1,'view_image',{path:join(at.root,'picture.png')}):message('Finished.')],usage)});
 try{
  const result=await executeSharedNativePhase(options(run,at));
  assert.equal(result.reviewMessage,'Finished.');assert.deepEqual(run.log.failures,[]);assert.equal(run.log.asked.length,2);
  assert.deepEqual(run.log.asked[1].input.at(-1).output,[{type:'input_text',text:NATIVE_PICTURE_NOTICE}]);
  assert.doesNotMatch(JSON.stringify(run.log.asked[0].tools),/spawn_agent|multi_agent/);
 }finally{await run.close();}
});

if(sdk)test('with the real SDK, a repair continues the conversation of the implementation in a new process of the SDK',async()=>{
 const at=workspace(),usage=usageOf(12000,200,50);
 const run=await gateway({answer:n=>reply([n===1?command(1,"printf 'WHAT-WAS-READ'"):message(n===2?'Written.':'Repaired.')],usage)});
 try{
  const first=await executeSharedNativePhase(options(run,at));
  const second=await executeSharedNativePhase({...options(run,at),phase:'repair',resume:{threadId:first.threadId,input:nativeContinuedRepair('FAILED: synthetic check')}});
  assert.equal(second.reviewMessage,'Repaired.');assert.equal(second.resumed,true);assert.equal(second.threadId,first.threadId);assert.deepEqual(run.log.failures,[]);
  const last=run.log.asked.at(-1);
  assert.equal(run.log.asked.length,3);
  for(const part of ['Synthetic qualification only.','WHAT-WAS-READ','Written.','FAILED: synthetic check'])assert.ok(text(last).includes(part),part);
  // A conversation that is gone is replaced by a new one with the whole prompt.
  const lost=await executeSharedNativePhase({...options(run,at),phase:'repair',resume:{threadId:'00000000-0000-4000-8000-000000000000',input:'go on'}});
  assert.equal(lost.resumed,false);assert.ok(text(run.log.asked.at(-1)).includes('Synthetic qualification only.')&&!text(run.log.asked.at(-1)).includes('WHAT-WAS-READ'));
 }finally{await run.close();}
});
