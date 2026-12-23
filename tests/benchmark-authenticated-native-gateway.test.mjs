import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {NATIVE_WORKER} from '../scripts/benchmark/shared-native-policy.mjs';
import {nativeGatewayFailureClass} from '../scripts/benchmark/native-http-bridge.mjs';
import {classifyNativeStop,createNativePhaseBudget} from '../scripts/benchmark/native-run-policy.mjs';
import {forwardAuthorizedModelRequest,tokenDigest} from '../scripts/benchmark/authenticated-native-gateway.mjs';
const token='synthetic-only-token-'+('x'.repeat(50));
const request={grantToken:token,trialId:'trial-1',executionEpoch:1,model:'mock',
 requestBody:{model:'mock'},upperTokens:10000,providerNamespace:'fixture'};
test('denied grant never reaches model provider',async()=>{
 let forwarded=0;
 await assert.rejects(forwardAuthorizedModelRequest({...request,
 db:{rpc:async(name)=>name==='benchmark_gateway_execution_live'?{data:true,error:null}:{data:null,error:{message:'denied'}}},
 upstream:async()=>{forwarded++;},recordReceipt:async()=>{}}),/ADMISSION_DENIED/);
 assert.equal(forwarded,0);
});
test('every provider retry reserves a distinct operation and records receipt',async()=>{
 const calls=[],receipts=[];
 const db={rpc:async(name,args)=>{if(name==='benchmark_gateway_execution_live')return{data:true,error:null};calls.push([name,args]);return{data:'operation-'+calls.length,error:null}}};
 for(let i=0;i<2;i++)await forwardAuthorizedModelRequest({...request,db,
 upstream:async()=>({providerRequestId:'provider-'+i,actualTokens:24}),
 recordReceipt:async receipt=>receipts.push(receipt)});
 assert.equal(calls.length,2);
 assert.equal(new Set(calls.map(x=>x[1].p_request_key)).size,2);
 assert.deepEqual(receipts.map(x=>x.actualTokens),[24,24]);
 assert.ok(calls.every(x=>x[1].p_digest===tokenDigest(token)));
});
test('uncertain provider outcome retains reservation and never records zero usage',async()=>{
 let released=0;
 await assert.rejects(forwardAuthorizedModelRequest({...request,
 db:{rpc:async(name)=>name==='benchmark_gateway_execution_live'?{data:true,error:null}:{data:'held-operation',error:null}},
 upstream:async()=>{throw Error('dropped after forwarding')},
 recordReceipt:async()=>{released++;}}),e=>e.message==='GATEWAY_UPSTREAM_UNCERTAIN'&&e.operationId==='held-operation');
 assert.equal(released,0);
});
test('invalid or short token cannot reach provider',async()=>{
 let started=0;
 await assert.rejects(forwardAuthorizedModelRequest({...request,grantToken:'fake',
 db:{rpc:async()=>{started++;return{data:'x',error:null}}},
 upstream:async()=>{started++;},recordReceipt:async()=>{}}),/TOKEN_INVALID/);
 assert.equal(started,0);
});

test('stopped or expired execution cannot forward an upstream attempt',async()=>{
 let calls=0;
 await assert.rejects(forwardAuthorizedModelRequest({...request,
 db:{rpc:async()=>({data:false,error:null})},
 upstream:async()=>{calls++},recordReceipt:async()=>{}
 }),/EXECUTION_STOPPED/);
 assert.equal(calls,0);
});

test('a missing answer of the database refuses the call but is no stopped grant and no refusal',async()=>{
 const none={data:null,error:{code:'57014',message:'canceling statement due to statement timeout'},status:500},lost={data:null,error:{message:'TypeError: fetch failed',code:''},status:0};
 const no={data:null,error:{code:'P0001',message:'Ordinary native admission denied'},status:400},live={data:true,error:null,status:200};
 mock.timers.enable({apis:['setTimeout']});
 try{
  // answers: what the database says to the live question, one after the other; reservation: what it says to the reservation.
  const call=async({answers,reservation={data:'operation',error:null,status:200}})=>{
   const asked=[],pauses=[],budget=createNativePhaseBudget();let provided=0,failure=null,waited=0;
   budget.begin({phase:'implementation',budget:'implementation',caps:{maxCalls:2,maxTokens:20000}});
   const request_=forwardAuthorizedModelRequest({...request,phaseBudget:budget,db:{rpc:async name=>{asked.push(name);if(name==='benchmark_gateway_execution_live')pauses.push(waited);return name==='benchmark_gateway_execution_live'?answers[Math.min(asked.length,answers.length)-1]:reservation;}},
    upstream:Object.assign(async()=>{provided++;return {providerRequestId:'provider',actualTokens:24};},{nonbillableFixture:true}),recordReceipt:async()=>{}}).then(()=>{},error=>{failure=error;});
   let over=false;request_.then(()=>{over=true;});
   for(let step=0;step<20&&!over;step++){await new Promise(resolve=>setImmediate(resolve));mock.timers.tick(2000);waited+=2;}
   await request_;assert.deepEqual(pauses,[0,2,6].slice(0,pauses.length),'the question waits two seconds, then four, before it is asked again');const kind=failure&&classifyNativeStop({error:Error('NATIVE_HOST_DENIED: native implementation failed; evidence retained'),gatewayFailure:nativeGatewayFailureClass(failure)});
   return [asked.filter(name=>name==='benchmark_gateway_execution_live').length,provided,failure?.message??null,kind,budget.snapshot().calls];
  };
  assert.deepEqual(await call({answers:[live]}),[1,1,null,null,1]);
  for(const missing of [none,lost]){
   assert.deepEqual(await call({answers:[missing,live]}),[2,1,null,null,1],'the question is asked again');
   assert.deepEqual(await call({answers:[missing,missing,live]}),[3,1,null,null,1]);
   assert.deepEqual(await call({answers:[missing]}),[3,0,'GATEWAY_AUTHORITY_UNREADABLE','infrastructure',0],'no call without a proven grant');
   assert.deepEqual(await call({answers:[missing,{data:false,error:null}]}),[2,0,'GATEWAY_EXECUTION_STOPPED','scope_or_authority',0],'a shown stop is a stop');
   // A reservation that was not answered may exist: it is neither asked for again nor taken off the count.
   for(const status of missing.status?[500,502,503,504]:[0])assert.deepEqual(await call({answers:[live],reservation:{...missing,status}}),[1,0,'GATEWAY_RESERVATION_UNANSWERED','infrastructure',1]);
  }
  for(const data of [false,null,'true',undefined])assert.deepEqual(await call({answers:[{data,error:null}]}),[1,0,'GATEWAY_EXECUTION_STOPPED','scope_or_authority',0],String(data));
  for(const reservation of [no,{data:null,error:{message:'denied'}},{data:null,error:null,status:200},{data:null,error:null,status:204}])assert.deepEqual(await call({answers:[live],reservation}),[1,0,'GATEWAY_ADMISSION_DENIED','scope_or_authority',0],'a refusal is one');
 }finally{mock.timers.reset();}
});

test('a settlement that the database did not answer is asked again, so a paid reply is not lost with its run',async()=>{
 const host=readFileSync('scripts/benchmark/native-development-host.mjs','utf8'),start=host.indexOf('recordReceipt:async(')+'recordReceipt:'.length,end=host.indexOf('\n }\n});',start)+3;
 const settling=async(answers,worker=NATIVE_WORKER)=>{
  const asked=[],waited=[],context={db:{rpc:async(name,args)=>{asked.push(JSON.stringify([name,args]));return answers[Math.min(asked.length,answers.length)-1];}},
   task4a:false,worker,lastCompleted:{},capacityPhase:null,capacityReceipts:[],setTimeout:(done,ms)=>{waited.push(ms/1000);done();}};
  const outcome=await vm.runInNewContext('('+host.slice(start,end)+')',context)({requestKey:'call',operationId:'operation',providerRequestId:'provider',actualTokens:5,usage:{total_tokens:5}}).then(()=>context.lastCompleted.modelCall.settlement,error=>error.message);
  assert.equal(new Set(asked).size,1,'it is always the same settlement');return [outcome,asked.length,waited];
 };
 const away={data:null,error:{message:'TypeError: fetch failed'},status:0},busy={data:null,error:{message:'canceling statement due to statement timeout'},status:500};
 const done={data:'settled',error:null,status:200},refused={data:null,error:{message:'immutable provider usage conflict'},status:400},[first,second,third]=NATIVE_WORKER.pauses;
 assert.deepEqual(await settling([done]),['settled',1,[]]);
 assert.deepEqual(await settling([away,done]),['settled',2,[first]]);
 assert.deepEqual(await settling([busy,{...away,status:503},{...done,data:'overrun'}]),['overrun',3,[first,second]]);
 assert.deepEqual(await settling([away]),['NATIVE_LINKED_RECEIPT_NOT_RECONCILED',4,[first,second,third]]);
 for(const answer of [refused,{...done,data:'reserved'},{...done,data:null}])assert.deepEqual(await settling([answer,done]),['NATIVE_LINKED_RECEIPT_NOT_RECONCILED',1,[]],'an answer is one');
 assert.deepEqual(await settling([away,done],null),['NATIVE_LINKED_RECEIPT_NOT_RECONCILED',1,[]],'a run without a delivery plan keeps the rule it had');
});

test('contained four-phase provider cycle meters implementation, review, repair and final review',async()=>{
 const phases=['implementation','review','repair','final-review'];
 const admitted=[],settled=[],seen=new Set();
 const db={rpc:async(name,args)=>{
  if(name==='benchmark_gateway_execution_live')return {data:true,error:null};
  assert.equal(name,'benchmark_full_native_reserve');
  assert.ok(!seen.has(args.p_request_key),'each phase requires a distinct provider admission');
  seen.add(args.p_request_key);admitted.push(args);
  return {data:'op-'+admitted.length,error:null};
 }};
 for(const phase of phases){
  const n=settled.length;
  const result=await forwardAuthorizedModelRequest({...request,fullMission:true,db,
   requestBody:{model:'mock',input:'phase:'+phase},
   upstream:async body=>({providerRequestId:'fixture-'+body.input.slice(6),actualTokens:11,body:'{}'}),
   recordReceipt:async receipt=>settled.push({...receipt,phase})
  });
  assert.equal(result.providerRequestId,'fixture-'+phase);
  assert.equal(settled.length,n+1);
 }
 assert.equal(admitted.length,4);
 assert.equal(settled.length,4);
 assert.equal(new Set(settled.map(x=>x.operationId)).size,4);
 assert.equal(settled.reduce((sum,x)=>sum+x.actualTokens,0),44);
});
test('interrupted phase does not silently replay an unresolved provider call',async()=>{
 let admissions=0,receipts=0;
 const db={rpc:async(name)=>{
  if(name==='benchmark_gateway_execution_live')return {data:true,error:null};
  admissions++;return {data:'unresolved-op',error:null};
 }};
 await assert.rejects(forwardAuthorizedModelRequest({...request,db,fullMission:true,
  upstream:async()=>{throw Error('connection interrupted after submission')},
  recordReceipt:async()=>{receipts++}
 }),/GATEWAY_UPSTREAM_UNCERTAIN/);
 assert.equal(admissions,1);
 assert.equal(receipts,0);
 // Recovery must reconcile the existing admission. It may not assume an
 // interrupted request was free or replay it with a fresh operation identity.
});


test('reserves the actual bounded envelope and caps provider output',async()=>{
 let reserved,forwarded;
 await forwardAuthorizedModelRequest({...request,
  requestBody:{model:'mock',input:'small fixture',max_output_tokens:50},
  db:{rpc:async(name,args)=>name==='benchmark_gateway_execution_live'?{data:true,error:null}:(reserved=args.p_tokens,{data:'op',error:null})},
  upstream:async body=>(forwarded=body,{providerRequestId:'receipt',actualTokens:15}),
  recordReceipt:async()=>{}
 });
 assert.equal(forwarded.max_output_tokens,50);
 assert.ok(reserved>=Buffer.byteLength(JSON.stringify(forwarded),'utf8')+50);
});
test('oversized or unbounded provider inputs cannot create billable admission',async()=>{
 for(const body of [{model:'mock',input:'x'.repeat(12000)},
  {model:'mock',input:[{type:'input_image',image_url:'https://example.com/img'}]}]){
  let admission=0;
  await assert.rejects(forwardAuthorizedModelRequest({...request,requestBody:body,
   db:{rpc:async name=>{if(name==='benchmark_gateway_execution_live')return {data:true,error:null};admission++;return{data:'op',error:null}}},
   upstream:async()=>{throw Error('must not reach provider')},recordReceipt:async()=>{}
  }),/GATEWAY_(REQUEST_EXCEEDS_GRANT|UNBOUNDED_INPUT_DENIED)/);
  assert.equal(admission,0);
 }
});

test('provider-expanded references and files are denied before reservation',async()=>{
 const inputs=[{model:'mock',input:'hello',previous_response_id:'resp_1'},
 {model:'mock',input:[{role:'user',content:[{type:'input_file',file_url:'https://example.com/a.pdf'}]}]},
 {model:'mock',input:'hello',conversation:'conv_1'}];
 for(const requestBody of inputs){let reserved=0;
  await assert.rejects(forwardAuthorizedModelRequest({...request,requestBody,
   db:{rpc:async name=>name==='benchmark_gateway_execution_live'?{data:true,error:null}:(reserved++,{data:'op',error:null})},
   upstream:async()=>{throw Error('must not forward')},recordReceipt:async()=>{}}),/GATEWAY_UNBOUNDED_INPUT_DENIED/);
  assert.equal(reserved,0);
 }
});

test('bounded inline Codex custom tool call and output are admitted',async()=>{
 let admitted=0,forwarded=0;
 await forwardAuthorizedModelRequest({...request,
  requestBody:{model:'mock',input:[{type:'custom_tool_call',call_id:'call_1',name:'exec',input:'echo ok'},{type:'custom_tool_call_output',call_id:'call_1',output:'ok'}],max_output_tokens:100},
  db:{rpc:async name=>name==='benchmark_gateway_execution_live'?{data:true,error:null}:(admitted++,{data:'op',error:null})},
  upstream:async()=>{forwarded++;return{providerRequestId:'provider-tool',actualTokens:200}},recordReceipt:async()=>{}});
 assert.equal(admitted,1);assert.equal(forwarded,1);
});
