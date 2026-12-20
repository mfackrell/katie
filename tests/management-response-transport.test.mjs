import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

const model='gpt-5.4';
const rawText=' \n {"commands":[{"action":"ready"}]} \t\n';
const usage={input_tokens:19,output_tokens:7,total_tokens:26,input_tokens_details:{cached_tokens:5},output_tokens_details:{reasoning_tokens:2}};
const sha=text=>createHash('sha256').update(text).digest('hex');
const plain=value=>JSON.parse(JSON.stringify(value));

async function fixture(options,run){
 const {kind='management',role='work',providerControlled=false,text=rawText,checkpoint='success',responseId='resp_management',requestId='req_management',refuse=0,input='The original objective, scope and authority are supplied.'}=options;
 let refusals=refuse;
 const previousFetch=globalThis.fetch,previousKey=process.env.OPENAI_API_KEY;
 const requests=[],events=[],failures=[];
 const provider={name:'openai',listModels:async()=>[model]};
 const alternative={name:'anthropic',listModels:async()=>['claude-sonnet-4-6']};
 const output=[{id:'message_management',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]}];
 const claim={mission:{id:'management-mission',project_id:'management-project',project_kind:kind,objective:'Execute one authorized bounded management decision.',team:[{id:'management-worker',config:{research:false}}],deadline:new Date(Date.now()+600000).toISOString(),project_evidence:{organizationNodeId:'director'}},
  job:{id:'management-job',agent_id:'management-worker',role,instruction:'Delegate the approved operation.',payload:{organizationNodeId:'director'},lease:'management-lease',lease_until:new Date(Date.now()+600000).toISOString()}};
 try{
  process.env.OPENAI_API_KEY='local-management-transport-fixture';
  globalThis.fetch=async(url,options)=>{
   const address=String(url),body=JSON.parse(options.body);
   requests.push({address,body});
   assert.ok(address.startsWith('https://api.openai.com/'),'Only the explicitly mocked OpenAI SDK endpoint is permitted');
   // The provider's own refusal of a JSON-object request whose input does not name JSON: HTTP 400, type set, code null.
   const refusal=()=>new Response(JSON.stringify({error:{message:"Response input messages must contain the word 'json' in some form to use 'text.format' of type 'json_object'.",type:'invalid_request_error',param:'input',code:null}}),{status:400,headers:{'content-type':'application/json'}});
   if(address.endsWith('/input_tokens'))return refusals>0?refusal():new Response(JSON.stringify({input_tokens:19}),{status:200,headers:{'content-type':'application/json'}});
   assert.ok(address.endsWith('/responses'),'Unexpected provider endpoint');
   if(refusals>0){refusals--;return refusal();}
   const response={...(responseId?{id:responseId}:{}),object:'response',status:'completed',service_tier:'default',model,output,usage};
   return new Response(JSON.stringify(response),{status:200,headers:{'content-type':'application/json',...(requestId?{'x-request-id':requestId}:{})}});
  };
  const rpc=async(name,args)=>{
   events.push({name,...plain(args)});
   if(name==='project_provider_mode')return providerControlled;
   if(name==='project_provider_mission_live'||name==='project_provider_request')return true;
   if(name==='developer_bound_mission_authority')return null;
   if(name==='reserve_mission_call'||name==='finish_mission_call')return true;
   if(name==='checkpoint_mission_management_response'){
    if(checkpoint==='throw')throw Error('Management response storage unavailable');
    return checkpoint!=='false';
   }
   assert.fail('Unexpected state operation '+name);
  };
  const load=modules({
   '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>{const query={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:null,error:null})};return query;}})},
   '@/lib/providers':{getAvailableProviders:()=>[provider]},
   '@/lib/projects/organization':{executiveChoices:async choices=>choices},
   '@/lib/missions/store':{rpc},
   '@/lib/orchestration/routing':{orchestrationChoices:async()=>refuse?[{provider,modelId:model,reasoning:'First choice, refused by the provider before inference'},{provider,modelId:model+'-next',reasoning:'Next eligible choice'}]
     :[{provider,modelId:model,reasoning:'One authorized local fixture choice'},{provider:alternative,modelId:'claude-sonnet-4-6',reasoning:'Must not be purchased after a successful response'}],
    // A refused request is a fault of that request, not of the provider: the next choice stays eligible.
    orchestrationFailure:async(choice,error)=>{failures.push({provider:choice.provider.name,error});return refuse?'model':'provider';}},
  });
  await run({claim,requests,events,failures,output,notice:load('@/lib/missions/json-object-input').JSON_OBJECT_INPUT_NOTICE,run:()=>load('@/lib/missions/model').missionModel(claim,'Return the authorized management decision.',input,'none')});
 }finally{
  globalThis.fetch=previousFetch;
  if(previousKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=previousKey;
 }
}

test('ordinary management uses the real OpenAI SDK JSON-object transport and checkpoints exact paid response bytes',async()=>fixture({},async f=>{
 const result=await f.run(),execution=f.requests.filter(r=>r.address.endsWith('/responses'));
 assert.equal(execution.length,1);
 const request=execution[0].body;
 assert.deepEqual(request.text,{format:{type:'json_object'}});
 assert.match(request.instructions,/commands/);
 assert.equal(request.store,false);
 // The provider requires the JSON-object transport to be named in the input itself, not only in the instructions.
 assert.deepEqual(request.input,[{role:'user',content:'The original objective, scope and authority are supplied.\n\n'+f.notice}]);
 assert.match(request.input[0].content,/\bJSON\b/);
 const counted=f.requests.find(r=>r.address.endsWith('/input_tokens')).body;
 assert.deepEqual(counted.text,request.text);
 assert.deepEqual(counted.input,request.input,'Token sizing and execution must share the same input');
 assert.equal(counted.instructions,request.instructions,'Token sizing and execution must share the same transport instruction');
 assert.equal(result.text,rawText.trim(),'The existing model result remains trimmed; raw bytes live in the receipt');
 const reservation=f.events.find(e=>e.name==='reserve_mission_call');
 const expected={text:rawText,hash:sha(rawText),callId:reservation.p_call,requestHash:sha(JSON.stringify(request)),responseId:'resp_management',requestId:'req_management',provider:'openai',model,status:'completed',output:f.output,usage};
 assert.deepEqual(plain(result.managementResponse),expected);
 const stored=f.events.find(e=>e.name==='checkpoint_mission_management_response');
 assert.deepEqual(stored,{name:'checkpoint_mission_management_response',p_id:f.claim.job.id,p_lease:f.claim.job.lease,p_call:reservation.p_call,p_request_hash:expected.requestHash,p_response:expected});
 const settlement=f.events.findIndex(e=>e.name==='finish_mission_call'&&e.p_call===reservation.p_call&&!Object.hasOwn(e,'p_receipt'));
 assert.ok(settlement>=0&&settlement<f.events.indexOf(stored),'Canonical token settlement precedes durable response capture');
 assert.equal(f.events[settlement].p_tokens,26);
 assert.equal(f.failures.length,0);
}));

test('management evidence that already names JSON is sent exactly as supplied',async()=>fixture({input:'Evidence: package.json was changed and the JSON contract holds.'},async f=>{
 await f.run();
 const request=f.requests.find(r=>r.address.endsWith('/responses')).body;
 assert.deepEqual(request.input,[{role:'user',content:'Evidence: package.json was changed and the JSON contract holds.'}]);
}));

test('a request the provider refuses before inference releases its reservation and the next choice decides',async()=>fixture({refuse:1},async f=>{
 const result=await f.run(),execution=f.requests.filter(r=>r.address.endsWith('/responses'));
 assert.equal(execution.length,2,'the refused request is followed by exactly one purchased request');
 assert.equal(result.text,rawText.trim());
 assert.deepEqual(Array.from(result.attemptedModels),['openai:'+model,'openai:'+model+'-next']);
 const reservations=f.events.filter(e=>e.name==='reserve_mission_call');
 assert.equal(reservations.length,2);
 const released=f.events.find(e=>e.name==='finish_mission_call'&&e.p_call===reservations[0].p_call);
 assert.equal(released.p_tokens,0,'an HTTP 400 invalid_request_error proves generation never started: nothing stays reserved');
 const settled=f.events.find(e=>e.name==='finish_mission_call'&&e.p_call===reservations[1].p_call);
 assert.equal(settled.p_tokens,26);
 assert.equal(f.events.filter(e=>e.name==='checkpoint_mission_management_response').length,1);
}));

test('semantically invalid management commands retain their unmodified paid response before decision validation',async()=>{
 const invalid=' \n{"commands":[{"action":"unrecognized_command","unexpected":"retain exactly"}]}\t ';
 await fixture({text:invalid},async f=>{
  const result=await f.run();
  assert.equal(result.text,invalid.trim());
  assert.equal(result.managementResponse.text,invalid);
  assert.equal(result.managementResponse.hash,sha(invalid));
  assert.equal(f.events.filter(e=>e.name==='checkpoint_mission_management_response').length,1);
  assert.equal(f.requests.filter(r=>r.address.endsWith('/responses')).length,1);
 });
});

test('nonmanagement work keeps its existing unstructured transport and accounting',async()=>fixture({kind:'assessment',text:'  Existing analysis result. \n'},async f=>{
 const result=await f.run(),request=f.requests.find(r=>r.address.endsWith('/responses')).body;
 assert.equal(request.text,undefined);
 assert.equal(request.instructions,'Return the authorized management decision.');
 assert.equal(result.text,'Existing analysis result.');
 assert.equal(result.managementResponse,undefined);
 assert.equal(f.events.some(e=>e.name==='checkpoint_mission_management_response'),false);
 assert.equal(f.events.filter(e=>e.name==='reserve_mission_call').length,1);
}));

test('the existing plan role retains its mission-plan schema instead of a management command envelope',async()=>fixture({role:'plan',text:' {"assignments":[]} '},async f=>{
 const result=await f.run(),request=f.requests.find(r=>r.address.endsWith('/responses')).body;
 assert.equal(request.text.format.type,'json_schema');
 assert.equal(request.text.format.name,'mission_plan');
 assert.equal(result.managementResponse,undefined);
 assert.equal(f.events.some(e=>e.name==='checkpoint_mission_management_response'),false);
}));

test('provider-controlled management preserves its existing provider request fence and transport',async()=>fixture({providerControlled:true,text:'  [{"action":"ready"}] \n'},async f=>{
 const result=await f.run(),request=f.requests.find(r=>r.address.endsWith('/responses')).body;
 assert.equal(request.text,undefined);
 assert.equal(request.instructions,'Return the authorized management decision.');
 assert.equal(result.text,'[{"action":"ready"}]');
 assert.equal(result.managementResponse,undefined);
 assert.equal(f.requests.some(r=>r.address.endsWith('/input_tokens')),false);
 assert.equal(f.events.some(e=>e.name==='reserve_mission_call'||e.name==='finish_mission_call'||e.name==='checkpoint_mission_management_response'),false);
 assert.deepEqual(f.events.filter(e=>e.name==='project_provider_request').map(e=>[e.p_operation,Boolean(e.p_receipt)]),[['model-list',false],['model-list',true],['inference',false],['inference',true]]);
}));

for(const options of [{checkpoint:'false'},{checkpoint:'throw'},{responseId:null},{requestId:null}]){
 test('successful management response is not repurchased when capture cannot be confirmed: '+JSON.stringify(options),async()=>fixture(options,async f=>{
  await assert.rejects(f.run(),error=>{
   assert.equal(error.name,'MissionModelFailure');
   assert.equal(error.partial.managementResponse.text,rawText);
   assert.equal(error.partial.managementResponse.hash,sha(rawText));
   assert.deepEqual(plain(error.partial.managementResponse.output),f.output);
   assert.deepEqual(plain(error.partial.managementResponse.usage),usage);
   return true;
  });
  assert.equal(f.requests.filter(r=>r.address.endsWith('/responses')).length,1,'A definitive provider response must never trigger a second inference');
  assert.equal(f.events.filter(e=>e.name==='reserve_mission_call').length,1);
  assert.deepEqual(f.events.filter(e=>e.name==='finish_mission_call'&&!Object.hasOwn(e,'p_receipt')).map(e=>e.p_tokens),[26],'Capture failure must preserve the canonical paid-call settlement');
  assert.equal(f.failures.length,0,'Storage failure is not provider failure');
 }));
}

test('empty completed management output remains checkpointed and cannot trigger another inference',async()=>fixture({text:' \n\t '},async f=>{
 await assert.rejects(f.run(),error=>{
  assert.equal(error.name,'MissionModelFailure');
  assert.match(error.message,/Empty management model result/);
  assert.equal(error.partial.managementResponse.text,' \n\t ');
  assert.equal(error.partial.managementResponse.hash,sha(' \n\t '));
  return true;
 });
 assert.equal(f.events.filter(e=>e.name==='checkpoint_mission_management_response').length,1);
 assert.equal(f.requests.filter(r=>r.address.endsWith('/responses')).length,1);
 assert.equal(f.events.filter(e=>e.name==='reserve_mission_call').length,1);
 assert.deepEqual(f.events.filter(e=>e.name==='finish_mission_call'&&!Object.hasOwn(e,'p_receipt')).map(e=>e.p_tokens),[26]);
 assert.equal(f.failures.length,0);
}));
