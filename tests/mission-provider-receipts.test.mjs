import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

const models={openai:'gpt-5.4',anthropic:'claude-sonnet-4-6'};
const openaiUsage={input_tokens:19,output_tokens:7,total_tokens:26,input_tokens_details:{cached_tokens:5},output_tokens_details:{reasoning_tokens:2}};
const anthropicUsage={input_tokens:11,output_tokens:7,cache_read_input_tokens:5,cache_creation_input_tokens:3,cache_creation:{ephemeral_5m_input_tokens:2,ephemeral_1h_input_tokens:1}};
const plain=value=>JSON.parse(JSON.stringify(value));

async function fixture(primary,metadataFailure,run,{project=true}={}){
 const previousFetch=globalThis.fetch;
 const priorKeys={OPENAI_API_KEY:process.env.OPENAI_API_KEY,CLAUDE_API_KEY:process.env.CLAUDE_API_KEY};
 const calls=[],ledger=[],failures=[];
 const providers=['openai','anthropic'].map(name=>({name,listModels:async()=>[models[name]]}));
 const chosen=providers.find(provider=>provider.name===primary);
 const fallback=providers.find(provider=>provider.name!==primary);
 try{
  process.env.OPENAI_API_KEY='local-receipt-fixture';process.env.CLAUDE_API_KEY='local-receipt-fixture';
  globalThis.fetch=async(url,options)=>{
   const address=String(url),body=JSON.parse(options.body);
   if(address.endsWith('/input_tokens')||address.endsWith('/count_tokens'))return new Response(JSON.stringify({input_tokens:19}),{status:200});
   const provider=address.startsWith('https://api.openai.com/')?'openai':address.startsWith('https://api.anthropic.com/')?'anthropic':null;
   assert.ok(provider,'Only explicitly controlled provider endpoints are permitted');
   const operation=(body.instructions??body.system)==='Route the fixture'?'routing':'execution';
   const id=(provider==='openai'?'resp_':'msg_')+operation;
   calls.push({provider,operation,id,body});
   const text=provider+' '+operation+' response';
   const raw=provider==='openai'
    ?{id,object:'response',status:'completed',service_tier:'default',model:models[provider],output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]}],usage:openaiUsage}
    :{id,type:'message',role:'assistant',model:models[provider],stop_reason:'end_turn',content:[{type:'text',text}],usage:anthropicUsage};
   return new Response(JSON.stringify(raw),{status:200,headers:{'content-type':'application/json','request-id':'req_'+provider+'_'+operation,'x-request-id':'req_'+provider+'_'+operation}});
  };
  const rpc=async(name,args)=>{
   ledger.push({name,...plain(args)});
   if(name==='project_provider_mode')return false;
   if(name==='developer_bound_mission_authority')return null;
   if(name==='reserve_mission_call'||name==='reserve_mission_routing_call')return true;
   if(name==='finish_mission_call'){
    if(Object.hasOwn(args,'p_receipt')){
     if(metadataFailure==='hang')return new Promise(()=>{});
     if(metadataFailure==='missing')throw Object.assign(Error('Could not find finish_mission_call(p_call,p_tokens,p_receipt) in the schema cache'),{code:'PGRST202'});
     if(metadataFailure==='throw')throw Error('Optional receipt metadata store unavailable');
     if(metadataFailure==='false')return false;
    }
    return true;
   }
   assert.fail('Unexpected accounting RPC '+name);
  };
  const load=modules({
   '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>{if(table==='model_registry')return {select:async()=>({data:providers.map(p=>({provider_name:p.name,model_id:models[p.name],pricing_status:'verified',pricing_verified_at:new Date().toISOString(),pricing_input_per_1m:1,pricing_output_per_1m:1})),error:null})};const query={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:null,error:null})};return query;}})},
   '@/lib/providers':{getAvailableProviders:()=>providers},
   '@/lib/missions/store':{rpc},
   '@/lib/router/provider-health':{filterProvidersBySharedHealth:async current=>({providers:current}),recordSharedProviderFailure:async(name,error)=>failures.push({name,error})},
   '@/lib/router/master-router':{chooseProvider:async(_objective,_instruction,available)=>{
    let selected=available.find(provider=>provider.name===chosen.name);
    try{await selected.generate({modelId:models[selected.name],persona:'Route the fixture',history:[],summary:'Original objective',user:'Choose the capable model'});}
    catch{selected=available.find(provider=>provider.name===fallback.name);await selected.generate({modelId:models[selected.name],persona:'Route the fixture',history:[],summary:'Original objective',user:'Choose the capable model'});}
    return{provider:selected,modelId:models[selected.name],reasoning:'Controlled primary selection',fallbackChain:[{provider:fallback,modelId:models[fallback.name]}]};
   }},
  });
  const claim={mission:{id:'receipt-mission',...(project?{project_id:'receipt-project',project_kind:'assessment'}:{}),objective:'Analyze the supplied evidence',team:[{id:'receipt-worker',config:{research:false}}],deadline:new Date(Date.now()+600000).toISOString()},job:{id:'receipt-job',agent_id:'receipt-worker',role:'work',instruction:'Analyze the supplied evidence',payload:{},lease:'receipt-lease',lease_until:new Date(Date.now()+600000).toISOString()}};
  await run({model:()=>load('@/lib/missions/model').missionModel(claim,'Analyze the evidence','The saved evidence is complete.'),calls,ledger,failures,load});
 }finally{
  globalThis.fetch=previousFetch;
  for(const [key,value] of Object.entries(priorKeys)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 }
}

for(const [provider,metadataFailure] of [['openai',null],['openai','throw'],['openai','missing'],['openai','hang'],['anthropic',null],['anthropic','false']]){
 test(provider+' routing and execution retain successful responses with '+(metadataFailure?'optional metadata '+metadataFailure:'exact provider receipts'),{timeout:10000},async()=>fixture(provider,metadataFailure,async f=>{
  const started=performance.now(),result=await f.model(),elapsed=performance.now()-started;
  if(metadataFailure==='hang')assert.ok(elapsed>=2900&&elapsed<8000,'Both optional writes time out within their reporting bounds: '+elapsed+'ms');
  assert.equal(result.text,provider+' execution response');
  assert.equal(result.provider,provider);assert.equal(result.model,models[provider]);
  assert.deepEqual(Array.from(result.attemptedModels),[provider+':'+models[provider]]);
  assert.deepEqual(f.calls.map(({provider,operation})=>({provider,operation})),[{provider,operation:'routing'},{provider,operation:'execution'}],'Optional metadata must not purchase another routing or execution response');
  assert.equal(f.failures.length,0,'Receipt telemetry is not a provider failure');
  const reservations=f.ledger.filter(event=>event.name==='reserve_mission_call'||event.name==='reserve_mission_routing_call');
  assert.equal(reservations.length,2);
  for(const reservation of reservations){
   const events=f.ledger.filter(event=>event.name==='finish_mission_call'&&event.p_call===reservation.p_call);
   assert.equal(events.length,2,'One canonical token settlement followed by one optional receipt write');
   assert.deepEqual(Object.keys(events[0]).sort(),['name','p_call','p_tokens']);
   assert.equal(events[0].p_tokens,26);assert.equal(events[1].p_tokens,26);
   const receipt=events[1].p_receipt,operation=reservation.name==='reserve_mission_routing_call'?'routing':'execution';
   assert.equal(receipt.provider,provider);assert.equal(receipt.model,models[provider]);assert.equal(receipt.operation,operation);
   assert.equal(receipt.id,(provider==='openai'?'resp_':'msg_')+operation);
   if(provider==='openai'){assert.deepEqual(receipt.usage,openaiUsage);assert.equal(receipt.requestId,'req_openai_'+operation,'SDK request header identity survives routing and execution accounting');}
   else{
    assert.deepEqual(receipt.nativeUsage,anthropicUsage,'Native cache and cache-write duration fields remain exact');
    assert.equal(receipt.requestId,'req_anthropic_'+operation);
    assert.deepEqual(receipt.usage,{input_tokens:19,output_tokens:7,total_tokens:26,input_tokens_details:{cached_tokens:5,cache_write_tokens:3}});
   }
  }
 }));
}

test('canonical token settlement failure remains visible and cannot be replaced by optional telemetry',async()=>{
 const events=[];
 const load=modules({'@/lib/missions/store':{rpc:async(name,args)=>{events.push({name,...plain(args)});throw Error('Canonical settlement unavailable');}}});
 const {finishMissionCall}=load('@/lib/missions/provider-receipt');
 await assert.rejects(finishMissionCall('call',26,{id:'resp_execution',usage:openaiUsage,provider:'openai',model:models.openai,operation:'execution'}),/Canonical settlement unavailable/);
 assert.equal(events.length,1);assert.deepEqual(events[0],{name:'finish_mission_call',p_call:'call',p_tokens:26});
});


test('non-project missions retain their original token-only accounting',async()=>fixture('openai','missing',async f=>{
 const result=await f.model();assert.equal(result.text,'openai execution response');
 assert.equal(f.calls.length,2);
 const settled=f.ledger.filter(event=>event.name==='finish_mission_call');
 assert.equal(settled.length,2);assert.ok(settled.every(event=>!Object.hasOwn(event,'p_receipt')));
},{project:false}));


test('the existing completion margin skips optional reporting after canonical token settlement',async()=>{
 const events=[];
 const load=modules({'@/lib/missions/store':{rpc:async(name,args)=>{events.push({name,...plain(args)});return true;}}});
 const {finishMissionCall}=load('@/lib/missions/provider-receipt');
 await finishMissionCall('near-deadline',26,{id:'resp_execution',usage:openaiUsage,provider:'openai',model:models.openai,operation:'execution'},Date.now()+5000);
 assert.deepEqual(events,[{name:'finish_mission_call',p_call:'near-deadline',p_tokens:26}]);
});

test('optional metadata rejection after its deadline cannot surface as an unhandled failure or another settlement',async()=>{
 const events=[],unhandled=[];let rejectOptional;
 const capture=reason=>unhandled.push(reason);
 process.on('unhandledRejection',capture);
 try{
  const load=modules({'@/lib/missions/store':{rpc:async(name,args)=>{
   events.push({name,...plain(args)});
   if(Object.hasOwn(args,'p_receipt'))return new Promise((_,reject)=>{rejectOptional=reject;});
   return true;
  }}});
  const {finishMissionCall}=load('@/lib/missions/provider-receipt');
  await finishMissionCall('late-reject',26,{id:'resp_execution',usage:openaiUsage,provider:'openai',model:models.openai,operation:'execution'},Date.now()+5050);
  assert.equal(events.length,2);assert.equal(typeof rejectOptional,'function');
  rejectOptional(Error('Delayed optional metadata rejection'));
  await new Promise(setImmediate);await new Promise(setImmediate);
  assert.deepEqual(unhandled,[]);assert.equal(events.length,2);
 }finally{process.off('unhandledRejection',capture);}
});
